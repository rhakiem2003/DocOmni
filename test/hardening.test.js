const test = require('node:test');
const assert = require('node:assert/strict');
const { buildDatasetTable, sanitizeOcrNumericCell, detectReceiptTablesFromText } = require('../structured-data-engine');
const app = require('../server');

async function withServer(run) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  try {
    return await run('http://127.0.0.1:' + server.address().port);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('numeric normalization keeps words and scientific notation as text and flags them for review', () => {
  const table = buildDatasetTable('Amounts', [
    ['Item', 'Amount'],
    ['A', '100'],
    ['B', '200'],
    ['C', 'Sale'],
    ['D', '1e3'],
    ['E', 'O.O'],
    ['F', 'l2O.OOO']
  ]);
  const rows = Object.fromEntries(table.rows.map(row => [row[0], row[1]]));
  assert.equal(rows.A, 100);
  assert.equal(rows.B, 200);
  assert.equal(rows.C, 'Sale', 'an ordinary word must never be rewritten as a number');
  assert.equal(rows.D, '1e3', 'scientific notation must not be mangled into 13/123');
  assert.equal(rows.E, 0, 'glyph-only OCR digits still normalize');
  assert.equal(rows.F, 120000);
  const reviewSources = table.reviewCells.map(cell => cell.sourceValue).sort();
  assert.deepEqual(reviewSources, ['1e3', 'Sale']);
});

test('sanitizeOcrNumericCell only repairs glyph-only tokens', () => {
  assert.equal(sanitizeOcrNumericCell('Sale', { numericColumn: true }).number, null);
  assert.equal(sanitizeOcrNumericCell('1e3', { numericColumn: true }).number, null);
  assert.equal(sanitizeOcrNumericCell('S0.OOO', { numericColumn: true }).number, 50000);
  assert.equal(sanitizeOcrNumericCell('Rp 12.500', { numericColumn: true }).number, 12500);
});

test('receipt amount parsing understands euro and pound symbols', () => {
  const tables = detectReceiptTablesFromText([
    'Cafe Demo',
    '1 Coffee 12.50',
    '2 Tea 25.00',
    'Subtotal €37.50',
    'Total €37.50'
  ].join('\n'));
  const items = tables.find(table => table.name === 'Receipt Items');
  const totals = tables.find(table => table.name === 'Receipt Totals');
  assert.ok(items, 'item rows must be detected for euro receipts');
  assert.deepEqual(items.rows.map(row => row[2]), ['12.50', '25.00']);
  assert.ok(totals, 'totals must be detected for euro receipts');
  assert.deepEqual(totals.rows.map(row => row[1]), ['37.50', '37.50']);
});

test('CORS rejects other localhost ports and foreign origins but accepts same-origin requests', async () => {
  await withServer(async base => {
    const same = await fetch(base + '/api/health', { headers: { Origin: base } });
    assert.equal(same.status, 200);
    assert.equal(same.headers.get('access-control-allow-origin'), base);

    for (const origin of ['http://localhost:8080', 'http://127.0.0.1:9999', 'https://evil.example', 'null']) {
      const response = await fetch(base + '/api/health', { headers: { Origin: origin } });
      assert.equal(response.status, 403, origin + ' must be rejected');
      assert.equal(response.headers.get('access-control-allow-origin'), null);
    }
  });
});

test('export endpoint rejects unsupported formats with 400', async () => {
  await withServer(async base => {
    const response = await fetch(base + '/api/extract-data/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'pdf', tables: [{ headers: ['a'], rows: [['1']] }] })
    });
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.equal(body.success, false);
    assert.match(body.error, /Format ekspor tidak didukung/);
  });
});
