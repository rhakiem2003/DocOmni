const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { Document, Paragraph, Table, TableRow, TableCell, Packer } = require('docx');
const PptxGenJS = require('pptxgenjs');
const { analyzeReceipt } = require('../receipt-understanding');
const {
  parseCsvText, detectTablesFromText, parseOcrTsv, detectOcrTables, detectReceiptTablesFromText,
  extractStructuredData, createStructuredExport, buildDatasetTable, sanitizeOcrNumericCell, validateFinancialStatementTables
} = require('../structured-data-engine');

const pdfFixture = path.join(__dirname, 'fixtures', 'GAHub-PRD-V2-Astryx-V1-1.pdf');

test('normalizes OCR number glyphs only in columns supported by numeric evidence', () => {
  assert.equal(sanitizeOcrNumericCell('S.000').number, 5000);
  assert.equal(sanitizeOcrNumericCell('O500').number, 500);
  assert.equal(sanitizeOcrNumericCell('l.250').number, 1250);
  assert.equal(sanitizeOcrNumericCell('e.250').number, 3250);
  assert.equal(sanitizeOcrNumericCell('S').number, 5);
  assert.equal(sanitizeOcrNumericCell('O').number, 0);
  assert.equal(sanitizeOcrNumericCell('Webapp PWA').number, null);
  assert.equal(sanitizeOcrNumericCell('$1,000', { numericColumn: true }).number, 1000);
  assert.equal(sanitizeOcrNumericCell('AMOUNT S.000', { numericColumn: true }).number, 5000);
  const table = buildDatasetTable('Statement', [
    ['Account ID', "REAL. DES' 2025", 'Amount', 'Date'],
    ['001234', 'S.000', 'l.250', '2025-12-31'],
    ['000045', 'O500', 'e.250', '2025-12-30']
  ], { headerDetected: true, reviewRequired: true });
  assert.deepEqual(table.rows, [
    ['001234', 5000, 1250, '2025-12-31'],
    ['000045', 500, 3250, '2025-12-30']
  ]);
  assert.deepEqual(table.numericColumns, [1, 2]);
  assert.equal(table.numericNormalization.corrections.length, 4);
  const labels = buildDatasetTable('Labels', [['Description'], ['Webapp PWA'], ['Milo']], { headerDetected: true });
  assert.deepEqual(labels.rows, [['Webapp PWA'], ['Milo']]);
  assert.deepEqual(labels.numericColumns, []);
});

test('validates financial statement equations and flags mismatched cells', () => {
  const balance = buildDatasetTable('Neraca', [
    ['Keterangan', "REAL. DES' 2023", "REAL. DES' 2024"],
    ['TOTAL AKTIVA', '1000', '1200'],
    ['TOTAL PASSIVA', '1000', '1100'],
    ['Laba tahun berjalan', '500', '600']
  ], { headerDetected: true, reviewRequired: true });
  const income = buildDatasetTable('Laba Rugi', [
    ['Keterangan', "REAL. DES' 2023", "REAL. DES' 2024"],
    ['Total Pendapatan Gross Angkutan', '1000', '1200'],
    ['Total Biaya Langsung', '600', '700'],
    ['Laba Kotor', '400', '500'],
    ['Laba Setelah Pajak', '500', '550']
  ], { headerDetected: true, reviewRequired: true });
  const validation = validateFinancialStatementTables([balance, income]);
  assert.equal(validation.status, 'review');
  assert.equal(validation.checks.length, 6);
  assert.equal(validation.checks.filter(item => item.status === 'review').length, 2);
  assert.ok(balance.reviewCells.some(item => item.checkId === 'assets-equal-passiva' && item.columnIndex === 2));
  assert.ok(balance.reviewCells.some(item => item.checkId === 'after-tax-equal-current-year' && item.columnIndex === 2));
  assert.ok(income.reviewCells.some(item => item.checkId === 'after-tax-equal-current-year' && item.columnIndex === 2));
  assert.equal(income.reviewCells.some(item => item.checkId === 'gross-profit-equation'), false);
});

