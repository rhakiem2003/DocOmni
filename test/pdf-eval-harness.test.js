const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const AdmZip = require('adm-zip');
const { generateEvalFixtures, FIXTURE_DIR } = require('../scripts/generate-eval-fixtures');
const { readDocxStructure } = require('../scripts/eval-convert');
const { extractPdfTextGeometry, renderPdfPages, normalizePdfViewBox } = require('../pdf-render-engine');
const { createLayoutPreservingFile } = require('../layout-converter');
const {
  geometryRowsToRegions,
  geometryRowsToBlocks,
  geometryRowsToEditableBlocks,
  vectorLinesToTableBlock,
  mergeParagraphLines,
  blocksToDocx
} = require('../layout-rebuild-engine');

test('PDF page view boxes are normalized without negative dimensions', () => {
  assert.deepEqual(
    normalizePdfViewBox([595.28, 841.89, 0, 0], 1),
    [0, 0, 595.28, 841.89]
  );
  assert.deepEqual(
    normalizePdfViewBox([-18, -12, 577, 830], 1),
    [-18, -12, 577, 830],
    'negative page origins are valid when the rectangle extent remains positive'
  );
  assert.throws(
    () => normalizePdfViewBox([10, 10, 10, 800], 2),
    /lebar atau tinggi kotak halaman nol.*halaman 2/i
  );
  assert.throws(
    () => normalizePdfViewBox([0, 0, Number.NaN, 800], 3),
    /koordinat kotak halaman.*halaman 3/i
  );
});

const fixtureNames = [
  'single-column.pdf',
  'two-column.pdf',
  'ruled-table.pdf',
  'merged-cells-table.pdf',
  'unruled-table-empty-cells.pdf',
  'landscape.pdf',
  'rotate-90.pdf',
  'cropbox-shifted.pdf',
  'styled-text.pdf',
  'image-and-text.pdf',
  'full-page-background-text.pdf'
];

test('PDF evaluation fixture generator creates valid synthetic files', async () => {
  await generateEvalFixtures();
  for (const name of fixtureNames) {
    const buffer = await fs.readFile(path.join(FIXTURE_DIR, name));
    assert.equal(buffer.subarray(0, 5).toString('ascii'), '%PDF-', name + ' must be a PDF');
    const geometry = await extractPdfTextGeometry(buffer);
    assert.equal(geometry.pageCount, 1, name + ' must contain exactly one page');
  }
});

test('PDF with reversed MediaBox corners converts to editable DOCX with positive page dimensions', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'single-column.pdf'));
  const sourceText = source.toString('latin1');
  const marker = '/MediaBox ';
  const mediaBoxStart = sourceText.indexOf(marker);
  const mediaBoxEnd = sourceText.indexOf(']', mediaBoxStart);
  assert.ok(mediaBoxStart >= 0 && mediaBoxEnd > mediaBoxStart, 'generated PDF must expose its MediaBox');
  const mediaBoxToken = sourceText.slice(mediaBoxStart, mediaBoxEnd + 1);
  const coordinates = sourceText.slice(mediaBoxStart + marker.length + 1, mediaBoxEnd).trim().split(' ');
  assert.equal(coordinates.length, 4);
  const reversedBox = '[' + [coordinates[2], coordinates[3], coordinates[0], coordinates[1]].join(' ') + ']';
  const replacement = marker + reversedBox;
  assert.equal(replacement.length, mediaBoxToken.length, 'the test mutation must not change PDF byte offsets');
  const reversedPdf = Buffer.from(sourceText.replace(mediaBoxToken, replacement), 'latin1');
  const geometry = await extractPdfTextGeometry(reversedPdf);
  const page = geometry.pages[0];
  assert.ok(page.widthPoints > 0 && page.heightPoints > 0);
  assert.ok(page.rows.flatMap(row => row.items).some(item => item.text.includes('FIELD OPERATIONS REPORT')));
  const output = await createLayoutPreservingFile('docx', reversedPdf, 'reversed-media-box.pdf');
  assert.equal(output.editableText, true);
  assert.equal(output.pageCount, 1);
  const xml = new AdmZip(Buffer.from(output.dataBase64, 'base64'))
    .getEntry('word/document.xml').getData().toString('utf8');
  assert.match(xml, /FIELD OPERATIONS REPORT/);
});

