const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const AdmZip = require('adm-zip');
const mammoth = require('mammoth');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { createLayoutPreservingFile } = require('../layout-converter');
const { renderPdfPages } = require('../pdf-render-engine');
const { generateEvalFixtures, FIXTURE_DIR } = require('./generate-eval-fixtures');

const ROOT = path.join(__dirname, '..');
const OUTPUT_DIR = path.join(ROOT, 'test', 'artifacts', 'pdf-eval');
const BASELINE_PATH = path.join(ROOT, 'eval-baseline.json');
const RENDER_OPTIONS = {
  renderAllPages: true,
  maxRenderPages: 20,
  maxScannedPages: 20,
  scale: 1,
  maxDimension: 1800,
  maxPixels: 4000000
};

function findSoffice() {
  const candidates = [
    process.env.SOFFICE_PATH,
    'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
    'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe'
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      require('node:fs').accessSync(candidate);
      return candidate;
    } catch {}
  }
  try {
    const result = execFileSync('where.exe', ['soffice.exe'], {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim().split(/\r?\n/)[0];
    if (result) return result;
  } catch {}
  try {
    const result = spawnSync('which', ['soffice'], { encoding: 'utf8' });
    if (result.status === 0 && result.stdout.trim()) return result.stdout.trim().split(/\r?\n/)[0];
  } catch {}
  return null;
}

function findWord() {
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  const candidates = [
    process.env.WINWORD_PATH,
    ...roots.flatMap(root => [
      path.join(root, 'Microsoft Office', 'Root', 'Office16', 'WINWORD.EXE'),
      path.join(root, 'Microsoft Office', 'Office16', 'WINWORD.EXE')
    ])
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      require('node:fs').accessSync(candidate);
      return candidate;
    } catch {}
  }
  return null;
}

function countMatches(source, pattern) {
  return (source.match(pattern) || []).length;
}

function readDocxStructure(buffer) {
  const zip = new AdmZip(buffer);
  const entry = zip.getEntry('word/document.xml');
  if (!entry) throw new Error('DOCX tidak memiliki word/document.xml.');
  const xml = entry.getData().toString('utf8');
  const bodyMatch = xml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/);
  const body = bodyMatch ? bodyMatch[1] : xml;
  const sectionEnds = [];
  const regex = /<w:sectPr\b[\s\S]*?<\/w:sectPr>/g;
  let match;
  while ((match = regex.exec(body))) sectionEnds.push({ start: match.index, end: regex.lastIndex });
  const paragraphsPerSection = [];
  const tablesPerSection = [];
  let cursor = 0;
  for (const section of sectionEnds) {
    const chunk = body.slice(cursor, section.end);
    paragraphsPerSection.push(countMatches(chunk, /<w:p(?:\s|>)/g));
    tablesPerSection.push(countMatches(chunk, /<w:tbl(?:\s|>)/g));
    cursor = section.end;
  }
  if (cursor < body.length) {
    paragraphsPerSection.push(countMatches(body.slice(cursor), /<w:p(?:\s|>)/g));
    tablesPerSection.push(countMatches(body.slice(cursor), /<w:tbl(?:\s|>)/g));
  }
  if (!paragraphsPerSection.length) {
    paragraphsPerSection.push(countMatches(body, /<w:p(?:\s|>)/g));
    tablesPerSection.push(countMatches(body, /<w:tbl(?:\s|>)/g));
  }
  return {
    paragraphCount: countMatches(body, /<w:p(?:\s|>)/g),
    tableCount: countMatches(body, /<w:tbl(?:\s|>)/g),
    sectionCount: Math.max(1, sectionEnds.length),
    paragraphsPerSection,
    tablesPerSection
  };
}

async function pixelSimilarity(sourceBuffer, outputBuffer, width = 256, height = 256) {
  const [sourceImage, outputImage] = await Promise.all([
    loadImage(sourceBuffer),
    loadImage(outputBuffer)
  ]);
  const sourceCanvas = createCanvas(width, height);
  const outputCanvas = createCanvas(width, height);
  const sourceContext = sourceCanvas.getContext('2d');
  const outputContext = outputCanvas.getContext('2d');
  sourceContext.fillStyle = '#ffffff';
  sourceContext.fillRect(0, 0, width, height);
  outputContext.fillStyle = '#ffffff';
  outputContext.fillRect(0, 0, width, height);
  sourceContext.drawImage(sourceImage, 0, 0, width, height);
  outputContext.drawImage(outputImage, 0, 0, width, height);
  const a = sourceContext.getImageData(0, 0, width, height).data;
  const b = outputContext.getImageData(0, 0, width, height).data;
  let difference = 0;
  for (let i = 0; i < a.length; i += 4) {
    difference += Math.abs(a[i] - b[i]);
    difference += Math.abs(a[i + 1] - b[i + 1]);
    difference += Math.abs(a[i + 2] - b[i + 2]);
  }
  const maximum = width * height * 3 * 255;
  return Number((100 * (1 - difference / maximum)).toFixed(2));
}

