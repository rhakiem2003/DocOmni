const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const mammoth = require('mammoth');
const { createLayoutPreservingFile } = require('../layout-converter');

test('rental agreement scan reconstructs an editable fittings schedule and preserves two individual signature images', async () => {
  const sourcePath = path.join(__dirname, 'fixtures', 'external-pdf-benchmark', 'good-scans', 'scan-rental-agreement.pdf');
  assert.ok(fs.existsSync(sourcePath), 'the rental scan benchmark fixture is required');
  const result = await createLayoutPreservingFile('docx', fs.readFileSync(sourcePath), 'scan-rental-agreement.pdf');
  const bytes = Buffer.from(result.dataBase64, 'base64');
  const zip = new AdmZip(bytes);
  const xml = zip.getEntry('word/document.xml').getData().toString('utf8');
  const raw = await mammoth.extractRawText({ buffer: bytes });
  const tableXml = [...xml.matchAll(/<w:tbl(?:\s|>)[\s\S]*?<\/w:tbl>/g)].map(match => match[0]);
  assert.equal(result.pageCount, 2);
  assert.equal(result.ocrUnruledListRowCount, 5);
  assert.equal(result.ocrUnruledListDiagnostics.length, 1);
  assert.equal(result.ocrUnruledListDiagnostics[0].acceptedCount, 5);
  assert.equal(result.ocrUnruledListDiagnostics[0].reviewRequiredCount, 0);
  assert.equal(result.imageFallbackPageCount, 0);
  assert.equal(result.ocrSignatureImageObjectCount, 2);
  const media = zip.getEntries().filter(entry => entry.entryName.startsWith('word/media/'));
  assert.equal(media.length, 2, 'the two original signature crops must be separate image objects');
  assert.equal((xml.match(/<w:drawing(?:\s|>)/g) || []).length, 2);
  const fittingsTable = tableXml.find(table => table.includes('Ceiling fans'));
  assert.ok(fittingsTable, 'the fittings list should be a native Word table');
  for (const expected of ['Item', 'Number', 'Ceiling fans', 'Tube lights', 'Geyser', 'Wardrobes', 'Kitchen chimney', '3', '6', '1', '2']) {
    assert.ok(fittingsTable.includes(expected), 'missing fittings table content: ' + expected);
  }
  const signatureTable = tableXml.find(table => table.includes('Signed by'));
  assert.ok(signatureTable, 'the signature labels and name/date rows should remain editable');
  assert.equal((signatureTable.match(/<w:drawing(?:\s|>)/g) || []).length, 2, 'both signature images should be inside the signature table');
  assert.ok(!raw.value.includes('CAYAVAYARL'));
  assert.ok(!raw.value.includes('AVAYAVASES'));
  for (const expected of ['Signed by the Licensor:', 'Signed by the Licensee:', 'Sam Specimen', 'Alex Example']) {
    assert.ok(raw.value.includes(expected), 'signature text should remain editable: ' + expected);
  }
});