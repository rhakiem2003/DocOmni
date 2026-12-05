const assert = require('node:assert/strict');
const test = require('node:test');
const { createCanvas } = require('@napi-rs/canvas');
const { detectRasterTableLines } = require('../raster-grid-engine');
const { findVectorGrid, vectorLinesToTableBlock } = require('../layout-rebuild-engine');

const PAGE = { widthPoints: 595.2, heightPoints: 841.8 };
const SCALE = 1.5;

function drawPdfLine(context, x1, y1, x2, y2) {
  const px = value => value * SCALE;
  const py = value => (PAGE.heightPoints - value) * SCALE;
  context.beginPath();
  context.moveTo(px(x1), py(y1));
  context.lineTo(px(x2), py(y2));
  context.stroke();
}

function createFormPage() {
  const width = Math.ceil(PAGE.widthPoints * SCALE);
  const height = Math.ceil(PAGE.heightPoints * SCALE);
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#FFFFFF';
  context.fillRect(0, 0, width, height);
  context.strokeStyle = '#282828';
  context.lineWidth = 2;

  const partialRules = [732, 709, 686, 663, 640, 617];
  const fullRules = [827, 756, 580, 556, 532, 509, 485, 461, 437, 414, 390,
    366, 331, 308, 284, 260, 236, 212, 189, 165, 141, 117, 94, 70, 46];
  for (const y of fullRules) drawPdfLine(context, 26, y, 574, y);
  for (const y of partialRules) drawPdfLine(context, 26, y, 450, y);

  const verticals = [26, 75, 151, 193, 231, 272, 358, 428, 450, 494, 553, 574];
  for (const x of verticals) drawPdfLine(context, x, 46, x, 827);

  // Simulate a portrait occupying a merged cell. Its internal dark features
  // would look like false table rules unless the placement is masked first.
  const photo = {
    sourceId: 'portrait',
    x: 454,
    y: 755,
    widthPoints: 116,
    heightPoints: 175
  };
  const imageX = photo.x * SCALE;
  const imageY = (PAGE.heightPoints - photo.y) * SCALE;
  const imageW = photo.widthPoints * SCALE;
  const imageH = photo.heightPoints * SCALE;
  context.fillStyle = '#A71923';
  context.fillRect(imageX, imageY, imageW, imageH);
  context.fillStyle = '#1B1B1B';
  for (let i = 0; i < 14; i++) {
    const x = imageX + 8 + i * 8;
    context.fillRect(x, imageY + 20 + (i % 4) * 12, 3, imageH - 35);
  }
  return { buffer: canvas.toBuffer('image/png'), photo };
}

test('raster table detector keeps partial rules beside portrait cells and ignores photo pixels', async () => {
  const { buffer, photo } = createFormPage();
  const result = await detectRasterTableLines(buffer, PAGE, { imagePlacements: [photo] });

  assert.ok(result.lines.length > 30, 'expected a useful set of table rules');
  assert.ok(result.diagnostic.horizontalRules >= 25);

  const partial = result.lines.filter(line =>
    line.orientation === 'horizontal' &&
    Math.abs(line.y - 732) <= 2
  );
  assert.ok(partial.length >= 1, 'expected the row separator beside the photo');
  assert.ok(partial.some(line =>
    line.x1 < 30 && line.x2 > 430 && line.x2 < 470
  ), 'partial separator should end at the portrait cell');

  const grid = findVectorGrid(result.lines);
  assert.ok(grid, 'expected the detected rules to form a table grid');
  assert.ok(grid.xs.length >= 8, 'expected multiple editable columns');
  assert.ok(grid.ys.length >= 20, 'expected multiple editable rows');
});

test('raster table detector reports empty input without throwing', async () => {
  const result = await detectRasterTableLines(Buffer.alloc(0), PAGE);
  assert.deepEqual(result.lines, []);
  assert.equal(result.diagnostic.reason, 'missing-rendered-page');
});


test('partial work-history separators split adjacent cells but keep the company cell vertically merged', () => {
  const lines = [];
  const verticals = [26, 151, 358, 393, 481, 574];
  for (const x of verticals) {
    lines.push({ orientation: 'vertical', x, y1: 359, y2: 454 });
  }
  for (const y of [454, 430, 359]) {
    lines.push({ orientation: 'horizontal', x1: 26, x2: 574, y });
  }
  // These dividers exist only in the date and position/pay columns. The
  // company-detail cell between x=151 and x=358 must continue across both.
  for (const [x1, x2] of [[26, 151], [358, 574]]) {
    lines.push({ orientation: 'horizontal', x1, x2, y: 407 });
  }
  const rows = [
    { y: 444, items: [{ x: 40, width: 60, size: 10, text: 'MASA KERJA' }] },
    { y: 420, items: [{ x: 175, width: 150, size: 10, text: 'PT Contoh' }] },
    { y: 395, items: [
      { x: 40, width: 35, size: 10, text: 'DARI' },
      { x: 365, width: 28, size: 10, text: 'AWAL' }
    ] },
    { y: 370, items: [
      { x: 40, width: 55, size: 10, text: 'SAMPAI' },
      { x: 365, width: 35, size: 10, text: 'AKHIR' }
    ] }
  ];
  const table = vectorLinesToTableBlock(rows, lines);
  assert.ok(table, 'expected a reconstructed grid');
  const company = table.gridRows[1].find(cell => cell.columnIndex === 1);
  assert.ok(company, 'expected the company-detail cell');
  assert.equal(company.rowSpan, 2, 'company details should merge over DARI/SAMPAI rows');
  assert.match(company.text, /PT Contoh/);
  const dateTop = table.gridRows[1].find(cell => cell.columnIndex === 0);
  const dateBottom = table.gridRows[2].find(cell => cell.columnIndex === 0);
  assert.ok(dateTop && dateBottom, 'date cells should split into separate rows');
  assert.equal(dateTop.rowSpan, 1);
  assert.equal(dateBottom.rowSpan, 1);
});