test('financial validation review flags clear when corrected values satisfy all equations', () => {
  const balance = buildDatasetTable('Neraca', [
    ['Keterangan', '2025'], ['Total Aktiva', '1000'], ['Total Passiva', '900'], ['Laba tahun berjalan', '500']
  ], { headerDetected: true });
  const income = buildDatasetTable('Laba Rugi', [
    ['Keterangan', '2025'], ['Total Pendapatan', '1200'], ['Total Biaya Langsung', '700'], ['Laba Kotor', '500'], ['Laba Setelah Pajak', '450']
  ], { headerDetected: true });
  const first = validateFinancialStatementTables([balance, income]);
  assert.equal(first.status, 'review');
  assert.ok(balance.reviewRequired);
  assert.ok(income.reviewRequired);
  balance.rows.find(row => row[0] === 'Total Passiva')[1] = 1000;
  balance.rows.find(row => row[0] === 'Laba tahun berjalan')[1] = 450;
  income.rows.find(row => row[0] === 'Laba Setelah Pajak')[1] = 450;
  const second = validateFinancialStatementTables([balance, income]);
  assert.equal(second.status, 'passed');
  assert.equal(balance.reviewCells.some(cell => cell.type === 'financial-validation'), false);
  assert.equal(income.reviewCells.some(cell => cell.type === 'financial-validation'), false);
  assert.equal(balance.reviewRequired, false);
  assert.equal(income.reviewRequired, false);
});

test('financial validation marks unavailable formula results for review instead of treating them as passed', () => {
  const balance = buildDatasetTable('Neraca', [
    ['Keterangan', '2025'],
    ['Total Aktiva', '=SUM(B4:B8)'],
    ['Total Passiva', '1000']
  ], { headerDetected: true, reviewRequired: true });
  const validation = validateFinancialStatementTables([balance]);
  assert.equal(validation.status, 'review');
  assert.equal(validation.checks[0].status, 'not-checkable');
  assert.ok(balance.reviewCells.some(cell => cell.checkId === 'assets-equal-passiva' && cell.rowIndex === 0 && cell.columnIndex === 1));
});

test('XLSX exports numbers as numeric cells and highlights cells that fail financial validation', async () => {
  const balance = buildDatasetTable('Neraca', [
    ['Keterangan', '2025'], ['TOTAL AKTIVA', '1200'], ['TOTAL PASSIVA', '1100'], ['Laba tahun berjalan', '500']
  ], { headerDetected: true, reviewRequired: true });
  const income = buildDatasetTable('Laba Rugi', [
    ['Keterangan', '2025'], ['Total Pendapatan', '1200'], ['Total Biaya Langsung', '700'], ['Laba Kotor', '500'], ['Laba Setelah Pajak', '550']
  ], { headerDetected: true, reviewRequired: true });
  const output = await createStructuredExport('xlsx', [balance, income], { filename: 'financial.pdf', type: 'pdf' });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(output.dataBase64, 'base64'));
  const sheet = workbook.getWorksheet('Neraca');
  assert.equal(sheet.getCell('B2').value, 1200);
  assert.equal(typeof sheet.getCell('B2').value, 'number');
  assert.equal(sheet.getCell('B2').numFmt, '#,##0');
  assert.equal(sheet.getCell('B2').fill.fgColor.argb, 'FFFFE4EC');
  const review = workbook.getWorksheet('Cell Review');
  assert.ok(review);
  assert.equal(review.getCell('A2').value, 'Neraca');
});

test('parses CSV quotes, escaped quotes, embedded delimiters, and CRLF', () => {
  const parsed = parseCsvText('Name,Amount,Description\r\nAlpha,123,"item, with comma"\r\nBeta,"2,500","say ""hello"""');
  assert.deepEqual(parsed.rows, [
    ['Name', 'Amount', 'Description'],
    ['Alpha', '123', 'item, with comma'],
    ['Beta', '2,500', 'say "hello"']
  ]);
});

test('detects real tabular rows in the project PDF without inventing cells', async () => {
  const result = await extractStructuredData(fs.readFileSync(pdfFixture), 'GAHub-PRD-V2-Astryx-V1-1.pdf');
  assert.equal(result.success, true);
  assert.equal(result.tables.length, 1);
  assert.deepEqual(result.tables[0].headers, ['Platform', 'Keputusan', 'Alasan Singkat']);
  assert.equal(result.tables[0].rows.length, 4);
  assert.deepEqual(result.tables[0].rows[0], [
    'Webapp PWA', 'PILIH V1', 'HP + laptop + tablet, update sekali, print via browser'
  ]);
  assert.equal(result.tables[0].reviewRequired, true);
});

