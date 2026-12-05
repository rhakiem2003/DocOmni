const fs = require('node:fs/promises');
const path = require('node:path');
const AdmZip = require('adm-zip');
const mammoth = require('mammoth');
const { createLayoutPreservingFile } = require('../layout-converter');
const { classifyDocumentType } = require('../document-classifier');
const { renderPdfPages } = require('../pdf-render-engine');
const { findWord, convertWithWord, readDocxStructure, pixelSimilarity } = require('./eval-convert');
const { generateIndonesianBenchmarkFixtures, FIXTURE_DIR, CASES } = require('./generate-indonesian-benchmark');

const ROOT = path.join(__dirname, '..');
const OUTPUT_DIR = path.join(ROOT, 'test', 'artifacts', 'indonesian-benchmark');
const REPORT_JSON = path.join(OUTPUT_DIR, 'benchmark-results.json');
const REPORT_MD = path.join(OUTPUT_DIR, 'benchmark-report.md');

function normalize(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase('id-ID')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

async function scoreVisualPages(sourcePages, outputPages) {
  const count = Math.min(sourcePages.length, outputPages.length);
  const scores = [];
  for (let i = 0; i < count; i++) {
    if (!sourcePages[i]?.image || !outputPages[i]?.image) continue;
    scores.push(await pixelSimilarity(sourcePages[i].image, outputPages[i].image));
  }
  return scores.length
    ? Number((scores.reduce((sum, value) => sum + value, 0) / scores.length).toFixed(2))
    : null;
}

async function evaluateCase(item, wordPath) {
  const sourcePath = path.join(FIXTURE_DIR, item.fixture);
  const sourceBuffer = await fs.readFile(sourcePath);
  const sourceRender = await renderPdfPages(sourceBuffer, {
    renderAllPages: true, scale: 1.25, maxDimension: 1800, maxPixels: 3000000
  });
  const conversion = await createLayoutPreservingFile('docx', sourceBuffer, item.fixture, {
    scale: item.scan ? 1.8 : 1.65, maxRenderPages: 20, maxDimension: 1800, maxPixels: 3000000,
    ocrSpeedMode: item.scan !== true,
    ocrPageSegmentationMode: item.scan ? item.ocrPsm : undefined,
    ocrSuppressAutoRetry: item.scan === true
  });
  const docxBuffer = Buffer.from(conversion.dataBase64, 'base64');
  const docxPath = path.join(OUTPUT_DIR, item.fixture.replace(/\.pdf$/i, '.docx'));
  await fs.writeFile(docxPath, docxBuffer);
  const extracted = await mammoth.extractRawText({ buffer: docxBuffer });
  const outputText = extracted.value || '';
  const normalizedOutput = normalize(outputText);
  const anchors = item.expectedAnchors || [];
  const matchedAnchors = anchors.filter(anchor => normalizedOutput.includes(normalize(anchor)));
  const docxStructure = readDocxStructure(docxBuffer);
  const zip = new AdmZip(docxBuffer);
  const documentXml = zip.getEntry('word/document.xml').getData().toString('utf8');
  const classification = classifyDocumentType({ filename: item.fixture, format: 'pdf', text: outputText });

  let wordPageCount = null;
  let visualSimilarity = null;
  let renderError = null;
  if (wordPath) {
    try {
      const renderedPdfPath = await convertWithWord(wordPath, docxPath, path.join(OUTPUT_DIR, 'word-rendered'));
      const outputPdf = await fs.readFile(renderedPdfPath);
      const outputRender = await renderPdfPages(outputPdf, {
        renderAllPages: true, scale: 1.25, maxDimension: 1800, maxPixels: 3000000
      });
      wordPageCount = outputRender.pageCount;
      if (!item.scan) visualSimilarity = await scoreVisualPages(sourceRender.pages, outputRender.pages);
    } catch (error) {
      renderError = String(error?.message || error).slice(0, 300);
    }
  }

  return {
    fixture: item.fixture,
    category: item.category,
    expectedType: item.expectedType,
    scan: item.scan === true,
    ocrPsm: item.scan ? item.ocrPsm : null,
    sourcePages: sourceRender.pageCount,
    docxPagesBySections: docxStructure.sectionCount,
    wordPageCount,
    pageDelta: wordPageCount == null ? null : wordPageCount - sourceRender.pageCount,
    visualSimilarityPercent: visualSimilarity,
    visualMetric: item.scan ? 'not-compared: OCR reconstruction' : 'RGB 256x256 per page, mean',
    expectedAnchorCount: anchors.length,
    matchedAnchorCount: matchedAnchors.length,
    anchorRecallPercent: anchors.length ? Number((100 * matchedAnchors.length / anchors.length).toFixed(1)) : null,
    missingAnchors: anchors.filter(anchor => !matchedAnchors.includes(anchor)),
    extractedCharacterCount: outputText.length,
    paragraphCount: docxStructure.paragraphCount,
    tableCount: docxStructure.tableCount,
    hasFullPageScreenshot: /<w:drawing|<w:pict/.test(documentXml) && item.scan !== true,
    classifierType: classification.documentType,
    classifierCorrect: classification.documentType === item.expectedType,
    classifierStrength: classification.strength,
    classifierReviewRequired: classification.reviewRequired,
    ocrPageCount: conversion.ocrPageCount || 0,
    ocrGeometryPageCount: conversion.ocrGeometryPageCount || 0,
    ocrTextFallbackPageCount: conversion.ocrTextFallbackPageCount || 0,
    ocrWordCount: conversion.ocrWordCount || 0,
    ocrMeanConfidence: conversion.ocrMeanConfidence ?? null,
    warnings: conversion.warnings || [],
    error: renderError
  };
}

function renderMarkdown(report) {
  const lines = [
    '# Benchmark Dokumen Indonesia - DocOmni',
    '',
    'Dibuat: ' + report.generatedAt,
    '',
    'Fixture seluruhnya sintetis dan tidak memakai data pribadi, data rekening riil, atau faktur perusahaan aktual.',
    '',
    'Renderer: ' + (report.renderer || 'tidak tersedia'),
    '',
    '| Kategori | Fixture | Mode | PSM | Halaman PDF → Word | Recall anchor | Klasifikasi | RGB | Tabel | OCR |',
    '|---|---|---:|---:|---:|---:|---|---:|---:|---:|'
  ];
  for (const item of report.results) {
    const mode = item.scan ? 'Scan/OCR' : 'Digital';
    const pages = item.wordPageCount == null ? String(item.sourcePages) + ' → n/a' : String(item.sourcePages) + ' → ' + String(item.wordPageCount);
    const recall = item.anchorRecallPercent == null ? '—' : String(item.anchorRecallPercent) + '%';
    const classification = String(item.classifierType || '—') + ' ' + (item.classifierCorrect ? '✓' : '✗') + ' (' + item.classifierStrength + ')';
    const visual = item.visualSimilarityPercent == null ? '—' : String(item.visualSimilarityPercent) + '%';
    const ocr = item.scan ? String(item.ocrPageCount) + ' hlm / ' + String(item.ocrWordCount) + ' kata' : '—';
    lines.push('| ' + item.category + ' | ' + item.fixture + ' | ' + mode + ' | ' + (item.ocrPsm ?? '—') + ' | ' + pages + ' | ' + recall + ' | ' + classification + ' | ' + visual + ' | ' + item.tableCount + ' | ' + ocr + ' |');
  }
  const classificationHits = report.results.filter(item => item.classifierCorrect).length;
  const digital = report.results.filter(item => !item.scan);
  const scans = report.results.filter(item => item.scan);
  lines.push(
    '',
    '## Ringkasan',
    '',
    '- Kasus dievaluasi: **' + report.results.length + '** (' + digital.length + ' digital, ' + scans.length + ' scan/OCR).',
    '- Klasifikasi benar: **' + classificationHits + '/' + report.results.length + '**.',
    '- Konversi gagal: **' + report.results.filter(item => item.error).length + '**.',
    '- Scan yang direkonstruksi melalui OCR: **' + report.results.filter(item => item.scan && item.ocrPageCount > 0).length + '/' + scans.length + '**.',
    '',
    '## Detail pemeriksaan',
    ''
  );
  for (const item of report.results) {
    lines.push('### ' + item.fixture, '');
    lines.push('- Anchor teks: ' + item.matchedAnchorCount + '/' + item.expectedAnchorCount + '; hilang: ' + (item.missingAnchors.length ? item.missingAnchors.join(', ') : 'tidak ada') + '.');
    lines.push('- DOCX: ' + item.paragraphCount + ' paragraf, ' + item.tableCount + ' tabel, ' + item.docxPagesBySections + ' section.');
    lines.push('- Klasifikasi: ' + item.classifierType + '; benar: ' + item.classifierCorrect + '; review: ' + item.classifierReviewRequired + '.');
    lines.push('- OCR: ' + item.ocrPageCount + ' halaman, ' + item.ocrGeometryPageCount + ' halaman berbasis geometri, ' + item.ocrTextFallbackPageCount + ' fallback; confidence rata-rata: ' + (item.ocrMeanConfidence ?? 'n/a') + '.');
    if (item.error) lines.push('- Error render Word: ' + item.error);
    if (item.warnings.length) lines.push('- Peringatan: ' + item.warnings.join(' '));
    lines.push('');
  }
  lines.push(
    '## Catatan metodologi',
    '',
    '- Anchor adalah frasa yang diketahui dari isi sintetis. Recall anchor hanya mengukur apakah frasa kunci kembali muncul, bukan akurasi seluruh karakter.',
    '- Kemiripan RGB hanya dihitung untuk PDF digital, sebab halaman scan sengaja di-OCR menjadi teks dan tabel editable, bukan disalin sebagai gambar.',
    '- Page count diperoleh dari ekspor Microsoft Word ke PDF jika Word tersedia.',
    '- Klasifikasi adalah petunjuk awal; hasil salah atau confidence rendah perlu ditinjau dan tidak boleh mengubah teks sumber.',
    ''
  );
  return lines.join('\n');
}

async function runBenchmark() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  await generateIndonesianBenchmarkFixtures();
  const wordPath = findWord();
  console.log(wordPath ? 'Word renderer: ' + wordPath : 'Microsoft Word tidak ditemukan; hanya metrik struktur DOCX yang akan dicatat.');
  const results = [];
  for (const item of CASES) {
    process.stdout.write('Benchmark ' + item.fixture + ' ... ');
    try {
      const result = await evaluateCase(item, wordPath);
      results.push(result);
      console.log(String(result.anchorRecallPercent) + '% anchor; classifier=' + result.classifierType + '; Word pages=' + (result.wordPageCount ?? 'n/a'));
    } catch (error) {
      const failed = {
        fixture: item.fixture, category: item.category, expectedType: item.expectedType,
        scan: item.scan === true, sourcePages: null, wordPageCount: null,
        anchorRecallPercent: 0, matchedAnchorCount: 0, expectedAnchorCount: item.expectedAnchors.length,
        missingAnchors: item.expectedAnchors, paragraphCount: 0, tableCount: 0,
        classifierType: null, classifierCorrect: false, classifierStrength: 'n/a',
        classifierReviewRequired: true, ocrPageCount: 0, ocrGeometryPageCount: 0,
        ocrTextFallbackPageCount: 0, ocrWordCount: 0, ocrMeanConfidence: null,
        visualSimilarityPercent: null, warnings: [], error: String(error?.stack || error).slice(0, 800)
      };
      results.push(failed);
      console.log('FAILED: ' + String(error.message || error).slice(0, 180));
    }
  }
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    fixtureNature: 'synthetic-indonesian-document-benchmark',
    renderer: wordPath ? 'microsoft-word' : null,
    caseCount: results.length,
    results
  };
  await fs.writeFile(REPORT_JSON, JSON.stringify(report, null, 2) + '\n');
  await fs.writeFile(REPORT_MD, renderMarkdown(report));
  console.log('\nBenchmark complete. Report: ' + REPORT_MD);
  console.table(results.map(item => ({
    category: item.category,
    pages: String(item.sourcePages ?? '—') + ' → ' + String(item.wordPageCount ?? '—'),
    anchor: item.matchedAnchorCount + '/' + item.expectedAnchorCount,
    classified: String(item.classifierType || '—') + ' ' + (item.classifierCorrect ? '✓' : '✗'),
    tables: item.tableCount,
    visual: item.visualSimilarityPercent == null ? '—' : item.visualSimilarityPercent + '%',
    ocrPages: item.ocrPageCount
  })));
  return report;
}

if (require.main === module) {
  runBenchmark().catch(error => { console.error(error); process.exitCode = 1; });
}

module.exports = { runBenchmark, evaluateCase, normalize, OUTPUT_DIR };
