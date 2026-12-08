const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AdmZip = require('adm-zip');
const PDFDocument = require('pdfkit');
const { createCanvas } = require('@napi-rs/canvas');
const { createLayoutPreservingFile, removeMatchingImagePlacement } = require('../layout-converter');
const {
  tsvToGeometryRows,
  geometryRowsToBlocks,
  mergeParagraphLines,
  joinParagraphLineText,
  paragraphHasImageRun,
  blocksToDocx
} = require('../layout-rebuild-engine');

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

test('PDF to DOCX reconstructs editable text and never inserts full-page images', async () => {
  const source = await makeTwoPagePdf();
  const output = await createLayoutPreservingFile('docx', source, 'layout-source.pdf');
  assert.equal(output.conversionMode, 'preserve-layout');
  assert.equal(output.layoutMethod, 'editable-layout-rebuild');
  assert.equal(output.editableText, true);
  assert.equal(output.pageCount, 2);
  assert.equal(output.imageFallbackPageCount, 0);
  const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
  assert.equal(zip.getEntries().filter(entry => entry.entryName.startsWith('word/media/')).length, 0);
  const documentXml = zip.getEntry('word/document.xml').getData().toString('utf8');
  assert.doesNotMatch(documentXml, /<w:drawing>/);
  assert.equal(output.filename, 'layout-source_layout-preserved.docx');
  const mammoth = require('mammoth');
  const text = await mammoth.extractRawText({ buffer: Buffer.from(output.dataBase64, 'base64') });
  assert.match(text.value, /PAGE ONE/);
  assert.match(text.value, /PAGE TWO/);
  assert.match(text.value, /First paragraph/);
  assert.match(text.value, /Second page content/);
});

test('PDF to PPTX reconstructs editable text without full-page pictures', async () => {
  const source = await makeTwoPagePdf();
  const output = await createLayoutPreservingFile('pptx', source, 'layout-source.pdf');
  const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
  const slides = zip.getEntries().filter(entry => /^ppt\/slides\/slide\d+\.xml$/i.test(entry.entryName));
  assert.equal(slides.length, 2);
  const slideOne = zip.getEntry('ppt/slides/slide1.xml').getData().toString('utf8');
  const slideTwo = zip.getEntry('ppt/slides/slide2.xml').getData().toString('utf8');
  assert.match(slideOne, /PAGE ONE/);
  assert.match(slideTwo, /PAGE TWO/);
  assert.doesNotMatch(slideOne, /<p:pic>/);
  assert.doesNotMatch(slideTwo, /<p:pic>/);
  assert.equal(output.pageCount, 2);
  assert.equal(output.editableText, true);
});

test('PDF table geometry becomes a native editable Word table with no page image', async () => {
  const source = await makeTablePdf();
  const output = await createLayoutPreservingFile('docx', source, 'grid-source.pdf');
  const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
  const documentXml = zip.getEntry('word/document.xml').getData().toString('utf8');
  assert.equal(output.layoutMethod, 'editable-layout-rebuild');
  assert.equal(output.editableText, true);
  assert.equal(output.tableCount, 1);
  assert.equal(zip.getEntries().filter(entry => entry.entryName.startsWith('word/media/')).length, 0);
  assert.match(documentXml, /<w:tbl>/);
  assert.doesNotMatch(documentXml, /<w:drawing>/);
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
  const media = zip.getEntries().filter(entry => entry.entryName.startsWith('word/media/image') && entry.entryName.endsWith('.png')).length;
  if (docx.layoutMethod === 'editable-layout-rebuild') assert.equal(media, 0);
  else assert.equal(media, 1);
});


