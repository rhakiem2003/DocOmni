const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

let child = null;
let readyPromise = null;
let pending = [];
let stdoutBuffer = '';
let stderrTail = '';
let idleTimer = null;
let requestId = 0;

function clearIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

function scheduleIdleShutdown() {
  clearIdleTimer();
  const idleMs = Number(process.env.DOCOMNI_PADDLE_IDLE_MS) ||
    (process.env.NODE_TEST_CONTEXT ? 1500 : 120000);
  idleTimer = setTimeout(() => {
    if (pending.length || !child) return;
    const idleChild = child;
    child = null;
    readyPromise = null;
    workerReady = false;
    initError = null;
    workerStartupDiagnostics = null;
    try { idleChild.kill(); } catch {}
  }, idleMs);
  idleTimer.unref?.();
}
let initError = null;
let workerReady = false;
let workerStartupDiagnostics = null;

function pythonExecutable() {
  const configured = process.env.DOCOMNI_PADDLE_PYTHON;
  if (configured) return { command: configured, args: [] };
  const local = path.join(__dirname, '.venv-paddle', 'Scripts', 'python.exe');
  if (fs.existsSync(local)) return { command: local, args: [] };
  return { command: process.env.DOCOMNI_PYTHON || 'py', args: ['-3.12'] };
}

function settleNext(error, result) {
  const item = pending.shift();
  if (!item) return;
  clearTimeout(item.timer);
  if (error) item.reject(error);
  else item.resolve(result);
  if (!pending.length && workerReady) scheduleIdleShutdown();
}

function failWorker(error) {
  clearIdleTimer();
  initError = error;
  workerReady = false;
  workerStartupDiagnostics = null;
  if (child) {
    try { child.kill(); } catch {}
  }
  child = null;
  readyPromise = null;
  while (pending.length) settleNext(error);
}

function startWorker() {
  clearIdleTimer();
  if (readyPromise) return readyPromise;
  const python = pythonExecutable();
  const script = path.join(__dirname, 'paddle-ocr-worker.py');
  stdoutBuffer = '';
  readyPromise = new Promise((resolve, reject) => {
    workerReady = false;
    workerStartupDiagnostics = null;
    child = spawn(python.command, [...python.args, script], {
      cwd: __dirname, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
    });
    const startupTimeoutMs = Math.max(30000, Math.min(300000,
      Number(process.env.DOCOMNI_PADDLE_STARTUP_TIMEOUT_MS) || 180000));
    let startupTimer = setTimeout(() => {
      const error = new Error('PaddleOCR tidak selesai memuat model dalam ' + startupTimeoutMs + ' ms.');
      failWorker(error); reject(error);
    }, startupTimeoutMs);
    child.stdout.on('data', chunk => {
      stdoutBuffer += chunk.toString('utf8');
      let newline;
      while ((newline = stdoutBuffer.indexOf('\n')) >= 0) {
        const line = stdoutBuffer.slice(0, newline).trim();
        stdoutBuffer = stdoutBuffer.slice(newline + 1);
        if (!line) continue;
        let message;
        try { message = JSON.parse(line); }
        catch {
          stderrTail = (stderrTail + '\n' + line).slice(-4000);
          continue;
        }
        if (message.ready) {
          clearTimeout(startupTimer);
          initError = null;
          workerReady = true;
          workerStartupDiagnostics = {
            startupMs: Number(message.startupMs) || null,
            cpuThreads: Number(message.cpuThreads) || null,
            geometryModels: Boolean(message.geometryModels),
            engine: message.engine || null
          };
          resolve(true);
        } else if (message.startupError) {
          clearTimeout(startupTimer);
          const error = new Error('PaddleOCR gagal memuat model: ' + String(message.startupError).slice(0, 700));
          failWorker(error);
          reject(error);
        } else if (pending.length) {
          settleNext(message.success ? null : new Error(message.error || 'PaddleOCR gagal memproses gambar.'), message);
        }
      }
    });
    child.stderr.on('data', chunk => { stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000); });
    child.on('error', error => {
      clearTimeout(startupTimer);
      failWorker(error);
      reject(error);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(startupTimer);
      const error = new Error('PaddleOCR worker berhenti (code=' + code + ', signal=' + signal + '). ' + stderrTail.slice(-1000));
      if (readyPromise) failWorker(error);
      reject(error);
    });
  });
  return readyPromise;
}

async function recognizeWithPaddle(buffer, options = {}) {
  clearIdleTimer();
  await startWorker();
  if (!child || !child.stdin.writable) throw initError || new Error('PaddleOCR worker tidak tersedia.');
  const id = ++requestId;
  return new Promise((resolve, reject) => {
    const timeoutMs = Math.max(30000, Math.min(240000,
      Number(options.timeoutMs || process.env.DOCOMNI_PADDLE_INFERENCE_TIMEOUT_MS) || 180000));
    const timer = setTimeout(() => {
      const error = new Error('PaddleOCR melewati batas waktu pemrosesan.');
      failWorker(error);
      reject(error);
    }, timeoutMs);
    pending.push({ id, resolve, reject, timer });
    const suffix = options.suffix || '.png';
    child.stdin.write(JSON.stringify({ id, suffix, image: Buffer.from(buffer).toString('base64') }) + '\n', error => {
      if (error) {
        const index = pending.findIndex(item => item.id === id);
        if (index >= 0) {
          const [item] = pending.splice(index, 1);
          clearTimeout(item.timer);
          item.reject(error);
        }
      }
    });
  });
}

function paddleStatus() {
  return {
    configured: Boolean(process.env.DOCOMNI_PADDLE_PYTHON || fs.existsSync(path.join(__dirname, '.venv-paddle', 'Scripts', 'python.exe'))),
    running: Boolean(child && !child.killed),
    ready: workerReady,
    startup: workerStartupDiagnostics,
    lastError: initError ? String(initError.message || initError) : null
  };
}

module.exports = { recognizeWithPaddle, paddleStatus };