test('PDF.js viewport transform accounts for page rotation and returns the rotated page size', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'rotate-90.pdf'));
  const geometry = await extractPdfTextGeometry(source);
  const page = geometry.pages[0];

  assert.ok(page.displayWidthPoints > page.displayHeightPoints,
    'the original PDF viewer should display the rotated page as landscape');
  assert.ok(page.widthPoints < page.heightPoints,
    'editable geometry is normalized to the original portrait media frame');
  assert.equal(page.sourceRotation, 90);
  assert.equal(page.rotationNormalized, true);

  const items = page.rows.flatMap(row => row.items);
  assert.ok(items.length > 2);
  assert.ok(items.every(item =>
    item.x >= -0.5 &&
    item.y >= -0.5 &&
    item.x + item.width <= page.widthPoints + 0.5 &&
    item.y <= page.heightPoints + 0.5
  ), 'normalized text bounding boxes must stay inside the original media viewport');
  assert.ok(items.some(item => item.width > item.height * 2),
    'normalized text should remain horizontal and editable rather than narrow vertical runs');

  const rendered = await renderPdfPages(source, {
    renderAllPages: true,
    maxRenderPages: 2,
    scale: 1,
    maxDimension: 1800,
    maxPixels: 4000000
  });
  assert.ok(rendered.pages[0].width > rendered.pages[0].height,
    'the renderer must use the same rotated viewport orientation');
});

test('editable DOCX records landscape page orientation for wide PDF viewports', async () => {
  await generateEvalFixtures();
  for (const fixture of ['landscape.pdf']) {
    const source = await fs.readFile(path.join(FIXTURE_DIR, fixture));
    const output = await createLayoutPreservingFile('docx', source, fixture);
    const xml = new AdmZip(Buffer.from(output.dataBase64, 'base64'))
      .getEntry('word/document.xml').getData().toString('utf8');
    assert.match(xml, /<w:pgSz[^>]*w:orient=\"landscape\"/,
      fixture + ' must not be serialized as portrait paper');
  }
});

test('90-degree PDF rotation is normalized into readable editable DOCX text', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'rotate-90.pdf'));
  const output = await createLayoutPreservingFile('docx', source, 'rotate-90.pdf');
  const xml = new AdmZip(Buffer.from(output.dataBase64, 'base64'))
    .getEntry('word/document.xml').getData().toString('utf8');
  assert.match(xml, /ROTATED PAGE CHECK/);
  assert.match(xml, /ninety degree rotation/);
  assert.match(xml, /Text coordinates are defined on a portrait media box/);
  assert.match(xml, /<w:pgSz[^>]*w:orient=\"portrait\"/);
  assert.doesNotMatch(xml, /<w:drawing|<w:pict/,
    'rotation normalization must not replace page content with an image');
});

test('PDF.js viewport transform applies the shifted CropBox origin to text coordinates', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'cropbox-shifted.pdf'));
  const geometry = await extractPdfTextGeometry(source);
  const page = geometry.pages[0];
  const heading = page.rows.flatMap(row => row.items)
    .find(item => item.text === 'SHIFTED CROP BOX');

  assert.ok(Math.abs(page.widthPoints - 547.28) < 0.2);
  assert.ok(Math.abs(page.heightPoints - 781.89) < 0.2);
  assert.ok(heading, 'the CropBox heading must remain in the extracted text');
  assert.ok(Math.abs(heading.x - 18) < 0.5,
    'the heading x-coordinate must be relative to the CropBox left edge');
});

test('PDF font metadata preserves bold, italic, and common font families in editable DOCX', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'styled-text.pdf'));
  const geometry = await extractPdfTextGeometry(source);
  const items = geometry.pages[0].rows.flatMap(row => row.items);
  const findText = prefix => items.find(item => item.text.startsWith(prefix));

  const boldSans = findText('BOLD SANS SERIF SAMPLE');
  const italicSerif = findText('Italic serif sample');
  const monospace = findText('MONOSPACE');
  const regularSerif = findText('Regular serif sample');

  assert.equal(boldSans.bold, true);
  assert.equal(boldSans.italics, false);
  assert.equal(boldSans.fontFamily, 'Arial');
  assert.equal(italicSerif.bold, false);
  assert.equal(italicSerif.italics, true);
  assert.equal(italicSerif.fontFamily, 'Times New Roman');
  assert.equal(monospace.bold, true);
  assert.equal(monospace.fontFamily, 'Courier New');
  assert.equal(regularSerif.bold, false);
  assert.equal(regularSerif.italics, false);
  assert.equal(regularSerif.fontFamily, 'Times New Roman');

  const output = await createLayoutPreservingFile('docx', source, 'styled-text.pdf');
  const xml = new AdmZip(Buffer.from(output.dataBase64, 'base64'))
    .getEntry('word/document.xml').getData().toString('utf8');
  assert.match(xml, /w:ascii="Arial"/);
  assert.match(xml, /w:ascii="Times New Roman"/);
  assert.match(xml, /w:ascii="Courier New"/);
  assert.match(xml, /<w:b\s*\/>/);
  assert.match(xml, /<w:i\s*\/>/);
});