async function makeMixedDigitalAndScannedPdf() {
  const canvas = createCanvas(1240, 1754);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 1240, 1754);
  context.fillStyle = '#111111';
  context.font = 'bold 68px Arial';
  context.fillText('SCANNED PAGE CONTENT', 70, 260);
  context.font = 'bold 60px Arial';
  context.fillText('INVOICE NUMBER INV20260142', 70, 430);
  context.fillText('VENDOR PT NUSANTARA', 70, 590);
  context.fillText('TOTAL 1250000', 70, 750);
  const scanImage = canvas.toBuffer('image/png');

  const doc = new PDFDocument({ size: 'A4', margin: 36 });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  doc.fontSize(22).text('DIGITAL PAGE CONTENT MUST REMAIN EDITABLE');
  doc.fontSize(12).text('Native text stays available on the first page.');
  doc.addPage({ size: 'A4', margin: 30 });
  doc.image(scanImage, 30, 30, { fit: [535, 782] });
  doc.end();
  await finished;
  return Buffer.concat(chunks);
}

async function makeHybridEmbeddedScanPdf(options = {}) {
  const canvas = createCanvas(1200, 650);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 1200, 650);
  context.fillStyle = '#111111';
  context.font = 'bold 64px Arial';
  context.fillText('SCANNED SECTION', 70, 150);
  context.font = 'bold 52px Arial';
  context.fillText('REFERENCE CODE XY-2026', 70, 300);
  context.fillText('TOTAL 125000', 70, 450);
  const scanImage = canvas.toBuffer('image/png');

  const doc = new PDFDocument({ size: 'A4', margin: 36 });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  doc.fontSize(18).text('DIGITAL HEADER MUST STAY EDITABLE', 36, 55);
  doc.image(scanImage, 36, 170, { fit: [523, 350] });
  if (options.repeatSmallPlacement) {
    doc.image(scanImage, 430, 540, { width: 120 });
  }
  if (options.overlayNativeText) {
    doc.fontSize(12).text('NATIVE OVERLAY TEXT', 70, 270);
  }
  doc.fontSize(12).text('DIGITAL FOOTER MUST STAY EDITABLE', 36, 690);
  doc.end();
  await finished;
  return Buffer.concat(chunks);
}

test('replacing one repeated PDF image object preserves its other placements', () => {
  const first = { type: 'image', sourceId: 'shared-xobject', x: 20, y: 700, widthPoints: 300, heightPoints: 180 };
  const second = { type: 'image', sourceId: 'shared-xobject', x: 390, y: 180, widthPoints: 80, heightPoints: 48 };
  const unrelated = { type: 'image', sourceId: 'other-xobject', x: 20, y: 700, widthPoints: 300, heightPoints: 180 };
  const paragraph = { type: 'paragraph', text: 'Native text' };
  const remaining = removeMatchingImagePlacement([first, second, unrelated, paragraph], first);
  assert.deepEqual(remaining, [second, unrelated, paragraph]);
});

test('a digital PDF page with an embedded scan region keeps both layers editable', async () => {
  const source = await makeHybridEmbeddedScanPdf();
  const engine = require('../ocr-engine');
  const originalRecognizeImage = engine.recognizeImage;
  let regionOcrCalls = 0;
  engine.recognizeImage = async imageBuffer => {
    regionOcrCalls += 1;
    const width = imageBuffer.readUInt32BE(16);
    const height = imageBuffer.readUInt32BE(20);
    const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
    const records = [
      [1,1,0,0,0,0,0,0,width,height,-1,''],
      [5,1,1,1,1,1,70,90,250,45,96,'SCANNED'],
      [5,1,1,1,1,2,340,90,230,45,96,'SECTION'],
      [5,1,2,1,2,1,70,240,360,42,95,'REFERENCE'],
      [5,1,2,1,2,2,445,240,150,42,95,'CODE'],
      [5,1,3,1,3,1,70,390,190,42,94,'TOTAL'],
      [5,1,3,1,3,2,275,390,220,42,94,'125000']
    ];
    return {
      text: 'SCANNED SECTION\nREFERENCE CODE\nTOTAL 125000',
      tsv: [header, ...records.map(row => row.join('\t'))].join('\n')
    };
  };
  try {
    const output = await createLayoutPreservingFile('docx', source, 'hybrid-embedded-scan.pdf');
    assert.equal(regionOcrCalls, 1, 'only the embedded scan region should be OCRed');
    assert.equal(output.pageCount, 1);
    assert.equal(output.ocrPageCount, 0, 'the page itself remains classified as digital');
    assert.equal(output.ocrMixedRegionCount, 1);
    assert.equal(output.ocrMixedWordCount, 6);
    const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
    assert.equal(zip.getEntries().filter(entry => entry.entryName.startsWith('word/media/')).length, 0,
      'the successfully OCR-reconstructed scan image should not be duplicated under its text');
    const mammoth = require('mammoth');
    const text = await mammoth.extractRawText({ buffer: Buffer.from(output.dataBase64, 'base64') });
    assert.match(text.value, /DIGITAL HEADER MUST STAY EDITABLE/);
    assert.match(text.value, /SCANNED SECTION/);
    assert.match(text.value, /REFERENCE/);
    assert.match(text.value, /125000/);
    assert.match(text.value, /DIGITAL FOOTER MUST STAY EDITABLE/);
  } finally {
    engine.recognizeImage = originalRecognizeImage;
  }
});