test('extracts XLSX worksheets as separate typed-layout datasets and retains blank middle cells', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Invoices');
  sheet.addRow(['Invoice', 'Vendor', 'Amount']);
  sheet.addRow(['INV-1', 'PT A', '150000']);
  sheet.addRow(['INV-2', '', 250000]);
  workbook.addWorksheet('Notes').addRow(['Info', 'Value']);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const result = await extractStructuredData(buffer, 'invoices.xlsx');
  assert.equal(result.tables.length, 2);
  assert.deepEqual(result.tables[0].headers, ['Invoice', 'Vendor', 'Amount']);
  assert.deepEqual(result.tables[0].rows[1], ['INV-2', '', 250000]);
  assert.equal(result.tables[0].confidence, null, 'native cell extraction has no OCR confidence metric');
});

test('finds worksheet headers after title rows and validates financial statements across sheets', async () => {
  const workbook = new ExcelJS.Workbook();
  const balance = workbook.addWorksheet('Neraca PT Example');
  balance.addRow(['', 'PT Example']);
  balance.addRow(['', 'NERACA']);
  balance.addRow(['', '(dalam ribuan Rp)']);
  balance.addRow(['', 'Keterangan', "REAL. DES' 2024", "REAL. DES' 2025"]);
  balance.addRow(['', 'Total Aktiva', '1000', '1200']);
  balance.addRow(['', 'Total Passiva', '1000', '1100']);
  balance.addRow(['', 'Laba tahun berjalan', '300', '450']);
  const income = workbook.addWorksheet('Laba Rugi PT Example');
  income.addRow(['', 'PT Example']);
  income.addRow(['', 'LABA RUGI']);
  income.addRow(['', '(dalam ribuan Rp)']);
  income.addRow(['', 'Keterangan', "REAL. DES' 2024", "REAL. DES' 2025"]);
  income.addRow(['', 'Total Pendapatan Gross Angkutan', '1000', '1200']);
  income.addRow(['', 'Total Biaya Langsung', '600', '650']);
  income.addRow(['', 'Laba Kotor', '400', '550']);
  income.addRow(['', 'Laba Setelah Pajak', '300', '400']);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const result = await extractStructuredData(buffer, 'financial-statements.xlsx');
  assert.deepEqual(result.tables[0].headers, ['Keterangan', "REAL. DES' 2024", "REAL. DES' 2025"]);
  assert.deepEqual(result.tables[1].headers, ['Keterangan', "REAL. DES' 2024", "REAL. DES' 2025"]);
  assert.equal(result.tables[0].source.headerRowIndex, 4);
  assert.equal(result.tables[0].rows.find(row => row[0] === 'Total Aktiva')[2], 1200);
  assert.equal(typeof result.tables[0].rows.find(row => row[0] === 'Total Aktiva')[2], 'number');
  assert.equal(result.financialValidation.status, 'review');
  assert.equal(result.financialValidation.checks.length, 6);
  assert.equal(result.financialValidation.checks.filter(item => item.status === 'review').length, 2);
  assert.ok(result.tables[0].reviewCells.some(cell => cell.checkId === 'assets-equal-passiva' && cell.columnIndex === 2));
  assert.ok(result.tables[1].reviewCells.some(cell => cell.checkId === 'after-tax-equal-current-year' && cell.columnIndex === 2));
});

test('extracts native DOCX table cell boundaries', async () => {
  const table = new Table({
    rows: [
      new TableRow({ children: ['Item', 'Qty', 'Price'].map(value => new TableCell({ children: [new Paragraph(value)] })) }),
      new TableRow({ children: ['Paper', '5', '10000'].map(value => new TableCell({ children: [new Paragraph(value)] })) })
    ]
  });
  const doc = new Document({ sections: [{ children: [new Paragraph('Invoice'), table] }] });
  const buffer = await Packer.toBuffer(doc);
  const result = await extractStructuredData(buffer, 'invoice.docx');
  assert.equal(result.tables.length, 1);
  assert.deepEqual(result.tables[0].headers, ['Item', 'Qty', 'Price']);
  assert.deepEqual(result.tables[0].rows[0], ['Paper', 5, 10000]);
});

