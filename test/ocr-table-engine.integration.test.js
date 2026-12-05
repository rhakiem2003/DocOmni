const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { createLayoutPreservingFile } = require('../layout-converter');

test('scanned 200 DPI invoice rebuilds six editable item rows with reread numeric cells', async () => {
  const sourcePath = path.join(__dirname, 'fixtures', 'external-pdf-benchmark', 'good-scans', 'scan-clean-invoice-200dpi.pdf');
  assert.ok(fs.existsSync(sourcePath), 'the scan benchmark fixture is required');
  const source = fs.readFileSync(sourcePath);
  const result = await createLayoutPreservingFile('docx', source, 'scan-clean-invoice-200dpi.pdf');
  const bytes = Buffer.from(result.dataBase64, 'base64');
  const zip = new AdmZip(bytes);
  const xml = zip.getEntry('word/document.xml').getData().toString('utf8');
  const tableXml = [...xml.matchAll(/<w:tbl(?:\s|>)[\s\S]*?<\/w:tbl>/g)].map(match => match[0]);
  assert.equal(result.pageCount, 1);
  assert.equal(result.ocrPageCount, 1);
  assert.equal(result.ocrStructuredTableRowCount, 6);
  assert.equal(result.tableCount, 1);
  assert.equal(result.imageFallbackPageCount, 0);
  assert.equal(tableXml.length, 1);
  assert.equal((tableXml[0].match(/<w:tr(?:\s|>)/g) || []).length, 7);
  for (const expected of [
    'A4 copier paper, 75 gsm, ream of 500',
    'Ballpoint pens, blue, box of 50',
    'Lever-arch files, A4, pack of 10',
    'Whiteboard markers, assorted, pack of 4',
    'Desk organiser, mesh, black',
    'Sticky notes, 76 x 76 mm, pack of 12',
    '285.00', '5,700.00', '420.00', '1,680.00',
    '899.00', '2,697.00', '160.00', '960.00',
    '349.00', '1,745.00', '240.00', '1,920.00'
  ]) assert.ok(tableXml[0].includes(expected), 'missing table content: ' + expected);
  const diagnostics = result.ocrNumericTableDiagnostics[0];
  assert.equal(diagnostics.descriptionRefinement.acceptedCount, 6);
  assert.equal(diagnostics.numericRefinement.acceptedCount, 18);
  assert.equal(diagnostics.numericRefinement.arithmeticValidatedRows, 6);
  assert.equal(diagnostics.numericRefinement.reviewRequiredCount, 0);
});
