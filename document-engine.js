const fs = require('node:fs/promises');
const nodeFs = require('node:fs');
const path = require('node:path');
const { renderPdfPages } = require('./pdf-render-engine');
const mammoth = require('mammoth');
const ExcelJS = require('exceljs');
const AdmZip = require('adm-zip');
const { XMLParser } = require('fast-xml-parser');
const { recognizeImage } = require('./ocr-engine');
const { Document, Paragraph, HeadingLevel, Packer } = require('docx');
const PptxGenJS = require('pptxgenjs');
const PDFDocument = require('pdfkit');

const SUPPORTED_INPUTS = new Set(['.pdf', '.docx', '.xlsx', '.xlsm', '.pptx', '.csv', '.tsv', '.txt', '.md', '.png', '.jpg', '.jpeg', '.webp']);
const OUTPUT_MIME = {
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf'
};

function normalizePdfTextLine(line) {
  return String(line || '').normalize('NFKC').toUpperCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}
function pdfTextLinesMatch(left, right) {
  const a = normalizePdfTextLine(left);
  const b = normalizePdfTextLine(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const aTokens = new Set(a.split(' '));
  const bTokens = new Set(b.split(' '));
  let overlap = 0;
  for (const token of aTokens) if (bTokens.has(token)) overlap += 1;
  return overlap >= 2 && overlap / Math.max(1, Math.min(aTokens.size, bTokens.size)) >= 0.8;
}
function normalizePdfTextToken(token) {
  return normalizePdfTextLine(token).replace(/ /g, '');
}
function mergePdfLineTokens(nativeLine, ocrLine) {
  const nativeTokens = String(nativeLine || '').trim().split(' ').filter(Boolean);
  const ocrTokens = String(ocrLine || '').trim().split(' ').filter(Boolean);
  if (!nativeTokens.length || !ocrTokens.length) return String(nativeLine || '');
  const lcs = Array.from({ length: nativeTokens.length + 1 }, () => new Uint16Array(ocrTokens.length + 1));
  for (let i = nativeTokens.length - 1; i >= 0; i -= 1) {
    for (let j = ocrTokens.length - 1; j >= 0; j -= 1) {
      const left = normalizePdfTextToken(nativeTokens[i]);
      const right = normalizePdfTextToken(ocrTokens[j]);
      lcs[i][j] = left && left === right ? 1 + lcs[i + 1][j + 1] : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const anchors = []; let i = 0; let j = 0;
  while (i < nativeTokens.length && j < ocrTokens.length) {
    const left = normalizePdfTextToken(nativeTokens[i]);
    const right = normalizePdfTextToken(ocrTokens[j]);
    if (left && left === right) { anchors.push([i, j]); i += 1; j += 1; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) i += 1; else j += 1;
  }
  if (!anchors.length) return String(nativeLine || '');
  const insertions = new Map(); let cursor = 0;
  for (const [nativeIndex, ocrIndex] of anchors) {
    if (ocrIndex > cursor) insertions.set(nativeIndex, ocrTokens.slice(cursor, ocrIndex));
    cursor = ocrIndex + 1;
  }
  if (cursor < ocrTokens.length) insertions.set(nativeTokens.length, ocrTokens.slice(cursor));
  const merged = [];
  for (let index = 0; index <= nativeTokens.length; index += 1) {
    if (insertions.has(index)) merged.push(...insertions.get(index));
    if (index < nativeTokens.length) merged.push(nativeTokens[index]);
  }
  return merged.join(' ');
}
function mergeNativeTextWithOcr(nativeText, ocrText) {
  const nativeLines = normalizeText(nativeText).split('\n').map(line => line.trim()).filter(Boolean);
  const ocrLines = normalizeText(ocrText).split('\n').map(line => line.trim()).filter(Boolean);
  if (!nativeLines.length) return { text: ocrLines.join('\n'), addedLines: ocrLines.length };
  if (!ocrLines.length) return { text: nativeLines.join('\n'), addedLines: 0 };

  const lcs = Array.from({ length: nativeLines.length + 1 }, () => new Uint16Array(ocrLines.length + 1));
  for (let i = nativeLines.length - 1; i >= 0; i -= 1) {
    for (let j = ocrLines.length - 1; j >= 0; j -= 1) {
      lcs[i][j] = pdfTextLinesMatch(nativeLines[i], ocrLines[j])
        ? 1 + lcs[i + 1][j + 1]
        : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const anchors = [];
  let i = 0;
  let j = 0;
  while (i < nativeLines.length && j < ocrLines.length) {
    if (pdfTextLinesMatch(nativeLines[i], ocrLines[j])) {
      anchors.push([i, j]);
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }

  const mergedNativeLines = [...nativeLines];
  for (const [nativeIndex, ocrIndex] of anchors) {
    mergedNativeLines[nativeIndex] = mergePdfLineTokens(nativeLines[nativeIndex], ocrLines[ocrIndex]);
  }
  const insertions = new Map();
  const included = [...mergedNativeLines];
  const countTokens = value => String(value || '').trim().split(' ').filter(Boolean).length;
  const addedWords = anchors.reduce((count, [nativeIndex]) => count + Math.max(0,
    countTokens(mergedNativeLines[nativeIndex]) - countTokens(nativeLines[nativeIndex])), 0);
  let addedLines = 0;
  const addBefore = (index, line) => {
    const normalizedLine = normalizePdfTextLine(line);
    if (included.some(existing => normalizePdfTextLine(existing) === normalizedLine)) return;
    const group = insertions.get(index) || [];
    if (group.some(existing => normalizePdfTextLine(existing) === normalizedLine)) return;
    group.push(line);
    insertions.set(index, group);
    included.push(line);
    addedLines += 1;
  };

  let cursor = 0;
  for (const [nativeIndex, ocrIndex] of anchors) {
    for (let k = cursor; k < ocrIndex; k += 1) addBefore(nativeIndex, ocrLines[k]);
    cursor = ocrIndex + 1;
  }
  for (let k = cursor; k < ocrLines.length; k += 1) addBefore(nativeLines.length, ocrLines[k]);

  const merged = [];
  for (let index = 0; index <= nativeLines.length; index += 1) {
    if (insertions.has(index)) merged.push(...insertions.get(index));
    if (index < nativeLines.length) merged.push(mergedNativeLines[index]);
  }
  return { text: merged.join('\n'), addedLines, addedWords };
}

function normalizeText(value) {
  return String(value || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cellToText(value) {
  if (value == null) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) return value.richText.map(part => part.text || '').join('');
    if (value.text != null) return String(value.text);
    if (value.result != null) return String(value.result);
    if (value.hyperlink) return String(value.text || value.hyperlink);
    return JSON.stringify(value);
  }
  return String(value);
}

function collectTextNodes(node, output = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectTextNodes(item, output);
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'a:t' || key === 't') {
        if (typeof value === 'string' || typeof value === 'number') output.push(String(value));
        else collectTextNodes(value, output);
      } else {
        collectTextNodes(value, output);
      }
    }
  }
  return output;
}

function collectParagraphs(node, output = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectParagraphs(item, output);
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'a:p') {
        const paragraph = collectTextNodes(value).join('');
        if (paragraph.trim()) output.push(paragraph);
      } else {
        collectParagraphs(value, output);
      }
    }
  }
  return output;
}

