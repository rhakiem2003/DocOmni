const { spawn } = require('node:child_process');
const path = require('node:path');

function preprocessImage(buffer, options = {}) {
  const python = process.env.DOCOMNI_PYTHON || 'py';
  const script = path.join(__dirname, 'image-preprocessing.py');
  const payload = JSON.stringify({ image: Buffer.from(buffer).toString('base64'), fastMode: options.fastMode === true });

  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-3', script], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const stdout = [];
    const stderr = [];
    const maxOutputBytes = 80 * 1024 * 1024;
    let outputBytes = 0;
    let settled = false;

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };

    const timer = setTimeout(() => {
      child.kill();
      finish(new Error('Preprocessing gambar melewati batas waktu 60 detik.'));
    }, 60000);

    child.stdout.on('data', chunk => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutputBytes) {
        child.kill();
        finish(new Error('Output preprocessing terlalu besar.'));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', chunk => {
      if (Buffer.concat(stderr).length < 128 * 1024) stderr.push(chunk);
    });
    child.on('error', error => finish(new Error('Python/OpenCV tidak dapat dijalankan: ' + error.message)));
    child.on('close', code => {
      if (settled) return;
      const output = Buffer.concat(stdout).toString('utf8');
      if (code !== 0) {
        const detail = Buffer.concat(stderr).toString('utf8') || output || 'OpenCV preprocessing gagal';
        finish(new Error(detail.trim().slice(0, 700)));
        return;
      }
      try {
        const parsed = JSON.parse(output);
        if (parsed.error) throw new Error(parsed.error);
        finish(null, {
          metadata: {
            width: parsed.width,
            height: parsed.height,
            originalWidth: parsed.originalWidth,
            originalHeight: parsed.originalHeight,
            perspectiveCorrected: Boolean(parsed.perspectiveCorrected),
            deskewDegrees: Number(parsed.deskewDegrees) || 0
          },
          variants: parsed.variants.map(item => ({
            name: item.name,
            buffer: Buffer.from(item.image, 'base64')
          }))
        });
      } catch (error) {
        finish(new Error('Output preprocessing tidak valid: ' + error.message));
      }
    });
    child.stdin.on('error', error => {
      if (error.code !== 'EPIPE') finish(new Error('Gagal mengirim gambar ke OpenCV: ' + error.message));
    });
    child.stdin.end(payload);
  });
}

function cropAndScaleImages(buffer, crops) {
  const requests = Array.isArray(crops) ? crops : [];
  if (!requests.length) return Promise.resolve([]);
  if (requests.length > 24) return Promise.reject(new Error('Jumlah crop OCR melewati batas 24 area.'));
  const python = process.env.DOCOMNI_PYTHON || 'py';
  const script = path.join(__dirname, 'image-preprocessing.py');
  const payload = JSON.stringify({
    mode: 'crop-batch',
    image: Buffer.from(buffer).toString('base64'),
    crops: requests.map(item => ({ rectangle: item.rectangle, scale: item.scale || 2 }))
  });
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-3', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    let size = 0;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error('Batch crop OCR melewati batas waktu.'));
    }, 20000);
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 80 * 1024 * 1024) {
        child.kill();
        finish(new Error('Output batch crop OCR terlalu besar.'));
      } else stdout.push(chunk);
    });
    child.stderr.on('data', chunk => { if (Buffer.concat(stderr).length < 32 * 1024) stderr.push(chunk); });
    child.on('error', error => finish(new Error('Python batch crop OCR tidak dapat dijalankan: ' + error.message)));
    child.on('close', code => {
      if (settled) return;
      const output = Buffer.concat(stdout).toString('utf8');
      if (code !== 0) {
        finish(new Error((Buffer.concat(stderr).toString('utf8') || output || 'Batch crop OCR gagal').trim().slice(0, 500)));
        return;
      }
      try {
        const parsed = JSON.parse(output);
        if (parsed.error) throw new Error(parsed.error);
        if (!Array.isArray(parsed.images) || parsed.images.length !== requests.length || parsed.images.some(item => !item)) {
          throw new Error('Jumlah hasil crop tidak sesuai dengan permintaan.');
        }
        finish(null, parsed.images.map(image => Buffer.from(image, 'base64')));
      } catch (error) {
        finish(new Error('Hasil batch crop tidak valid: ' + error.message));
      }
    });
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') finish(error); });
    child.stdin.end(payload);
  });
}

function cropAndScaleImage(buffer, rectangle, scale = 2) {
  return cropAndScaleImages(buffer, [{ rectangle, scale }]).then(images => images[0]);
}

module.exports = { preprocessImage, cropAndScaleImage, cropAndScaleImages };
