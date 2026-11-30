const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const PDFDocument = require('pdfkit');
const { createLayoutPreservingFile } = require('../layout-converter');

async function makeTwoPagePdf() {
  const doc = new PDFDocument({ size: 'A4', margin: 36 });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  doc.fontSize(24).text('PAGE ONE — original layout');
  doc.fontSize(12).text('First paragraph with a visible heading and aligned text.');
  doc.addPage({ size: 'A4', margin: 36 });
  doc.fontSize(24).text('PAGE TWO — second page');
  doc.fontSize(12).text('Second page content stays on its own page.');
  doc.end();
  await finished;
  return Buffer.concat(chunks);
}

test('PDF to DOCX preserves every source page visually as one full-page image', async () => {
  const source = await makeTwoPagePdf();
  const output = await createLayoutPreservingFile('docx', source, 'layout-source.pdf');
  assert.equal(output.conversionMode, 'preserve-layout');
  assert.equal(output.layoutMethod, 'full-page-image');
  assert.equal(output.editableText, false);
  assert.equal(output.pageCount, 2);
  const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
  const media = zip.getEntries().filter(entry => /^word\/media\/image\d+\.png$/i.test(entry.entryName));
  const documentXml = zip.getEntry('word/document.xml').getData().toString('utf8');
  assert.equal(media.length, 2);
  assert.equal((documentXml.match(/<w:drawing>/g) || []).length, 2);
  // Regression: lineRule "exact" makes Word clip inline images to the exact
  // line height, so every preserved page rendered blank.
  assert.doesNotMatch(documentXml, /w:lineRule="exact"/);
  const extents = documentXml.match(/<wp:extent[^/]*\/>/g) || [];
  assert.equal(extents.length, 2);
  for (const extent of extents) {
    const cy = Number((extent.match(/cy="(\d+)"/) || [])[1]);
    const cx = Number((extent.match(/cx="(\d+)"/) || [])[1]);
    assert.ok(cx > 3000000 && cy > 3000000, 'image extent must be full-page size, got ' + extent);
  }
  assert.equal(output.filename, 'layout-source_layout-preserved.docx');
  assert.ok(output.warnings.some(item => /tidak dapat dipilih atau diedit/i.test(item)));
});

test('PDF to PPTX preserves one full-page image per slide', async () => {
  const source = await makeTwoPagePdf();
  const output = await createLayoutPreservingFile('pptx', source, 'layout-source.pdf');
  const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
  const slides = zip.getEntries().filter(entry => /^ppt\/slides\/slide\d+\.xml$/i.test(entry.entryName));
  const media = zip.getEntries().filter(entry => /^ppt\/media\/image.*\.png$/i.test(entry.entryName));
  assert.equal(slides.length, 2);
  assert.equal(media.length, 2);
  assert.equal(output.pageCount, 2);
});

test('PDF copy does not render or alter the source bytes', async () => {
  const source = await makeTwoPagePdf();
  const output = await createLayoutPreservingFile('pdf', source, 'layout-source.pdf');
  assert.deepEqual(Buffer.from(output.dataBase64, 'base64'), source);
  assert.equal(output.layoutMethod, 'original-pdf-copy');
});

test('image to PDF and DOCX keeps the original image as a page instead of OCR text', async () => {
  const image = fs.readFileSync(path.join(__dirname, 'fixtures', 'ocr-sample.png'));
  const pdf = await createLayoutPreservingFile('pdf', image, 'source-image.png');
  assert.equal(Buffer.from(pdf.dataBase64, 'base64').subarray(0, 5).toString('ascii'), '%PDF-');
  assert.equal(pdf.layoutMethod, 'original-image-as-page');
  const docx = await createLayoutPreservingFile('docx', image, 'source-image.png');
  const zip = new AdmZip(Buffer.from(docx.dataBase64, 'base64'));
  assert.equal(zip.getEntries().filter(entry => /^word\/media\/image\d+\.png$/i.test(entry.entryName)).length, 1);
});
