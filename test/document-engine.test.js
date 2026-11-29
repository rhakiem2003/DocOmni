const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mammoth = require('mammoth');
const ExcelJS = require('exceljs');
const { extractDocumentText, createOutputFile } = require('../document-engine');

const fixture = path.join(__dirname, 'fixtures', 'GAHub-PRD-V2-Astryx-V1-1.pdf');

test('extracts the real PDF text, including body content and table text', async () => {
  const result = await extractDocumentText(fixture);
  assert.match(result.text, /GAHub/);
  assert.match(result.text, /Super App General Affair/);
  assert.match(result.text, /Perbandingan Platform/);
  assert.match(result.text, /Android Native/);
  assert.match(result.text, /Platform\tKeputusan\tAlasan Singkat/);
  assert.match(result.text, /Webapp PWA\tPILIH V1\tHP \+ laptop \+ tablet/);
  assert.doesNotMatch(result.text, /Konten dokumen berhasil diekstrak dari/);
  assert.ok(result.text.length > 1500, `expected full document text, got ${result.text.length} chars`);
});

test('extracts from a PDF buffer as used by the upload API', async () => {
  const buffer = fs.readFileSync(fixture);
  const result = await extractDocumentText(buffer, 'GAHub-PRD-V2-Astryx-V1-1.pdf');
  assert.equal(result.hasText, true);
  assert.match(result.text, /GAHub/);
  assert.ok(result.pageCount >= 1);
});

test('rejects unsupported extensions instead of returning fabricated content', async () => {
  await assert.rejects(
    extractDocumentText(path.join(__dirname, 'fixtures', 'fake.exe')),
    /Unsupported file type/
  );
});

test('reads TXT and Markdown input as UTF-8 source text', async () => {
  const txtSource = ['Baris pertama', 'Baris kedua'].join(String.fromCharCode(10));
  const mdSource = ['# Ringkasan', 'Isi dokumen'].join(String.fromCharCode(10));
  const txt = await extractDocumentText(Buffer.from(txtSource, 'utf8'), 'note.txt');
  const md = await extractDocumentText(Buffer.from(mdSource, 'utf8'), 'note.md');
  assert.equal(txt.text, txtSource);
  assert.equal(md.text, mdSource);
});

test('extracts text from DOCX files', async () => {
  const output = await createOutputFile('docx', 'GAHub\nActual paragraph text', 'source.pdf');
  const result = await extractDocumentText(Buffer.from(output.dataBase64, 'base64'), 'roundtrip.docx');
  assert.match(result.text, /GAHub/);
  assert.match(result.text, /Actual paragraph text/);
});

test('extracts text and cell boundaries from XLSX files', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Sales');
  sheet.addRow(['Product', 'Amount']);
  sheet.addRow(['Kargo', 125000]);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const result = await extractDocumentText(buffer, 'sales.xlsx');
  assert.match(result.text, /Sheet: Sales/);
  assert.match(result.text, /Product\tAmount/);
  assert.match(result.text, /Kargo\t125000/);
});

test('runs real Indonesian-English OCR against an image fixture', async () => {
  const imagePath = path.join(__dirname, 'fixtures', 'ocr-sample.png');
  const result = await extractDocumentText(imagePath);
  assert.match(result.text, /INVOICE TOTAL 12345/);
  assert.ok(result.confidence >= 60);
});

test('creates a real DOCX containing extracted source text', async () => {
  const sourceText = 'GAHub\nSuper App General Affair\nPerbandingan Platform';
  const output = await createOutputFile('docx', sourceText, 'report.pdf');
  const buffer = Buffer.from(output.dataBase64, 'base64');
  assert.equal(output.filename, 'report_converted.docx');
  assert.equal(buffer.subarray(0, 2).toString(), 'PK');
  const parsed = await mammoth.extractRawText({ buffer });
  assert.match(parsed.value, /GAHub/);
  assert.match(parsed.value, /Perbandingan Platform/);
});

test('creates a real XLSX containing each extracted text line', async () => {
  const output = await createOutputFile('xlsx', 'Heading\nFirst paragraph\nSecond paragraph', 'report.pdf');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(output.dataBase64, 'base64'));
  const values = [];
  workbook.worksheets[0].eachRow(row => values.push(row.getCell(2).value));
  assert.deepEqual(values, ['Extracted content', 'Heading', 'First paragraph', 'Second paragraph']);
});

test('creates a real PPTX that can be read back by the PPTX extractor', async () => {
  const output = await createOutputFile('pptx', 'Slide heading\nParagraph from the source document', 'report.pdf');
  const result = await extractDocumentText(Buffer.from(output.dataBase64, 'base64'), 'roundtrip.pptx');
  assert.match(result.text, /Slide heading/);
  assert.match(result.text, /Paragraph from the source document/);
});

test('creates a real PDF output that can be parsed again', async () => {
  const output = await createOutputFile('pdf', 'Actual extracted text from source.', 'report.docx');
  const buffer = Buffer.from(output.dataBase64, 'base64');
  assert.equal(buffer.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.ok(output.sizeBytes > 500);
  const roundTrip = await extractDocumentText(buffer, 'roundtrip.pdf');
  assert.match(roundTrip.text, /Actual extracted text from source/);
});

test('processes a real photographed internet receipt through shared multi-variant OCR', async () => {
  const imagePath = path.join(__dirname, 'fixtures', 'receipt-photo-folded-shadow.jpg');
  const result = await extractDocumentText(imagePath);
  assert.ok(result.text.length > 50, 'expected meaningful OCR text from a photographed receipt');
  assert.match(result.text, /TOTAL|SUB\s*TOTAL/i);
  assert.ok(result.confidence >= 50, 'expected at least moderate OCR confidence');
  assert.ok(result.preprocessing.candidatesTested >= 1 && result.preprocessing.candidatesTested <= 2, 'fast OCR should limit the number of candidate passes');
  assert.equal(result.preprocessing.speedMode, true);
  assert.ok(Array.isArray(result.preprocessing.candidateDiagnostics));
  assert.ok(result.preprocessing.candidateDiagnostics.some(item => item.variant === result.preprocessing.selectedVariant));
});
