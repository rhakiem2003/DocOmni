const test = require('node:test');
const assert = require('node:assert/strict');
const { auditOcrText, protectedToken, candidateSpellings, scoreOcrWordPlausibility } = require('../ocr-language-audit');

test('preserves Wondr and other product/brand names instead of treating them as typos', () => {
  assert.equal(protectedToken('Wondr'), true);
  const result = auditOcrText('Transfer melalui Wondr by BNI');
  assert.ok(result.findings.some(item => item.token === 'Wondr' && item.type === 'protected-name'));
  assert.equal(result.findings.some(item => item.token === 'Wondr' && item.type === 'possible-ocr-confusion'), false);
});

test('does not misclassify ordinary receipt vocabulary as a proper-name brand', () => {
  assert.equal(protectedToken('Total'), false);
  assert.equal(protectedToken('Service'), false);
});

test('suggests likely OCR character confusion but never changes source text', () => {
  assert.deepEqual(candidateSpellings('rnenu'), ['menu']);
  const result = auditOcrText('rnenu');
  const item = result.findings.find(entry => entry.token === 'rnenu');
  assert.equal(item.status, 'review-only');
  assert.deepEqual(item.suggestions, ['menu']);
});

test('preserves a single capital letter after an item name as a possible product variant', () => {
  const result = auditOcrText('1 Red Bull A 25.000');
  assert.ok(result.findings.some(item => item.token === 'A' && item.type === 'possible-product-variant'));
  assert.equal(result.findings.some(item => item.token === 'A' && item.type === 'possible-noise'), false);
});

test('flags isolated OCR glyphs as possible noise without deleting them', () => {
  const result = auditOcrText('F');
  assert.ok(result.findings.some(item => item.token === 'F' && item.type === 'ambiguous-single-glyph'));
});

test('flags disagreement between independent OCR engines for visual review', () => {
  const result = auditOcrText('Total 92.400', [{ text: 'Wondr by BNI transfer success', confidence: 0.91 }]);
  assert.equal(result.disagreements.length, 1);
  assert.equal(result.disagreements[0].status, 'review-only');
});

test('scores real Indonesian and English words above random-looking OCR letter groups', () => {
  const valid = scoreOcrWordPlausibility('invoice amount due date total reference number perusahaan alamat pelanggan');
  const random = scoreOcrWordPlausibility('QXQZPLM RRR QWRTPLM QXXPRT');
  assert.ok(valid.qualityScore > 0.9);
  assert.ok(random.qualityScore < 0.2);
  assert.equal(random.retryNeeded, true);
});

test('keeps all-caps product names and mixed alphanumeric codes as plausible tokens', () => {
  const result = scoreOcrWordPlausibility('BETADINE PEPSODENT BANGO MILO BRG-00871 INV-2026-1842');
  assert.ok(result.qualityScore > 0.65);
  assert.equal(result.retryNeeded, false);
});

test('detects transcripts dominated by isolated single-letter tokens', () => {
  const result = scoreOcrWordPlausibility('A F R Q');
  assert.equal(result.retryNeeded, true);
  assert.ok(result.suspiciousWordCount >= 2);
});

test('flags low-confidence foreign-script OCR hallucinations as noise on Latin receipts', () => {
  const result = auditOcrText('Warung Pasta Table Total 92.400', [
    { text: '水京家家水水家水求京家室家木求求车水车家方字术享水家求水求农家家家', confidence: 0.51 }
  ]);
  assert.ok(result.findings.some(item => item.type === 'possible-noise' && item.source === 'paddle'));
});

test('does not label low-frequency lowercase words as typos without character-confusion evidence', () => {
  const result = auditOcrText('xqzplm');
  assert.equal(result.findings.some(item => item.type === 'possible-ocr-confusion'), false);
});