test('OCR replacement removes only the matching placement of a reused PDF image object', async () => {
  const source = await makeHybridEmbeddedScanPdf({ repeatSmallPlacement: true });
  const { extractPdfTextGeometry } = require('../pdf-render-engine');
  const geometry = await extractPdfTextGeometry(source);
  const placements = geometry.pages[0].images;
  assert.equal(placements.length, 2);
  assert.notEqual(placements[0].sourceId, placements[1].sourceId,
    'PDFKit emits separate image objects for this integration fixture; repeated-object behavior is unit-tested below');
  const engine = require('../ocr-engine');
  const originalRecognizeImage = engine.recognizeImage;
  engine.recognizeImage = async imageBuffer => {
    const width = imageBuffer.readUInt32BE(16);
    const height = imageBuffer.readUInt32BE(20);
    const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
    const rows = [
      [1,1,0,0,0,0,0,0,width,height,-1,''],
      [5,1,1,1,1,1,70,90,250,45,98,'SCANNED'],
      [5,1,1,1,1,2,340,90,230,45,98,'SECTION']
    ];
    return { text: 'SCANNED SECTION', tsv: [header, ...rows.map(row => row.join('\t'))].join('\n') };
  };
  try {
    const output = await createLayoutPreservingFile('docx', source, 'hybrid-reused-image.pdf');
    assert.equal(output.ocrMixedRegionCount, 1);
    const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
    assert.equal(zip.getEntries().filter(entry => entry.entryName.startsWith('word/media/')).length, 1,
      'the second small placement of the same source image must remain embedded');
  } finally {
    engine.recognizeImage = originalRecognizeImage;
  }
});

test('native text overlapping a placed raster image is not OCRed a second time', async () => {
  const source = await makeHybridEmbeddedScanPdf({ overlayNativeText: true });
  const engine = require('../ocr-engine');
  const originalRecognizeImage = engine.recognizeImage;
  let regionOcrCalls = 0;
  engine.recognizeImage = async () => {
    regionOcrCalls += 1;
    throw new Error('overlapping native text should prevent OCR');
  };
  try {
    const output = await createLayoutPreservingFile('docx', source, 'hybrid-native-overlay.pdf');
    assert.equal(regionOcrCalls, 0);
    assert.equal(output.ocrMixedRegionCount, 0);
    const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
    assert.equal(zip.getEntries().filter(entry => entry.entryName.startsWith('word/media/')).length, 1,
      'the raster object remains in the document when native text overlaps it');
    const mammoth = require('mammoth');
    const text = await mammoth.extractRawText({ buffer: Buffer.from(output.dataBase64, 'base64') });
    assert.match(text.value, /NATIVE OVERLAY TEXT/);
  } finally {
    engine.recognizeImage = originalRecognizeImage;
  }
});

