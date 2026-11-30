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

async function makeTablePdf() {
  const doc = new PDFDocument({ size: 'A4', margin: 36 });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  doc.fontSize(18).text('Inventory Grid');
  const columns = [36, 220, 404];
  const rows = [
    ['Item', 'Location', 'Count'],
    ['Router', 'Office A', '4'],
    ['Laptop', 'Office A', '12'],
    ['Monitor', 'Office B', '7']
  ];
  for (const row of rows) {
    const y = doc.y;
    row.forEach((cell, index) => doc.fontSize(11).text(cell, columns[index], y));
    docMoveTo(doc, y + 16);
  }
  function docMoveTo(d, y) { d.y = y; }
  doc.end();
  await finished;
  return Buffer.concat(chunks);
}

test('PDF to DOCX rebuilds an editable document: headings and paragraphs, no page images', async () => {
  const source = await makeTwoPagePdf();
  const output = await createLayoutPreservingFile('docx', source, 'layout-source.pdf');
  assert.equal(output.conversionMode, 'preserve-layout');
  assert.equal(output.layoutMethod, 'editable-layout-rebuild');
  assert.equal(output.editableText, true);
  assert.equal(output.pageCount, 2);
  const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
  assert.equal(zip.getEntries().filter(entry => /^word\/media\//i.test(entry.entryName)).length, 0,
    'preserve must not smuggle full-page images back in');
  const documentXml = zip.getEntry('word/document.xml').getData().toString('utf8');
  assert.match(documentXml, /PAGE ONE/);
  assert.match(documentXml, /PAGE TWO/);
  assert.match(documentXml, /First paragraph with a visible heading/);
  assert.match(documentXml, /w:pStyle w:val="Heading1"/, 'big type must become a real heading');
  assert.doesNotMatch(documentXml, /w:lineRule="exact"/);
  assert.equal(output.filename, 'layout-source_layout-preserved.docx');
  assert.ok(output.warnings.some(item => /dapat diedit/i.test(item)));
  const mammoth = require('mammoth');
  const text = await mammoth.extractRawText({ buffer: Buffer.from(output.dataBase64, 'base64') });
  assert.match(text.value, /PAGE TWO/);
});

test('PDF to PPTX rebuilds editable text on slides instead of images', async () => {
  const source = await makeTwoPagePdf();
  const output = await createLayoutPreservingFile('pptx', source, 'layout-source.pdf');
  const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
  const slides = zip.getEntries().filter(entry => /^ppt\/slides\/slide\d+\.xml$/i.test(entry.entryName));
  const media = zip.getEntries().filter(entry => /^ppt\/media\/image.*\.png$/i.test(entry.entryName));
  assert.equal(slides.length, 2);
  assert.equal(media.length, 0);
  const slideOne = zip.getEntry('ppt/slides/slide1.xml').getData().toString('utf8');
  assert.match(slideOne, /PAGE ONE/);
  assert.equal(output.pageCount, 2);
  assert.equal(output.editableText, true);
});

test('aligned PDF columns become a real editable Word table', async () => {
  const source = await makeTablePdf();
  const output = await createLayoutPreservingFile('docx', source, 'grid-source.pdf');
  const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
  const documentXml = zip.getEntry('word/document.xml').getData().toString('utf8');
  assert.ok(documentXml.includes('<w:tbl>'), 'column-aligned rows must reconstruct as <w:tbl>');
  assert.match(documentXml, /Router/);
  assert.match(documentXml, /Office B/);
  assert.equal(output.editableText, true);
  assert.ok(output.tableCount >= 1);
});

test('PDF copy does not render or alter the source bytes', async () => {
  const source = await makeTwoPagePdf();
  const output = await createLayoutPreservingFile('pdf', source, 'layout-source.pdf');
  assert.deepEqual(Buffer.from(output.dataBase64, 'base64'), source);
  assert.equal(output.layoutMethod, 'original-pdf-copy');
});

test('image to PDF keeps the original image as a page instead of OCR text', async () => {
  const image = fs.readFileSync(path.join(__dirname, 'fixtures', 'ocr-sample.png'));
  const pdf = await createLayoutPreservingFile('pdf', image, 'source-image.png');
  assert.equal(Buffer.from(pdf.dataBase64, 'base64').subarray(0, 5).toString('ascii'), '%PDF-');
  assert.equal(pdf.layoutMethod, 'original-image-as-page');
});

test('image to DOCX yields an editable (OCR-rebuilt) or embedded-image document, never an error', async () => {
  const image = fs.readFileSync(path.join(__dirname, 'fixtures', 'ocr-sample.png'));
  const docx = await createLayoutPreservingFile('docx', image, 'source-image.png');
  assert.equal(docx.conversionMode, 'preserve-layout');
  const zip = new AdmZip(Buffer.from(docx.dataBase64, 'base64'));
  assert.ok(zip.getEntry('word/document.xml'));
  const media = zip.getEntries().filter(entry => /^word\/media\/image\d+\.png$/i.test(entry.entryName)).length;
  if (docx.layoutMethod === 'editable-layout-rebuild') assert.equal(media, 0);
  else assert.equal(media, 1);
});
