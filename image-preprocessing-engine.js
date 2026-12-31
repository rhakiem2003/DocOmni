const { spawn } = require('node:child_process');
const path = require('node:path');

let workerChild = null;
let stdoutBuffer = '';
let stderrTail = '';
let activeRequest = null;
let workerQueue = Promise.resolve();
let idleTimer = null;
let workerStartCount = 0;

function clearIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

function settleActiveRequest(error, value) {
  const request = activeRequest;
  if (!request) return;
  activeRequest = null;
  clearTimeout(request.timer);
  if (error) request.reject(error);
  else request.resolve(value);
}

function scheduleIdleShutdown() {
  clearIdleTimer();
  const idleMs = Number(process.env.DOCOMNI_IMAGE_PREPROCESSOR_IDLE_MS) ||
    (process.env.NODE_TEST_CONTEXT ? 1500 : 120000);
  idleTimer = setTimeout(() => {
    if (activeRequest || !workerChild) return;
    const child = workerChild;
    workerChild = null;
    try { child.kill(); } catch {}
  }, idleMs);
  idleTimer.unref?.();
}

function ensureWorker() {
  if (workerChild && workerChild.exitCode == null && !workerChild.killed) return workerChild;

  const python = process.env.DOCOMNI_PYTHON || 'py';
  const pythonLauncher = /(^|[\\/])py(?:\.exe)?$/i.test(python) || String(python).toLowerCase() === 'py';
  const script = path.join(__dirname, 'image-preprocessing.py');
  stdoutBuffer = '';
  stderrTail = '';
  const child = spawn(python, [...(pythonLauncher ? ['-3'] : []), script, '--worker'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  workerChild = child;
  workerStartCount += 1;

  child.stdout.on('data', chunk => {
    stdoutBuffer += chunk.toString('utf8');
    let newline;
    while ((newline = stdoutBuffer.indexOf('\n')) >= 0) {
      const line = stdoutBuffer.slice(0, newline).trim();
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (!line) continue;
      let parsed;
      try { parsed = JSON.parse(line); }
      catch {
        stderrTail = (stderrTail + '\n' + line).slice(-4000);
        continue;
      }
      if (parsed.error) settleActiveRequest(new Error(String(parsed.error).slice(0, 700)));
      else settleActiveRequest(null, parsed);
      scheduleIdleShutdown();
    }
  });
  child.stderr.on('data', chunk => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
  });
  child.on('error', error => {
    if (workerChild !== child) return;
    workerChild = null;
    settleActiveRequest(new Error('Python/OpenCV tidak dapat dijalankan: ' + error.message));
  });
  child.on('close', (code, signal) => {
    if (workerChild !== child) return;
    workerChild = null;
    const detail = stderrTail.trim().slice(-700);
    const message = 'Worker preprocessing berhenti (code=' + code + ', signal=' + signal + ')' +
      (detail ? ': ' + detail : '');
    settleActiveRequest(new Error(message));
  });
  return child;
}

function requestWorker(payload, timeoutMs = 60000) {
  const task = workerQueue.then(() => new Promise((resolve, reject) => {
    clearIdleTimer();
    const child = ensureWorker();
    const request = { resolve, reject, timer: null };
    activeRequest = request;
    request.timer = setTimeout(() => {
      if (activeRequest !== request) return;
      activeRequest = null;
      reject(new Error('Preprocessing gambar melewati batas waktu ' + Math.round(timeoutMs / 1000) + ' detik.'));
      if (workerChild === child) {
        workerChild = null;
        try { child.kill(); } catch {}
      }
    }, timeoutMs);
    child.stdin.write(JSON.stringify(payload) + '\n', error => {
      if (error && activeRequest === request) {
        settleActiveRequest(new Error('Gagal mengirim gambar ke worker OpenCV: ' + error.message));
      }
    });
  }));
  workerQueue = task.catch(() => {});
  return task;
}

async function preprocessImage(buffer, options = {}) {
  const parsed = await requestWorker({
    image: Buffer.from(buffer).toString('base64'),
    fastMode: options.fastMode === true,
    photoFastMode: options.photoFastMode === true
  });
  if (!Array.isArray(parsed.variants)) throw new Error('Output preprocessing tidak memiliki daftar varian.');
  return {
    metadata: {
      width: parsed.width,
      height: parsed.height,
      originalWidth: parsed.originalWidth,
      originalHeight: parsed.originalHeight,
      perspectiveCorrected: Boolean(parsed.perspectiveCorrected),
      deskewDegrees: Number(parsed.deskewDegrees) || 0,
      sharpnessScore: parsed.sharpnessScore == null ? null : Number(parsed.sharpnessScore),
      blurDetected: parsed.blurDetected === true,
      sharpeningApplied: parsed.sharpeningApplied === true,
      orientation180CandidateAvailable: parsed.orientation180CandidateAvailable === true,
      meanSaturation: Number(parsed.meanSaturation) || 0,
      saturatedPixelRatio: Number(parsed.saturatedPixelRatio) || 0,
      isColorful: parsed.isColorful === true,
      timingsMs: parsed.timingsMs && typeof parsed.timingsMs === 'object' ? parsed.timingsMs : null
    },
    variants: parsed.variants.map(item => ({
      name: item.name,
      buffer: Buffer.from(item.image, 'base64'),
      variantToSource: Array.isArray(item.variantToSource) && item.variantToSource.length === 3 &&
        item.variantToSource.every(row => Array.isArray(row) && row.length === 3 && row.every(Number.isFinite))
        ? item.variantToSource.map(row => row.map(Number)) : null
    }))
  };
}

async function scanDocument(buffer, options = {}) {
  const filter = ['auto', 'original', 'gray', 'bw'].includes(options.filter) ? options.filter : 'auto';
  const parsed = await requestWorker({
    mode: 'scan',
    image: Buffer.from(buffer).toString('base64'),
    filter
  }, 45000);
  if (!parsed || typeof parsed.image !== 'string' || !parsed.image) {
    throw new Error('Output scan tidak memiliki gambar.');
  }
  return {
    buffer: Buffer.from(parsed.image, 'base64'),
    mime: parsed.mime || 'image/jpeg',
    width: Number(parsed.width) || 0,
    height: Number(parsed.height) || 0,
    metadata: {
      filter: parsed.filter || filter,
      detected: parsed.detected === true,
      perspectiveCorrected: parsed.perspectiveCorrected === true,
      deskewDegrees: Number(parsed.deskewDegrees) || 0,
      quad: Array.isArray(parsed.quad) ? parsed.quad : null,
      originalWidth: Number(parsed.originalWidth) || 0,
      originalHeight: Number(parsed.originalHeight) || 0,
      processingMs: Number(parsed.processingMs) || 0
    }
  };
}

function cropAndScaleImages(buffer, crops) {
  const requests = Array.isArray(crops) ? crops : [];
  if (!requests.length) return Promise.resolve([]);
  if (requests.length > 24) return Promise.reject(new Error('Jumlah crop OCR melewati batas 24 area.'));
  return requestWorker({
    mode: 'crop-batch',
    image: Buffer.from(buffer).toString('base64'),
    crops: requests.map(item => ({ rectangle: item.rectangle, scale: item.scale || 2 }))
  }, 20000).then(parsed => {
    if (!Array.isArray(parsed.images) || parsed.images.length !== requests.length || parsed.images.some(item => !item)) {
      throw new Error('Jumlah hasil crop tidak sesuai dengan permintaan.');
    }
    return parsed.images.map(image => Buffer.from(image, 'base64'));
  });
}

function cropAndScaleImage(buffer, rectangle, scale = 2) {
  return cropAndScaleImages(buffer, [{ rectangle, scale }]).then(images => images[0]);
}

function getPreprocessorStatus() {
  return {
    running: Boolean(workerChild && workerChild.exitCode == null && !workerChild.killed),
    pid: workerChild?.pid ?? null,
    startCount: workerStartCount
  };
}

module.exports = { preprocessImage, scanDocument, cropAndScaleImage, cropAndScaleImages, getPreprocessorStatus };
