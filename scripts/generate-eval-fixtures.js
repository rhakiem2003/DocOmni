const fs = require('node:fs/promises');
const path = require('node:path');
const PDFDocument = require('pdfkit');
const { createCanvas } = require('@napi-rs/canvas');

const FIXTURE_DIR = path.join(__dirname, '..', 'test', 'fixtures', 'pdf');

async function savePdf(name, build) {
  const doc = new PDFDocument({ autoFirstPage: false, compress: true });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  build(doc);
  doc.end();
  await finished;
  await fs.writeFile(path.join(FIXTURE_DIR, name), Buffer.concat(chunks));
}

function addOneColumn(doc) {
  doc.addPage({ size: 'A4', margin: 0 });
  doc.font('Helvetica-Bold').fontSize(19).fillColor('#171717')
    .text('FIELD OPERATIONS REPORT', 54, 54, { lineBreak: false });
  doc.font('Helvetica').fontSize(11).fillColor('#222222');
  doc.text(
    'This first paragraph contains several sentences that should become one editable Word paragraph rather than a separate paragraph for every visual line. The text is intentionally long enough to wrap across multiple baselines at the same left edge.',
    54, 104, { width: 485, lineGap: 3, align: 'left' }
  );
  doc.moveDown(1.2);
  doc.text(
    'The second paragraph begins after a clear vertical gap. It includes a short follow-up sentence to provide a natural paragraph ending and help measure whether line grouping is stable.',
    54, doc.y + 14, { width: 485, lineGap: 3 }
  );
  doc.font('Helvetica-Bold').fontSize(13).text('Key observations', 54, doc.y + 26);
  doc.font('Helvetica').fontSize(11).text(
    'Daily processing remained within the planned operating range. Exceptions were reviewed and recorded for the next reporting cycle.',
    54, doc.y + 10, { width: 485, lineGap: 3 }
  );
}

function addTwoColumns(doc) {
  doc.addPage({ size: 'A4', margin: 0 });
  doc.font('Helvetica-Bold').fontSize(20).fillColor('#111111')
    .text('TWO-COLUMN BRIEFING', 52, 48, { lineBreak: false });
  doc.font('Helvetica').fontSize(10.5).fillColor('#222222');
  const left = [
    'LEFT COLUMN — SECTION A',
    'The first column contains related narrative. Each line is placed within a consistent text measure so that the reading order can be verified by column.',
    'The next paragraph continues the left column and should finish before content from the right column is read.',
    'Left column closing statement.'
  ];
  const right = [
    'RIGHT COLUMN — SECTION B',
    'This is the second column. It begins at the same vertical position as the first column and continues independently down the page.',
    'A final paragraph closes the right column without interleaving the left and right text rows.',
    'Right column closing statement.'
  ];
  const xPositions = [52, 318];
  for (let c = 0; c < 2; c++) {
    let y = 112;
    for (let i = 0; i < (c ? right : left).length; i++) {
      const text = (c ? right : left)[i];
      const bold = i === 0;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 10.5);
      doc.text(text, xPositions[c], y, { width: 224, lineGap: 2 });
      y = doc.y + (i === 0 ? 18 : 20);
    }
  }
}

function addRuledTable(doc) {
  doc.addPage({ size: 'A4', margin: 0 });
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#111111')
    .text('INVENTORY REGISTER', 48, 54);
  const xs = [48, 168, 404, 548];
  const ys = [126, 166, 226, 274, 322, 360];
  doc.lineWidth(0.7).strokeColor('#555555');
  for (const y of ys) doc.moveTo(xs[0], y).lineTo(xs[xs.length - 1], y);
  for (const x of xs) doc.moveTo(x, ys[0]).lineTo(x, ys[ys.length - 1]);
  doc.stroke();
  const rows = [
    ['Asset', 'Description', 'Qty'],
    ['Router', 'High-performance network routing unit used on the second floor for secure inter-office connectivity', '4'],
    ['Laptop', 'Standard office laptop', '12'],
    ['Monitor', '27-inch display', '7'],
    ['Cable', '', '5']
  ];
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r].length; c++) {
      const text = rows[r][c];
      doc.font(r === 0 ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor('#222222');
      doc.text(text, xs[c] + 7, ys[r] + 8, {
        width: xs[c + 1] - xs[c] - 14,
        height: ys[r + 1] - ys[r] - 12,
        lineGap: 1
      });
    }
  }
}

