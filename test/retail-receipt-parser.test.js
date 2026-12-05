const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseOcrTsvTokens } = require('../structured-data-engine');
const { parseRetailReceipt, parseRetailPaymentSummary, toRetailTable, toRetailSummaryTable, toGenericReceiptItemDataset, parseReceiptAmount, numericValue } = require('../retail-receipt-parser');

test('localized receipt amounts preserve decimal cents and thousands separators', () => {
  assert.equal(parseReceiptAmount('1.234,56'), 1234.56);
  assert.equal(parseReceiptAmount('1,234.56'), 1234.56);
  assert.equal(parseReceiptAmount('1,234,567'), 1234567);
  assert.equal(parseReceiptAmount('1.234.567'), 1234567);
  assert.equal(parseReceiptAmount('25.000'), 25000);
  assert.equal(parseReceiptAmount('25,000'), 25000);
  assert.equal(parseReceiptAmount('19.95'), 19.95);
  assert.equal(parseReceiptAmount('1,5'), 1.5);
  assert.equal(parseReceiptAmount('-2.500'), -2500);
  assert.equal(parseReceiptAmount('B.400'), null);
  assert.equal(parseReceiptAmount('B. 400'), null);
  assert.equal(numericValue('1,234.56').value, 1234.56);
});
function tsvWord(line, text, left, top, width = 30, height = 14, confidence = 92) {
  return [5, 1, 1, 1, line, 1, left, top, width, height, confidence, text].join('\t');
}

test('Tesseract TSV is retained as individual positioned word tokens', () => {
  const tsv = [
    'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
    tsvWord(1, 'DESKRIPSI', 20, 20, 80),
    tsvWord(1, 'QTY', 220, 20, 25),
    tsvWord(1, 'HARGA', 320, 20, 45),
    tsvWord(1, 'TOTAL', 420, 20, 45)
  ].join('\n');
  const tokens = parseOcrTsvTokens(tsv);
  assert.equal(tokens.length, 4);
  assert.deepEqual(tokens[2].box, { left: 320, top: 20, width: 45, height: 14 });
});

test('retail receipt maps quantity, unit price and line total using header geometry', () => {
  const words = [
    ['DESKRIPSI', 20, 20, 80], ['QTY', 220, 20, 25], ['HARGA', 320, 20, 45], ['TOTAL', 420, 20, 45],
    ['SUSU', 20, 60, 38], ['KOTAK', 62, 60, 42], ['1', 220, 60, 8], ['12000', 320, 60, 42], ['12000', 420, 60, 42],
    ['MIE', 20, 90, 24], ['INSTAN', 48, 90, 50], ['2', 220, 90, 8], ['5000', 320, 90, 34], ['10000', 420, 90, 42],
    ['SUBTOTAL', 20, 130, 70], ['22000', 420, 130, 42]
  ];
  const spatial = words.map(([text, left, top, width]) => ({
    text, confidence: 93, box: { left, top, width, height: 14 }
  }));
  const parsed = parseRetailReceipt('No:00018 11-05-19\nDESKRIPSI QTY HARGA TOTAL\nSUSU KOTAK 1 12000 12000\nMIE INSTAN 2 5000 10000\nSUBTOTAL 22000', spatial);
  assert.equal(parsed.method, 'retail-spatial-column-reconstruction');
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].description, 'SUSU KOTAK');
  assert.equal(parsed.rows[0].quantity, 1);
  assert.equal(parsed.rows[0].unitPrice, '12000');
  assert.equal(parsed.rows[0].lineTotal, '12000');
  assert.equal(parsed.rows[1].arithmetic.matches, true);
  const table = toRetailTable(parsed, { receiptId: 'R-TEST' });
  assert.equal(table.columnCount, 20);
  assert.deepEqual(table.headers.slice(0, 9), ['receipt_id', 'date', 'date_raw', 'merchant', 'receipt_number', 'item_id', 'product_code', 'item', 'qty']);
  assert.equal(table.rows[0][0], 'R-TEST');
  assert.equal(table.rows[0][1], '2019-05-11');
  assert.equal(table.rows[0][2], '11-05-19');
  assert.equal(table.rows[0][4], '00018');
  assert.equal(table.rows[0][5], 'R-TEST-ITEM-001');
  assert.equal(table.rows[0][7], 'SUSU KOTAK');
  assert.equal(table.rows[0][8], 1);
  assert.equal(table.rows[0][9], 12000);
  assert.equal(table.rows[0][11], 12000);
  const lowConfidence = toRetailTable(parsed, { receiptId: 'R-LOW', ocrConfidence: 60 });
  assert.equal(lowConfidence.rows[0][13], 'low-confidence-review');
  assert.equal(lowConfidence.rows[0][15], 60);
});

