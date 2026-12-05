const test = require('node:test');
const assert = require('node:assert/strict');
const {
  detectFinancialTable,
  buildNumericCropTargets,
  applyNumericCropResults,
  applyDescriptionCropResults,
  parseNumber
} = require('../ocr-table-engine');

function makeInvoiceRows() {
  const row = (y, items, size = 8) => ({ y, size, items });
  const item = (x, width, text, confidence = 95) => ({ x, width, text, confidence });
  return [
    row(576, [
      item(91, 52, 'Description'), item(349, 18, 'Qty'),
      item(401, 19, 'Unit'), item(423, 22, 'price'), item(492, 37, 'Amount')
    ]),
    row(556, [
      item(91, 11, 'A4'), item(105, 26, 'copier'), item(135, 27, 'paper,'),
      item(165, 10, '75'), item(178, 20, 'gsm,'), item(202, 22, 'ream'),
      item(227, 9, 'of'), item(238, 15, '500'), item(356, 10, '20'),
      item(412, 33, '¥285.00', 60), item(488, 41, '5,700.00', 40)
    ]),
    row(536, [
      item(91, 38, 'Ballpoint'), item(132, 22, 'pens,'), item(159, 20, 'blue,'),
      item(182, 15, 'box'), item(201, 9, 'of'), item(212, 10, '50'),
      item(360, 6, '4'), item(412, 33, '420.00', 40), item(488, 41, '1,680.00', 45)
    ]),
    row(517, [
      item(91, 45, 'Lever-arch'), item(140, 19, 'files,'), item(162, 13, 'A4,'),
      item(179, 20, 'pack'), item(201, 9, 'of'), item(212, 10, '10'),
      item(360, 6, '3'), item(412, 33, '¥899.00'), item(488, 41, '¥2,697.00')
    ]),
    row(497, [
      item(91, 51, 'Whiteboard'), item(145, 38, 'markers,'), item(186, 39, 'assorted,'),
      item(229, 20, 'pack'), item(251, 16, 'of'), item(264, 5, '4'),
      item(360, 6, '6'), item(412, 34, '£160.00', 35), item(496, 33, '¥960.00')
    ]),
    row(477, [
      item(91, 20, 'Desk'), item(115, 43, 'organiser,'), item(162, 25, 'mesh,'),
      item(191, 22, 'black'), item(360, 6, '5'), item(412, 33, '349.00'),
      item(488, 41, '?1,745.00')
    ]),
    row(457, [
      item(91, 24, 'Sticky'), item(119, 25, 'notes,'), item(148, 10, '76'),
      item(160, 4, 'x'), item(168, 10, '76'), item(181, 18, 'mm,'),
      item(203, 19, 'pack'), item(226, 9, 'of'), item(238, 9, '12'),
      item(360, 6, '8'), item(412, 34, '$240.00'), item(488, 41, '¥1,920.00')
    ]),
    row(430, [item(432, 37, 'Subtotal'), item(484, 48, '¥14,702.00')])
  ];
}

test('header-aware scan table reconstruction keeps all six item rows and four columns', () => {
  const rows = makeInvoiceRows();
  const table = detectFinancialTable(rows, { pageWidthPoints: 595.4, pageHeightPoints: 842 });
  assert.ok(table);
  assert.equal(table.dataRows.length, 6);
  assert.equal(table.block.rows.length, 7);
  assert.deepEqual(table.block.rows[1], ['A4 copier paper, 75 gsm, ream of 500', '20', '¥285.00', '5,700.00']);
  assert.match(table.block.rows[6][0], /Sticky notes, 76 x 76 mm/);
  assert.deepEqual(table.diagnostics.consumedRowIndexes, [0, 1, 2, 3, 4, 5, 6]);
});

test('missing quantity glyphs still receive a coordinate-based crop target', () => {
  const table = detectFinancialTable(makeInvoiceRows(), { pageWidthPoints: 595.4, pageHeightPoints: 842 });
  const targets = buildNumericCropTargets(table, { width: 1221, height: 1706 });
  assert.equal(targets.length, 18);
  const quantityTargets = targets.filter(target => target.key === 'qty');
  assert.equal(quantityTargets.length, 6);
  assert.ok(quantityTargets.every(target => target.rectangle.width > 0 && target.rectangle.height > 0));
});

