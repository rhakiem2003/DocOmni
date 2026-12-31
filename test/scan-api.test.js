const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.DOCOMNI_BRIDGE_KEY = 'test-bridge-key-1234567890';
const app = require('../server');

const FIXTURE = path.join(__dirname, 'fixtures', 'colored-background-contrast.jpg');

async function startServer(t) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('POST /api/scan detects the document, corrects perspective, and applies filters', async t => {
  const base = await startServer(t);
  const bytes = fs.readFileSync(FIXTURE);

  for (const filter of ['auto', 'original', 'gray', 'bw']) {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'image/jpeg' }), 'foto.jpg');
    form.append('filter', filter);
    const response = await fetch(base + '/api/scan', { method: 'POST', body: form });
    assert.equal(response.status, 200, 'filter ' + filter + ' must succeed');
    const data = await response.json();
    assert.equal(data.success, true);
    assert.equal(data.mime, 'image/jpeg');
    assert.ok(data.width > 0 && data.height > 0);
    assert.equal(data.metadata.filter, filter);
    const image = Buffer.from(data.imageBase64, 'base64');
    assert.ok(image.length > 1000, 'processed image should be returned');
    assert.deepEqual([...image.subarray(0, 3)], [0xff, 0xd8, 0xff], 'processed image must be a JPEG');
    if (filter === 'auto') {
      assert.equal(data.metadata.detected, true, 'document edges must be detected in the sample photo');
      assert.equal(data.metadata.perspectiveCorrected, true);
      assert.ok(Array.isArray(data.metadata.quad) && data.metadata.quad.length === 4);
    }
  }
});

test('POST /api/scan/pdf turns a cleaned scan into a downloadable PDF', async t => {
  const base = await startServer(t);
  const bytes = fs.readFileSync(FIXTURE);
  const scanForm = new FormData();
  scanForm.append('file', new Blob([bytes], { type: 'image/jpeg' }), 'foto.jpg');
  scanForm.append('filter', 'auto');
  const scanRes = await fetch(base + '/api/scan', { method: 'POST', body: scanForm });
  const scan = await scanRes.json();
  const cleaned = Buffer.from(scan.imageBase64, 'base64');

  const pdfForm = new FormData();
  pdfForm.append('file', new Blob([cleaned], { type: 'image/jpeg' }), 'pindai.jpg');
  const pdfRes = await fetch(base + '/api/scan/pdf', { method: 'POST', body: pdfForm });
  assert.equal(pdfRes.status, 200);
  assert.match(pdfRes.headers.get('content-type') || '', /application\/pdf/);
  const pdf = Buffer.from(await pdfRes.arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.ok(pdf.length > 2000, 'PDF should embed the scanned image');
});

test('POST /api/scan rejects missing or non-image uploads', async t => {
  const base = await startServer(t);
  const empty = await fetch(base + '/api/scan', { method: 'POST', body: new FormData() });
  assert.equal(empty.status, 400);

  const badForm = new FormData();
  badForm.append('file', new Blob([Buffer.from('not an image')], { type: 'image/jpeg' }), 'fake.jpg');
  const bad = await fetch(base + '/api/scan', { method: 'POST', body: badForm });
  assert.equal(bad.status, 400, 'a file whose bytes are not a JPEG must be rejected');

  const txtForm = new FormData();
  txtForm.append('file', new Blob([Buffer.from('plain text')], { type: 'text/plain' }), 'notes.txt');
  const txt = await fetch(base + '/api/scan', { method: 'POST', body: txtForm });
  assert.equal(txt.status, 415, 'non-image extensions must be rejected');
});
