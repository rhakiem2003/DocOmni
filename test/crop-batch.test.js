const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { imageSize } = require('image-size');
const { cropAndScaleImages, cropAndScaleImage } = require('../image-preprocessing-engine');

test('batch crop decodes one source into multiple correctly scaled image regions', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'fixtures', 'receipt-photo-held-tilted.jpg'));
  const dimensions = imageSize(source);
  const crops = [
    { rectangle: { left: 10, top: 10, width: 120, height: 60 }, scale: 2 },
    { rectangle: { left: dimensions.width - 140, top: dimensions.height - 80, width: 120, height: 60 }, scale: 3 }
  ];
  const result = await cropAndScaleImages(source, crops);
  assert.equal(result.length, 2);
  assert.deepEqual(imageSize(result[0]), { width: 240, height: 120, type: 'png' });
  assert.deepEqual(imageSize(result[1]), { width: 360, height: 180, type: 'png' });
  assert.ok(result.every(buffer => buffer.length > 1000));
});

test('single crop compatibility wrapper still returns one image buffer', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'fixtures', 'receipt-photo-held-tilted.jpg'));
  const result = await cropAndScaleImage(source, { left: 10, top: 10, width: 120, height: 60 }, 2);
  assert.ok(Buffer.isBuffer(result));
  assert.deepEqual(imageSize(result), { width: 240, height: 120, type: 'png' });
});

test('batch crop returns an empty list without starting Python and rejects more than 24 requests', async () => {
  const source = Buffer.from('not used');
  assert.deepEqual(await cropAndScaleImages(source, []), []);
  const tooMany = Array.from({ length: 25 }, () => ({ rectangle: { left: 0, top: 0, width: 1, height: 1 } }));
  await assert.rejects(cropAndScaleImages(source, tooMany), /melewati batas 24 area/i);
});
