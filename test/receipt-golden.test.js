const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { extractStructuredData, classifyImageSource } = require('../structured-data-engine');
const { analyzeReceipt, detectReceiptTablesFromText } = require('../receipt-understanding');
const { receiptStructureScore, isReceiptLike } = require('../ocr-engine');

const fixture = path.join(__dirname, 'fixtures', 'warung-pasta.jpg');
const reference = require('./fixtures/warung-pasta.expected.json');

test('image source auto-detection routes high-resolution screen PNGs to Fast and uncertain images to Deep', () => {
  const screenshotHeader = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(screenshotHeader);
  screenshotHeader.writeUInt32BE(13, 8);
  screenshotHeader.write('IHDR', 12);
  screenshotHeader.writeUInt32BE(1920, 16);
  screenshotHeader.writeUInt32BE(1080, 20);
  const screenshot = classifyImageSource(screenshotHeader, '.png');
  assert.equal(screenshot.classification, 'screenshot-like');
  assert.ok(screenshot.confidence >= 0.85);

  const portraitPngHeader = Buffer.from(screenshotHeader);
  portraitPngHeader.writeUInt32BE(1080, 16);
  portraitPngHeader.writeUInt32BE(2400, 20);
  assert.equal(classifyImageSource(portraitPngHeader, '.png').classification, 'photo-or-scan-or-unknown',
    'portrait PNGs may be scanned receipts, so do not auto-route them to Fast');

  const phonePhoto = classifyImageSource(fs.readFileSync(fixture), '.jpg');
  assert.equal(phonePhoto.classification, 'photo-or-scan-or-unknown');
  assert.ok(phonePhoto.confidence < 0.85);

  const unknown = classifyImageSource(Buffer.from('not-an-image'), '.png');
  assert.equal(unknown.classification, 'unknown');
  assert.equal(unknown.confidence, 0);
});

test('receipt analysis parses Indonesian and international decimal/thousands amount formats consistently', () => {
  const idReceipt = analyzeReceipt([
    'Subtotal 1.234,56',
    'PPN 135,80',
    'Total 1.370,36'
  ].join('\n'));
  assert.equal(idReceipt.fields.find(field => field.field === 'subtotal')?.numericValue, 1234.56);
  assert.equal(idReceipt.fields.find(field => field.field === 'tax')?.numericValue, 135.8);
  assert.equal(idReceipt.fields.find(field => field.field === 'total')?.numericValue, 1370.36);
  assert.equal(idReceipt.arithmeticCheck.matches, true);

  const usReceipt = analyzeReceipt([
    'Subtotal 1,234.56',
    'Tax 135.80',
    'Total 1,370.36'
  ].join('\n'));
  assert.equal(usReceipt.fields.find(field => field.field === 'subtotal')?.numericValue, 1234.56);
  assert.equal(usReceipt.arithmeticCheck.matches, true);
});
test('receipt classifier rejects generic invoices and accepts real receipt evidence', () => {
  assert.equal(isReceiptLike('INVOICE TOTAL 12345'), false);
  assert.equal(isReceiptLike('Invoice No\nVendor\nAmount\nINV-001\nPT Maju Jaya\n500000'), false);
  assert.equal(isReceiptLike('Subtotal 63.75\nTax 5.50\nTotal 69.25'), true);
  assert.equal(isReceiptLike('Table # 3\nGuests: 2\n1 Coffee 3.00\nTotal 3.00'), true);
});

test('receipt candidate ranking prefers arithmetic-consistent amounts and penalizes foreign-script OCR noise', () => {
  const accurate = [
    'Warung Pasta', '@ KEMANG', 'Table # 32', 'Guest # 2',
    '1 Cheezy Freezy MH 25.000', '1 Red Bull H 25.000',
    '1 Lemon Tea 11.000', '1 Cappucinno Frozen 19.000',
    'Subtotal 80.000', 'Serv 5% 4.000', 'PB 1 10% 8.400', '4 Total 92.400'
  ].join('\n');
  const noisy = [
    'Warung Pasta', '@ KEMANG', '水京家家水水家水求京家室家木求求车水车家方字术',
    'Table # 32', 'Guest # 2', '1 Cheezy Freezy M 25.000', '1 Red Bull H 25.000',
    '1 Lemon Tea 11.000', '1 Cappucinno 19.000', 'Frozen',
    'Subtotal 80.000', 'Serv 5% 4.000', 'PB 1 10% B.400', '4 Total 92.400'
  ].join('\n');
  const accurateCheck = analyzeReceipt(accurate).arithmeticCheck;
  const noisyCheck = analyzeReceipt(noisy).arithmeticCheck;
  const accurateScore = receiptStructureScore(accurate, 85).score + (accurateCheck.checked ? (accurateCheck.matches ? 14 : -18) : 0);
  const noisyScore = receiptStructureScore(noisy, 95).score +
    (noisyCheck.checked && noisyCheck.basis !== 'includes-inferred-tax'
      ? (noisyCheck.matches ? 14 : -18) : -10);
  assert.equal(accurateCheck.matches, true);
  assert.equal(noisyCheck.basis, 'includes-inferred-tax');
  assert.equal(noisyCheck.matches, true, 'the tax gap may be reconstructed, but this must not count as observed OCR accuracy');
  assert.equal(analyzeReceipt(noisy).reconstruction?.field, 'tax');
  const observedOnlyNoisyScore = receiptStructureScore(noisy, 95).score - 10;
  assert.equal(noisyScore, observedOnlyNoisyScore);
  assert.equal(receiptStructureScore(noisy, 95).foreignScriptNoiseLines, 1);
  assert.ok(accurateScore > noisyScore, 'observed arithmetic evidence must outweigh an inferred component and higher raw OCR confidence');
});

