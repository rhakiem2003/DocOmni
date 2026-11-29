const fs = require('node:fs');
const path = require('node:path');

const lexicon = JSON.parse(fs.readFileSync(path.join(__dirname, 'ocr-lexicon.json'), 'utf8'));
const protectedTerms = new Set([
  ...lexicon.brands,
  'warung pasta', 'cappucinno', 'cappuccino', 'cheezy', 'freezy', 'lemon tea',
  'red bull', 'kemang', 'jakarta', 'indonesia', 'wondr by bni'
].map(value => value.toLowerCase()));

const commonWords = new Set((
  'the a an and or but for to from of in on at by with is are was were be been being this that these those ' +
  'subtotal total service tax table guest amount item quantity price payment cash change discount receipt ' +
  'makan minum makanan minuman jumlah harga bayar pembayaran tunai kembali diskon pajak biaya layanan menu market ' +
  'tanggal waktu nama alamat nomor pelanggan barang produk satu dua tiga empat lima enam tujuh delapan sembilan ' +
  'sepuluh pembelian penjualan keterangan uraian satuan berat ukuran pcs buah paket botol gelas nasi ayam ikan ' +
  'kopi teh air gula garam roti susu mie pasta meja tamu kasir terima kasih kunjungan ' +
  'bank rekening transfer saldo kartu debit kredit cabang transaksi berhasil gagal bukti pembayaran ' +
  'invoice faktur kwitansi kuitansi nota toko perusahaan alamat telepon email total subtotal pajak ppn pb1'
).split(/\s+/));

const confusionPairs = [
  ['rn', 'm'], ['cl', 'd'], ['vv', 'w'], ['0', 'o'], ['1', 'l'],
  ['1', 'i'], ['5', 's'], ['8', 'b'], ['ii', 'n'], ['l', 'i']
];