test('native inline PDF images are extracted with viewport position and size', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'image-and-text.pdf'));
  const geometry = await extractPdfTextGeometry(source);
  const page = geometry.pages[0];

  assert.equal(page.images.length, 1);
  const image = page.images[0];
  assert.ok(Buffer.isBuffer(image.data));
  assert.equal(image.data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(Math.abs(image.x - 52) < 0.5);
  assert.ok(Math.abs(image.y - 729.89) < 0.5);
  assert.ok(Math.abs(image.widthPoints - 250) < 0.5);
  assert.ok(Math.abs(image.heightPoints - 125) < 0.5);
  assert.ok(image.data.length < 100000, 'embedded images should be bounded in size');
});

test('editable DOCX inserts an inline image between native text without exact image line spacing', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'image-and-text.pdf'));
  const output = await createLayoutPreservingFile('docx', source, 'image-and-text.pdf');
  const xml = new AdmZip(Buffer.from(output.dataBase64, 'base64'))
    .getEntry('word/document.xml').getData().toString('utf8');
  const paragraphs = xml.split('<w:p>').slice(1)
    .map(paragraph => '<w:p>' + paragraph.split('</w:p>')[0] + '</w:p>');
  const imageParagraph = paragraphs.find(paragraph => paragraph.includes('<w:drawing'));

  assert.ok(imageParagraph, 'the embedded PDF graphic should become an inline Word drawing');
  assert.doesNotMatch(imageParagraph, /w:lineRule="exact"/,
    'inline image paragraphs must not use exact line spacing');
  assert.ok(xml.includes('caption remains native editable text'));
  assert.ok(xml.includes('final native paragraph'));
  const headingIndex = xml.indexOf('DOCUMENT WITH EMBEDDED GRAPHIC');
  const imageIndex = xml.indexOf('<w:drawing');
  const captionIndex = xml.indexOf('caption remains native editable text');
  const finalTextIndex = xml.indexOf('final native paragraph');
  assert.ok(headingIndex < imageIndex && imageIndex < captionIndex && captionIndex < finalTextIndex,
    'the inline image should remain in its source reading order');
  assert.equal(xml.split('<w:drawing').length - 1, 1);
});

test('PPTX export preserves embedded PDF images as positioned picture objects', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'image-and-text.pdf'));
  const output = await createLayoutPreservingFile('pptx', source, 'image-and-text.pdf');
  const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
  const media = zip.getEntries().filter(entry =>
    entry.entryName.startsWith('ppt/media/') && entry.entryName.toLowerCase().endsWith('.png')
  );
  const slide = zip.getEntry('ppt/slides/slide1.xml').getData().toString('utf8');

  assert.equal(media.length, 1, 'the source embedded graphic should be stored as one PPTX media asset');
  assert.ok(slide.includes('<p:pic>'), 'the source image should become a native PowerPoint picture');
  assert.ok(slide.includes('DOCUMENT WITH EMBEDDED GRAPHIC'));
  assert.ok(slide.includes('caption remains native editable text'));
});

test('near full-page background images are ignored when native text is present', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'full-page-background-text.pdf'));
  const geometry = await extractPdfTextGeometry(source);
  const page = geometry.pages[0];

  assert.ok(page.rows.some(row => row.items.some(item =>
    item.text.includes('NATIVE TEXT OVER A FULL PAGE BACKGROUND')
  )));
  assert.equal(page.images.length, 0,
    'a near full-page image on a page with native text should be treated as a background');
  const output = await createLayoutPreservingFile('docx', source, 'full-page-background-text.pdf');
  const xml = new AdmZip(Buffer.from(output.dataBase64, 'base64'))
    .getEntry('word/document.xml').getData().toString('utf8');
  assert.equal(xml.split('<w:drawing').length - 1, 0,
    'the background image must not be pasted over editable text');
});