test('receipt item rows survive OCR noise after amounts and ambiguous tax stays raw', () => {
  const text = [
    'Warung Pasta', 'Table # 32', 'Guest # 2',
    '1 Cheezy Freezy HM 25.000 o rr',
    'Red Bull HM 25.000 esis',
    '1 Lemon Tea 11.000',
    '1 Cappucinne Frozen 19.000 BER a tanith',
    'Subtotal 80.000', 'Serv 5% 4.000', 'PB 1 10% B. 400', '4 Total 92.400'
  ].join(String.fromCharCode(10));
  const tables = detectReceiptTablesFromText(text);
  const items = tables.find(table => table.name === 'Receipt Items');
  const totals = tables.find(table => table.name === 'Receipt Totals');
  assert.ok(items);
  assert.equal(items.rows.length, 4);
  assert.deepEqual(items.rows.map(row => row[2]), ['25.000', '25.000', '11.000', '19.000']);
  assert.equal(tables.find(table => table.name === 'Receipt Items').sourceLines[0], '1 Cheezy Freezy HM 25.000 o rr');
  assert.equal(totals.rows.find(row => /PB 1 10%/i.test(row[0]))?.[1], 'B. 400');
  const tax = analyzeReceipt(text).fields.find(field => field.field === 'tax');
  assert.equal(tax.status, 'inferred');
  assert.equal(tax.numericValue, 8400);
});
test('receipt totals prefer a formatted amount over a trailing one-digit OCR fragment', () => {
  const tables = detectReceiptTablesFromText([
    'Warung Pasta',
    '1 Coffee 25.000',
    '1 Tea 25.000',
    '| a BR Subtotal 80.000 3',
    'Sa Kl Serv Sx 4.000',
    'PB 1 10% B. 400'
  ].join('\n'));
  const totals = tables.find(table => table.name === 'Receipt Totals');
  assert.ok(totals);
  assert.equal(totals.rows.find(row => /subtotal/i.test(row[0]))?.[1], '80.000');
  assert.equal(totals.rows.find(row => /PB 1 10%/i.test(row[0]))?.[1], 'B. 400');
});
test('Warung Pasta receipt parser separates items, service, PB1 tax and total', () => {
  const text = [
    'Warung Pasta 411 151', '8 KEMANG ata', 'KEMANG RAYA NO.88',
    'Table # 32', 'Guest # 2',
    '1 Cheezy Freezy MH 25.000', '1 Red Bull H 25.000',
    '1 Lemon Tea 11.000', '1 Cappucinno Frozen 19.000',
    'Subtotal 80.000', 'Serv 5% 4.000', 'PB 1 10% 8.400',
    '4 Total 92.400', 'Monday 16-11-15 16:04:52'
  ].join('\n');
  const analysis = analyzeReceipt(text);
  assert.equal(analysis.metadata.merchant.value, 'Warung Pasta');
  assert.equal(analysis.metadata.branch.value, 'KEMANG');
  assert.equal(analysis.metadata.table.value, '32');
  assert.equal(analysis.metadata.partySize.value, '2');
  assert.equal(analysis.metadata.date.value, '16-11-15');
  assert.equal(analysis.metadata.time.value, '16:04:52');
  assert.equal(analysis.fields.find(x => x.field === 'subtotal').numericValue, 80000);
  assert.equal(analysis.fields.find(x => x.field === 'service').numericValue, 4000);
  assert.equal(analysis.fields.find(x => x.field === 'tax').numericValue, 8400);
  assert.equal(analysis.fields.find(x => x.field === 'total').numericValue, 92400);
  assert.equal(analysis.arithmeticCheck.checked, true);
  assert.equal(analysis.arithmeticCheck.matches, true);

  const tables = detectReceiptTablesFromText(text);
  assert.deepEqual(tables.map(x => x.name), ['Receipt Items', 'Receipt Totals']);
  assert.deepEqual(tables[0].rows.map(row => row[2]), ['25.000', '25.000', '11.000', '19.000']);
  assert.deepEqual(tables[1].rows, [
    ['Subtotal', '80.000'], ['Serv 5%', '4.000'], ['PB 1 10%', '8.400'], ['Total', '92.400']
  ]);
});

