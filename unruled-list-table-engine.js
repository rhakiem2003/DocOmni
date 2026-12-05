function clean(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function findUnruledItemListTable(rows, options = {}) {
  const pageWidth = Number(options.pageWidthPoints);
  const pageHeight = Number(options.pageHeightPoints);
  if (!(pageWidth > 0 && pageHeight > 0) || !Array.isArray(rows) || rows.length < 6) return null;
  const normalized = row => (row?.items || []).map(item => ({
    ...item,
    text: clean(item.text),
    key: clean(item.text).toLowerCase().replace(/[.:]/g, '')
  }));
  const scheduleIndexes = [];
  for (let index = 0; index < rows.length; index++) {
    const text = normalized(rows[index]).map(item => item.key).join(' ');
    if (/\bschedule\b/i.test(text) && /\bfittings\b/i.test(text)) scheduleIndexes.push(index);
  }
  if (!scheduleIndexes.length) return null;

  let header = null;
  for (const scheduleIndex of scheduleIndexes) {
    for (let index = scheduleIndex + 1; index < Math.min(rows.length, scheduleIndex + 5); index++) {
      const items = normalized(rows[index]);
      const item = items.find(entry => /^(item|description|particulars)$/.test(entry.key));
      const number = items.find(entry => /^(number|no|qty|quantity)$/.test(entry.key));
      if (item && number && Number(item.x) < Number(number.x) - 80) {
        header = { scheduleIndex, rowIndex: index, row: rows[index], item, number };
        break;
      }
    }
    if (header) break;
  }
  if (!header) return null;

  let endIndex = rows.length;
  for (let index = header.rowIndex + 1; index < rows.length; index++) {
    const text = normalized(rows[index]).map(item => item.key).join(' ');
    if (/\b(signed|witness|signature|specimen|page)\b/i.test(text)) {
      endIndex = index;
      break;
    }
  }
  const descStart = Number(header.item.x);
  const numberHeaderX = Number(header.number.x);
  // A right-aligned number column is slightly to the right of the "Number" header.
  const numberLeft = numberHeaderX + Math.min(42, Math.max(24, (pageWidth - numberHeaderX) * 0.16));
  if (!(descStart > 0 && numberHeaderX > descStart + 80 && numberLeft < pageWidth - 12)) return null;

  const dataRows = [];
  const consumedRowIndexes = [header.rowIndex];
  for (let index = header.rowIndex + 1; index < endIndex; index++) {
    const row = rows[index];
    const candidates = normalized(row).filter(item =>
      Number(item.x) >= descStart - 12 &&
      Number(item.x) < numberHeaderX - 24 &&
      /[\p{L}]{2,}/u.test(item.text) &&
      (item.confidence == null || Number(item.confidence) >= 35)
    );
    if (!candidates.length) continue;
    const description = candidates
      .sort((a, b) => Number(a.x) - Number(b.x))
      .map(item => item.text)
      .join(' ')
      .replace(/\s+([,.;:])/g, '$1')
      .trim();
    if (!description) continue;
    dataRows.push({
      sourceRowIndex: index,
      y: Number(row.y),
      size: Number(row.size) || 9,
      description,
      number: '',
      reviewRequired: true
    });
    consumedRowIndexes.push(index);
    if (dataRows.length >= Math.max(2, Math.min(12, Number(options.maxRows) || 12))) break;
  }
  if (dataRows.length < 2) return null;

  const rowGaps = dataRows.slice(1).map((row, index) => Number(dataRows[index].y) - Number(row.y));
  const sortedGaps = rowGaps.slice().sort((a, b) => a - b);
  const typicalGap = sortedGaps[Math.floor(sortedGaps.length / 2)];
  if (!Number.isFinite(typicalGap) || typicalGap < 7 || typicalGap > 40) return null;
  if (rowGaps.some(gap => gap > typicalGap * 1.8 || gap < typicalGap * 0.45)) return null;
  // A table rule may be misread as a low-confidence dash/symbol row.
  // Consume only symbol-only rows inside this verified list's vertical span.
  const topY = Math.max(...dataRows.map(row => row.y));
  const bottomY = Math.min(...dataRows.map(row => row.y));
  for (let index = header.rowIndex + 1; index < endIndex; index++) {
    if (consumedRowIndexes.includes(index)) continue;
    const items = normalized(rows[index]);
    if (!items.length) continue;
    const symbolOnly = items.every(item =>
      /^[\p{P}\p{S}_@]+$/u.test(item.text) && Number(item.confidence ?? 0) < 35
    );
    const y = Number(rows[index].y);
    if (symbolOnly && y <= topY + typicalGap * 0.35 && y >= bottomY - typicalGap * 0.35) {
      consumedRowIndexes.push(index);
    }
  }
  consumedRowIndexes.sort((a, b) => a - b);

  const blockRows = [
    [header.item.text, header.number.text],
    ...dataRows.map(row => [row.description, ''])
  ];
  return {
    block: {
      type: 'table',
      source: 'ocr-unruled-item-list',
      x: descStart,
      right: Math.min(pageWidth - 12, numberLeft + 32),
      tableWidthPoints: Math.max(140, Math.min(420, Math.min(pageWidth - 12, numberLeft + 32) - descStart)),
      y: Number(header.row.y),
      lastY: Number(dataRows[dataRows.length - 1].y),
      size: Number(header.row.size) || 9,
      anchors: [descStart, numberHeaderX],
      rows: blockRows
    },
    headerRowIndex: header.rowIndex,
    scheduleRowIndex: header.scheduleIndex,
    consumedRowIndexes: [...new Set(consumedRowIndexes)].sort((a, b) => a - b),
    dataRows,
    pageWidthPoints: pageWidth,
    pageHeightPoints: pageHeight,
    numberColumn: {
      headerX: numberHeaderX,
      left: numberLeft,
      right: Math.min(pageWidth - 8, numberLeft + 34)
    },
    diagnostics: {
      scheduleHeadingDetected: true,
      itemNumberHeaderDetected: true,
      dataRowCount: dataRows.length,
      numberColumnCenter: Number((numberLeft + 14).toFixed(2)),
      unresolvedNumbers: dataRows.length
    }
  };
}

function buildListNumberCropTargets(table, imageDimensions, options = {}) {
  if (!table || !Array.isArray(table.dataRows) || !imageDimensions) return [];
  const pageWidth = Number(table.pageWidthPoints);
  const pageHeight = Number(table.pageHeightPoints);
  const imageWidth = Number(imageDimensions.width);
  const imageHeight = Number(imageDimensions.height);
  if (![pageWidth, pageHeight, imageWidth, imageHeight].every(value => value > 0)) return [];
  const targets = [];
  const scale = Math.max(4, Math.min(7, Number(options.scale) || 7));
  const widthPoints = Math.max(18, Math.min(32, Number(options.widthPoints) || 24));
  const heightPoints = Math.max(8, Math.min(14, Number(options.heightPoints) || 10));
  const firstCropLeft = Number(table.numberColumn.headerX) + 27;

  for (let rowIndex = 0; rowIndex < table.dataRows.length; rowIndex++) {
    const row = table.dataRows[rowIndex];
    const candidates = [
      { priority: 'center', x: firstCropLeft, shift: 0 },
      { priority: 'center', x: firstCropLeft + 10, shift: 0 },
      { priority: 'fallback', x: firstCropLeft, shift: -3 },
      { priority: 'fallback', x: firstCropLeft + 10, shift: -3 },
      { priority: 'fallback', x: firstCropLeft, shift: 3 },
      { priority: 'fallback', x: firstCropLeft + 10, shift: 3 }
    ];
    for (const candidate of candidates) {
      const centerY = Number(row.y) + candidate.shift;
      const rectangle = {
        left: Math.max(0, Math.round(candidate.x / pageWidth * imageWidth)),
        top: Math.max(0, Math.round((pageHeight - centerY - heightPoints / 2) / pageHeight * imageHeight)),
        width: Math.max(1, Math.round(widthPoints / pageWidth * imageWidth)),
        height: Math.max(1, Math.round(heightPoints / pageHeight * imageHeight))
      };
      if (rectangle.left + rectangle.width > imageWidth) rectangle.width = imageWidth - rectangle.left;
      if (rectangle.top + rectangle.height > imageHeight) rectangle.height = imageHeight - rectangle.top;
      if (rectangle.width <= 0 || rectangle.height <= 0) continue;
      targets.push({ rowIndex, priority: candidate.priority, shift: candidate.shift, rectangle, scale });
    }
  }
  return targets;
}

function applyListNumberCropResults(table, targets, results, options = {}) {
  const diagnostics = { acceptedCount: 0, reviewRequiredCount: 0, rows: [] };
  if (!table || !Array.isArray(targets) || !Array.isArray(results)) return diagnostics;
  const grouped = new Map();
  for (let index = 0; index < targets.length; index++) {
    const target = targets[index];
    const result = results[index] || {};
    let group = grouped.get(target.rowIndex);
    if (!group) grouped.set(target.rowIndex, group = { center: [], fallback: [] });
    const text = String(result.text || '').replace(/[^\d]/g, '').trim();
    const confidence = Number(result.confidence) || 0;
    if (/^\d{1,3}$/.test(text)) group[target.priority].push({ value: text, confidence, shift: target.shift });
  }

  const minimumConfidence = Math.max(75, Number(options.minimumConfidence) || 80);
  const consensus = candidates => {
    const scores = new Map();
    for (const item of candidates.filter(entry => entry.confidence >= minimumConfidence)) {
      let group = scores.get(item.value);
      if (!group) scores.set(item.value, group = []);
      group.push(item);
    }
    const ranked = [...scores.entries()].sort((a, b) =>
      b[1].length - a[1].length ||
      Math.max(...b[1].map(item => item.confidence)) - Math.max(...a[1].map(item => item.confidence))
    );
    if (!ranked.length) return null;
    const [value, evidence] = ranked[0];
    const competing = ranked[1]?.[1] || [];
    const strongest = Math.max(...evidence.map(item => item.confidence));
    if (evidence.length < 2 || competing.some(item => item.confidence >= strongest - 5)) return null;
    return { value, confidence: Math.min(...evidence.map(item => item.confidence)), count: evidence.length };
  };

  for (let rowIndex = 0; rowIndex < table.dataRows.length; rowIndex++) {
    const row = table.dataRows[rowIndex];
    const candidates = grouped.get(rowIndex) || { center: [], fallback: [] };
    let selected = consensus(candidates.center);
    let source = 'center';
    if (!selected && !candidates.center.some(item => item.confidence >= minimumConfidence)) {
      selected = consensus(candidates.fallback);
      source = 'shifted-fallback';
    }
    if (selected) {
      row.number = selected.value;
      row.reviewRequired = false;
      table.block.rows[rowIndex + 1][1] = selected.value;
      diagnostics.acceptedCount++;
    } else {
      row.number = '';
      row.reviewRequired = true;
      table.block.rows[rowIndex + 1][1] = '';
      diagnostics.reviewRequiredCount++;
    }
    diagnostics.rows.push({
      rowIndex: rowIndex + 1,
      description: row.description,
      number: row.number,
      accepted: Boolean(selected),
      source: selected ? source : null,
      evidenceCount: selected?.count || 0,
      confidence: selected?.confidence ?? null,
      reviewRequired: !selected,
      candidates: { center: candidates.center, fallback: candidates.fallback }
    });
  }
  diagnostics.reviewRequiredCount = diagnostics.rows.filter(row => row.reviewRequired).length;
  table.diagnostics.numberRefinement = diagnostics;
  table.diagnostics.unresolvedNumbers = diagnostics.reviewRequiredCount;
  return diagnostics;
}

module.exports = {
  findUnruledItemListTable,
  buildListNumberCropTargets,
  applyListNumberCropResults
};
