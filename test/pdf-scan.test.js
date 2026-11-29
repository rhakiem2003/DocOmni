const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const PDFDocument = require('pdfkit');
const { extractStructuredData } = require('../structured-data-engine');

async function createMixedPdf() {
  const document = new PDFDocument({ size: 'A4', margin: 36 });
  const chunks = [];
  document.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    document.on('end', resolve);
    document.on('error', reject);
  });
  document.fontSize(16).text('DIGITAL PAGE — source text must remain searchable and extractable.');
  document.fontSize(11).text('Digital page table:', { continued: false });
  document.text('Platform    Decision');
  document.text('Webapp PWA    Selected');
  document.addPage({ size: 'A4', margin: 30 });
  const image = fs.readFileSync(path.join(__dirname, 'fixtures', 'warung-pasta.jpg'));
  document.image(image, 30, 30, { fit: [535, 782], align: 'center', valign: 'center' });
  document.end();
  await finished;
  return Buffer.concat(chunks);
}

test('mixed PDF preserves native text pages and converts scanned receipt pages into reviewable datasets', async () => {
  const pdf = await createMixedPdf();
  const result = await extractStructuredData(pdf, 'mixed-digital-and-scan.pdf', { ocrMode: 'fast' });

  assert.equal(result.success, true);
  assert.equal(result.sourceInfo.ocrMode, 'fast');
  assert.equal(result.sourceInfo.ocrModeRequested, 'fast');
  assert.deepEqual(result.sourceInfo.preprocessing.renderedPages, [2]);
  assert.equal(result.extractionMethod, 'pdf-mixed-text-and-scan-ocr');

  const nativePage = result.tables.find(table => /PDF Text.*P1/.test(table.name));
  assert.ok(nativePage, 'native page text must not disappear because another page needed OCR');
  assert.match(nativePage.rows.map(row => row.join(' ')).join('\n'), /DIGITAL PAGE/);
  assert.match(nativePage.rows.map(row => row.join(' ')).join('\n'), /Webapp PWA/);

  const receipt = result.tables.find(table => table.name === 'Receipt Item Dataset');
  assert.ok(receipt, 'scanned page should produce structured receipt items');
  assert.equal(receipt.rows.length, 4);
  assert.equal(receipt.rows.length, receipt.rowCount);
  assert.deepEqual(receipt.rows.map(row => row[11]), [25000, 25000, 11000, 19000]);
  assert.ok(receipt.rows.every(row => row[14] === 'true' && row[15] < 75),
    'low-confidence scan values must remain review-required');
  assert.ok(receipt.rows.every(row => String(row[19]).length > 10),
    'each item must retain raw page-line evidence');
  const totals = result.tables.find(table => table.name === 'Receipt Totals');
  assert.ok(totals);
  assert.equal(totals.rows.find(row => /subtotal/i.test(row[0]))?.[1], '80.000');
  assert.equal(totals.rows.find(row => /PB 1 10%/i.test(row[0]))?.[1], 'B. 400',
    'OCR-confused tax remains source text, never a fabricated numeric amount');
});