test('paragraph merging keeps font emphasis and run boundaries across visual lines', () => {
  const merged = mergeParagraphLines([
    {
      type: 'paragraph',
      text: 'Transfor-',
      size: 11,
      x: 54,
      y: 700,
      lastY: 700,
      right: 548,
      runs: [{ text: 'Transfor-', bold: true, fontFamily: 'Arial' }]
    },
    {
      type: 'paragraph',
      text: 'masi berikutnya.',
      size: 11,
      x: 54,
      y: 685,
      lastY: 685,
      right: 330,
      runs: [{ text: 'masi berikutnya.', italics: true, fontFamily: 'Times New Roman' }]
    }
  ]);

  assert.equal(merged.length, 1);
  assert.equal(merged[0].text, 'Transformasi berikutnya.');
  assert.equal(merged[0].runs.map(run => run.text).join(''), merged[0].text);
  assert.equal(merged[0].runs[0].text, 'Transfor');
  assert.equal(merged[0].runs[0].bold, true);
  assert.equal(merged[0].runs[1].text, 'masi berikutnya.');
  assert.equal(merged[0].runs[1].italics, true);
  assert.equal(merged[0].runs[1].fontFamily, 'Times New Roman');
});

test('table DOCX uses neutral borders and preserves per-cell emphasis without a forced blue header', async () => {
  const output = await blocksToDocx([{
    page: { widthPoints: 612, heightPoints: 792 },
    blocks: [{
      type: 'table',
      size: 11,
      x: 54,
      y: 700,
      lastY: 640,
      right: 500,
      anchors: [54, 280],
      rows: [
        ['Description', 'Amount'],
        ['Standard item', '100'],
        ['', '200']
      ],
      cellRuns: [
        [
          [{ text: 'Description', bold: true, fontFamily: 'Arial' }],
          [{ text: 'Amount', bold: false, fontFamily: 'Arial' }]
        ],
        [
          [{ text: 'Standard item', bold: false, fontFamily: 'Times New Roman' }],
          [{ text: '100', bold: false, fontFamily: 'Courier New' }]
        ],
        [
          [],
          [{ text: '200', bold: false, fontFamily: 'Courier New' }]
        ]
      ]
    }]
  }], 'neutral-table.pdf');
  const xml = new AdmZip(output).getEntry('word/document.xml').getData().toString('utf8');
  assert.match(xml, /B7B7B7/, 'table borders should use a thin neutral gray');
  assert.doesNotMatch(xml, /2457C5|FFFFFF/, 'the converter must not impose the old blue-and-white header theme');
  assert.match(xml, /Times New Roman/);
  assert.match(xml, /Courier New/);
  assert.match(xml, /<w:b\s*\/>/, 'only the cell run explicitly marked bold should be bold');
  assert.match(xml, /<w:gridSpan|w:gridCol/, 'the table grid should remain editable');
});

test('vector paths become editable grid cells with wrapped text and empty cells preserved', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'ruled-table.pdf'));
  const geometry = await extractPdfTextGeometry(source);
  const page = geometry.pages[0];

  assert.ok(page.vectorLines.length >= 9, 'PDF vector strokes should be retained as geometry');
  assert.ok(page.vectorLines.some(line => line.orientation === 'horizontal'));
  assert.ok(page.vectorLines.some(line => line.orientation === 'vertical'));

  const table = vectorLinesToTableBlock(page.rows, page.vectorLines);
  assert.ok(table, 'the ruled grid should become a native table');
  assert.equal(table.source, 'vector-grid');
  assert.equal(table.rows.length, 5);
  assert.equal(table.gridColumnCount, 3);
  assert.match(table.rows[1][1], /secure inter-office connectivity/);
  assert.deepEqual(table.rows[4], ['Cable', '', '5'],
    'the empty middle cell must not collapse the last column');

  const blocks = geometryRowsToEditableBlocks(page.rows, page.vectorLines);
  assert.equal(blocks.filter(block => block.type === 'table').length, 1);
  assert.ok(blocks.some(block => block.text === 'INVENTORY REGISTER'));
});

