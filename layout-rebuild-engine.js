// Rebuilds a PDF's visual layout as an EDITABLE document: real Word
// paragraphs, headings, and tables reconstructed from text geometry
// (x/y positions and font sizes), never full-page images.
const path = require('node:path');
const {
  Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell,
  WidthType, ImageRun, SectionType, AlignmentType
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

function segmentRow(row) {
  const items = [...(row.items || [])].sort((a, b) => a.x - b.x);
  const segments = [];
  let current = null;
  for (const item of items) {
    const text = String(item.text ?? '');
    if (!text.trim() && current) { current.text += text; current.end = item.x + (item.width || 0); continue; }
    const start = item.x;
    if (current && start - current.end < SEGMENT_GAP) {
      current.text += (start - current.end >= 1.5 && !current.text.endsWith(' ') ? ' ' : '') + text;
      current.end = start + (item.width || 0);
      current.size = Math.max(current.size, Number(item.size) || 10);
    } else {
      if (current) segments.push(current);
      current = { start, end: start + (item.width || 0), text, size: Number(item.size) || Number(row.size) || 10 };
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

// rows: [{ y, size, items:[{x,width,size,text}] }] sorted top-to-bottom.
// Returns blocks: heading | paragraph | table | pageImage.
function geometryRowsToBlocks(rows, page = {}) {
  const prepared = (rows || []).map(row => ({
    y: Number(row.y) || 0,
    size: Number(row.size) || 10,
    segments: segmentRow(row)
  })).filter(row => row.segments.length);
  if (!prepared.length) {
    return page.image ? [{ type: 'pageImage', image: page.image, widthPoints: page.widthPoints, heightPoints: page.heightPoints }] : [];
  }
  const body = medianSize(prepared);
  const blocks = [];
  let index = 0;
  while (index < prepared.length) {
    // Collect a run of multi-segment (candidate table) rows.
    let end = index;
    while (
      end < prepared.length &&
      prepared[end].segments.length >= 2 &&
      (end === index || prepared[index].y - prepared[end].y <= MAX_TABLE_ROW_GAP * 3)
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
          blocks.push({
            type: 'table',
            anchors: anchors.map(anchor => anchor.center),
            rows: tableRows,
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
      if (row.segments.length === 1 && ratio >= 1.22 && text.trim().length <= 120) {
        const level = ratio >= 1.6 ? 1 : ratio >= 1.32 ? 2 : 3;
        blocks.push({ type: 'heading', level, text: text.trim(), size: row.size });
      } else {
        blocks.push({ type: 'paragraph', text: text.replace(/\t/g, '  ').trim(), size: row.size });
      }
      index++;
    }
  }
  return blocks;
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

function docxElementForBlock(block) {
  if (block.type === 'heading') {
    const level = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][Math.min(3, block.level) - 1];
    return new Paragraph({ heading: level, spacing: { before: 120, after: 60 }, children: [new TextRun({ text: block.text, bold: true })] });
  }
  if (block.type === 'paragraph') {
    return new Paragraph({
      spacing: { before: 0, after: 40 },
      children: [new TextRun({ text: block.text, size: Math.round(Math.max(8, Math.min(40, block.size || 11)) * 2) })]
    });
  }
  if (block.type === 'pageImage') {
    const widthPoints = Number(block.widthPoints) || 612;
    const heightPoints = Number(block.heightPoints) || 792;
    return new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 0, after: 0 },
      children: [new ImageRun({
        type: 'png',
        data: block.image,
        transformation: { width: widthPoints * 96 / 72, height: heightPoints * 96 / 72 }
      })]
    });
  }
  // table
  const columnCount = block.rows[0].length;
  const columnWidths = Array.from({ length: columnCount }, (_, i) => {
    const nextAnchor = (block.anchors && block.anchors[i + 1]) || null;
    const anchor = block.anchors && block.anchors[i];
    if (anchor !== undefined && nextAnchor !== null) return Math.max(900, Math.round((nextAnchor - anchor) * 20));
    return Math.round(12240 / columnCount);
  });
  const total = columnWidths.reduce((sum, value) => sum + value, 0);
  if (total > 12240) {
    const shrink = 12240 / total;
    for (let i = 0; i < columnWidths.length; i++) columnWidths[i] = Math.max(720, Math.round(columnWidths[i] * shrink));
  }
  return new Table({
    width: { size: columnWidths.reduce((a, b) => a + b, 0), type: WidthType.DXA },
    columnWidths,
    rows: block.rows.map((cells, rowIndex) => new TableRow({
      children: cells.map((cell, columnIndex) => new TableCell({
        width: { size: columnWidths[columnIndex], type: WidthType.DXA },
        children: [new Paragraph({
          spacing: { before: 20, after: 20 },
          children: [new TextRun({ text: String(cell ?? ''), bold: rowIndex === 0 })]
        })]
      }))
    }))
  });
}

function docxSectionForBlocks(blocks, page, index) {
  const widthPoints = Number(page.widthPoints) || 612;
  const heightPoints = Number(page.heightPoints) || 792;
  return {
    properties: {
      type: index === 0 ? SectionType.CONTINUOUS : SectionType.NEXT_PAGE,
      page: {
        size: { width: Math.round(widthPoints * 20), height: Math.round(heightPoints * 20) },
        margin: { top: 36, right: 48, bottom: 36, left: 48, header: 0, footer: 0 }
      }
    },
    children: blocks.map(docxElementForBlock)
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
      ], page, index);
      return section;
    })
  });
  const buffer = await Packer.toBuffer(document);
  return buffer;
}

function blocksToPptxSlideContent(slide, blocks, pageWidthPoints) {
  let cursor = 0.25; // inches from top
  const pageWidthIn = pageWidthPoints / 72;
  for (const block of blocks) {
    if (block.type === 'pageImage') {
      const w = Math.min(pageWidthIn - 0.4, Number(block.widthPoints) / 72);
      const h = w * (Number(block.heightPoints) / Number(block.widthPoints || 1));
      slide.addImage({ data: 'data:image/png;base64,' + block.image.toString('base64'), x: 0.2, y: cursor, w, h: Math.min(h, 7) });
      cursor += h + 0.2;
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
    blocksToPptxSlideContent(slide, blocks, Number(page.widthPoints) || 612);
  }
  return pptx.write({ outputType: 'nodebuffer' });
}

function countTables(pagesBlocks) {
  return pagesBlocks.reduce((sum, { blocks }) => sum + blocks.filter(block => block.type === 'table').length, 0);
}

module.exports = {
  segmentRow,
  clusterColumns,
  geometryRowsToBlocks,
  textLinesToBlocks,
  blocksToDocx,
  blocksToPptx,
  countTables,
  safeBaseName
};