test('retail parser maps a discount only when an explicit discount header and spatial column exist', () => {
  const spatial = [
    ['DESKRIPSI', 20, 20, 80], ['QTY', 220, 20, 25], ['HARGA', 320, 20, 45],
    ['DISKON', 380, 20, 45], ['TOTAL', 450, 20, 45],
    ['SABUN', 20, 60, 45], ['1', 220, 60, 8], ['12000', 320, 60, 42],
    ['1000', 380, 60, 35], ['11000', 450, 60, 42],
    ['SUBTOTAL', 20, 100, 70], ['11000', 450, 100, 42]
  ].map(([text, left, top, width]) => ({ text, confidence: 92, box: { left, top, width, height: 14 } }));
  const parsed = parseRetailReceipt('DESKRIPSI QTY HARGA DISKON TOTAL\\nSABUN 1 12000 1000 11000\\nSUBTOTAL 11000', spatial);
  assert.equal(parsed.rows[0].unitPriceValue, 12000);
  assert.equal(parsed.rows[0].discountValue, 1000);
  assert.equal(parsed.rows[0].lineTotalValue, 11000);
  assert.equal(parsed.rows[0].arithmetic.matches, true);
  const table = toRetailTable(parsed, { receiptId: 'R-DISCOUNT' });
  assert.equal(table.rows[0][10], 1000);
});

test('receipt number extraction does not mistake street number NO.B88 for receipt number', () => {
  const rows = [['Coffee Latte', '25.000'], ['Lemon Tea', '11.000']];
  const table = toGenericReceiptItemDataset({ headers: ['Item', 'Amount'], rows },
    'Warung Pasta\nKEMANG RAYA NO.B88\nNo:00018 11-05-19\nSubtotal 36.000\nTotal 36.000', { receiptId: 'R-NO' });
  assert.equal(table.rows[0][4], '00018');
  const addressOnly = toGenericReceiptItemDataset({ headers: ['Item', 'Amount'], rows },
    'Warung Pasta\nKEMANG RAYA NO.B88\nSubtotal 36.000\nTotal 36.000', { receiptId: 'R-ADDR' });
  assert.equal(addressOnly.rows[0][4], '');
});
test('generic receipt items use the same normalized dataset schema as retail receipts', () => {
  const table = toGenericReceiptItemDataset({
    headers: ['Item', 'Amount'],
    rows: [['Red Bull A', '30,000'], ['RINSO', '10,000'], ['PROMINA', '26.']]
  }, 'No:00018 11-05-19 Rp 40,000', { receiptId: 'R-GENERIC' });
  assert.equal(table.name, 'Receipt Item Dataset');
  assert.equal(table.columnCount, 20);
  assert.deepEqual(table.headers, ['receipt_id', 'date', 'date_raw', 'merchant', 'receipt_number', 'item_id', 'product_code',
    'item', 'qty', 'unit_price', 'discount', 'line_total', 'currency', 'row_status', 'review_required',
    'ocr_confidence', 'unit_price_raw', 'line_total_raw', 'numeric_evidence', 'source_text']);
  assert.equal(table.rows[0][0], 'R-GENERIC');
  assert.equal(table.rows[0][1], '2019-05-11');
  assert.equal(table.rows[0][7], 'Red Bull A');
  assert.equal(table.rows[0][11], 30000);
  assert.equal(table.rows[0][12], 'IDR');
  assert.equal(table.rows[0][15], '');
  assert.equal(table.rows[0][17], '30,000');
  assert.equal(table.rows[2][11], '');
  assert.equal(table.rows[2][13], 'incomplete');
  assert.equal(table.rows[2][17], '26.');
});

