const path = require('node:path');

const RULES = [
  {
    type: 'financial_statement',
    label: 'Financial Statement / Laporan Keuangan',
    rules: [
      [/\b(laporan keuangan|financial statements?|laporan posisi keuangan|neraca komparatif)\b/gi, 7],
      [/\b(laporan laba rugi|laporan operasional|laporan arus kas|laporan realisasi anggaran|laporan perubahan ekuitas)\b/gi, 4],
      [/\b(total aset|total liabilitas|ekuitas|pendapatan usaha|beban operasional|saldo kas akhir)\b/gi, 2]
    ]
  },
  {
    type: 'bank_statement',
    label: 'Bank Statement / Rekening Koran',
    rules: [
      [/\b(bank statement|rekening koran|mutasi rekening|account statement|transaction history)\b/gi, 6],
      [/\b(saldo awal|saldo akhir|opening balance|closing balance|available balance|running balance)\b/gi, 3],
      [/\b(debit|kredit|credit|withdrawal|deposit|tanggal transaksi|transaction date)\b/gi, 2],
      [/\b(no rekening|account number|rekening atas nama)\b/gi, 2]
    ]
  },
  {
    type: 'purchase_order',
    label: 'Purchase Order / Pesanan Pembelian',
    rules: [
      [/\b(purchase order|purchase requisition|po no\.?|po number|pesanan pembelian)\b/gi, 6],
      [/\b(deliver to|ship to|supplier|vendor|buyer|pemasok)\b/gi, 2],
      [/\b(unit price|quantity|requested delivery|tanggal pengiriman)\b/gi, 1]
    ]
  },
  {
    type: 'delivery_note',
    label: 'Delivery Note / Surat Jalan',
    rules: [
      [/\b(delivery note|surat jalan|surat pengantar barang|proof of delivery|pod no\.?|consignment note)\b/gi, 6],
      [/\b(ship to|consignee|pengirim|penerima|destination|tujuan pengiriman)\b/gi, 2],
      [/\b(awb|stt|nomor resi|no resi|vehicle|nopol|driver|pengemudi)\b/gi, 2]
    ]
  },
  {
    type: 'invoice',
    label: 'Invoice / Faktur',
    rules: [
      [/\b(invoice|faktur pajak|tax invoice|commercial invoice|proforma invoice)\b/gi, 5],
      [/\b(invoice no\.?|invoice number|faktur no\.?|bill to|amount due|due date)\b/gi, 3],
      [/\b(subtotal|tax|ppn|vat|grand total|total due)\b/gi, 1]
    ]
  },
  {
    type: 'receipt',
    label: 'Receipt / Struk / Kwitansi',
    rules: [
      [/\b(receipt|sales receipt|struk belanja|struk pembayaran|kwitansi|cash receipt)\b/gi, 5],
      [/\b(cash tendered|change due|thank you for shopping|thank you for dining|kembalian)\b/gi, 3],
      [/\b(guest|table|server|subtotal|gratuity|tip)\b/gi, 1]
    ]
  },
  {
    type: 'contract',
    label: 'Contract / Perjanjian',
    rules: [
      [/\b(contract|agreement|perjanjian|surat perjanjian|memorandum of understanding|mou)\b/gi, 5],
      [/\b(pasal \d+|article \d+|pihak pertama|pihak kedua|hereinafter|whereas|menimbang|mengingat)\b/gi, 3],
      [/\b(berlaku sejak|effective date|termination|jangka waktu|hak dan kewajiban)\b/gi, 2]
    ]
  },
  {
    type: 'academic_paper',
    label: 'Academic Paper / Makalah / Jurnal',
    rules: [
      [/\b(abstract|abstrak|keywords|kata kunci|references|daftar pustaka|bibliography)\b/gi, 3],
      [/\b(doi:|journal|volume \d+|issue \d+|issn|proceedings|research paper|metodologi penelitian)\b/gi, 3],
      [/\b(introduction|literature review|methodology|results and discussion|conclusion)\b/gi, 1]
    ]
  },
  {
    type: 'form',
    label: 'Form / Formulir',
    rules: [
      [/\b(application form|registration form|formulir|formulir pendaftaran|data pemohon|form no\.?)\b/gi, 4],
      [/\b(date of birth|tanggal lahir|place of birth|jenis kelamin|marital status|nationality)\b/gi, 2],
      [/\b(please complete|tick one|check one|isi dengan huruf|tanda tangan pemohon)\b/gi, 2]
    ]
  },
  {
    type: 'letter',
    label: 'Letter / Surat',
    rules: [
      [/\b(perihal|kepada yth|dengan hormat|hormat kami|nomor surat)\b/gi, 4],
      [/\b(dear sir|dear madam|to whom it may concern|sincerely|regards)\b/gi, 3],
      [/\b(lampiran|hal:|ref:|from:|kepada:|tanggal surat)\b/gi, 1]
    ]
  },
  {
    type: 'report',
    label: 'Report / Laporan',
    rules: [
      [/\b(laporan|report|executive summary|ringkasan eksekutif|management report)\b/gi, 4],
      [/\b(findings|temuan|recommendations|rekomendasi|kesimpulan|conclusion|latar belakang)\b/gi, 2],
      [/\b(period|periode|reporting date|periode laporan|prepared by|disusun oleh)\b/gi, 1]
    ]
  }
];

