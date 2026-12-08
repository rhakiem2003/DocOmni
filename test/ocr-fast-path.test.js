const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  recognizeImage, shouldRetryRecognition, shouldRunPaddle, scoreRecognition,
  getImageDimensions, selectInitialPageSegmentation,
  selectFallbackPageSegmentation, shouldPreferCoverageFallback
} = require('../ocr-engine');

test('fast OCR does not retry a short but high-confidence transcript', () => {
  assert.equal(shouldRetryRecognition({ text: 'INVOICE TOTAL 12345', confidence: 96 }), false);
});

test('fast OCR retries near-empty output even when reported confidence is high', () => {
  assert.equal(shouldRetryRecognition({ text: 'I', confidence: 99 }), true);
});

test('fast OCR retries short output when confidence is uncertain', () => {
  assert.equal(shouldRetryRecognition({ text: 'INVOICE TOTAL 12345', confidence: 55 }), true);
});

test('fast OCR retries long low-confidence output', () => {
  assert.equal(shouldRetryRecognition({ text: 'a lengthy transcript with many words', confidence: 35 }), true);
});

test('Deep OCR retries receipt text when item rows are incomplete', () => {
  assert.equal(shouldRetryRecognition({ text: 'Subtotal 100\nTax 10\nTotal 110', confidence: 90 }, true, { itemLines: 1 }), true);
  assert.equal(shouldRetryRecognition({ text: 'Subtotal 100\nTax 10\nTotal 110', confidence: 90 }, true, { itemLines: 3 }), false);
});

test('missing OCR candidate requires a retry', () => {
  assert.equal(shouldRetryRecognition(null), true);
});

test('fast OCR retries high-confidence transcripts made of random-looking words', () => {
  assert.equal(shouldRetryRecognition({
    text: 'QXQZPLM RRR QWRTPLM QXXPRT', confidence: 96
  }), true);
});

test('word plausibility can outweigh a higher character confidence score', () => {
  const validWords = scoreRecognition({
    text: 'invoice amount due date total reference number company address customer',
    confidence: 78
  });
  const randomLetters = scoreRecognition({
    text: 'QXQZPLM RRR QWRTPLM QXXPRT RANDOMX QQQQ',
    confidence: 97
  });
  assert.ok(validWords > randomLetters);
});

test('fast photo output with broad text coverage avoids a redundant receipt retry', () => {
  const longPhotoText = {
    text: ('BETADINE PEPSODENT BANGO MILO product row 12,490\\n').repeat(18),
    confidence: 61
  };
  assert.equal(shouldRetryRecognition(longPhotoText, true, { itemLines: 0 }, { fastPhotoMode: true }), false);
  assert.equal(shouldRetryRecognition(longPhotoText, true, { itemLines: 0 }), true);
});

test('camera photos select a fast segmentation mode by resolution and shape', () => {
  const squarePhoto = fs.readFileSync(path.join(__dirname, 'fixtures', 'warung-pasta.jpg'));
  const portraitPhoto = fs.readFileSync(path.join(__dirname, 'fixtures', 'receipt-photo-held-tilted.jpg'));
  const cleanDocument = fs.readFileSync(path.join(__dirname, 'fixtures', 'ocr-sample.png'));
  const retailPhoto = fs.readFileSync(path.join(__dirname, 'fixtures', 'retail-supermarket-image6.jpeg'));
  assert.ok(Math.abs(getImageDimensions(squarePhoto).aspectRatio - 1) < 0.05);
  assert.equal(selectInitialPageSegmentation(squarePhoto), '4');
  assert.equal(selectInitialPageSegmentation(portraitPhoto), '4');
  assert.ok(getImageDimensions(retailPhoto).aspectRatio >= 0.70);
  assert.ok(getImageDimensions(retailPhoto).aspectRatio <= 0.82);
  assert.equal(selectInitialPageSegmentation(retailPhoto), '6');
  assert.equal(selectInitialPageSegmentation(cleanDocument), '4');
  assert.equal(selectInitialPageSegmentation(squarePhoto, { pageSegmentationMode: 4 }), '4');
  assert.equal(selectInitialPageSegmentation(squarePhoto, { meanSaturation: 171, saturatedPixelRatio: 0.89 }), '6');
  assert.equal(selectInitialPageSegmentation(squarePhoto, { meanSaturation: 56.6, saturatedPixelRatio: 0.59 }), '6');
  assert.equal(selectInitialPageSegmentation(squarePhoto, { meanSaturation: 29.9, saturatedPixelRatio: 0.185 }), '4');
  assert.equal(selectInitialPageSegmentation(squarePhoto, { meanSaturation: 6, saturatedPixelRatio: 0.01 }), '4');
});

