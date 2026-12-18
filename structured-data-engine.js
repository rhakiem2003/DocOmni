const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const ExcelJS = require('exceljs');
const mammoth = require('mammoth');
const AdmZip = require('adm-zip');
const { recognizeImage } = require('./ocr-engine');
const { imageSize } = require('image-size');
const { extractDocumentText } = require('./document-engine');
const { analyzeReceipt, detectReceiptTablesFromText: detectReceiptTables } = require('./receipt-understanding');
const { parseRetailReceipt, toRetailTable, toRetailSummaryTable, toGenericReceiptItemDataset } = require('./retail-receipt-parser');
const { classifyDocumentType } = require('./document-classifier');
const { parseNumber: parseOcrNumber } = require('./ocr-table-engine');

const SUPPORTED_DATA_INPUTS = new Set(['.pdf', '.docx', '.xlsx', '.xlsm', '.pptx', '.csv', '.tsv', '.txt', '.md', '.png', '.jpg', '.jpeg', '.webp']);

function classifyImageSource(buffer, extension) {
  try {
    const dimensions = imageSize(buffer);
    const width = Number(dimensions.width) || 0;
    const height = Number(dimensions.height) || 0;
    const ratio = width / Math.max(1, height);
    const pixels = width * height;
    const png = extension === '.png' || dimensions.type === 'png';
    // Only desktop landscape geometries are auto-promoted to Fast. Portrait PNGs
    // can be scanned receipts/documents, so keep them on the safer Deep path.
    const screenGeometry = (ratio >= 1.55 && ratio <= 1.95) || (ratio >= 1.98 && ratio <= 2.12);
    const likelyScreenshot = png && screenGeometry && Math.min(width, height) >= 900 && pixels >= 1500000;
    return {
      classification: likelyScreenshot ? 'screenshot-like' : 'photo-or-scan-or-unknown',
      confidence: likelyScreenshot ? 0.9 : 0.35,
      width, height, format: dimensions.type || extension.slice(1),
      reason: likelyScreenshot
        ? 'PNG beresolusi tinggi dengan rasio layar umum; dipilih Tesseract Fast.'
        : 'Ciri screenshot tidak cukup kuat; gunakan Deep OCR agar foto/scan tidak salah diarahkan.'
    };
  } catch (error) {
    return { classification: 'unknown', confidence: 0, reason: 'Metadata gambar tidak dapat dibaca; fallback ke Deep OCR.' };
  }
}

function stringifyCell(value) {
  if (value == null) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) return value.richText.map(part => part.text || '').join('');
    if (value.text != null) return String(value.text);
    if (value.result != null) return String(value.result);
    if (value.hyperlink) return String(value.text || value.hyperlink);
    if (value.formula) return value.result == null ? '=' + value.formula : String(value.result);
    return JSON.stringify(value);
  }
  return String(value);
}

function isBlankRow(row) {
  return !row.some(value => String(value == null ? '' : value).trim() !== '');
}

const NUMERIC_COLUMN_HEADER = /\b(?:amount|amt|qty|quantity|price|harga|nilai|nominal|saldo|balance|debit|credit|jumlah|total|aktiva|passiva|pasiva|hutang|utang|modal|laba|pendapatan|biaya|tax|pajak|revenue|expense|cost|profit)\b|\b(?:19|20)\d{2}\b/i;
const IDENTIFIER_COLUMN_HEADER = /\b(?:id|kode|code|invoice|faktur|no|nomor|tanggal|date|phone|telp|telephone|postal|zip|rekening|account|akun|npwp|sku|barcode|serial|reference|ref)\b/i;

function sanitizeOcrNumericCell(value, options = {}) {
  const original = String(value == null ? '' : value).trim();
  const source = original
    .replace(/^(?:Rp\.?|IDR|USD|EUR|SGD|AUD|MYR|JPY|CNY)\s*/i, '')
    .replace(/^\p{Sc}\s*/u, '')
    .replace(/\s*(?:IDR|USD|EUR|SGD|AUD|MYR|JPY|CNY)$/i, '')
    .replace(/\s*\p{Sc}$/u, '');
  const isPlainNumeric = token => /^(?:-?\d[\d.,]*|\(\d[\d.,]*\))$/.test(token);
  const isGlyphToken = token => /^[SOle0-9.,()\-]+$/.test(token) && !/^\d+(?:[.,]\d+)?e[+-]?\d+$/i.test(token);
  const tokens = source.split(/\s+/).filter(Boolean);
  // OCR digit repair (S->5, O->0, l->1, e->3) is only safe on tokens made of
  // glyph-ambiguous characters and digits. Inside a confirmed numeric column a
  // label prefix may precede them ("AMOUNT S.000", "80 000"). Ordinary words
  // such as "Sale" and scientific notation such as "1e3" must stay text and be
  // flagged for review instead of being silently converted into a number.
  const numericTokens = tokens.filter(token => isPlainNumeric(token) || isGlyphToken(token));
  const candidate = options.numericColumn === true
    ? numericTokens.join('')
    : (tokens.length === 1 && numericTokens.length === 1 ? numericTokens[0] : '');
  if (!candidate) {
    return { original, text: original, number: null, changed: false };
  }
  const sanitized = numericTokens.every(isPlainNumeric)
    ? candidate
    : candidate.replace(/S/g, '5').replace(/O/g, '0').replace(/l/g, '1').replace(/e/g, '3').replace(/[^0-9.,()\-]/g, '');
  const validShape = /^(?:-?\d[\d.,]*|\(\d[\d.,]*\))$/.test(sanitized);
  const number = validShape ? parseOcrNumber(sanitized) : null;
  return {
    original,
    text: number == null ? original : sanitized,
    number: Number.isFinite(number) ? number : null,
    changed: number != null && sanitized !== original
  };
}
function inferNumericColumns(headers, rows) {
  const width = Math.max(headers?.length || 0, ...((rows || []).map(row => row?.length || 0)), 0);
  const columns = [];
  for (let columnIndex = 0; columnIndex < width; columnIndex += 1) {
    const header = String(headers?.[columnIndex] || '').trim();
    if (IDENTIFIER_COLUMN_HEADER.test(header)) continue;
    const values = (rows || []).map(row => row?.[columnIndex]).filter(value => value != null && String(value).trim() !== '');
    if (!values.length) continue;
    const parsed = values.map(value => sanitizeOcrNumericCell(value));
    const validCount = parsed.filter(value => value.number != null).length;
    if (!validCount) continue;
    const ratio = validCount / values.length;
    const explicitNumericHeader = NUMERIC_COLUMN_HEADER.test(header);
    const allLeadingZeroCodes = values.every(value => /^0\d+$/.test(String(value).trim()));
    const longDigitIdentifiers = values.every(value => /^\d{12,}$/.test(String(value).trim()));
    if (allLeadingZeroCodes && !explicitNumericHeader) continue;
    if (longDigitIdentifiers && !explicitNumericHeader) continue;
    if (ratio >= (explicitNumericHeader ? 0.5 : 0.8)) columns.push(columnIndex);
  }
  return columns;
}

function normalizeNumericColumns(headers, sourceRows) {
  const rows = (sourceRows || []).map(row => [...row]);
  const numericColumns = inferNumericColumns(headers, rows);
  const reviewCells = [];
  const corrections = [];
  for (const columnIndex of numericColumns) {
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const raw = rows[rowIndex][columnIndex];
      if (raw == null || String(raw).trim() === '') continue;
      const normalized = sanitizeOcrNumericCell(raw, { numericColumn: true });
      if (normalized.number == null) {
        rows[rowIndex][columnIndex] = normalized.text;
        reviewCells.push({ type: 'numeric-normalization', rowIndex, columnIndex, header: String(headers?.[columnIndex] || ''), value: normalized.text, sourceValue: normalized.original, reason: 'Kolom ini terdeteksi sebagai angka, tetapi nilainya tidak dapat diparse dengan aman.' });
      } else {
        rows[rowIndex][columnIndex] = normalized.number;
        if (normalized.changed && corrections.length < 500) corrections.push({ rowIndex, columnIndex, header: String(headers?.[columnIndex] || ''), sourceValue: normalized.original, normalizedText: normalized.text, numericValue: normalized.number });
      }
    }
  }
  return { rows, numericColumns, reviewCells, corrections };
}