test('extracts native PPTX table rows and cells', async () => {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  const slide = pptx.addSlide();
  slide.addTable([
    [{ text: 'Product' }, { text: 'Quantity' }],
    [{ text: 'Envelope' }, { text: '25' }]
  ], { x: 1, y: 1, w: 6, h: 2 });
  const buffer = await pptx.write({ outputType: 'nodebuffer' });
  const result = await extractStructuredData(Buffer.from(buffer), 'stock.pptx');
  assert.equal(result.tables.length, 1);
  assert.deepEqual(result.tables[0].headers, ['Product', 'Quantity']);
  assert.deepEqual(result.tables[0].rows[0], ['Envelope', 25]);
});

test('detects text tables with pipes and keeps consistent columns', () => {
  const tables = detectTablesFromText('| Name | Amount |\n|---|---:|\n| A | 100 |\n| B | 200 |', 'md');
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].headers, ['Name', 'Amount']);
  assert.deepEqual(tables[0].rows, [['A', 100], ['B', 200]]);
});

test('reconstructs OCR table cells from word positions and preserves rows', () => {
  const tsv = [
    'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
    '5\t1\t1\t1\t1\t1\t40\t30\t60\t20\t96\tItem',
    '5\t1\t1\t1\t1\t2\t180\t30\t45\t20\t95\tQty',
    '5\t1\t1\t1\t1\t3\t300\t30\t55\t20\t94\tPrice',
    '5\t1\t1\t1\t2\t1\t40\t70\t65\t20\t96\tPaper',
    '5\t1\t1\t1\t2\t2\t180\t70\t20\t20\t95\t5',
    '5\t1\t1\t1\t2\t3\t300\t70\t50\t20\t94\t10000',
    '5\t1\t1\t1\t3\t1\t40\t110\t70\t20\t96\tFolder',
    '5\t1\t1\t1\t3\t2\t180\t110\t20\t20\t95\t2',
    '5\t1\t1\t1\t3\t3\t300\t110\t50\t20\t94\t25000'
  ].join('\n');
  const lines = parseOcrTsv(tsv);
  assert.equal(lines.length, 3);
  const tables = detectOcrTables(tsv);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].headers, ['Item', 'Qty', 'Price']);
  assert.deepEqual(tables[0].rows[1], ['Folder', 2, 25000]);
  assert.equal(tables[0].reviewRequired, true);
});

test('exports all tables to real XLSX worksheets and adds extraction notes', async () => {
  const tables = [
    { name: 'Invoices', headers: ['Invoice', 'Amount'], rows: [['INV-1', '100']], warnings: [], extractionMethod: 'native', confidence: 0.99, reviewRequired: false },
    { name: 'Vendors', headers: ['Vendor', 'City'], rows: [['PT A', 'Depok']], warnings: [], extractionMethod: 'native', confidence: 0.99, reviewRequired: false }
  ];
  const output = await createStructuredExport('xlsx', tables, { filename: 'source.pdf', type: 'pdf' });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(output.dataBase64, 'base64'));
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ['Invoices', 'Vendors', 'Extraction Notes']);
  assert.equal(workbook.getWorksheet('Invoices').getCell('A2').value, 'INV-1');
  assert.equal(workbook.getWorksheet('Invoices').getCell('B2').value, 100);
  assert.equal(workbook.getWorksheet('Invoices').getCell('B2').numFmt, '#,##0');
  assert.equal(workbook.getWorksheet('Vendors').getCell('B2').value, 'Depok');
});

test('exports only the selected CSV table, includes BOM, and neutralizes spreadsheet formulas', async () => {
  const tables = [
    { name: 'One', headers: ['Name', 'Formula'], rows: [['Alpha', '=1+1']] },
    { name: 'Two', headers: ['City'], rows: [['Depok']] }
  ];
  const output = await createStructuredExport('csv', tables, { filename: 'report.pdf' }, 0);
  const csv = Buffer.from(output.dataBase64, 'base64').toString('utf8');
  assert.equal(output.filename, 'report_1.csv');
  assert.ok(csv.charCodeAt(0) === 0xFEFF);
  assert.match(csv, /' =1\+1|,'=1\+1/);
  assert.doesNotMatch(csv, /Depok/);
});