function protectedToken(token) {
  const lower = token.toLowerCase();
  if (protectedTerms.has(lower)) return true;
  if (/^[A-Z0-9][A-Z0-9._/-]{1,}$/.test(token) && !commonWords.has(lower)) return true;
  if (/[a-z][A-Z]/.test(token)) return true;
  // Title-case words are protected as possible names only when not common dictionary words.
  if (/^[A-Z][a-z][A-Za-z0-9'-]*$/.test(token) && !commonWords.has(lower)) return true;
  return false;
}

function candidateSpellings(token) {
  const lower = token.toLowerCase();
  const candidates = new Set();
  for (const [from, to] of confusionPairs) {
    if (lower.includes(from)) candidates.add(lower.replaceAll(from, to));
  }
  return [...candidates].filter(candidate => commonWords.has(candidate) && candidate !== lower);
}

function auditOcrText(text, paddleLines = [], tesseractWords = []) {
  const lines = String(text || '').split(/\r?\n/);
  const paddleTokens = paddleLines.flatMap(line => String(line.text || '').match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) || []);
  const tesseractConfidence = new Map();
  for (const word of tesseractWords || []) {
    const key = String(word.text || '').toLowerCase();
    if (key) tesseractConfidence.set(key, Number(word.confidence));
  }
  const findings = [];
  const cleanedLines = [];
  const latinLetters = String(text || '').match(/[A-Za-z]/g) || [];
  const nonLatinLetters = String(text || '').match(/[㐀-鿿]/g) || [];
  const latinDominantDocument = latinLetters.length > 0 && latinLetters.length / (latinLetters.length + nonLatinLetters.length) > 0.7;
  if (latinDominantDocument) {
    paddleLines.forEach((line, index) => {
      const lineText = String(line.text || '');
      const foreignGlyphs = lineText.match(/[㐀-鿿]/g) || [];
      const confidence = Number(line.confidence);
      if (foreignGlyphs.length >= 3 && Number.isFinite(confidence) && confidence < 0.8) {
        findings.push({
          token: lineText, line: index + 1, source: 'paddle',
          type: 'possible-noise', status: 'review-only', confidence,
          reason: 'Baris berisi banyak karakter non-Latin dengan confidence rendah pada dokumen yang dominan Latin; kemungkinan artefak OCR, bukan otomatis dihapus.'
        });
      }
    });
  }
  let wordIndex = 0;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const rawLine = lines[lineIndex];
    const tokens = rawLine.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) || [];
    const lineFindings = [];
    for (const token of tokens) {
      const confidence = tesseractConfidence.has(token.toLowerCase())
        ? tesseractConfidence.get(token.toLowerCase()) / 100 : null;
      const lower = token.toLowerCase();
      if (protectedToken(token)) {
        if (protectedTerms.has(lower)) findings.push({
          token, line: lineIndex + 1, type: 'protected-name', status: 'preserved',
          reason: 'Nama/istilah terdaftar; tidak dikoreksi sebagai typo.'
        });
        wordIndex++;
        continue;
      }
      const tokenIndex = tokens.indexOf(token);
      const isProductVariantSuffix = /^[A-Z]$/.test(token) && tokenIndex >= 2 &&
        tokens.slice(0, tokenIndex).filter(value => /[A-Za-z]/.test(value)).length >= 2 &&
        /\d[\d.,]*\s*$/.test(rawLine);
      if (isProductVariantSuffix) {
        lineFindings.push({
          token, line: lineIndex + 1, type: 'possible-product-variant',
          status: 'preserved', confidence,
          reason: 'Huruf tunggal berada setelah nama item dan sebelum nominal; dipertahankan sebagai kemungkinan kode/varian produk, bukan dianggap noise.'
        });
        continue;
      }
      const suggestions = candidateSpellings(token);
      if (suggestions.length && (confidence == null || confidence < 0.92)) {
        lineFindings.push({
          token, line: lineIndex + 1, type: 'possible-ocr-confusion',
          status: 'review-only', suggestions,
          confidence, reason: 'Ada kemungkinan karakter tertukar dengan kata umum; teks asli tetap dipertahankan.'
        });
      } else if (/^[^\p{L}\p{N}]+$/u.test(token)) {
        lineFindings.push({
          token, line: lineIndex + 1, type: 'possible-noise',
          status: 'review-only', confidence,
          reason: 'Token hanya berisi simbol; periksa apakah memang karakter dokumen atau artefak OCR.'
        });
      } else if (token.length === 1 && !/^\d$/.test(token)) {
        lineFindings.push({
          token, line: lineIndex + 1, type: 'ambiguous-single-glyph',
          status: 'review-only', confidence,
          reason: 'Karakter tunggal bisa berupa kode, inisial, varian, atau noise; bukti belum cukup untuk menghapusnya.'
        });
      } else if (token.length >= 5 && /^[a-z]+$/i.test(token) &&
          confidence != null && confidence < 0.48 && !commonWords.has(lower)) {
        lineFindings.push({
          token, line: lineIndex + 1, type: 'low-confidence-token',
          status: 'review-only', confidence,
          reason: 'Keyakinan karakter rendah; belum cukup bukti untuk menyebutnya typo atau nama.'
        });
      }
      wordIndex++;
    }
    if (lineFindings.length) findings.push(...lineFindings);
    cleanedLines.push(rawLine);
  }

  // Compare both engines at line level; disagreement is evidence for review, never a replacement rule.
  const normalize = value => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const paddleNormalized = paddleLines.map(line => ({ line, text: normalize(line.text) })).filter(item => item.text);
  const disagreements = [];
  if (paddleNormalized.length) {
    for (let i = 0; i < lines.length; i++) {
      const left = normalize(lines[i]);
      if (!left || left.length <= 3) continue;
      const a = new Set(left.split(/\s+/));
      let bestMatch = null;
      for (const candidate of paddleNormalized) {
        const b = new Set(candidate.text.split(/\s+/));
        const overlap = [...a].filter(word => b.has(word)).length / Math.max(1, new Set([...a, ...b]).size);
        if (!bestMatch || overlap > bestMatch.overlap) bestMatch = { overlap, text: candidate.line.text };
      }
      if (bestMatch && bestMatch.overlap < 0.35) disagreements.push({
        line: i + 1, tesseract: lines[i], paddle: bestMatch.text,
        agreement: Number(bestMatch.overlap.toFixed(3)), status: 'review-only'
      });
    }
  }
  return {
    version: 1,
    policy: 'No automatic lexical correction. Proper nouns and protected vocabulary are preserved; uncertain tokens are flagged with source evidence.',
    findings,
    disagreements,
    noiseCount: findings.filter(item => item.type === 'possible-noise').length,
    ambiguousGlyphCount: findings.filter(item => item.type === 'ambiguous-single-glyph').length,
    typoCandidateCount: findings.filter(item => item.type === 'possible-ocr-confusion').length,
    protectedNameCount: findings.filter(item => item.type === 'protected-name').length,
    productVariantCount: findings.filter(item => item.type === 'possible-product-variant').length
  };
}

module.exports = { auditOcrText, protectedToken, candidateSpellings };
