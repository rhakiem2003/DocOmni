const fs = require('node:fs/promises');
const path = require('node:path');
const { renderPdfPages } = require('../pdf-render-engine');
const { recognizeImage } = require('../ocr-engine');
const { tsvToGeometryRows, geometryRowsToEditableBlocks } = require('../layout-rebuild-engine');

async function main() {
  const root = path.join(__dirname, '..');
  const pdf = await fs.readFile(path.join(root, 'test', 'fixtures', 'indonesian-documents', 'surat-jalan-scan.pdf'));
  const rendered = await renderPdfPages(pdf, {
    renderAllPages: true, scale: 1.8, maxDimension: 1800, maxPixels: 3000000
  });
  const image = rendered.pages[0];
  const ocr = await recognizeImage(image.image, {
    speedMode: false, disablePaddle: true,
    pageSegmentationMode: 4, suppressAutoRetry: true
  });
  const geom = tsvToGeometryRows(ocr.tsv, {
    widthPoints: image.widthPoints,
    heightPoints: image.heightPoints,
    pixelWidth: image.width,
    pixelHeight: image.height
  });
  const blocks = geometryRowsToEditableBlocks(geom.rows);
  const tsv = String(ocr.tsv || '').split(/\r?\n/).filter(line => /SJ|2026|0087|Surat|Jalan/i.test(line));
  const rows = geom.rows.filter(row => row.items.some(item => /SJ|2026|0087|Surat|Jalan/i.test(item.text)));
  const result = {
    textContainsNumber: /SJ-2026-0087/i.test(ocr.text),
    textSample: String(ocr.text || '').slice(0, 1100),
    tsvMatches: tsv,
    geometryRows: rows,
    outputBlocks: blocks.filter(block => /SJ|2026|0087|Surat|Jalan/i.test(block.text || ''))
      .map(block => ({ type: block.type, text: block.text, rows: block.rows })),
    wordCount: geom.wordCount,
    dimensions: { width: image.width, height: image.height, widthPoints: image.widthPoints, heightPoints: image.heightPoints }
  };
  const output = path.join(root, 'test', 'artifacts', 'indonesian-benchmark', 'surat-jalan-ocr-debug.json');
  await fs.writeFile(output, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