test('square photo with sparse partial recognition retries even when confidence is moderate', () => {
  const partial = {
    text: 'Warung Pasta\n@ KEMANG\nBENER NEK AAN KARNA E8808 RRR RAR RE\n80.000\n4.000\n8.400\n92.400',
    confidence: 65
  };
  assert.equal(shouldRetryRecognition(partial, false, null, { aspectRatio: 1, fastPhotoMode: true }), true);
  assert.equal(shouldRetryRecognition({ text: 'Clear full-page text '.repeat(20), confidence: 82 }, false, null, { aspectRatio: 1 }), false);
});

test('low-confidence short JPEG photo transcripts trigger visual preprocessing, not arbitrary PNG text', () => {
  const partial = { text: 'BETADINE MA HAY\nPEPSOLENT PASTA\nKINDER JOY', confidence: 59 };
  assert.equal(shouldRetryRecognition(partial, false, null, { aspectRatio: 0.75, isJpegPhoto: true, fastPhotoMode: true }), true);
  assert.equal(shouldRetryRecognition(partial, false, null, { aspectRatio: 0.75, isJpegPhoto: false, fastPhotoMode: true }), false);
});

test('narrow low-confidence portrait JPEG photos use block layout only for the corrected fallback pass', () => {
  const retailPhoto = fs.readFileSync(path.join(__dirname, 'fixtures', 'retail-supermarket-image6.jpeg'));
  const tiltedPhoto = fs.readFileSync(path.join(__dirname, 'fixtures', 'receipt-photo-held-tilted.jpg'));
  const foldedPhoto = fs.readFileSync(path.join(__dirname, 'fixtures', 'receipt-photo-folded-shadow.jpg'));
  assert.ok(getImageDimensions(retailPhoto).aspectRatio >= 0.70);
  assert.ok(getImageDimensions(retailPhoto).aspectRatio <= 0.82);
  assert.equal(selectFallbackPageSegmentation(retailPhoto, { text: 'partial transcript '.repeat(10), confidence: 59 }), '6');
  assert.equal(selectFallbackPageSegmentation(tiltedPhoto, { text: 'complete transcript '.repeat(20), confidence: 88 }), '4');
  assert.equal(selectFallbackPageSegmentation(foldedPhoto, { text: 'short', confidence: 30 }), '4');
});

test('coverage fallback can replace a shorter first pass only when confidence stays close', () => {
  const initial = { text: 'partial transcript '.repeat(10), confidence: 60 };
  assert.equal(shouldPreferCoverageFallback(initial, { text: 'complete transcript '.repeat(30), confidence: 54 }), true);
  assert.equal(shouldPreferCoverageFallback(initial, { text: 'complete transcript '.repeat(30), confidence: 49 }), false);
  assert.equal(shouldPreferCoverageFallback(initial, { text: 'slightly longer transcript', confidence: 70 }), false);
  assert.equal(shouldPreferCoverageFallback(null, { text: 'first-pass transcript', confidence: 90 }), false);
  assert.equal(shouldPreferCoverageFallback(
    { text: 'invoice amount due date total reference number '.repeat(4), confidence: 70 },
    { text: 'QXQZPLM RRR QWRTPLM QXXPRT '.repeat(12), confidence: 75 }
  ), false);
  assert.equal(shouldPreferCoverageFallback(
    { text: 'QXQZPLM RRR QWRTPLM QXXPRT '.repeat(3), confidence: 70 },
    { text: 'QXQZPLM RRR QWRTPLM QXXPRT '.repeat(12), confidence: 75 }
  ), false);
});

test('small low-resolution supermarket photo uses 2x PSM6 and preserves full receipt coverage', async () => {
  const image = fs.readFileSync(path.join(__dirname, 'fixtures', 'retail-supermarket-image6.jpeg'));
  const result = await recognizeImage(image, {
    speedMode: true, directFastPath: true, disablePaddle: true
  });
  const text = result.text.toUpperCase();
  assert.equal(result.preprocessing.pageSegmentation, 6);
  assert.equal(result.preprocessing.selectedVariant, 'photo-upscale-2x');
  assert.equal(result.preprocessing.ocrPassCount, 1);
  assert.ok(result.text.length > 900);
  assert.match(text, /BETADINE|PEPSODENT/);
  assert.match(text, /BANGO|MILO/);
  assert.equal(result.preprocessing.engineUsed, 'Tesseract');
});

