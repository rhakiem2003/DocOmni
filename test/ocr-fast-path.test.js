const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldRetryRecognition, shouldRunPaddle } = require('../ocr-engine');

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