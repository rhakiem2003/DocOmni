const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const ExcelJS = require('exceljs');
const AdmZip = require('adm-zip');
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

test('preserve-layout conversion returns an EDITABLE DOCX rebuilt from text positions', async () => {
  const { data } = await convert({
    file: fs.readFileSync(fixture), filename: 'GAHub-PRD-V2-Astryx-V1-1.pdf', type: 'application/pdf',
    targetFormat: 'docx', conversionMode: 'preserve'
  });
  assert.equal(data.success, true);
  assert.equal(data.result, '');
  assert.equal(data.sourceInfo.conversionMode, 'preserve-layout');
  assert.equal(data.sourceInfo.editableText, true);
  assert.equal(data.download.layoutMethod, 'editable-layout-rebuild');
  const zip = new AdmZip(Buffer.from(data.download.dataBase64, 'base64'));
  assert.equal(zip.getEntries().filter(entry => /^word\/media\/image.*\.png$/i.test(entry.entryName)).length, 0,
    'preserve output must be editable content, not full-page images');
  const documentXml = zip.getEntry('word/document.xml').getData().toString('utf8');
  assert.ok(documentXml.includes('<w:tbl>'), 'the platform table must be a real Word table');
  assert.doesNotMatch(documentXml, /w:lineRule="exact"/,
    'exact line rule clips any inline images and renders preserved pages blank in Word');
});