function normalizeFinancialLabel(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const FINANCIAL_METRIC_ALIASES = {
  totalAssets: ['total aktiva', 'total assets'],
  totalPassiva: ['total passiva', 'total pasiva', 'total liabilities and equity'],
  currentYearEarnings: ['laba tahun berjalan', 'profit for current year'],
  afterTaxProfit: ['laba setelah pajak', 'profit after tax', 'net profit after tax'],
  grossProfit: ['laba kotor', 'gross profit'],
  revenue: ['total pendapatan gross angkutan', 'total pendapatan', 'gross revenue', 'revenue', 'pendapatan'],
  directCosts: ['total biaya langsung', 'biaya langsung', 'direct costs']
};

function findFinancialMetricRow(tables, metric) {
  const aliases = FINANCIAL_METRIC_ALIASES[metric] || [];
  const candidates = [];
  for (const table of tables || []) {
    for (let rowIndex = 0; rowIndex < (table.rows || []).length; rowIndex += 1) {
      const label = normalizeFinancialLabel(table.rows[rowIndex]?.[0]);
      if (!label) continue;
      let aliasScore = 0;
      aliases.forEach((aliasValue, index) => {
        const alias = normalizeFinancialLabel(aliasValue);
        if (label === alias) aliasScore = Math.max(aliasScore, 100 + alias.length - index);
        else if (label.endsWith(' ' + alias)) aliasScore = Math.max(aliasScore, 70 + alias.length - index);
      });
      if (!aliasScore) continue;
      const tableName = normalizeFinancialLabel(table.name);
      const preferred = metric === 'totalAssets' || metric === 'totalPassiva' || metric === 'currentYearEarnings'
        ? tableName.includes('neraca') : tableName.includes('laba rugi');
      candidates.push({ table, rowIndex, row: table.rows[rowIndex], label: table.rows[rowIndex]?.[0], score: aliasScore + (preferred ? 8 : 0) });
    }
  }
  return candidates.sort((a, b) => b.score - a.score)[0] || null;
}

function metricPeriodValues(metricRow) {
  const output = new Map();
  if (!metricRow) return output;
  const headers = metricRow.table.headers || [];
  for (let columnIndex = 1; columnIndex < Math.min(headers.length, metricRow.row.length); columnIndex += 1) {
    const header = String(headers[columnIndex] || '');
    const year = header.match(/\b(?:19|20)\d{2}\b/);
    const key = year ? year[0] : 'column:' + columnIndex;
    const normalized = sanitizeOcrNumericCell(metricRow.row[columnIndex], { numericColumn: true });
    output.set(key, { columnIndex, value: normalized.number });
  }
  return output;
}

function validateFinancialStatementTables(tables) {
  const sourceTables = Array.isArray(tables) ? tables : [];
  for (const table of sourceTables) {
    table.reviewCells = (table.reviewCells || []).filter(item => item.type !== 'financial-validation');
    table.warnings = (table.warnings || []).filter(item => !String(item).startsWith('Validasi aritmatika '));
    table.reviewRequired = Boolean(table.baseReviewRequired || table.reviewCells.length || table.warnings.length);
  }
  const metrics = {
    assets: findFinancialMetricRow(sourceTables, 'totalAssets'),
    passiva: findFinancialMetricRow(sourceTables, 'totalPassiva'),
    afterTax: findFinancialMetricRow(sourceTables, 'afterTaxProfit'),
    currentYear: findFinancialMetricRow(sourceTables, 'currentYearEarnings'),
    grossProfit: findFinancialMetricRow(sourceTables, 'grossProfit'),
    revenue: findFinancialMetricRow(sourceTables, 'revenue'),
    directCosts: findFinancialMetricRow(sourceTables, 'directCosts')
  };
  const definitions = [
    { id: 'assets-equal-passiva', label: 'Total Aktiva = Total Passiva', operands: ['assets', 'passiva'], calculate: values => values[0] - values[1] },
    { id: 'after-tax-equal-current-year', label: 'Laba Setelah Pajak = Laba tahun berjalan', operands: ['afterTax', 'currentYear'], calculate: values => values[0] - values[1] },
    { id: 'gross-profit-equation', label: 'Laba Kotor = Pendapatan - Biaya Langsung', operands: ['grossProfit', 'revenue', 'directCosts'], calculate: values => values[0] - (values[1] - values[2]) }
  ];
  const checks = []; const warnings = [];
  for (const definition of definitions) {
    const rows = definition.operands.map(key => metrics[key]);
    if (rows.some(row => !row)) continue;
    const periodMaps = rows.map(metricPeriodValues);
    const commonPeriods = [...periodMaps[0].keys()].filter(key => periodMaps.every(map => map.has(key)));
    for (const period of commonPeriods) {
      const values = periodMaps.map(map => map.get(period).value);
      if (!values.every(Number.isFinite)) {
        const reason = definition.label + ' belum dapat diverifikasi untuk periode ' + period + ' karena satu atau lebih nilai sumber tidak tersedia atau bukan angka.';
        checks.push({ id: definition.id, label: definition.label, period, status: 'not-checkable', values, reason });
        rows.forEach((metricRow, index) => {
          if (Number.isFinite(values[index])) return;
          const periodCell = periodMaps[index].get(period);
          const review = { type: 'financial-validation', checkId: definition.id, status: 'not-checkable', rowIndex: metricRow.rowIndex, columnIndex: periodCell.columnIndex, header: metricRow.table.headers?.[periodCell.columnIndex] || period, label: String(metricRow.label || ''), value: metricRow.row[periodCell.columnIndex], reason };
          const duplicate = metricRow.table.reviewCells.some(item => item.type === review.type && item.checkId === review.checkId && item.rowIndex === review.rowIndex && item.columnIndex === review.columnIndex);
          if (!duplicate) metricRow.table.reviewCells.push(review);
          metricRow.table.reviewRequired = true;
          const warning = 'Validasi aritmatika ' + definition.label + ' belum dapat diverifikasi pada periode ' + period + '; sel sumber yang tidak terbaca ditandai perlu review.';
          if (!metricRow.table.warnings.includes(warning)) metricRow.table.warnings.push(warning);
        });
        warnings.push(reason);
        continue;
      }
      const difference = Number(definition.calculate(values).toFixed(6));
      const tolerance = Math.max(1, Math.max(...values.map(Math.abs)) * 0.000001);
      const passed = Math.abs(difference) <= tolerance;
      checks.push({ id: definition.id, label: definition.label, period, status: passed ? 'passed' : 'review', values, difference, tolerance });
      if (passed) continue;
      const reason = definition.label + ' tidak cocok untuk periode ' + period + ' (selisih ' + difference + '). Periksa angka sumber sebelum digunakan.';
      rows.forEach((metricRow, index) => {
        const periodCell = periodMaps[index].get(period);
        const review = { type: 'financial-validation', checkId: definition.id, rowIndex: metricRow.rowIndex, columnIndex: periodCell.columnIndex, header: metricRow.table.headers?.[periodCell.columnIndex] || period, label: String(metricRow.label || ''), value: values[index], difference, reason };
        const duplicate = metricRow.table.reviewCells.some(item => item.type === review.type && item.checkId === review.checkId && item.rowIndex === review.rowIndex && item.columnIndex === review.columnIndex);
        if (!duplicate) metricRow.table.reviewCells.push(review);
        metricRow.table.reviewRequired = true;
      });
      const warning = 'Validasi aritmatika ' + definition.label + ' gagal pada periode ' + period + '; sel terkait ditandai perlu review.';
      warnings.push(warning);
      rows.forEach(metricRow => { if (!metricRow.table.warnings.includes(warning)) metricRow.table.warnings.push(warning); });
    }
  }
  const reviewRequiredCount = sourceTables.reduce((sum, table) => sum + table.reviewCells.filter(item => item.type === 'financial-validation').length, 0);
  return { applicable: checks.length > 0, status: checks.some(item => item.status === 'review' || item.status === 'not-checkable') ? 'review' : (checks.some(item => item.status === 'passed') ? 'passed' : 'not-checkable'), checks, warnings, reviewRequiredCount };
}

function looksNumeric(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return true;
  return /^[-+]?[\d.,]+%?$/.test(text) || /^\d{4}-\d{2}-\d{2}/.test(text);
}

function buildDatasetTable(name, rawRows, metadata = {}) {
  let rows = (rawRows || []).map(row => (Array.isArray(row) ? row : [row]).map(stringifyCell));
  rows = rows.filter(row => !isBlankRow(row));
  if (!rows.length) return null;
  const width = Math.max(1, ...rows.map(row => row.length));
  rows = rows.map(row => {
    const copy = row.slice(0, width);
    while (copy.length < width) copy.push('');
    return copy;
  });

  const firstRow = rows[0];
  const filled = firstRow.filter(value => value.trim() !== '');
  const nonNumeric = filled.filter(value => !looksNumeric(value));
  const headerDetected = metadata.headerDetected != null
    ? metadata.headerDetected
    : filled.length >= 2 && nonNumeric.length / filled.length >= 0.5;
  const headers = Array.from({ length: width }, (_, index) => {
    const candidate = headerDetected ? String(firstRow[index] || '').trim() : '';
    return candidate || ('Column ' + (index + 1));
  });

  const seen = new Map();
  const uniqueHeaders = headers.map(header => {
    const key = header.toLowerCase();
    const count = (seen.get(key) || 0) + 1;
    seen.set(key, count);
    return count === 1 ? header : header + ' (' + count + ')';
  });
  const dataRows = headerDetected ? rows.slice(1) : rows;
  const sourceRows = dataRows.map(row => row.slice(0, width));
  const numericNormalization = normalizeNumericColumns(uniqueHeaders, sourceRows);
  const normalizedRows = numericNormalization.rows;
  const warnings = [...(metadata.warnings || [])];
  if (numericNormalization.reviewCells.length) warnings.push(numericNormalization.reviewCells.length + ' sel di kolom angka belum dapat dinormalisasi dan perlu ditinjau.');
  if (!headerDetected) warnings.push('Header kolom tidak terdeteksi dengan yakin; nama Column 1, Column 2, dan seterusnya dibuat sementara.');
  if (!normalizedRows.length) warnings.push('Tabel hanya berisi header atau tidak memiliki baris data.');

  return {
    id: metadata.id || ('table-' + (metadata.index || 1)),
    name: name || ('Table ' + (metadata.index || 1)),
    headers: uniqueHeaders,
    rows: normalizedRows,
    numericColumns: numericNormalization.numericColumns,
    numericNormalization: { corrections: numericNormalization.corrections, reviewRequiredCount: numericNormalization.reviewCells.length },
    reviewCells: numericNormalization.reviewCells,
    rowCount: normalizedRows.length,
    columnCount: uniqueHeaders.length,
    extractionMethod: metadata.extractionMethod || 'table-parser',
    confidence: metadata.confidence == null ? null : metadata.confidence,
    baseReviewRequired: Boolean(metadata.reviewRequired) || warnings.length > 0 || numericNormalization.reviewCells.length > 0,
    reviewRequired: Boolean(metadata.reviewRequired) || warnings.length > 0 || numericNormalization.reviewCells.length > 0,
    headerDetected,
    source: metadata.source || null,
    warnings
  };
}

function parseCsvText(input, forcedDelimiter) {
  const text = String(input || '').replace(/^\uFEFF/, '');
  const candidates = forcedDelimiter ? [forcedDelimiter] : [',', ';', '\t', '|'];
  let delimiter = candidates[0];
  if (!forcedDelimiter) {
    const sample = text.split(/\r?\n/).filter(line => line.trim()).slice(0, 8);
    let bestScore = -1;
    for (const candidate of candidates) {
      const counts = sample.map(line => {
        let count = 0;
        let quoted = false;
        for (let index = 0; index < line.length; index++) {
          if (line[index] === '"') {
            if (quoted && line[index + 1] === '"') index++;
            else quoted = !quoted;
          } else if (line[index] === candidate && !quoted) count++;
        }
        return count;
      });
      const positive = counts.filter(count => count > 0);
      const consistency = positive.length ? positive.length / Math.max(1, counts.length) : 0;
      const score = (positive.reduce((sum, count) => sum + count, 0) / Math.max(1, counts.length)) * consistency;
      if (score > bestScore) { bestScore = score; delimiter = candidate; }
    }
  }

  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { cell += '"'; index++; }
      else quoted = !quoted;
    } else if (char === delimiter && !quoted) {
      row.push(cell); cell = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[index + 1] === '\n') index++;
      row.push(cell);
      if (!isBlankRow(row)) rows.push(row);
      row = []; cell = '';
    } else cell += char;
  }
  row.push(cell);
  if (!isBlankRow(row)) rows.push(row);
  return { rows, delimiter };
}