function addUnruledTable(doc) {
  doc.addPage({ size: 'A4', margin: 0 });
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#111111')
    .text('SERVICE STATUS', 50, 54);
  const xs = [50, 224, 382, 504];
  const rows = [
    ['Service', 'Owner', 'Status', ''],
    ['Network', 'Operations', 'Active', ''],
    ['Backup', '', 'Pending', 'High'],
    ['Security', 'IT', '', 'Medium'],
    ['Support', 'Helpdesk', 'Active', 'Low']
  ];
  let y = 136;
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r].length; c++) {
      if (!rows[r][c]) continue;
      doc.font(r === 0 ? 'Helvetica-Bold' : 'Helvetica').fontSize(10.5).fillColor('#222222')
        .text(rows[r][c], xs[c], y, { lineBreak: false });
    }
    y += 34;
  }
}

function addMergedCellsTable(doc) {
  doc.addPage({ size: 'A4', margin: 0 });
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#111111')
    .text('MERGED CELL REGISTER', 48, 48);

  const x = [48, 200, 360, 548];
  const y = [126, 166, 206, 246, 286];
  doc.lineWidth(0.7).strokeColor('#555555');

  // Outer borders and standard dividers.
  doc.moveTo(x[0], y[0]).lineTo(x[3], y[0]);
  doc.moveTo(x[0], y[1]).lineTo(x[3], y[1]);
  doc.moveTo(x[0], y[2]).lineTo(x[3], y[2]);
  doc.moveTo(x[1], y[3]).lineTo(x[3], y[3]);
  doc.moveTo(x[0], y[4]).lineTo(x[3], y[4]);

  doc.moveTo(x[0], y[0]).lineTo(x[0], y[4]);
  doc.moveTo(x[1], y[0]).lineTo(x[1], y[1]);
  doc.moveTo(x[1], y[2]).lineTo(x[1], y[4]);
  doc.moveTo(x[2], y[0]).lineTo(x[2], y[4]);
  doc.moveTo(x[3], y[0]).lineTo(x[3], y[4]);
  doc.stroke();

  const text = (value, column, top, width, height = 24, bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor('#222222')
      .text(value, x[column] + 7, top + 8, { width: width - 14, height, lineGap: 1 });
  };
  text('Asset', 0, 126, x[1] - x[0], 30, true);
  text('Description', 1, 126, x[2] - x[1], 30, true);
  text('Qty', 2, 126, x[3] - x[2], 30, true);
  text('Merged asset and owner', 0, 166, x[2] - x[0], 30);
  text('10', 2, 166, x[3] - x[2], 30);
  text('Merged over two rows', 0, 206, x[1] - x[0], 65);
  text('A long description that must wrap inside its cell while remaining editable', 1, 206, x[2] - x[1], 65);
  text('20', 2, 206, x[3] - x[2], 30);
  text('Second line in the description column', 1, 246, x[2] - x[1], 30);
  // The final quantity cell is deliberately empty.
}

function addLandscape(doc) {
  doc.addPage({ size: 'A4', layout: 'landscape', margin: 0 });
  doc.font('Helvetica-Bold').fontSize(20).fillColor('#111111')
    .text('LANDSCAPE SUMMARY', 52, 54);
  doc.font('Helvetica').fontSize(12).fillColor('#222222')
    .text('The source page is landscape. Its width and height must remain correct in the editable DOCX section.', 52, 108, { width: 720 });
  doc.text('A second line provides an additional baseline for coordinate and page-size checks.', 52, 150);
}

function addRotated(doc) {
  doc.addPage({ size: 'A4', margin: 0 });
  doc.page.dictionary.data.Rotate = 90;
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#111111')
    .text('ROTATED PAGE CHECK', 70, 70);
  doc.font('Helvetica').fontSize(11).fillColor('#222222')
    .text('Text coordinates are defined on a portrait media box while the page dictionary applies a ninety degree rotation.', 70, 112, { width: 450 });
}

