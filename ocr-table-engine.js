const NUMBER_TOKEN = /^[^\p{L}]*[-+]?\d[\d.,]*[^\p{L}]*$/u;

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function numericToken(item) {
  const text = cleanText(item?.text);
  if (!NUMBER_TOKEN.test(text)) return false;
  return /\d/.test(text);
}

function median(values) {
  const sorted = (values || []).filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function headerForRow(row, index) {
  const items = (row?.items || []).map((item, itemIndex) => ({
    ...item,
    _index: itemIndex,
    _text: cleanText(item.text).toLowerCase().replace(/[.:]/g, '')
  }));
  const nameIndex = items.findIndex((item, position) =>
    item._text === 'nama' && items[position + 1]?._text === 'barang'
  );
  let description = nameIndex >= 0 ? items[nameIndex] : items.find(item =>
    /^(description|item|product|particulars|details|uraian|deskripsi|barang|produk)$/.test(item._text)
  );
  const amount = items.find(item =>
    /^(amount|line total|extended|total amount|jumlah|total|nilai)$/.test(item._text)
  );
  const unitIndex = items.findIndex((item, position) => {
    const next = items.slice(position + 1, position + 3).map(value => value._text);
    return (item._text === 'unit' && next.includes('price')) ||
      (item._text === 'harga' && next.includes('satuan')) ||
      (item._text === 'price' && next.includes('each'));
  });
  const unit = unitIndex >= 0 ? items[unitIndex] : items.find(item =>
    /^(unit price|price each|unit cost|harga satuan|harga\/unit)$/.test(item._text)
  );
  const qty = items.find(item => /^(qty|quantity|kuantitas|kuantiti|jml|banyak|volume)$/.test(item._text));
  if (!description || !unit || !amount || !(description.x < unit.x && unit.x < amount.x)) return null;
  return {
    rowIndex: index,
    row,
    description,
    qty,
    unit,
    amount,
    width: Number(row.pageWidth) || 0
  };
}

function findHeader(rows) {
  const candidates = (rows || []).map(headerForRow).filter(Boolean);
  if (!candidates.length) return null;
  return candidates.sort((a, b) => {
    const score = (candidate) =>
      (candidate.qty ? 1 : 0) +
      (candidate.row.items?.length || 0) * 0.01;
    return score(b) - score(a);
  })[0];
}

function parseNumber(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const parenthesizedNegative = /^\s*\(.*\)\s*$/.test(raw);
  const leadingNegative = /^\s*-/.test(raw);
  let numeric = raw.replace(/[^\d,.]/g, '');
  if (!numeric || !/\d/.test(numeric)) return null;
  const commas = (numeric.match(/,/g) || []).length;
  const dots = (numeric.match(/\./g) || []).length;
  let normalized = numeric;
  if (commas && dots) {
    const decimalSeparator = numeric.lastIndexOf(',') > numeric.lastIndexOf('.') ? ',' : '.';
    const groupingSeparator = decimalSeparator === ',' ? '.' : ',';
    const decimalParts = numeric.split(decimalSeparator);
    if (decimalParts.length !== 2 || !/^\d{1,4}$/.test(decimalParts[1])) return null;
    const groups = decimalParts[0].split(groupingSeparator);
    if (groups.length > 1 && (!/^\d{1,3}$/.test(groups[0]) || groups.slice(1).some(group => !/^\d{3}$/.test(group)))) return null;
    if (groups.length === 1 && !/^\d+$/.test(groups[0])) return null;
    normalized = groups.join('') + '.' + decimalParts[1];
  } else {
    const separator = commas ? ',' : (dots ? '.' : null);
    if (separator) {
      const parts = numeric.split(separator);
      if (parts.some(part => !/^\d+$/.test(part))) return null;
      if (parts.length === 1) normalized = parts[0];
      else if (parts.length > 2) {
        if (!/^\d{1,3}$/.test(parts[0]) || parts.slice(1).some(part => !/^\d{3}$/.test(part))) return null;
        normalized = parts.join('');
      } else {
        const [integerPart, tail] = parts;
        if (tail.length === 1 || tail.length === 2 || (integerPart === '0' && tail.length <= 4)) normalized = integerPart + '.' + tail;
        else if (tail.length === 3 && integerPart.length >= 1 && integerPart.length <= 3) normalized = integerPart + tail;
        else return null;
      }
    }
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return null;
  return parenthesizedNegative || leadingNegative ? -Math.abs(parsed) : parsed;
}

function detectFinancialTable(rows, options = {}) {
  const pageWidth = Number(options.pageWidthPoints);
  const pageHeight = Number(options.pageHeightPoints);
  if (!(pageWidth > 0 && pageHeight > 0) || !Array.isArray(rows) || rows.length < 3) return null;

  const header = findHeader(rows);
  if (!header) return null;
  const descStart = Number(header.description.x);
  const unitStart = Number(header.unit.x);
  const amountStart = Number(header.amount.x);
  if (![descStart, unitStart, amountStart].every(Number.isFinite) ||
      !(descStart < unitStart && unitStart < amountStart)) return null;

  const possibleQtyWords = [];
  if (header.qty && Number.isFinite(Number(header.qty.x))) {
    possibleQtyWords.push(Number(header.qty.x) + Math.max(0, Number(header.qty.width) || 0) / 2);
  } else {
    const lowerBound = descStart + (unitStart - descStart) * 0.58;
    for (let index = header.rowIndex + 1; index < rows.length; index++) {
      const row = rows[index];
      const text = (row.items || []).map(item => item.text).join(' ');
      if (/\b(subtotal|grand total|gst|vat|tax|total due|payment)\b/i.test(text)) break;
      for (const item of row.items || []) {
        const center = Number(item.x) + Number(item.width || 0) / 2;
        if (Number(item.x) >= lowerBound && Number(item.x) < unitStart - 5 && numericToken(item)) {
          possibleQtyWords.push(center);
        }
      }
    }
  }
  const qtyCenter = median(possibleQtyWords);
  if (!Number.isFinite(qtyCenter)) return null;
  const qtyStart = header.qty
    ? Number(header.qty.x) - 4
    : qtyCenter - 12;
  if (!(descStart < qtyStart && qtyStart < unitStart && unitStart < amountStart)) return null;

  const dataRows = [];
  const consumedRowIndexes = [header.rowIndex];
  for (let index = header.rowIndex + 1; index < rows.length; index++) {
    const row = rows[index];
    const items = (row.items || []).slice().sort((a, b) => Number(a.x) - Number(b.x));
    if (!items.length) continue;
    const fullText = items.map(item => cleanText(item.text)).join(' ');
    if (/\b(subtotal|grand total|gst|vat|tax|total due|payment|bank transfer)\b/i.test(fullText)) break;

    const qtyZone = items.filter(item => {
      const center = Number(item.x) + Number(item.width || 0) / 2;
      return Math.abs(center - qtyCenter) <= Math.max(24, Number(item.width || 0));
    }).filter(numericToken);
    const priceZone = items.filter(item =>
      Number(item.x) >= unitStart - 7 &&
      Number(item.x) < amountStart - 5 &&
      numericToken(item)
    );
    const amountZone = items.filter(item =>
      Number(item.x) >= amountStart - 7 && numericToken(item)
    );
    const qtyWord = qtyZone.sort((a, b) =>
      Math.abs((Number(a.x) + Number(a.width || 0) / 2) - qtyCenter) -
      Math.abs((Number(b.x) + Number(b.width || 0) / 2) - qtyCenter)
    )[0] || null;
    const unitWord = priceZone.sort((a, b) =>
      Number(b.confidence || 0) - Number(a.confidence || 0)
    )[0] || null;
    const amountWord = amountZone.sort((a, b) =>
      Number(b.confidence || 0) - Number(a.confidence || 0)
    )[0] || null;
    const descWords = items.filter(item =>
      Number(item.x) >= descStart - 14 &&
      Number(item.x) < qtyCenter - 10 &&
      /[\p{L}\p{N}]/u.test(String(item.text || ''))
    );
    const description = descWords.map(item => cleanText(item.text)).join(' ').trim();
    if (!description || !unitWord || !amountWord) continue;

    dataRows.push({
      sourceRowIndex: index,
      y: Number(row.y),
      size: Number(row.size) || 9,
      description,
      qty: qtyWord ? cleanText(qtyWord.text) : '',
      unitPrice: cleanText(unitWord.text),
      amount: cleanText(amountWord.text),
      // Some scans lose the quantity glyph in full-page OCR. Keep a position-only
      // crop target at the repeated quantity column so the cell can be reread locally.
      words: {
        qty: qtyWord || { x: qtyCenter - 5, width: 10, text: '', confidence: 0 },
        unitPrice: unitWord,
        amount: amountWord
      }
    });
    consumedRowIndexes.push(index);
    if (dataRows.length >= Math.max(1, Math.min(24, Number(options.maxRows) || 24))) break;
  }
  if (dataRows.length < 2) return null;
  // OCR can split a short word in the description cell into a nearby physical row.
  // Consume only adjacent fragments inside the description column; the line crop rereads them.
  for (const dataRow of dataRows) {
    for (let index = header.rowIndex + 1; index < rows.length; index++) {
      if (consumedRowIndexes.includes(index)) continue;
      const candidate = rows[index];
      if (Math.abs(Number(candidate.y) - dataRow.y) > 8) continue;
      const hasDescriptionFragment = (candidate.items || []).some(item =>
        Number(item.x) >= descStart - 14 && Number(item.x) < qtyCenter - 10 && /[\p{L}]{2}/u.test(String(item.text || ''))
      );
      if (hasDescriptionFragment) consumedRowIndexes.push(index);
    }
  }
  consumedRowIndexes.sort((a, b) => a - b);

  const anchors = [
    descStart,
    qtyStart,
    unitStart,
    amountStart
  ];
  if (anchors.some((value, index) => index && value <= anchors[index - 1])) return null;
  const tableRows = [
    ['Description', 'Qty', 'Unit price', 'Amount'],
    ...dataRows.map(row => [row.description, row.qty, row.unitPrice, row.amount])
  ];
  const lastRow = dataRows[dataRows.length - 1];
  const right = Math.min(pageWidth - 12, Math.max(
    amountStart + 42,
    ...dataRows.map(row => Number(row.words.amount.x) + Number(row.words.amount.width || 0) + 8)
  ));
  return {
    block: {
      type: 'table',
      source: 'ocr-header-columns',
      x: descStart,
      right,
      y: Number(header.row.y),
      lastY: Number(lastRow.y),
      size: Number(header.row.size) || 9,
      anchors,
      rows: tableRows
    },
    headerRowIndex: header.rowIndex,
    consumedRowIndexes,
    dataRows,
    pageWidthPoints: pageWidth,
    pageHeightPoints: pageHeight,
    diagnostics: {
      headerDetected: true,
      explicitQuantityHeader: Boolean(header.qty),
      dataRowCount: dataRows.length,
      columnStarts: { description: descStart, qty: qtyStart, unitPrice: unitStart, amount: amountStart },
      consumedRowIndexes
    }
  };
}

function buildDescriptionCropTargets(table, imageDimensions, options = {}) {
  if (!table || !Array.isArray(table.dataRows) || !imageDimensions) return [];
  const pageWidth = Number(table.pageWidthPoints), pageHeight = Number(table.pageHeightPoints);
  const imageWidth = Number(imageDimensions.width), imageHeight = Number(imageDimensions.height);
  if (![pageWidth, pageHeight, imageWidth, imageHeight].every(value => value > 0)) return [];
  const left = Math.max(0, Number(table.block.x) - 3);
  const right = Number(table.diagnostics.columnStarts.qty) + 2;
  const width = right - left;
  if (!(width >= 40)) return [];
  const heightPoints = Math.max(16, Math.min(24, Number(options.heightPoints) || 20));
  return table.dataRows.slice(0, 8).map((row, rowIndex) => ({
    rowIndex, original: row.description, sourceRowIndex: row.sourceRowIndex,
    rectangle: {
      left: Math.max(0, Math.round(left / pageWidth * imageWidth)),
      top: Math.max(0, Math.round((pageHeight - row.y - heightPoints / 2) / pageHeight * imageHeight)),
      width: Math.max(1, Math.round(width / pageWidth * imageWidth)),
      height: Math.max(1, Math.round(heightPoints / pageHeight * imageHeight))
    },
    scale: Math.max(2, Math.min(5, Number(options.scale) || 3))
  }));
}

function applyDescriptionCropResults(table, targets, results, options = {}) {
  const minimumConfidence = Math.max(60, Number(options.minimumConfidence) || 75);
  const minimumOverlap = Math.max(0.5, Math.min(0.95, Number(options.minimumOverlap) || 0.68));
  const diagnostics = { acceptedCount: 0, rejectedCount: 0, rows: [] };
  const words = value => String(value || '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  for (let index = 0; index < (targets || []).length; index++) {
    const target = targets[index], result = results?.[index] || {};
    const sourceWords = words(target.original);
    const sourceSet = new Set(sourceWords);
    const candidate = cleanText(result.text).split(/\s+/).filter(part => {
      const tokens = words(part);
      return tokens.length > 0 && tokens.every(word => word.length > 1 || sourceSet.has(word));
    }).join(' ');
    const candidateWords = words(candidate);
    const shared = candidateWords.filter(word => sourceSet.has(word)).length;
    const overlap = shared / Math.max(1, Math.max(sourceSet.size, new Set(candidateWords).size));
    const confidence = Number(result.confidence) || 0;
    const accepted = candidate.length >= 4 && confidence >= minimumConfidence && overlap >= minimumOverlap;
    if (accepted && table.dataRows[target.rowIndex]) {
      table.dataRows[target.rowIndex].description = candidate;
      table.block.rows[target.rowIndex + 1][0] = candidate;
      diagnostics.acceptedCount++;
    } else diagnostics.rejectedCount++;
    diagnostics.rows.push({ rowIndex: target.rowIndex + 1, original: target.original, refined: candidate, confidence, overlap: Number(overlap.toFixed(3)), accepted, reviewRequired: !accepted });
  }
  diagnostics.reviewRequiredCount = diagnostics.rejectedCount;
  return diagnostics;
}
function buildNumericCropTargets(table, imageDimensions, options = {}) {
  if (!table || !Array.isArray(table.dataRows) || !imageDimensions) return [];
  const pageWidth = Number(table.pageWidthPoints);
  const pageHeight = Number(table.pageHeightPoints);
  const imageWidth = Number(imageDimensions.width);
  const imageHeight = Number(imageDimensions.height);
  if (![pageWidth, pageHeight, imageWidth, imageHeight].every(value => value > 0)) return [];
  const targets = [];
  const scale = Math.max(2, Math.min(6, Number(options.scale) || 4));
  const heightPoints = Math.max(16, Math.min(24, Number(options.heightPoints) || 20));

  for (let rowIndex = 0; rowIndex < Math.min(8, table.dataRows.length); rowIndex++) {
    const row = table.dataRows[rowIndex];
    for (const key of ['qty', 'unitPrice', 'amount']) {
      const word = row.words[key];
      if (!word) continue;
      const wordX = Number(word.x);
      const wordWidth = Number(word.width);
      if (!Number.isFinite(wordX) || !(wordWidth > 0)) continue;
      const rawText = cleanText(word.text);
      const hasLeadingGlyph = /^[^\d]/.test(rawText);
      const leftPoints = key === 'qty'
        ? Math.max(0, wordX - 4)
        : wordX + (hasLeadingGlyph ? Math.min(5, wordWidth * 0.16) : 0);
      const widthPoints = key === 'qty'
        ? Math.max(22, wordWidth + 9)
        : Math.max(28, wordWidth + 6);
      const topPoints = Math.max(0, pageHeight - Number(row.y) - heightPoints / 2);
      const rect = {
        left: Math.max(0, Math.round(leftPoints / pageWidth * imageWidth)),
        top: Math.max(0, Math.round(topPoints / pageHeight * imageHeight)),
        width: Math.max(1, Math.round(widthPoints / pageWidth * imageWidth)),
        height: Math.max(1, Math.round(heightPoints / pageHeight * imageHeight))
      };
      if (rect.left + rect.width > imageWidth) rect.width = imageWidth - rect.left;
      if (rect.top + rect.height > imageHeight) rect.height = imageHeight - rect.top;
      if (rect.width <= 0 || rect.height <= 0) continue;
      targets.push({
        rowIndex,
        key,
        original: row[key],
        rectangle: rect,
        scale,
        sourceRowIndex: row.sourceRowIndex,
        description: row.description
      });
    }
  }
  return targets;
}

function applyNumericCropResults(table, targets, results, options = {}) {
  const output = {
    acceptedCount: 0,
    rejectedCount: 0,
    arithmeticValidatedRows: 0,
    rows: [],
    cells: []
  };
  if (!table || !Array.isArray(results)) return output;
  const byRow = new Map();
  for (let index = 0; index < targets.length; index++) {
    const target = targets[index];
    const result = results[index] || {};
    let row = byRow.get(target.rowIndex);
    if (!row) byRow.set(target.rowIndex, row = {});
    row[target.key] = {
      target,
      text: String(result.text || '').replace(/[^\d,.-]/g, '').trim(),
      confidence: Number(result.confidence) || 0
    };
  }

  for (const [rowIndex, cells] of byRow) {
    const source = table.dataRows[rowIndex];
    if (!source) continue;
    const qty = parseNumber(cells.qty?.text);
    const price = parseNumber(cells.unitPrice?.text);
    const amount = parseNumber(cells.amount?.text);
    const allNumeric = [qty, price, amount].every(Number.isFinite);
    const arithmeticValid = allNumeric &&
      Math.abs(qty * price - amount) <= Math.max(0.02, Math.abs(amount) * 0.00001);
    if (arithmeticValid) output.arithmeticValidatedRows++;

    for (const key of ['qty', 'unitPrice', 'amount']) {
      const cell = cells[key];
      if (!cell) continue;
      const validSyntax = /^\d[\d,]*(?:\.\d{1,4})?$/.test(cell.text);
      const confidenceAccepted = cell.confidence >= Math.max(55, Number(options.minimumConfidence) || 65);
      const accepted = validSyntax && (confidenceAccepted || arithmeticValid);
      const original = source[key];
      if (accepted) {
        source[key] = cell.text;
        output.acceptedCount++;
      } else {
        output.rejectedCount++;
      }
      output.cells.push({
        rowIndex: rowIndex + 1,
        description: source.description,
        field: key,
        original,
        refined: cell.text,
        confidence: cell.confidence,
        accepted,
        arithmeticValidated: arithmeticValid,
        reviewRequired: !accepted
      });
    }
    output.rows.push({
      rowIndex: rowIndex + 1,
      description: source.description,
      arithmeticValidated: arithmeticValid
    });
  }

  const blockRows = table.block.rows;
  for (let index = 0; index < table.dataRows.length; index++) {
    const row = table.dataRows[index];
    blockRows[index + 1] = [row.description, row.qty, row.unitPrice, row.amount];
  }
  output.reviewRequiredCount = output.rejectedCount;
  return output;
}

module.exports = {
  detectFinancialTable,
  buildDescriptionCropTargets,
  applyDescriptionCropResults,
  buildNumericCropTargets,
  applyNumericCropResults,
  parseNumber
};