function splitVisualRow(line) {
  const value = String(line || '').trim();
  if (!value) return null;
  if (value.includes('\t')) return value.split('\t').map(cell => cell.trim());
  if (value.includes('|')) {
    const cells = value.replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
    if (cells.every(cell => /^:?-{3,}:?$/.test(cell))) return null;
    return cells;
  }
  if (/\s{2,}/.test(value)) return value.split(/\s{2,}/).map(cell => cell.trim());
  return null;
}

function detectTablesFromText(text, sourceType) {
  const blocks = [];
  let current = [];
  let startLine = 0;
  const flush = () => {
    if (current.length >= 2 && Math.min(...current.map(row => row.length)) >= 2) {
      const width = Math.max(...current.map(row => row.length));
      blocks.push({
        rows: current.map(row => {
          const copy = row.slice(0, width);
          while (copy.length < width) copy.push('');
          return copy;
        }),
        lineStart: startLine
      });
    }
    current = [];
  };

  String(text || '').split(/\r?\n/).forEach((line, index) => {
    if (line.includes('|') && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)) return;
    const parsed = splitVisualRow(line);
    if (!parsed || parsed.length < 2) { flush(); return; }
    if (!current.length) startLine = index + 1;
    current.push(parsed);
  });
  flush();

  return blocks.map((block, index) => buildDatasetTable('Table ' + (index + 1), block.rows, {
    index: index + 1,
    extractionMethod: sourceType === 'pdf' ? 'pdf-text-position' : 'delimited-text',
    confidence: null,
    reviewRequired: true,
    source: { lineStart: block.lineStart },
    warnings: [sourceType === 'pdf'
      ? 'Tabel direkonstruksi dari posisi teks PDF; periksa kembali pemisahan kolom dan baris.'
      : 'Tabel dikenali dari pemisah teks; periksa kembali header dan batas kolom.']
  })).filter(Boolean);
}

function extractWordTablesFromHtml(html) {
  const tables = [];
  const tableMatches = String(html || '').match(/<table\b[\s\S]*?<\/table>/gi) || [];
  for (const tableHtml of tableMatches) {
    const rows = [];
    const rowMatches = tableHtml.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
    for (const rowHtml of rowMatches) {
      const cells = [];
      const cellMatches = rowHtml.match(/<(?:td|th)\b[\s\S]*?<\/(?:td|th)>/gi) || [];
      for (const cellHtml of cellMatches) {
        const text = cellHtml.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p\s*>/gi, '\n')
          .replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'").trim();
        cells.push(text);
      }
      if (cells.length) rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }
  return tables;
}