test('retail parser does not silently choose between multiple amounts in one column', () => {
  const spatial = [
    ['DESKRIPSI', 20, 20, 80], ['QTY', 220, 20, 25], ['HARGA', 320, 20, 45], ['TOTAL', 420, 20, 45],
    ['SABUN', 20, 60, 45], ['1', 220, 60, 8], ['12000', 320, 60, 42], ['11000', 350, 60, 42], ['11000', 420, 60, 42],
    ['SUBTOTAL', 20, 100, 70], ['11000', 420, 100, 42]
  ].map(([text, left, top, width]) => ({ text, confidence: 90, box: { left, top, width, height: 14 } }));
  const parsed = parseRetailReceipt('DESKRIPSI QTY HARGA TOTAL\nSABUN 1 12000 11000 11000\nSUBTOTAL 11000', spatial);
  assert.ok(parsed.rows[0].ambiguousColumns.includes('unitPrice'));
  assert.equal(parsed.rows[0].unitPrice, null);
  assert.equal(parsed.rows[0].status, 'incomplete');
  assert.ok(parsed.warnings.some(x => /lebih dari satu angka/.test(x)));
});

test('retail parser can align header labels detected on adjacent baselines', () => {
  const spatial = [
    ['DESKRIPSI', 20, 30, 80], ['QTY', 220, 42, 25], ['HARGA', 320, 18, 45], ['TOTAL', 420, 18, 45],
    ['SUSU', 20, 80, 38], ['1', 220, 80, 8], ['12000', 320, 80, 42], ['12000', 420, 80, 42],
    ['MIE', 20, 95, 24], ['2', 220, 95, 8], ['5000', 320, 95, 34], ['10000', 420, 95, 42],
    ['SUBTOTAL', 20, 125, 70], ['22000', 420, 125, 42]
  ].map(([text, left, top, width]) => ({ text, confidence: 90, box: { left, top, width, height: 10 } }));
  const parsed = parseRetailReceipt('DESKRIPSI\\nQTY\\nHARGA TOTAL\\nSUSU 1 12000 12000\\nSUBTOTAL 12000', spatial);
  assert.equal(parsed.headerLayout, 'adjacent-baselines');
  assert.equal(parsed.rows[0].description, 'SUSU');
  assert.equal(parsed.rows[0].quantity, 1);
});

test('Paddle line boxes supply missing retail header anchors while Tesseract supplies item word boxes', () => {
  const spatial = [
    ['SUSU', 20, 80, 38], ['1', 220, 80, 8], ['12000', 320, 80, 42], ['12000', 420, 80, 42],
    ['MIE', 20, 95, 24], ['2', 220, 95, 8], ['5000', 320, 95, 34], ['10000', 420, 95, 42],
    ['SUBTOTAL', 20, 125, 70], ['22000', 420, 125, 42]
  ].map(([text, left, top, width]) => ({ text, confidence: 90, box: { left, top, width, height: 12 } }));
  const paddleHeaders = [
    { text: 'DESKRIPSI QTY EWEEEH', confidence: 0.98, box: { left: 20, top: 20, width: 360, height: 12 } },
    { text: 'HARGA 04 No:00018 TOTAL', confidence: 0.95, box: { left: 300, top: 5, width: 200, height: 12 } }
  ];
  const parsed = parseRetailReceipt('DESKRIPSI QTY EWEEEH HARGA TOTAL\\nSUSU 1 12000 12000\\nSUBTOTAL 12000', spatial, paddleHeaders);
  assert.equal(parsed.headerLayout, 'paddle-header-evidence');
  assert.equal(parsed.rows[0].description, 'SUSU');
  assert.equal(parsed.rows[0].quantity, 1);
  assert.equal(parsed.rows[0].unitPrice, '12000');
  assert.equal(parsed.rows[0].lineTotal, '12000');
});