test('exports OCR dataset amounts as numeric XLSX cells and keeps negative numeric CSV values usable', async () => {
  const tables = [{
    name: 'Receipt Item Dataset',
    headers: ['receipt_id', 'item', 'qty', 'unit_price', 'discount', 'line_total', 'untrusted_text'],
    rows: [['R-1', 'Red Bull A', 2, 15000, -1000, 29000, '=1+1']]
  }];
  const xlsx = await createStructuredExport('xlsx', tables, { filename: 'receipt.jpg' });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(xlsx.dataBase64, 'base64'));
  const sheet = workbook.getWorksheet('Receipt Item Dataset');
  assert.equal(sheet.getCell('C2').value, 2);
  assert.equal(typeof sheet.getCell('C2').value, 'number');
  assert.equal(sheet.getCell('D2').value, 15000);
  assert.equal(sheet.getCell('E2').value, -1000);
  assert.equal(sheet.getCell('F2').value, 29000);
  assert.equal(sheet.getCell('G2').value, "'=1+1");

  const csv = await createStructuredExport('csv', tables, { filename: 'receipt.jpg' }, 0);
  const text = Buffer.from(csv.dataBase64, 'base64').toString('utf8');
  assert.match(text, /,2,15000,-1000,29000,'=1\+1/);
});

test('exports JSON with source metadata and every table', async () => {
  const tables = [{ name: 'Data', headers: ['X'], rows: [['1']] }];
  const output = await createStructuredExport('json', tables, { filename: 'data.csv' });
  const parsed = JSON.parse(Buffer.from(output.dataBase64, 'base64').toString('utf8'));
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.source.filename, 'data.csv');
  assert.equal(parsed.tables[0].rows[0][0], '1');
});

test('rejects unsupported file extensions', async () => {
  await assert.rejects(extractStructuredData(Buffer.from('x'), 'payload.exe'), /Unsupported structured data file type/);
});

test('extracts a real clean image table with OCR and marks it for manual review', async () => {
  const imagePath = path.join(__dirname, 'fixtures', 'ocr-table.png');
  const result = await extractStructuredData(fs.readFileSync(imagePath), 'ocr-table.png');
  assert.equal(result.tables.length, 1);
  assert.deepEqual(result.tables[0].headers, ['Invoice No', 'Vendor', 'Qty', 'Amount']);
  assert.deepEqual(result.tables[0].rows, [
    ['INV-001', 'PT Maju Jaya', 10, 500000],
    ['INV-002', 'PT Sinar Baru', 5, 275000],
    ['INV-003', 'CV Sejahtera', 8, 640000]
  ]);
  assert.equal(result.tables[0].reviewRequired, true);
  assert.ok(result.tables[0].confidence > 0.85 && result.tables[0].confidence <= 1);
  assert.match(result.tables[0].warnings.join(' '), /OCR/);
});

test('extracts a semicolon-delimited CSV without splitting quoted currency or commas', async () => {
  const csv = '\uFEFFInvoice;Vendor;Amount;Description\r\nINV-1;PT A;1.500.000;"barang, kategori A"\r\nINV-2;PT B;275.000;"jasa ""ekspres"""';
  const result = await extractStructuredData(Buffer.from(csv, 'utf8'), 'invoices.csv');
  assert.equal(result.tables.length, 1);
  assert.deepEqual(result.tables[0].headers, ['Invoice', 'Vendor', 'Amount', 'Description']);
  assert.deepEqual(result.tables[0].rows[0], ['INV-1', 'PT A', 1500000, 'barang, kategori A']);
  assert.deepEqual(result.tables[0].rows[1], ['INV-2', 'PT B', 275000, 'jasa "ekspres"']);
});

test('XLSX export reserves the extraction-notes worksheet name and sanitizes forbidden sheet characters', async () => {
  const tables = [
    { name: 'Extraction Notes', headers: ['A'], rows: [['x']] },
    { name: 'Bad/Name[1]', headers: ['B'], rows: [['y']] }
  ];
  const output = await createStructuredExport('xlsx', tables, { filename: 'tables.pdf' });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(output.dataBase64, 'base64'));
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), [
    'Extraction Notes 2', 'Bad Name 1', 'Extraction Notes'
  ]);
});

