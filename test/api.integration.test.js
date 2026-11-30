const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const ExcelJS = require('exceljs');
const app = require('../server');

const fixture = path.join(__dirname, 'fixtures', 'GAHub-PRD-V2-Astryx-V1-1.pdf');

test('POST /api/convert returns a real DOCX file without an extracted-text preview', async t => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(fixture)], { type: 'application/pdf' }), 'GAHub-PRD-V2-Astryx-V1-1.pdf');
  form.append('targetFormat', 'docx');

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/convert`, {
    method: 'POST',
    body: form
  });
  const data = await response.json();

  assert.equal(response.status, 200);
  assert.equal(data.success, true);
  assert.equal(data.result, '');
  assert.equal(data.contentDisplay, 'none');
  assert.equal(data.download.filename, 'GAHub-PRD-V2-Astryx-V1-1_converted.docx');
  assert.equal(Buffer.from(data.download.dataBase64, 'base64').subarray(0, 2).toString(), 'PK');
  const mammoth = require('mammoth');
  const docx = await mammoth.extractRawText({ buffer: Buffer.from(data.download.dataBase64, 'base64') });
  assert.match(docx.value, /GAHub/);
  assert.match(docx.value, /Perbandingan Platform/);
});


test('POST /api/convert in preserve mode creates an EDITABLE DOCX rebuilt from text positions', async t => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const source = fs.readFileSync(fixture);
  const form = new FormData();
  form.append('file', new Blob([source], { type: 'application/pdf' }), 'GAHub-PRD-V2-Astryx-V1-1.pdf');
  form.append('targetFormat', 'docx');
  form.append('conversionMode', 'preserve');

  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/convert', {
    method: 'POST', body: form
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.success, true);
  assert.equal(data.result, '');
  assert.equal(data.contentDisplay, 'none');
  assert.equal(data.sourceInfo.conversionMode, 'preserve-layout');
  assert.equal(data.sourceInfo.layoutPreserved, true);
  assert.equal(data.sourceInfo.editableText, true);
  assert.equal(data.sourceInfo.pageCount, 2);
  assert.equal(data.download.layoutMethod, 'editable-layout-rebuild');
  assert.equal(data.download.pageCount, 2);
  assert.equal(Buffer.from(data.download.dataBase64, 'base64').subarray(0, 2).toString(), 'PK');
  const AdmZip = require('adm-zip');
  const zip = new AdmZip(Buffer.from(data.download.dataBase64, 'base64'));
  // No full-page images: the point of preserve now is an editable document.
  assert.equal(zip.getEntries().filter(entry => /^word\/media\/image.*\.png$/i.test(entry.entryName)).length, 0);
  const documentXml = zip.getEntry('word/document.xml').getData().toString('utf8');
  assert.ok(documentXml.includes('<w:tbl>'), 'platform comparison table must be a real Word table');
  assert.match(documentXml, /GAHub/);
  const mammoth = require('mammoth');
  const text = await mammoth.extractRawText({ buffer: Buffer.from(data.download.dataBase64, 'base64') });
  assert.match(text.value, /Perbandingan Platform/, 'headings must be selectable text');
  assert.match(text.value, /Keputusan/, 'table header cells must be readable text');
  assert.match(text.value, /Alasan Singkat/, 'table header cells must be readable text');
});

test('POST /api/convert to Excel creates one worksheet for the whole document', async t => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(fixture)], { type: 'application/pdf' }), 'GAHub-PRD-V2-Astryx-V1-1.pdf');
  form.append('targetFormat', 'xlsx');
  form.append('conversionMode', 'editable');
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/convert', {
    method: 'POST', body: form
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.success, true);
  assert.equal(data.result, '');
  assert.equal(data.conversionInfo.mode, 'document-workbook');
  assert.equal(data.conversionInfo.singleSheet, true);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(data.download.dataBase64, 'base64'));
  assert.equal(workbook.worksheets.length, 1);
  assert.equal(workbook.worksheets[0].name, 'GAHub-PRD-V2-Astryx-V1-1');
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.getCell('A1').value, 'GAHub');
  let tableHeaderFound = false;
  sheet.eachRow(row => {
    const values = row.values.slice(1).map(String);
    if (values.includes('Platform') && values.includes('Keputusan') && values.includes('Alasan Singkat')) tableHeaderFound = true;
  });
  assert.ok(tableHeaderFound, 'the tab-delimited table row must keep its cells in one row');
  assert.ok(sheet.rowCount > 5);
});

test('POST /api/convert to Excel keeps every source row in the single sheet', async t => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const rows = ['Invoice,Vendor,Amount'];
  for (let index = 1; index <= 25; index++) {
    rows.push(`INV-${index},PT Vendor ${index},${index}000`);
  }
  const form = new FormData();
  form.append('file', new Blob([rows.join('\r\n')], { type: 'text/csv' }), 'twenty-five-invoices.csv');
  form.append('targetFormat', 'xlsx');
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/convert', {
    method: 'POST', body: form
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.success, true);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(data.download.dataBase64, 'base64'));
  assert.equal(workbook.worksheets.length, 1);
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.name, 'twenty-five-invoices');
  assert.deepEqual(sheet.getRow(1).values.slice(1), ['Invoice', 'Vendor', 'Amount']);
  assert.equal(sheet.getRow(2).getCell(1).value, 'INV-1');
  assert.equal(sheet.getRow(26).getCell(1).value, 'INV-25');
});

test('POST /api/convert with same source and target format returns an unchanged byte copy', async t => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const source = fs.readFileSync(fixture);
  const form = new FormData();
  form.append('file', new Blob([source], { type: 'application/pdf' }), 'same.pdf');
  form.append('targetFormat', 'pdf');
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/convert', {
    method: 'POST', body: form
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.success, true);
  assert.equal(data.result, '');
  assert.equal(data.contentDisplay, 'none');
  assert.equal(data.sourceInfo.conversionMode, 'copy-original');
  assert.deepEqual(Buffer.from(data.download.dataBase64, 'base64'), source);
});
test('POST /api/convert rejects fake PDF data instead of fabricating document text', async t => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const form = new FormData();
  form.append('file', new Blob(['this is not a PDF'], { type: 'application/pdf' }), 'fake.pdf');
  form.append('targetFormat', 'docx');

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/convert`, {
    method: 'POST',
    body: form
  });
  const data = await response.json();

  assert.equal(response.status, 400);
  assert.equal(data.success, false);
  assert.match(data.error, /tidak cocok/);
});