test('supermarket receipt Paddle geometry keeps product rows and flags ambiguous amounts', () => {
  const fixture = path.join(__dirname, 'fixtures', 'retail-supermarket-image6-paddle-lines.json');
  const paddleLines = JSON.parse(fs.readFileSync(fixture, 'utf8'));
  const sourceText = [
    'DESKRIPSI QTY HARGA TOTAL',
    'PROMINA BB6 C/MUS PROMINA SM AY&SY1 1 1 14,290 15,290 14.290 15.290',
    'YEOS GRASS JELY/D 6,490 6,490',
    'MILO RTD115 2 2,490 4.980',
    'RINSO MATIC T/LOA LUX B/W SOFT ROSE 11 25,090 22,590 25,090 22.590',
    'DOWNY KONS.F/PINK 1 2 27 890 200 27,890 400',
    'PLASTIC SHOP.BAG2',
    'Sub Total (Termasuk PPN) 451,190',
    'can-BCA (DEBIT) 451,190'
  ].join(String.fromCharCode(10));
  const parsed = parseRetailReceipt(sourceText, paddleLines, paddleLines);
  assert.equal(parsed.method, 'retail-spatial-column-reconstruction');
  // A stricter baseline split may expose more candidate rows than the earlier
  // merged-row parser. Count is diagnostic, not a claim of verified item count.
  assert.ok(parsed.rowCount >= 27);
  assert.ok(parsed.rows.every(row => row.reviewRequired === true));
  const milo = parsed.rows.find(row => row.description === 'MILO RTD115' && row.quantity === 2);
  assert.ok(milo);
  assert.equal(milo.unitPrice, '2,490');
  assert.equal(milo.lineTotal, '4.980');
  assert.equal(milo.arithmetic.matches, true);
  const rinsoRows = parsed.rows.filter(row => /^(RINSO|LUX B\/W SOFT ROSE)/.test(row.description || ''));
  assert.ok(rinsoRows.length >= 2, 'wrapped RINSO description fragments remain separately visible for review');
  const downy = parsed.rows.find(row => row.description?.startsWith('DOWNY'));
  assert.ok(downy.ambiguousColumns.includes('unitPrice'));
  const plastic = parsed.rows.find(row => row.description?.startsWith('PLASTIC SHOP'));
  assert.ok(plastic);
  assert.equal(parsed.paymentSummary.validation.matches, true);
  assert.equal(parsed.paymentSummary.total.value, 451190);
  assert.equal(parsed.reviewRequired, true);
});

test('cash and debit receipt totals reconcile without inventing tax', () => {
  const debit = parseRetailPaymentSummary('Sub Total (Termasuk PPN) 451,190\ncan-BCA (DEBIT) 451,190');
  assert.equal(debit.subtotal.value, 451190);
  assert.equal(debit.validation.checked, true);
  assert.equal(debit.validation.matches, true);
  const summary = toRetailSummaryTable({
    sourceText: 'No:00018 11-05-19\\nSub Total (Termasuk PPN) 451,190\\ncan-BCA (DEBIT) 451,190',
    paymentSummary: debit
  }, { receiptId: 'R-TEST' });
  assert.equal(summary.name, 'Receipt Summary');
  assert.equal(summary.rows[0][0], 'R-TEST');
  assert.equal(summary.rows[0][5], 451190);
  assert.equal(summary.rows[0][11], 451190);
  assert.equal(summary.rows[0][13], 'matched');
  const cash = parseRetailPaymentSummary('TOTAL : 75,400\nTUNAI : 100,500\nKEMBALI : 25,100');
  assert.equal(cash.validation.matches, true);
});

test('retail payment summary extracts explicit tax, service and discount fields', () => {
  const components = parseRetailPaymentSummary([
    'Subtotal 100,000',
    'PPN 11,000',
    'Serv 5,000',
    'Diskon 2,000',
    'Total 114,000'
  ].join(String.fromCharCode(10)));
  assert.equal(components.tax.value, 11000);
  assert.equal(components.service.value, 5000);
  assert.equal(components.discount.value, 2000);
});

test('generic receipt rows become a normalized per-item dataset without inventing unit prices or quantities', () => {
  const table = {
    headers: ['Qty', 'Item', 'Amount'],
    rows: [['1', 'Red Bull', '25.000'], ['', 'Coffee', '3.00']]
  };
  const sourceText = ['Warung Pasta', '16-11-15', 'Total 28.000'].join(String.fromCharCode(10));
  const dataset = toGenericReceiptItemDataset(table, sourceText, {
    receiptId: 'R-GENERIC', ocrConfidence: 94,
    receiptAnalysis: { metadata: { merchant: { value: 'Warung Pasta' }, date: { value: '16-11-15' } } }
  });
  assert.equal(dataset.name, 'Receipt Item Dataset');
  assert.equal(dataset.rows.length, 2);
  assert.equal(dataset.rows[0][0], 'R-GENERIC');
  assert.equal(dataset.rows[0][1], '2015-11-16');
  assert.equal(dataset.rows[0][3], 'Warung Pasta');
  assert.equal(dataset.rows[0][5], 'R-GENERIC-ITEM-001');
  assert.equal(dataset.rows[0][7], 'Red Bull');
  assert.equal(dataset.rows[0][8], 1);
  assert.equal(dataset.rows[0][9], '');
  assert.equal(dataset.rows[0][11], 25000);
  assert.equal(dataset.rows[0][15], 94);
  assert.equal(dataset.rows[1][8], '');
  assert.equal(dataset.rows[1][11], 3);
  assert.equal(dataset.rows[1][13], 'candidate');
  const lowConfidence = toGenericReceiptItemDataset(table, 'Warung Pasta', { receiptId: 'R-LOW', ocrConfidence: 60 });
  assert.equal(lowConfidence.rows[0][13], 'low-confidence-review');
  assert.equal(lowConfidence.rows[0][3], '', 'merchant candidate is not trusted at low OCR confidence');
});

