// Rebuilds a PDF's visual layout as an EDITABLE document: real Word
// paragraphs, headings, and tables reconstructed from text geometry
// (x/y positions and font sizes), never full-page images.
const path = require('node:path');
const {
  Document, Packer, Paragraph, TextRun, ImageRun, HeadingLevel, Footer, Table, TableRow, TableCell,
  WidthType, SectionType, BorderStyle, PageOrientation, HeightRule, TableLayoutType
} = require('docx');
const PptxGenJS = require('pptxgenjs');

const SEGMENT_GAP = 18;      // pts: gap inside a row that splits it into cells
const COLUMN_TOLERANCE = 14; // pts: how close column starts must be to merge
const MIN_TABLE_ROWS = 3;
const MAX_TABLE_ROW_GAP = 48; // pts: vertical distance still considered one table

function safeBaseName(sourceName) {
  return path.basename(sourceName, path.extname(sourceName))
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'document';
}

function styleForGeometryItem(item = {}) {
  return {
    bold: item.bold === true,
    italics: item.italics === true,
    fontFamily: ['Arial', 'Times New Roman', 'Courier New'].includes(item.fontFamily)
      ? item.fontFamily
      : 'Arial',
    fontName: item.fontName ? String(item.fontName) : undefined
  };
}

function appendStyledRun(runs, text, style = {}) {
  const value = String(text ?? '');
  if (!value) return;
  const normalized = {
    text: value,
    bold: style.bold === true,
    italics: style.italics === true,
    fontFamily: ['Arial', 'Times New Roman', 'Courier New'].includes(style.fontFamily)
      ? style.fontFamily
      : 'Arial',
    ...(style.fontName ? { fontName: String(style.fontName) } : {})
  };
  const previous = runs[runs.length - 1];
  if (previous &&
      previous.bold === normalized.bold &&
      previous.italics === normalized.italics &&
      previous.fontFamily === normalized.fontFamily &&
      previous.fontName === normalized.fontName) {
    previous.text += value;
  } else {
    runs.push(normalized);
  }
}

function segmentRuns(segment) {
  if (Array.isArray(segment?.runs) && segment.runs.length) {
    return segment.runs.map(run => ({ ...run }));
  }
  return [{ text: String(segment?.text || ''), bold: false, italics: false, fontFamily: 'Arial' }]
    .filter(run => run.text);
}

function segmentsToRuns(segments, separator = '  ') {
  const runs = [];
  let hasContent = false;
  for (const segment of segments || []) {
    const sourceRuns = segmentRuns(segment);
    if (!sourceRuns.length) continue;
    if (hasContent && separator) {
      appendStyledRun(runs, separator, sourceRuns[0]);
    }
    for (const run of sourceRuns) appendStyledRun(runs, run.text, run);
    hasContent = true;
  }
  return runs;
}

function assignStyledSegmentsToColumns(segments, anchors) {
  const cells = anchors.map(() => []);
  const cellText = anchors.map(() => '');
  let lastColumn = -1;
  for (const segment of segments || []) {
    let best = 0;
    let bestDistance = Infinity;
    anchors.forEach((anchor, index) => {
      const distance = Math.abs(anchor.center - segment.start);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    });
    const column = Math.max(best, lastColumn);
    if (cellText[column]) appendStyledRun(cells[column], ' ', styleForGeometryItem(segment));
    for (const run of segmentRuns(segment)) appendStyledRun(cells[column], run.text, run);
    cellText[column] += (cellText[column] ? ' ' : '') + String(segment.text || '').trim();
    lastColumn = column;
  }
  return cells;
}

function segmentRow(row) {
  const items = [...(row.items || [])].sort((a, b) => a.x - b.x);
  const segments = [];
  let current = null;
  for (const item of items) {
    const text = String(item.text ?? '');
    if (!text.trim() && current) {
      current.text += text;
      current.end = item.x + (item.width || 0);
      appendStyledRun(current.runs, text, item);
      continue;
    }
    const start = item.x;
    if (current && start - current.end < SEGMENT_GAP) {
      const separator = start - current.end >= 1.5 && !current.text.endsWith(' ') ? ' ' : '';
      current.text += separator + text;
      if (separator) appendStyledRun(current.runs, separator, item);
      appendStyledRun(current.runs, text, item);
      current.end = start + (item.width || 0);
      current.size = Math.max(current.size, Number(item.size) || 10);
    } else {
      if (current) segments.push(current);
      current = {
        start,
        end: start + (item.width || 0),
        text,
        size: Number(item.size) || Number(row.size) || 10,
        runs: []
      };
      appendStyledRun(current.runs, text, item);
    }
  }
  if (current) segments.push(current);
  return segments.filter(segment => segment.text.trim());
}

function clusterColumns(rowsSegments) {
  const starts = rowsSegments.flat().map(segment => segment.start).sort((a, b) => a - b);
  const anchors = [];
  for (const start of starts) {
    const anchor = anchors.find(candidate => Math.abs(candidate.center - start) <= COLUMN_TOLERANCE);
    if (anchor) {
      anchor.items.push(start);
      anchor.center = anchor.items.reduce((sum, value) => sum + value, 0) / anchor.items.length;
    } else {
      anchors.push({ center: start, items: [start] });
    }
  }
  return anchors
    .filter(anchor => anchor.items.length >= 2)
    .sort((a, b) => a.center - b.center);
}

function assignToColumns(segments, anchors) {
  const cells = anchors.map(() => '');
  let lastColumn = -1;
  for (const segment of segments) {
    let best = 0;
    let bestDistance = Infinity;
    anchors.forEach((anchor, index) => {
      const distance = Math.abs(anchor.center - segment.start);
      if (distance < bestDistance) { bestDistance = distance; best = index; }
    });
    const column = Math.max(best, lastColumn);
    cells[column] = (cells[column] ? cells[column] + ' ' : '') + segment.text.trim();
    lastColumn = column;
  }
  return cells;
}

function medianSize(rows) {
  // Dominant font size = body text. Ties resolve to the smaller size so
  // short big-type headings never redefine the baseline.
  const counts = new Map();
  for (const row of rows) {
    const size = Math.round((Number(row.size) || 10) * 2) / 2;
    counts.set(size, (counts.get(size) || 0) + 1);
  }
  let best = 10;
  let bestCount = 0;
  for (const [size, count] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
    if (count > bestCount) { best = size; bestCount = count; }
  }
  return best;
}

