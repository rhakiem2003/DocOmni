const { createWorker } = require('tesseract.js');
const { preprocessImage, cropAndScaleImages } = require('./image-preprocessing-engine');
const { recognizeWithPaddle, paddleStatus } = require('./paddle-ocr-engine');
const { auditOcrText, scoreOcrWordPlausibility } = require('./ocr-language-audit');
const { analyzeReceipt } = require('./receipt-understanding');

let tesseractWorkerPromise = null;
let tesseractIdleTimer = null;
let recognitionQueue = Promise.resolve();

async function getTesseractWorker() {
  if (!tesseractWorkerPromise) {
    tesseractWorkerPromise = createWorker('eng+ind').catch(error => {
      tesseractWorkerPromise = null;
      throw error;
    });
  }
  if (tesseractIdleTimer) clearTimeout(tesseractIdleTimer);
  return tesseractWorkerPromise;
}

function scheduleTesseractWorkerRelease(worker) {
  if (tesseractIdleTimer) clearTimeout(tesseractIdleTimer);
  tesseractIdleTimer = setTimeout(async () => {
    if (tesseractWorkerPromise) {
      const current = tesseractWorkerPromise;
      tesseractWorkerPromise = null;
      try { const active = await current; if (active === worker) await active.terminate(); } catch {}
    }
  }, process.env.NODE_TEST_CONTEXT ? 1500 : 120000);
  tesseractIdleTimer.unref?.();
}

async function recognizeNumericCropsInternal(imageBuffer, targets, options = {}) {
  const requests = Array.isArray(targets) ? targets : [];
  if (!requests.length) return [];
  const worker = await getTesseractWorker();
  const results = [];
  try {
    for (let start = 0; start < requests.length; start += 24) {
      const batch = requests.slice(start, start + 24);
      const cropBuffers = await cropAndScaleImages(imageBuffer, batch.map(item => ({ rectangle: item.rectangle, scale: item.scale || 4 })));
      for (const crop of cropBuffers) {
        const result = await worker.recognize(crop, {
          tessedit_pageseg_mode: '7',
          tessedit_char_whitelist: '0123456789,.',
          preserve_interword_spaces: '0',
          user_defined_dpi: '300'
        }, { text: true });
        results.push({ text: normalizeOcrText(result.data.text).replace(/[^\d,.-]/g, '').trim(), confidence: Number(result.data.confidence) || 0 });
      }
    }
    return results;
  } finally { scheduleTesseractWorkerRelease(worker); }
}

async function recognizeTextCropsInternal(imageBuffer, targets, options = {}) {
  const requests = Array.isArray(targets) ? targets : [];
  if (!requests.length) return [];
  const worker = await getTesseractWorker();
  const results = [];
  try {
    for (let start = 0; start < requests.length; start += 24) {
      const batch = requests.slice(start, start + 24);
      const cropBuffers = await cropAndScaleImages(imageBuffer, batch.map(item => ({ rectangle: item.rectangle, scale: item.scale || 3 })));
      for (const crop of cropBuffers) {
        const result = await worker.recognize(crop, { tessedit_pageseg_mode: '6', preserve_interword_spaces: '1', user_defined_dpi: '300' }, { text: true });
        results.push({ text: normalizeOcrText(result.data.text), confidence: Number(result.data.confidence) || 0 });
      }
    }
    return results;
  } finally { scheduleTesseractWorkerRelease(worker); }
}

function recognizeTextCrops(imageBuffer, targets, options = {}) {
  const task = recognitionQueue.then(() => recognizeTextCropsInternal(imageBuffer, targets, options));
  recognitionQueue = task.catch(() => {});
  return task;
}
function recognizeNumericCrops(imageBuffer, targets, options = {}) {
  const task = recognitionQueue.then(() => recognizeNumericCropsInternal(imageBuffer, targets, options));
  recognitionQueue = task.catch(() => {});
  return task;
}
function normalizeOcrText(value) {
  return String(value || '').replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function getImageDimensions(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 24 && buffer.toString('hex', 0, 8) === '89504e470d0a1a0a') {
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height, aspectRatio: width / height, format: 'png' } : null;
  }
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    const startOfFrame = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    let offset = 2;
    while (offset + 4 < buffer.length) {
      if (buffer[offset] !== 0xff) { offset += 1; continue; }
      while (buffer[offset] === 0xff) offset += 1;
      const marker = buffer[offset++];
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > buffer.length) break;
      const segmentLength = buffer.readUInt16BE(offset);
      if (segmentLength < 2 || offset + segmentLength > buffer.length) break;
      if (startOfFrame.has(marker) && segmentLength >= 7) {
        const height = buffer.readUInt16BE(offset + 3);
        const width = buffer.readUInt16BE(offset + 5);
        return width > 0 && height > 0 ? { width, height, aspectRatio: width / height, format: 'jpeg' } : null;
      }
      offset += segmentLength;
    }
  }
  return null;
}

function selectInitialPageSegmentation(buffer, options = {}) {
  const requested = Number(options.pageSegmentationMode);
  if ([3, 4, 6, 11, 12].includes(requested)) return String(requested);
  const dimensions = getImageDimensions(buffer);
  const smallNarrowPhoto = dimensions?.format === 'jpeg' &&
    dimensions.aspectRatio >= 0.70 && dimensions.aspectRatio <= 0.82 &&
    dimensions.width <= 400 && dimensions.height <= 550;
  const colorfulness = Number(options.meanSaturation) >= 38 &&
    Number(options.saturatedPixelRatio) >= 0.25;
  // Colored photo documents frequently contain multiple separated blocks;
  // PSM 6 recovered substantially more lines than PSM 4 on our retail-photo test.
  if (smallNarrowPhoto || colorfulness) return '6';
  // Empirical photo tests on AA showed PSM 4 is both faster and more reliable
  // as the first pass for camera images. Poor/partial results are retried on the
  // corrected frame; PSM 6 adds time and edge noise without better coverage here.
  return '4';
}
function scoreRecognition(data) {
  const text = normalizeOcrText(data.text);
  const words = Array.isArray(data.words) ? data.words.filter(word => String(word.text || '').trim()) : [];
  const confidences = words.map(word => Number(word.confidence)).filter(Number.isFinite);
  const wordConfidence = confidences.length ? confidences.reduce((sum, value) => sum + value, 0) / confidences.length : Number(data.confidence) || 0;
  const useful = (text.match(/[\p{L}\p{N}]/gu) || []).length;
  if (useful < 4) return 0;
  const usefulRatio = useful / Math.max(1, text.length);
  const lineCount = text.split('\n').filter(line => line.trim()).length;
  const wordQuality = scoreOcrWordPlausibility(text, words);
  const lexicalAdjustment = wordQuality.wordCount >= 3
    ? Math.max(-24, Math.min(8, (wordQuality.qualityScore - 0.72) * 45))
    : 0;
  return (Number(data.confidence) || 0) * 0.62 + wordConfidence * 0.22 +
    Math.min(8, useful / 18) + Math.min(3, lineCount * 0.25) + Math.min(3, usefulRatio * 4) + lexicalAdjustment;
}

function shouldRetryRecognition(first, receiptMode = false, receiptScore = null, context = {}) {
  if (!first) return true;
  const text = normalizeOcrText(first.text);
  const confidence = Number(first.confidence) || 0;
  const nearEmpty = text.length < 8;
  const shortAndUncertain = text.length < 24 && confidence < 60;
  const lowConfidence = confidence < 42;
  const incompleteReceipt = receiptMode && (receiptScore?.itemLines || 0) < 2 &&
    !(context.fastPhotoMode === true && text.length >= 500);
  const aspectRatio = Number(context.aspectRatio);
  const sparseSquarePhoto = context.fastPhotoMode === true &&
    Number.isFinite(aspectRatio) &&
    aspectRatio >= 0.84 && aspectRatio <= 1.22 &&
    text.length < 240 && confidence < 78;
  const weakPhotoTranscript = context.fastPhotoMode === true &&
    context.isJpegPhoto === true && confidence < 65 && text.length < 500;
  const wordQuality = scoreOcrWordPlausibility(text, first.result?.data?.words || first.words || []);
  const weakWordCandidate = wordQuality.retryNeeded;
  return nearEmpty || shortAndUncertain || lowConfidence || incompleteReceipt ||
    sparseSquarePhoto || weakPhotoTranscript || weakWordCandidate;
}

