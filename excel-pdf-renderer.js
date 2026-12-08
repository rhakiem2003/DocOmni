const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');

function valueToText(cell) {
  if (!cell) return '';
  const value = cell.value;
  if (value == null) return '';
  if (cell.text != null && String(cell.text).length) return String(cell.text);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    if (Array.isArray(value.richText)) return value.richText.map(part => part.text || '').join('');
    if (value.text != null) return String(value.text);
    if (value.result != null) return String(value.result);
    if (value.formula) return '=' + value.formula;
    if (value.hyperlink) return String(value.text || value.hyperlink);
    return '';
  }
  return String(value);
}

function argbToHex(color, fallback) {
  const raw = String(color?.argb || color?.rgb || '').replace(/^#/, '');
  if (/^[0-9a-f]{8}$/i.test(raw)) return '#' + raw.slice(2);
  if (/^[0-9a-f]{6}$/i.test(raw)) return '#' + raw;
  return fallback;
}

function cellFont(cell) {
  const font = cell.font || {};
  if (font.bold && font.italic) return 'Helvetica-BoldOblique';
  if (font.bold) return 'Helvetica-Bold';
  if (font.italic) return 'Helvetica-Oblique';
  return 'Helvetica';
}

function isCellMergedChild(cell) {
  return Boolean(cell?.isMerged && cell.master && cell.master.address !== cell.address);
}

function columnWidthPoints(column) {
  const characters = Math.max(4, Math.min(60, Number(column?.width) || 10));
  return Math.max(24, Math.min(240, characters * 5.4));
}

async function renderExcelWorkbookToPdf(buffer, sourceName) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  const visibleWorksheets = workbook.worksheets.filter(sheet => sheet.state !== 'hidden' && sheet.state !== 'veryHidden');
  if (!visibleWorksheets.length) {
    throw new Error('Workbook tidak memiliki worksheet yang terlihat untuk diekspor.');
  }

  const chunks = [];
  const document = new PDFDocument({ autoFirstPage: false, compress: true, info: { Title: sourceName, Creator: 'DocOmni' } });
  document.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    document.on('end', resolve);
    document.on('error', reject);
  });

  const pageMargin = 30;
  const topHeaderHeight = 34;
  let pageCount = 0;
  let imageCount = 0;
  let drawingCount = 0;

  function addSheetPage(sheet, pageWidth, layout, horizontalPage, horizontalPageCount, verticalPage) {
    document.addPage({ size: 'A4', layout, margin: pageMargin });
    pageCount += 1;
    document.save();
    document.font('Helvetica-Bold').fontSize(10).fillColor('#1f2937');
    document.text(String(sheet.name || 'Worksheet'), pageMargin, pageMargin - 3, {
      width: pageWidth - pageMargin * 2,
      height: 14,
      ellipsis: true
    });
    document.font('Helvetica').fontSize(7).fillColor('#64748b');
    const continuation = horizontalPageCount > 1
      ? 'Bagian kolom ' + horizontalPage + '/' + horizontalPageCount
      : 'Halaman ' + verticalPage;
    document.text(continuation, pageMargin, pageMargin + 12, {
      width: pageWidth - pageMargin * 2,
      height: 10
    });
    document.restore();
    return pageMargin + topHeaderHeight;
  }

  for (const sheet of visibleWorksheets) {
    const maxRow = Math.max(0, Number(sheet.rowCount) || 0);
    const maxColumn = Math.max(0, Number(sheet.columnCount) || 0);
    if (!maxRow || !maxColumn) continue;

    const columns = [];
    for (let index = 1; index <= maxColumn; index++) {
      const column = sheet.getColumn(index);
      if (column.hidden) continue;
      columns.push({ index, width: columnWidthPoints(column) });
    }
    if (!columns.length) continue;

    const totalWidth = columns.reduce((sum, column) => sum + column.width, 0);
    const requestedLandscape = sheet.pageSetup?.orientation === 'landscape' || totalWidth > 520 || columns.length > 7;
    const layout = requestedLandscape ? 'landscape' : 'portrait';
    const pageWidth = requestedLandscape ? 841.89 : 595.28;
    const pageHeight = requestedLandscape ? 595.28 : 841.89;
    const availableWidth = pageWidth - pageMargin * 2;

    // Split wide worksheets into readable horizontal sections rather than
    // shrinking all columns until the text becomes illegible.
    const columnGroups = [];
    let currentGroup = [];
    let currentWidth = 0;
    for (const column of columns) {
      const width = Math.min(column.width, availableWidth);
      if (currentGroup.length && currentWidth + width > availableWidth) {
        columnGroups.push(currentGroup);
        currentGroup = [];
        currentWidth = 0;
      }
      currentGroup.push({ ...column, width });
      currentWidth += width;
    }
    if (currentGroup.length) columnGroups.push(currentGroup);

    imageCount += typeof sheet.getImages === 'function' ? sheet.getImages().length : 0;
    drawingCount += Array.isArray(sheet.model?.drawings) ? sheet.model.drawings.length : 0;

    for (let groupIndex = 0; groupIndex < columnGroups.length; groupIndex++) {
      const group = columnGroups[groupIndex];
      let rowIndex = 1;
      let verticalPage = 1;
      let y = addSheetPage(sheet, pageWidth, layout, groupIndex + 1, columnGroups.length, verticalPage);
      const bottom = pageHeight - pageMargin;
      const scaleX = Math.min(1, availableWidth / group.reduce((sum, column) => sum + column.width, 0));
      const scaledColumns = group.map(column => ({ ...column, width: column.width * scaleX }));
      const scaledWidths = new Map(scaledColumns.map(column => [column.index, column.width]));

      while (rowIndex <= maxRow) {
        const row = sheet.getRow(rowIndex);
        if (row.hidden) {
          rowIndex += 1;
          continue;
        }

        let rowHeight = Math.max(12, Math.min(120, Number(row.height) || 18)) * scaleX;
        const cellData = scaledColumns.map(column => {
          const cell = row.getCell(column.index);
          const text = isCellMergedChild(cell) ? '' : valueToText(cell);
          const fontSize = Math.max(5, Math.min(12, Number(cell.font?.size) || 8)) * scaleX;
          const width = Math.max(16, scaledWidths.get(column.index) || 24);
          const measured = text
            ? document.heightOfString(text, {
              width: Math.max(8, width - 6),
              font: cellFont(cell),
              fontSize,
              lineGap: 0
            }) + 5
            : 0;
          if (cell.alignment?.wrapText) rowHeight = Math.max(rowHeight, Math.min(120, measured));
          return { cell, text, fontSize, width };
        });

        if (y + rowHeight > bottom && y > pageMargin + topHeaderHeight) {
          verticalPage += 1;
          y = addSheetPage(sheet, pageWidth, layout, groupIndex + 1, columnGroups.length, verticalPage);
        }

        let x = pageMargin;
        for (const item of cellData) {
          const { cell, text, fontSize, width } = item;
          const fill = cell.fill?.type === 'pattern' && cell.fill?.pattern === 'solid'
            ? argbToHex(cell.fill.fgColor, null)
            : null;
          const border = cell.border || {};
          const borderColor = argbToHex(
            border.bottom?.color || border.left?.color || border.top?.color || border.right?.color,
            '#cbd5e1'
          );

          if (fill) document.save().fillColor(fill).rect(x, y, width, rowHeight).fill().restore();
          document.save()
            .lineWidth(0.35)
            .strokeColor(borderColor)
            .rect(x, y, width, rowHeight)
            .stroke()
            .restore();

          if (text) {
            document.save();
            document.font(cellFont(cell));
            document.fontSize(fontSize);
            document.fillColor(argbToHex(cell.font?.color, '#111827'));
            const horizontal = ['center', 'right'].includes(cell.alignment?.horizontal)
              ? cell.alignment.horizontal
              : 'left';
            const verticalPadding = cell.alignment?.vertical === 'top' ? 2
              : cell.alignment?.vertical === 'bottom' ? Math.max(2, rowHeight - fontSize - 3)
                : Math.max(2, (rowHeight - fontSize) / 2);
            document.text(text, x + 3, y + verticalPadding, {
              width: Math.max(8, width - 6),
              height: Math.max(6, rowHeight - 3),
              align: horizontal,
              lineBreak: Boolean(cell.alignment?.wrapText),
              ellipsis: true
            });
            document.restore();
          }
          x += width;
        }

        y += rowHeight;
        rowIndex += 1;
      }
    }
  }

  if (!pageCount) {
    document.addPage({ size: 'A4', margin: pageMargin });
    pageCount = 1;
    document.font('Helvetica').fontSize(10).fillColor('#334155');
    document.text('Workbook tidak memiliki data pada worksheet yang terlihat.', pageMargin, pageMargin);
  }

  document.end();
  await finished;
  const pdf = Buffer.concat(chunks);
  if (pdf.length < 100 || pdf.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('Renderer Excel lokal tidak menghasilkan PDF yang valid.');
  }

  const warnings = [
    'Workbook dirender secara lokal dari nilai dan format sel; layout tidak menggunakan mesin cetak Microsoft Excel.',
    'Grafik, gambar tertanam, header/footer khusus, area cetak kompleks, conditional formatting, dan page break manual belum dipastikan identik dengan Excel.',
    'Formula tanpa cached result ditampilkan sebagai rumus agar nilainya tidak ditebak.'
  ];
  if (imageCount || drawingCount) {
    warnings.push('Workbook berisi ' + imageCount + ' gambar dan/atau objek drawing; objek tersebut tidak dirender pada fallback ini.');
  }

  const baseName = String(sourceName || 'workbook').replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_') || 'workbook';
  return {
    filename: baseName + '_converted.pdf',
    mimeType: 'application/pdf',
    dataBase64: pdf.toString('base64'),
    sizeBytes: pdf.length,
    pageCount,
    conversionMode: 'preserve-layout',
    layoutMethod: 'exceljs-worksheet-grid',
    editableText: false,
    renderer: 'ExcelJS + PDFKit',
    warnings
  };
}

module.exports = { renderExcelWorkbookToPdf, valueToText, columnWidthPoints };
