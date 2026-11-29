const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { preprocessImage } = require('../image-preprocessing-engine');

for (const fixture of ['receipt-photo-held-tilted.jpg', 'receipt-photo-folded-shadow.jpg']) {
  test('preprocesses public real-world receipt photo: ' + fixture, async () => {
    const buffer = fs.readFileSync(path.join(__dirname, 'fixtures', fixture));
    const result = await preprocessImage(buffer);
    assert.ok(result.metadata.width > 0);
    assert.ok(result.metadata.height > 0);
    assert.ok(Number.isFinite(result.metadata.deskewDegrees));
    assert.ok(result.variants.length >= 2);
    assert.deepEqual(result.variants.slice(0, 2).map(item => item.name), ['clahe-denoised', 'adaptive-threshold']);
    if (fixture === 'receipt-photo-held-tilted.jpg' || fixture === 'receipt-photo-folded-shadow.jpg') {
      assert.ok(result.variants.every(item => item.buffer.length > 1000));
    }
    for (const variant of result.variants) assert.ok(variant.buffer.length > 1000);
  });
}