async function extractPdf(buffer, options = {}) {
  const startedAt = Date.now();
  const speedMode = options.speedMode !== false;
  const rendered = await renderPdfPages(buffer, {
    scale: options.renderScale || 2,
    maxDimension: options.maxRenderDimension || 2400,
    maxPixels: options.maxRenderPixels || 4500000,
    maxScannedPages: options.maxScannedPages || 30
  });
  const warnings = [...rendered.warnings];
  const pageTexts = [];
  const ocrPages = [];
  const reviewPages = [];
  const confidences = [];

  for (const page of rendered.pages) {
    if (!page.image) {
      pageTexts.push(page.nativeText);
      if (options.includeOcrReview === true) reviewPages.push({
        pageNumber: page.pageNumber,
        width: page.widthPoints || null,
        height: page.heightPoints || null,
        text: page.nativeText,
        rawText: page.nativeText,
        engine: page.nativeText ? 'PDF.js native text' : (page.renderDeferred ? 'OCR deferred' : 'No text detected'),
        confidence: null,
        geometryAligned: false,
        geometryReason: 'Halaman ini tidak menghasilkan geometri OCR.',
        words: [],
        alternatives: []
      });
      continue;
    }
    const result = await recognizeImage(page.image, {
      speedMode,
      includeReviewGeometry: options.includeOcrReview === true,
      // PDF scan pages retain the established PDF OCR pipeline. The photo-fast
      // path is reserved for standalone image uploads in Extract Text.
      disablePaddle: speedMode,
      usePaddleFallback: !speedMode
    });
    const recognizedText = normalizeText(result.text);
    const nativeText = normalizeText(page.nativeText);
    const pageText = nativeText && recognizedText
      ? mergeNativeTextWithOcr(nativeText, recognizedText).text
      : (nativeText || recognizedText);
    pageTexts.push(pageText);
    if (Number.isFinite(Number(result.confidence))) confidences.push(Number(result.confidence));
    const pageWarnings = (result.warnings || []).map(message => 'Halaman ' + page.pageNumber + ': ' + message);
    warnings.push(...pageWarnings);
    if (options.includeOcrReview === true) reviewPages.push({
      pageNumber: page.pageNumber,
      width: page.width,
      height: page.height,
      text: result.review?.text || recognizedText,
      rawText: normalizeText(result.rawText || recognizedText),
      engine: result.review?.engine || result.preprocessing?.engineUsed || 'Tesseract',
      confidence: result.review?.confidence ?? result.confidence ?? null,
      geometryAligned: result.review?.geometryAligned === true,
      geometryReason: result.review?.geometryReason || null,
      words: result.review?.words || [],
      alternatives: result.review?.alternatives || []
    });
    ocrPages.push({
      pageNumber: page.pageNumber,
      text: pageText,
      ocrText: recognizedText,
      rawText: normalizeText(result.rawText || recognizedText),
      nativeText,
      confidence: result.confidence,
      tsv: result.tsv || '',
      preprocessing: result.preprocessing || null,
      paddleLines: result.paddleLines || [],
      warnings: pageWarnings
    });
  }

  const text = normalizeText(pageTexts.join('\n\n'));
  if (ocrPages.length) {
    warnings.unshift(ocrPages.length + ' halaman PDF hasil scan diproses dengan OCR ' +
      (speedMode ? 'Fast (Tesseract).' : 'Deep (Tesseract dan PaddleOCR sesuai quality gate).'));
    warnings.push('Hasil OCR PDF scan merupakan kandidat transkripsi; cocokkan nominal, tabel, dan nama terhadap halaman visual asli.');
  }
  const averageConfidence = confidences.length
    ? Number((confidences.reduce((sum, value) => sum + value, 0) / confidences.length).toFixed(2))
    : null;
  return {
    text,
    rawText: ocrPages.map(page => page.rawText).filter(Boolean).join('\n\n'),
    pageCount: rendered.pageCount,
    warnings,
    confidence: averageConfidence,
    preprocessing: ocrPages.length ? {
      engine: rendered.renderer + ' + Tesseract/PaddleOCR',
      speedMode,
      scanPages: rendered.scanPageNumbers,
      renderedPages: rendered.renderedPageNumbers,
      deferredPages: rendered.scannedPagesDeferred,
      durationMs: Date.now() - startedAt,
      pages: ocrPages.map(page => ({
        pageNumber: page.pageNumber,
        confidence: page.confidence,
        preprocessing: page.preprocessing
      }))
    } : null,
    ...(options.includeOcrReview === true ? { ocrReview: {
      rawText: ocrPages.map(page => page.rawText).filter(Boolean).join('\n\n') || text,
      pages: reviewPages.sort((a, b) => a.pageNumber - b.pageNumber)
    } } : {}),
    nativePages: rendered.pages.filter(page => !page.scanned).map(page => ({ pageNumber: page.pageNumber, text: page.nativeText })),
    ocrPages
  };
}
async function extractDocx(buffer) {
  const result = await mammoth.extractRawText({ buffer });
  return { text: normalizeText(result.value), pageCount: null, warnings: result.messages.map(item => item.message) };
}