function selectFallbackPageSegmentation(buffer, first) {
  const dimensions = getImageDimensions(buffer);
  const confidence = Number(first?.confidence) || 0;
  const textLength = normalizeOcrText(first?.text).length;
  const narrowPortraitPhoto = dimensions?.format === 'jpeg' &&
    dimensions.aspectRatio >= 0.70 && dimensions.aspectRatio <= 0.82 &&
    dimensions.width <= 400 && dimensions.height <= 550;
  // A small, narrow receipt with a weak first pass benefits from block layout
  // after contrast correction; other photos remain on the faster column mode.
  return narrowPortraitPhoto && confidence < 65 && textLength < 500 ? '6' : '4';
}

function shouldPreferCoverageFallback(first, fallback) {
  if (!first || !fallback || !normalizeOcrText(fallback.text)) return false;
  const firstText = normalizeOcrText(first?.text);
  const fallbackText = normalizeOcrText(fallback.text);
  const firstQuality = scoreOcrWordPlausibility(firstText, first?.result?.data?.words || first?.words || []);
  const fallbackQuality = scoreOcrWordPlausibility(fallbackText, fallback?.result?.data?.words || fallback?.words || []);
  // A longer transcript is not a better result when it adds random-looking tokens.
  // If the fallback itself remains a gibberish candidate, keep the original and flag it.
  if (fallbackQuality.retryNeeded || (fallbackQuality.wordCount >= 4 && fallbackQuality.qualityScore < 0.60)) return false;
  if (fallbackQuality.qualityScore < firstQuality.qualityScore - 0.08) return false;
  if (firstText.length < 8) return true;
  return fallbackText.length >= Math.max(120, firstText.length * 1.6) &&
    Number(fallback.confidence) >= Number(first.confidence) - 10;
}