test('POST /api/extract-data returns editable structured tables from the real PDF', async t => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(fixture)], { type: 'application/pdf' }), 'GAHub-PRD-V2-Astryx-V1-1.pdf');
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/extract-data', {
    method: 'POST', body: form
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.success, true);
  assert.equal(data.tables.length, 1);
  assert.deepEqual(data.tables[0].headers, ['Platform', 'Keputusan', 'Alasan Singkat']);
  assert.equal(data.tables[0].rows.length, 4);
  assert.equal(data.tables[0].reviewRequired, true);

  const exportResponse = await fetch('http://127.0.0.1:' + server.address().port + '/api/extract-data/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: 'xlsx',
      tables: data.tables,
      sourceInfo: data.sourceInfo,
      selectedTableIndex: 0
    })
  });
  const exported = await exportResponse.json();
  assert.equal(exportResponse.status, 200);
  assert.equal(exported.success, true);
  assert.match(exported.download.filename, /\.xlsx$/);
  assert.equal(Buffer.from(exported.download.dataBase64, 'base64').subarray(0, 2).toString(), 'PK');
});

test('POST /api/extract-data/batch creates one summary row per uploaded document', async t => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const form = new FormData();
  form.append('files', new Blob(['Invoice;Vendor;Amount\\r\\nINV-1;PT A;1500000'], { type: 'text/csv' }), 'invoice-a.csv');
  form.append('files', new Blob(['Invoice;Vendor;Amount\\r\\nINV-2;PT B;275000'], { type: 'text/csv' }), 'invoice-b.csv');
  form.append('outputMode', 'receipt-summary');
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/extract-data/batch', {
    method: 'POST', body: form
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.success, true);
  assert.equal(data.sourceInfo.fileCount, 2);
  const summary = data.tables.find(table => table.name === 'Receipt Summary');
  assert.ok(summary);
  assert.equal(summary.rows.length, 2);
  assert.ok(summary.rows.every(row => row.length === summary.headers.length));
  assert.equal(summary.rows[0][18], 'csv');
  assert.equal(summary.headers[0], 'document_id');
  assert.equal(summary.headers[1], 'source_file');
  assert.notEqual(summary.rows[0][0], summary.rows[1][0]);
  assert.deepEqual(summary.rows.map(row => row[1]), ['invoice-a.csv', 'invoice-b.csv']);
  assert.ok(data.tables.some(table => table.name.includes('invoice-a.csv')));
  assert.ok(data.tables.some(table => table.name.includes('invoice-b.csv')));
});

test('POST /api/extract-data/batch combines receipt items while keeping each receipt isolated', async t => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const image = fs.readFileSync(path.join(__dirname, 'fixtures', 'retail-supermarket-image6.jpeg'));
  const form = new FormData();
  form.append('files', new Blob([image], { type: 'image/jpeg' }), 'receipt-one.jpeg');
  form.append('files', new Blob([image], { type: 'image/jpeg' }), 'receipt-two.jpeg');
  form.append('outputMode', 'receipt-items');
  form.append('ocrMode', 'fast');
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/extract-data/batch', {
    method: 'POST', body: form
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.success, true);
  assert.equal(data.sourceInfo.fileCount, 2);
  const items = data.tables.find(table => table.name === 'Receipt Item Dataset');
  assert.ok(items, JSON.stringify(data.warnings));
  assert.ok(items.rows.length > 0);
  assert.ok(items.rows.every(row => row.length === items.headers.length));
  assert.equal(items.headers[0], 'document_id');
  assert.equal(items.headers[1], 'source_file');
  const documentIds = new Set(items.rows.map(row => row[0]));
  assert.equal(documentIds.size, 2);
  assert.ok(items.rows.every(row => String(row[7]).startsWith(row[0] + '-ITEM-')));
});

test('POST /api/extract-data rejects a fake workbook before parsing', async t => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const form = new FormData();
  form.append('file', new Blob(['not a zip workbook']), 'fake.xlsx');
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/extract-data', {
    method: 'POST', body: form
  });
  const data = await response.json();
  assert.equal(response.status, 400);
  assert.equal(data.success, false);
  assert.match(data.error, /tidak cocok/);
});

test('POST /api/extract-data accepts CSV uploads and returns intact quoted fields', async t => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const csv = 'Invoice;Vendor;Amount\r\nINV-1;PT A;1.500.000\r\nINV-2;PT B;275.000';
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'invoices.csv');
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/extract-data', {
    method: 'POST', body: form
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.tables.length, 1);
  assert.deepEqual(data.tables[0].headers, ['Invoice', 'Vendor', 'Amount']);
  assert.deepEqual(data.tables[0].rows, [['INV-1', 'PT A', '1.500.000'], ['INV-2', 'PT B', '275.000']]);
});