async function extractWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sections = [];
  for (const sheet of workbook.worksheets) {
    sections.push(`Sheet: ${sheet.name}`);
    sheet.eachRow({ includeEmpty: false }, row => {
      const values = [];
      row.eachCell({ includeEmpty: true }, cell => values.push(cellToText(cell.value)));
      sections.push(values.join('\t').replace(/\t+$/g, ''));
    });
    sections.push('');
  }
  return { text: normalizeText(sections.join('\n')), pageCount: null, warnings: [] };
}

function extractPptx(buffer) {
  const zip = new AdmZip(buffer);
  const parser = new XMLParser({ ignoreAttributes: true, parseTagValue: false, trimValues: false });
  const slideEntries = zip.getEntries()
    .filter(entry => /^ppt\/slides\/slide\d+\.xml$/i.test(entry.entryName))
    .sort((a, b) => Number(a.entryName.match(/slide(\d+)/i)[1]) - Number(b.entryName.match(/slide(\d+)/i)[1]));
  const slides = slideEntries.map((entry, index) => {
    const parsed = parser.parse(entry.getData().toString('utf8'));
    const paragraphs = collectParagraphs(parsed);
    return [`Slide ${index + 1}`, ...paragraphs].join('\n');
  });
  return { text: normalizeText(slides.join('\n\n')), pageCount: slides.length, warnings: [] };
}

