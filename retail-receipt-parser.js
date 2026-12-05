function normalizeToken(value) {
  return String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}
function boxOf(token) {
  const b = token?.box || token?.bbox || token?.rect;
  if (!b) return null;
  const left = Number(b.left), top = Number(b.top), width = Number(b.width), height = Number(b.height);
  if (![left, top, width, height].every(Number.isFinite)) return null;
  return { left, top, width, height, cx: left + width / 2, cy: top + height / 2 };
}
function expandLineTokens(items) {
  const expanded = [];
  for (const item of Array.isArray(items) ? items : []) {
    const text = normalizeToken(item.text);
    const box = boxOf(item);
    if (!text || !box) continue;
    const words = text.split(/\s+/).filter(Boolean);
    if (words.length <= 1) {
      expanded.push({ text, confidence: Number(item.confidence) || 0, box });
      continue;
    }
    const weights = words.map(word => Math.max(1, word.length));
    const total = weights.reduce((sum, value) => sum + value, 0);
    let cursor = box.left;
    words.forEach((word, index) => {
      const width = box.width * weights[index] / total;
      expanded.push({ text: word, confidence: Number(item.confidence) || 0,
        box: { left: cursor, top: box.top, width, height: box.height, cx: cursor + width / 2, cy: box.cy } });
      cursor += width;
    });
  }
  return expanded;
}
function clusterRows(tokens) {
  const rows = [];
  const ordered = [...(tokens || [])]
    .filter(token => token?.box && Number.isFinite(token.box.cy) && Number.isFinite(token.box.left))
    .sort((a, b) => (Number(a.page) || 0) - (Number(b.page) || 0) ||
      a.box.cy - b.box.cy || a.box.left - b.box.left);

  // Do not trust OCR block/line IDs as physical table rows. OCR engines often split
  // a printed row into independent blocks (description, quantity, price and total).
  // Align all tokens by their actual vertical geometry so the columns can be joined.
  for (const token of ordered) {
    const height = Math.max(1, Number(token.box.height) || 1);
    const tolerance = Math.min(6, Math.max(3, height * 0.32));
    const candidates = rows.filter(row =>
      row.page === (token.page ?? null) &&
      Math.abs(row.cy - token.box.cy) <= Math.min(row.tolerance, tolerance)
    );
    let row = candidates.sort((a, b) =>
      Math.abs(a.cy - token.box.cy) - Math.abs(b.cy - token.box.cy)
    )[0];
    if (!row) {
      row = { page: token.page ?? null, cy: token.box.cy, tolerance, tokens: [] };
      rows.push(row);
    }
    row.tokens.push(token);
    const centers = row.tokens.map(item => item.box.cy).sort((a, b) => a - b);
    row.cy = centers[Math.floor(centers.length / 2)];
    row.tolerance = Math.min(6, Math.max(row.tolerance, tolerance));
  }

  return rows.sort((a, b) => a.cy - b.cy).map(row => ({
    ...row,
    tokens: row.tokens.sort((a, b) => a.box.left - b.box.left)
  }));
}
function numericValue(text) {
  const source = String(text || '').trim();
  // Never strip letters, OCR quote artifacts, semicolons or percent signs from money tokens.
  // Stripping them can turn "29”" into 29 or "5.0%" into a false unit price.
  if (!source || /[A-Za-z%]/.test(source) || !/^-?\d(?:[\d.,]*\d)?$/.test(source)) return null;
  const raw = source;
  const value = parseReceiptAmount(raw);
  return value == null ? null : { raw, value };
}
function isReceiptSummaryLine(value) {
  const normalized = String(value || '')
    .replace(/^\s*(?:<\s*p\s*>?\s*)+/i, '')
    .replace(/^[^A-Za-z0-9]*/, '')
    .trim();
  return /^(?:sub\s*total|subtotal|grand\s*total|total(?:\b|:)|can\b|tunai\b|cash\b|debit\b|kredit\b|kembalian\b|change\b|ppn\b|tax\b)/i.test(normalized);
}
function numericTokensForRow(tokens) {
  const ordered = [...(tokens || [])].sort((a, b) => a.box.left - b.box.left);
  const values = [];
  for (let index = 0; index < ordered.length; index++) {
    const token = ordered[index];
    const currentText = normalizeToken(token.text);
    const next = ordered[index + 1];
    const currentBox = token.box;
    if (next) {
      const nextText = normalizeToken(next.text);
      const nextBox = next.box;
      const horizontalGap = nextBox.left - (currentBox.left + currentBox.width);
      const verticalOverlap = Math.max(0, Math.min(currentBox.top + currentBox.height, nextBox.top + nextBox.height) -
        Math.max(currentBox.top, nextBox.top));
      const minHeight = Math.max(1, Math.min(currentBox.height, nextBox.height));
      const fragmentsAreAdjacent = horizontalGap >= -2 && horizontalGap <= 8 &&
        verticalOverlap / minHeight >= 0.45;
      const numericFragments = /^[0-9][0-9.,]*[.,]?$/.test(currentText) &&
        /^[0-9][0-9.,]*[.,]?$/.test(nextText);
      const hasSplitSeparator = /[.,]$/.test(currentText) || /[.,]$/.test(nextText);
      const brokenFragmentPair = fragmentsAreAdjacent && (
        (/^[0-9]+[^0-9.,]+$/.test(currentText) && /^[0-9][0-9.,]*$/.test(nextText)) ||
        (/^[0-9][0-9.,]*$/.test(currentText) && /^[0-9]+[^0-9.,]+$/.test(nextText))
      );
      if (brokenFragmentPair) {
        // A digit next to a corrupted glyph ("5;" + "590", "25" + "0g") is one
        // ambiguous amount, not two independent numbers. Suppress both fragments.
        index++;
        continue;
      }
      if (numericFragments && hasSplitSeparator && fragmentsAreAdjacent) {
        let combined = currentText + nextText;
        // A trailing OCR comma/dot after the final digit is punctuation noise, not
        // an observed decimal fraction in these integer-currency receipt columns.
        combined = combined.replace(/[.,]$/, '');
        const number = numericValue(combined);
        if (number) {
          values.push({
            token: {
              ...token,
              text: combined,
              confidence: Math.min(Number(token.confidence) || 0, Number(next.confidence) || 0),
              box: {
                left: currentBox.left, top: Math.min(currentBox.top, nextBox.top),
                width: nextBox.left + nextBox.width - currentBox.left,
                height: Math.max(currentBox.top + currentBox.height, nextBox.top + nextBox.height) -
                  Math.min(currentBox.top, nextBox.top),
                cx: (currentBox.left + nextBox.left + nextBox.width) / 2,
                cy: (currentBox.cy + nextBox.cy) / 2
              }
            },
            number,
            fragments: [currentText, nextText]
          });
          index++;
          continue;
        }
      }
    }
    const number = numericValue(currentText);
    if (number) values.push({ token, number, fragments: [currentText] });
  }
  return values;
}
function parseReceiptAmount(value) {
  const source = String(value || '').trim().replace(/^Rp\s*/i, '');
  if (/[A-Za-z]/.test(source)) return null;
  const raw = source.replace(/[^0-9,.-]/g, '');
  if (!raw || !/^[-+]?\d(?:[\d.,]*\d)?$/.test(raw)) return null;
  const negative = raw.startsWith('-');
  const unsigned = raw.replace(/^[-+]/, '');
  const hasDot = unsigned.includes('.');
  const hasComma = unsigned.includes(',');
  let normalized = unsigned;

  if (hasDot && hasComma) {
    const lastSeparator = Math.max(unsigned.lastIndexOf('.'), unsigned.lastIndexOf(','));
    const decimalDigits = unsigned.length - lastSeparator - 1;
    if (decimalDigits >= 1 && decimalDigits <= 2) {
      const integer = unsigned.slice(0, lastSeparator).replace(/[.,]/g, '');
      normalized = integer + '.' + unsigned.slice(lastSeparator + 1);
    } else {
      normalized = unsigned.replace(/[.,]/g, '');
    }
  } else if (hasDot || hasComma) {
    const separator = hasDot ? '.' : ',';
    const parts = unsigned.split(separator);
    if (parts.length > 2) {
      const trailing = parts[parts.length - 1];
      const groups = parts.slice(1, -1);
      if (groups.every(part => part.length === 3) && trailing.length === 3) {
        normalized = parts.join('');
      } else if (trailing.length >= 1 && trailing.length <= 2) {
        normalized = parts.slice(0, -1).join('') + '.' + trailing;
      } else {
        normalized = parts.join('');
      }
    } else {
      const trailing = parts[1].length;
      if (trailing === 3) normalized = parts.join('');
      else if (trailing >= 1 && trailing <= 2) normalized = parts[0] + '.' + parts[1];
      else normalized = parts.join('');
    }
  }

  const number = Number(normalized) * (negative ? -1 : 1);
  return Number.isFinite(number) ? number : null;
}

