const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const ExcelJS = require('exceljs');
const AdmZip = require('adm-zip');
const PDFDocument = require('pdfkit');
const app = require('../server');

const fixture = path.join(__dirname, 'fixtures', 'GAHub-PRD-V2-Astryx-V1-1.pdf');

async function convert({ file, filename, type, targetFormat, conversionMode = 'editable' }) {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const form = new FormData();
    form.append('file', new Blob([file], { type }), filename);
    form.append('targetFormat', targetFormat);
    form.append('conversionMode', conversionMode);
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/convert`, { method: 'POST', body: form });
    return { response, data: await response.json() };
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

function workbookFrom(data) {
  const wb = new ExcelJS.Workbook();
  return wb.xlsx.load(Buffer.from(data.download.dataBase64, 'base64')).then(() => wb);
}

test('conversion response is a file-ready result, not an extracted-text preview', async () => {
  const { response, data } = await convert({
    file: fs.readFileSync(fixture), filename: 'GAHub-PRD-V2-Astryx-V1-1.pdf', type: 'application/pdf', targetFormat: 'docx'
  });
  assert.equal(response.status, 200);
  assert.equal(data.success, true);
  assert.equal(data.result, '');
  assert.equal(data.contentDisplay, 'none');
  assert.equal(data.download.filename, 'GAHub-PRD-V2-Astryx-V1-1_converted.docx');
  assert.equal(Buffer.from(data.download.dataBase64, 'base64').subarray(0, 2).toString(), 'PK');
});

test('Excel conversion creates one worksheet and never an Extraction Notes sheet', async () => {
  const { data } = await convert({
    file: fs.readFileSync(fixture), filename: 'GAHub-PRD-V2-Astryx-V1-1.pdf', type: 'application/pdf', targetFormat: 'xlsx'
  });
  assert.equal(data.success, true);
  assert.equal(data.result, '');
  const wb = await workbookFrom(data);
  assert.equal(wb.worksheets.length, 1);
  assert.equal(wb.worksheets[0].name, 'GAHub-PRD-V2-Astryx-V1-1');
  const text = wb.worksheets[0].getCell('A1').value + ' ' + wb.worksheets[0].getCell('A2').value;
  assert.match(text, /GAHub/);
  assert.ok(wb.worksheets[0].rowCount > 5);
});

test('Excel conversion of line content stays on one sheet', async () => {
  const text = [
    'Tanggal  15-Apr-26',
    '',
    'EMAIL  user@example.com',
    'TELP  0812345678',
    '',
    'PENDIDIKAN  SMA',
    'PENGALAMAN  Staff GA'
  ].join('\n');
  const { data } = await convert({
    file: Buffer.from(text, 'utf8'), filename: 'form-lines.txt', type: 'text/plain', targetFormat: 'xlsx'
  });
  assert.equal(data.success, true);
  const wb = await workbookFrom(data);
  assert.equal(wb.worksheets.length, 1);
  assert.ok(wb.worksheets[0].rowCount >= 5);
});

test('same-format conversion returns byte copy without rendering extracted text', async () => {
  const source = fs.readFileSync(fixture);
  const { data } = await convert({ file: source, filename: 'same.pdf', type: 'application/pdf', targetFormat: 'pdf' });
  assert.equal(data.success, true);
  assert.equal(data.result, '');
  assert.equal(data.sourceInfo.conversionMode, 'copy-original');
  assert.deepEqual(Buffer.from(data.download.dataBase64, 'base64'), source);
});

test('preserve-layout API returns reconstructed editable DOCX with no full-page images', async () => {
  const { data } = await convert({
    file: fs.readFileSync(fixture), filename: 'GAHub-PRD-V2-Astryx-V1-1.pdf', type: 'application/pdf',
    targetFormat: 'docx', conversionMode: 'preserve'
  });
  assert.equal(data.success, true);
  assert.equal(data.result, '');
  assert.equal(data.sourceInfo.conversionMode, 'preserve-layout');
  assert.equal(data.sourceInfo.editableText, true);
  assert.equal(data.sourceInfo.pageCount, 2);
  assert.equal(data.download.layoutMethod, 'editable-layout-rebuild');
  assert.equal(data.download.imageFallbackPageCount, 0);
  const zip = new AdmZip(Buffer.from(data.download.dataBase64, 'base64'));
  assert.equal(zip.getEntries().filter(entry => entry.entryName.startsWith('word/media/')).length, 0);
  const xml = zip.getEntry('word/document.xml').getData().toString('utf8');
  assert.doesNotMatch(xml, /<w:drawing>/);
  assert.match(xml, /<w:tbl>/);
  const mammoth = require('mammoth');
  const result = await mammoth.extractRawText({ buffer: Buffer.from(data.download.dataBase64, 'base64') });
  assert.match(result.value, /GAHub/);
  assert.match(result.value, /Perbandingan Platform/);
});

async function makeScannedImagePdf() {
  const doc = new PDFDocument({ size: 'A4', margin: 0 });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  const image = fs.readFileSync(path.join(__dirname, 'fixtures', 'ocr-sample.png'));
  doc.image(image, 30, 30, { fit: [535, 782], align: 'center', valign: 'center' });
  doc.end();
  await finished;
  return Buffer.concat(chunks);
}

test('Preserve Layout API OCR-reconstructs scanned pages without inserting page images', async () => {
  const source = await makeScannedImagePdf();
  const { response, data } = await convert({
    file: source, filename: 'scanned-invoice.pdf', type: 'application/pdf',
    targetFormat: 'docx', conversionMode: 'preserve'
  });
  assert.equal(response.status, 200);
  assert.equal(data.success, true, data.error || 'Scanned PDF should be reconstructable through OCR');
  assert.equal(data.sourceInfo.editableText, true);
  assert.equal(data.download.layoutMethod, 'editable-layout-rebuild');
  assert.equal(data.download.ocrPageCount, 1);
  const zip = new AdmZip(Buffer.from(data.download.dataBase64, 'base64'));
  assert.equal(zip.getEntries().filter(entry => entry.entryName.startsWith('word/media/')).length, 0);
  const mammoth = require('mammoth');
  const result = await mammoth.extractRawText({ buffer: Buffer.from(data.download.dataBase64, 'base64') });
  assert.ok(result.value.trim().length > 0, 'scanned page must contain editable OCR text');
});


function findInstalledOfficeExecutable(name) {
  if (process.platform !== 'win32') return null;
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  const candidates = [
    name === 'WINWORD.EXE' ? process.env.WINWORD_PATH : process.env.EXCEL_PATH,
    ...roots.flatMap(root => [
      path.join(root, 'Microsoft Office', 'Root', 'Office16', name),
      path.join(root, 'Microsoft Office', 'Office16', name)
    ])
  ].filter(Boolean);
  return candidates.find(candidate => fs.existsSync(candidate)) || null;
}

function readPdfText(geometry) {
  return (geometry?.pages || []).flatMap(page =>
    (page.rows || []).map(row =>
      (row.items || []).map(item => String(item.text || item.str || '')).join(' ')
    )
  ).join(' ');
}

test('Word DOCX to PDF uses Microsoft Word and retains selectable document text', {
  skip: !findInstalledOfficeExecutable('WINWORD.EXE')
}, async () => {
  const { Document, Paragraph, Packer } = require('docx');
  const { extractPdfTextGeometry } = require('../pdf-render-engine');
  const document = new Document({
    sections: [{
      children: [
        new Paragraph('DOCOMNI WORD TO PDF ACCEPTANCE MARKER'),
        new Paragraph('Paragraph content exported by Microsoft Word.')
      ]
    }]
  });
  const source = await Packer.toBuffer(document);
  const { response, data } = await convert({
    file: source,
    filename: 'word-to-pdf-test.docx',
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    targetFormat: 'pdf',
    conversionMode: 'preserve'
  });
  assert.equal(response.status, 200, data.error || 'Word conversion should return HTTP 200');
  assert.equal(data.success, true, data.error || 'Word conversion should succeed');
  assert.equal(data.download.layoutMethod, 'microsoft-word-pdf-export');
  const pdf = Buffer.from(data.download.dataBase64, 'base64');
  assert.equal(pdf.subarray(0, 5).toString('ascii'), '%PDF-');
  const geometry = await extractPdfTextGeometry(pdf);
  assert.match(readPdfText(geometry), /DOCOMNI WORD TO PDF ACCEPTANCE MARKER/);
});

test('Excel XLSX to PDF renders visible worksheets and keeps cell text selectable', async () => {
  const { extractPdfTextGeometry } = require('../pdf-render-engine');
  const workbook = new ExcelJS.Workbook();
  const summary = workbook.addWorksheet('Summary');
  summary.columns = [{ width: 24 }, { width: 20 }];
  summary.addRow(['Metric', 'Value']);
  summary.addRow(['Revenue', 125000]);
  summary.addRow(['Status', 'Approved']);
  summary.getRow(1).font = { bold: true, color: { argb: 'FF1F2937' } };
  summary.getRow(1).alignment = { horizontal: 'center' };
  const detail = workbook.addWorksheet('Details');
  detail.columns = [{ width: 26 }, { width: 18 }];
  detail.addRow(['Item', 'Quantity']);
  detail.addRow(['Laptop', 4]);
  detail.getRow(1).font = { bold: true };
  const hidden = workbook.addWorksheet('Hidden');
  hidden.state = 'hidden';
  hidden.addRow(['DO NOT EXPORT']);
  const source = Buffer.from(await workbook.xlsx.writeBuffer());

  const { response, data } = await convert({
    file: source,
    filename: 'financial-report.xlsx',
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    targetFormat: 'pdf',
    conversionMode: 'preserve'
  });
  assert.equal(response.status, 200, data.error || 'Excel conversion should return HTTP 200');
  assert.equal(data.success, true, data.error || 'Excel conversion should succeed');
  assert.equal(data.download.layoutMethod, 'exceljs-worksheet-grid');
  assert.equal(data.download.pageCount, 2);
  assert.ok(data.download.warnings.some(warning => /Microsoft Excel|grafik|gambar/i.test(warning)));
  const pdf = Buffer.from(data.download.dataBase64, 'base64');
  assert.equal(pdf.subarray(0, 5).toString('ascii'), '%PDF-');
  const geometry = await extractPdfTextGeometry(pdf);
  const text = readPdfText(geometry);
  assert.match(text, /Revenue/);
  assert.match(text, /Approved/);
  assert.match(text, /Laptop/);
  assert.doesNotMatch(text, /DO NOT EXPORT/);
});

test('PNG image to PDF returns one valid page through the Convert API', async () => {
  const { renderPdfPages } = require('../pdf-render-engine');
  const image = fs.readFileSync(path.join(__dirname, 'fixtures', 'ocr-sample.png'));
  const { response, data } = await convert({
    file: image,
    filename: 'image-to-pdf.png',
    type: 'image/png',
    targetFormat: 'pdf',
    conversionMode: 'preserve'
  });
  assert.equal(response.status, 200, data.error || 'Image conversion should return HTTP 200');
  assert.equal(data.success, true, data.error || 'Image conversion should succeed');
  assert.equal(data.download.layoutMethod, 'original-image-as-page');
  const pdf = Buffer.from(data.download.dataBase64, 'base64');
  assert.equal(pdf.subarray(0, 5).toString('ascii'), '%PDF-');
  const rendered = await renderPdfPages(pdf, {
    renderAllPages: true,
    maxRenderPages: 2,
    maxScannedPages: 2,
    scale: 1,
    maxDimension: 1200,
    maxPixels: 1500000
  });
  assert.equal(rendered.pageCount, 1);
  assert.ok(rendered.pages[0]?.image);
});