test('large raster artwork with only one OCR token remains an image', async () => {
  const source = await makeHybridEmbeddedScanPdf();
  const engine = require('../ocr-engine');
  const originalRecognizeImage = engine.recognizeImage;
  engine.recognizeImage = async imageBuffer => {
    const width = imageBuffer.readUInt32BE(16);
    const height = imageBuffer.readUInt32BE(20);
    const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
    const rows = [
      [1,1,0,0,0,0,0,0,width,height,-1,''],
      [5,1,1,1,1,1,70,90,250,45,98,'LOGO']
    ];
    return { text: 'LOGO', tsv: [header, ...rows.map(row => row.join('\t'))].join('\n') };
  };
  try {
    const output = await createLayoutPreservingFile('docx', source, 'hybrid-artwork.pdf');
    assert.equal(output.ocrMixedRegionCount, 0);
    assert.equal(output.ocrMixedRegionFailureCount, 1);
    const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
    assert.equal(zip.getEntries().filter(entry => entry.entryName.startsWith('word/media/')).length, 1);
  } finally {
    engine.recognizeImage = originalRecognizeImage;
  }
});

test('mixed digital and scanned PDF pages are both reconstructed as editable text without page images', async () => {
  const source = await makeMixedDigitalAndScannedPdf();
  const engine = require('../ocr-engine');
  const originalRecognizeImage = engine.recognizeImage;
  engine.recognizeImage = async () => ({
    text: 'SCANNED PAGE CONTENT\nINVOICE NUMBER INV20260142\nVENDOR PT NUSANTARA\nTOTAL 1250000',
    tsv: ''
  });
  try {
    const output = await createLayoutPreservingFile('docx', source, 'mixed-source.pdf');
    assert.equal(output.pageCount, 2);
    assert.equal(output.ocrPageCount, 1);
    assert.equal(output.layoutMethod, 'editable-layout-rebuild');
    assert.equal(output.editableText, true);
    const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
    assert.equal(zip.getEntries().filter(entry => entry.entryName.startsWith('word/media/')).length, 0);
    const mammoth = require('mammoth');
    const text = await mammoth.extractRawText({ buffer: Buffer.from(output.dataBase64, 'base64') });
    assert.match(text.value, /DIGITAL PAGE CONTENT MUST REMAIN\s+EDITABLE/);
    assert.match(text.value, /SCANNED PAGE CONTENT/);
    assert.match(text.value, /INV20260142/);
  } finally {
    engine.recognizeImage = originalRecognizeImage;
  }
});


test('OCR failure aborts conversion instead of silently pasting a page image', async () => {
  const source = await makeMixedDigitalAndScannedPdf();
  const engine = require('../ocr-engine');
  const originalRecognizeImage = engine.recognizeImage;
  engine.recognizeImage = async () => { throw new Error('simulated OCR failure'); };
  try {
    await assert.rejects(
      createLayoutPreservingFile('docx', source, 'mixed-fallback-source.pdf'),
      /simulated OCR failure.*tidak akan mengganti halaman yang gagal dengan gambar/i
    );
  } finally {
    engine.recognizeImage = originalRecognizeImage;
  }
});