function addCropBox(doc) {
  doc.addPage({ size: 'A4', margin: 0 });
  doc.page.dictionary.data.CropBox = [24, 30, doc.page.width - 24, doc.page.height - 30];
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#111111')
    .text('SHIFTED CROP BOX', 42, 48);
  doc.font('Helvetica').fontSize(11).fillColor('#222222')
    .text('The crop region is inset from the media box. Position extraction should use the displayed viewport origin.', 42, 92, { width: 470 });
}

function addStyledText(doc) {
  doc.addPage({ size: 'A4', margin: 0 });
  doc.font('Helvetica-Bold').fontSize(12).fillColor('#111111')
    .text('BOLD SANS SERIF SAMPLE', 54, 90, { lineBreak: false });
  doc.font('Times-Italic').fontSize(12).fillColor('#222222')
    .text('Italic serif sample', 54, 132, { lineBreak: false });
  doc.font('Courier-Bold').fontSize(12).fillColor('#333333')
    .text('MONOSPACE BOLD SAMPLE', 54, 174, { lineBreak: false });
  doc.font('Times-Roman').fontSize(12).fillColor('#444444')
    .text('Regular serif sample', 54, 216, { lineBreak: false });
}

function addImageAndText(doc) {
  doc.addPage({ size: 'A4', margin: 0 });
  doc.font('Helvetica-Bold').fontSize(18).fillColor('#111111')
    .text('DOCUMENT WITH EMBEDDED GRAPHIC', 48, 48);
  const canvas = createCanvas(360, 180);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f4f6f8';
  ctx.fillRect(0, 0, 360, 180);
  ctx.fillStyle = '#355c7d';
  ctx.fillRect(18, 18, 324, 144);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 30px Arial';
  ctx.fillText('DOCOMNI', 38, 82);
  ctx.font = '18px Arial';
  ctx.fillText('Synthetic chart / mark', 38, 118);
  doc.image(canvas.toBuffer('image/png'), 52, 112, { width: 250 });
  doc.font('Helvetica').fontSize(11).fillColor('#222222')
    .text('The caption remains native editable text below the embedded image.', 52, 250, { width: 480 });
  doc.text('A final native paragraph verifies that the graphic does not erase surrounding content.', 52, 292, { width: 480 });
}

function addFullPageBackgroundWithText(doc) {
  doc.addPage({ size: 'A4', margin: 0 });
  const canvas = createCanvas(800, 1120);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#e8edf2';
  ctx.fillRect(0, 0, 800, 1120);
  ctx.fillStyle = '#d5dce4';
  ctx.fillRect(24, 24, 752, 1072);
  doc.image(canvas.toBuffer('image/png'), 0, 0, {
    width: doc.page.width,
    height: doc.page.height
  });
  doc.font('Helvetica-Bold').fontSize(20).fillColor('#111111')
    .text('NATIVE TEXT OVER A FULL PAGE BACKGROUND', 54, 82);
  doc.font('Helvetica').fontSize(11).fillColor('#222222')
    .text('This source page contains real text and a nearly full-page background image. The editable conversion must ignore the background image.', 54, 132, { width: 480 });
}

async function generateEvalFixtures() {
  await fs.mkdir(FIXTURE_DIR, { recursive: true });
  await savePdf('single-column.pdf', addOneColumn);
  await savePdf('two-column.pdf', addTwoColumns);
  await savePdf('ruled-table.pdf', addRuledTable);
  await savePdf('merged-cells-table.pdf', addMergedCellsTable);
  await savePdf('unruled-table-empty-cells.pdf', addUnruledTable);
  await savePdf('landscape.pdf', addLandscape);
  await savePdf('rotate-90.pdf', addRotated);
  await savePdf('cropbox-shifted.pdf', addCropBox);
  await savePdf('styled-text.pdf', addStyledText);
  await savePdf('image-and-text.pdf', addImageAndText);
  await savePdf('full-page-background-text.pdf', addFullPageBackgroundWithText);
  return FIXTURE_DIR;
}

if (require.main === module) {
  generateEvalFixtures()
    .then(dir => console.log('PDF evaluation fixtures generated: ' + dir))
    .catch(error => {
      console.error('Gagal membuat fixture evaluasi PDF:', error);
      process.exitCode = 1;
    });
}

module.exports = { generateEvalFixtures, FIXTURE_DIR };