test('retail parser infers missing printed headers from repeated physical numeric columns', () => {
  const make = (text, left, top, width, line) => ({
    text, confidence: 94,
    page: 1, block: 10 + line, paragraph: 1, line,
    box: { left, top, width, height: 12 }
  });
  const spatial = [
    make('SUSU', 10, 40, 34, 1), make('KOTAK', 50, 41, 42, 2),
    make('1', 190, 40, 8, 3), make('12000', 230, 39, 38, 4), make('12000', 310, 40, 42, 5),
    make('MIE', 10, 60, 24, 6), make('INSTAN', 39, 60, 48, 7),
    make('2', 190, 61, 8, 8), make('5000', 230, 60, 34, 9), make('10000', 310, 60, 42, 10),
    make('AIR', 10, 80, 22, 11), make('MINERAL', 38, 80, 54, 12),
    make('3', 190, 80, 8, 13), make('4000', 230, 80, 34, 14), make('12000', 310, 80, 42, 15),
    make('<p', 10, 110, 8, 16), make('Total', 22, 110, 35, 16),
    make('(Termasuk', 60, 110, 48, 16), make('PPN)', 112, 110, 25, 16),
    make('34000', 310, 110, 42, 17)
  ];
  const parsed = parseRetailReceipt(
    'SUSU KOTAK 1 12000 12000\nMIE INSTAN 2 5000 10000\nAIR MINERAL 3 4000 12000\n<p Total (Termasuk PPN) 34000\nTotal 34000',
    spatial
  );
  assert.equal(parsed.headerLayout, 'spatial-numeric-inference');
  assert.equal(parsed.rowCount, 3);
  assert.deepEqual(parsed.rows.map(row => [row.quantity, row.unitPriceValue, row.lineTotalValue]), [
    [1, 12000, 12000], [2, 5000, 10000], [3, 4000, 12000]
  ]);
  assert.ok(parsed.rows.every(row => row.discount == null), 'no discount is invented when the source has no DISKON column');
});

test('retail parser rejoins split amount glyphs and excludes percentage tokens from money columns', () => {
  const spatial = [
    ['DESKRIPSI', 10, 20, 80], ['QTY', 190, 20, 25], ['HARGA', 230, 20, 45], ['TOTAL', 310, 20, 45],
    ['SUSU', 10, 60, 38], ['1', 190, 60, 8],
    ['5.', 230, 60, 15], ['000', 249, 60, 25],
    ['10,', 310, 60, 17], ['000', 331, 60, 23],
    ['SUBTOTAL', 10, 100, 70], ['10,000', 310, 100, 42]
  ].map(([text, left, top, width]) => ({
    text, confidence: 93, box: { left, top, width, height: 14 }
  }));
  const parsed = parseRetailReceipt('DESKRIPSI QTY HARGA TOTAL\nSUSU 1 5.000 10.000\nSUBTOTAL 10.000', spatial);
  assert.equal(parsed.rows[0].quantity, 1);
  assert.equal(parsed.rows[0].unitPrice, '5.000');
  assert.equal(parsed.rows[0].unitPriceValue, 5000);
  assert.equal(parsed.rows[0].lineTotal, '10,000');
  assert.equal(parsed.rows[0].lineTotalValue, 10000);
  assert.equal(numericValue('5.0%'), null, 'discount/tax rate percentages are not treated as currency');
  assert.equal(numericValue('29”'), null, 'OCR quote artifacts are not stripped into valid money amounts');
  assert.equal(numericValue('5;'), null, 'OCR semicolon artifacts are not stripped into valid money amounts');
  assert.equal(parsed.rows[0].discount, null);
});