test('colored background image uses block OCR and preserves all visible text rows', async () => {
  const image = fs.readFileSync(path.join(__dirname, 'fixtures', 'colored-background-contrast.jpg'));
  const result = await recognizeImage(image, {
    speedMode: true, directFastPath: true, disablePaddle: true
  });
  const text = result.text.toUpperCase();
  assert.equal(result.preprocessing.colorfulness.selectedColorLayout, 'block-psm6');
  assert.equal(result.preprocessing.pageSegmentation, 6);
  assert.equal(result.preprocessing.ocrPassCount, 1);
  assert.equal(result.preprocessing.candidatesTested, 1);
  for (const expected of [
    'NAMA PRODUK', 'MINYAK GORENG', 'JUMLAH PEMBELIAN', '12 BOTOL',
    'TOTAL PEMBAYARAN', 'INVOICE NUMBER', 'INV-2026-1842',
    'CUSTOMER', 'PT MAJU BERSAMA', 'DUE DATE', '15 DESEMBER 2026',
    'ALAMAT PENGIRIMAN', 'JALAN MELATI 18', 'KODE BARANG', 'BRG-00871',
    'TOTAL TAGIHAN', '2.450.000'
  ]) assert.ok(text.includes(expected), 'colored background OCR missed: ' + expected);
});

test('Deep OCR skips expensive Paddle startup only for complete, observed, arithmetic-consistent receipts', () => {
  const text = 'Shop\n1 Coffee 5.00\nSubtotal 5.00\nTax 0.50\nService 0.00\nTotal 5.50';
  const receiptScore = {
    itemLines: 3, noiseLines: 0, foreignScriptNoiseLines: 0,
    completenessSignals: { subtotal: true, total: true, tax: true, service: true }
  };
  const arithmeticCheck = { checked: true, matches: true, basis: 'observed-components', taxValueOrigin: 'ocr' };
  assert.equal(shouldRunPaddle({ confidence: 96, text, receiptScore, arithmeticCheck }), false);
});

test('Deep OCR retains Paddle as independent evidence for inferred, missing, or uncertain receipt fields', () => {
  const text = 'Warung Pasta\nGuest # 2\n1 Coffee 25.000\nSubtotal 25.000\nPB1 B.400\nTotal 33.400';
  const receiptScore = {
    itemLines: 1, noiseLines: 0, foreignScriptNoiseLines: 0,
    completenessSignals: { subtotal: true, total: true, tax: true, service: false }
  };
  const arithmeticCheck = { checked: true, matches: true, basis: 'includes-inferred-tax', taxValueOrigin: 'arithmetic-analysis' };
  assert.equal(shouldRunPaddle({ confidence: 96, text, receiptScore, arithmeticCheck }), true);
  assert.equal(shouldRunPaddle({ confidence: 69, text: 'Warung Pasta receipt' }), true);
});

test('Fast OCR never starts Paddle unless its explicit fallback gate is weak', () => {
  assert.equal(shouldRunPaddle({ speedMode: true, confidence: 96, text: 'INVOICE TOTAL 12345' }), false);
  assert.equal(shouldRunPaddle({ speedMode: true, confidence: 40, text: 'garbled' }), true);
  assert.equal(shouldRunPaddle({ enabled: false, confidence: 1, text: 'short' }), false);
});

test('Extract Text fast mode reads a clean image directly without OpenCV preprocessing', async () => {
  const image = fs.readFileSync(path.join(__dirname, 'fixtures', 'ocr-sample.png'));
  const result = await recognizeImage(image, { speedMode: true, directFastPath: true, disablePaddle: true });
  assert.match(result.text, /INVOICE TOTAL 12345/);
  assert.equal(result.preprocessing.speedMode, true);
  assert.equal(result.preprocessing.selectedVariant, 'original');
  assert.equal(result.preprocessing.pageSegmentation, 4);
  assert.equal(result.preprocessing.candidatesTested, 1);
  assert.equal(result.preprocessing.stageTimings.preprocessingMs, 0);
});
