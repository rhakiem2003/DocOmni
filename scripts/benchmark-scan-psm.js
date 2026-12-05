const fs = require('node:fs/promises');
const path = require('node:path');
const { renderPdfPages } = require('../pdf-render-engine');
const { recognizeImage } = require('../ocr-engine');

const ROOT = path.join(__dirname, '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'indonesian-documents');
const OUT_DIR = path.join(ROOT, 'test', 'artifacts', 'indonesian-benchmark');
const MODES = [4, 6, 11];
const CASES = [
  {
    fixture: 'formulir-administrasi-scan.pdf',
    anchors: ['FORMULIR PERMOHONAN ADMINISTRASI', 'DATA PEMOHON', 'JENIS PERMOHONAN', 'PERNYATAAN PEMOHON']
  },
  {
    fixture: 'rekening-koran-scan.pdf',
    anchors: ['REKENING KORAN', 'SALDO AWAL', 'SALDO AKHIR', 'BANK CONTOH']
  },
  {
    fixture: 'surat-jalan-scan.pdf',
    anchors: ['SURAT JALAN BARANG', 'SJ-2026-0087', 'PENGIRIM', 'PENERIMA']
  }
];

function normalize(text) {
  return String(text || '').normalize('NFKC').toLocaleLowerCase('id-ID')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const pagesByCase = new Map();
  for (const item of CASES) {
    const buffer = await fs.readFile(path.join(FIXTURES, item.fixture));
    const rendered = await renderPdfPages(buffer, {
      renderAllPages: true, scale: 1.8, maxDimension: 1800, maxPixels: 3000000
    });
    pagesByCase.set(item.fixture, rendered.pages);
  }

  const rows = [];
  for (const item of CASES) {
    const pages = pagesByCase.get(item.fixture) || [];
    for (const psm of MODES) {
      const pageTexts = [];
      const confidences = [];
      let wordCount = 0;
      for (let index = 0; index < pages.length; index++) {
        const page = pages[index];
        const started = Date.now();
        const result = await recognizeImage(page.image, {
          speedMode: false,
          disablePaddle: true,
          pageSegmentationMode: psm,
          suppressAutoRetry: true
        });
        pageTexts.push(String(result.text || ''));
        if (Number.isFinite(Number(result.confidence))) confidences.push(Number(result.confidence));
        const pageWordCount = String(result.tsv || '').split(/\r?\n/)
          .filter(line => line && line.split('\t')[0] === '5').length;
        wordCount += pageWordCount;
        console.log(item.fixture + ' PSM=' + psm + ' page=' + (index + 1) +
          ' confidence=' + (result.confidence ?? 'n/a') +
          ' words=' + pageWordCount +
          ' ms=' + (Date.now() - started));
      }
      const combined = normalize(pageTexts.join('\n'));
      const matched = item.anchors.filter(anchor => combined.includes(normalize(anchor)));
      rows.push({
        fixture: item.fixture,
        psm,
        pages: pages.length,
        matchedAnchors: matched.length,
        expectedAnchors: item.anchors.length,
        anchorRecallPercent: Number((100 * matched.length / item.anchors.length).toFixed(1)),
        missingAnchors: item.anchors.filter(anchor => !matched.includes(anchor)),
        meanConfidence: confidences.length
          ? Number((confidences.reduce((sum, value) => sum + value, 0) / confidences.length).toFixed(2))
          : null,
        wordCount,
        sampleText: pageTexts.join('\n').slice(0, 4000)
      });
    }
  }
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    preprocessing: 'Tesseract quality preprocessing (same original + CLAHE candidate set for all PSM modes)',
    psmModes: MODES,
    results: rows
  };
  const jsonPath = path.join(OUT_DIR, 'scan-psm-comparison.json');
  const mdPath = path.join(OUT_DIR, 'scan-psm-comparison.md');
  await fs.writeFile(jsonPath, JSON.stringify(report, null, 2) + '\n');
  const lines = [
    '# Scan OCR PSM comparison',
    '',
    'Preprocessing is held constant; only Tesseract page segmentation mode changes.',
    '',
    '| Fixture | PSM | Anchor recall | Mean confidence | Words | Missing anchors |',
    '|---|---:|---:|---:|---:|---|'
  ];
  for (const row of rows) {
    lines.push('| ' + row.fixture + ' | ' + row.psm + ' | ' +
      row.matchedAnchors + '/' + row.expectedAnchors + ' (' + row.anchorRecallPercent + '%) | ' +
      (row.meanConfidence ?? 'n/a') + ' | ' + row.wordCount + ' | ' +
      (row.missingAnchors.join(', ') || 'none') + ' |');
  }
  lines.push('', '## Notes', '',
    '- Anchor recall measures known title/field phrases only; it is not a character-level OCR accuracy metric.',
    '- Confidence is the mean Tesseract page confidence. It should not replace inspection of wrong dates, IDs, or amounts.',
    '- This comparison does not change DocOmni production defaults.');
  await fs.writeFile(mdPath, lines.join('\n') + '\n');
  console.log('SCAN_PSM_JSON=' + jsonPath);
  console.log('SCAN_PSM_MD=' + mdPath);
  console.table(rows.map(row => ({
    fixture: row.fixture, psm: row.psm,
    anchors: row.matchedAnchors + '/' + row.expectedAnchors,
    confidence: row.meanConfidence, words: row.wordCount
  })));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
