const { createCanvas, DOMMatrix, ImageData, Path2D } = require('@napi-rs/canvas');

let pdfjsPromise = null;

async function getPdfJs() {
  if (!globalThis.DOMMatrix) globalThis.DOMMatrix = DOMMatrix;
  if (!globalThis.ImageData) globalThis.ImageData = ImageData;
  if (!globalThis.Path2D) globalThis.Path2D = Path2D;
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs').catch(error => {
      pdfjsPromise = null;
      throw error;
    });
  }
  return pdfjsPromise;
}

function textItemsToLines(items) {
  const rows = [];
  for (const item of items || []) {
    if (!item.str || !item.str.trim()) continue;
    const x = Number(item.transform && item.transform[4]) || 0;
    const y = Number(item.transform && item.transform[5]) || 0;
    let row = rows.find(candidate => Math.abs(candidate.y - y) <= 1.5);
    if (!row) {
      row = { y, items: [] };
      rows.push(row);
    }
    row.items.push({ x, width: Number(item.width) || 0, text: item.str });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map(row => {
    row.items.sort((a, b) => a.x - b.x);
    let line = '';
    let previousEnd = null;
    for (const item of row.items) {
      if (previousEnd !== null) {
        const gap = item.x - previousEnd;
        if (gap >= 18) line += '\t';
        else if (gap >= 1.5 && !line.endsWith(' ')) line += ' ';
      }
      line += item.text;
      previousEnd = item.x + item.width;
    }
    return line.trimEnd();
  }).join('\n');
}

function getRenderScale(width, height, options = {}) {
  const preferred = Math.max(1, Math.min(3, Number(options.scale) || 2));
  const maxDimension = Math.max(800, Math.min(3200, Number(options.maxDimension) || 2400));
  const maxPixels = Math.max(500000, Math.min(8000000, Number(options.maxPixels) || 4500000));
  const byDimension = maxDimension / Math.max(width, height);
  const byPixels = Math.sqrt(maxPixels / Math.max(1, width * height));
  return Math.min(preferred, byDimension, byPixels);
}

async function renderPdfPages(input, options = {}) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (!buffer.length || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('Data bukan PDF yang valid.');
  }
  const pdfjs = await getPdfJs();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    isEvalSupported: false,
    verbosity: 0
  });
  const pdf = await loadingTask.promise;
  const maxScannedPages = Math.max(1, Math.min(40, Number(options.maxScannedPages) || 30));
  const maxRenderPages = Math.max(1, Math.min(60, Number(options.maxRenderPages) || 40));
  const minNativeCharacters = Math.max(8, Math.min(80, Number(options.minNativeCharacters) || 24));
  const pages = [];
  const warnings = [];
  const scanPageNumbers = [];
  const renderedPageNumbers = [];
  let scannedPagesDeferred = 0;
  let renderPagesDeferred = 0;

  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      try {
        const content = await page.getTextContent({
          normalizeWhitespace: false,
          disableCombineTextItems: true
        });
        const nativeText = textItemsToLines(content.items).trim();
        const textItemCount = (content.items || []).filter(item => String(item.str || '').trim()).length;
        let needsOcr = nativeText.length < minNativeCharacters || textItemCount < 2;
        let imageObjectCount = 0;
        if (needsOcr && nativeText.length > 0) {
          const operatorList = await page.getOperatorList();
          const imageOps = new Set([
            pdfjs.OPS.paintImageXObject,
            pdfjs.OPS.paintJpegXObject,
            pdfjs.OPS.paintInlineImageXObject,
            pdfjs.OPS.paintImageMaskXObject,
            pdfjs.OPS.paintSolidColorImageMask
          ].filter(value => Number.isInteger(value)));
          imageObjectCount = operatorList.fnArray.filter(operation => imageOps.has(operation)).length;
          needsOcr = imageObjectCount > 0;
        }
        const baseViewport = page.getViewport({ scale: 1 });
        const record = {
          pageNumber,
          nativeText,
          text: nativeText,
          nativeTextCharacters: nativeText.length,
          textItemCount,
          imageObjectCount,
          scanned: needsOcr,
          widthPoints: baseViewport.width,
          heightPoints: baseViewport.height,
          image: null,
          width: null,
          height: null,
          renderDeferred: false
        };
        if (needsOcr) scanPageNumbers.push(pageNumber);
        if (needsOcr || options.renderAllPages === true) {
          const renderLimit = options.renderAllPages === true ? maxRenderPages : maxScannedPages;
          if (renderedPageNumbers.length >= renderLimit) {
            if (needsOcr) scannedPagesDeferred++;
            renderPagesDeferred++;
            record.renderDeferred = true;
            pages.push(record);
            continue;
          }
          const scale = getRenderScale(baseViewport.width, baseViewport.height, options);
          const viewport = page.getViewport({ scale });
          const width = Math.max(1, Math.ceil(viewport.width));
          const height = Math.max(1, Math.ceil(viewport.height));
          const canvas = createCanvas(width, height);
          const context = canvas.getContext('2d');
          await page.render({ canvasContext: context, viewport }).promise;
          record.image = canvas.toBuffer('image/png');
          record.width = width;
          record.height = height;
          renderedPageNumbers.push(pageNumber);
        }
        pages.push(record);
      } finally {
        page.cleanup?.();
      }
    }
  } finally {
    await loadingTask.destroy?.();
  }

  if (scannedPagesDeferred) {
    warnings.push('Batas OCR PDF adalah ' + maxScannedPages + ' halaman scan per dokumen; ' +
      scannedPagesDeferred + ' halaman berikutnya belum diproses dan perlu dipisah atau diperiksa.');
  }
  return {
    pageCount: Number(pdf.numPages) || pages.length,
    pages,
    scanPageNumbers,
    renderedPageNumbers,
    scannedPagesDeferred,
    renderPagesDeferred,
    warnings,
    renderer: 'PDF.js + @napi-rs/canvas'
  };
}

async function extractPdfTextGeometry(buffer) {
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (!data.length || data.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('Data bukan PDF yang valid.');
  }
  const pdfjs = await getPdfJs();
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(data),
    useSystemFonts: true,
    isEvalSupported: false,
    verbosity: 0
  });
  const pdf = await loadingTask.promise;
  const pages = [];
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      try {
        const [content, baseViewport] = await Promise.all([
          page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: true }),
          Promise.resolve(page.getViewport({ scale: 1 }))
        ]);
        const rows = [];
        for (const item of content.items || []) {
          if (!item.str || !item.str.trim()) continue;
          const x = Number(item.transform && item.transform[4]) || 0;
          const y = Number(item.transform && item.transform[5]) || 0;
          const size = Number(item.transform && item.transform[3]) || Number(item.height) || 10;
          let row = rows.find(candidate => Math.abs(candidate.y - y) <= 2);
          if (!row) {
            row = { y, items: [] };
            rows.push(row);
          }
          row.items.push({ x, width: Number(item.width) || 0, size, text: item.str });
        }
        rows.sort((a, b) => b.y - a.y);
        for (const row of rows) {
          row.items.sort((a, b) => a.x - b.x);
          row.size = row.items.length
            ? Math.max(...row.items.map(cell => cell.size))
            : 10;
        }
        pages.push({
          pageNumber,
          widthPoints: baseViewport.width,
          heightPoints: baseViewport.height,
          rows
        });
      } finally {
        page.cleanup?.();
      }
    }
  } finally {
    await loadingTask.destroy?.();
  }
  return { pageCount: pages.length, pages };
}

module.exports = { renderPdfPages, textItemsToLines, getRenderScale, extractPdfTextGeometry };