function median(values) {
  const sorted = (values || []).filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function geometryRowsAreTableLike(rows, bodySize) {
  const segmentRows = (rows || []).map(row => segmentRow(row));
  const anchors = clusterColumns(segmentRows);
  if (anchors.length < 2) return false;
  const fitting = segmentRows.filter(segments =>
    segments.length >= 2 &&
    segments.every(segment => anchors.some(anchor =>
      Math.abs(anchor.center - segment.start) <= COLUMN_TOLERANCE * 2
    ))
  );
  if (anchors.length >= 3 && fitting.length >= 3) return true;

  // Two-column tables are distinguished from page columns by their slower,
  // row-by-row vertical cadence. Text columns usually advance at body leading.
  if (anchors.length === 2 && fitting.length >= 3) {
    const sortedRows = (rows || []).slice().sort((a, b) => b.y - a.y);
    const gaps = sortedRows.slice(1)
      .map((row, index) => Number(sortedRows[index].y) - Number(row.y))
      .filter(gap => gap > 0 && gap < MAX_TABLE_ROW_GAP * 2);
    const typicalRowGap = median(gaps);
    const coverage = fitting.length / Math.max(1, rows.length);
    return coverage >= 0.7 && typicalRowGap >= bodySize * 2;
  }
  return false;
}

function findColumnGutter(rows, bodySize) {
  const minimumGap = Math.max(2 * bodySize, 18);
  const tolerance = Math.max(24, bodySize * 3);
  const candidates = [];
  for (const row of rows || []) {
    const segments = segmentRow(row);
    for (let index = 0; index < segments.length - 1; index++) {
      const left = segments[index];
      const right = segments[index + 1];
      const gap = right.start - left.end;
      if (gap < minimumGap) continue;
      candidates.push({
        center: (left.end + right.start) / 2,
        leftEdge: left.end,
        rightEdge: right.start,
        width: gap,
        y: Number(row.y) || 0
      });
    }
  }
  if (!candidates.length) return null;

  const clusters = [];
  for (const candidate of candidates.sort((a, b) => a.center - b.center)) {
    let cluster = clusters.find(item => Math.abs(item.center - candidate.center) <= tolerance);
    if (!cluster) {
      cluster = { values: [], center: candidate.center };
      clusters.push(cluster);
    }
    cluster.values.push(candidate);
    cluster.center = median(cluster.values.map(value => value.center));
  }

  const totalHeight = Math.max(1, ...rows.map(row => Number(row.y) || 0)) -
    Math.min(...rows.map(row => Number(row.y) || 0));
  const minimumRows = Math.max(3, Math.ceil(rows.length * 0.25));
  const valid = clusters.map(cluster => {
    const distinctRows = [...new Set(cluster.values.map(value => value.y))];
    const height = distinctRows.length
      ? Math.max(...distinctRows) - Math.min(...distinctRows)
      : 0;
    const leftEdge = median(cluster.values.map(value => value.leftEdge));
    const rightEdge = median(cluster.values.map(value => value.rightEdge));
    const width = rightEdge - leftEdge;
    return { ...cluster, distinctRows, height, leftEdge, rightEdge, width };
  }).filter(cluster =>
    cluster.distinctRows.length >= minimumRows &&
    cluster.height >= totalHeight * 0.45 &&
    cluster.width >= minimumGap
  );
  if (!valid.length) return null;
  valid.sort((a, b) =>
    b.distinctRows.length - a.distinctRows.length ||
    b.width - a.width
  );
  const best = valid[0];
  return {
    x: (best.leftEdge + best.rightEdge) / 2,
    leftEdge: best.leftEdge,
    rightEdge: best.rightEdge,
    rowCount: best.distinctRows.length,
    coverage: best.distinctRows.length / Math.max(1, rows.length)
  };
}

function geometryRowsToRegions(rows, options = {}) {
  const prepared = (rows || []).map(row => ({
    ...row,
    items: (row.items || []).filter(item => String(item.text || '').trim())
  })).filter(row => row.items.length).sort((a, b) => b.y - a.y);
  if (!prepared.length) return [];

  const maximumDepth = Math.max(1, Math.min(6, Number(options.maxDepth) || 4));
  const globalBodySize = Number(options.bodySize) || medianSize(prepared);
  let nextColumnGroupId = 0;

  function splitRegion(regionRows, depth, inheritedBodySize) {
    if (!regionRows.length) return [];
    const bodySize = inheritedBodySize || medianSize(regionRows);
    if (depth >= maximumDepth || regionRows.length < 6) {
      return [{ rows: regionRows.slice().sort((a, b) => b.y - a.y), bodySize }];
    }

    const bodyRows = regionRows.filter(row => (Number(row.size) || bodySize) <= bodySize * 1.25);
    if (bodyRows.length < 6 || geometryRowsAreTableLike(bodyRows, bodySize)) {
      return [{ rows: regionRows.slice().sort((a, b) => b.y - a.y), bodySize }];
    }

    const gutter = findColumnGutter(bodyRows, bodySize);
    if (!gutter || gutter.coverage < 0.25) {
      return [{ rows: regionRows.slice().sort((a, b) => b.y - a.y), bodySize }];
    }

    const leftRows = [];
    const rightRows = [];
    const spanningRows = [];
    const topOfColumns = Math.max(...bodyRows.map(row => Number(row.y) || 0));
    for (const row of regionRows) {
      const items = row.items || [];
      const rowIsHeading = (Number(row.size) || bodySize) > bodySize * 1.25;
      if (rowIsHeading) {
        const rowRight = Math.max(...items.map(item => (Number(item.x) || 0) + (Number(item.width) || 0)));
        if (rowRight <= gutter.x) {
          leftRows.push({ ...row, items });
        } else if (items.every(item => (Number(item.x) || 0) >= gutter.x)) {
          rightRows.push({ ...row, items });
        } else {
          spanningRows.push({ ...row, items });
        }
        continue;
      }

      const leftItems = [];
      const rightItems = [];
      const spanningItems = [];
      for (const item of items) {
        const left = Number(item.x) || 0;
        const right = left + (Number(item.width) || 0);
        if (right <= gutter.x + 2) leftItems.push(item);
        else if (left >= gutter.x - 2) rightItems.push(item);
        else spanningItems.push(item);
      }
      if (leftItems.length) leftRows.push({ ...row, items: leftItems });
      if (rightItems.length) rightRows.push({ ...row, items: rightItems });
      if (spanningItems.length) {
        if (Number(row.y) > topOfColumns + bodySize) {
          spanningRows.push({ ...row, items: spanningItems });
        } else if (spanningItems.every(item => (Number(item.x) || 0) < gutter.x)) {
          leftRows.push({ ...row, items: spanningItems });
        } else {
          rightRows.push({ ...row, items: spanningItems });
        }
      }
    }

    if (leftRows.length < 3 || rightRows.length < 3) {
      return [{ rows: regionRows.slice().sort((a, b) => b.y - a.y), bodySize }];
    }

    const standalone = spanningRows.length
      ? [{ rows: spanningRows.sort((a, b) => b.y - a.y), bodySize, layoutRole: 'spanning' }]
      : [];

    // A full-width heading can sit between a page header and the two-column
    // body. Keep content above that heading outside the column table so the
    // heading is serialized at its true vertical position.
    let preludeRegions = [];
    if (spanningRows.length) {
      const splitY = Math.max(...spanningRows.map(row => Number(row.y) || 0));
      const preludeLeft = leftRows.filter(row => Number(row.y) > splitY + bodySize * 0.25);
      const preludeRight = rightRows.filter(row => Number(row.y) > splitY + bodySize * 0.25);
      if (preludeLeft.length || preludeRight.length) {
        const preludeRows = [...preludeLeft, ...preludeRight]
          .sort((a, b) => b.y - a.y);
        preludeRegions = [{
          rows: preludeRows,
          bodySize,
          layoutRole: 'column-prelude'
        }];
        for (let i = leftRows.length - 1; i >= 0; i--) {
          if (preludeLeft.includes(leftRows[i])) leftRows.splice(i, 1);
        }
        for (let i = rightRows.length - 1; i >= 0; i--) {
          if (preludeRight.includes(rightRows[i])) rightRows.splice(i, 1);
        }
      }
    }

    if (leftRows.length < 3 || rightRows.length < 3) {
      return [{ rows: regionRows.slice().sort((a, b) => b.y - a.y), bodySize }];
    }
    const columnGroupId = ++nextColumnGroupId;
    const boundsFor = sourceRows => {
      const items = sourceRows.flatMap(row => row.items || []);
      return {
        left: items.length ? Math.min(...items.map(item => Number(item.x) || 0)) : 0,
        right: items.length ? Math.max(...items.map(item =>
          (Number(item.x) || 0) + (Number(item.width) || 0)
        )) : 0
      };
    };
    const leftBounds = boundsFor(leftRows);
    const rightBounds = boundsFor(rightRows);
    const columnLayout = {
      columnGroupId,
      columnCount: 2,
      columnBounds: [leftBounds, rightBounds],
      columnGapPoints: Math.max(0, rightBounds.left - leftBounds.right)
    };
    const markColumn = (regions, columnIndex) => regions.map(region => ({
      ...region,
      ...columnLayout,
      columnIndex
    }));
    const leftRegions = markColumn(
      splitRegion(leftRows.sort((a, b) => b.y - a.y), depth + 1, bodySize),
      0
    );
    const rightRegions = markColumn(
      splitRegion(rightRows.sort((a, b) => b.y - a.y), depth + 1, bodySize),
      1
    );
    return [...preludeRegions, ...standalone, ...leftRegions, ...rightRegions];
  }

  return splitRegion(prepared, 0, globalBodySize);
}

function tsvToGeometryRows(tsv, dimensions = {}) {
  const lines = String(tsv || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return { rows: [], wordCount: 0, meanConfidence: null };
  const hasHeader = lines[0].split(String.fromCharCode(9), 1)[0].trim().toLowerCase() === 'level';
  const headers = hasHeader ? lines[0].split('\t').map(value => value.trim()) : [];
  const index = hasHeader
    ? Object.fromEntries(headers.map((name, position) => [name, position]))
    : { level: 0, left: 6, top: 7, width: 8, height: 9, conf: 10, text: 11 };
  const required = ['level', 'left', 'top', 'width', 'height', 'conf', 'text'];
  if (required.some(name => index[name] === undefined)) return { rows: [], wordCount: 0, meanConfidence: null };
  const dataLines = hasHeader ? lines.slice(1) : lines;
  const pageWidth = Number(dimensions.widthPoints);
  const pageHeight = Number(dimensions.heightPoints);
  let pixelWidth = Number(dimensions.pixelWidth);
  let pixelHeight = Number(dimensions.pixelHeight);
  // Tesseract may resize the preprocessed frame. Its page-level TSV record
  // defines the exact coordinate space used by the word bounding boxes.
  const pageRecord = dataLines
    .map(line => line.split('\t'))
    .find(fields => Number(fields[index.level]) === 1);
  if (pageRecord) {
    const tsvWidth = Number(pageRecord[index.width]);
    const tsvHeight = Number(pageRecord[index.height]);
    if (Number.isFinite(tsvWidth) && tsvWidth > 0) pixelWidth = tsvWidth;
    if (Number.isFinite(tsvHeight) && tsvHeight > 0) pixelHeight = tsvHeight;
  }
  if (![pageWidth, pageHeight, pixelWidth, pixelHeight].every(value => Number.isFinite(value) && value > 0)) {
    return { rows: [], wordCount: 0, meanConfidence: null };
  }
  const scaleX = pageWidth / pixelWidth;
  const scaleY = pageHeight / pixelHeight;
  const words = [];
  const confidences = [];
  for (const rawLine of dataLines) {
    const fields = rawLine.split('\t');
    if (Number(fields[index.level]) !== 5) continue;
    const text = fields.slice(index.text).join("\t").trim();
    if (!text) continue;
    const left = Number(fields[index.left]);
    const top = Number(fields[index.top]);
    const width = Number(fields[index.width]);
    const height = Number(fields[index.height]);
    const confidence = Number(fields[index.conf]);
    if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    const pointHeight = height * scaleY;
    // Tiny isolated punctuation is commonly dust, table-line fragments, or scan noise.
    // Keep normal punctuation attached to words and only discard standalone glyphs
    // when they are very small or have weak OCR confidence.
    if (/^[\p{P}\p{S}_@]+$/u.test(text) &&
        ((Number.isFinite(confidence) && confidence < 35) || pointHeight < 4.2)) continue;
    const word = {
      centerY: top + height / 2,
      left: left * scaleX,
      top: top * scaleY,
      width: width * scaleX,
      height: height * scaleY,
      size: height * scaleY,
      confidence: Number.isFinite(confidence) && confidence >= 0 ? confidence : null,
      text
    };
    words.push(word);
    if (word.confidence !== null) confidences.push(word.confidence);
  }
  // Cluster by physical vertical overlap, not block_num/line_num. Separate
  // OCR blocks can still occupy the same printed table row.
  const grouped = [];
  for (const word of words.sort((a, b) => a.centerY - b.centerY || a.left - b.left)) {
    let best = null;
    let bestDistance = Infinity;
    for (const row of grouped) {
      const distance = Math.abs(row.centerY - word.centerY);
      const tolerance = Math.max(3, Math.min(row.meanHeight, word.height / scaleY) * 0.58);
      if (distance <= tolerance && distance < bestDistance) { best = row; bestDistance = distance; }
    }
    if (!best) {
      grouped.push({ centerY: word.centerY, meanHeight: word.height / scaleY, words: [word] });
    } else {
      best.words.push(word);
      best.centerY = best.words.reduce((sum, item) => sum + item.centerY, 0) / best.words.length;
      best.meanHeight = best.words.reduce((sum, item) => sum + item.height / scaleY, 0) / best.words.length;
    }
  }
  const rows = grouped.map(group => {
    const sorted = group.words.sort((a, b) => a.left - b.left);
    const size = sorted.reduce((sum, word) => sum + word.size, 0) / sorted.length;
    return {
      y: pageHeight - group.centerY * scaleY,
      size,
      items: sorted.map(({ left, width, size, text, confidence }) => ({ x: left, width, size, text, confidence }))
    };
  }).sort((a, b) => b.y - a.y);
  const meanConfidence = confidences.length
    ? Number((confidences.reduce((sum, value) => sum + value, 0) / confidences.length).toFixed(2))
    : null;
  return { rows, wordCount: words.length, meanConfidence };
}
// rows: [{ y, size, items:[{x,width,size,text}] }] sorted top-to-bottom.
// Returns editable blocks only: heading | paragraph | table.
function clusterVectorCoordinates(values, tolerance = 1.8) {
  const sorted = (values || []).filter(Number.isFinite).sort((a, b) => a - b);
  const groups = [];
  for (const value of sorted) {
    const group = groups.find(item => Math.abs(item.center - value) <= tolerance);
    if (group) {
      group.values.push(value);
      group.center = group.values.reduce((sum, current) => sum + current, 0) / group.values.length;
    } else {
      groups.push({ center: value, values: [value] });
    }
  }
  return groups.map(group => group.center);
}

function vectorHorizontalCovers(lines, y, x1, x2, tolerance = 2) {
  return (lines || []).some(line =>
    line.orientation === 'horizontal' &&
    Math.abs(Number(line.y) - y) <= tolerance &&
    Number(line.x1) <= x1 + tolerance &&
    Number(line.x2) >= x2 - tolerance
  );
}

function vectorVerticalCovers(lines, x, y1, y2, tolerance = 2) {
  return (lines || []).some(line =>
    line.orientation === 'vertical' &&
    Math.abs(Number(line.x) - x) <= tolerance &&
    Number(line.y1) <= y1 + tolerance &&
    Number(line.y2) >= y2 - tolerance
  );
}

function findVectorGrid(lines) {
  const source = (lines || []).filter(line =>
    line && (line.orientation === 'horizontal' || line.orientation === 'vertical')
  );
  const verticals = source.filter(line => line.orientation === 'vertical');
  const horizontals = source.filter(line => line.orientation === 'horizontal');
  if (verticals.length < 2 || horizontals.length < 3) return null;

  const xCandidates = clusterVectorCoordinates(verticals.map(line => Number(line.x)));
  const yCandidates = clusterVectorCoordinates(horizontals.map(line => Number(line.y)));
  let best = null;

  for (let leftIndex = 0; leftIndex < xCandidates.length - 1; leftIndex++) {
    for (let rightIndex = leftIndex + 1; rightIndex < xCandidates.length; rightIndex++) {
      const left = xCandidates[leftIndex];
      const right = xCandidates[rightIndex];
      if (right - left < 40) continue;
      for (let bottomIndex = 0; bottomIndex < yCandidates.length - 1; bottomIndex++) {
        for (let topIndex = bottomIndex + 1; topIndex < yCandidates.length; topIndex++) {
          const bottom = yCandidates[bottomIndex];
          const top = yCandidates[topIndex];
          if (top - bottom < 35) continue;
          if (!vectorVerticalCovers(source, left, bottom, top) ||
              !vectorVerticalCovers(source, right, bottom, top) ||
              !vectorHorizontalCovers(source, bottom, left, right) ||
              !vectorHorizontalCovers(source, top, left, right)) continue;

          const xs = xCandidates.filter(value => value >= left - 2 && value <= right + 2);
          const ys = yCandidates.filter(value => value >= bottom - 2 && value <= top + 2);
          if (xs.length < 3 || ys.length < 3) continue;
          const area = (right - left) * (top - bottom);
          const score = area + (xs.length - 2) * (ys.length - 2) * 100;
          if (!best || score > best.score) {
            best = { left, right, bottom, top, xs, ys, score };
          }
        }
      }
    }
  }
  return best;
}

function vectorCellHasNoInternalDivider(lines, x1, x2, yBottom, yTop, xs, ys, rowStart, rowEnd, colStart, colEnd) {
  for (let column = colStart + 1; column < colEnd; column++) {
    if (vectorVerticalCovers(lines, xs[column], yBottom, yTop)) return false;
  }
  for (let row = rowStart + 1; row < rowEnd; row++) {
    if (vectorHorizontalCovers(lines, ys[row], x1, x2)) return false;
  }
  return true;
}

function extractRunsForVectorCell(rows, cell) {
  const runs = [];
  let hasLine = false;
  const yTop = cell.yTop;
  const yBottom = cell.yBottom;
  for (const row of rows || []) {
    const baseline = Number(row.y);
    if (baseline < yBottom + 0.5 || baseline > yTop - 0.5) continue;
    const candidates = (row.items || []).filter(item => {
      const left = Number(item.x) || 0;
      const width = Number(item.width) || 0;
      const center = left + width / 2;
      return center >= cell.x1 - 1.5 && center <= cell.x2 + 1.5;
    }).sort((a, b) => a.x - b.x);
    if (!candidates.length) continue;
    if (hasLine) appendStyledRun(runs, '\n', candidates[0]);
    let previousEnd = null;
    for (const item of candidates) {
      const x = Number(item.x) || 0;
      if (previousEnd !== null && x - previousEnd >= 1.5) {
        appendStyledRun(runs, ' ', item);
      }
      appendStyledRun(runs, String(item.text || ''), item);
      previousEnd = x + (Number(item.width) || 0);
    }
    hasLine = true;
  }
  return runs;
}

function vectorLinesToTableBlock(rows, vectorLines, imagePlacements = []) {
  const grid = findVectorGrid(vectorLines);
  if (!grid) return null;
  const xs = grid.xs;
  const ys = grid.ys.slice().sort((a, b) => b - a);
  const rowCount = ys.length - 1;
  const columnCount = xs.length - 1;
  if (rowCount < 2 || columnCount < 2 || rowCount * columnCount > 600) return null;

  const occupied = Array.from({ length: rowCount }, () => Array(columnCount).fill(false));
  const gridRows = Array.from({ length: rowCount }, () => []);
  const textRows = Array.from({ length: rowCount }, () => Array(columnCount).fill(''));
  const assignedImageIds = new Set();
  let cellCount = 0;

  for (let rowIndex = 0; rowIndex < rowCount; rowIndex++) {
    let columnIndex = 0;
    while (columnIndex < columnCount) {
      if (occupied[rowIndex][columnIndex]) {
        columnIndex++;
        continue;
      }

      let best = null;
      for (let rowEnd = rowIndex + 1; rowEnd <= rowCount; rowEnd++) {
        const yTop = ys[rowIndex];
        const yBottom = ys[rowEnd];
        if (!vectorHorizontalCovers(vectorLines, yTop, xs[columnIndex], xs[columnIndex + 1]) ||
            !vectorHorizontalCovers(vectorLines, yBottom, xs[columnIndex], xs[columnIndex + 1])) continue;
        for (let columnEnd = columnIndex + 1; columnEnd <= columnCount; columnEnd++) {
          const x1 = xs[columnIndex];
          const x2 = xs[columnEnd];
          if (!vectorHorizontalCovers(vectorLines, yTop, x1, x2) ||
              !vectorHorizontalCovers(vectorLines, yBottom, x1, x2) ||
              !vectorVerticalCovers(vectorLines, x1, yBottom, yTop) ||
              !vectorVerticalCovers(vectorLines, x2, yBottom, yTop)) continue;
          if (!vectorCellHasNoInternalDivider(
            vectorLines, x1, x2, yBottom, yTop, xs, ys,
            rowIndex, rowEnd, columnIndex, columnEnd
          )) continue;

          let overlapsOccupied = false;
          for (let r = rowIndex; r < rowEnd; r++) {
            for (let c = columnIndex; c < columnEnd; c++) {
              if (occupied[r][c]) overlapsOccupied = true;
            }
          }
          if (overlapsOccupied) continue;
          const area = (rowEnd - rowIndex) * (columnEnd - columnIndex);
          if (!best || area > best.area) {
            best = {
              rowIndex,
              columnIndex,
              rowSpan: rowEnd - rowIndex,
              columnSpan: columnEnd - columnIndex,
              x1,
              x2,
              yTop,
              yBottom,
              area
            };
          }
        }
      }
      if (!best) return null;

      const cellRuns = extractRunsForVectorCell(rows, best);
      const cellText = cellRuns.map(run => run.text).join('');
      const cellImages = (imagePlacements || []).filter(image => {
        const imageId = String(image?.sourceId || '');
        if (imageId && assignedImageIds.has(imageId)) return false;
        const centerX = (Number(image?.x) + Number(image?.right ?? (Number(image?.x) + Number(image?.widthPoints)))) / 2;
        const centerY = Number(image?.y) - Number(image?.heightPoints) / 2;
        return Number.isFinite(centerX) && Number.isFinite(centerY) &&
          centerX >= best.x1 - 1 && centerX <= best.x2 + 1 &&
          centerY >= best.yBottom - 1 && centerY <= best.yTop + 1;
      });
      for (const image of cellImages) {
        if (image?.sourceId) assignedImageIds.add(String(image.sourceId));
      }
      const descriptor = {
        ...best,
        text: cellText,
        runs: cellRuns,
        images: cellImages
      };
      gridRows[rowIndex].push(descriptor);
      textRows[rowIndex][columnIndex] = cellText;
      for (let r = rowIndex; r < rowIndex + best.rowSpan; r++) {
        for (let c = columnIndex; c < columnIndex + best.columnSpan; c++) {
          occupied[r][c] = true;
        }
      }
      cellCount++;
      columnIndex += best.columnSpan;
    }
  }

  if (cellCount < 4) return null;
  const tableRows = gridRows.map((cells, rowIndex) => cells
    .slice()
    .sort((a, b) => a.columnIndex - b.columnIndex)
    .map(cell => ({
      ...cell,
      widthPoints: cell.x2 - cell.x1
    })));
  const flatItems = (rows || []).flatMap(row => row.items || [])
    .filter(item => Number(item.x) >= grid.left - 2 && Number(item.x) <= grid.right + 2 &&
      Number(item.y) >= grid.bottom - 2 && Number(item.y) <= grid.top + 2);
  const bodySize = medianSize(rows || []);
  return {
    type: 'table',
    source: 'vector-grid',
    x: grid.left,
    right: grid.right,
    y: grid.top,
    lastY: grid.bottom,
    size: bodySize,
    anchors: xs.slice(0, -1),
    gridColumnCount: columnCount,
    rowHeightsPoints: ys.slice(0, -1).map((top, index) => Math.max(1, top - ys[index + 1])),
    rows: textRows,
    gridRows: tableRows,
    vectorCellCount: cellCount,
    vectorTextItemCount: flatItems.length,
    embeddedImageIds: [...assignedImageIds]
  };
}

function geometryRowsToBlocks(rows, options = {}) {
  const prepared = (rows || []).map(row => ({
    y: Number(row.y) || 0,
    size: Number(row.size) || 10,
    segments: segmentRow(row)
  })).filter(row => row.segments.length);
  if (!prepared.length) return [];
  const body = Number(options.bodySize) || medianSize(prepared);
  const blocks = [];
  let index = 0;
  while (index < prepared.length) {
    // Collect a run of multi-segment (candidate table) rows.
    let end = index;
    while (
      end < prepared.length &&
      prepared[end].segments.length >= 2 &&
      (end === index || (
        prepared[end - 1].y - prepared[end].y <= Math.max(
          MAX_TABLE_ROW_GAP,
          (prepared[end - 1].size || 10) * 4,
          (prepared[end].size || 10) * 4
        )
      ))
    ) end++;
    const run = prepared.slice(index, end);
    let emittedRun = 0;
    if (run.length >= MIN_TABLE_ROWS) {
      const anchors = clusterColumns(run.map(row => row.segments));
      if (anchors.length >= 2) {
        const fitting = run.filter(row =>
          row.segments.length >= 2 &&
          row.segments.every(segment => anchors.some(anchor => Math.abs(anchor.center - segment.start) <= COLUMN_TOLERANCE * 2))
        );
        if (fitting.length >= MIN_TABLE_ROWS) {
          const tableRows = fitting.map(row => assignToColumns(row.segments, anchors));
          const cellRuns = fitting.map(row =>
            assignStyledSegmentsToColumns(row.segments, anchors)
          );
          blocks.push({
            type: 'table',
            anchors: anchors.map(anchor => anchor.center),
            x: anchors[0].center,
            y: fitting[0].y,
            lastY: fitting[fitting.length - 1].y,
            right: Math.max(...fitting.flatMap(row => row.segments.map(segment => segment.end))),
            rows: tableRows,
            cellRuns,
            size: Math.max(...fitting.map(row => row.size))
          });
          emittedRun = tableRows.length;
          const lastFitted = fitting[fitting.length - 1];
          index = prepared.indexOf(lastFitted) + 1;
        }
      }
    }
    if (emittedRun === 0) {
      const row = prepared[index];
      const text = row.segments.map(segment => segment.text.trim()).filter(Boolean).join('\t');
      const ratio = row.size / body;
      const headingText = text.trim();
      const numberedHeading = /^\s*\d{1,2}\s*[.)]\s*[\p{Lu}]/u.test(headingText) && headingText.length <= 72;
      const uppercaseHeading = headingText.length <= 80 && /[\p{Lu}]/u.test(headingText) &&
        headingText === headingText.toLocaleUpperCase() && ratio >= 1.22;
      const explicitSectionHeading = /^(?:SCHEDULE|DAFTAR|LAMPIRAN|BAB|CHAPTER|SECTION)\b/u.test(headingText);
      const shortTitleHeading = headingText.length <= 42 &&
        headingText.split(/\s+/).length <= 6 && !/[.!?:;,]$/.test(headingText) && ratio >= 1.22;
      if (row.segments.length === 1 && text.trim().length <= 120 &&
          (numberedHeading || uppercaseHeading || explicitSectionHeading || shortTitleHeading)) {
        const level = numberedHeading ? 3 : (uppercaseHeading && ratio >= 1.6 ? 1 : ratio >= 1.32 ? 2 : 3);
        const headingSize = numberedHeading ? Math.min(row.size, body * 1.2) : row.size;
        blocks.push({
          type: 'heading',
          level,
          text: text.trim(),
          size: headingSize,
          x: row.segments[0].start,
          y: row.y,
          lastY: row.y,
          right: row.segments[row.segments.length - 1].end,
          runs: segmentsToRuns(row.segments)
        });
      } else {
        blocks.push({
          type: 'paragraph',
          text: text.replace(/\t/g, '  ').trim(),
          size: row.size,
          x: row.segments[0].start,
          y: row.y,
          lastY: row.y,
          right: row.segments[row.segments.length - 1].end,
          runs: segmentsToRuns(row.segments)
        });
      }
      index++;
    }
  }
  return blocks;
}

function geometryRowsToEditableBlocks(rows, vectorLines = [], imagePlacements = []) {
  const regions = geometryRowsToRegions(rows);
  const output = [];
  const embeddedImageIds = new Set();

  const blocksForRegion = region => {
    const vectorTable = vectorLines.length
      ? vectorLinesToTableBlock(region.rows, vectorLines, imagePlacements)
      : null;
    for (const imageId of vectorTable?.embeddedImageIds || []) embeddedImageIds.add(String(imageId));
    if (!vectorTable) {
      return mergeParagraphLines(
        geometryRowsToBlocks(region.rows, { bodySize: region.bodySize })
      );
    }

    const outsideRows = region.rows.map(row => ({
      ...row,
      items: (row.items || []).filter(item => {
        const centerX = (Number(item.x) || 0) + (Number(item.width) || 0) / 2;
        const baseline = Number(item.y ?? row.y);
        return centerX < vectorTable.x - 1.5 ||
          centerX > vectorTable.right + 1.5 ||
          baseline < vectorTable.lastY - 2 ||
          baseline > vectorTable.y + 2;
      })
    })).filter(row => row.items.length);

    return [
      ...mergeParagraphLines(
        geometryRowsToBlocks(outsideRows, { bodySize: region.bodySize })
      ),
      vectorTable
    ];
  };

  let regionIndex = 0;
  while (regionIndex < regions.length) {
    const region = regions[regionIndex];
    if (Number.isInteger(region.columnGroupId)) {
      const group = [];
      while (
        regionIndex < regions.length &&
        regions[regionIndex].columnGroupId === region.columnGroupId
      ) {
        group.push(regions[regionIndex]);
        regionIndex++;
      }
      const columns = Array.from({ length: region.columnCount || 2 }, () => []);
      for (const member of group) {
        const columnIndex = Math.max(0, Math.min(columns.length - 1, Number(member.columnIndex) || 0));
        columns[columnIndex].push(...blocksForRegion(member));
      }
      for (const column of columns) {
        column.sort((a, b) => (Number(b.y) || 0) - (Number(a.y) || 0));
      }
      const bounds = region.columnBounds || [];
      const validBounds = bounds.filter(item =>
        Number.isFinite(Number(item?.left)) && Number.isFinite(Number(item?.right))
      );
      const allBlocks = columns.flat();
      const left = validBounds.length
        ? Math.min(...validBounds.map(item => Number(item.left)))
        : Math.min(...allBlocks.map(item => Number(item.x) || 0));
      const right = validBounds.length
        ? Math.max(...validBounds.map(item => Number(item.right)))
        : Math.max(...allBlocks.map(item => Number(item.right) || 0));
      const yValues = allBlocks.map(item => Number(item.y)).filter(Number.isFinite);
      const bottomValues = allBlocks.map(item =>
        Number.isFinite(Number(item.lastY)) ? Number(item.lastY) : Number(item.y)
      ).filter(Number.isFinite);
      output.push({
        type: 'columns',
        columns,
        columnBounds: validBounds,
        columnGapPoints: Math.max(0, Number(region.columnGapPoints) || 0),
        x: Number.isFinite(left) ? left : 36,
        right: Number.isFinite(right) ? right : 576,
        y: yValues.length ? Math.max(...yValues) : 0,
        lastY: bottomValues.length ? Math.min(...bottomValues) : 0,
        size: medianSize(allBlocks.map(block => ({ size: block.size || 11 })))
      });
      continue;
    }

    output.push(...blocksForRegion(region));
    regionIndex++;
  }

  for (const image of imagePlacements || []) {
    if (image?.sourceId && embeddedImageIds.has(String(image.sourceId))) continue;
    if (!image?.data || !Number.isFinite(Number(image.x)) ||
        !Number.isFinite(Number(image.y)) ||
        !Number.isFinite(Number(image.widthPoints)) ||
        !Number.isFinite(Number(image.heightPoints))) continue;
    output.push({ ...image, type: 'image' });
  }
  return output.sort((a, b) => (Number(b.y) || 0) - (Number(a.y) || 0));
}

function joinParagraphLineText(previousText, nextText) {
  const previous = String(previousText || '').trimEnd();
  const next = String(nextText || '').trimStart();
  if (!previous) return next;
  if (!next) return previous;

  const previousHyphenatedWord = previous.match(/([\p{L}]+)-$/u)?.[1] || '';
  const nextFirstWord = next.match(/^([\p{L}]+)/u)?.[1] || '';
  if (previousHyphenatedWord && /^[\p{Ll}]/u.test(next)) {
    // Repeated compounds such as "tanda-" + "tanda" keep their hyphen.
    if (previousHyphenatedWord.toLocaleLowerCase() === nextFirstWord.toLocaleLowerCase()) {
      return previous + next;
    }
    // A line-break hyphen inside a word is not part of the resulting word.
    return previous.slice(0, -1) + next;
  }
  return previous + ' ' + next;
}

function runsForParagraphBlock(block) {
  if (Array.isArray(block?.runs) && block.runs.length) {
    return block.runs.map(run => ({ ...run }));
  }
  return [{
    text: String(block?.text || ''),
    bold: false,
    italics: false,
    fontFamily: 'Arial'
  }].filter(run => run.text);
}

function mergeParagraphRuns(previous, next) {
  const left = runsForParagraphBlock(previous);
  const right = runsForParagraphBlock(next);
  const previousText = String(previous?.text || '').trimEnd();
  const nextText = String(next?.text || '').trimStart();
  const previousHyphenatedWord = previousText.match(/([\p{L}]+)-$/u)?.[1] || '';
  const nextFirstWord = nextText.match(/^([\p{L}]+)/u)?.[1] || '';
  const joinsInsideWord = previousHyphenatedWord && /^[\p{Ll}]/u.test(nextText);
  const repeatedCompound = joinsInsideWord &&
    previousHyphenatedWord.toLocaleLowerCase() === nextFirstWord.toLocaleLowerCase();
  const removeLineBreakHyphen = joinsInsideWord && !repeatedCompound;

  if (removeLineBreakHyphen) {
    for (let index = left.length - 1; index >= 0; index--) {
      const run = left[index];
      if (!run.text) continue;
      run.text = run.text.replace(/-$/, '');
      if (!run.text) left.splice(index, 1);
      break;
    }
  }

  const combined = left.map(run => ({ ...run }));
  if (!removeLineBreakHyphen && !repeatedCompound && previousText && nextText) {
    const style = right[0] || {};
    appendStyledRun(combined, ' ', style);
  }
  for (const run of right) appendStyledRun(combined, run.text, run);
  return combined;
}

function mergeParagraphLines(blocks, options = {}) {
  const source = Array.isArray(blocks) ? blocks : [];
  const paragraphRights = source
    .filter(block => block?.type === 'paragraph' && Number.isFinite(Number(block.right)))
    .map(block => Number(block.right));
  const rightEdge = Number.isFinite(Number(options.rightEdge))
    ? Number(options.rightEdge)
    : (paragraphRights.length ? Math.max(...paragraphRights) : null);
  if (rightEdge === null) return source.map(block => ({ ...block }));

  const merged = [];
  for (const original of source) {
    const block = { ...original };
    const previous = merged[merged.length - 1];
    if (!previous || previous.type !== 'paragraph' || block.type !== 'paragraph') {
      merged.push(block);
      continue;
    }

    const previousSize = Number(previous.size) || 11;
    const currentSize = Number(block.size) || 11;
    const referenceSize = Math.max(previousSize, currentSize);
    const sizeMatches = Math.abs(previousSize - currentSize) < 0.8;
    const previousBaseline = Number.isFinite(Number(previous.lastY))
      ? Number(previous.lastY)
      : Number(previous.y);
    const currentBaseline = Number(block.y);
    const baselineGap = previousBaseline - currentBaseline;
    const baselineMatches = baselineGap > 0 && baselineGap < 1.8 * referenceSize;
    const previousX = Number(previous.x) || 0;
    const currentX = Number(block.x) || 0;
    const sameLeftEdge = Math.abs(previousX - currentX) <= 3;
    const reasonableIndent = currentX > previousX && currentX - previousX <= 24;
    const previousRight = Number(previous.right);
    const nearlyFullLine = Number.isFinite(previousRight) &&
      rightEdge - previousRight <= Math.max(18, referenceSize * 2.2);

    if (!sizeMatches || !baselineMatches ||
        (!sameLeftEdge && !reasonableIndent) || !nearlyFullLine) {
      merged.push(block);
      continue;
    }

    previous.runs = mergeParagraphRuns(previous, block);
    previous.text = joinParagraphLineText(previous.text, block.text);
    previous.right = Number.isFinite(Number(block.right))
      ? Number(block.right)
      : previous.right;
    previous.lastY = Number.isFinite(Number(block.lastY))
      ? Number(block.lastY)
      : currentBaseline;
    previous.lineCount = (Number(previous.lineCount) || 1) + (Number(block.lineCount) || 1);
  }
  return merged;
}

// Text-line fallback for non-geometric sources (txt, office, OCR):
// split on tabs / 2+ spaces; consecutive equal-cell lines form tables.
function textLinesToBlocks(lines) {
  const prepared = (lines || [])
    .map(line => String(line).replace(/\r/g, ''))
    .filter(line => line.trim());
  const blocks = [];
  let index = 0;
  while (index < prepared.length) {
    const cellsOf = line => {
      if (line.includes('\t')) return line.split('\t').map(cell => cell.trim());
      if (/\S {2,}\S/.test(line)) return line.trim().split(/ {2,}/);
      return null;
    };
    const first = cellsOf(prepared[index]);
    if (first && first.length >= 2) {
      const tableRows = [];
      let cursor = index;
      while (cursor < prepared.length) {
        const cells = cellsOf(prepared[cursor]);
        if (!cells || cells.length !== first.length) break;
        tableRows.push(cells);
        cursor++;
      }
      if (tableRows.length >= MIN_TABLE_ROWS) {
        blocks.push({ type: 'table', anchors: [], rows: tableRows, size: 11 });
        index = cursor;
        continue;
      }
    }
    const line = prepared[index];
    const trimmed = line.trim();
    const isMarkdownHeading = /^#{1,3}\s/.test(trimmed);
    const isAllCaps = trimmed.length <= 80 && /[A-Z]/.test(trimmed) &&
      trimmed === trimmed.toUpperCase() && !/[.!?]$/.test(trimmed) && trimmed.split(/\s+/).length <= 10;
    if (isMarkdownHeading || isAllCaps) {
      blocks.push({
        type: 'heading',
        level: (trimmed.match(/^#+/) || ['##'])[0].length || 1,
        text: trimmed.replace(/^#+\s*/, ''),
        size: 16
      });
    } else {
      blocks.push({ type: 'paragraph', text: trimmed, size: 11 });
    }
    index++;
  }
  return blocks;
}

function paragraphHasImageRun(block) {
  const children = [
    ...(Array.isArray(block.children) ? block.children : []),
    ...(Array.isArray(block.runs) ? block.runs : [])
  ];
  return block.containsImage === true || block.type === 'image' ||
    children.some(child => child && (
      child.type === 'image' || child.constructor?.name === 'ImageRun'
    ));
}

function toDocxTextRuns(runs, pointSize, fallbackText = '') {
  const source = Array.isArray(runs) && runs.length
    ? runs
    : [{ text: String(fallbackText ?? ''), fontFamily: 'Arial' }];
  const mapped = source.filter(run => String(run?.text ?? '') !== '').map(run => new TextRun({
    text: String(run.text),
    bold: run.bold === true,
    italics: run.italics === true,
    font: ['Arial', 'Times New Roman', 'Courier New'].includes(run.fontFamily)
      ? run.fontFamily
      : 'Arial',
    size: Math.round(pointSize * 2),
    ...(run.color ? { color: String(run.color).replace(/^#/, '').slice(0, 6) } : {})
  }));
  return mapped.length ? mapped : [new TextRun({
    text: String(fallbackText ?? ''),
    font: 'Arial',
    size: Math.round(pointSize * 2)
  })];
}

function docxElementForBlock(block, spacingBefore = 0, layout = {}) {
  const pointSize = Math.max(8, Math.min(40, Number(block.size) || 11));
  const marginLeft = Number(layout.marginLeft) || 36;
  const positionIndent = Number.isFinite(Number(block.x))
    ? Math.max(0, Math.round((Number(block.x) - marginLeft) * 20))
    : 0;
  const paragraphSpacing = {
    before: Math.max(0, Math.round(spacingBefore * 20)),
    after: 0
  };
  if (!paragraphHasImageRun(block)) {
    paragraphSpacing.line = Math.round(pointSize * 0.95 * 20);
    paragraphSpacing.lineRule = 'exact';
  }

  if (block.type === 'image') {
    const widthPx = Math.max(1, Math.round(Number(block.widthPoints) * 96 / 72));
    const heightPx = Math.max(1, Math.round(Number(block.heightPoints) * 96 / 72));
    return new Paragraph({
      indent: { left: positionIndent },
      spacing: paragraphSpacing,
      children: [new ImageRun({
        type: 'png',
        data: block.data,
        transformation: { width: widthPx, height: heightPx }
      })]
    });
  }

  if (block.type === 'heading') {
    const level = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][Math.min(3, block.level) - 1];
    // Word's built-in Heading styles inherit the document theme (often blue).
    // PDF color metadata is not yet decoded, so retain the neutral source default.
    const headingRuns = runsForParagraphBlock(block).map(run => ({
      ...run,
      color: run.color || '111111'
    }));
    return new Paragraph({
      heading: level,
      indent: { left: positionIndent },
      spacing: paragraphSpacing,
      children: toDocxTextRuns(headingRuns, pointSize, block.text)
    });
  }
  if (block.type === 'paragraph') {
    return new Paragraph({
      indent: { left: positionIndent },
      spacing: paragraphSpacing,
      children: toDocxTextRuns(block.runs, pointSize, block.text)
    });
  }

  if (block.type === 'columns') {
    const sourceBounds = Array.isArray(block.columnBounds) ? block.columnBounds : [];
    const leftBounds = sourceBounds[0] || {};
    const rightBounds = sourceBounds[1] || {};
    const leftContentWidth = Math.max(72, Number(leftBounds.right) - Number(leftBounds.left) || 216);
    const rightContentWidth = Math.max(72, Number(rightBounds.right) - Number(rightBounds.left) || 216);
    const columnGap = Math.max(0, Math.min(96, Number(block.columnGapPoints) || 24));
    const halfGapTwips = Math.round(columnGap * 10);
    const leftWidthTwips = Math.round((leftContentWidth + columnGap / 2) * 20);
    const rightWidthTwips = Math.round((rightContentWidth + columnGap / 2) * 20);
    const tableWidthTwips = leftWidthTwips + rightWidthTwips;
    const noBorder = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
    const noBorders = {
      top: noBorder, bottom: noBorder, left: noBorder, right: noBorder,
      insideHorizontal: noBorder, insideVertical: noBorder
    };
    const buildColumnChildren = (sourceBlocks, contentWidth) => {
      const ordered = (sourceBlocks || []).slice()
        .sort((a, b) => (Number(b.y) || 0) - (Number(a.y) || 0));
      let previous = null;
      return ordered.map(child => {
        const childSize = Math.max(8, Math.min(40, Number(child.size) || 11));
        let spacingBefore = 0;
        if (previous) {
          const previousSize = Math.max(8, Math.min(40, Number(previous.size) || 11));
          const previousBaseline = Number.isFinite(Number(previous.lastY))
            ? Number(previous.lastY) : Number(previous.y) || 0;
          const currentBaseline = Number(child.y) || 0;
          spacingBefore = Math.max(0,
            previousBaseline - currentBaseline - previousSize * 0.2 - childSize * 0.8
          );
        }
        previous = child;
        const cellBlock = {
          ...child,
          x: 0,
          right: contentWidth
        };
        return docxElementForBlock(cellBlock, spacingBefore, {
          marginLeft: 0,
          contentWidthPoints: contentWidth
        });
      }).filter(Boolean);
    };
    const leftChildren = buildColumnChildren(block.columns?.[0], leftContentWidth);
    const rightChildren = buildColumnChildren(block.columns?.[1], rightContentWidth);
    const emptyCellParagraph = () => new Paragraph({ children: [new TextRun({ text: '' })] });
    const leftCell = new TableCell({
      width: { size: leftWidthTwips, type: WidthType.DXA },
      margins: { top: 0, bottom: 0, left: 0, right: halfGapTwips },
      borders: noBorders,
      children: leftChildren.length ? leftChildren : [emptyCellParagraph()]
    });
    const rightCell = new TableCell({
      width: { size: rightWidthTwips, type: WidthType.DXA },
      margins: { top: 0, bottom: 0, left: halfGapTwips, right: 0 },
      borders: noBorders,
      children: rightChildren.length ? rightChildren : [emptyCellParagraph()]
    });
    return new Table({
      width: { size: tableWidthTwips, type: WidthType.DXA },
      indent: { size: 0, type: WidthType.DXA },
      layout: TableLayoutType.FIXED,
      borders: noBorders,
      rows: [new TableRow({ children: [leftCell, rightCell] })]
    });
  }

  const columnCount = Math.max(1, (block.rows?.[0] || []).length);
  const defaultAvailableWidth = Math.max(columnCount * 720, Math.round(
    (Number(layout.contentWidthPoints) || 540) * 20
  ));
  const requestedTableWidth = Number(block.tableWidthPoints);
  const availableWidth = Number.isFinite(requestedTableWidth) && requestedTableWidth > 0
    ? Math.min(defaultAvailableWidth, Math.max(columnCount * 720, Math.round(requestedTableWidth * 20)))
    : defaultAvailableWidth;
  const columnWidths = [];
  let assignedWidth = 0;
  for (let column = 0; column < columnCount; column++) {
    if (column === columnCount - 1) {
      columnWidths.push(Math.max(720, availableWidth - assignedWidth));
      break;
    }
    const anchor = Number(block.anchors?.[column]);
    const nextAnchor = Number(block.anchors?.[column + 1]);
    const anchoredWidth = Number.isFinite(anchor) && Number.isFinite(nextAnchor) && nextAnchor > anchor
      ? Math.round((nextAnchor - anchor) * 20)
      : Math.round(availableWidth / columnCount);
    const width = Math.max(720, anchoredWidth);
    columnWidths.push(width);
    assignedWidth += width;
  }

  const totalWidth = columnWidths.reduce((sum, value) => sum + value, 0);
  if (totalWidth > availableWidth) {
    const shrink = availableWidth / totalWidth;
    let used = 0;
    for (let column = 0; column < columnCount; column++) {
      const width = column === columnCount - 1
        ? availableWidth - used
        : Math.max(720, Math.round(columnWidths[column] * shrink));
      columnWidths[column] = width;
      used += width;
    }
  } else if (totalWidth < availableWidth) {
    columnWidths[columnWidths.length - 1] += availableWidth - totalWidth;
  }

  const neutralBorder = {
    style: BorderStyle.SINGLE,
    size: 4,
    color: 'B7B7B7'
  };
  const cellBorders = {
    top: neutralBorder,
    bottom: neutralBorder,
    left: neutralBorder,
    right: neutralBorder
  };

  return new Table({
    width: { size: availableWidth, type: WidthType.DXA },
    indent: { size: positionIndent, type: WidthType.DXA },
    margins: { top: 0, bottom: 0, left: 35, right: 35 },
    columnWidths,
    borders: {
      top: neutralBorder,
      bottom: neutralBorder,
      left: neutralBorder,
      right: neutralBorder,
      insideHorizontal: neutralBorder,
      insideVertical: neutralBorder
    },
    rows: (Array.isArray(block.gridRows) ? block.gridRows : block.rows || []).map((cells, rowIndex) => new TableRow({
      ...(Array.isArray(block.gridRows) && Number(block.rowHeightsPoints?.[rowIndex]) > 0
        ? {
          height: {
            value: Math.round(
              Number(block.rowHeightsPoints[rowIndex]) *
              Math.max(0.85, Math.min(1, Number(block.rowHeightScale) || 1)) * 20
            ),
            rule: HeightRule.ATLEAST
          }
        }
        : {}),
      children: Array.isArray(block.gridRows)
        ? cells.filter(Boolean).map(cell => {
          const start = Math.max(0, Number(cell.columnIndex) || 0);
          const span = Math.max(1, Number(cell.columnSpan) || 1);
          const spanWidth = columnWidths.slice(start, start + span)
            .reduce((sum, value) => sum + value, 0);
          const cellChildren = [];
          if (String(cell.text || '').trim() || (Array.isArray(cell.runs) && cell.runs.length)) {
            cellChildren.push(new Paragraph({
              spacing: { before: 0, after: 0 },
              children: toDocxTextRuns(cell.runs, pointSize, cell.text)
            }));
          }
          for (const image of cell.images || []) {
            const cellWidthPoints = Math.max(1, Number(cell.x2) - Number(cell.x1));
            const cellHeightPoints = Math.max(1, Number(cell.yTop) - Number(cell.yBottom));
            const imageWidthPoints = Math.max(1, Number(image.widthPoints) || 1);
            const imageHeightPoints = Math.max(1, Number(image.heightPoints) || 1);
            const imageScale = Math.min(
              1,
              cellWidthPoints / imageWidthPoints,
              cellHeightPoints / imageHeightPoints
            );
            cellChildren.push(new Paragraph({
              alignment: 'center',
              spacing: { before: 0, after: 0 },
              children: [new ImageRun({
                type: 'png',
                data: image.data,
                transformation: {
                  width: Math.max(1, Math.round(imageWidthPoints * imageScale * 96 / 72)),
                  height: Math.max(1, Math.round(imageHeightPoints * imageScale * 96 / 72))
                }
              })]
            }));
          }
          if (!cellChildren.length) {
            cellChildren.push(new Paragraph({ children: [new TextRun({ text: '' })] }));
          }
          return new TableCell({
            width: { size: spanWidth, type: WidthType.DXA },
            ...(span > 1 ? { columnSpan: span } : {}),
            ...(Number(cell.rowSpan) > 1 ? { rowSpan: Number(cell.rowSpan) } : {}),
            borders: cellBorders,
            children: cellChildren
          });
        })
        : Array.from({ length: columnCount }, (_, columnIndex) => {
          const cellText = String(cells?.[columnIndex] ?? '');
          const cellRuns = block.cellRuns?.[rowIndex]?.[columnIndex];
          const cellImages = block.cellImages?.[rowIndex]?.[columnIndex] || [];
          const cellChildren = [];
          if (cellText.trim() || (Array.isArray(cellRuns) && cellRuns.length)) {
            cellChildren.push(new Paragraph({
              spacing: { before: 0, after: 0 },
              children: toDocxTextRuns(cellRuns, pointSize, cellText)
            }));
          }
          for (const image of cellImages) {
            const imageWidth = Math.max(1, Number(image.widthPoints) || 1);
            const imageHeight = Math.max(1, Number(image.heightPoints) || 1);
            const maxWidth = Math.max(1, columnWidths[columnIndex] / 20 - 6);
            const scale = Math.min(1, maxWidth / imageWidth);
            cellChildren.push(new Paragraph({
              alignment: 'center',
              spacing: { before: 0, after: 0 },
              children: [new ImageRun({
                type: 'png',
                data: image.data,
                transformation: {
                  width: Math.max(1, Math.round(imageWidth * scale * 96 / 72)),
                  height: Math.max(1, Math.round(imageHeight * scale * 96 / 72))
                }
              })]
            }));
          }
          if (!cellChildren.length) cellChildren.push(new Paragraph({ children: [new TextRun({ text: '' })] }));
          return new TableCell({
            width: { size: columnWidths[columnIndex], type: WidthType.DXA },
            borders: cellBorders,
            children: cellChildren
          });
        })
    }))
  });
}

function docxSectionForBlocks(blocks, page, index, totalPages = 1) {
  const rawWidthPoints = page && page.widthPoints !== undefined && page.widthPoints !== null ? page.widthPoints : 612;
  const rawHeightPoints = page && page.heightPoints !== undefined && page.heightPoints !== null ? page.heightPoints : 792;
  const widthPoints = Number(rawWidthPoints);
  const heightPoints = Number(rawHeightPoints);
  if (!Number.isFinite(widthPoints) || widthPoints <= 0 ||
      !Number.isFinite(heightPoints) || heightPoints <= 0) {
    throw new Error(
      'Dimensi halaman ' + (index + 1) + ' tidak valid untuk DOCX. ' +
      'Lebar=' + String(rawWidthPoints) + ' pt, tinggi=' + String(rawHeightPoints) +
      ' pt. Ukuran halaman harus berupa angka positif; sumber PDF perlu diperiksa.'
    );
  }
  const printableMinimum = 36;
  const sourceBlocks = (blocks || []).filter(block => block && block.type !== 'pageImage');
  const footerBlocks = sourceBlocks.filter(block => block.type === 'paragraph' &&
    (/^\s*SPECIMEN\b/i.test(String(block.text || '')) || /\bPage\s*\d+.*\d+\s*$/i.test(String(block.text || ''))));
  const positionedBlocks = sourceBlocks.filter(block => !footerBlocks.includes(block));
  const footerText = footerBlocks.map(block => String(block.text || '')
    .replace(/\s*Page\s*\d+.*$/i, '').trim()).filter(Boolean).join(' ');
  const pageLabel = totalPages > 1 ? `Page ${index + 1} of ${totalPages}` : `Page ${index + 1}`;
  const footer = footerText ? new Footer({
    children: [new Paragraph({
      alignment: 'center',
      spacing: { before: 0, after: 0 },
      children: [new TextRun({ text: footerText + '    ' + pageLabel, size: 12 })]
    })]
  }) : null;
  const xValues = positionedBlocks
    .map(block => Number(block.x))
    .filter(Number.isFinite);
  const rightValues = positionedBlocks
    .map(block => Number(block.right))
    .filter(Number.isFinite);
  const topValues = [];
  const bottomValues = [];

  for (const block of positionedBlocks) {
    const y = Number(block.y);
    if (!Number.isFinite(y)) continue;
    if (block.type === 'image') {
      const imageHeight = Math.max(1, Number(block.heightPoints) || 1);
      topValues.push(heightPoints - y);
      bottomValues.push(y - imageHeight);
      continue;
    }
    const pointSize = Math.max(8, Math.min(40, Number(block.size) || 11));
    const lastY = Number.isFinite(Number(block.lastY)) ? Number(block.lastY) : y;
    topValues.push(heightPoints - y - pointSize * 0.8);
    bottomValues.push(lastY - pointSize * 0.2);
  }

  const marginLeft = Math.max(printableMinimum, xValues.length ? Math.min(...xValues) : printableMinimum);
  const maxRight = rightValues.length ? Math.max(...rightValues) : widthPoints - printableMinimum;
  const marginRight = Math.max(printableMinimum, widthPoints - maxRight);
  // Vertical whitespace is already represented by paragraph spacingBefore.
  // Reusing the source's full top/bottom whitespace as section margins would
  // count it twice and can push the final paragraph onto a new Word page.
  const verticalSafetyMargin = 18;
  const contentTop = topValues.length ? Math.min(...topValues) : verticalSafetyMargin;
  const contentBottom = bottomValues.length ? Math.min(...bottomValues) : verticalSafetyMargin;
  const marginTop = Math.max(0, Math.min(verticalSafetyMargin, contentTop - 6));
  const marginBottom = Math.max(0, Math.min(4, contentBottom - 2));
  const layout = {
    marginLeft,
    contentWidthPoints: Math.max(72, widthPoints - marginLeft - marginRight)
  };

  const positioned = [];
  let previousBottom = marginTop;
  for (const block of positionedBlocks) {
    const pointSize = Math.max(8, Math.min(40, Number(block.size) || 11));
    let spacingBefore = 6;
    if (Number.isFinite(Number(block.y))) {
      if (block.type === 'image') {
        const imageTop = Math.max(marginTop, heightPoints - Number(block.y));
        spacingBefore = Math.max(0, imageTop - previousBottom);
        previousBottom = imageTop + Math.max(1, Number(block.heightPoints) || 1);
      } else {
        const topOfGlyph = Math.max(marginTop, heightPoints - Number(block.y) - pointSize * 0.8);
        spacingBefore = Math.max(0, topOfGlyph - previousBottom);
        const lastY = Number.isFinite(Number(block.lastY)) ? Number(block.lastY) : Number(block.y);
        previousBottom = Math.max(topOfGlyph, heightPoints - lastY + pointSize * 0.2);
      }
    } else {
      previousBottom += pointSize * 1.15 + spacingBefore;
    }
    if (block.type === 'table') {
      // The spacer has no image run, so a very small exact line remains safe.
      positioned.push(new Paragraph({
        indent: { left: Math.max(0, Math.round(((Number(block.x) || marginLeft) - marginLeft) * 20)) },
        spacing: { before: Math.round(spacingBefore * 20), after: 0, line: 1, lineRule: 'exact' },
        children: [new TextRun({ text: ' ', size: 2 })]
      }));
      positioned.push(docxElementForBlock(block, 0, layout));
    } else {
      positioned.push(docxElementForBlock(block, spacingBefore, layout));
    }
  }

  return {
    properties: {
      type: index === 0 ? SectionType.CONTINUOUS : SectionType.NEXT_PAGE,
      page: {
        size: {
          width: Math.round((widthPoints > heightPoints ? heightPoints : widthPoints) * 20),
          height: Math.round((widthPoints > heightPoints ? widthPoints : heightPoints) * 20),
          orientation: widthPoints > heightPoints ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT
        },
        margin: {
          top: Math.round(marginTop * 20),
          right: Math.round(marginRight * 20),
          bottom: Math.round(marginBottom * 20),
          left: Math.round(marginLeft * 20),
          header: 18 * 20,
          footer: footer ? 18 * 20 : 0
        }
      }
    },
    ...(footer ? { footers: { default: footer } } : {}),
    children: positioned
  };
}

async function blocksToDocx(pagesBlocks, sourceName, options = {}) {
  const document = new Document({
    creator: 'DocOmni',
    title: path.basename(sourceName),
    subject: 'Editable layout-reconstructed document',
    description: 'Paragraphs, headings and tables rebuilt from the source text positions. Fully editable.',
    sections: pagesBlocks.map(({ blocks, page }, index) => {
      const section = docxSectionForBlocks(blocks.length ? blocks : [
        { type: 'paragraph', text: '', size: 11 }
      ], page, index, pagesBlocks.length);
      return section;
    })
  });
  const buffer = await Packer.toBuffer(document);
  return buffer;
}

function blocksToPptxSlideContent(slide, blocks, pageWidthPoints, pageHeightPoints) {
  let cursor = 0.25; // inches from top
  const pageWidthIn = pageWidthPoints / 72;
  for (const block of blocks) {
    if (block.type === 'image') {
      slide.addImage({
        data: 'data:image/png;base64,' + Buffer.from(block.data).toString('base64'),
        x: Number(block.x) / 72,
        y: (pageHeightPoints - Number(block.y)) / 72,
        w: Number(block.widthPoints) / 72,
        h: Number(block.heightPoints) / 72
      });
      continue;
    }
    if (block.type === 'columns') {
      const bounds = Array.isArray(block.columnBounds) ? block.columnBounds : [];
      (block.columns || []).forEach((column, columnIndex) => {
        const columnBounds = bounds[columnIndex] || {};
        const x = (Number(columnBounds.left) || 0) / 72;
        const width = Math.max(0.5, ((Number(columnBounds.right) || 36) - (Number(columnBounds.left) || 0)) / 72);
        for (const child of column || []) {
          if (child.type === 'image') {
            slide.addImage({
              data: 'data:image/png;base64,' + Buffer.from(child.data).toString('base64'),
              x: Number(child.x) / 72,
              y: (pageHeightPoints - Number(child.y)) / 72,
              w: Number(child.widthPoints) / 72,
              h: Number(child.heightPoints) / 72
            });
            continue;
          }
          if (child.type === 'table') {
            const rows = child.rows.map((cells, rowIndex) => cells.map(text => ({
              text: String(text ?? ''),
              options: { fontSize: 9, bold: rowIndex === 0 }
            })));
            slide.addTable(rows, {
              x, y: (pageHeightPoints - Number(child.y)) / 72,
              w: width, border: { pt: 0.35, color: '999999' }
            });
            continue;
          }
          const isHeading = child.type === 'heading';
          const fontSize = isHeading
            ? Math.min(24, Math.max(13, Math.round(Number(child.size) || 16)))
            : Math.min(16, Math.max(9, Math.round(Number(child.size) || 11)));
          const lineCapacity = Math.max(18, Math.round(width * 12 / (fontSize / 12)));
          const lines = Math.max(1, Math.ceil(String(child.text || '').length / lineCapacity));
          const height = Math.max(0.24, lines * fontSize / 54);
          slide.addText(String(child.text || ''), {
            x, y: (pageHeightPoints - Number(child.y) - fontSize * 0.8) / 72,
            w: width, h: height,
            fontSize, bold: isHeading, color: '111111',
            margin: 0, breakLine: false, valign: 'mid'
          });
        }
      });
      continue;
    }
    if (block.type === 'table') {
      const rows = block.rows.map((cells, rowIndex) => cells.map(text => ({
        text: String(text ?? ''),
        options: { fontSize: 10, bold: rowIndex === 0 }
      })));
      slide.addTable(rows, { x: 0.25, y: cursor, w: pageWidthIn - 0.5, border: { pt: 0.5, color: '999999' } });
      cursor += 0.35 * Math.min(block.rows.length, 12) + 0.2;
      continue;
    }
    const isHeading = block.type === 'heading';
    const fontSize = isHeading ? Math.min(30, Math.max(16, Math.round(block.size * (block.level === 1 ? 1 : 0.9)))) : Math.min(18, Math.max(10, Math.round(block.size)));
    const lines = Math.max(1, Math.ceil(block.text.length / Math.max(20, Math.round((pageWidthIn - 0.5) * 12 / (fontSize / 12)))));
    slide.addText(block.text, {
      x: 0.25, y: cursor, w: pageWidthIn - 0.5, h: Math.max(0.3, lines * fontSize / 54),
      fontSize, bold: isHeading, color: '111111'
    });
    cursor += Math.max(0.3, lines * fontSize / 54) + 0.05;
  }
}

async function blocksToPptx(pagesBlocks, sourceName) {
  const first = pagesBlocks[0] || { page: {} };
  const firstWidth = (Number(first.page.widthPoints) || 612) / 72;
  const firstHeight = (Number(first.page.heightPoints) || 792) / 72;
  const pptx = new PptxGenJS();
  pptx.defineLayout({ name: 'DOCOMNI_EDITABLE_PAGE', width: Math.max(2, firstWidth), height: Math.max(2, firstHeight) });
  pptx.layout = 'DOCOMNI_EDITABLE_PAGE';
  pptx.author = 'DocOmni';
  pptx.subject = 'Editable layout-reconstructed PDF conversion';
  for (const { blocks, page } of pagesBlocks) {
    const slide = pptx.addSlide();
    slide.background = { color: 'FFFFFF' };
    blocksToPptxSlideContent(
      slide,
      blocks,
      Number(page.widthPoints) || 612,
      Number(page.heightPoints) || 792
    );
  }
  return pptx.write({ outputType: 'nodebuffer' });
}

function countTables(pagesBlocks) {
  return pagesBlocks.reduce((sum, { blocks }) => sum + blocks.filter(block => block.type === 'table').length, 0);
}

module.exports = {
  segmentRow,
  tsvToGeometryRows,
  clusterColumns,
  geometryRowsToRegions,
  geometryRowsToBlocks,
  geometryRowsToEditableBlocks,
  vectorLinesToTableBlock,
  findVectorGrid,
  mergeParagraphLines,
  joinParagraphLineText,
  paragraphHasImageRun,
  textLinesToBlocks,
  blocksToDocx,
  blocksToPptx,
  countTables,
  safeBaseName
};