test('parses receipt line items, totals, and gratuity into separate reviewable tables', () => {
  const text = [
    'Long Beach, CA 90804',
    'Server: Francis Station: 3',
    'Table: BII Guests: 2',
    '1 Coffee 3.00',
    '2 Lunch 45.90',
    'SUB TOTAL: 51.90',
    'Tax 1: 4.68',
    '20% 13.85',
    'Thank you for dining with us 1'
  ].join('\n');
  const tables = detectReceiptTablesFromText(text);
  assert.deepEqual(tables.map(table => table.name), ['Receipt Items', 'Receipt Totals', 'Other Amounts']);
  assert.deepEqual(tables[0].rows, [['1', 'Coffee', '3.00'], ['2', 'Lunch', '45.90']]);
  assert.deepEqual(tables[1].rows, [['SUB TOTAL:', '51.90'], ['Tax 1:', '4.68']]);
  assert.deepEqual(tables[2].rows, [['20%', '13.85']]);
  assert.ok(tables.every(table => table.reviewRequired));
});

test('reconstructs only a uniquely solvable missing tax amount and labels it as analysis', () => {
  const result = analyzeReceipt('Subtotal 8.00\nTax\nTotal 10.00');
  assert.equal(result.reconstruction.field, 'tax');
  assert.equal(result.reconstruction.value, '2.00');
  assert.equal(result.reconstruction.status, 'inferred');
  assert.equal(result.reconstruction.origin, 'arithmetic-analysis');
  assert.equal(result.reconstruction.analysisConfidence, null);
  assert.equal(result.reconstruction.confidenceLevel, 'high');
  assert.match(result.reconstruction.note, /Nominal tidak terbaca/);
  assert.equal(result.fields.find(field => field.field === 'tax').status, 'inferred');
});

test('does not invent a tax label when only subtotal and total are known', () => {
  const result = analyzeReceipt('Subtotal 8.00\nTotal 10.00');
  assert.equal(result.reconstruction.label, 'Unallocated difference');
  assert.equal(result.reconstruction.value, '2.00');
  assert.match(result.reconstruction.note, /jenis komponennya tidak terbukti/);
});

test('does not reconstruct when other charges may explain the difference', () => {
  const result = analyzeReceipt('Subtotal 80.000\nServ 5% 4.000\nPB 1 10% 8.400\nTotal 92.400');
  assert.equal(result.reconstruction, null);
  assert.equal(result.arithmeticCheck.checked, true);
  assert.equal(result.arithmeticCheck.matches, true);
});

test('does not reconstruct when payment components conflict or repeat', () => {
  const result = analyzeReceipt('Subtotal 8.00\nSubtotal 9.00\nTotal 10.00');
  assert.equal(result.reconstruction, null);
  assert.equal(result.duplicates.length, 1);
});

test('checks arithmetic consistency and preserves a mismatch instead of correcting OCR', () => {
  const result = analyzeReceipt('Subtotal 8.00\nTax 1.00\nTotal 10.00');
  assert.equal(result.arithmeticCheck.checked, true);
  assert.equal(result.arithmeticCheck.matches, false);
  assert.equal(result.reconstruction, null);
});

test('selects the unique subtotal OCR candidate that satisfies the payment equation', () => {
  const result = analyzeReceipt([
    'Sub Total: 63.75',
    '3 Tax: 5.50',
    'Sub Total: 69.25',
    'A 04/25 17:42 TOTAL: 69.25'
  ].join('\n'));
  assert.equal(result.fields.find(field => field.field === 'subtotal').value, '63.75');
  assert.equal(result.fields.find(field => field.field === 'subtotal').status, 'reconciled');
  assert.equal(result.arithmeticCheck.matches, true);
  assert.equal(result.reconciledComponents[0].alternatives.length, 1);
  assert.equal(result.duplicates.length, 1);
});

test('exports receipt analysis and reconstruction provenance in a separate XLSX sheet', async () => {
  const analysis = analyzeReceipt('Subtotal 8.00\nTax\nTotal 10.00');
  const output = await createStructuredExport('xlsx', [
    { name: 'Receipt Items', headers: ['Item', 'Amount'], rows: [['Coffee', '8.00']] }
  ], { filename: 'receipt.jpg', type: 'jpg', receiptAnalysis: analysis });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(output.dataBase64, 'base64'));
  const sheet = workbook.getWorksheet('Receipt Analysis');
  assert.ok(sheet);
  assert.equal(sheet.getCell('A3').value, 'tax');
  assert.equal(sheet.getCell('C3').value, '2.00');
  assert.equal(sheet.getCell('D3').value, 'inferred');
  assert.match(String(sheet.getCell('G3').value), /Pajak = Total - Subtotal/);
});