function extractPptxTables(buffer) {
  const zip = new AdmZip(buffer);
  const slideFiles = zip.getEntries()
    .filter(entry => /^ppt\/slides\/slide\d+\.xml$/i.test(entry.entryName))
    .sort((a, b) => Number(a.entryName.match(/slide(\d+)/i)[1]) - Number(b.entryName.match(/slide(\d+)/i)[1]));
  const tables = [];
  for (let slideIndex = 0; slideIndex < slideFiles.length; slideIndex++) {
    const xml = slideFiles[slideIndex].getData().toString('utf8');
    const tableMatches = xml.match(/<a:tbl\b[\s\S]*?<\/a:tbl>/g) || [];
    for (const tableXml of tableMatches) {
      const rows = [];
      const rowMatches = tableXml.match(/<a:tr\b[\s\S]*?<\/a:tr>/g) || [];
      for (const rowXml of rowMatches) {
        const cells = [];
        const cellMatches = rowXml.match(/<a:tc\b[\s\S]*?<\/a:tc>/g) || [];
        for (const cellXml of cellMatches) {
          const chunks = [...cellXml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(match => match[1]);
          cells.push(chunks.join('').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim());
        }
        if (cells.length) rows.push(cells);
      }
      if (rows.length) tables.push({ rows, slide: slideIndex + 1 });
    }
  }
  return tables;
}

function parseOcrTsv(tsv) {
  const words = [];
  const lines = String(tsv || '').split(/\r?\n/);
  for (let index = 1; index < lines.length; index++) {
    const parts = lines[index].split('\t');
    if (parts.length < 12 || Number(parts[0]) !== 5) continue;
    const word = (parts[11] || '').trim();
    if (!word) continue;
    const left = Number(parts[6]), top = Number(parts[7]);
    const width = Number(parts[8]), height = Number(parts[9]), confidence = Number(parts[10]);
    if (![left, top, width, height].every(Number.isFinite)) continue;
    words.push({
      page: Number(parts[1]), block: Number(parts[2]), paragraph: Number(parts[3]), line: Number(parts[4]),
      left, top, width, height, confidence: Number.isFinite(confidence) ? confidence : 0, text: word
    });
  }
  const verticalRows = [];
  for (const word of words.sort((a, b) => a.page - b.page || (a.top + a.height / 2) - (b.top + b.height / 2) || a.left - b.left)) {
    const centerY = word.top + word.height / 2;
    const tolerance = Math.max(10, word.height * 0.45);
    let row = verticalRows.find(candidate =>
      candidate.page === word.page && Math.abs(candidate.centerY - centerY) <= Math.max(candidate.tolerance, tolerance)
    );
    if (!row) {
      row = { page: word.page, centerY, tolerance, words: [] };
      verticalRows.push(row);
    } else {
      const count = row.words.length;
      row.centerY = (row.centerY * count + centerY) / (count + 1);
      row.tolerance = Math.max(row.tolerance, tolerance);
    }
    row.words.push(word);
  }

  return verticalRows.map(row => {
    const lineWords = row.words.sort((a, b) => a.left - b.left);
    const heights = lineWords.map(word => word.height).sort((a, b) => a - b);
    const medianHeight = heights[Math.floor(heights.length / 2)] || 12;
    const cells = [];
    let current = null;
    let confidenceTotal = 0;
    for (const word of lineWords) {
      confidenceTotal += word.confidence;
      const previous = current && current.last;
      const gap = previous ? word.left - (previous.left + previous.width) : 0;
      if (!current || gap > Math.max(20, medianHeight * 1.15)) {
        current = { text: word.text, last: word };
        cells.push(current);
      } else {
        current.text += ' ' + word.text;
        current.last = word;
      }
    }
    return {
      page: row.page,
      top: Math.min(...lineWords.map(word => word.top)),
      cells: cells.map(cell => cell.text),
      confidence: confidenceTotal / lineWords.length
    };
  }).sort((a, b) => a.page - b.page || a.top - b.top);
}

function parseOcrTsvTokens(tsv) {
  const tokens = [];
  const lines = String(tsv || '').split(/\r?\n/);
  for (let index = 1; index < lines.length; index++) {
    const parts = lines[index].split('\t');
    if (parts.length < 12 || Number(parts[0]) !== 5) continue;
    const text = String(parts[11] || '').trim();
    const left = Number(parts[6]), top = Number(parts[7]);
    const width = Number(parts[8]), height = Number(parts[9]);
    const confidence = Number(parts[10]);
    if (!text || ![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    tokens.push({ text, confidence: Number.isFinite(confidence) ? confidence : 0,
      box: { left, top, width, height }, page: Number(parts[1]), block: Number(parts[2]), paragraph: Number(parts[3]), line: Number(parts[4]) });
  }
  return tokens;
}

function isOcrNoiseCell(value) {
  const text = String(value || '').trim();
  if (!text) return true;
  // Ignore short alphabetic/punctuation artifacts, but retain numeric quantities.
  return text.length <= 2 && !/[0-9]/.test(text);
}

function detectOcrTables(tsv) {
  const lines = parseOcrTsv(tsv);
  const blocks = [];
  let current = [];
  let previous = null;
  const flush = () => {
    if (current.length >= 2 && Math.min(...current.map(line => line.cells.length)) >= 2) blocks.push([...current]);
    current = [];
  };
  for (const line of lines) {
    const isTableLine = line.cells.length >= 2;
    const nearPrevious = previous && line.page === previous.page && line.top - previous.top < 180;
    if (!isTableLine || (current.length && !nearPrevious)) flush();
    if (isTableLine) current.push(line);
    previous = line;
  }
  flush();

  // Receipts often contain decorative OCR artifacts at the far left. When a sustained
  // numeric right-hand column is found, prefer those receipt-like rows over address/header fragments.
  const receiptBlocks = blocks.filter(block => {
    if (block.length < 3) return false;
    const numericPriceRows = block.filter(line => {
      const lastCell = String(line.cells[line.cells.length - 1] || '').replace(/[^0-9.,]/g, '');
      return lastCell.length > 0 && /[0-9]/.test(lastCell);
    }).length;
    return numericPriceRows >= 2;
  });
  const selectedBlocks = receiptBlocks.length ? receiptBlocks : blocks;

  return selectedBlocks.map((linesInTable, index) => {
    const firstRowText = (linesInTable[0]?.cells || []).join(' ').toLowerCase();
    const firstRowLooksLikeHeader = /\b(item|qty|quantity|price|amount|vendor|invoice|product|description|total)\b/.test(firstRowText);
    const receiptStyle = receiptBlocks.includes(linesInTable) && !firstRowLooksLikeHeader;
    const cleanedLines = receiptStyle ? linesInTable.map(line => ({
      ...line, cells: line.cells.filter(cell => !isOcrNoiseCell(cell))
    })) : linesInTable;
    const width = Math.max(...cleanedLines.map(line => line.cells.length));
    const aligned = cleanedLines.map(line => {
      const values = [...line.cells];
      while (values.length < width) values.push('');
      return values;
    });
    const firstCell = String(aligned[0]?.[0] || '').trim();
    const lastCell = String(aligned[0]?.[width - 1] || '').trim();
    const firstLooksLikeItem = /^[0-9]+ +[^ ]+/.test(firstCell);
    const headerDetected = receiptStyle ? false :
      (!firstLooksLikeItem && !/[0-9]/.test(lastCell) && !/^(?:rp\\s*)?[0-9.,]+$/i.test(lastCell));
    const averageConfidence = linesInTable.reduce((sum, line) => sum + line.confidence, 0) /
      Math.max(1, linesInTable.length);
    return buildDatasetTable('Table ' + (index + 1), aligned, {
      index: index + 1, extractionMethod: 'ocr-word-position',
      headerDetected, confidence: Math.max(0, Math.min(1, averageConfidence / 100)), reviewRequired: true,
      warnings: [receiptStyle
        ? 'Baris struk dipilih dari pola posisi dan nilai numerik OCR; periksa kembali nama item, kuantitas, pajak, dan nominal.'
        : 'Batas sel diperkirakan dari jarak antar-kata hasil OCR; cocokkan setiap nilai dengan dokumen asli.']
    });
  }).filter(Boolean);
}

function detectReceiptTablesFromText(text) {
  const items = [];
  const totals = [];
  const otherAmounts = [];
  const amountPattern = /^(.*?)[ ]+([€£$]?[ ]*[0-9][0-9.,]*)[ ]*$/;
  for (const rawLine of String(text || '').split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(amountPattern);
    if (!match) continue;
    let label = match[1].replace(/^[^A-Za-z0-9%]+/, '').replace(/[ ]+/g, ' ').trim();
    const amount = match[2].trim();
    const noiseWords = ['table', 'party', 'order', 'server', 'station', 'guest', 'guests', 'thank', 'visit', 'pleasure'];
    const labelTokens = label.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
    if (!label || labelTokens.some(word => noiseWords.includes(word))) continue;
    if (label.includes(',') && /^[0-9]{5}$/.test(amount)) continue;
    label = label.replace(/^[0-9]+ +(?=(?:tax|sub *total|grand *total|total))/i, '');
    const row = [label, amount];
    if (/(?:gratuity|tip|suggested gratuity)/i.test(label) || /[0-9]+ *%/.test(label)) {
      otherAmounts.push(row);
    } else if (/(?:sub *total|grand *total|total|tax|ppn|vat|service|discount|change|cash|paid|balance|rounding)/i.test(label)) {
      totals.push(row);
    } else {
      items.push(row);
    }
  }
  const hasReceiptSignals = /(?:sub *total|grand *total|tax|ppn|vat|gratuity|tip|thank you|change due|cash tendered)/i.test(text);
  if (items.length < 2 || !hasReceiptSignals) return [];
  const warnings = ['Data struk dipisahkan dari baris OCR berdasarkan pola nominal di akhir baris; periksa item dan seluruh angka terhadap foto asli.'];
  const tables = [buildDatasetTable('Receipt Items', [['Item', 'Amount'], ...items], {
    index: 1, headerDetected: true, extractionMethod: 'ocr-receipt-line-patterns',
    confidence: null, reviewRequired: true, warnings
  })].filter(Boolean);
  if (totals.length) tables.push(buildDatasetTable('Receipt Totals', [['Label', 'Amount'], ...totals], {
    index: tables.length + 1, headerDetected: true, extractionMethod: 'ocr-receipt-line-patterns',
    confidence: null, reviewRequired: true, warnings
  }));
  if (otherAmounts.length) tables.push(buildDatasetTable('Other Amounts', [['Label', 'Amount'], ...otherAmounts], {
    index: tables.length + 1, headerDetected: true, extractionMethod: 'ocr-receipt-line-patterns',
    confidence: null, reviewRequired: true, warnings: ['Nilai tambahan seperti gratuity/tip dipisahkan dari item dan total transaksi.']
  }));
  return tables;
}

function trimWorksheetMargins(rows) {
  const sourceRows = Array.isArray(rows) ? rows : [];
  let firstColumn = Infinity; let lastColumn = -1;
  for (const row of sourceRows) for (let column = 0; column < row.length; column += 1) {
    if (String(row[column] == null ? '' : row[column]).trim() === '') continue;
    firstColumn = Math.min(firstColumn, column); lastColumn = Math.max(lastColumn, column);
  }
  if (lastColumn < firstColumn) return sourceRows.map(() => []);
  return sourceRows.map(row => row.slice(firstColumn, lastColumn + 1));
}

function findWorksheetHeaderRow(rows) {
  const sourceRows = Array.isArray(rows) ? rows : [];
  const hints = /\b(?:keterangan|description|deskripsi|particulars?|item|product|name|nama|account|akun|date|tanggal|invoice|code|kode|id|qty|quantity|price|harga|amount|nominal|nilai|saldo|balance|debit|credit|platform|vendor|customer|city|country|year|period|value|total)\b/i;
  let best = null;
  const searchLimit = Math.min(sourceRows.length - 1, 30);
  for (let rowIndex = 0; rowIndex < searchLimit; rowIndex += 1) {
    const values = sourceRows[rowIndex].map(value => String(value == null ? '' : value).trim()).filter(Boolean);
    if (values.length < 2) continue;
    const joined = values.join(' ');
    const hasHint = hints.test(joined);
    const hasPeriod = values.some(value => /\b(?:19|20)\d{2}\b/.test(value));
    if (!hasHint && !hasPeriod) continue;
    const followingRows = sourceRows.slice(rowIndex + 1, rowIndex + 10)
      .filter(row => row.filter(value => String(value == null ? '' : value).trim() !== '').length >= 2).length;
    if (!followingRows) continue;
    const score = values.length * 2 + (hasHint ? 8 : 0) + (hasPeriod ? 6 : 0) + Math.min(6, followingRows * 1.5);
    if (!best || score > best.score) best = { rowIndex, score };
  }
  return best ? best.rowIndex : -1;
}
async function extractWorkbookTables(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const tables = [];
  for (const sheet of workbook.worksheets) {
    const rawRows = [];
    const maxColumns = Math.max(sheet.actualColumnCount || 0, 1);
    sheet.eachRow({ includeEmpty: false }, row => {
      const values = [];
      for (let column = 1; column <= maxColumns; column++) values.push(stringifyCell(row.getCell(column).value));
      rawRows.push(values);
    });
    const trimmedRows = trimWorksheetMargins(rawRows);
    const headerRowIndex = findWorksheetHeaderRow(trimmedRows);
    const hasDetectedHeader = headerRowIndex >= 0;
    const tableRows = hasDetectedHeader ? trimmedRows.slice(headerRowIndex) : trimmedRows;
    const preambleRows = hasDetectedHeader ? trimmedRows.slice(0, headerRowIndex).filter(row => !isBlankRow(row)) : [];
    const table = buildDatasetTable(sheet.name, tableRows, {
      index: tables.length + 1, extractionMethod: 'native-spreadsheet-cells', confidence: null,
      headerDetected: hasDetectedHeader ? true : undefined, reviewRequired: false, warnings: [],
      source: { worksheet: sheet.name, headerRowIndex: hasDetectedHeader ? headerRowIndex + 1 : null, preambleRows }
    });
    if (table) tables.push(table);
  }
  return tables;
}
async function extractStructuredData(input, fileName, options = {}) {
  const sourceName = Buffer.isBuffer(input) ? String(fileName || '') : String(input);
  const extension = path.extname(sourceName).toLowerCase();
  if (!SUPPORTED_DATA_INPUTS.has(extension)) throw new Error('Unsupported structured data file type: ' + (extension || '(no extension)'));
  const buffer = Buffer.isBuffer(input) ? input : await fs.readFile(input);
  let tables = [];
  let warnings = [];
  let textLength = 0;
  let extractionMethod = 'unknown';
  let preprocessingInfo = null;
  let rawOcrText = null;
  let ocrConfidence = null;
  let receiptAnalysis = null;
  let retailReceiptAnalysis = null;
  const requestedOcrMode = ['fast', 'deep'].includes(options.ocrMode) ? options.ocrMode : 'auto';
  let resolvedOcrMode = null;
  let ocrModeReason = null;
  let imageSourceDetection = null;
  let classificationText = '';

  if (extension === '.xlsx' || extension === '.xlsm') {
    tables = await extractWorkbookTables(buffer);
    extractionMethod = 'native-spreadsheet-cells';
  } else if (extension === '.csv' || extension === '.tsv') {
    const parsed = parseCsvText(buffer.toString('utf8'), extension === '.tsv' ? '\t' : undefined);
    textLength = buffer.toString('utf8').length;
    classificationText = buffer.toString('utf8');
    tables = [buildDatasetTable('Imported data', parsed.rows, {
      index: 1, extractionMethod: extension.slice(1), confidence: null, reviewRequired: false
    })].filter(Boolean);
    extractionMethod = extension.slice(1);
  } else if (extension === '.docx') {
    const html = await mammoth.convertToHtml({ buffer });
    const rawTables = extractWordTablesFromHtml(html.value);
    tables = rawTables.map((rows, index) => buildDatasetTable('Table ' + (index + 1), rows, {
      index: index + 1, extractionMethod: 'docx-native-table', confidence: null, reviewRequired: false
    })).filter(Boolean);
    extractionMethod = 'docx-native-table';
    if (!tables.length) {
      const extracted = await extractDocumentText(buffer, sourceName);
      textLength = extracted.characterCount;
      classificationText = extracted.text || extracted.rawText || classificationText;
      tables = detectTablesFromText(extracted.text, 'docx');
    }
  } else if (extension === '.pptx') {
    const rawTables = extractPptxTables(buffer);
    tables = rawTables.map((item, index) => buildDatasetTable('Slide ' + item.slide + ' · Table ' + (index + 1), item.rows, {
      index: index + 1, extractionMethod: 'pptx-native-table', confidence: null, reviewRequired: false
    })).filter(Boolean);
    extractionMethod = 'pptx-native-table';
    if (!tables.length) {
      const extracted = await extractDocumentText(buffer, sourceName);
      textLength = extracted.characterCount;
    classificationText = extracted.text || extracted.rawText || classificationText;
      tables = detectTablesFromText(extracted.text, 'pptx');
    }
  } else if (['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) {
    imageSourceDetection = classifyImageSource(buffer, extension);
    resolvedOcrMode = requestedOcrMode === 'auto'
      ? (imageSourceDetection.classification === 'screenshot-like' && imageSourceDetection.confidence >= 0.85 ? 'fast' : 'deep')
      : requestedOcrMode;
    ocrModeReason = requestedOcrMode === 'auto'
      ? imageSourceDetection.reason
      : 'Mode ' + requestedOcrMode.toUpperCase() + ' dipilih manual oleh pengguna.';
    const ocrMode = resolvedOcrMode;
    const ocr = await recognizeImage(buffer, { speedMode: ocrMode === 'fast', usePaddleFallback: ocrMode === 'deep' });
    textLength = ocr.text.length;
    classificationText = ocr.text;
    ocrConfidence = ocr.confidence;
    preprocessingInfo = ocr.preprocessing;
    rawOcrText = ocr.rawText;
    warnings.push(...ocr.warnings);
    receiptAnalysis = analyzeReceipt(ocr.text);
    // Paddle returns text-line boxes whose expanded word positions are approximate.
    // Use Tesseract word boxes from the full-frame CLAHE candidate for all four numeric
    // columns; retain Paddle boxes only as independent header evidence/fallback.
    const retailSpatialTokens = parseOcrTsvTokens(ocr.spatialTsv || ocr.tsv);
    const paddleHeaderEvidence = ocr.paddleLines || ocr.preprocessing?.paddleLines || [];
    const retailGeometry = retailSpatialTokens.length >= 8 ? retailSpatialTokens : paddleHeaderEvidence;
    retailReceiptAnalysis = parseRetailReceipt(ocr.text,
      retailGeometry.length >= 8 ? retailGeometry : paddleHeaderEvidence,
      paddleHeaderEvidence);
    if (retailReceiptAnalysis) {
      retailReceiptAnalysis.spatialEvidence = retailSpatialTokens.length >= 8
        ? 'tesseract-full-frame-word-boxes' : 'paddle-text-line-boxes';
      retailReceiptAnalysis.spatialTsvVariant = ocr.spatialTsvVariant || null;
      retailReceiptAnalysis.paddleEvidenceCount = paddleHeaderEvidence.length;
    }
    const receiptId = 'R-' + crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 12).toUpperCase();
    const retailTable = toRetailTable(retailReceiptAnalysis, { receiptId, ocrConfidence: ocr.confidence });
    const retailSummaryTable = toRetailSummaryTable(retailReceiptAnalysis, { receiptId, ocrConfidence: ocr.confidence });
    const retailTables = [retailTable, retailSummaryTable].filter(Boolean);
    const receiptTables = detectReceiptTables(ocr.text);
    const genericItems = receiptTables.find(table => table.name === 'Receipt Items');
    const retailSpatialAttempted = Boolean(retailReceiptAnalysis?.detected &&
      String(retailReceiptAnalysis.method || '').startsWith('retail-spatial-') &&
      retailReceiptAnalysis.method !== 'retail-spatial-no-header-row');
    // If a printed retail table was detected but its spatial columns are unresolved,
    // never replace it with a generic "last number on line" dataset. That fallback
    // destroys qty/unit-price/discount separation and can look deceptively complete.
    const genericReceiptDataset = !retailTable && !retailSpatialAttempted && genericItems
      ? toGenericReceiptItemDataset(genericItems, ocr.text, { receiptId, receiptAnalysis, ocrConfidence: ocr.confidence }) : null;
    const fallbackReceiptTables = retailSpatialAttempted
      ? receiptTables.filter(table => table.name !== 'Receipt Items') : receiptTables;
    if (genericReceiptDataset) {
      warnings.push('Baris item hasil OCR merupakan kandidat dataset; nama barang atau angka yang ambigu harus ditinjau dan tidak dikoreksi otomatis.');
    }
    if (retailSpatialAttempted && !retailTable) {
      warnings.push('Struktur struk terdeteksi tetapi kolom item belum dapat dipetakan dengan yakin. Dataset generik tidak dibuat agar QTY, harga satuan, diskon, dan total tidak tertukar; periksa teks OCR mentah.');
    }
    tables = retailTable ? retailTables
      : genericReceiptDataset
        ? [genericReceiptDataset, ...fallbackReceiptTables.filter(table => table.name !== 'Receipt Items')]
        : retailSummaryTable ? [retailSummaryTable]
          : (fallbackReceiptTables.length ? fallbackReceiptTables : detectOcrTables(ocr.spatialTsv || ocr.tsv));
    extractionMethod = retailTable ? 'ocr-retail-item-dataset'
      : genericReceiptDataset ? 'ocr-receipt-item-dataset'
        : (retailSummaryTable ? 'ocr-retail-summary' : (fallbackReceiptTables.length ? 'ocr-receipt-line-patterns' : 'shared-preprocessed-ocr'));
    if (retailReceiptAnalysis?.warnings?.length) warnings.push(...retailReceiptAnalysis.warnings);
    if (ocrMode === 'fast' && (ocr.confidence < 75 || !retailReceiptAnalysis)) {
      warnings.push('Mode OCR cepat tidak menjalankan PaddleOCR. Struktur atau kualitas bacaan belum cukup kuat; aktifkan Mode OCR mendalam untuk pembacaan lanjutan sebelum memakai data ini.');
    }
    if (!tables.length) warnings.push('OCR berhasil membaca teks, tetapi tidak menemukan struktur tabel yang cukup meyakinkan.');
    warnings.push('Preprocessing: ' + (ocr.preprocessing?.selectedVariant || 'original') + '; deskew ' + (ocr.preprocessing?.deskewDegrees ?? 0) + '°; perspektif ' + (ocr.preprocessing?.perspectiveCorrected ? 'dikoreksi' : 'tidak dikoreksi') + '.');
  } else if (extension === '.pdf') {
    const pdfSpeedMode = requestedOcrMode === 'fast';
    const extracted = await extractDocumentText(buffer, sourceName, { speedMode: pdfSpeedMode });
    textLength = extracted.characterCount;
    classificationText = extracted.text || extracted.rawText || classificationText;
    warnings.push(...(extracted.warnings || []));
    preprocessingInfo = extracted.preprocessing || null;
    ocrConfidence = extracted.confidence == null ? null : extracted.confidence;
    rawOcrText = extracted.rawText || null;
    if (!extracted.hasText) {
      return {
        success: false, tables: [],
        warnings: [...warnings, 'PDF tidak memiliki teks yang dapat dipilih dan halaman scan tidak menghasilkan teks OCR yang cukup.'],
        sourceInfo: { filename: path.basename(sourceName), type: 'pdf', characterCount: 0, pageCount: extracted.pageCount, preprocessing: preprocessingInfo },
        extractionMethod: preprocessingInfo ? 'pdf-scan-ocr' : 'pdf-text-position'
      };
    }
    if (Array.isArray(extracted.ocrPages) && extracted.ocrPages.length) {
      resolvedOcrMode = pdfSpeedMode ? 'fast' : 'deep';
      ocrModeReason = pdfSpeedMode
        ? 'Mode Fast dipilih manual; halaman scan dirender dan dibaca dengan Tesseract cepat.'
        : 'Mode Auto/Deep untuk PDF scan; halaman tanpa teks selectable dirender lalu diproses dengan OCR akurasi tinggi.';
      const pageTables = [];
      for (const page of (extracted.nativePages || [])) {
        const pageText = String(page.text || '');
        let nativeTables = detectTablesFromText(pageText, 'pdf');
        if (!nativeTables.length) {
          const lines = pageText.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
          if (pageText.length >= 80 || lines.length >= 3) nativeTables = [buildDatasetTable('PDF Text', [
            ['Line', 'Extracted text'], ...lines.map((line, index) => [String(index + 1), line])
          ], {
            index: pageTables.length + 1,
            headerDetected: true,
            source: { pageNumber: page.pageNumber },
            extractionMethod: 'pdf-native-text-lines',
            confidence: null,
            reviewRequired: true,
            warnings: ['Teks halaman PDF asli diekstrak tanpa OCR. Ditampilkan sebagai baris teks karena tabel terstruktur tidak terdeteksi.']
          })].filter(Boolean);
        }
        for (const table of nativeTables) {
          if ((extracted.nativePages || []).length + extracted.ocrPages.length > 1) table.name += ' · P' + page.pageNumber;
          pageTables.push(table);
        }
      }
      for (const page of extracted.ocrPages) {
        const pageText = String(page.text || '');
        const pageReceiptAnalysis = analyzeReceipt(pageText);
        if (!receiptAnalysis && pageReceiptAnalysis) receiptAnalysis = pageReceiptAnalysis;
        const receiptId = 'R-' + crypto.createHash('sha256')
          .update(buffer).update(':page:' + page.pageNumber).digest('hex').slice(0, 12).toUpperCase();
        const spatialTokens = parseOcrTsvTokens(page.tsv || '');
        const paddleLines = Array.isArray(page.paddleLines) ? page.paddleLines : [];
        const usePaddleGeometry = page.preprocessing?.engineUsed === 'PaddleOCR PP-OCRv6' && paddleLines.length > 0;
        const retailGeometry = usePaddleGeometry ? paddleLines : spatialTokens;
        const retail = parseRetailReceipt(pageText,
          retailGeometry.length >= 8 ? retailGeometry : paddleLines, paddleLines);
        if (retail) {
          retail.spatialEvidence = usePaddleGeometry ? 'paddle-full-image-boxes'
            : (spatialTokens.length >= 8 ? 'tesseract-word-boxes' : 'paddle-text-line-boxes');
          retailReceiptAnalysis = retailReceiptAnalysis || retail;
        }
        const retailTable = toRetailTable(retail, { receiptId, ocrConfidence: page.confidence });
        const retailSummary = toRetailSummaryTable(retail, { receiptId, ocrConfidence: page.confidence });
        if (retailTable) {
          if (extracted.ocrPages.length > 1) retailTable.name += ' · P' + page.pageNumber;
          pageTables.push(retailTable);
          if (retailSummary) {
            if (extracted.ocrPages.length > 1) retailSummary.name += ' · P' + page.pageNumber;
            pageTables.push(retailSummary);
          }
          continue;
        }
        const receiptTables = detectReceiptTables(pageText);
        const genericItems = receiptTables.find(table => table.name === 'Receipt Items');
        const genericDataset = genericItems
          ? toGenericReceiptItemDataset(genericItems, pageText, {
            receiptId, receiptAnalysis: pageReceiptAnalysis, ocrConfidence: page.confidence
          }) : null;
        if (genericDataset) {
          if (extracted.ocrPages.length > 1) genericDataset.name += ' · P' + page.pageNumber;
          pageTables.push(genericDataset, ...receiptTables.filter(table => table.name !== 'Receipt Items'));
          warnings.push('Halaman ' + page.pageNumber + ': item struk diekstrak menjadi dataset kandidat; periksa nama item dan nominal.');
        } else {
          const spatialTables = detectOcrTables(page.tsv || '');
          const textTables = detectTablesFromText(pageText, 'pdf');
          const detected = spatialTables.length ? spatialTables : textTables;
          if (detected.length) {
            for (const table of detected) {
              if (extracted.ocrPages.length > 1) table.name += ' · P' + page.pageNumber;
              pageTables.push(table);
            }
          }
        }
      }
      tables = pageTables;
      extractionMethod = (extracted.nativePages || []).length
        ? (tables.some(table => table.name.startsWith('Receipt Item Dataset')) ? 'pdf-mixed-text-and-scan-ocr' : 'pdf-mixed-text-and-scan-structured')
        : (tables.some(table => table.name.startsWith('Receipt Item Dataset')) ? 'pdf-scan-ocr-receipt-dataset' : (tables.length ? 'pdf-scan-ocr-structured' : 'pdf-scan-ocr-text'));
      if (receiptAnalysis?.warnings?.length) warnings.push(...receiptAnalysis.warnings);
      if (!tables.length) warnings.push('OCR halaman PDF berhasil membaca teks, tetapi belum menemukan struktur tabel yang meyakinkan; teks mentah tetap tersedia.');
    } else {
      tables = detectTablesFromText(extracted.text, 'pdf');
      extractionMethod = 'pdf-text-position';
      if (!tables.length) warnings.push('Teks PDF terbaca, tetapi tidak ditemukan tabel yang dapat dipisahkan secara meyakinkan.');
    }
  } else {
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
    textLength = text.length;
    tables = detectTablesFromText(text, extension.slice(1));
    extractionMethod = 'delimited-text';
  }

  if (!tables.length && textLength > 0) {
    let text = '';
    if (['.txt', '.md', '.csv', '.tsv'].includes(extension)) text = buffer.toString('utf8');
    if (!classificationText && text) classificationText = text;
    else if (extension === '.docx' || extension === '.pptx') text = (await extractDocumentText(buffer, sourceName)).text;
    if (text) {
      const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      if (lines.length) {
        tables = [buildDatasetTable('Extracted lines', [
          ['Line', 'Extracted text'], ...lines.map((line, index) => [String(index + 1), line])
        ], {
          index: 1, extractionMethod: 'text-lines-fallback', confidence: null, reviewRequired: true,
          warnings: ['Struktur tabel tidak ditemukan. Isi ditampilkan sebagai daftar baris teks; bukan hasil ekstraksi tabel.']
        })].filter(Boolean);
      }
    }
  }

  const financialValidation = validateFinancialStatementTables(tables);
  warnings.push(...financialValidation.warnings);

  if (!classificationText) {
    classificationText = tables.map(table => [
      table.name || '',
      ...(table.headers || []),
      ...(table.rows || []).flatMap(row => Array.isArray(row) ? row : [row])
    ].join(' ')).join('\n');
  }
  const documentClassification = classifyDocumentType({
    filename: sourceName,
    format: extension.slice(1),
    text: classificationText || rawOcrText || '',
    tables
  });

  const sourceInfo = {
    filename: path.basename(sourceName), type: extension.slice(1), sizeBytes: buffer.length,
    characterCount: textLength, ocrConfidence, tableCount: tables.length,
    rowCount: tables.reduce((sum, table) => sum + table.rowCount, 0), extractionMethod,
    preprocessing: preprocessingInfo,
    ocrMode: resolvedOcrMode || (preprocessingInfo ? (preprocessingInfo.speedMode ? 'fast' : 'deep') : null),
    ocrModeRequested: requestedOcrMode,
    ocrModeReason,
    imageSourceDetection,
    rawOcrText,
    documentClassification,
    financialValidation: financialValidation.applicable ? financialValidation : null,
    receiptAnalysis
  };
  return { success: true, tables, warnings, sourceInfo, extractionMethod, receiptAnalysis, retailReceiptAnalysis,
    financialValidation: financialValidation.applicable ? financialValidation : null };
}

function safeSheetName(name, index, existing) {
  const base = String(name || ('Table ' + index)).replace(/[\\/:*?"<>|\[\]]/g, ' ').trim().slice(0, 31) || ('Table ' + index);
  let candidate = base;
  let suffix = 2;
  while (existing.has(candidate.toLowerCase())) {
    const tail = ' ' + suffix++;
    candidate = base.slice(0, 31 - tail.length) + tail;
  }
  existing.add(candidate.toLowerCase());
  return candidate;
}

async function createStructuredExport(format, tables, sourceInfo = {}, selectedTableIndex = 0) {
  const target = String(format || 'xlsx').toLowerCase().replace(/^\./, '');
  const validTables = Array.isArray(tables) ? tables : [];
  if (!validTables.length) throw new Error('Tidak ada tabel untuk diekspor.');
  const financialValidation = validateFinancialStatementTables(validTables);
  const sourceFilename = String(sourceInfo.filename || 'extracted-data');
  const base = path.basename(sourceFilename, path.extname(sourceFilename));
  const safeBase = base.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'extracted-data';
  let buffer, mimeType, filename;

  if (target === 'csv') {
    const index = Math.min(Math.max(Number(selectedTableIndex) || 0, 0), validTables.length - 1);
    const table = validTables[index];
    const lines = [table.headers.map(escapeCsvCellPlain).join(',')];
    for (const row of table.rows || []) lines.push(table.headers.map((_, column) => escapeCsvCellPlain((row || [])[column])).join(','));
    buffer = Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf8');
    mimeType = 'text/csv; charset=utf-8';
    filename = safeBase + '_' + (index + 1) + '.csv';
  } else if (target === 'json') {
    buffer = Buffer.from(JSON.stringify({
      schemaVersion: 1, generatedAt: new Date().toISOString(), source: sourceInfo, tables: validTables
    }, null, 2), 'utf8');
    mimeType = 'application/json; charset=utf-8';
    filename = safeBase + '.json';
  } else if (target === 'xlsx') {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'DocOmni';
    workbook.subject = 'Structured document data extraction';
    workbook.created = new Date();
    const existing = new Set(['extraction notes', 'cell review']);
    const tableSheets = [];

    for (let index = 0; index < validTables.length; index++) {
      const table = validTables[index];
      const sheet = workbook.addWorksheet(safeSheetName(table.name, index + 1, existing));
      tableSheets.push(sheet);
      const headers = Array.isArray(table.headers) ? table.headers : [];
      sheet.addRow(headers);
      sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF263B63' } };
      sheet.views = [{ state: 'frozen', ySplit: 1 }];
      sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, (table.rows || []).length + 1), column: Math.max(1, headers.length) } };
      const numericColumns = inferNumericColumns(headers, table.rows || []);
      for (const sourceRow of (table.rows || [])) {
        const values = headers.map((_, column) => {
          const value = (sourceRow || [])[column];
          if (numericColumns.includes(column)) {
            const normalized = sanitizeOcrNumericCell(value, { numericColumn: true });
            return normalized.number == null ? safeXlsxCellValuePlain(value) : normalized.number;
          }
          return safeXlsxCellValuePlain(value);
        });
        const excelRow = sheet.addRow(values);
        numericColumns.forEach(column => { const cell = excelRow.getCell(column + 1); if (typeof cell.value === 'number') cell.numFmt = '#,##0'; });
      }
      headers.forEach((header, column) => {
        const values = [String(header), ...(table.rows || []).slice(0, 100).map(row => String((row || [])[column] == null ? '' : (row || [])[column]))];
        sheet.getColumn(column + 1).width = Math.min(45, Math.max(12, ...values.map(value => Math.min(45, value.length + 2))));
      });
    }

    const notes = workbook.addWorksheet('Extraction Notes');
    notes.addRows([
      ['Property', 'Value'],
      ['Source file', String(sourceInfo.filename || '')],
      ['Source format', String(sourceInfo.type || '')],
      ['Extraction method', String(sourceInfo.extractionMethod || '')],
      ['Tables', String(validTables.length)],
      ['Generated at', new Date().toISOString()],
      ['Receipt analysis included', sourceInfo.receiptAnalysis ? 'Yes' : 'No'],
      [],
      ['Table', 'Rows', 'Columns', 'Method', 'Confidence', 'Review required', 'Warnings']
    ]);
    notes.getRow(1).font = { bold: true };
    notes.getRow(9).font = { bold: true };
    validTables.forEach(table => notes.addRow([
      String(table.name || ''), String((table.rows || []).length), String((table.headers || []).length),
      String(table.extractionMethod || ''), table.confidence == null ? '' : String(table.confidence),
      table.reviewRequired ? 'Yes' : 'No', (table.warnings || []).join(' | ')
    ]));
    notes.getColumn(1).width = 26; notes.getColumn(2).width = 42; notes.getColumn(7).width = 80;
    if (sourceInfo.receiptAnalysis) {
      const analysis = workbook.addWorksheet('Receipt Analysis');
      analysis.addRows([
        ['Field', 'Label', 'Value', 'Status', 'Origin', 'Analysis confidence', 'Equation / note', 'Source evidence'],
        ...(sourceInfo.receiptAnalysis.fields || []).map(field => [
          field.field, field.label, field.value, field.status, field.origin,
          field.analysisConfidence == null ? '' : String(field.analysisConfidence),
          field.equation || field.note || '', (field.evidence || [field.sourceText || '']).join(' | ')
        ])
      ]);
      analysis.getRow(1).font = { bold: true };
      analysis.columns.forEach((column, index) => { column.width = [18, 24, 16, 18, 24, 20, 54, 70][index] || 24; });
      analysis.views = [{ state: 'frozen', ySplit: 1 }];
    }
    const cellReviewRows = [];
    validTables.forEach((table, tableIndex) => {
      const sheet = tableSheets[tableIndex];
      for (const review of table.reviewCells || []) {
        const cell = sheet.getCell(Number(review.rowIndex) + 2, Number(review.columnIndex) + 1);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE4EC' } };
        cell.font = { ...(cell.font || {}), color: { argb: 'FF9F1239' }, bold: true };
        cell.note = 'PERLU REVIEW: ' + String(review.reason || 'Nilai perlu diverifikasi.');
        cellReviewRows.push([sheet.name, cell.address, String(review.label || ''), String(cell.value ?? ''), String(review.checkId || 'numeric-normalization'), String(review.reason || '')]);
      }
    });
    if (cellReviewRows.length) {
      const reviewSheet = workbook.addWorksheet('Cell Review');
      reviewSheet.addRows([['Worksheet', 'Cell', 'Field', 'Value', 'Validation', 'Reason'], ...cellReviewRows]);
      reviewSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      reviewSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF9F1239' } };
      reviewSheet.columns.forEach((column, index) => { column.width = [28, 12, 30, 20, 30, 90][index] || 24; });
      reviewSheet.views = [{ state: 'frozen', ySplit: 1 }];
    }
    buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    filename = safeBase + '.xlsx';
  } else {
    throw new Error('Format ekspor tidak didukung: ' + target + '. Pilih XLSX, CSV, atau JSON.');
  }
  return { filename, mimeType, sizeBytes: buffer.length, dataBase64: buffer.toString('base64') };
}

function escapeCsvCellPlain(value) {
  const isNumericValue = typeof value === 'number' && Number.isFinite(value);
  let text = String(value == null ? '' : value);
  const firstNonWhitespace = text.trimStart()[0];
  if (!isNumericValue && ['=', '+', '-', '@'].includes(firstNonWhitespace)) text = "'" + text;
  if (text.includes('"')) text = text.replace(/"/g, '""');
  if (text.includes(',') || text.includes('\r') || text.includes('\n')) text = '"' + text + '"';
  return text;
}

function safeXlsxCellValuePlain(value) {
  if (value == null) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? value : '';
  if (typeof value === 'boolean' || value instanceof Date) return value;
  const text = String(value);
  const firstNonWhitespace = text.trimStart()[0];
  return ['=', '+', '-', '@'].includes(firstNonWhitespace) ? "'" + text : text;
}

module.exports = { classifyImageSource,
  SUPPORTED_DATA_INPUTS, buildDatasetTable, parseCsvText, detectTablesFromText, parseOcrTsv,
  detectOcrTables, parseOcrTsvTokens, detectReceiptTablesFromText: detectReceiptTables, extractStructuredData, createStructuredExport, extractPptxTables, extractWordTablesFromHtml,
  sanitizeOcrNumericCell, inferNumericColumns, validateFinancialStatementTables
};