function isReceiptLike(text) {
  const value = String(text || '');
  const hasTotal = /\b(grand\s*total|total)\b/i.test(value);
  const hasSubtotal = /\b(sub\s*total|subtotal)\b/i.test(value);
  const hasTaxOrService = /\b(tax|ppn|vat|gst|pb\s*1|service|serv\.)\b/i.test(value);
  const hasReceiptContext = /\b(guest|table|gratuity|server|dine\s*in|thank\s*you)\b/i.test(value);
  const hasSeveralItemRows = value.split(/\r?\n/).filter(line => /^[ \t]*(?:\d{1,2}\s+)?[A-Za-z][A-Za-z '&().-]{2,}[ \t]+\$?\d[\d.,]*[ \t]*$/.test(line)).length >= 2;
  const hasMoney = /\d[\d.,]{1,}/.test(value);
  // A generic invoice title such as "INVOICE TOTAL 12345" is not enough evidence of a receipt.
  return hasMoney && hasTotal && ((hasSubtotal && hasTaxOrService) || hasReceiptContext || hasSeveralItemRows);
}
function shouldRunPaddle(options = {}) {
  if (options.enabled === false) return false;
  const confidence = Number(options.confidence) || 0;
  const text = normalizeOcrText(options.text);
  const receipt = isReceiptLike(text);
  const structure = options.receiptScore || (receipt ? receiptStructureScore(text, confidence) : null);
  const arithmetic = options.arithmeticCheck || (receipt ? analyzeReceipt(text).arithmeticCheck : null);
  const wordQuality = scoreOcrWordPlausibility(text, options.words || []);

  if (options.speedMode === true) {
    return wordQuality.retryNeeded || confidence < 72 || (receipt && (structure?.itemLines || 0) < 2);
  }
  if (wordQuality.retryNeeded || confidence < 82) return true;
  if (!receipt && text.length < 160) return true;
  if (!receipt) return confidence < 90 || text.length < 500;

  const signals = structure?.completenessSignals || {};
  const allPaymentLabels = ['subtotal', 'total', 'tax', 'service'].every(key => signals[key] === true);
  const observedArithmetic = arithmetic?.checked === true &&
    arithmetic.matches === true &&
    arithmetic.basis !== 'includes-inferred-tax' &&
    arithmetic.taxValueOrigin !== 'arithmetic-analysis';
  const cleanText = !(structure?.noiseLines || structure?.foreignScriptNoiseLines);
  return (structure?.itemLines || 0) < 3 || !allPaymentLabels || !observedArithmetic || !cleanText;
}
function parseTsvReview(tsv) {
  const grouped = new Map();
  for (const line of String(tsv || '').split(/\r?\n/).slice(1)) {
    const parts = line.split('\t');
    if (parts.length < 12 || Number(parts[0]) !== 5 || !String(parts[11] || '').trim()) continue;
    const left = Number(parts[6]);
    const top = Number(parts[7]);
    const width = Number(parts[8]);
    const height = Number(parts[9]);
    if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    const key = [parts[1], parts[2], parts[3], parts[4]].join(':');
    let row = grouped.get(key);
    if (!row) grouped.set(key, row = { words: [] });
    const confidenceValue = Number(parts[10]);
    row.words.push({
      text: String(parts[11]).trim(), left, top, width, height,
      confidence: Number.isFinite(confidenceValue) && confidenceValue >= 0 ? confidenceValue : null,
      kind: 'word'
    });
  }
  const rows = [...grouped.values()].filter(row => row.words.length)
    .sort((a, b) => Math.min(...a.words.map(word => word.top)) - Math.min(...b.words.map(word => word.top)) ||
      Math.min(...a.words.map(word => word.left)) - Math.min(...b.words.map(word => word.left)));
  const words = [];
  const lines = rows.map((row, lineIndex) => {
    row.words.sort((a, b) => a.left - b.left);
    for (const word of row.words) {
      word.lineIndex = lineIndex;
      word.lineText = row.words.map(item => item.text).join(' ');
      word.engine = 'Tesseract';
      words.push(word);
    }
    const left = Math.min(...row.words.map(word => word.left));
    const top = Math.min(...row.words.map(word => word.top));
    const right = Math.max(...row.words.map(word => word.left + word.width));
    const bottom = Math.max(...row.words.map(word => word.top + word.height));
    const scores = row.words.map(word => word.confidence).filter(Number.isFinite);
    return {
      lineIndex,
      text: row.words.map(word => word.text).join(' '),
      confidence: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
      left, top, width: right - left, height: bottom - top,
      engine: 'Tesseract'
    };
  });
  return { words, lines };
}

function mapReviewWordsToSource(words, variantToSource, sourceWidth, sourceHeight) {
  if (!Array.isArray(variantToSource) || variantToSource.length !== 3 ||
      variantToSource.some(row => !Array.isArray(row) || row.length !== 3 || !row.every(Number.isFinite))) return null;
  const mapPoint = (x, y) => {
    const denominator = variantToSource[2][0] * x + variantToSource[2][1] * y + variantToSource[2][2];
    if (!Number.isFinite(denominator) || Math.abs(denominator) < 1e-8) return null;
    const mappedX = (variantToSource[0][0] * x + variantToSource[0][1] * y + variantToSource[0][2]) / denominator;
    const mappedY = (variantToSource[1][0] * x + variantToSource[1][1] * y + variantToSource[1][2]) / denominator;
    return Number.isFinite(mappedX) && Number.isFinite(mappedY) ? [mappedX, mappedY] : null;
  };
  const mapped = words.map(word => {
    const left = Number(word.left), top = Number(word.top);
    const width = Number(word.width), height = Number(word.height);
    if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
    const points = [
      mapPoint(left, top), mapPoint(left + width, top),
      mapPoint(left, top + height), mapPoint(left + width, top + height)
    ];
    if (points.some(point => !point)) return null;
    const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
    const x1 = Math.max(0, Math.min(sourceWidth, Math.min(...xs)));
    const y1 = Math.max(0, Math.min(sourceHeight, Math.min(...ys)));
    const x2 = Math.max(0, Math.min(sourceWidth, Math.max(...xs)));
    const y2 = Math.max(0, Math.min(sourceHeight, Math.max(...ys)));
    if (x2 <= x1 || y2 <= y1) return null;
    return { ...word, left: x1, top: y1, width: x2 - x1, height: y2 - y1 };
  });
  return mapped.every(Boolean) ? mapped : null;
}
function groupTsvWordLines(tsv) {
  const words = [];
  for (const line of String(tsv || '').split(/\r?\n/).slice(1)) {
    const parts = line.split('\t');
    if (parts.length < 12 || Number(parts[0]) !== 5 || !String(parts[11] || '').trim()) continue;
    const word = { left: Number(parts[6]), top: Number(parts[7]), width: Number(parts[8]), height: Number(parts[9]), confidence: Number(parts[10]) || 0, text: String(parts[11]).trim() };
    if ([word.left, word.top, word.width, word.height].every(Number.isFinite)) words.push(word);
  }
  const rows = [];
  for (const word of words.sort((a, b) => (a.top + a.height / 2) - (b.top + b.height / 2) || a.left - b.left)) {
    const center = word.top + word.height / 2;
    let row = rows.find(item => Math.abs(item.center - center) <= Math.max(12, word.height * 0.55, item.tolerance));
    if (!row) rows.push(row = { center, tolerance: Math.max(12, word.height * 0.55), words: [] });
    row.words.push(word);
    row.center = row.words.reduce((sum, item) => sum + item.top + item.height / 2, 0) / row.words.length;
  }
  return rows.sort((a, b) => a.center - b.center).map(row => {
    row.words.sort((a, b) => a.left - b.left);
    return { ...row, text: row.words.map(word => word.text).join(' ') };
  });
}
async function refineReceiptItemLines(worker, candidateResult, baseText, originalBuffer, preprocessingMetadata, options = {}) {
  const rows = groupTsvWordLines(candidateResult?.result?.data?.tsv);
  const guest = rows.find(row => /guest/i.test(row.text));
  const subtotal = rows.find(row => /sub\s*total|subtotal/i.test(row.text));
  if (!guest || !subtotal || subtotal.center <= guest.center) {
    return { text: baseText, refinements: [], cropMetrics: { cropRequests: 0, cropProcessCount: 0, cropDurationMs: 0, regionOcrDurationMs: 0 } };
  }
  const currentLines = baseText.split('\n');
  const guestIndex = currentLines.findIndex(line => /guest/i.test(line));
  const subtotalIndex = currentLines.findIndex(line => /sub\s*total|subtotal/i.test(line));
  const itemLineIndices = currentLines.map((line, index) => ({ line, index }))
    .filter(item => item.index > guestIndex && item.index < subtotalIndex && /[A-Za-z]/.test(item.line) && /\d[\d.,]*\s*$/.test(item.line))
    .map(item => item.index);
  const refinements = [];
  const cropJobs = [];
  const candidateRows = rows.filter(item => item.center > guest.center && item.center < subtotal.center);
  const maxRefinements = Math.max(1, Number(options.maxRefinements) || 24);
  let itemOrdinal = 0;
  for (const [rowOrdinal, row] of candidateRows.entries()) {
    const rowNumber = rowOrdinal + 1;
    if (rowOrdinal >= maxRefinements) {
      refinements.push({
        rowIndex: rowNumber, sourceLine: row.text, refinedText: null, confidence: null,
        accepted: false, deferred: true,
        reason: 'Melebihi batas pembacaan ulang ' + maxRefinements + ' baris pada satu dokumen; bukti OCR awal dipertahankan dan baris ini perlu ditinjau.'
      });
      continue;
    }
    const words = row.words;
    const amountWord = [...words].reverse().find(word => /^[0-9][0-9.,]*$/.test(word.text));
    if (!amountWord) continue;
    const labelWords = words.slice(0, words.lastIndexOf(amountWord));
    if (!labelWords.some(word => /[A-Za-z]/.test(word.text))) continue;
    const rowIndex = itemOrdinal++;
    const targetIndex = itemLineIndices[rowIndex];
    const original = targetIndex == null ? '' : currentLines[targetIndex];
    const sourceLabel = row.text.replace(amountWord.text, '').trim();
    const normalizeLabel = value => String(value || '').replace(/^\s*\d{1,2}\s+/, '').replace(/\s+/g, ' ').replace(/[|!,'~]/g, '').trim().toLowerCase();
    if (normalizeLabel(sourceLabel) === normalizeLabel(original.replace(amountWord.text, ''))) {
      refinements.push({ rowIndex: rowIndex + 1, sourceLine: row.text, refinedText: sourceLabel, confidence: null, amount: amountWord.text, accepted: true, skipped: true, reason: 'Dua tampilan OCR sudah sepakat; tidak perlu pembacaan ulang.' });
      continue;
    }

    const left = Math.max(0, Math.min(...labelWords.map(word => word.left)) - 30);
    const top = Math.max(0, Math.min(...labelWords.map(word => word.top)) - 8);
    const amountLeft = amountWord.left;
    const labelRight = Math.max(...labelWords.map(word => word.left + word.width));
    const right = amountLeft > labelRight + 80 ? amountLeft - 35 : labelRight + 12;
    const bottom = Math.max(...labelWords.map(word => word.top + word.height)) + 8;
    const rectangle = { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };

    let cropSource = candidateResult.candidate.buffer;
    let cropRectangle = rectangle;
    let cropScale = 2;
    const meta = preprocessingMetadata || {};
    const imageWidth = Number(meta.width), imageHeight = Number(meta.height);
    const originalWidth = Number(meta.originalWidth), originalHeight = Number(meta.originalHeight);
    if (originalBuffer && !meta.perspectiveCorrected && imageWidth > 0 && imageHeight > 0 &&
        originalWidth > 0 && originalHeight > 0 && candidateResult.variant.startsWith('receipt-center-crop')) {
      const candidateHeight = candidateResult.candidate.buffer.readUInt32BE(20);
      const candidateScale = candidateHeight / imageHeight;
      const xOffset = imageWidth * 0.14;
      cropRectangle = {
        left: Math.round((rectangle.left / candidateScale + xOffset) * originalWidth / imageWidth),
        top: Math.round((rectangle.top / candidateScale) * originalHeight / imageHeight),
        width: Math.round((rectangle.width / candidateScale) * originalWidth / imageWidth),
        height: Math.round((rectangle.height / candidateScale) * originalHeight / imageHeight)
      };
      cropSource = originalBuffer;
      cropScale = 6;
    }
    cropJobs.push({
      rowIndex: rowIndex + 1, sourceLine: row.text, original, targetIndex,
      sourceLabel, amount: amountWord.text, rectangle, cropRectangle, cropScale, cropSource
    });
  }

  let cropBuffers = null;
  let cropBatchError = null;
  let cropDurationMs = 0;
  if (cropJobs.length) {
    const cropStartedAt = Date.now();
    try {
      const source = cropJobs[0].cropSource;
      if (cropJobs.some(job => job.cropSource !== source)) {
        throw new Error('Sumber crop berbeda; batch tidak dapat digabung dengan aman.');
      }
      cropBuffers = await cropAndScaleImages(source, cropJobs.map(job => ({
        rectangle: job.cropRectangle, scale: job.cropScale
      })));
    } catch (error) {
      cropBatchError = String(error.message || error).slice(0, 300);
    }
    cropDurationMs = Date.now() - cropStartedAt;
  }

  const regionOcrStartedAt = Date.now();
  for (let index = 0; index < cropJobs.length; index++) {
    const job = cropJobs[index];
    let result;
    try {
      if (!cropBuffers?.[index]) throw new Error(cropBatchError || 'Batch crop tidak menghasilkan gambar.');
      result = await worker.recognize(cropBuffers[index], {
        tessedit_pageseg_mode: '7', preserve_interword_spaces: '1'
      }, { text: true });
    } catch {
      result = await worker.recognize(candidateResult.candidate.buffer, {
        tessedit_pageseg_mode: '7', rectangle: job.rectangle, preserve_interword_spaces: '1'
      }, { text: true });
    }
    const refined = normalizeOcrText(result.data.text).replace(/^[|!,'~]+\s*/, '').replace(/\s+[|!,'~]+$/, '').trim();
    const alphaWords = refined.match(/[A-Za-z]+/g) || [];
    const normalizeLabel = value => String(value || '').replace(/^\s*\d{1,2}\s+/, '').replace(/\s+/g, ' ').replace(/[|!,'~]/g, '').trim().toLowerCase();
    const refinedLabel = normalizeLabel(refined);
    const sourceViewLabel = normalizeLabel(job.sourceLabel);
    const baseViewLabel = normalizeLabel(job.original.replace(job.amount, ''));
    const editDistanceAtMostOne = (a, b) => {
      if (Math.abs(a.length - b.length) > 1) return false;
      let i = 0, j = 0, differences = 0;
      while (i < a.length && j < b.length) {
        if (a[i] === b[j]) { i++; j++; continue; }
        if (++differences > 1) return false;
        if (a.length > b.length) i++;
        else if (b.length > a.length) j++;
        else { i++; j++; }
      }
      return differences + (i < a.length || j < b.length ? 1 : 0) <= 1;
    };
    const confidence = Number(result.data.confidence) || 0;
    const exactViewMatch = refinedLabel === sourceViewLabel || refinedLabel === baseViewLabel;
    const highConfidenceConsensus = confidence >= 85 &&
      editDistanceAtMostOne(refinedLabel, sourceViewLabel) &&
      editDistanceAtMostOne(refinedLabel, baseViewLabel);
    const supportedByAnotherView = exactViewMatch || highConfidenceConsensus;
    const accepted = job.targetIndex != null && confidence >= 70 &&
      alphaWords.length >= 2 && refined.length >= 8 && supportedByAnotherView;
    refinements.push({
      rowIndex: job.rowIndex, sourceLine: job.sourceLine, refinedText: refined,
      confidence, amount: job.amount, accepted, supportedByAnotherView, rectangle: job.rectangle
    });
    if (!accepted) continue;
    const qty = (job.original.match(/^\s*(\d{1,2})\s+/) || [])[1] || '';
    const labelOnly = refined.replace(/^\s*\d{1,2}\s+/, '').replace(/\s+/g, ' ').trim();
    currentLines[job.targetIndex] = (qty ? qty + ' ' : '') + labelOnly + ' ' + job.amount;
  }

  return {
    text: currentLines.join('\n'),
    refinements,
    cropMetrics: {
      cropRequests: cropJobs.length,
      cropProcessCount: cropJobs.length ? 1 : 0,
      cropDurationMs,
      regionOcrDurationMs: Date.now() - regionOcrStartedAt,
      batchFallback: Boolean(cropBatchError),
      ...(cropBatchError ? { batchError: cropBatchError } : {})
    }
  };
}
// Generic merchant vocabulary (Indonesian + English). No brand, street or
// city from a specific test fixture is listed here.
const MERCHANT_VOCABULARY = /\b(?:warung|cafe|caf[eé]|restaurant|resto|kitchen|diner|bistro|bakery|coffee|shop|store|mart|market|toko|apotek|pharmacy|hotel|laundry|salon|bar|grill|house|corner)\b/i;
const RECEIPT_LABEL_VOCABULARY = /\b(?:subtotal|total|tax|ppn|serv|service|guest|table|thank|visit|receipt|struk|kasir|cashier|invoice|date|tanggal|time|waktu|telp|phone)\b/i;
function receiptStructureScore(text, confidence) {
  const lines = normalizeOcrText(text).split('\n').map(line => line.trim()).filter(Boolean);
  const itemLines = lines.filter(line => /^(?:\d{1,2}\s+)?[A-Za-z][A-Za-z '&().-]{2,}\s+\d[\d.,]*$/.test(line));
  const amountLines = lines.filter(line => /\d[\d.,]*\s*$/.test(line));
  const keywords = ['subtotal', 'total', 'tax', 'ppn', 'pb 1', 'serv', 'service', 'guest', 'table', 'gratuity', 'thank you'];
  const keywordHits = keywords.filter(word => text.toLowerCase().includes(word)).length;
  const hasMerchant = MERCHANT_VOCABULARY.test(text);
  const hasTable = /\btable\s*#?\s*[a-z0-9-]+/i.test(text);
  const hasDate = /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/.test(text);
  // A receipt candidate must preserve the payment summary, not merely produce many words.
  const completenessSignals = {
    subtotal: /\b(sub\s*total|subtotal)\b/i.test(text),
    total: /\btotal\b/i.test(text),
    tax: /\b(tax|vat|ppn|gst|pb\s*1)\b/i.test(text),
    service: /\b(serv|service)\b/i.test(text)
  };
  const completenessScore = (completenessSignals.subtotal ? 6 : 0) +
    (completenessSignals.total ? 8 : 0) + (completenessSignals.tax ? 6 : 0) +
    (completenessSignals.service ? 4 : 0);
  const noiseLines = lines.filter(line => {
    const alpha = (line.match(/[A-Za-z]/g) || []).length;
    const tokens = line.split(/\s+/).filter(Boolean);
    return line.length > 24 && alpha / line.length > 0.78 && tokens.length >= 5 &&
      !RECEIPT_LABEL_VOCABULARY.test(line) && !MERCHANT_VOCABULARY.test(line);
  }).length;
  const foreignScriptNoiseLines = lines.filter(line => /[㐀-鿿]/.test(line) && (line.match(/[A-Za-z]/g) || []).length < 2).length;
  const structure = Math.min(18, itemLines.length * 3.5) + Math.min(12, amountLines.length * 1.4) +
    Math.min(12, keywordHits * 1.5) + (hasMerchant ? 4 : 0) + (hasTable ? 3 : 0) + (hasDate ? 3 : 0) +
    completenessScore - Math.min(12, noiseLines * 2.5) - Math.min(15, foreignScriptNoiseLines * 5);
  return { score: Number((confidence * 0.28 + structure).toFixed(2)), itemLines: itemLines.length, amountLines: amountLines.length, keywordHits, noiseLines, foreignScriptNoiseLines, completenessSignals, completenessScore };
}
async function recognizeImageInternal(buffer, options = {}) {
  const warnings = [];
  const startedAt = Date.now();
  const stageTimings = { preprocessingMs: 0, workerInitMs: 0, tesseractMs: 0, paddleMs: 0, regionCropMs: 0, regionOcrMs: 0 };
  const speedMode = options.speedMode === true || (options.speedMode !== false && process.env.DOCOMNI_OCR_QUALITY_MODE !== '1');
  const directFastPath = options.directFastPath === true;
  const directDimensions = directFastPath ? getImageDimensions(buffer) : null;
  let prepared = null;
  let photoPreprocessingMs = 0;
  const preprocessingStartedAt = Date.now();
  // Extract Text measures source colorfulness before selecting the OCR layout.
  // This avoids converting a colored page to grayscale before deciding its PSM.
  if (!directFastPath) {
    try { prepared = await preprocessImage(buffer, { fastMode: speedMode }); }
    catch (error) { warnings.push('Preprocessing gambar gagal; OCR melanjutkan dengan gambar asli. ' + String(error.message || error).slice(0, 240)); }
  } else if (directDimensions?.format === 'jpeg') {
    // JPEG photos receive local preprocessing in both modes. Clean PNG screenshots
    // retain the zero-preprocessing fast path.
    const photoPreprocessingStartedAt = Date.now();
    try {
      prepared = await preprocessImage(buffer, { fastMode: speedMode, photoFastMode: true });
      photoPreprocessingMs = Date.now() - photoPreprocessingStartedAt;
    } catch (error) {
      warnings.push('Analisis warna foto gagal; OCR memakai gambar asli. ' + String(error.message || error).slice(0, 180));
    }
  }
  const candidates = [{ name: 'original', buffer, variantToSource: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }];
  if (prepared?.variants?.length) candidates.push(...prepared.variants);
  let photoUpscaleMs = 0;
  const narrowPortraitPhoto = directFastPath && speedMode &&
    directDimensions?.format === 'jpeg' &&
    directDimensions.aspectRatio >= 0.70 && directDimensions.aspectRatio <= 0.82 &&
    directDimensions.width <= 400 && directDimensions.height <= 550;
  if (narrowPortraitPhoto) {
    const upscaleStartedAt = Date.now();
    try {
      const scaled = await cropAndScaleImages(buffer, [{
        rectangle: { left: 0, top: 0, width: directDimensions.width, height: directDimensions.height },
        scale: 2
      }]);
      if (scaled[0]) {
        const scaledDimensions = getImageDimensions(scaled[0]);
        candidates.push({
          name: 'photo-upscale-2x', buffer: scaled[0],
          variantToSource: scaledDimensions ? [
            [directDimensions.width / scaledDimensions.width, 0, 0],
            [0, directDimensions.height / scaledDimensions.height, 0],
            [0, 0, 1]
          ] : null
        });
      }
    } catch (error) {
      warnings.push('Upscale foto potret gagal; memakai gambar asli. ' + String(error.message || error).slice(0, 180));
    }
    photoUpscaleMs = Date.now() - upscaleStartedAt;
  }
  let fastCandidate = directFastPath
    ? (candidates.find(item => item.name === 'photo-upscale-2x') ||
      (speedMode ? candidates[0] : candidates.find(item => item.name === 'clahe-denoised') ||
        candidates.find(item => item.name === 'blur-sharpened') || candidates[0]))
    : (candidates.find(item => item.name === 'clahe-denoised') || candidates[0]);
  const deepCropCandidate = candidates.find(item => item.name === 'receipt-center-crop-clahe')
    || candidates.find(item => item.name === 'receipt-center-crop');
  const blurCandidate = candidates.find(item => item.name === 'blur-sharpened');
  const orientationCandidate = candidates.find(item => item.name === 'orientation-180');
  // Deep mode compares a full-frame view with a focused receipt crop when available.
  // Avoid spending time on near-duplicate threshold/crop variants that rarely add independent evidence.
  const activeCandidates = speedMode ? [fastCandidate]
    : deepCropCandidate
      ? [candidates.find(item => item.name === 'original') || fastCandidate, fastCandidate, blurCandidate, deepCropCandidate]
        .filter(Boolean).filter((item, index, list) => list.findIndex(other => other.name === item.name) === index)
      : [candidates.find(item => item.name === 'original') || fastCandidate, fastCandidate, blurCandidate]
        .filter(Boolean).filter((item, index, list) => list.findIndex(other => other.name === item.name) === index);
  stageTimings.preprocessingMs = directFastPath
    ? photoUpscaleMs + photoPreprocessingMs
    : Date.now() - preprocessingStartedAt;
  const workerInitStartedAt = Date.now();
  const worker = await getTesseractWorker();
  stageTimings.workerInitMs = Date.now() - workerInitStartedAt;
  const diagnostics = [];
  const tested = [];
  const recognitionOutputTypes = directFastPath && options.includeReviewGeometry !== true ? { text: true } : { text: true, tsv: true };
  const evaluate = (candidate, result, psm, durationMs = null) => {
    const text = normalizeOcrText(result.data.text);
    const confidence = Number(result.data.confidence) || 0;
    const wordQuality = scoreOcrWordPlausibility(text, result.data.words || []);
    const baseScore = scoreRecognition(result.data);
    const receiptScore = isReceiptLike(text) ? receiptStructureScore(text, confidence) : null;
    const arithmeticCheck = receiptScore ? analyzeReceipt(text).arithmeticCheck : null;
    const hasFullPaymentLabels = receiptScore && Object.values(receiptScore.completenessSignals).every(Boolean);
    const arithmeticIsObserved = arithmeticCheck?.basis !== 'includes-inferred-tax' &&
      arithmeticCheck?.taxValueOrigin !== 'arithmetic-analysis';
    // Extract Text must preserve what OCR saw, not favor a transcript merely
    // because its totals happen to add up. Arithmetic remains a Deep-mode signal.
    const arithmeticAdjustment = speedMode && directFastPath ? 0 : (
      arithmeticCheck?.checked && arithmeticIsObserved
        ? (arithmeticCheck.matches ? 14 : -18)
        : (hasFullPaymentLabels ? -10 : 0)
    );
    const lexicalAdjustment = wordQuality.wordCount >= 3
      ? Math.max(-24, Math.min(8, (wordQuality.qualityScore - 0.72) * 45))
      : 0;
    const rawScore = receiptScore ? receiptScore.score + arithmeticAdjustment + lexicalAdjustment : baseScore;
    const speedBonus = speedMode ? (candidate.name === 'clahe-denoised' ? 5 : candidate.name === 'adaptive-threshold' ? 3 : 0) : 0;
    const score = rawScore + speedBonus;
    diagnostics.push({ variant: candidate.name, psm, confidence, score: Number(score.toFixed(2)), baseScore: Number(baseScore.toFixed(2)), speedBonus, characters: text.length, wordQuality, ...(Number.isFinite(durationMs) ? { durationMs } : {}), ...(receiptScore ? { receiptStructure: receiptScore, arithmeticCheck, arithmeticAdjustment } : {}) });
    tested.push({ candidate, result, text, confidence, score, wordQuality, variant: candidate.name, pageSegmentation: psm });
  };
  let best = null;
  let coverageFallbackSelected = false;
  let receiptMode = false;
  let rawText = '';
  let regionRefinements = [];
  let regionCropMetrics = null;
  const tesseractStartedAt = Date.now();
  try {
    for (const candidate of activeCandidates) {
      const initialPsm = directFastPath
        ? selectInitialPageSegmentation(buffer, {
          ...options,
          meanSaturation: prepared?.metadata?.meanSaturation,
          saturatedPixelRatio: prepared?.metadata?.saturatedPixelRatio
        })
        : ([3, 4, 6, 11, 12].includes(Number(options.pageSegmentationMode))
          ? String(Number(options.pageSegmentationMode)) : '6');
      const recognitionStartedAt = Date.now();
      const result = await worker.recognize(candidate.buffer, { tessedit_pageseg_mode: initialPsm, preserve_interword_spaces: '1' }, recognitionOutputTypes);
      evaluate(candidate, result, Number(initialPsm), Date.now() - recognitionStartedAt);
    }
    const initial = [...tested].sort((a, b) => b.score - a.score);
    receiptMode = initial.some(item => isReceiptLike(item.text));
    const first = initial[0];
    const firstReceipt = first && isReceiptLike(first.text) ? receiptStructureScore(first.text, first.confidence) : null;
    // Fast mode should not spend a second full OCR pass merely because printed receipts
    // naturally produce modest confidence scores. Retry only for near-empty/very weak
    // output or a receipt transcript that has lost its item structure.
    const imageDimensions = getImageDimensions(buffer);
    const needsRetry = shouldRetryRecognition(first, receiptMode, firstReceipt, {
      aspectRatio: imageDimensions?.aspectRatio,
      isJpegPhoto: imageDimensions?.format === 'jpeg',
      fastPhotoMode: directFastPath && speedMode
    });
    let refinementCandidate = null;
    if (!options.suppressAutoRetry && !speedMode && needsRetry && orientationCandidate) {
      const orientationStartedAt = Date.now();
      const orientationResult = await worker.recognize(orientationCandidate.buffer, {
        tessedit_pageseg_mode: '6', preserve_interword_spaces: '1'
      }, recognitionOutputTypes);
      evaluate(orientationCandidate, orientationResult, 6, Date.now() - orientationStartedAt);
    }
    if (!options.suppressAutoRetry && !speedMode && (receiptMode || needsRetry || options.forcePsm4 === true)) {
      // One targeted PSM 4 retry replaces the former two-candidate PSM 4/3 matrix.
      const retryCandidate = receiptMode
        ? (deepCropCandidate || first?.candidate)
        : (first?.candidate || fastCandidate);
      if (retryCandidate) {
        const recognitionStartedAt = Date.now();
        const result = await worker.recognize(retryCandidate.buffer, {
          tessedit_pageseg_mode: '4', preserve_interword_spaces: '1'
        }, recognitionOutputTypes);
        evaluate(retryCandidate, result, 4, Date.now() - recognitionStartedAt);
        if (receiptMode) refinementCandidate = tested.find(item =>
          item.candidate.name === retryCandidate.name && item.pageSegmentation === 4) || null;
      }
    } else if (!options.suppressAutoRetry && speedMode && needsRetry) {
      let fallback = candidates.find(item => item.name === 'original' && item.name !== fastCandidate.name)
        || candidates.find(item => item.name === 'blur-sharpened')
        || candidates.find(item => item.name === 'adaptive-threshold');
      if (!fallback && directFastPath) {
        const fallbackPreprocessStartedAt = Date.now();
        try {
          prepared = await preprocessImage(buffer, { fastMode: true, photoFastMode: true });
          stageTimings.preprocessingMs += Date.now() - fallbackPreprocessStartedAt;
          for (const variant of prepared?.variants || []) candidates.push(variant);
          fallback = candidates.find(item => item.name === 'clahe-denoised')
            || candidates.find(item => item.name === 'adaptive-threshold');
        } catch (error) {
          warnings.push('Preprocessing cadangan gagal; hasil OCR langsung tetap digunakan. ' + String(error.message || error).slice(0, 240));
        }
      }
      if (fallback) {
        fastCandidate = fallback;
        const fallbackPsm = fallback.name === 'original' ? '4' : selectFallbackPageSegmentation(buffer, first);
        const recognitionStartedAt = Date.now();
        const result = await worker.recognize(fallback.buffer, {
          tessedit_pageseg_mode: fallbackPsm, preserve_interword_spaces: '1'
        }, recognitionOutputTypes);
        evaluate(fallback, result, Number(fallbackPsm), Date.now() - recognitionStartedAt);
        const fallbackResult = tested[tested.length - 1];
        if (fallback.name === 'blur-sharpened' &&
            (!fallbackResult || normalizeOcrText(fallbackResult.text).length < 8 || fallbackResult.wordQuality?.retryNeeded)) {
          const contrastCandidate = candidates.find(item => item.name === 'clahe-denoised');
          if (contrastCandidate && contrastCandidate.name !== fallback.name) {
            fastCandidate = contrastCandidate;
            const contrastStartedAt = Date.now();
            const contrastResult = await worker.recognize(contrastCandidate.buffer, {
              tessedit_pageseg_mode: fallbackPsm, preserve_interword_spaces: '1'
            }, recognitionOutputTypes);
            evaluate(contrastCandidate, contrastResult, Number(fallbackPsm), Date.now() - contrastStartedAt);
          }
        }
      }
    }
    stageTimings.tesseractMs = Date.now() - tesseractStartedAt;
    const scoredBest = [...tested].sort((a, b) => b.score - a.score)[0] || null;
    const alternateTested = first ? tested.find(item => item !== first) : null;
    const preferInitialCoverage = directFastPath && speedMode &&
      shouldPreferCoverageFallback(alternateTested, first);
    const preferAlternateCoverage = directFastPath && speedMode &&
      shouldPreferCoverageFallback(first, alternateTested);
    coverageFallbackSelected = preferInitialCoverage || preferAlternateCoverage;
    best = preferInitialCoverage ? first
      : (preferAlternateCoverage ? alternateTested : scoredBest);
    if (best) {
      rawText = best.text;
      if (receiptMode && !speedMode) {
        const refinementSources = [
          refinementCandidate,
          ...tested.filter(item => item.pageSegmentation === 6 && item.candidate.name !== refinementCandidate?.candidate.name)
            .sort((a, b) => b.score - a.score)
        ].filter(Boolean).slice(0, 2);
        for (const source of refinementSources) {
          const refined = await refineReceiptItemLines(
            worker, source, best.text, buffer, prepared?.metadata, { maxRefinements: 24 }
          );
          if (!refined.refinements.length) continue;
          best.text = refined.text;
          regionRefinements = refined.refinements;
          regionCropMetrics = refined.cropMetrics;
          stageTimings.regionCropMs += Number(refined.cropMetrics?.cropDurationMs || 0);
          stageTimings.regionOcrMs += Number(refined.cropMetrics?.regionOcrDurationMs || 0);
          break;
        }
        if (!regionRefinements.length) {
          regionRefinements = [{
            rowIndex: null, sourceLine: 'Receipt item region',
            refinedText: null, confidence: null, accepted: false, unavailable: true,
            reason: 'Geometri OCR tidak menyediakan baseline Guest dan Subtotal yang cukup untuk crop ulang per item. Teks OCR dan angka sumber tetap dipertahankan untuk pemeriksaan.'
          }];
        }
      }
    }
  } finally { scheduleTesseractWorkerRelease(worker); }
  if (!best) throw new Error('OCR tidak menghasilkan kandidat pembacaan.');

  const tesseractBest = best;
  const tesseractSelectedText = tesseractBest.text;
  const tesseractVariant = tesseractBest.variant;
  const tesseractConfidence = tesseractBest.confidence;
  const tesseractWords = tesseractBest.result.data.words || [];
  // Keep Tesseract's word-level geometry even when PaddleOCR wins transcript selection.
  const tesseractTsv = tesseractBest.result.data.tsv || '';
  // Retail columns must be reconstructed in the full-frame coordinate system shared
  // with Paddle boxes. Deep mode may select a cropped transcript; use the already-tested
  // full-frame CLAHE pass for geometry instead of leaking crop-relative coordinates.
  const fullFrameGeometryCandidate = tested.find(item =>
    item.candidate.name === fastCandidate.name && item.pageSegmentation === 6
  ) || tested.find(item => !/crop/i.test(item.candidate.name));
  const spatialTsv = fullFrameGeometryCandidate?.result?.data?.tsv || tesseractTsv;
  const spatialTsvVariant = fullFrameGeometryCandidate?.candidate?.name || tesseractBest.variant;
  let paddleResult = null;
  let paddleDiagnostics = { available: paddleStatus().configured, used: false, status: 'not-run' };
  const allowPaddle = options.disablePaddle !== true && (!speedMode || options.usePaddleFallback === true || process.env.DOCOMNI_PADDLE_AUTO_FALLBACK === '1');
  const paddleGateReceiptScore = isReceiptLike(best.text) ? receiptStructureScore(best.text, best.confidence) : null;
  const paddleGateArithmetic = paddleGateReceiptScore ? analyzeReceipt(best.text).arithmeticCheck : null;
  const paddleGateDecision = shouldRunPaddle({
    enabled: true, speedMode, confidence: best.confidence, text: best.text,
    words: best.result?.data?.words || [],
    receiptScore: paddleGateReceiptScore, arithmeticCheck: paddleGateArithmetic
  });
  const runPaddle = process.env.DOCOMNI_PADDLE_ENABLED !== '0' && allowPaddle && paddleGateDecision;
  const paddleStartedAt = Date.now();
  if (runPaddle) {
    try {
      // Paddle receives the complete OpenCV-corrected frame; do not repeat document unwarping.
      paddleResult = await recognizeWithPaddle(fastCandidate.buffer, { suffix: '.png' });
      const paddleLines = Array.isArray(paddleResult.lines) ? paddleResult.lines : [];
      const scores = paddleLines.map(line => Number(line.confidence)).filter(Number.isFinite);
      const paddleConfidence = scores.length ? scores.reduce((sum, value) => sum + value, 0) / scores.length * 100 : 0;
      const paddleWords = paddleLines.flatMap(line =>
        (String(line.text || '').match(/[A-Za-zÀ-ž0-9][A-Za-zÀ-ž0-9'’-]*/g) || [])
          .map(text => ({ text, confidence: (Number(line.confidence) || 0) * 100 })));
      const paddleWordQuality = scoreOcrWordPlausibility(paddleResult.text, paddleWords);
      const paddleReceiptScore = isReceiptLike(paddleResult.text)
        ? receiptStructureScore(paddleResult.text, paddleConfidence) : null;
      const paddleArithmeticCheck = paddleReceiptScore ? analyzeReceipt(paddleResult.text).arithmeticCheck : null;
      const paddleHasFullPaymentLabels = paddleReceiptScore && Object.values(paddleReceiptScore.completenessSignals).every(Boolean);
      const paddleArithmeticIsObserved = paddleArithmeticCheck?.basis !== 'includes-inferred-tax' &&
        paddleArithmeticCheck?.taxValueOrigin !== 'arithmetic-analysis';
      const paddleArithmeticAdjustment = paddleArithmeticCheck?.checked && paddleArithmeticIsObserved
        ? (paddleArithmeticCheck.matches ? 14 : -18)
        : (paddleHasFullPaymentLabels ? -10 : 0);
      const paddleLexicalAdjustment = paddleWordQuality.wordCount >= 3
        ? Math.max(-24, Math.min(8, (paddleWordQuality.qualityScore - 0.72) * 45))
        : 0;
      const paddleScore = paddleReceiptScore
        ? paddleReceiptScore.score + paddleArithmeticAdjustment + paddleLexicalAdjustment
        : scoreRecognition({ text: paddleResult.text, confidence: paddleConfidence, words: paddleWords });
      const tesseractScore = best.score;
      const tesseractWordQuality = best.wordQuality || scoreOcrWordPlausibility(tesseractSelectedText, tesseractWords);
      const paddleLexicallySupported = !paddleWordQuality.retryNeeded &&
        (paddleWordQuality.qualityScore >= tesseractWordQuality.qualityScore - 0.12 ||
          paddleWordQuality.knownWordCount >= tesseractWordQuality.knownWordCount + 2);
      // Preserve structured identifiers when one OCR engine drops their leading characters.
      const identifiers = value => (String(value || '').toUpperCase().match(/\b[A-Z]{2,6}[-/]\d{2,}\b/g) || []);
      const tesseractIdentifiers = identifiers(tesseractSelectedText);
      const paddleIdentifiers = new Set(identifiers(paddleResult.text));
      const paddleDroppedIdentifiers = tesseractIdentifiers.some(identifier => !paddleIdentifiers.has(identifier));
      const paddleWins = paddleResult.text.length >= 8 && !paddleDroppedIdentifiers && paddleLexicallySupported &&
        (paddleScore > tesseractScore + 1.25 || (best.confidence < 55 && paddleConfidence >= 82));
      paddleDiagnostics = {
        available: true, used: paddleWins, status: 'completed',
        confidence: Number(paddleConfidence.toFixed(2)),
        score: Number(paddleScore.toFixed(2)), tesseractScore: Number(tesseractScore.toFixed(2)),
        wordQuality: paddleWordQuality, lexicalAdjustment: paddleLexicalAdjustment,
        initializationMs: paddleStatus().startup?.startupMs ?? null,
        cpuThreads: paddleStatus().startup?.cpuThreads ?? null,
        predictionMs: paddleResult.timings?.predictionMs ?? null,
        requestMs: paddleResult.timings?.requestMs ?? null,
        lineCount: paddleLines.length, receiptStructure: paddleReceiptScore, arithmeticCheck: paddleArithmeticCheck, arithmeticAdjustment: paddleArithmeticAdjustment,
        selectionReason: paddleWins ? 'PaddleOCR scored higher and did not reduce word plausibility.' : 'Tesseract retained; PaddleOCR is kept as independent evidence or had weaker word plausibility.'
      };
      diagnostics.push({
        variant: 'paddle-pp-ocrv6', psm: null, confidence: paddleConfidence,
        score: Number(paddleScore.toFixed(2)), characters: paddleResult.text.length,
        wordQuality: paddleWordQuality, lineCount: paddleLines.length
      });
      if (paddleWins) {
        best = {
          ...best, text: normalizeOcrText(paddleResult.text),
          confidence: paddleConfidence, variant: 'paddle-pp-ocrv6',
          pageSegmentation: null, score: paddleScore, wordQuality: paddleWordQuality,
          result: { data: { text: paddleResult.text, confidence: paddleConfidence, words: paddleWords, tsv: '' } }
        };
      }
    } catch (error) {
      const errorMessage = String(error.message || error).slice(0, 500);
      const status = /batas waktu|timeout/i.test(errorMessage) ? 'timeout'
        : (/gagal memuat model|tidak selesai memuat model/i.test(errorMessage) ? 'startup-error' : 'fallback');
      paddleDiagnostics = {
        available: paddleStatus().configured, used: false, status,
        error: errorMessage
      };
      const reason = status === 'timeout' ? 'melewati batas waktu'
        : (status === 'startup-error' ? 'gagal memuat model' : 'tidak tersedia');
      warnings.push('PaddleOCR ' + reason + '; hasil Tesseract tetap digunakan. ' + errorMessage);
    }
  } else {
    paddleDiagnostics.status = process.env.DOCOMNI_PADDLE_ENABLED === '0'
      ? 'disabled-by-configuration' : (speedMode ? 'skipped-fast-mode' : 'skipped-quality-gate');
    paddleDiagnostics.reason = process.env.DOCOMNI_PADDLE_ENABLED === '0'
      ? 'PaddleOCR dinonaktifkan oleh konfigurasi.'
      : (speedMode ? 'Fast mode tidak menunggu PaddleOCR.'
        : 'Tesseract memenuhi ambang kualitas; label pembayaran lengkap, aritmetika berdasarkan bukti OCR yang diamati, dan tidak ada noise yang perlu engine kedua.');
  }

  stageTimings.paddleMs = runPaddle ? Date.now() - paddleStartedAt : 0;
  const comparisonLines = best.variant === 'paddle-pp-ocrv6'
    ? tesseractSelectedText.split(/\r?\n/).filter(Boolean).map(text => ({ text, confidence: tesseractConfidence / 100 }))
    : (paddleResult?.lines || []);
  const languageAudit = auditOcrText(best.text, comparisonLines, best.result?.data?.words || []);
  if (languageAudit.typoCandidateCount) warnings.push(languageAudit.typoCandidateCount + ' token memiliki kemungkinan salah baca karakter; saran hanya untuk pemeriksaan, teks tidak diubah otomatis.');
  if (languageAudit.noiseCount) warnings.push(languageAudit.noiseCount + ' token dicurigai noise/simbol; teks sumber tetap dipertahankan.');
  if (languageAudit.ambiguousGlyphCount) warnings.push(languageAudit.ambiguousGlyphCount + ' karakter tunggal ambigu (bisa kode, inisial, varian, atau noise); tidak dihapus otomatis.');
  if (languageAudit.disagreements.length) warnings.push(languageAudit.disagreements.length + ' baris berbeda antara Tesseract dan PaddleOCR; perlu pemeriksaan visual.');
  if (best.confidence < 60) warnings.push('Keyakinan OCR rendah; periksa teks dan seluruh nominal secara manual.');
  if (prepared?.metadata?.blurDetected) warnings.push(prepared.metadata.sharpeningApplied
    ? 'Gambar terdeteksi buram; kandidat dengan penajaman ringan diuji. Periksa hasil OCR terhadap gambar sumber.'
    : 'Gambar sangat buram; detail karakter tidak dapat dipulihkan dengan yakin. Periksa langsung terhadap gambar sumber.');
  if (prepared && !prepared.metadata.perspectiveCorrected) warnings.push('Batas perspektif dokumen tidak terdeteksi dengan yakin; koreksi perspektif mungkin tidak diterapkan.');
  if (best.confidence < 75) warnings.push('Hasil OCR belum cukup kuat untuk dianggap final.');
  if (best.wordQuality?.retryNeeded) warnings.push('Kandidat OCR masih didominasi pola kata yang tidak wajar; teks dipertahankan apa adanya dan perlu pemeriksaan visual.');
  const rejectedRegionRows = regionRefinements.filter(item => !item.accepted && !item.deferred && !item.unavailable).map(item => item.rowIndex);
  const deferredRegionRows = regionRefinements.filter(item => item.deferred).map(item => item.rowIndex);
  const refinementUnavailable = regionRefinements.some(item => item.unavailable);
  if (rejectedRegionRows.length) warnings.push('Baris item ' + rejectedRegionRows.join(', ') + ' masih ambigu: pembacaan ulang tidak cukup didukung oleh kandidat OCR lain, sehingga teks asli dipertahankan dan perlu diperiksa.');
  if (deferredRegionRows.length) warnings.push('Pembacaan ulang detail untuk baris item ' + deferredRegionRows.join(', ') + ' ditunda demi membatasi waktu proses Deep. Bukti OCR awal tetap disimpan dan baris tersebut perlu diperiksa.');
  if (refinementUnavailable) warnings.push('Baris item tidak dapat diuji ulang melalui crop per-baris karena baseline OCR Guest/Subtotal tidak terdeteksi. Semua teks dan nominal sumber dipertahankan dan perlu pemeriksaan.');
  if (isReceiptLike(best.text)) {
    const receipt = receiptStructureScore(best.text, best.confidence);
    if (receipt.noiseLines) warnings.push('Ada baris yang dicurigai sebagai artefak OCR; teks mentah tetap dipertahankan untuk pemeriksaan.');
    if (receipt.itemLines < 2) warnings.push('Baris item struk belum terdeteksi secara konsisten.');
  }
  let review = null;
  if (options.includeReviewGeometry === true) {
    const tesseractReview = parseTsvReview(tesseractTsv);
    const spatialReview = parseTsvReview(spatialTsv);
    const paddleReviewLines = (paddleResult?.lines || []).map((line, lineIndex) => {
      const box = line.box || {};
      const coordinates = [Number(box.left), Number(box.top), Number(box.width), Number(box.height)];
      if (!coordinates.every(Number.isFinite) || coordinates[2] <= 0 || coordinates[3] <= 0) return null;
      const confidenceValue = Number(line.confidence);
      return {
        lineIndex, text: String(line.text || ''), lineText: String(line.text || ''),
        confidence: Number.isFinite(confidenceValue) ? confidenceValue * 100 : null,
        left: coordinates[0], top: coordinates[1], width: coordinates[2], height: coordinates[3],
        kind: 'line', engine: 'PaddleOCR PP-OCRv6'
      };
    }).filter(Boolean).map((line, lineIndex) => ({ ...line, lineIndex }));
    const bestIsPaddle = best.variant === 'paddle-pp-ocrv6';
    const primaryWords = bestIsPaddle ? paddleReviewLines : parseTsvReview(best.result?.data?.tsv || tesseractTsv).words;
    const alternativeLines = bestIsPaddle
      ? spatialReview.lines
      : paddleReviewLines;
    const geometryVariant = bestIsPaddle ? spatialTsvVariant : best.variant;
    const sourceDimensions = getImageDimensions(buffer);
    const geometryCandidate = fullFrameGeometryCandidate || tesseractBest;
    const geometryDimensions = getImageDimensions(geometryCandidate?.candidate?.buffer || buffer);
    const geometrySourceCandidate = bestIsPaddle ? null : candidates.find(item => item.name === geometryVariant);
    const mappedWords = !bestIsPaddle && sourceDimensions
      ? mapReviewWordsToSource(primaryWords, geometrySourceCandidate?.variantToSource,
        sourceDimensions.width, sourceDimensions.height)
      : null;
    const geometryAligned = Boolean(mappedWords && sourceDimensions?.width && sourceDimensions?.height);
    const findings = languageAudit.findings || [];
    const words = (geometryAligned ? mappedWords : primaryWords).map(item => {
      const confidenceValue = Number(item.confidence);
      const finding = findings.find(candidate => candidate.status === 'review-only' &&
        Number(candidate.line) === Number(item.lineIndex) + 1 &&
        String(candidate.token || '').toLowerCase() === String(item.text || '').toLowerCase());
      const reason = finding?.reason || (Number.isFinite(confidenceValue) && confidenceValue < 60
        ? 'Confidence OCR rendah; periksa langsung terhadap gambar sumber.' : null);
      return { ...item, ...(reason ? { suspicion: reason } : {}), verified: false };
    });
    review = {
      width: geometryAligned ? sourceDimensions.width : (geometryDimensions?.width || sourceDimensions?.width || null),
      height: geometryAligned ? sourceDimensions.height : (geometryDimensions?.height || sourceDimensions?.height || null),
      engine: bestIsPaddle ? 'PaddleOCR PP-OCRv6' : 'Tesseract',
      confidence: best.confidence,
      text: best.text,
      geometryAligned,
      geometryReason: geometryAligned ? null :
        'Transformasi varian OCR tidak dapat dipetakan dengan aman ke gambar sumber.',
      words,
      alternatives: alternativeLines
    };
  }
  const response = {
    text: best.text, rawText: rawText || best.text,
    ...(review ? { review } : {}),
    tsv: tesseractTsv, spatialTsv, spatialTsvVariant,
    confidence: best.confidence, warnings,
    preprocessing: {
      ...(prepared?.metadata || {}), selectedVariant: best.variant,
      sharpeningCandidateAvailable: prepared?.metadata?.sharpeningApplied === true,
      sharpeningApplied: best.variant === 'blur-sharpened',
      pageSegmentation: best.pageSegmentation,
      speedMode, ocrPassCount: diagnostics.length + (regionCropMetrics?.cropRequests || 0), durationMs: Date.now() - startedAt,
      stageTimings,
      tesseractVariant, tesseractConfidence,
      engineUsed: best.variant === 'paddle-pp-ocrv6' ? 'PaddleOCR PP-OCRv6' : 'Tesseract',
      paddle: paddleDiagnostics, paddleLines: paddleResult?.lines || [],
      wordQuality: best.wordQuality || scoreOcrWordPlausibility(best.text, best.result?.data?.words || []),
      languageAudit,
      candidatesTested: diagnostics.length, candidateDiagnostics: diagnostics,
      regionRefinements,
      regionCropMetrics,
      coverageFallbackSelected,
      colorfulness: prepared?.metadata ? {
        meanSaturation: prepared.metadata.meanSaturation,
        saturatedPixelRatio: prepared.metadata.saturatedPixelRatio,
        selectedColorLayout: best.pageSegmentation === 6 ? 'block-psm6' : 'column-psm4'
      } : null,
      selectionMethod: coverageFallbackSelected ? 'photo-coverage-fallback'
        : (best.wordQuality?.retryNeeded ? 'word-quality-review'
          : (isReceiptLike(best.text) ? 'receipt-structure-confidence-and-word-quality' : 'ocr-confidence-coverage-and-word-quality'))
    },
    paddleText: paddleResult?.text || null,
    paddleLines: paddleResult?.lines || [],
    languageAudit
  };
  // Internal layout reconstruction may refine table cells against this exact OCR frame.
  const geometryCandidate = fullFrameGeometryCandidate || tesseractBest;
  if (geometryCandidate?.candidate?.buffer) {
    Object.defineProperty(response, 'geometryImageBuffer', {
      value: geometryCandidate.candidate.buffer, enumerable: false, configurable: false
    });
  }
  return response;
}
function recognizeImage(buffer, options = {}) {
  const task = recognitionQueue.then(() => recognizeImageInternal(buffer, options));
  recognitionQueue = task.catch(() => {});
  return task;
}

module.exports = {
  recognizeImage, recognizeNumericCrops, recognizeTextCrops, normalizeOcrText,
  scoreRecognition, receiptStructureScore, isReceiptLike, shouldRetryRecognition,
  shouldRunPaddle, getImageDimensions, selectInitialPageSegmentation,
  selectFallbackPageSegmentation, shouldPreferCoverageFallback
};