function numericValue(text) {
  const source = String(text || '').trim();
  if (!source || /[A-Za-z%]/.test(source) || !/^-?\d(?:[\d.,]*\d)?$/.test(source)) return null;
  const raw = source;
  const value = parseReceiptAmount(raw);
  return value == null ? null : { raw, value };
}


function parseRetailPaymentSummary(text) {
  const rows = String(text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const observed = [];
  for (const line of rows) {
    const match = line.match(/^(.*?)([-+]?[0-9][0-9.,]*)\s*$/);
    if (!match) continue;
    const label = match[1].replace(/[:=\s-]+$/, '').trim();
    const normalized = label.toLowerCase().replace(/\s+/g, ' ');
    let field = null;
    if (/^(sub\s*total|subtotal|total belanja|total jual)/.test(normalized)) field = 'subtotal';
    else if (/^(grand\s*total|total)(?!\s*item)/.test(normalized)) field = 'total';
    else if (/\b(tax|pajak|ppn|vat|gst|pb\s*1)\b/.test(normalized)) field = 'tax';
    else if (/\b(service|serv\.?)\b/.test(normalized)) field = 'service';
    else if (/\b(diskon|discount|promo|potongan)\b/.test(normalized)) field = 'discount';
    else if (/\b(tunai|cash|debit|kartu debit|kartu kredit|credit card|tender|qris|transfer)\b/.test(normalized)) field = 'payment';
    else if (/\b(kembali|kembalian|change)\b/.test(normalized)) field = 'change';
    if (field) observed.push({ field, label, raw: match[2], value: numericValue(match[2])?.value ?? null, sourceText: line });
  }
  const pick = field => observed.filter(item => item.field === field).at(-1) || null;
  const subtotal = pick('subtotal');
  const totalCandidates = observed.filter(item => item.field === 'total');
  const total = totalCandidates.at(-1) || subtotal;
  const tax = pick('tax');
  const service = pick('service');
  const discount = pick('discount');
  const change = pick('change');
  const payments = observed.filter(item => item.field === 'payment');
  const paymentTotal = payments.reduce((sum, item) => sum + (item.value || 0), 0);
  let validation = { checked: false, matches: null, note: 'Komponen pembayaran tidak cukup terbaca untuk direkonsiliasi.' };
  if (total && payments.length) {
    const cashLike = payments.some(item => /tunai|cash|tender/i.test(item.label));
    if (cashLike && change?.value != null) {
      validation = { checked: true, matches: Math.abs(paymentTotal - change.value - total.value) <= 1,
        equation: 'Pembayaran tunai - Kembalian = Total', paymentTotal, change: change.value, total: total.value };
    } else {
      validation = { checked: true, matches: Math.abs(paymentTotal - total.value) <= 1,
        equation: 'Jumlah pembayaran = Total', paymentTotal, total: total.value };
    }
  }
  return { observed, subtotal, total, tax, service, discount, payments, change, validation,
    warnings: validation.checked && !validation.matches ? ['Jumlah pembayaran dan total struk tidak cocok; periksa bukti OCR.'] : [] };
}

function parseRetailReceipt(text, spatialLines = [], headerEvidence = []) {
  const sourceText = String(text || '');
  const headerHints = /\b(deskripsi|description|qty|quantity|harga|price|total)\b/i.test(sourceText);
  if (!headerHints) return null;
  const tokens = (Array.isArray(spatialLines) ? spatialLines : []).map(item => ({ text: normalizeToken(item.text), confidence: Number(item.confidence), box: boxOf(item) })).filter(item => item.text && item.box);
  const paddleHeaderTokens = expandLineTokens(headerEvidence);
  if (tokens.length < 8 && paddleHeaderTokens.length < 4) return { detected: true, method: 'retail-header-text-only', rows: [], reviewRequired: true, warnings: ['Header struk terdeteksi, tetapi koordinat token OCR tidak cukup; tidak dilakukan pemetaan angka ke kolom.'], sourceText };
  const rows = clusterRows(tokens);
  const evidenceRows = clusterRows(paddleHeaderTokens);
  let headerRow = rows.find(row => /deskripsi|description/i.test(row.tokens.map(t => t.text).join(' ')) && /qty|quantity/i.test(row.tokens.map(t => t.text).join(' ')));
  let headerCenter = headerRow?.cy ?? null;
  let splitHeader = false;
  let externalHeader = false;
  if (!headerRow) {
    headerRow = evidenceRows.find(row => /deskripsi|description/i.test(row.tokens.map(t => t.text).join(' ')) && /qty|quantity/i.test(row.tokens.map(t => t.text).join(' ')));
    if (headerRow) {
      headerCenter = headerRow.cy;
      splitHeader = true;
      externalHeader = true;
    }
  }
  if (!headerRow) {
    const combinedHeaderRows = [...rows, ...evidenceRows].sort((a, b) => a.cy - b.cy);
    const descriptionRows = combinedHeaderRows.filter(row => /deskripsi|description/i.test(row.tokens.map(t => t.text).join(' ')));
    const quantityRows = combinedHeaderRows.filter(row => /qty|quantity/i.test(row.tokens.map(t => t.text).join(' ')));
    const nearbyPairs = descriptionRows.flatMap(description => quantityRows
      .filter(quantity => Math.abs(quantity.cy - description.cy) <= Math.max(52, description.tolerance * 6))
      .map(quantity => ({ description, quantity, distance: Math.abs(quantity.cy - description.cy) })))
      .sort((a, b) => a.distance - b.distance);
    if (nearbyPairs.length) {
      headerCenter = (nearbyPairs[0].description.cy + nearbyPairs[0].quantity.cy) / 2;
      headerRow = { cy: headerCenter, tolerance: Math.max(nearbyPairs[0].description.tolerance, nearbyPairs[0].quantity.tolerance) };
      splitHeader = true;
      externalHeader = !rows.includes(nearbyPairs[0].description) || !rows.includes(nearbyPairs[0].quantity);
    }
  }
  const inferredHeaderFromGeometry = !headerRow;
  // Combine word-level Tesseract boxes with Paddle detections only when a printed header
  // was actually found. A missing OCR header must not prevent repeated numeric columns
  // from being reconstructed from their stable horizontal positions.
  const headerBand = headerCenter == null ? 0 : Math.max(52, (headerRow?.tolerance || 8) * 6);
  const headerTokens = headerCenter == null ? [] : [
    ...rows.filter(row => Math.abs(row.cy - headerCenter) <= headerBand).flatMap(row => row.tokens),
    ...evidenceRows.filter(row => Math.abs(row.cy - headerCenter) <= headerBand).flatMap(row => row.tokens)
  ];
  const anchor = pattern => {
    const hit = headerTokens.find(token => pattern.test(token.text));
    return hit ? hit.box.cx : null;
  };
  const descriptionX = anchor(/deskripsi|description/i);
  let qtyX = anchor(/qty|quantity/i);
  let priceX = anchor(/harga|price|unit/i);
  let discountX = anchor(/diskon|discount|promo|potongan/i);
  let totalX = anchor(/total|jumlah/i);
  const width = Math.max(...tokens.map(t => t.box.left + t.box.width));
  // Infer numeric column positions from repeated item-row alignments when headers are
  // missing, merged, or misread. For headerless inference require repeated evidence in
  // each column so a phone number/date/receipt ID cannot become a column anchor.
  const numericCenters = rows.filter(row =>
    headerCenter == null || row.cy > headerCenter + Math.max(18, (headerRow?.tolerance || 8) * 2)
  ).flatMap(row => numericTokensForRow(row.tokens)
    .map(item => ({ x: item.token.box.cx, number: item.number }))
    .filter(item => item.number && item.x >= width * 0.4));
  const numericClusters = [];
  for (const item of numericCenters.sort((a, b) => a.x - b.x)) {
    let cluster = numericClusters.find(candidate => Math.abs(candidate.x - item.x) <= 24);
    if (!cluster) numericClusters.push(cluster = { x: item.x, samples: [] });
    cluster.samples.push(item.x);
    cluster.x = cluster.samples.reduce((sum, value) => sum + value, 0) / cluster.samples.length;
  }
  const supportedNumericClusters = inferredHeaderFromGeometry
    ? numericClusters.filter(cluster => cluster.samples.length >= 3)
    : numericClusters;
  let numericColumnInference = false;
  if (supportedNumericClusters.length >= 3) {
    const ordered = supportedNumericClusters.sort((a, b) => a.x - b.x);
    qtyX = ordered[0].x;
    priceX = ordered[1].x;
    if (discountX != null && ordered.length >= 4) discountX = ordered[2].x;
    totalX = ordered[ordered.length - 1].x;
    numericColumnInference = true;
  }
  if (inferredHeaderFromGeometry && !numericColumnInference) {
    return { detected: true, method: 'retail-spatial-no-header-row', rows: [], reviewRequired: true,
      sourceText, warnings: ['Header struk tidak terbaca dan posisi angka belum membentuk tiga kolom berulang; nilai tidak dipetakan secara paksa.'] };
  }
  if (qtyX == null) return { detected: true, method: 'retail-spatial-no-qty-anchor', rows: [], reviewRequired: true, sourceText, warnings: ['Kolom QTY tidak memiliki koordinat yang dapat dipercaya; rekonstruksi dihentikan agar angka tidak salah ditempatkan.'] };
  if (totalX == null) totalX = width * 0.94;
  if (priceX == null) priceX = qtyX + (totalX - qtyX) * 0.55;
  if (priceX <= qtyX || totalX <= priceX) return { detected: true, method: 'retail-spatial-invalid-column-anchors', rows: [], reviewRequired: true, sourceText, warnings: ['Urutan kolom QTY, harga, dan total tidak konsisten; angka tidak dipetakan secara paksa.'] };
  const columns = { description: descriptionX ?? 0, qty: qtyX, price: priceX, discount: discountX, total: totalX, inference: numericColumnInference ? 'item-row-numeric-clusters' : 'header-anchors' };
  const subtotalRowIndex = rows.findIndex(row =>
    isReceiptSummaryLine(row.tokens.map(t => t.text).join(' '))
  );
  const firstItemIndex = inferredHeaderFromGeometry
    ? rows.findIndex(row => {
        const values = numericTokensForRow(row.tokens);
        const qtyBoundary = (qtyX + priceX) / 2;
        const priceBoundary = (priceX + totalX) / 2;
        const hasDescription = row.tokens.some(token =>
          token.box.cx < qtyX + 8 && /[\p{L}]/u.test(token.text)
        );
        const hasQty = values.some(item => item.token.box.cx >= qtyX - 16 &&
          item.token.box.cx < qtyBoundary && /^\d{1,3}$/.test(item.number.raw));
        const hasPrice = values.some(item => item.token.box.cx >= qtyBoundary &&
          item.token.box.cx < priceBoundary);
        const hasTotal = values.some(item => item.token.box.cx >= priceBoundary);
        return hasDescription && hasQty && hasPrice && hasTotal;
      })
    : rows.findIndex(row => row.cy > headerCenter + Math.max(18, headerRow.tolerance * 2));
  const start = firstItemIndex >= 0 ? firstItemIndex : rows.length;
  const end = subtotalRowIndex > start ? subtotalRowIndex : rows.length;
  const itemRows = [];
  const unassigned = [];
  let pendingDescription = [];
  for (const row of rows.slice(start, end)) {
    const rowText = row.tokens.map(t => t.text).join(' ').trim();
    if (isReceiptSummaryLine(rowText)) break;
    const numeric = numericTokensForRow(row.tokens);
    const alpha = row.tokens.filter(token => /[\p{L}]/u.test(token.text));
    if (!numeric.length && alpha.length) {
      pendingDescription.push(...alpha);
      continue;
    }
    if (!numeric.length) continue;
    const qtyPriceBoundary = (qtyX + priceX) / 2;
    const priceTotalBoundary = discountX != null ? (priceX + discountX) / 2 : (priceX + totalX) / 2;
    const discountTotalBoundary = discountX != null ? (discountX + totalX) / 2 : null;
    const qtyCandidates = numeric.filter(x => x.token.box.cx >= qtyX - 16 && x.token.box.cx < qtyPriceBoundary && /^\d{1,3}$/.test(x.number.raw));
    const priceCandidates = numeric.filter(x => x.token.box.cx >= qtyPriceBoundary && x.token.box.cx < priceTotalBoundary);
    const discountCandidates = discountX != null
      ? numeric.filter(x => x.token.box.cx >= priceTotalBoundary && x.token.box.cx < discountTotalBoundary)
      : [];
    const totalCandidates = numeric.filter(x => x.token.box.cx >= (discountX != null ? discountTotalBoundary : priceTotalBoundary));
    const labelTokens = [...pendingDescription, ...alpha].filter(token => token.box.cx < qtyX + 8);
    pendingDescription = [];
    const description = labelTokens.map(t => t.text).join(' ').replace(/\s+/g, ' ').trim();
    // Multiple values in a numeric column are not collapsed silently: retain the candidates.
    const qtyToken = qtyCandidates.length === 1 ? qtyCandidates[0] : null;
    const price = priceCandidates.length === 1 ? priceCandidates[0].number : null;
    const discount = discountCandidates.length === 1 ? discountCandidates[0].number : null;
    const lineTotal = totalCandidates.length === 1 ? totalCandidates[0].number : null;
    const qty = qtyToken?.number?.value ?? null;
    const ambiguousColumns = [
      ...(qtyCandidates.length > 1 ? ['qty'] : []),
      ...(priceCandidates.length > 1 ? ['unitPrice'] : []),
      ...(discountCandidates.length > 1 ? ['discount'] : []),
      ...(totalCandidates.length > 1 ? ['lineTotal'] : [])
    ];
    const allNumericEvidence = numeric.map(x => ({
      text: x.number.raw, value: x.number.value, centerX: x.token.box.cx,
      fragments: x.fragments || [x.number.raw]
    }));
    if (!description) { unassigned.push(rowText); continue; }
    const expectedLineTotal = qty != null && price ? qty * price.value - (discount?.value || 0) : null;
    const arithmetic = expectedLineTotal != null && lineTotal
      ? { checked: true, matches: Math.abs(expectedLineTotal - lineTotal.value) <= Math.max(1, lineTotal.value * 0.005), expected: expectedLineTotal, observed: lineTotal.value }
      : { checked: false, matches: null };
    itemRows.push({
      description: description || null, quantity: qty,
      unitPrice: price?.raw || null, unitPriceValue: price?.value ?? null,
      discount: discount?.raw || null, discountValue: discount?.value ?? null,
      lineTotal: lineTotal?.raw || null, lineTotalValue: lineTotal?.value ?? null,
      productCode: null,
      numericEvidence: allNumericEvidence, ambiguousColumns, arithmetic, sourceText: rowText,
      confidence: row.tokens.reduce((sum, t) => sum + (Number.isFinite(t.confidence) ? t.confidence : 0), 0) / row.tokens.length,
      status: description && qty != null && price && lineTotal && !ambiguousColumns.length &&
        arithmetic.checked && arithmetic.matches ? 'candidate' : 'incomplete',
      reviewRequired: true
    });
  }
  if (pendingDescription.length) unassigned.push(pendingDescription.map(t => t.text).join(' '));
  const arithmeticChecks = itemRows.filter(row => row.arithmetic.checked);
  const mismatches = arithmeticChecks.filter(row => !row.arithmetic.matches).length;
  const paymentSummary = parseRetailPaymentSummary(sourceText);
  return {
    detected: true, method: 'retail-spatial-column-reconstruction',
    headerLayout: inferredHeaderFromGeometry ? 'spatial-numeric-inference'
      : externalHeader ? 'paddle-header-evidence' : (splitHeader ? 'adjacent-baselines' : 'single-baseline'),
    columns,
    rows: itemRows, rowCount: itemRows.length, paymentSummary,
    validation: { checkedRows: arithmeticChecks.length, mismatches, unassigned, payment: paymentSummary.validation },
    reviewRequired: true, sourceText,
    warnings: [
      inferredHeaderFromGeometry
        ? 'Header QTY/HARGA/TOTAL tidak terbaca lengkap; posisi kolom diinferensikan dari pengulangan angka. Semua baris tetap wajib diperiksa.'
        : 'Rekonstruksi menggunakan posisi token OCR terhadap header kolom; hasil tetap kandidat dan perlu verifikasi visual.',
      ...(discountX == null ? ['Kolom diskon tidak terdeteksi pada sumber; discount dibiarkan kosong dan tidak dihitung dari selisih harga/total.'] : []),
      ...(mismatches ? ['Ada baris dengan qty × harga satuan yang tidak cocok dengan total baris.'] : []),
      ...paymentSummary.warnings,
      ...(paymentSummary.validation.checked && paymentSummary.validation.matches ? ['Rekonsiliasi pembayaran cocok berdasarkan teks OCR; tetap verifikasi terhadap gambar asli.'] : []),
      ...(unassigned.length ? ['Ada teks/baris yang tidak dapat dipetakan dan tetap disimpan sebagai bukti.'] : []),
      ...(itemRows.some(row => row.ambiguousColumns?.length) ? ['Ada lebih dari satu angka pada kolom yang sama; nilai tersebut tidak dipilih secara otomatis dan tetap tercatat sebagai bukti numerik.'] : []),
      ...(itemRows.some(row => row.status === 'incomplete') ? ['Baris item yang belum lengkap atau ambigu ditandai untuk ditinjau; deskripsi dan angka sumber tidak dikoreksi atau dilengkapi secara otomatis.'] : []),
      ...(!arithmeticChecks.length ? ['Belum ada cukup baris untuk validasi aritmetika per item.'] : [])
    ]
  };
}
function parseReceiptMetadata(sourceText, options = {}) {
  const lines = String(sourceText || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const dateMatch = String(sourceText || '').match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})\b/);
  let date = '';
  if (dateMatch) {
    const day = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    let year = Number(dateMatch[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
      date = [year, String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
    }
  }

  // Receipt IDs are accepted only when an explicit label starts the line.
  // This prevents address text such as "KEMANG RAYA NO.B88" becoming a receipt number.
  const receiptNumberMatch = lines.map(line => ({
    line,
    match: line.match(/^\s*(?:(?:receipt|struk)\s*(?:no)?|no)\s*[:#.]?\s*([A-Z0-9-]{3,})\b/i)
  })).find(item => item.match &&
    !/\b(telp|phone|jalan|raya|alamat|address|street)\b/i.test(item.line))?.match || null;

  const ocrConfidence = Number(options.ocrConfidence);
  const merchant = Number.isFinite(ocrConfidence) && ocrConfidence < 75 ? '' : lines.slice(0, 6).find(line =>
    /^[A-Za-z][A-Za-z0-9 &'().-]{2,}$/.test(line) &&
    /[A-Za-z].*\s+[A-Za-z]/.test(line) &&
    !/\b(no|telp|phone|jalan|raya|alamat|address|street|table|guest|subtotal|total|receipt|struk)\b/i.test(line) &&
    !/\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/.test(line)
  ) || '';

  return {
    date,
    dateRaw: dateMatch ? dateMatch[0] : '',
    merchant,
    receiptNumber: receiptNumberMatch ? receiptNumberMatch[1] : ''
  };
}
function toRetailTable(parsed, options = {}) {
  if (!parsed || !Array.isArray(parsed.rows) || !parsed.rows.length) return null;
  const receiptId = String(options.receiptId || 'receipt-unidentified');
  const metadata = parseReceiptMetadata(parsed.sourceText, options);
  const sourceText = String(parsed.sourceText || '');
  const currency = /\bRp\b/i.test(sourceText) ? 'IDR'
    : /\$/.test(sourceText) ? 'USD'
      : /€/.test(sourceText) ? 'EUR' : /£/.test(sourceText) ? 'GBP' : '';
  const globalConfidence = Number.isFinite(Number(options.ocrConfidence))
    ? Number(options.ocrConfidence) : null;
  const rows = parsed.rows.map((item, index) => {
    const quantity = Number.isFinite(Number(item.quantity)) && item.quantity != null ? Number(item.quantity) : '';
    const unitPrice = item.unitPriceValue == null ? '' : Number(item.unitPriceValue);
    const discount = item.discountValue == null ? '' : Number(item.discountValue);
    const lineTotal = item.lineTotalValue == null ? '' : Number(item.lineTotalValue);
    const confidence = globalConfidence == null
      ? (Number.isFinite(Number(item.confidence)) ? Number(item.confidence) : '')
      : globalConfidence;
    const status = globalConfidence != null && globalConfidence < 75
      ? 'low-confidence-review'
      : (item.status || (item.description && lineTotal !== '' ? 'candidate' : 'incomplete'));
    const numericEvidence = Array.isArray(item.numericEvidence) ? item.numericEvidence : [];
    const sourceEvidence = String(item.sourceText || [
      item.description || '', item.quantity == null ? '' : item.quantity,
      item.unitPrice || '', item.discount || '', item.lineTotal || ''
    ].filter(value => String(value).trim()).join(' '));
    return [
      receiptId,
      metadata.date || '',
      metadata.dateRaw || '',
      metadata.merchant || '',
      metadata.receiptNumber || '',
      receiptId + '-ITEM-' + String(index + 1).padStart(3, '0'),
      item.productCode || '',
      item.description || '',
      quantity,
      unitPrice,
      discount,
      lineTotal,
      currency,
      status,
      'true',
      confidence,
      item.unitPrice || '',
      item.lineTotal || '',
      JSON.stringify(numericEvidence),
      sourceEvidence
    ];
  });
  return {
    id: 'receipt-retail-items',
    name: 'Receipt Item Dataset',
    headers: ['receipt_id', 'date', 'date_raw', 'merchant', 'receipt_number', 'item_id', 'product_code', 'item',
      'qty', 'unit_price', 'discount', 'line_total', 'currency', 'row_status', 'review_required', 'ocr_confidence',
      'unit_price_raw', 'line_total_raw', 'numeric_evidence', 'source_text'],
    rows,
    rowCount: rows.length,
    columnCount: 20,
    extractionMethod: 'ocr-retail-item-dataset',
    confidence: null,
    reviewRequired: true,
    headerDetected: true,
    source: { method: parsed.method, geometry: parsed.spatialEvidence || 'tesseract-word-boxes' },
    warnings: [
      ...(parsed.warnings || []),
      'Harga satuan dan diskon hanya diisi bila kolomnya didukung koordinat/header eksplisit; nilai yang tidak tersedia dibiarkan kosong.',
      'item_id adalah ID baris buatan DocOmni, bukan SKU. product_code tidak diisi tanpa kode produk eksplisit.',
      ...(globalConfidence != null && globalConfidence < 75
        ? ['Confidence OCR di bawah 75; seluruh item ditandai low-confidence-review dan perlu pemeriksaan visual.'] : [])
    ]
  };
}


function toGenericReceiptItemDataset(receiptItemsTable, sourceText, options = {}) {
  if (!receiptItemsTable || !Array.isArray(receiptItemsTable.rows) || !receiptItemsTable.rows.length) return null;
  const receiptId = String(options.receiptId || 'receipt-unidentified');
  const metadata = parseReceiptMetadata(sourceText, options);
  const receiptMetadata = options.receiptAnalysis?.metadata || {};
  if (!metadata.merchant && receiptMetadata.merchant?.value &&
      (!Number.isFinite(Number(options.ocrConfidence)) || Number(options.ocrConfidence) >= 75)) {
    metadata.merchant = receiptMetadata.merchant.value;
  }
  if (!metadata.dateRaw && receiptMetadata.date?.value) {
    metadata.dateRaw = String(receiptMetadata.date.value);
    const match = metadata.dateRaw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
    if (match) {
      let year = Number(match[3]);
      if (year < 100) year += year >= 70 ? 1900 : 2000;
      metadata.date = [year, String(Number(match[2])).padStart(2, '0'), String(Number(match[1])).padStart(2, '0')].join('-');
    }
  }
  const headers = (receiptItemsTable.headers || []).map(value => String(value).toLowerCase());
  const qtyIndex = headers.findIndex(value => /^(qty|quantity)$/.test(value));
  const itemIndex = headers.findIndex(value => /^(item|description|product)$/.test(value));
  const amountIndex = headers.findIndex(value => /^(amount|value|line total|total)$/.test(value));
  const currency = /\bRp\b/i.test(sourceText) ? 'IDR' : /\$/.test(sourceText) ? 'USD' : /€/.test(sourceText) ? 'EUR' : /£/.test(sourceText) ? 'GBP' : '';
  const rows = receiptItemsTable.rows.map((sourceRow, index) => {
    const row = Array.isArray(sourceRow) ? sourceRow : [];
    const item = String(row[itemIndex >= 0 ? itemIndex : 0] || '').trim();
    // Metadata/header fragments that OCR sometimes places inside the item area are not products.
    if (/^(?:\d{1,2}[-/]\d{1,2}\s+)?(?:no\s*[:#.]?|receipt|struk|tanggal|date|telp|phone|cashier|kasir|server|table|guest|order)\b/i.test(item)) return null;
    const qtyRaw = qtyIndex >= 0 ? String(row[qtyIndex] || '').trim() : '';
    const quantity = /^\d+(?:[.,]\d+)?$/.test(qtyRaw) ? Number(qtyRaw.replace(',', '.')) : '';
    const amountRaw = amountIndex >= 0 ? String(row[amountIndex] || '').trim() : '';
    const amountValue = parseReceiptAmount(amountRaw);
    const status = !item || amountValue == null ? 'incomplete'
      : Number.isFinite(Number(options.ocrConfidence)) && Number(options.ocrConfidence) < 75
        ? 'low-confidence-review' : 'candidate';
    const sourceEvidence = receiptItemsTable.sourceLines?.[index] || row.filter(value => String(value || '').trim()).join(' | ');
    return [
      receiptId, metadata.date, metadata.dateRaw, metadata.merchant, metadata.receiptNumber,
      receiptId + '-ITEM-' + String(index + 1).padStart(3, '0'),
      '', item, quantity, '', '', amountValue ?? '', currency, status, 'true', options.ocrConfidence ?? '',
      '', amountRaw, JSON.stringify(amountRaw ? [{ raw: amountRaw, value: amountValue }] : []), sourceEvidence
    ];
  }).filter(Boolean).map((row, index) => {
    row[5] = receiptId + '-ITEM-' + String(index + 1).padStart(3, '0');
    return row;
  });
  return {
    id: 'receipt-items-dataset', name: 'Receipt Item Dataset',
    headers: ['receipt_id', 'date', 'date_raw', 'merchant', 'receipt_number', 'item_id', 'product_code', 'item',
      'qty', 'unit_price', 'discount', 'line_total', 'currency', 'row_status', 'review_required', 'ocr_confidence',
      'unit_price_raw', 'line_total_raw', 'numeric_evidence', 'source_text'],
    rows, rowCount: rows.length, columnCount: 20,
    extractionMethod: 'ocr-receipt-item-dataset', confidence: null, reviewRequired: true, headerDetected: true,
    warnings: [
      'Dataset dibuat dari baris item struk yang dikenali OCR. Unit price dan diskon dibiarkan kosong bila sumber tidak menyediakan kolom terpisah.',
      'item_id adalah ID baris buatan DocOmni, bukan SKU. product_code tidak diisi tanpa kode produk eksplisit.',
      'Jumlah yang tidak terbaca tidak diasumsikan sebagai 1; semua baris tetap memerlukan pemeriksaan.',
      ...(Number.isFinite(Number(options.ocrConfidence)) && Number(options.ocrConfidence) < 75
        ? ['Confidence OCR di bawah 75; seluruh item ditandai low-confidence-review dan tidak boleh dipakai sebagai data final tanpa pemeriksaan.'] : []),
      ...(rows.length !== receiptItemsTable.rows.length
        ? ['Baris yang jelas merupakan metadata struk (misalnya No/Date/Telp) dikeluarkan dari daftar item; teks OCR mentah tetap tersedia di sourceInfo.'] : [])
    ]
  };
}

function toRetailSummaryTable(parsed, options = {}) {
  if (!parsed) return null;
  const payment = parsed.paymentSummary || parseRetailPaymentSummary(parsed.sourceText);
  const observed = payment.observed || [];
  if (!observed.length) return null;
  const receiptId = String(options.receiptId || 'receipt-unidentified');
  const metadata = parseReceiptMetadata(parsed.sourceText, options);
  const payments = payment.payments || [];
  const row = [
    receiptId, metadata.date, metadata.dateRaw, metadata.merchant, metadata.receiptNumber,
    payment.subtotal?.value ?? '', payment.total?.value ?? '',
    payment.tax?.value ?? '', payment.service?.value ?? '', payment.discount?.value ?? '',
    payments.map(item => item.label).join(' | '), payments.reduce((sum, item) => sum + (item.value || 0), 0) || '',
    payment.change?.value ?? '', payment.validation.checked ? (payment.validation.matches ? 'matched' : 'mismatch') : 'not-checked',
    JSON.stringify(observed), parsed.sourceText
  ];
  return {
    id: 'receipt-summary-retail', name: 'Receipt Summary',
    headers: ['receipt_id', 'date', 'date_raw', 'merchant', 'receipt_number', 'subtotal', 'total',
      'tax', 'service', 'discount', 'payment_method', 'payment_amount', 'change_amount', 'payment_validation', 'payment_evidence', 'source_text'],
    rows: [row], rowCount: 1, columnCount: 16,
    extractionMethod: 'ocr-receipt-payment-summary', confidence: null, reviewRequired: true, headerDetected: true,
    warnings: payment.warnings || []
  };
}

module.exports = { parseRetailReceipt, parseRetailPaymentSummary, toRetailTable, toRetailSummaryTable, toGenericReceiptItemDataset, clusterRows, parseReceiptAmount, numericValue };