test('ruled table DOCX preserves PDF row heights with Word at-least spacing', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'ruled-table.pdf'));
  const geometry = await extractPdfTextGeometry(source);
  const table = vectorLinesToTableBlock(geometry.pages[0].rows, geometry.pages[0].vectorLines);
  assert.ok(table?.rowHeightsPoints?.length === table.rows.length);
  assert.ok(table.rowHeightsPoints.every(height => height >= 20),
    'source vector rows should have a measurable height');
  const output = await createLayoutPreservingFile('docx', source, 'ruled-table.pdf');
  const xml = new AdmZip(Buffer.from(output.dataBase64, 'base64'))
    .getEntry('word/document.xml').getData().toString('utf8');
  const rowHeights = xml.match(/<w:trHeight[^>]*w:hRule=\"atLeast\"[^>]*\/>/g) || [];
  assert.equal(rowHeights.length, table.rows.length,
    'each vector row should retain its source minimum height in Word');
});

test('vector grid reconstruction detects columnSpan and rowSpan for merged cells', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'merged-cells-table.pdf'));
  const geometry = await extractPdfTextGeometry(source);
  const table = vectorLinesToTableBlock(geometry.pages[0].rows, geometry.pages[0].vectorLines);
  assert.ok(table, 'the vector grid should be detected');
  assert.deepEqual(table.rows[1], ['Merged asset and owner', '', '10']);
  assert.equal(table.gridRows[1][0].columnSpan, 2,
    'the internal vertical divider is absent for the merged horizontal cell');
  assert.equal(table.gridRows[2][0].rowSpan, 2,
    'the internal horizontal divider is absent for the merged vertical cell');
  assert.ok(!table.gridRows[3].some(cell => cell.columnIndex === 0),
    'the row-spanned cell must not create a duplicate continuation value');
  assert.ok(table.rows[2][1].includes('A long description'));
  assert.ok(table.rows[2][1].includes('remaining'));
  assert.ok(table.rows[2][1].includes('editable'));
  assert.equal(table.rows[3][2], '', 'the empty quantity cell must remain an explicit cell');
  assert.ok(!table.rows[3][1].includes('editable'),
    'text next to a cell boundary must not be duplicated into the following row');
});

test('DOCX vector tables serialize horizontal and vertical cell merges as editable Word cells', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'merged-cells-table.pdf'));
  const output = await createLayoutPreservingFile('docx', source, 'merged-cells-table.pdf');
  const zip = new AdmZip(Buffer.from(output.dataBase64, 'base64'));
  const xml = zip.getEntry('word/document.xml').getData().toString('utf8');
  assert.ok(xml.includes('<w:gridSpan w:val="2"'), 'the merged horizontal cell should serialize as a grid span');
  assert.ok(xml.includes('<w:vMerge w:val="restart"'), 'the merged vertical cell should start a vertical merge');
  assert.ok(xml.includes('<w:vMerge w:val="continue"'), 'the following row should contain the vertical merge continuation');
  assert.ok(xml.includes('Merged asset and owner'));
  assert.ok(xml.includes('Merged over two rows'));
  assert.ok(!xml.includes('<w:drawing') && !xml.includes('<w:pict'),
    'the reconstructed DOCX must contain table cells, not a pasted page image');
});

test('XY-cut reads the left column completely before the right column', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'two-column.pdf'));
  const geometry = await extractPdfTextGeometry(source);
  const regions = geometryRowsToRegions(geometry.pages[0].rows);
  assert.ok(regions.length >= 3, 'a spanning title and two text columns should form distinct regions');

  const orderedBlocks = regions.flatMap(region =>
    geometryRowsToBlocks(region.rows, { bodySize: region.bodySize })
  );
  const orderedText = orderedBlocks.map(block =>
    block.type === 'table' ? block.rows.flat().join(' ') : block.text
  ).join('\\n');
  const leftClosing = orderedText.indexOf('Left column closing statement.');
  const rightHeading = orderedText.indexOf('RIGHT COLUMN — SECTION B');
  const rightClosing = orderedText.indexOf('Right column closing statement.');

  assert.ok(leftClosing >= 0, 'left column closing text must be retained');
  assert.ok(rightHeading >= 0, 'right column heading must be retained');
  assert.ok(rightClosing >= 0, 'right column closing text must be retained');
  assert.ok(leftClosing < rightHeading, 'the entire left column must precede the right column');
  assert.ok(rightHeading < rightClosing, 'the right column must retain top-to-bottom order');
  assert.match(orderedText, /^TWO-COLUMN BRIEFING/, 'the spanning page title must remain first');
});

