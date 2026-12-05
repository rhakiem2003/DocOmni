const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { preprocessImage, getPreprocessorStatus } = require('../image-preprocessing-engine');

for (const fixture of ['receipt-photo-held-tilted.jpg', 'receipt-photo-folded-shadow.jpg']) {
  test('preprocesses public real-world receipt photo: ' + fixture, async () => {
    const buffer = fs.readFileSync(path.join(__dirname, 'fixtures', fixture));
    const result = await preprocessImage(buffer);
    assert.ok(result.metadata.width > 0);
    assert.ok(result.metadata.height > 0);
    assert.ok(Number.isFinite(result.metadata.deskewDegrees));
    assert.ok(Number.isFinite(result.metadata.meanSaturation));
    assert.ok(result.metadata.saturatedPixelRatio >= 0 && result.metadata.saturatedPixelRatio <= 1);
    assert.equal(typeof result.metadata.isColorful, 'boolean');
    assert.ok(Number.isFinite(result.metadata.timingsMs?.totalMs));
    assert.ok(Number.isFinite(result.metadata.timingsMs?.documentGeometryMs));
    assert.ok(Number.isFinite(result.metadata.timingsMs?.illuminationMs));
    assert.ok(result.variants.length >= 2);
    assert.deepEqual(result.variants.slice(0, 2).map(item => item.name), ['clahe-denoised', 'adaptive-threshold']);
    assert.ok(result.variants.every(item => item.buffer.length > 1000));
  });
}

test('photo analysis detects a strongly colored document background before OCR layout selection', async () => {
  const buffer = fs.readFileSync(path.join(__dirname, 'fixtures', 'colored-background-contrast.jpg'));
  const result = await preprocessImage(buffer, { fastMode: true, photoFastMode: true });
  assert.ok(result.metadata.meanSaturation > 100);
  assert.ok(result.metadata.saturatedPixelRatio > 0.75);
  assert.equal(result.metadata.isColorful, true);
});

test('OpenCV preprocessing reuses one worker for consecutive photo requests', async () => {
  const firstBuffer = fs.readFileSync(path.join(__dirname, 'fixtures', 'receipt-photo-held-tilted.jpg'));
  const secondBuffer = fs.readFileSync(path.join(__dirname, 'fixtures', 'receipt-photo-folded-shadow.jpg'));
  await preprocessImage(firstBuffer, { fastMode: true });
  const firstPid = getPreprocessorStatus().pid;
  const startsAfterFirst = getPreprocessorStatus().startCount;
  assert.ok(firstPid);
  await preprocessImage(secondBuffer, { fastMode: true });
  const afterSecond = getPreprocessorStatus();
  assert.equal(afterSecond.pid, firstPid);
  assert.equal(afterSecond.startCount, startsAfterFirst);
});
