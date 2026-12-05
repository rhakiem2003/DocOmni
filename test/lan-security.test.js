const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');

const token = 'docomni-lan-test-token-0123456789-abcdef';
process.env.DOCOMNI_LAN_TOKEN = token;
const app = require('../server');

function getLanAddress() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.')) return entry.address;
    }
  }
  return null;
}

test('LAN API requires a valid access key while loopback remains available', async t => {
  const address = getLanAddress();
  if (!address) return t.skip('No active LAN IPv4 address on this test machine.');
  const server = app.listen(0, '0.0.0.0');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  const url = 'http://' + address + ':' + port + '/api/convert';

  const denied = await fetch(url, { method: 'POST' });
  assert.equal(denied.status, 401);

  const wrong = await fetch(url, { method: 'POST', headers: { 'X-DocOmni-Access-Key': 'wrong-key' } });
  assert.equal(wrong.status, 401);

  const accepted = await fetch(url, { method: 'POST', headers: { 'X-DocOmni-Access-Key': token } });
  assert.equal(accepted.status, 400);
  assert.match((await accepted.json()).error, /Pilih satu berkas/);

  const local = await fetch('http://127.0.0.1:' + port + '/api/convert', { method: 'POST' });
  assert.equal(local.status, 400);
});
