const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { extractDocumentText } = require('../document-engine');

process.env.DOCOMNI_PADDLE_ENABLED = '0';
const app = require('../server');

async function extractAtMode(baseUrl, fileBytes, mode) {
  const form = new FormData();
  form.append('file', new Blob([fileBytes], { type: 'image/png' }), 'ocr-sample.png');
  form.append('targetFormat', 'txt');
  form.append('ocrMode', mode);
  const startedAt = performance.now();
  const response = await fetch(baseUrl + '/api/extract', { method: 'POST', body: form });
  const elapsedMs = performance.now() - startedAt;
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  assert.equal(data.success, true);
  return { data, elapsedMs };
}

test('Fast and Accurate keep readable text when a JPEG photo is moderately blurred', async t => {
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'docomni-blurred-'));
  t.after(() => fs.rmSync(tempDirectory, { recursive: true, force: true }));
  const sourcePath = path.join(tempDirectory, 'source.jpg');
  const blurredPath = path.join(tempDirectory, 'blurred.jpg');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'receipt-photo-folded-shadow.jpg'), sourcePath);
  const python = process.env.DOCOMNI_PYTHON || 'py';
  const pythonLauncher = /(^|[\\/])py(?:\.exe)?$/i.test(python) || python.toLowerCase() === 'py';
  const script = [
    'import cv2,sys',
    'image=cv2.imread(sys.argv[1])',
    'blurred=cv2.GaussianBlur(image,(0,0),0.8)',
    'cv2.imwrite(sys.argv[2],blurred)'
  ].join('\n');
  const generated = spawnSync(python, [...(pythonLauncher ? ['-3'] : []), '-c', script, sourcePath, blurredPath], { encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr || generated.error?.message);
  const image = fs.readFileSync(blurredPath);
  const fast = await extractDocumentText(image, 'blurred.jpg', { speedMode: true, includeOcrReview: true });
  const accurate = await extractDocumentText(image, 'blurred.jpg', { speedMode: false, includeOcrReview: true });
  assert.ok(fast.text.length > 100);
  assert.ok(accurate.text.length > 100);
  assert.equal(fast.preprocessing.blurDetected, true);
  assert.equal(fast.preprocessing.sharpeningCandidateAvailable, true);
  assert.equal(accurate.preprocessing.blurDetected, true);
  assert.equal(accurate.preprocessing.sharpeningCandidateAvailable, true);
});

test('Accurate retries upside-down photos and maps rotated review boxes back to the source', async t => {
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'docomni-rotate-'));
  t.after(() => fs.rmSync(tempDirectory, { recursive: true, force: true }));
  const sourcePath = path.join(tempDirectory, 'source.png');
  const rotatedPath = path.join(tempDirectory, 'upside-down.jpg');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'ocr-sample.png'), sourcePath);
  const python = process.env.DOCOMNI_PYTHON || 'py';
  const pythonLauncher = /(^|[\\/])py(?:\.exe)?$/i.test(python) || python.toLowerCase() === 'py';
  const script = [
    'import cv2,sys',
    'image=cv2.imread(sys.argv[1])',
    'rotated=cv2.rotate(image,cv2.ROTATE_180)',
    "cv2.imwrite(sys.argv[2],rotated,[int(cv2.IMWRITE_JPEG_QUALITY),95])"
  ].join('\n');
  const generated = spawnSync(python, [...(pythonLauncher ? ['-3'] : []), '-c', script, sourcePath, rotatedPath], { encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr || generated.error?.message);

  const result = await extractDocumentText(fs.readFileSync(rotatedPath), 'upside-down.jpg', {
    speedMode: false, includeOcrReview: true
  });
  assert.match(result.text, /INVOICE TOTAL 12345/);
  assert.equal(result.preprocessing.selectedVariant, 'orientation-180');
  assert.ok(result.preprocessing.candidateDiagnostics.some(item => item.variant === 'orientation-180'));
  const page = result.ocrReview.pages[0];
  assert.equal(page.geometryAligned, true);
  assert.ok(page.words.length > 0);
  assert.ok(page.words.every(word => word.left >= 0 && word.top >= 0 &&
    word.left + word.width <= page.width + 0.01 && word.top + word.height <= page.height + 0.01),
  'mapped review boxes must stay within the original image');
});

test('Extract Text Fast and Accurate modes use the same image and return review evidence', async t => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));

  const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'ocr-sample.png'));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const fast = await extractAtMode(baseUrl, fixture, 'fast');
  const accurate = await extractAtMode(baseUrl, fixture, 'accurate');

  assert.equal(fast.data.ocrMode, 'fast');
  assert.equal(accurate.data.ocrMode, 'accurate');
  assert.equal(fast.data.sourceInfo.ocrModeUsed, 'fast');
  assert.equal(accurate.data.sourceInfo.ocrModeUsed, 'accurate');
  assert.equal(fast.data.sourceInfo.preprocessing.speedMode, true);
  assert.equal(accurate.data.sourceInfo.preprocessing.speedMode, false);
  assert.match(fast.data.result, /INVOICE TOTAL 12345/);
  assert.match(accurate.data.result, /INVOICE TOTAL 12345/);
  assert.ok(Number.isFinite(fast.elapsedMs) && fast.elapsedMs > 0);
  assert.ok(Number.isFinite(accurate.elapsedMs) && accurate.elapsedMs > 0);

  for (const result of [fast.data, accurate.data]) {
    assert.equal(result.rawText, result.ocrReview.rawText);
    assert.equal(result.ocrReview.pages.length, 1);
    const page = result.ocrReview.pages[0];
    assert.equal(page.pageNumber, 1);
    assert.equal(page.engine, 'Tesseract');
    assert.equal(page.geometryAligned, true);
    assert.ok(page.width > 0 && page.height > 0);
    assert.ok(page.words.length > 0, 'review mode must expose observed OCR words and their boxes');
    assert.ok(page.words.every(word =>
      typeof word.text === 'string' &&
      Number.isFinite(word.left) && Number.isFinite(word.top) &&
      Number.isFinite(word.width) && Number.isFinite(word.height) &&
      Number.isFinite(word.confidence)
    ));
    assert.ok(page.words.some(word => word.engine === 'Tesseract'));
  }
});