async function extractImage(buffer, options = {}) {
  // Fast remains default; Deep permits selective PaddleOCR fallback for weak Tesseract candidates.
  const speedMode = options.speedMode !== false;
  const result = await recognizeImage(buffer, { speedMode, directFastPath: true, disablePaddle: speedMode, includeReviewGeometry: options.includeOcrReview === true });
  return {
    text: result.text,
    rawText: result.rawText,
    pageCount: 1,
    warnings: result.warnings,
    confidence: result.confidence,
    preprocessing: result.preprocessing,
    ...(options.includeOcrReview === true ? { ocrReview: {
      rawText: result.rawText || result.text,
      pages: [{
        pageNumber: 1, width: result.review?.width || null, height: result.review?.height || null,
        text: result.review?.text || result.text, rawText: result.rawText || result.text,
        engine: result.review?.engine || result.preprocessing?.engineUsed || 'Tesseract',
        confidence: result.review?.confidence ?? result.confidence ?? null,
        geometryAligned: result.review?.geometryAligned === true,
        geometryReason: result.review?.geometryReason || null,
        words: result.review?.words || [], alternatives: result.review?.alternatives || []
      }]
    } } : {})
  };
}

async function extractDocumentText(input, fileName, options = {}) {
  const sourceName = Buffer.isBuffer(input) ? String(fileName || '') : String(input);
  const extension = path.extname(sourceName).toLowerCase();
  if (!SUPPORTED_INPUTS.has(extension)) {
    throw new Error(`Unsupported file type: ${extension || '(no extension)'}`);
  }

  const buffer = Buffer.isBuffer(input) ? input : await fs.readFile(input);
  let extracted;
  if (extension === '.pdf') extracted = await extractPdf(buffer, options);
  else if (extension === '.docx') extracted = await extractDocx(buffer);
  else if (extension === '.xlsx' || extension === '.xlsm') extracted = await extractWorkbook(buffer);
  else if (extension === '.pptx') extracted = extractPptx(buffer);
  else if (['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) extracted = await extractImage(buffer, options);
  else extracted = { text: normalizeText(buffer.toString('utf8')), pageCount: null, warnings: [] };

  return {
    ...extracted,
    hasText: extracted.text.length > 0,
    sourceType: extension.slice(1),
    characterCount: extracted.text.length
  };
}

function outputBaseName(sourceName) {
  return path.basename(sourceName, path.extname(sourceName))
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'document';
}

// Cross-platform TrueType candidates for generated PDFs. Override with
// DOCOMNI_PDF_FONT when a document needs a specific typeface.
const PDF_FONT_CANDIDATES = [
  process.env.DOCOMNI_PDF_FONT,
  'C:\\Windows\\Fonts\\arial.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
  '/Library/Fonts/Arial.ttf'
].filter(Boolean);
function resolvePdfFontPath() {
  return PDF_FONT_CANDIDATES.find(candidate => nodeFs.existsSync(candidate)) || null;
}

async function createPdf(text) {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 48, bottom: 48, left: 52, right: 52 } });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  const fontPath = resolvePdfFontPath();
  if (fontPath) doc.font(fontPath);
  doc.fontSize(10).fillColor('#111827').text(text, { width: 490, lineGap: 3 });
  doc.end();
  await done;
  return Buffer.concat(chunks);
}

function splitDelimitedLine(line, delimiter) {
  const cells = [];
  let current = '';
  let inQuotes = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (inQuotes) {
      if (char === '"') {
        if (line[index + 1] === '"') { current += '"'; index += 1; }
        else inQuotes = false;
      } else current += char;
    } else if (char === '"') inQuotes = true;
    else if (char === delimiter) { cells.push(current.trim()); current = ''; }
    else current += char;
  }
  cells.push(current.trim());
  return cells;
}