function countMatches(text, regex) {
  const flags = regex.flags.includes('g') ? regex.flags : regex.flags + 'g';
  const matcher = new RegExp(regex.source, flags);
  return [...text.matchAll(matcher)];
}

function classifyDocumentType(input = {}) {
  const filename = String(input.filename || '');
  const format = String(input.format || path.extname(filename).replace(/^\./, '')).toLowerCase();
  const rawText = String(input.text || '');
  const tables = Array.isArray(input.tables) ? input.tables : [];
  const tableText = tables.flatMap(table => [
    table.name || '',
    ...(table.headers || []),
    ...(table.rows || []).flatMap(row => Array.isArray(row) ? row : [row])
  ]).join('\n');
  const normalized = (rawText + '\n' + tableText).normalize('NFKC').toLowerCase();
  const scores = [];

  for (const candidate of RULES) {
    let score = 0;
    const evidence = [];
    for (const [pattern, weight] of candidate.rules) {
      const matches = countMatches(normalized, pattern);
      if (!matches.length) continue;
      score += Math.min(matches.length, 2) * weight;
      for (const match of matches.slice(0, 2)) evidence.push(match[0]);
    }
    if (score) scores.push({ type: candidate.type, label: candidate.label, score, evidence: [...new Set(evidence)] });
  }

  // File format is a container hint, not proof of the semantic document type.
  const formatHint = format === 'xlsx' || format === 'xlsm'
    ? { type: 'spreadsheet', label: 'Spreadsheet / Workbook', score: 5, evidence: ['file extension .' + format] }
    : format === 'pptx'
      ? { type: 'presentation', label: 'Presentation / Slide Deck', score: 5, evidence: ['file extension .pptx'] }
      : null;
  if (formatHint) scores.push(formatHint);

  const hasStructuredTables = tables.length > 0;
  if (hasStructuredTables) {
    scores.push({
      type: 'generic_table',
      label: 'Structured Table / Dataset',
      score: Math.min(4, 2 + tables.length),
      evidence: [tables.length + ' structured table(s) detected']
    });
  }

  // Stable score-only sort keeps semantic text evidence ahead of format hints on ties.
  scores.sort((a, b) => b.score - a.score);
  const best = scores[0] || {
    type: 'general_document',
    label: 'General Document',
    score: 0,
    evidence: []
  };
  const secondScore = scores[1]?.score || 0;
  const gap = best.score - secondScore;
  const strength = best.score >= 8 && gap >= 3
    ? 'high'
    : best.score >= 4 && gap >= 1
      ? 'medium'
      : 'low';

  return {
    documentType: best.type,
    label: best.label,
    strength,
    reviewRequired: strength === 'low' || (scores.length > 1 && gap < 2),
    containerFormat: format || 'unknown',
    method: 'rule-based-advisory',
    evidence: best.evidence.slice(0, 8),
    alternatives: scores.slice(1, 4).map(candidate => ({
      documentType: candidate.type,
      label: candidate.label,
      score: candidate.score,
      evidence: candidate.evidence.slice(0, 4)
    })),
    note: 'Klasifikasi adalah petunjuk awal untuk pemilihan parser, bukan kebenaran final. Teks dan nilai sumber tidak diubah.'
  };
}

module.exports = { classifyDocumentType };