test('numeric crop results update only OCR-read values and require arithmetic evidence for weak cells', () => {
  const table = detectFinancialTable(makeInvoiceRows(), { pageWidthPoints: 595.4, pageHeightPoints: 842 });
  const targets = buildNumericCropTargets(table, { width: 1221, height: 1706 });
  const values = [
    ['20', 97], ['285.00', 96], ['5,700.00', 0],
    ['4', 96], ['420.00', 58], ['1,680.00', 40],
    ['3', 92], ['899.00', 96], ['2,697.00', 96],
    ['6', 95], ['160.00', 96], ['960.00', 0],
    ['5', 95], ['349.00', 0], ['1,745.00', 96],
    ['8', 96], ['240.00', 96], ['1,920.00', 96]
  ];
  const diagnostics = applyNumericCropResults(table, targets, values.map(([text, confidence]) => ({ text, confidence })));
  assert.equal(diagnostics.acceptedCount, 18);
  assert.equal(diagnostics.rejectedCount, 0);
  assert.equal(diagnostics.arithmeticValidatedRows, 6);
  assert.deepEqual(table.block.rows[1], ['A4 copier paper, 75 gsm, ream of 500', '20', '285.00', '5,700.00']);
  assert.deepEqual(table.block.rows[6], ['Sticky notes, 76 x 76 mm, pack of 12', '8', '240.00', '1,920.00']);
});

test('low-confidence invalid arithmetic never overwrites original money values', () => {
  const rows = makeInvoiceRows();
  const table = detectFinancialTable(rows, { pageWidthPoints: 595.4, pageHeightPoints: 842 });
  const targets = buildNumericCropTargets(table, { width: 1221, height: 1706 });
  const results = targets.map(target => {
    const correct = target.key === 'qty' ? '20' : target.key === 'unitPrice' ? '285.00' : '6,700.00';
    return { text: correct, confidence: 20 };
  });
  const diagnostics = applyNumericCropResults(table, targets, results);
  assert.equal(diagnostics.rejectedCount, 18);
  assert.equal(diagnostics.reviewRequiredCount, 18);
  assert.equal(table.block.rows[1][2], '¥285.00');
  assert.equal(table.block.rows[1][3], '5,700.00');
});

test('description crop refinement accepts supported missing words but removes trailing one-character noise', () => {
  const table = detectFinancialTable(makeInvoiceRows(), { pageWidthPoints: 595.4, pageHeightPoints: 842 });
  const targets = [{ rowIndex: 0, original: 'A4 copier paper, 75 gsm, of 500' }];
  const diagnostics = applyDescriptionCropResults(table, targets, [
    { text: 'A4 copier paper, 75 gsm, ream of 500 f:', confidence: 95 }
  ]);
  assert.equal(diagnostics.acceptedCount, 1);
  assert.equal(table.dataRows[0].description, 'A4 copier paper, 75 gsm, ream of 500');
  assert.equal(table.block.rows[1][0], 'A4 copier paper, 75 gsm, ream of 500');
});


test('parses Indonesian and international number formats without swapping decimal and thousands separators', () => {
  assert.equal(parseNumber('Rp 1.234,00'), 1234);
  assert.equal(parseNumber('Rp 1.234.567,00'), 1234567);
  assert.equal(parseNumber('1,234.00'), 1234);
  assert.equal(parseNumber('1,680.00'), 1680);
  assert.equal(parseNumber('5.700.000'), 5700000);
  assert.equal(parseNumber('(1.234,00)'), -1234);
  assert.equal(parseNumber('0,125'), 0.125);
  assert.equal(parseNumber('1.234.56'), null);
});

test('financial table detector recognizes Indonesian invoice column headers', () => {
  const row = (y, items) => ({ y, size: 9, items });
  const item = (x, width, text) => ({ x, width, text, confidence: 95 });
  const rows = [
    row(600, [
      item(70, 30, 'Nama'), item(105, 42, 'Barang'),
      item(300, 20, 'Qty'), item(360, 35, 'Harga'),
      item(400, 42, 'Satuan'), item(470, 45, 'Jumlah')
    ]),
    row(575, [
      item(70, 35, 'Buku'), item(110, 34, 'Tulis'),
      item(300, 8, '2'), item(360, 45, '1.234,00'),
      item(470, 45, '2.468,00')
    ]),
    row(552, [
      item(70, 34, 'Pulpen'), item(110, 35, 'Gel'),
      item(300, 8, '3'), item(360, 45, '2.500,00'),
      item(470, 45, '7.500,00')
    ]),
    row(520, [item(390, 48, 'Subtotal'), item(470, 55, '9.968,00')])
  ];
  const table = detectFinancialTable(rows, { pageWidthPoints: 595.4, pageHeightPoints: 842 });
  assert.ok(table);
  assert.equal(table.dataRows.length, 2);
  assert.deepEqual(table.block.rows[1], ['Buku Tulis', '2', '1.234,00', '2.468,00']);
  assert.deepEqual(table.block.rows[2], ['Pulpen Gel', '3', '2.500,00', '7.500,00']);
  assert.equal(parseNumber(table.dataRows[0].unitPrice), 1234);
  assert.equal(parseNumber(table.dataRows[0].amount), 2468);
});