function conversionLineCells(line, extension, csvDelimiter) {
  if (line === '') return [''];
  if (extension === '.tsv' || line.includes('\t')) return line.split('\t').map(cell => cell.trim());
  if (csvDelimiter) return splitDelimitedLine(line, csvDelimiter);
  if (/\S {2,}\S/.test(line)) return line.trim().split(/ {2,}/);
  return [line];
}

// Convert-to-Excel must produce ONE worksheet holding the whole document —
// never one sheet per detected fragment (that is Extract Data's job).
async function createConversionWorkbook(text, sourceName, extension = '') {
  const workbook = new ExcelJS.Workbook();
  const base = outputBaseName(sourceName);
  const sheetName = base.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Document';
  const sheet = workbook.addWorksheet(sheetName);
  const lines = normalizeText(text).split('\n');
  let csvDelimiter = null;
  if (extension === '.csv' || extension === '.tsv') {
    const head = String(lines.find(line => line.trim()) || '');
    const tabs = (head.match(/\t/g) || []).length;
    const semis = (head.match(/;/g) || []).length;
    const commas = (head.match(/,/g) || []).length;
    csvDelimiter = tabs >= semis && tabs >= commas && tabs > 0 ? '\t' : (semis > commas ? ';' : ',');
  }
  for (const line of lines) sheet.addRow(conversionLineCells(line, extension, csvDelimiter));
  const widest = Math.max(...sheet.columns.map(column => String(column.values && column.values[1] || '').length), 10);
  sheet.columns.forEach(column => { column.width = Math.min(Math.max(widest + 2, 14), 90); });
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return {
    filename: `${base}_converted.xlsx`,
    mimeType: OUTPUT_MIME.xlsx,
    dataBase64: buffer.toString('base64'),
    sizeBytes: buffer.length,
    conversionMode: 'document-workbook',
    layoutMethod: 'single-worksheet',
    sheetCount: 1
  };
}

async function createOutputFile(format, text, sourceName) {
  const extension = String(format || 'txt').toLowerCase().replace(/^\./, '');
  if (!Object.hasOwn(OUTPUT_MIME, extension)) throw new Error(`Unsupported output format: ${extension}`);
  const base = outputBaseName(sourceName);
  let buffer;

  if (extension === 'txt' || extension === 'md') {
    buffer = Buffer.from(text, 'utf8');
  } else if (extension === 'docx') {
    const paragraphs = normalizeText(text).split('\n').map(line => {
      if (/^#{1,2}\s/.test(line)) {
        const level = line.startsWith('## ') ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_1;
        return new Paragraph({ text: line.replace(/^#{1,2}\s/, ''), heading: level });
      }
      return new Paragraph({ text: line || ' ' });
    });
    const document = new Document({ sections: [{ children: paragraphs }] });
    buffer = await Packer.toBuffer(document);
  } else if (extension === 'xlsx') {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Extracted Text');
    sheet.columns = [{ header: 'No.', key: 'line', width: 8 }, { header: 'Extracted content', key: 'content', width: 110 }];
    normalizeText(text).split('\n').forEach((line, index) => sheet.addRow({ line: index + 1, content: line }));
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.getRow(1).font = { bold: true };
    buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  } else if (extension === 'pptx') {
    const pptx = new PptxGenJS();
    pptx.layout = 'LAYOUT_WIDE';
    pptx.author = 'DocOmni';
    pptx.subject = 'Extracted document text';
    const lines = normalizeText(text).split('\n');
    const perSlide = 24;
    for (let index = 0; index < lines.length; index += perSlide) {
      const slide = pptx.addSlide();
      slide.background = { color: 'FFFFFF' };
      slide.addText(lines.slice(index, index + perSlide).join('\n'), {
        x: 0.55, y: 0.45, w: 12.2, h: 6.55,
        fontFace: 'Arial', fontSize: 13, color: '1F2937',
        valign: 'top', margin: 0.12, paraSpaceAfterPt: 5, fit: 'shrink'
      });
    }
    buffer = await pptx.write({ outputType: 'nodebuffer' });
  } else {
    buffer = await createPdf(text);
  }

  return {
    filename: `${base}_converted.${extension}`,
    mimeType: OUTPUT_MIME[extension],
    dataBase64: buffer.toString('base64'),
    sizeBytes: buffer.length
  };
}

module.exports = { extractDocumentText, createOutputFile, createConversionWorkbook, mergeNativeTextWithOcr, SUPPORTED_INPUTS, OUTPUT_MIME };
