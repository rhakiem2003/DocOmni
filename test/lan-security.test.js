const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');

process.env.DOCOMNI_BRIDGE_KEY = 'test-bridge-key-1234567890';
const app = require('../server');

function getLanAddress() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.')) return entry.address;
    }
  }
  return null;
}

const KEY = process.env.DOCOMNI_BRIDGE_KEY;

test('APK key is required for every non-loopback request', async t => {
  const address = getLanAddress();
  if (!address) return t.skip('No active LAN IPv4 address on this test machine.');
  const server = app.listen(0, '0.0.0.0');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const base = 'http://' + address + ':' + port;

  const deniedPage = await fetch(base + '/');
  assert.equal(deniedPage.status, 403, 'the UI must not load without the APK cookie');
  assert.match(await deniedPage.text(), /APK DocOmni/);

  const deniedApi = await fetch(base + '/api/convert', { method: 'POST' });
  assert.equal(deniedApi.status, 403);
  assert.match((await deniedApi.json()).error, /APK DocOmni/);

  const deniedKey = await fetch(base + '/api/bridge/token', {
    headers: { 'x-docomni-key': 'wrong-key' }
  });
  assert.equal(deniedKey.status, 403, 'a wrong key must not issue a token');

  const probeDenied = await fetch(base + '/api/client-check');
  assert.equal(probeDenied.status, 403, 'probe requires the key too');

  const probeAllowed = await fetch(base + '/api/client-check', {
    headers: { 'x-docomni-key': KEY }
  });
  assert.equal(probeAllowed.status, 200);
  assert.equal((await probeAllowed.json()).authorized, true);

  const tokenRes = await fetch(base + '/api/bridge/token', {
    headers: { 'x-docomni-key': KEY }
  });
  assert.equal(tokenRes.status, 200);
  const token = (await tokenRes.json()).token;
  assert.ok(token && typeof token === 'string');

  const consume = await fetch(base + '/api/bridge/consume?token=' + encodeURIComponent(token), {
    redirect: 'manual'
  });
  assert.equal(consume.status, 302, 'a valid token must redeem into a session');
  const cookies = consume.headers.getSetCookie();
  assert.equal(cookies.length, 1);
  assert.match(cookies[0], /^docomni_grant=/);
  assert.match(cookies[0], /HttpOnly/i);
  const cookie = cookies[0].split(';')[0];

  const replay = await fetch(base + '/api/bridge/consume?token=' + encodeURIComponent(token), {
    redirect: 'manual'
  });
  assert.equal(replay.status, 401, 'a token must not be reusable');

  const allowedPage = await fetch(base + '/', { headers: { cookie } });
  assert.equal(allowedPage.status, 200, 'the redeemed cookie unlocks the UI');

  const allowedApi = await fetch(base + '/api/convert', {
    method: 'POST',
    headers: { cookie }
  });
  assert.equal(allowedApi.status, 400);
  assert.match((await allowedApi.json()).error, /Pilih satu berkas/);

  const forged = await fetch(base + '/', { headers: { cookie: 'docomni_grant=forged.value' } });
  assert.equal(forged.status, 403, 'a forged cookie must be rejected');

  const health = await fetch(base + '/api/health');
  assert.equal(health.status, 200, 'health stays open for diagnostics');

  const local = await fetch('http://127.0.0.1:' + port + '/api/convert', { method: 'POST' });
  assert.equal(local.status, 400, 'the processing computer itself stays allowed');
});
