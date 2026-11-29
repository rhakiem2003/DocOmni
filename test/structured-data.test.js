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
  extractStructuredData, createStructuredExport
} = require('../structured-data-engine');

const pdfFixture = path.join(__dirname, 'fixtures', 'GAHub-PRD-V2-Astryx-V1-1.pdf');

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
  sheet.addRow(['INV-2', '', '250000']);
  workbook.addWorksheet('Notes').addRow(['Info', 'Value']);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const result = await extractStructuredData(buffer, 'invoices.xlsx');
  assert.equal(result.tables.length, 2);
  assert.deepEqual(result.tables[0].headers, ['Invoice', 'Vendor', 'Amount']);
  assert.deepEqual(result.tables[0].rows[1], ['INV-2', '', '250000']);
  assert.equal(result.tables[0].confidence, null, 'native cell extraction has no OCR confidence metric');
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
  assert.deepEqual(result.tables[0].rows[0], ['Paper', '5', '10000']);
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
  assert.deepEqual(result.tables[0].rows[0], ['Envelope', '25']);
});

test('detects text tables with pipes and keeps consistent columns', () => {
  const tables = detectTablesFromText('| Name | Amount |\n|---|---:|\n| A | 100 |\n| B | 200 |', 'md');
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].headers, ['Name', 'Amount']);
  assert.deepEqual(tables[0].rows, [['A', '100'], ['B', '200']]);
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
  assert.deepEqual(tables[0].rows[1], ['Folder', '2', '25000']);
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
    ['INV-001', 'PT Maju Jaya', '10', '500000'],
    ['INV-002', 'PT Sinar Baru', '5', '275000'],
    ['INV-003', 'CV Sejahtera', '8', '640000']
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
  assert.deepEqual(result.tables[0].rows[0], ['INV-1', 'PT A', '1.500.000', 'barang, kategori A']);
  assert.deepEqual(result.tables[0].rows[1], ['INV-2', 'PT B', '275.000', 'jasa "ekspres"']);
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
