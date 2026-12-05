const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { extractPdfTextGeometry, renderPdfPages } = require('../pdf-render-engine');
const { classifyDocumentType } = require('../document-classifier');
const { geometryRowsToEditableBlocks } = require('../layout-rebuild-engine');
const { generateIndonesianBenchmarkFixtures, FIXTURE_DIR, CASES } = require('../scripts/generate-indonesian-benchmark');

test('Indonesian benchmark generates seven digital categories and three scan variants', async () => {
  const result = await generateIndonesianBenchmarkFixtures();
  assert.equal(result.cases.length, 10);
  assert.equal(result.cases.filter(item => !item.scan).length, 7);
  assert.equal(result.cases.filter(item => item.scan).length, 3);
  assert.deepEqual(CASES.filter(item => item.scan).map(item => item.ocrPsm), [4, 11, 4]);
  for (const item of CASES) {
    const buffer = await fs.readFile(path.join(FIXTURE_DIR, item.fixture));
    assert.equal(buffer.subarray(0, 5).toString('ascii'), '%PDF-');
    assert.ok(buffer.length > 2000, item.fixture + ' should contain a non-empty PDF');
  }
});

test('digital Indonesian fixtures expose native text while scan variants are image-only', async () => {
  await generateIndonesianBenchmarkFixtures();
  for (const item of CASES) {
    const buffer = await fs.readFile(path.join(FIXTURE_DIR, item.fixture));
    const geometry = await extractPdfTextGeometry(buffer);
    const wordCount = geometry.pages.reduce((sum, page) =>
      sum + page.rows.reduce((rowSum, row) =>
        rowSum + row.items.reduce((itemSum, word) => itemSum + String(word.text || '').trim().split(/\s+/).filter(Boolean).length, 0), 0), 0);
    if (item.scan) {
      assert.equal(wordCount, 0, item.fixture + ' should not retain native PDF text');
      const rendered = await renderPdfPages(buffer, { renderAllPages: true, scale: 1, maxDimension: 1200, maxPixels: 2000000 });
      assert.ok(rendered.pages.length > 0 && rendered.pages.every(page => page.image), item.fixture + ' must render as a scan image');
    } else {
      assert.ok(wordCount >= 25, item.fixture + ' should expose native text for digital conversion');
    }
  }
});

test('makalah spanning heading stays between the page header and editable two-column body', async () => {
  await generateIndonesianBenchmarkFixtures();
  const buffer = await fs.readFile(path.join(FIXTURE_DIR, 'makalah-id.pdf'));
  const geometry = await extractPdfTextGeometry(buffer);
  const blocks = geometryRowsToEditableBlocks(geometry.pages[1].rows);
  assert.equal(blocks.length, 3, 'header, spanning section title and body columns should remain separate blocks');
  assert.equal(blocks[0].type, 'paragraph');
  assert.match(blocks[0].text, /ARSIP CONTOH/);
  assert.equal(blocks[1].type, 'heading');
  assert.match(blocks[1].text, /MAKALAH - METODE DAN HASIL/);
  assert.equal(blocks[2].type, 'columns');
  assert.equal(blocks[2].columns.length, 2);
  assert.ok(blocks[2].columns[0].some(block => /METODE PENELITIAN/.test(block.text || '')));
  assert.ok(blocks[2].columns[1].some(block => /HASIL DAN PEMBAHASAN/.test(block.text || '')));
  assert.ok(!blocks.some(block => block.type === 'table'),
    'parallel prose columns must not be reconstructed as a data table');
});

test('native PDF text in each Indonesian document category supports the expected advisory classifier', async () => {
  await generateIndonesianBenchmarkFixtures();
  for (const item of CASES.filter(value => !value.scan)) {
    const buffer = await fs.readFile(path.join(FIXTURE_DIR, item.fixture));
    const geometry = await extractPdfTextGeometry(buffer);
    const text = geometry.pages.flatMap(page => page.rows.flatMap(row => row.items.map(word => word.text))).join(' ');
    const result = classifyDocumentType({ filename: item.fixture, format: 'pdf', text });
    assert.equal(result.documentType, item.expectedType, item.fixture + ' classification: ' + JSON.stringify(result));
    assert.ok(['high', 'medium'].includes(result.strength), item.fixture + ' should have sufficient semantic evidence');
  }
});
