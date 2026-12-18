const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');

process.env.DOCOMNI_BRIDGE_KEY = 'test-bridge-key-ip-flow';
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

test('the APK key works with any browser User-Agent and issues a session', async t => {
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
  const genericAgent = 'Mozilla/5.0 browser without device model';

  const before = await fetch(base + '/', { headers: { 'user-agent': genericAgent } });
  assert.equal(before.status, 403, 'no access before token redemption');

  const tokenRes = await fetch(base + '/api/bridge/token', {
    headers: { 'user-agent': genericAgent, 'x-docomni-key': KEY }
  });
  assert.equal(tokenRes.status, 200);
  const token = (await tokenRes.json()).token;

  const consume = await fetch(base + '/api/bridge/consume?token=' + encodeURIComponent(token), {
    redirect: 'manual',
    headers: { 'user-agent': genericAgent }
  });
  assert.equal(consume.status, 302);
  const cookie = consume.headers.getSetCookie()[0].split(';')[0];

  const page = await fetch(base + '/', { headers: { 'user-agent': genericAgent, cookie } });
  assert.equal(page.status, 200, 'the APK key is independent of User-Agent');
});