test('Tesseract TSV restores word coordinates and combines cells across OCR blocks', () => {
  const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
  const data = [
    ['Item', 'Location', 'Count'],
    ['Router', 'Office A', '4'],
    ['Laptop', 'Office A', '12'],
    ['Monitor', 'Office B', '7']
  ];
  const columns = [60, 470, 950];
  const tsvRows = [header, [1, 1, 0, 0, 0, 0, 0, 0, 1224, 1584, -1, ''].join('\t')];
  data.forEach((row, rowIndex) => {
    row.forEach((text, columnIndex) => {
      tsvRows.push([
        5, 1, columnIndex + 1, 1, rowIndex + 1, 1,
        columns[columnIndex], 100 + rowIndex * 90,
        Math.max(55, text.length * 17), 24, 96 - columnIndex, text
      ].join('\t'));
    });
  });
  const parsed = tsvToGeometryRows(tsvRows.join('\n'), {
    widthPoints: 612, heightPoints: 792, pixelWidth: 1191, pixelHeight: 1684
  });
  assert.equal(parsed.wordCount, 12);
  assert.equal(parsed.rows.length, 4, 'visually aligned cells from different OCR blocks must share physical rows');
  assert.equal(parsed.meanConfidence, 95);
  assert.equal(parsed.rows[0].items[0].x, 30, "TSV page-level dimensions must override preprocessed-image dimensions");
  assert.equal(parsed.rows[0].y, 736, "the page-level TSV height must override preprocessed-image height");
  const headerless = tsvToGeometryRows(tsvRows.slice(1).join(String.fromCharCode(10)), {
    widthPoints: 612, heightPoints: 792, pixelWidth: 1191, pixelHeight: 1684
  });
  assert.equal(headerless.wordCount, 12, "headerless Tesseract.js TSV must be parsed");
  assert.equal(headerless.rows.length, 4);
  const blocks = geometryRowsToBlocks(parsed.rows);
  const table = blocks.find(block => block.type === 'table');
  assert.ok(table, 'word positions must reconstruct a real table');
  assert.equal(table.rows.length, 4);
  assert.deepEqual(table.rows[0], ['Item', 'Location', 'Count']);
  assert.deepEqual(table.rows[1], ['Router', 'Office A', '4']);
  assert.deepEqual(table.rows[3], ['Monitor', 'Office B', '7']);
});

test('OCR geometry ignores tiny isolated scan marks but preserves punctuation in words', () => {
  const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
  const rows = [header, [1,1,0,0,0,0,0,0,612,792,-1,''].join('\t')];
  const words = [
    [5,1,1,1,1,1,40,100,42,10,92,'Body'],
    [5,1,1,1,1,2,90,100,3,2,88,'.'],
    [5,1,1,1,1,3,110,100,40,4,6,'|'],
    [5,1,1,1,1,4,160,100,8,2,0,'-'],
    [5,1,1,1,1,5,190,100,42,10,91,'A-B']
  ];
  rows.push(...words.map(row => row.join('\t')));
  const parsed = tsvToGeometryRows(rows.join('\n'), {
    widthPoints:612,heightPoints:792,pixelWidth:612,pixelHeight:792
  });
  assert.equal(parsed.wordCount, 2);
  assert.deepEqual(parsed.rows[0].items.map(item => item.text), ['Body','A-B']);
});

test('geometry heading detection requires heading-like wording, not font size alone', () => {
  const source = [
    {y:700,size:14,items:[{x:36,width:450,size:14,text:'This agreement is made at Sampleton on the 25th day of September 2026 between:'}]},
    {y:680,size:14,items:[{x:36,width:420,size:14,text:'two-bedroom flat with one covered parking space, together with the fittings listed'}]},
    {y:660,size:11,items:[{x:36,width:40,size:11,text:'damage.'}]},
    {y:640,size:11,items:[{x:36,width:70,size:11,text:'responsibility.'}]},
    {y:620,size:11,items:[{x:36,width:90,size:11,text:'1. PREMISES'}]},
    {y:600,size:18,items:[{x:36,width:120,size:18,text:'5.MAINTENANCE'}]},
    {y:580,size:11,items:[{x:36,width:150,size:11,text:'SCHEDULE OF FITTINGS'}]}
  ];
  const blocks = geometryRowsToBlocks(source);
  assert.deepEqual(blocks.map(block => block.type), [
    'paragraph','paragraph','paragraph','paragraph','heading','heading','heading'
  ]);
  assert.ok(blocks[5].size <= 13.2, 'numbered headings must not inherit oversized OCR glyph heights');
});

