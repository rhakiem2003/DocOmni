const { parseReceiptAmount: parseLocalizedReceiptAmount } = require('./retail-receipt-parser');
function moneySafe(value) { return Number(Number(value).toFixed(2)); }

function parseReceiptAmount(raw) {
  return parseLocalizedReceiptAmount(raw);
}

function normalizeComponentLabel(label) {
  return String(label || '').trim()
    .replace(/^[\s\d#.:;|_-]+(?=(?:sub\s*total|subtotal|grand\s*total|total|tax|vat|ppn|gst|pb\s*1|serv|service|discount))/i, '')
    .replace(/\s+/g, ' ').replace(/\s+$/, '').trim();
}

function analyzeReceipt(text) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const observations = [];
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index];
    const match = raw.match(/^(.*?)(?:\s{1,}|:)\s*([$€£]?\s*-?\d[\d,.]*)\s*$/);
    if (!match) continue;
    const label = normalizeComponentLabel(match[1]);
    const amountText = match[2].trim();
    // A trailing OCR glyph before a numeric suffix (e.g. label B. + 400) is not an observed amount.
    if (/\b(?:tax|vat|ppn|gst|pb\s*1)\b/i.test(label) && /(?:^|\s)[A-Z][.,]?\s*$/.test(label)) continue;
    const amount = parseReceiptAmount(amountText);
    if (amount == null || !label) continue;
    const normalizedLabel = label.toLowerCase().replace(/\s+/g, ' ');
    let kind = 'other';
    if (/\b(sub\s*total|subtotal)\b/.test(normalizedLabel)) kind = 'subtotal';
    else if (/\b(tax|vat|ppn|gst|pb\s*1)\b/.test(normalizedLabel)) kind = 'tax';
    else if (/\b(serv|service\s*charge|service)\b/.test(normalizedLabel)) kind = 'service';
    else if (/\b(grand\s*total|total\s*due|amount\s*due|balance\s*due|total)\b/.test(normalizedLabel)) kind = 'total';
    else if (/\b(discount|promo)\b/.test(normalizedLabel)) kind = 'discount';
    else if (/\b(tip|gratuity)\b/.test(normalizedLabel) || (/^\d{1,2}\s*%$/.test(normalizedLabel) && /suggested gratuity/i.test(lines.slice(Math.max(0, index - 2), index + 1).join(' ')))) kind = 'tip';
    observations.push({ label, amountText, amount, kind, raw, lineNumber: index + 1 });
  }

  const byKind = kind => observations.filter(item => item.kind === kind);
  const pick = kind => {
    const candidates = byKind(kind);
    if (!candidates.length) return null;
    return candidates.find(item => /\b(grand\s*total|total\s*due|amount\s*due|balance\s*due)\b/i.test(item.label))
      || candidates[candidates.length - 1];
  };
  let subtotal = pick('subtotal');
  let tax = pick('tax');
  let service = pick('service');
  let total = pick('total');
  const discount = pick('discount');
  const reconciledComponents = [];
  const chargeTotal = (base, taxItem, serviceItem, discountItem) =>
    moneySafe(base.amount + (taxItem?.amount || 0) + (serviceItem?.amount || 0) - (discountItem?.amount || 0));
  const selectUniqueMatch = (kind, matches, equation) => {
    if (matches.length !== 1) return null;
    const chosen = matches[0];
    reconciledComponents.push({
      field: kind, chosen: chosen.raw,
      alternatives: byKind(kind).filter(item => item !== chosen).map(item => item.raw),
      equation, status: 'selected-by-arithmetic-validation'
    });
    return chosen;
  };
  if (byKind('subtotal').length > 1 && total) {
    const matches = byKind('subtotal').filter(item =>
      Math.abs(chargeTotal(item, tax, service, discount) - total.amount) <= 0.01);
    const match = selectUniqueMatch('subtotal', matches, 'Subtotal + Pajak + Service - Diskon = Total');
    if (match) subtotal = match;
  }
  if (byKind('tax').length > 1 && subtotal && total) {
    const matches = byKind('tax').filter(item =>
      Math.abs(chargeTotal(subtotal, item, service, discount) - total.amount) <= 0.01);
    const match = selectUniqueMatch('tax', matches, 'Subtotal + Pajak + Service - Diskon = Total');
    if (match) tax = match;
  }
  if (byKind('service').length > 1 && subtotal && total) {
    const matches = byKind('service').filter(item =>
      Math.abs(chargeTotal(subtotal, tax, item, discount) - total.amount) <= 0.01);
    const match = selectUniqueMatch('service', matches, 'Subtotal + Pajak + Service - Diskon = Total');
    if (match) service = match;
  }
  if (byKind('total').length > 1 && subtotal) {
    const matches = byKind('total').filter(item =>
      Math.abs(item.amount - chargeTotal(subtotal, tax, service, discount)) <= 0.01);
    const match = selectUniqueMatch('total', matches, 'Subtotal + Pajak + Service - Diskon = Total');
    if (match) total = match;
  }

  const fields = [];
  const addObserved = (kind, item) => {
    if (!item) return;
    const reconciled = reconciledComponents.find(entry => entry.field === kind && entry.chosen === item.raw);
    fields.push({
      field: kind, label: item.label, value: item.amountText, numericValue: item.amount,
      status: reconciled ? 'reconciled' : 'observed',
      origin: reconciled ? 'arithmetic-validation' : 'ocr',
      analysisConfidence: null, confidenceLevel: reconciled ? 'high' : null,
      sourceText: item.raw, sourceLine: item.lineNumber,
      alternatives: reconciled ? reconciled.alternatives : [],
      note: reconciled
        ? 'Dipilih dari beberapa kandidat OCR karena satu-satunya yang memenuhi persamaan pembayaran. Kandidat lain tetap dipertahankan.'
        : 'Nilai dibaca dari teks OCR; confidence OCR per-field belum tersedia.'
    });
  };
  addObserved('subtotal', subtotal);
  addObserved('tax', tax);
  addObserved('service', service);
  addObserved('discount', discount);
  addObserved('total', total);
  for (const item of byKind('tip')) addObserved('tip', item);

  const knownCharges = [subtotal, tax, service, discount, total];
  let reconstruction = null;
  const knownCount = [subtotal, tax, service, total].filter(Boolean).length;
  // Header identifiers and item amounts can look like unlabelled components.
  // Only an unknown amount between subtotal and total is treated as an unallocated charge.
  const hasUnclassifiedCharges = observations.some(item =>
    item.kind === 'other' && subtotal && total &&
    item.lineNumber > subtotal.lineNumber && item.lineNumber < total.lineNumber);
  const hasDuplicateComponents = ['subtotal', 'tax', 'service', 'total'].some(kind => byKind(kind).length > 1);
  // Known service/discount components are already represented above. Only block
  // reconstruction when another independent, unallocated charge may explain the gap.
  const hasOtherChargeLabels = lines.some(line => /\b(delivery|shipping|handling|surcharge|rounding|convenience fee|packaging fee)\b/i.test(line));
  if (subtotal && total && knownCount >= 2 && !hasUnclassifiedCharges && !hasDuplicateComponents && !hasOtherChargeLabels) {
    const missing = !tax ? 'tax' : (!service && /serv|service/i.test(lines.join(' ')) ? 'service' : null);
    if (missing && !byKind(missing).length) {
      const value = moneySafe(total.amount - subtotal.amount - (service?.amount || 0) + (discount?.amount || 0));
      const explicitLabelMissingAmount = lines.some(line => {
        const l = line.toLowerCase();
        return missing === 'tax' ? /\b(tax|vat|ppn|gst|pb\s*1)\b/.test(l) : /\b(serv|service)\b/.test(l);
      });
      if (Number.isFinite(value) && value >= 0) {
        const wholeUnitFormat = [total.raw, subtotal.raw].some(line => /[.,]\d{3}\s*$/.test(line));
        const formattedValue = wholeUnitFormat ? String(Math.round(value)) : value.toFixed(2);
        reconstruction = {
          field: explicitLabelMissingAmount ? missing : 'unallocated-difference',
          value: formattedValue, numericValue: value,
          label: explicitLabelMissingAmount ? missing : 'Unallocated difference',
          status: 'inferred', origin: 'arithmetic-analysis',
          analysisConfidence: null, confidenceLevel: 'high',
          confidenceMeaning: 'Keyakinan kualitatif tinggi karena persamaan aritmetika menghasilkan satu selisih; bukan confidence OCR atau probabilitas statistik.',
          equation: explicitLabelMissingAmount
            ? (missing === 'tax'
              ? (service && discount ? 'Pajak = Total - Subtotal - Service + Diskon' : service ? 'Pajak = Total - Subtotal - Service' : discount ? 'Pajak = Total - Subtotal + Diskon' : 'Pajak = Total - Subtotal')
              : (tax && discount ? 'Service = Total - Subtotal - Pajak + Diskon' : tax ? 'Service = Total - Subtotal - Pajak' : discount ? 'Service = Total - Subtotal + Diskon' : 'Service = Total - Subtotal'))
            : (service && tax ? 'Selisih = Total - Subtotal - Service - Pajak + Diskon' : service ? 'Selisih = Total - Subtotal - Service' : tax ? 'Selisih = Total - Subtotal - Pajak' : 'Selisih = Total - Subtotal'),
          evidence: [total.raw, subtotal.raw, ...(service ? [service.raw] : []), ...(discount ? [discount.raw] : [])],
          note: explicitLabelMissingAmount
            ? 'Nominal tidak terbaca; dihitung dari komponen yang terbaca dan label sumber yang eksplisit.'
            : 'Selisih dapat dihitung, tetapi jenis komponennya tidak terbukti; tidak diberi label pajak/biaya secara otomatis.'
        };
        fields.push(reconstruction);
      }
    }
  }

  const fieldOrder = { subtotal: 1, service: 2, tax: 3, discount: 4, total: 5, tip: 6 };
  fields.sort((a, b) => (fieldOrder[a.field] || 99) - (fieldOrder[b.field] || 99));
  const duplicates = [];
  for (const kind of ['subtotal', 'tax', 'service', 'total']) {
    const items = byKind(kind);
    if (items.length > 1) {
      const distinct = [...new Set(items.map(item => item.amount))];
      if (distinct.length > 1) duplicates.push({
        field: kind, values: items.map(item => ({ value: item.amountText, sourceText: item.raw })),
        warning: reconciledComponents.some(entry => entry.field === kind)
          ? 'Kandidat dipilih melalui persamaan aritmetika; semua nilai OCR alternatif tetap disimpan.'
          : 'Ada beberapa nilai berbeda untuk komponen yang sama; perlu pemeriksaan manual.'
      });
      else duplicates.push({ field: kind, values: items.map(item => ({ value: item.amountText, sourceText: item.raw })), warning: 'Label/komponen muncul berulang; semua teks sumber dipertahankan.' });
    }
  }

  const metadata = {};
  // Generic header heuristics: no brand, city or fixture name is hardcoded.
  const headerLines = lines.slice(0, 8);
  const stripEdgeNoise = line => String(line || '')
    .replace(/^[\s\d.,:#*|\-\u2013\u2014]+/, '')
    .replace(/(?:\s+\d{2,}){1,3}\s*$/, '')
    .trim();
  const ADDRESS_OR_LABEL_LINE = /\b(?:jl\.?|jalan|raya|street|st\.|road|rd\.|no\.?\s*\d|blok|block|table|guest|party|thank|visit|server|telp|phone|kasir|cashier|date|tanggal|time|waktu|receipt|struk|invoice)\b|@/i;
  const merchantLine = headerLines.find(line => {
    const cleaned = stripEdgeNoise(line);
    const words = cleaned.match(/[A-Za-z][A-Za-z'.&-]*/g) || [];
    const alpha = (cleaned.match(/[A-Za-z]/g) || []).length;
    return words.length >= 2 && words.length <= 4 && alpha / Math.max(1, cleaned.length) > 0.55 &&
      !ADDRESS_OR_LABEL_LINE.test(cleaned);
  });
  if (merchantLine) {
    const value = stripEdgeNoise(merchantLine).replace(/(?:\s+\d{1,}){1,3}[.,]?\s*$/, '').trim();
    if (value) {
      metadata.merchant = { value, status: 'candidate', sourceText: merchantLine, note: 'Kandidat nama merchant dari area header OCR; cocokkan dengan gambar asli.' };
    }
  }
  const headerBlock = lines.slice(0, 10);
  const atBranchMatch = headerBlock.join('\n').match(/@\s*([\p{L}][\p{L}'.&-]{2,})/u);
  const addressLine = headerBlock.find(line =>
    /\b(?:jl\.?|jalan|raya|street|st\.|road|rd\.|no\.?\s*\d|blok|block)\b/i.test(line)
  );
  const addressBranch = addressLine
    ? (addressLine.replace(/^[\s\d.,:#*|\-\u2013\u2014]+/, '').match(/[\p{L}][\p{L}'.&-]{2,}/u) || [])[0]
    : null;
  const branchValue = atBranchMatch ? atBranchMatch[1] : addressBranch;
  const tableMatch = lines.join('\n').match(/\btable\s*#?\s*([A-Z0-9-]+)/i);
  const partyMatch = lines.join('\n').match(/\b(?:party|guests?)\s*[:#]?\s*(\d+)/i);
  const dateMatch = lines.join('\n').match(/\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/);
  const timeMatch = lines.join('\n').match(/\b([01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\b/);
  if (branchValue) metadata.branch = { value: branchValue, status: 'observed' };
  if (tableMatch) metadata.table = { value: tableMatch[1], status: 'observed' };
  if (partyMatch) metadata.partySize = { value: partyMatch[1], status: 'observed' };
  if (dateMatch) metadata.date = { value: dateMatch[1], status: 'observed' };
  if (timeMatch) metadata.time = { value: timeMatch[0], status: 'observed' };

  const inferredTax = !tax && reconstruction?.field === 'tax' ? reconstruction.numericValue : null;
  const checkTaxAmount = tax?.amount ?? inferredTax ?? 0;
  const chargeComponents = [subtotal, tax, service, discount].filter(Boolean);
  const arithmeticCheck = subtotal && total && chargeComponents.length >= 2
    ? {
        checked: true,
        expectedTotal: moneySafe(subtotal.amount + checkTaxAmount + (service?.amount || 0) - (discount?.amount || 0)),
        observedTotal: total.amount,
        matches: Math.abs(moneySafe(subtotal.amount + checkTaxAmount + (service?.amount || 0) - (discount?.amount || 0)) - total.amount) <= 0.01,
        taxValueOrigin: inferredTax != null ? 'arithmetic-analysis' : (tax ? 'ocr' : 'not-detected'),
        basis: inferredTax != null ? 'includes-inferred-tax' : 'observed-components',
        equation: 'Subtotal + Pajak + Service - Diskon = Total'
      }
    : { checked: false, matches: null, note: 'Tidak cukup komponen terbaca untuk memvalidasi seluruh komponen pembayaran.' };

  return {
    schemaVersion: 2, type: 'receipt', metadata, fields, reconstruction, reconciledComponents,
    duplicates, arithmeticCheck,
    warnings: [
      ...(duplicates.length ? [reconciledComponents.length ? 'Beberapa kandidat OCR dipilih berdasarkan persamaan; nilai alternatif tetap tersedia untuk pemeriksaan.' : 'Komponen pembayaran berulang atau memiliki nilai berbeda; periksa teks sumber.'] : []),
      ...(reconstruction ? ['Nilai hasil analisis ditampilkan sebagai perkiraan dan tidak dianggap sebagai hasil OCR.'] : []),
      ...(!arithmeticCheck.checked ? ['Validasi total belum lengkap; jangan gunakan sebagai nilai final tanpa pemeriksaan.'] : []),
      ...(arithmeticCheck.checked && !arithmeticCheck.matches ? ['Total tidak cocok dengan komponen yang terbaca; perlu pemeriksaan manual.'] : []),
      ...(arithmeticCheck.checked && arithmeticCheck.basis === 'includes-inferred-tax' && arithmeticCheck.matches
        ? ['Persamaan total cocok setelah memasukkan pajak hasil analisis; nilai pajak bukan hasil OCR dan tetap harus diverifikasi.'] : [])
    ]
  };
}

function detectReceiptTablesFromText(text) {
  const lines = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const items = [];
  const totals = [];
  const otherAmounts = [];
  const guestIndex = lines.findIndex(line => /\bguest\s*#?/i.test(line));
  const subtotalIndex = lines.findIndex(line => /\bsub\s*total\b|\bsubtotal\b/i.test(line));
  const itemStart = guestIndex >= 0 ? guestIndex + 1 : 0;
  const itemEnd = subtotalIndex >= 0 ? subtotalIndex : lines.length;
  const componentPattern = /\b(sub\s*total|subtotal|grand\s*total|total|tax|vat|gst|ppn|pb\s*1|serv|service|discount|promo|tip|gratuity|cash|change|balance|rounding)\b/i;
  const headerNoise = /^(?:telp|phone|no\.?|receipt|struk|tanggal|date|time|kasir|cashier|table|guest|party|order|server|station|alamat|address)\b/i;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    // Amounts are frequently followed by unrelated OCR noise on the same baseline.
    // Use the last numeric token as the candidate amount and retain the full raw line in sourceText.
    // Prefer an explicitly labelled OCR-confused amount such as B.400 over
    // the numeric substring 400 that a generic amount regex would otherwise select.
    const ambiguousTaxAmount = line.match(/^(.*\b(?:tax|vat|ppn|gst|pb\s*1)\b.*?)\s+([A-Z][.,]?\s*\d[\d.,]*)\s*$/i);
    const tokens = [...line.matchAll(/(?:[$€£]\s*)?-?\d[\d.,]*/g)];
    let match = tokens.length ? tokens[tokens.length - 1] : null;
    // A one-digit fragment after a formatted amount is commonly OCR debris (e.g. "80.000 3").
    // Prefer the preceding grouped amount only when it is unambiguously the stronger token.
    if (!ambiguousTaxAmount && tokens.length > 1 && match &&
        match[0].replace(/[^0-9]/g, '').length === 1 &&
        tokens[tokens.length - 2][0].replace(/[^0-9]/g, '').length >= 4) {
      match = tokens[tokens.length - 2];
    }
    if (!match && !ambiguousTaxAmount) continue;
    const rawLabel = (ambiguousTaxAmount ? ambiguousTaxAmount[1] : line.slice(0, match.index)).trim();
    const amount = ambiguousTaxAmount ? ambiguousTaxAmount[2].trim() : match[0].replace(/[$€£]\s*/g, '');
    if (!rawLabel) continue;
    const label = normalizeComponentLabel(rawLabel);
    const normalized = label.toLowerCase();

    if (componentPattern.test(normalized) || /^\d{1,2}\s*%$/.test(normalized)) {
      const row = [label, amount];
      if (/\b(tip|gratuity)\b|^\d{1,2}\s*%$/i.test(normalized)) otherAmounts.push(row);
      else totals.push(row);
      continue;
    }
    if (index < itemStart || index >= itemEnd || headerNoise.test(normalized)) continue;
    if (/\b(table|party|guest|server|station|order|thank|visit|pleasure)\b/i.test(normalized)) continue;
    if (/[A-Za-z]/.test(label)) {
      const qty = label.match(/^(\d{1,2})\s+(.+)$/);
      const description = qty ? qty[2].trim() : label;
      const descriptionWords = description.match(/[A-Za-z][A-Za-z'.&-]*/g) || [];
      if (!descriptionWords.length) continue;
      if (qty || descriptionWords.length >= 2) {
        items.push([qty?.[1] || '', description, amount, line]);
      }
    }
  }

  const receiptContext = lines.some(line => /\b(sub\s*total|subtotal|tax|vat|ppn|gst|pb\s*1|service|serv|table|guest|party|gratuity|tip|thank you|cash tendered|change due)\b/i.test(line));
  if (items.length < 2 || !receiptContext) return [];
  const hasQuantity = items.some(row => row[0] !== '');
  const itemRows = hasQuantity
    ? [['Qty', 'Item', 'Amount'], ...items.map(row => row.slice(0, 3))]
    : [['Item', 'Amount'], ...items.map(row => row.slice(1, 3))];
  const warnings = [
    'Item diambil dari baris OCR setelah mendeteksi nominal terakhir; teks sumber lengkap tetap disimpan untuk pemeriksaan.',
    'Karakter/artefak setelah nominal tidak digunakan sebagai nama produk. Cocokkan kembali nama dan nominal dengan gambar asli.'
  ];
  const tables = [{
    id: 'receipt-items', name: 'Receipt Items',
    headers: itemRows[0], rows: itemRows.slice(1),
    rowCount: itemRows.length - 1, columnCount: itemRows[0].length,
    sourceLines: items.map(row => row[3]),
    extractionMethod: 'ocr-receipt-line-patterns', confidence: null,
    reviewRequired: true, headerDetected: true, source: null, warnings
  }];
  if (totals.length) tables.push({
    id: 'receipt-totals', name: 'Receipt Totals',
    headers: ['Label', 'Amount'], rows: totals,
    rowCount: totals.length, columnCount: 2,
    extractionMethod: 'ocr-receipt-line-patterns', confidence: null,
    reviewRequired: true, headerDetected: true, source: null,
    warnings: [
      'Subtotal, pajak, service, diskon, dan total dikelompokkan sebagai komponen pembayaran.',
      ...(totals.some(row => /^[A-Z][.,]?\d[\d.,]*$/.test(row[1]))
        ? ['Nominal komponen pajak yang diawali huruf OCR (misalnya B.400) disimpan sebagai teks mentah dan tidak dianggap angka final.'] : [])
    ]
  });
  if (otherAmounts.length) tables.push({
    id: 'receipt-other-amounts', name: 'Other Amounts',
    headers: ['Label', 'Amount'], rows: otherAmounts,
    rowCount: otherAmounts.length, columnCount: 2,
    extractionMethod: 'ocr-receipt-line-patterns', confidence: null,
    reviewRequired: true, headerDetected: true, source: null,
    warnings: ['Tip/gratuity ditampilkan terpisah karena bukan komponen total otomatis.']
  });
  return tables;
}
module.exports = { parseReceiptAmount, analyzeReceipt, detectReceiptTablesFromText };