async function compareRenderedPages(sourcePages, outputPages) {
  const count = Math.min(sourcePages.length, outputPages.length);
  if (!count) return { visualSimilarityPercent: null, comparedPageCount: 0 };
  const scores = [];
  for (let index = 0; index < count; index++) {
    if (!sourcePages[index]?.image || !outputPages[index]?.image) continue;
    scores.push(await pixelSimilarity(sourcePages[index].image, outputPages[index].image));
  }
  return {
    visualSimilarityPercent: scores.length
      ? Number((scores.reduce((sum, value) => sum + value, 0) / scores.length).toFixed(2))
      : null,
    comparedPageCount: scores.length
  };
}

async function convertWithLibreOffice(soffice, docxPath, targetDir, profileDir) {
  await fs.mkdir(targetDir, { recursive: true });
  await fs.mkdir(profileDir, { recursive: true });
  const args = [
    '--headless',
    '-env:UserInstallation=' + pathToFileURL(profileDir).href,
    '--convert-to', 'pdf',
    '--outdir', targetDir,
    docxPath
  ];
  execFileSync(soffice, args, {
    cwd: ROOT,
    timeout: 120000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const pdfPath = path.join(targetDir, path.basename(docxPath, '.docx') + '.pdf');
  await fs.access(pdfPath);
  return pdfPath;
}

async function convertWithWord(wordPath, docxPath, targetDir) {
  await fs.mkdir(targetDir, { recursive: true });
  const pdfPath = path.join(targetDir, path.basename(docxPath, '.docx') + '.pdf');
  const scriptPath = path.join(__dirname, 'render-docx-with-word.ps1');
  execFileSync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-File', scriptPath,
    '-DocxPath', docxPath,
    '-PdfPath', pdfPath
  ], {
    cwd: ROOT,
    timeout: 180000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await fs.access(pdfPath);
  return pdfPath;
}

async function evaluateFixture(name, renderer) {
  const sourcePath = path.join(FIXTURE_DIR, name);
  const sourceBuffer = await fs.readFile(sourcePath);
  const sourceRendered = await renderPdfPages(sourceBuffer, RENDER_OPTIONS);
  if (!sourceRendered.pageCount || !sourceRendered.pages.length) {
    throw new Error('PDF sumber tidak dapat dirender untuk evaluasi.');
  }

  const conversion = await createLayoutPreservingFile('docx', sourceBuffer, name, {
    scale: 1,
    maxRenderPages: 20,
    maxDimension: 1800,
    maxPixels: 4000000
  });
  const docxBuffer = Buffer.from(conversion.dataBase64, 'base64');
  const docxPath = path.join(OUTPUT_DIR, name.replace(/\.pdf$/i, '.docx'));
  await fs.writeFile(docxPath, docxBuffer);

  const structure = readDocxStructure(docxBuffer);
  const mammothText = await mammoth.extractRawText({ buffer: docxBuffer });
  const mammothParagraphCount = mammothText.value
    .split(/\n\s*\n/)
    .filter(value => value.trim()).length;

  let docxPages = structure.sectionCount;
  let pageCountMethod = 'docx-section-structure-estimate';
  let pageCountDiff = docxPages - sourceRendered.pageCount;
  let visualSimilarityPercent = null;
  let comparedPageCount = 0;
  let visualError = null;

  if (renderer) {
    try {
      const pdfPath = renderer.type === 'microsoft-word'
        ? await convertWithWord(
          renderer.executable,
          docxPath,
          path.join(OUTPUT_DIR, 'rendered-pdf-word')
        )
        : await convertWithLibreOffice(
          renderer.executable,
          docxPath,
          path.join(OUTPUT_DIR, 'rendered-pdf-libreoffice'),
          path.join(OUTPUT_DIR, 'lo-profile-' + name.replace(/\.pdf$/i, ''))
        );
      const convertedPdf = await fs.readFile(pdfPath);
      const convertedRendered = await renderPdfPages(convertedPdf, RENDER_OPTIONS);
      docxPages = convertedRendered.pageCount;
      pageCountMethod = renderer.type + '-rendered-pdf';
      pageCountDiff = docxPages - sourceRendered.pageCount;
      const visual = await compareRenderedPages(sourceRendered.pages, convertedRendered.pages);
      visualSimilarityPercent = visual.visualSimilarityPercent;
      comparedPageCount = visual.comparedPageCount;
    } catch (error) {
      visualError = String(error?.message || error).slice(0, 280);
    }
  }

  return {
    fixture: name,
    sourcePages: sourceRendered.pageCount,
    docxPages,
    pageCountDiff,
    pageCountMethod,
    visualSimilarityPercent,
    comparedPageCount,
    paragraphCount: structure.paragraphCount,
    paragraphsPerPage: structure.paragraphsPerSection,
    mammothParagraphCount,
    tableCount: structure.tableCount,
    docxSectionCount: structure.sectionCount,
    error: visualError
  };
}

function comparisonRows(current, baseline) {
  const byName = new Map((baseline?.fixtures || []).map(item => [item.fixture, item]));
  return current.map(item => {
    const previous = byName.get(item.fixture);
    return {
      fixture: item.fixture,
      pdf: item.sourcePages,
      docx: item.docxPages,
      diff: item.pageCountDiff,
      similarity: item.visualSimilarityPercent === null ? '—' : item.visualSimilarityPercent + '%',
      paragraphs: item.paragraphCount,
      paragraphDelta: previous ? item.paragraphCount - previous.paragraphCount : '—',
      tables: item.tableCount,
      tableDelta: previous ? item.tableCount - previous.tableCount : '—'
    };
  });
}

async function runEvaluation() {
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  await generateEvalFixtures();
  const soffice = findSoffice();
  const word = findWord();
  const renderer = word
    ? { type: 'microsoft-word', executable: word }
    : soffice
      ? { type: 'libreoffice', executable: soffice }
      : null;
  if (renderer?.type === 'microsoft-word') {
    console.log('Microsoft Word terdeteksi; pagination dan kemiripan visual diuji melalui Word COM: ' + word);
  } else if (renderer?.type === 'libreoffice') {
    console.log('Microsoft Word tidak ditemukan; LibreOffice dipakai sebagai renderer alternatif: ' + soffice);
  } else {
    console.log('Microsoft Word dan LibreOffice tidak ditemukan; metrik visual dilewati. DOCX dinilai dengan metrik struktural.');
  }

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
  const fixtures = [];
  for (const name of fixtureNames) {
    try {
      fixtures.push(await evaluateFixture(name, renderer));
    } catch (error) {
      fixtures.push({
        fixture: name,
        sourcePages: null,
        docxPages: null,
        pageCountDiff: null,
        pageCountMethod: 'failed',
        visualSimilarityPercent: null,
        comparedPageCount: 0,
        paragraphCount: null,
        paragraphsPerPage: [],
        mammothParagraphCount: null,
        tableCount: null,
        error: String(error?.stack || error).slice(0, 800)
      });
    }
  }

  const current = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    runtime: process.version,
    renderer: renderer?.type || null,
    microsoftWord: word || null,
    libreOffice: soffice || null,
    visualMetricsAvailable: Boolean(renderer),
    fixtures
  };

  let baseline = null;
  try {
    baseline = JSON.parse(await fs.readFile(BASELINE_PATH, 'utf8'));
  } catch {}

  if (!baseline) {
    await fs.writeFile(BASELINE_PATH, JSON.stringify(current, null, 2) + '\n', 'utf8');
    baseline = current;
    console.log('Baseline inicial tersimpan: ' + BASELINE_PATH);
  } else {
    console.log('Baseline dipertahankan: ' + BASELINE_PATH);
  }

  console.table(comparisonRows(fixtures, baseline));
  const failures = fixtures.filter(item => item.error);
  if (failures.length) {
    console.log('Fixture gagal dievaluasi: ' + failures.map(item => item.fixture).join(', '));
  }
  return current;
}

if (require.main === module) {
  runEvaluation().catch(error => {
    console.error('Evaluasi konversi PDF gagal:', error);
    process.exitCode = 1;
  });
}

module.exports = {
  findSoffice,
  findWord,
  convertWithWord,
  readDocxStructure,
  pixelSimilarity,
  runEvaluation
};