test('editable DOCX preserves two-column regions in separate borderless Word cells', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'two-column.pdf'));
  const geometry = await extractPdfTextGeometry(source);
  const blocks = geometryRowsToEditableBlocks(geometry.pages[0].rows);
  const columns = blocks.find(block => block.type === 'columns');
  assert.ok(columns, 'detected parallel columns should remain a distinct layout block');
  assert.equal(columns.columns.length, 2);
  const leftText = columns.columns[0].map(block => block.text || '').join(' ');
  const rightText = columns.columns[1].map(block => block.text || '').join(' ');
  assert.match(leftText, /Left column closing statement/);
  assert.match(rightText, /Right column closing statement/);
  assert.doesNotMatch(leftText, /RIGHT COLUMN/);
  assert.doesNotMatch(rightText, /LEFT COLUMN/);

  const output = await createLayoutPreservingFile('docx', source, 'two-column.pdf');
  const xml = new AdmZip(Buffer.from(output.dataBase64, 'base64'))
    .getEntry('word/document.xml').getData().toString('utf8');
  assert.equal((xml.match(/<w:tbl>/g) || []).length, 1,
    'the side-by-side layout should use one native Word layout table');
  assert.equal((xml.match(/<w:tc>/g) || []).length, 2,
    'the left and right text flows must occupy separate cells');
  assert.match(xml, /RIGHT COLUMN — SECTION B/);
  assert.match(xml, /Left column closing statement/);
  assert.match(xml, /Right column closing statement/);
  assert.match(xml, /<w:insideV[^>]*w:val=\"none\"/,
    'the layout table must not introduce visible borders');
});

test('PDF-derived Word headings explicitly override the blue Heading theme color', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'single-column.pdf'));
  const output = await createLayoutPreservingFile('docx', source, 'single-column.pdf');
  const xml = new AdmZip(Buffer.from(output.dataBase64, 'base64'))
    .getEntry('word/document.xml').getData().toString('utf8');
  const titleStart = xml.indexOf('FIELD OPERATIONS REPORT');
  const paragraphStart = xml.lastIndexOf('<w:p>', titleStart);
  const paragraphEnd = xml.indexOf('</w:p>', titleStart);
  const titleParagraph = xml.slice(paragraphStart, paragraphEnd);
  assert.match(titleParagraph, /<w:color w:val=\"111111\"/,
    'headings must have explicit black text rather than inherit Word theme blue');
});

test('XY-cut does not split unruled tables with empty cells into page columns', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'unruled-table-empty-cells.pdf'));
  const geometry = await extractPdfTextGeometry(source);
  const regions = geometryRowsToRegions(geometry.pages[0].rows);
  assert.equal(regions.length, 1, 'the aligned anchors and empty cells must stay in one region');
  const blocks = geometryRowsToBlocks(regions[0].rows, { bodySize: regions[0].bodySize });
  const table = blocks.find(block => block.type === 'table');
  assert.ok(table, 'the existing fallback should continue detecting the unruled table');
  assert.equal(table.rows.length, 5);
  assert.deepEqual(table.rows[2], ['Backup', '', 'Pending', 'High']);
  assert.deepEqual(table.rows[3], ['Security', 'IT', '', 'Medium']);
  assert.equal(table.cellRuns[0][0][0].bold, true, 'source-bold table headings should remain bold');
  assert.equal(table.cellRuns[1][0][0].bold, false, 'body cells should not inherit header emphasis');
});

test('XY-cut does not treat a ruled table as two document columns', async () => {
  await generateEvalFixtures();
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'ruled-table.pdf'));
  const geometry = await extractPdfTextGeometry(source);
  const regions = geometryRowsToRegions(geometry.pages[0].rows);
  assert.equal(regions.length, 1, 'three repeated table anchors must prevent a column cut');
});

test('evaluation harness reports editable DOCX paragraphs, tables, and sections', async () => {
  const source = await fs.readFile(path.join(FIXTURE_DIR, 'single-column.pdf'));
  const output = await createLayoutPreservingFile('docx', source, 'single-column.pdf');
  const stats = readDocxStructure(Buffer.from(output.dataBase64, 'base64'));
  assert.equal(stats.sectionCount, 1);
  assert.ok(stats.paragraphCount > 0);
  assert.deepEqual(stats.paragraphsPerSection.reduce((sum, value) => sum + value, 0), stats.paragraphCount);
  assert.equal(stats.tableCount, 0);
});