test('ambiguous OCR tax amounts are preserved as raw text while a labelled tax gap is separately inferred', () => {
  const text = [
    'Warung Pasta',
    '@ KEMANG',
    'KEMANG RAYA NO.88',
    'P.7193776 F.7193776',
    'Table # 32',
    'Guest # 2',
    '1 Coffee 25.000',
    '1 Tea 25.000',
    'Subtotal 80.000',
    'Serv 5% 4.000',
    'PB 1 10% B.400',
    '4 Total 92.400'
  ].join(String.fromCharCode(10));
  const tables = detectReceiptTablesFromText(text);
  const totals = tables.find(table => table.name === 'Receipt Totals');
  assert.deepEqual(totals.rows, [
    ['Subtotal', '80.000'],
    ['Serv 5%', '4.000'],
    ['PB 1 10%', 'B.400'],
    ['Total', '92.400']
  ]);
  assert.match(totals.warnings.join(' '), /disimpan sebagai teks mentah/);
  const analysis = analyzeReceipt(text);
  const tax = analysis.fields.find(field => field.field === 'tax');
  assert.equal(tax.status, 'inferred');
  assert.equal(tax.origin, 'arithmetic-analysis');
  assert.equal(tax.numericValue, 8400);
  assert.equal(analysis.arithmeticCheck.basis, 'includes-inferred-tax');
  assert.equal(analysis.arithmeticCheck.matches, true);
});

test('Warung Pasta original photo produces four item rows and a reconciled payment summary', async () => {
  const image = fs.readFileSync(fixture);
  const result = await extractStructuredData(image, 'warung-pasta.jpg', { ocrMode: 'deep' });
  assert.equal(result.success, true);
  const items = result.tables.find(table => table.name === 'Receipt Item Dataset');
  const totals = result.tables.find(table => table.name === 'Receipt Totals');
  assert.ok(items, 'normalized Receipt Item Dataset should be present');
  assert.ok(totals, 'Receipt Totals table should be present');
  assert.equal(items.rows.length, 4, JSON.stringify(items.rows));
  assert.equal(items.columnCount, 20);
  assert.deepEqual(items.rows.map(row => row[11]), reference.reference.items.map(row => Number(String(row.amount).replace(/[.,]/g, ''))));
  assert.ok(result.warnings.some(warning => /baris item/i.test(warning)), 'ambiguous item names must be flagged instead of silently corrected');
  const regionRefinements = result.sourceInfo.preprocessing.regionRefinements;
  const cropMetrics = result.sourceInfo.preprocessing.regionCropMetrics;
  assert.ok(cropMetrics, 'Deep receipt OCR must expose crop batching diagnostics');
  assert.equal(cropMetrics.cropProcessCount, cropMetrics.cropRequests > 0 ? 1 : 0,
    'all item-region crops must share at most one Python preprocessing process');
  assert.equal(cropMetrics.batchFallback, false, JSON.stringify(cropMetrics));
  assert.ok(regionRefinements.length > 0, 'each Deep receipt run must retain region-read evidence or an explicit unavailable record');
  assert.ok(regionRefinements.every(item => item.accepted
    ? item.skipped === true || item.supportedByAnotherView === true
    : Boolean(item.reason || item.deferred || item.unavailable || item.supportedByAnotherView === false)),
  'every region-read decision must retain its acceptance basis or review reason');
  assert.deepEqual(totals.rows.map(row => row[1]), [
    reference.reference.subtotal, reference.reference.service, 'B.400', reference.reference.total
  ]);
  const analysis = result.receiptAnalysis;
  assert.equal(analysis.reconstruction?.field, 'tax');
  assert.equal(analysis.reconstruction?.numericValue, 8400);
  assert.equal(analysis.reconstruction?.origin, 'arithmetic-analysis');
  assert.equal(analysis.arithmeticCheck.basis, 'includes-inferred-tax');
  assert.equal(analysis.metadata.merchant.value, reference.reference.merchant);
  assert.equal(analysis.metadata.branch.value, reference.reference.branch);
  assert.equal(analysis.metadata.table.value, reference.reference.table);
  assert.equal(analysis.metadata.partySize.value, reference.reference.guestCount);
  assert.equal(analysis.metadata.date.value, reference.reference.date);
  assert.equal(analysis.metadata.time.value, reference.reference.time);
  assert.equal(analysis.arithmeticCheck.checked, true);
  assert.equal(analysis.arithmeticCheck.matches, true);
  assert.equal(analysis.arithmeticCheck.expectedTotal, 92400);
  assert.equal(result.sourceInfo.preprocessing.selectionMethod, 'receipt-structure-confidence-and-word-quality');
});