test('DOCX scanned-page footer is moved out of the body and page numbering is normalized', async () => {
  const buffer = await blocksToDocx([{
    page: { widthPoints: 612, heightPoints: 792 },
    blocks: [
      { type: 'paragraph', text: 'Body content remains editable.', size: 11, x: 36, y: 700, right: 300, lastY: 700 },
      { type: 'paragraph', text: 'SPECIMEN footer notice. Page 10f2', size: 7, x: 36, y: 30, right: 540, lastY: 30 }
    ]
  }], 'footer-check.pdf');
  const zip = new AdmZip(buffer);
  const body = zip.getEntry('word/document.xml').getData().toString('utf8');
  const footerEntry = zip.getEntries().find(entry => entry.entryName.startsWith('word/footer') && entry.entryName.endsWith('.xml'));
  assert.ok(footerEntry, 'footer text must be serialized into a real Word footer');
  const footer = footerEntry.getData().toString('utf8');
  assert.match(body, /Body content remains editable/);
  assert.doesNotMatch(body, /SPECIMEN footer notice/);
  assert.match(footer, /SPECIMEN footer notice/);
  assert.match(footer, /Page 1/);
  assert.doesNotMatch(footer, /10f2/);
});

test('geometry paragraphs retain their right edge and last baseline', () => {
  const blocks = geometryRowsToBlocks([{
    y: 700,
    size: 11,
    items: [{ x: 54, width: 180, size: 11, text: 'A positioned paragraph line' }]
  }]);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'paragraph');
  assert.equal(blocks[0].right, 234);
  assert.equal(blocks[0].lastY, 700);
});

test('paragraph lines merge only when font, baseline, alignment and previous line width match', () => {
  const blocks = [
    { type: 'paragraph', text: 'This is a full first line', size: 11, x: 36, y: 700, lastY: 700, right: 548 },
    { type: 'paragraph', text: 'and this is its continuation.', size: 11, x: 36, y: 685, lastY: 685, right: 330 }
  ];
  const merged = mergeParagraphLines(blocks);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].text, 'This is a full first line and this is its continuation.');
  assert.equal(merged[0].lastY, 685);
  assert.equal(merged[0].lineCount, 2);

  const shortPreviousLine = mergeParagraphLines([
    { ...blocks[0], right: 400 },
    blocks[1],
    { type: 'paragraph', text: 'A farther line sets the content edge.', size: 11, x: 36, y: 670, right: 548 }
  ]);
  assert.equal(shortPreviousLine.length, 3, 'a short previous line must not absorb the next paragraph');

  const differentFont = mergeParagraphLines([
    blocks[0],
    { ...blocks[1], size: 12 }
  ]);
  assert.equal(differentFont.length, 2, 'a font-size change must keep a paragraph boundary');
});

test('paragraph merge joins line-break hyphens but preserves repeated compound hyphens', () => {
  assert.equal(joinParagraphLineText('transfor-', 'masi berikutnya'), 'transformasi berikutnya');
  assert.equal(joinParagraphLineText('tanda-', 'tanda'), 'tanda-tanda');
  assert.equal(joinParagraphLineText('baris pertama', 'baris kedua'), 'baris pertama baris kedua');
});

test('headings and tables remain separate while body paragraphs merge', () => {
  const merged = mergeParagraphLines([
    { type: 'heading', text: 'Heading', size: 18, x: 36, y: 740, right: 220 },
    { type: 'paragraph', text: 'A full body line', size: 11, x: 36, y: 700, right: 548 },
    { type: 'paragraph', text: 'Body continuation', size: 11, x: 36, y: 685, right: 320 },
    { type: 'table', rows: [['A', 'B']], x: 36, y: 640, right: 548 }
  ]);
  assert.equal(merged.length, 3);
  assert.equal(merged[1].text, 'A full body line Body continuation');
  assert.equal(merged[2].type, 'table');
});

test('DOCX rejects negative page dimensions before they become negative twips', async () => {
  await assert.rejects(
    blocksToDocx([{
      page: { widthPoints: -56.5, heightPoints: 792 },
      blocks: [{ type: 'paragraph', text: 'Must not serialize with a negative page size.', size: 11 }]
    }], 'invalid-page-size.pdf'),
    /Dimensi halaman 1 tidak valid.*Lebar=-56.5 pt/i
  );
});

