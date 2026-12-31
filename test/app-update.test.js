const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

process.env.DOCOMNI_BRIDGE_KEY = 'test-bridge-key-1234567890';
const app = require('../server');

const KEY = process.env.DOCOMNI_BRIDGE_KEY;
const RELEASE_META = path.join(__dirname, '..', 'android-bridge', 'release.json');
const RELEASE_APK = path.join(__dirname, '..', 'android-bridge', 'DocOmniBridge.apk');

function getLanAddress() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.')) return entry.address;
    }
  }
  return null;
}

test('APK auto-update endpoints are key-gated and serve the published release', async t => {
  if (!fs.existsSync(RELEASE_META) || !fs.existsSync(RELEASE_APK)) {
    return t.skip('Release APK/manifest belum dipublikasikan (jalankan npm run publish:apk).');
  }
  const meta = JSON.parse(fs.readFileSync(RELEASE_META, 'utf8'));
  const apkBytes = fs.readFileSync(RELEASE_APK);
  assert.equal(crypto.createHash('sha256').update(apkBytes).digest('hex'), meta.sha256);
  assert.equal(apkBytes.length, meta.size);

  const server = app.listen(0, '0.0.0.0');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const local = 'http://127.0.0.1:' + port;

  const versionNoKey = await fetch(local + '/api/app/version');
  assert.equal(versionNoKey.status, 403, 'version metadata requires the APK key');
  const downloadNoKey = await fetch(local + '/api/app/download');
  assert.equal(downloadNoKey.status, 403, 'APK download requires the APK key');

  const wrongKey = await fetch(local + '/api/app/version', {
    headers: { 'x-docomni-key': 'wrong-key' }
  });
  assert.equal(wrongKey.status, 403);

  const versionRes = await fetch(local + '/api/app/version', {
    headers: { 'x-docomni-key': KEY }
  });
  assert.equal(versionRes.status, 200);
  const version = await versionRes.json();
  assert.equal(version.success, true);
  assert.equal(version.versionCode, meta.versionCode);
  assert.equal(version.versionName, meta.versionName);
  assert.equal(version.sha256, meta.sha256);
  assert.equal(version.size, meta.size);
  assert.equal(version.url, '/api/app/download');

  const download = await fetch(local + '/api/app/download', {
    headers: { 'x-docomni-key': KEY }
  });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-type') || '', /android\.package-archive/);
  const downloaded = Buffer.from(await download.arrayBuffer());
  assert.equal(downloaded.length, meta.size);
  assert.equal(crypto.createHash('sha256').update(downloaded).digest('hex'), meta.sha256);
  assert.ok(downloaded.subarray(0, 2).toString('latin1') === 'PK', 'served file must be a ZIP/APK');

  const address = getLanAddress();
  if (address) {
    const base = 'http://' + address + ':' + port;
    const lanNoKey = await fetch(base + '/api/app/version');
    assert.equal(lanNoKey.status, 403, 'non-loopback requests without the key must be rejected');
    const lanWithKey = await fetch(base + '/api/app/version', {
      headers: { 'x-docomni-key': KEY }
    });
    assert.equal(lanWithKey.status, 200, 'the APK key alone unlocks version checks over LAN');
  }
});
