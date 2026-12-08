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
  'i we you they he she it my our your their his her its as not no yes do does did can could will would shall should may might must ' +
  'subtotal total service tax table guest amount item quantity price payment cash change discount receipt ' +
  'date time name address number code customer vendor supplier description unit weight dimension delivery shipping sender receiver ' +
  'document report statement account balance reference transaction branch employee company authorized approved request form page file ' +
  'invoice bill receipt order purchase sales inventory stock warehouse signature sign sender recipient subject attachment enclosure ' +
  'makan minum makanan minuman jumlah harga bayar pembayaran tunai kembali diskon pajak biaya layanan menu market ' +
  'tanggal waktu nama alamat nomor pelanggan barang produk satu dua tiga empat lima enam tujuh delapan sembilan ' +
  'sepuluh pembelian penjualan keterangan uraian satuan berat ukuran pcs buah paket botol gelas nasi ayam ikan ' +
  'kopi teh air gula garam roti susu mie pasta meja tamu kasir terima kasih kunjungan ' +
  'bank rekening transfer saldo kartu debit kredit cabang transaksi berhasil gagal bukti pembayaran ' +
  'faktur kwitansi kuitansi nota toko perusahaan telepon email total subtotal ppn pb1 ' +
  'surat perihal kepada lampiran pengirim penerima pengiriman pengantar ekspedisi kurir jalan kota provinsi kabupaten kecamatan kelurahan ' +
  'pemilik nasabah rekening koran mutasi saldo awal saldo akhir debit kredit penarikan setoran biaya administrasi ' +
  'nominal nilai tagihan jatuh tempo dibayar terbilang terima pembayaran penerimaan pengeluaran ' +
  'karyawan jabatan divisi departemen manajer direktur tanda tangan nama lengkap tempat lahir alamat domisili ' +
  'tanggal lahir tanggal surat nomor surat lampiran hal perihal kepada dari dengan hormat bersama ini ' +
  'berdasarkan sesuai untuk tentang adalah dalam pada oleh dari atau dan serta telah dapat tidak akan ' +
  'invoice transcript partial complete clear full page text amount due account holder balance transfer successful ' +
  'unit price total amount item description quantity subtotal grand total tax vat gst discount promotion ' +
  'company customer supplier address phone email website reference number invoice date due date payment terms ' +
  'product goods service delivery shipping destination origin weight length width height volume package ' +
  'approved received prepared checked printed original copy signature authorized official statement report ' +
  'bener karna sudah benar salah baik baru lama tanggal bulan tahun hari nama nomor barang harga jumlah'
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

function longestConsonantRun(value) {
  const matches = String(value || '').toLowerCase().match(/[bcdfghjklmnpqrstvwxyz]+/g) || [];
  return matches.reduce((longest, item) => Math.max(longest, item.length), 0);
}

function scoreOcrWordPlausibility(text, words = []) {
  const source = Array.isArray(words) && words.length
    ? words.map(word => ({ text: String(word?.text || '').trim(), confidence: Number.isFinite(Number(word?.confidence)) ? Number(word.confidence) : null }))
    : (String(text || '').match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) || [])
      .map(token => ({ text: token, confidence: null }));
  const assessments = [];
  for (const entry of source) {
    const token = entry.text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    const letters = token.match(/[\p{L}]/gu) || [];
    if (!letters.length) continue;
    const lower = token.toLowerCase();
    const normalized = lower.normalize('NFKC');
    const confidence = entry.confidence;
    const hasDigit = /\d/.test(token);
    const allUpper = /^[A-Z][A-Z0-9._/-]*$/.test(token);
    const titleCase = /^[A-Z][a-z]/.test(token);
    const vowelCount = (normalized.match(/[aeiou]/g) || []).length;
    const vowelRatio = vowelCount / Math.max(1, letters.length);
    const consonantRun = longestConsonantRun(normalized);
    const repeatedRun = /(.)\1{2,}/i.test(normalized);
    let score = 0.70;
    let category = 'plausible-unknown';

    if (hasDigit) {
      score = 0.88;
      category = 'identifier-or-mixed-token';
    } else if (commonWords.has(normalized) || protectedTerms.has(normalized)) {
      score = 1;
      category = protectedTerms.has(normalized) ? 'protected-name' : 'known-word';
    } else if (repeatedRun) {
      score = 0.04;
      category = 'likely-random-repetition';
    } else if (letters.length === 1) {
      score = 0.35;
      category = 'ambiguous-single-glyph';
    } else if (letters.length >= 4 && vowelCount === 0) {
      score = 0.05;
      category = 'likely-random-no-vowels';
    } else if (letters.length >= 5 && consonantRun >= 5) {
      score = 0.12;
      category = 'unlikely-consonant-sequence';
    } else if (letters.length >= 4 && vowelRatio < 0.17) {
      score = 0.24;
      category = 'unlikely-letter-pattern';
    } else if (letters.length >= 4 && vowelRatio > 0.84) {
      score = 0.35;
      category = 'unlikely-vowel-pattern';
    } else if (candidateSpellings(token).length) {
      score = 0.43;
      category = 'possible-character-confusion';
    } else if (allUpper && letters.length <= 4) {
      score = 0.78;
      category = 'possible-acronym-or-code';
    } else if (titleCase) {
      score = 0.82;
      category = 'possible-proper-name';
    } else if (allUpper && confidence != null && confidence < 65) {
      score = 0.55;
      category = 'uncertain-uppercase-word';
    } else if (allUpper) {
      score = 0.72;
      category = 'possible-brand-or-uppercase-word';
    } else if (letters.length <= 2) {
      score = 0.76;
      category = 'short-word-or-initial';
    }

    if (confidence != null && confidence < 25 && score < 0.70) score = Math.max(0.02, score - 0.12);
    assessments.push({ token, confidence, score, category });
  }

  const qualityScore = assessments.length
    ? assessments.reduce((sum, item) => sum + item.score, 0) / assessments.length
    : 1;
  const suspicious = assessments.filter(item => [
    'likely-random-repetition', 'likely-random-no-vowels', 'unlikely-consonant-sequence',
    'unlikely-letter-pattern', 'unlikely-vowel-pattern', 'possible-character-confusion', 'ambiguous-single-glyph'
  ].includes(item.category));
  const suspiciousWordCount = suspicious.length;
  const retryNeeded = assessments.length >= 4 && suspiciousWordCount >= 2 && qualityScore < 0.64;
  return {
    qualityScore: Number(qualityScore.toFixed(3)),
    wordCount: assessments.length,
    knownWordCount: assessments.filter(item => ['known-word', 'protected-name'].includes(item.category)).length,
    plausibleWordCount: assessments.filter(item => item.score >= 0.68).length,
    suspiciousWordCount,
    retryNeeded,
    suspiciousTokens: suspicious.slice(0, 10).map(({ token, confidence, category }) => ({ token, confidence, category }))
  };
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

module.exports = { auditOcrText, protectedToken, candidateSpellings, scoreOcrWordPlausibility };