test('DOCX sections use content-derived printable margins and exact paragraph line spacing', async () => {
  const buffer = await blocksToDocx([{
    page: { widthPoints: 612, heightPoints: 792 },
    blocks: [
      { type: 'heading', level: 1, text: 'Sample heading', size: 18, x: 54, y: 750, right: 250, lastY: 750 },
      { type: 'paragraph', text: 'Sample body paragraph that must stay editable.', size: 11, x: 60, y: 700, right: 520, lastY: 686 }
    ]
  }], 'margin-check.pdf');
  const zip = new AdmZip(buffer);
  const xml = zip.getEntry('word/document.xml').getData().toString('utf8');
  const section = xml.match(/<w:pgMar\b[^>]*\/>/)?.[0] || '';
  assert.match(section, /w:left="1080"/, 'left margin follows the minimum source x-coordinate');
  assert.match(section, /w:right="1840"/, 'right margin follows the maximum source right edge');
  assert.doesNotMatch(section, /w:(?:top|right|bottom|left)="0"/, 'page margins must not be zero');
  assert.match(xml, /<w:spacing\b[^>]*w:line="\d+"[^>]*w:lineRule="exact"/);
  assert.match(xml, /<w:ind\b[^>]*w:left="120"/, 'paragraph indentation is relative to the page content margin');
});

test('paragraph image detection allows image paragraphs to avoid exact line spacing', () => {
  const imageRun = { constructor: { name: 'ImageRun' } };
  assert.equal(paragraphHasImageRun({ children: [imageRun] }), true);
  assert.equal(paragraphHasImageRun({ children: [{ constructor: { name: 'TextRun' } }] }), false);
});

async function makeScannedTablePdf() {
  const canvas = createCanvas(1240, 1754);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 1240, 1754);
  context.fillStyle = '#111111';
  context.font = 'bold 54px Arial';
  const rows = [
    ['Item', 'Location', 'Count'],
    ['Router', 'Office A', '4'],
    ['Laptop', 'Office A', '12'],
    ['Monitor', 'Office B', '7'],
    ['Printer', 'Warehouse', '3']
  ];
  const columns = [75, 500, 1030];
  rows.forEach((row, rowIndex) => {
    const y = 280 + rowIndex * 175;
    row.forEach((text, columnIndex) => context.fillText(text, columns[columnIndex], y));
  });
  const image = canvas.toBuffer('image/png');
  const doc = new PDFDocument({ size: 'A4', margin: 0 });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  doc.image(image, 0, 0, { width: 595.28, height: 841.89 });
  doc.fontSize(9).text('Pg 1', 520, 810);
  doc.end();
  await finished;
  return Buffer.concat(chunks);
}

test('scanned PDF table OCR produces editable Word content without a page image', async () => {
  const source = await makeScannedTablePdf();
  const engine = require('../ocr-engine');
  const originalRecognizeImage = engine.recognizeImage;
  engine.recognizeImage = async () => ({
    text: 'Item  Location  Count\nRouter  Office A  4\nLaptop  Office A  12\nMonitor  Office B  7\nPrinter  Warehouse  3',
    tsv: ''
  });
  try {
    const output = await createLayoutPreservingFile('docx', source, 'scanned-inventory.pdf');
    assert.equal(output.layoutMethod, 'editable-layout-rebuild');
    assert.equal(output.editableText, true);
    assert.equal(output.pageCount, 1);
    assert.equal(output.ocrPageCount, 1);
    const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
    assert.equal(zip.getEntries().filter(entry => entry.entryName.startsWith('word/media/')).length, 0);
    const documentXml = zip.getEntry('word/document.xml').getData().toString('utf8');
    assert.doesNotMatch(documentXml, /<w:drawing>/);
    assert.ok(documentXml.includes('<w:p>') || documentXml.includes('<w:tbl>'));
  } finally {
    engine.recognizeImage = originalRecognizeImage;
  }
});
