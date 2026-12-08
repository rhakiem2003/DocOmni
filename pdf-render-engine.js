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

function normalizePdfViewBox(viewBox, pageNumber = null) {
  if (!Array.isArray(viewBox) && !ArrayBuffer.isView(viewBox)) return null;
  if (viewBox.length < 4) {
    throw new Error('PDF memiliki kotak halaman tidak lengkap' +
      (pageNumber ? ' pada halaman ' + pageNumber : '') + '.');
  }

  const values = Array.from(viewBox).slice(0, 4).map(Number);
  if (!values.every(Number.isFinite)) {
    throw new Error('PDF memiliki koordinat kotak halaman yang bukan angka valid' +
      (pageNumber ? ' pada halaman ' + pageNumber : '') + '.');
  }

  const [x1, y1, x2, y2] = values;
  const normalized = [
    Math.min(x1, x2), Math.min(y1, y2),
    Math.max(x1, x2), Math.max(y1, y2)
  ];
  if (!(normalized[2] > normalized[0]) || !(normalized[3] > normalized[1])) {
    throw new Error('PDF memiliki lebar atau tinggi kotak halaman nol/tidak valid' +
      (pageNumber ? ' pada halaman ' + pageNumber : '') + '.');
  }
  return normalized;
}

function getPdfPageViewport(page, options = {}, pageNumber = null) {
  const viewBox = normalizePdfViewBox(page && page.view, pageNumber);
  return page.getViewport({ ...options, ...(viewBox ? { viewBox } : {}) });
}

function measureRasterImageCoverage(operatorList, viewport, OPS = {}) {
  const fnArray = operatorList?.fnArray || [];
  const imageOps = new Set([OPS.paintImageXObject, OPS.paintJpegXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintSolidColorImageMask].filter(Number.isInteger));
  let matrix = [1, 0, 0, 1, 0, 0]; const stack = [];
  const pageArea = Math.max(1, Number(viewport.width) * Number(viewport.height));
  let imageArea = 0; let largestImageArea = 0; let imageCount = 0;
  for (let index = 0; index < fnArray.length; index += 1) {
    const operation = fnArray[index]; const args = operatorList.argsArray?.[index];
    if (operation === OPS.save) { stack.push(matrix.slice()); continue; }
    if (operation === OPS.restore) { const saved = stack.pop(); if (saved) matrix = saved; continue; }
    if (operation === OPS.transform && Array.isArray(args) && args.length >= 6) { matrix = multiplyPdfMatrices(matrix, args.slice(0, 6).map(Number)); continue; }
    if (!imageOps.has(operation)) continue;
    const transform = multiplyPdfMatrices(viewport.transform, matrix);
    const corners = [[0,0],[1,0],[0,1],[1,1]].map(point => transformPdfPoint(transform, point[0], point[1]));
    const xs = corners.map(point => point[0]); const ys = corners.map(point => point[1]);
    const area = Math.max(0, Math.max(...xs) - Math.min(...xs)) * Math.max(0, Math.max(...ys) - Math.min(...ys));
    if (!(area > 0)) continue;
    imageCount += 1; imageArea += area; largestImageArea = Math.max(largestImageArea, area);
  }
  return { imageCount, coverageRatio: Math.min(1, imageArea / pageArea), largestCoverageRatio: Math.min(1, largestImageArea / pageArea) };
}
function transformTextItemToViewport(item, viewport) {
  const transform = Array.isArray(item.transform) ? item.transform : [];
  const a = Number(transform[0]) || 0;
  const b = Number(transform[1]) || 0;
  const c = Number(transform[2]) || 0;
  const d = Number(transform[3]) || 0;
  const e = Number(transform[4]) || 0;
  const f = Number(transform[5]) || 0;
  const textWidth = Math.abs(Number(item.width) || 0);
  const baselineLength = Math.hypot(a, b);
  const baselineX = baselineLength > 0.001 ? a / baselineLength : 1;
  const baselineY = baselineLength > 0.001 ? b / baselineLength : 0;
  const verticalLength = Math.hypot(c, d);
  const textHeight = Math.max(Number(item.height) || 0, verticalLength, 1);
  const verticalX = verticalLength > 0.001 ? c / verticalLength : -baselineY;
  const verticalY = verticalLength > 0.001 ? d / verticalLength : baselineX;

  const pdfPoints = [
    [e, f],
    [e + baselineX * textWidth, f + baselineY * textWidth],
    [e + verticalX * textHeight, f + verticalY * textHeight],
    [e + baselineX * textWidth + verticalX * textHeight,
      f + baselineY * textWidth + verticalY * textHeight]
  ];
  const viewportPoints = pdfPoints.map(([x, y]) => viewport.convertToViewportPoint(x, y));
  const xs = viewportPoints.map(point => Number(point[0]) || 0);
  const ys = viewportPoints.map(point => Number(point[1]) || 0);
  const x = Math.min(...xs);
  const right = Math.max(...xs);
  const y = viewport.height - Math.max(...ys);
  const bottom = viewport.height - Math.min(...ys);
  return {
    x,
    y,
    width: Math.max(0, right - x),
    height: Math.max(0, bottom - y),
    size: textHeight
  };
}

function mapPdfFontFamily(style = {}, fontObject = {}, fontName = '') {
  const hint = [
    style.fontFamily,
    fontObject.fallbackName,
    fontObject.name,
    fontObject.loadedName,
    fontName
  ].filter(Boolean).join(' ').toLowerCase();
  if (/mono|courier/.test(hint)) return 'Courier New';
  if (/serif|times|georgia|cambria/.test(hint) && !/sans/.test(hint)) return 'Times New Roman';
  return 'Arial';
}

function resolveTextFontStyle(page, item, styles = {}) {
  const objectId = String(item.fontName || '');
  let fontObject = null;
  try {
    if (objectId && page?.commonObjs?.has?.(objectId)) {
      fontObject = page.commonObjs.get(objectId);
    }
  } catch {
    fontObject = null;
  }
  const style = styles?.[objectId] || {};
  const descriptorName = String(fontObject?.name || fontObject?.loadedName || objectId);
  const descriptor = [
    fontObject?.name,
    fontObject?.loadedName,
    fontObject?.fallbackName,
    objectId
  ].filter(Boolean).join(' ');
  return {
    fontName: descriptorName,
    bold: fontObject?.bold === true || fontObject?.black === true ||
      /(?:bold|black|heavy|demi|semibold)/i.test(descriptor),
    italics: fontObject?.italic === true || /(?:italic|oblique)/i.test(descriptor),
    fontFamily: mapPdfFontFamily(style, fontObject || {}, descriptorName)
  };
}

function multiplyPdfMatrices(left, right) {
  const [a1, b1, c1, d1, e1, f1] = left;
  const [a2, b2, c2, d2, e2, f2] = right;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1
  ];
}

function transformPdfPoint(matrix, x, y) {
  const [a, b, c, d, e, f] = matrix;
  return [a * x + c * y + e, b * x + d * y + f];
}

function decodeConstructPathData(args) {
  const candidate = args?.[1] ?? args?.[2];
  if (Array.isArray(candidate) && candidate.length) {
    return ArrayBuffer.isView(candidate[0]) ? candidate[0] : candidate[0];
  }
  if (ArrayBuffer.isView(candidate)) return candidate;
  if (ArrayBuffer.isView(args?.[0])) return args[0];
  return null;
}

function pathDataToLineSegments(pathData) {
  if (!pathData || typeof pathData.length !== 'number') return [];
  const segments = [];
  let cursor = 0;
  let current = null;
  let subpathStart = null;
  const nextPoint = () => {
    const x = Number(pathData[cursor++]);
    const y = Number(pathData[cursor++]);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  };

  while (cursor < pathData.length) {
    const operation = Number(pathData[cursor++]);
    if (operation === 0) {
      current = nextPoint();
      subpathStart = current;
    } else if (operation === 1) {
      const next = nextPoint();
      if (current && next) segments.push([current, next]);
      current = next;
    } else if (operation === 2) {
      // Cubic Bezier segments are intentionally ignored for table-grid detection.
      cursor += 6;
      current = null;
    } else if (operation === 3) {
      cursor += 4;
      current = null;
    } else if (operation === 4) {
      if (current && subpathStart) segments.push([current, subpathStart]);
      current = subpathStart;
    } else {
      break;
    }
  }
  return segments;
}

function extractPdfVectorLines(operatorList, viewport, OPS = {}) {
  const fnArray = operatorList?.fnArray || [];
  const argsArray = operatorList?.argsArray || [];
  const identity = [1, 0, 0, 1, 0, 0];
  let matrix = identity.slice();
  const stack = [];
  let lineWidth = 1;
  let pendingSegments = [];
  const lines = [];
  const pathPaintOperators = new Set([
    OPS.stroke,
    OPS.closeStroke,
    OPS.fillStroke,
    OPS.eoFillStroke,
    OPS.closeFillStroke,
    OPS.closeEOFillStroke
  ].filter(Number.isInteger));

  function addTransformedSegment(start, end) {
    const transform = multiplyPdfMatrices(viewport.transform, matrix);
    const p1 = transformPdfPoint(transform, start.x, start.y);
    const p2 = transformPdfPoint(transform, end.x, end.y);
    const x1 = p1[0];
    const y1 = viewport.height - p1[1];
    const x2 = p2[0];
    const y2 = viewport.height - p2[1];
    const dx = Math.abs(x2 - x1);
    const dy = Math.abs(y2 - y1);
    if (dx < 5 && dy < 5) return;
    if (dy <= Math.max(1.25, lineWidth * 0.2)) {
      lines.push({
        orientation: 'horizontal',
        x1: Math.min(x1, x2),
        x2: Math.max(x1, x2),
        y: (y1 + y2) / 2,
        lineWidth
      });
    } else if (dx <= Math.max(1.25, lineWidth * 0.2)) {
      lines.push({
        orientation: 'vertical',
        x: (x1 + x2) / 2,
        y1: Math.min(y1, y2),
        y2: Math.max(y1, y2),
        lineWidth
      });
    }
  }

  for (let index = 0; index < fnArray.length; index++) {
    const operation = fnArray[index];
    const args = argsArray[index];
    if (operation === OPS.save) {
      stack.push({ matrix: matrix.slice(), lineWidth });
      continue;
    }
    if (operation === OPS.restore) {
      const saved = stack.pop();
      if (saved) {
        matrix = saved.matrix;
        lineWidth = saved.lineWidth;
      }
      continue;
    }
    if (operation === OPS.transform && Array.isArray(args) && args.length >= 6) {
      matrix = multiplyPdfMatrices(matrix, args.slice(0, 6).map(Number));
      continue;
    }
    if (operation === OPS.setLineWidth) {
      lineWidth = Math.max(0.1, Math.min(20, Number(args?.[0]) || 1));
      continue;
    }
    if (operation === OPS.constructPath) {
      const segments = pathDataToLineSegments(decodeConstructPathData(args));
      const pathOperation = Number(args?.[0]);
      if (pathPaintOperators.has(pathOperation)) {
        for (const segment of segments) addTransformedSegment(segment[0], segment[1]);
        pendingSegments = [];
      } else {
        pendingSegments = segments;
      }
      continue;
    }
    if (operation === OPS.rectangle && Array.isArray(args) && args.length >= 4) {
      const [x, y, width, height] = args.map(Number);
      pendingSegments = [
        [{ x, y }, { x: x + width, y }],
        [{ x: x + width, y }, { x: x + width, y: y + height }],
        [{ x: x + width, y: y + height }, { x, y: y + height }],
        [{ x, y: y + height }, { x, y }]
      ];
      continue;
    }
    if (pathPaintOperators.has(operation)) {
      for (const segment of pendingSegments) {
        addTransformedSegment(segment[0], segment[1]);
      }
      pendingSegments = [];
      continue;
    }
    if (operation === OPS.endPath || operation === OPS.clip || operation === OPS.eoClip ||
        operation === OPS.fill || operation === OPS.eoFill) {
      pendingSegments = [];
    }
  }
  return mergePdfVectorLines(lines);
}

function getPdfObject(store, objectId) {
  return new Promise((resolve, reject) => {
    try {
      store.get(objectId, resolve, reject);
    } catch (error) {
      reject(error);
    }
  });
}

async function pdfImageObjectToPng(imageObject, options = {}) {
  const width = Math.max(1, Number(imageObject?.width) || 0);
  const height = Math.max(1, Number(imageObject?.height) || 0);
  const source = imageObject?.data;
  if (!width || !height || !source || typeof source.length !== 'number') return null;
  if (width * height > 16000000) return null;

  let rgba;
  if (source.length === width * height * 4) {
    rgba = new Uint8ClampedArray(source);
  } else if (source.length === width * height * 3) {
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let pixel = 0, input = 0, output = 0; pixel < width * height; pixel++) {
      rgba[output++] = source[input++];
      rgba[output++] = source[input++];
      rgba[output++] = source[input++];
      rgba[output++] = 255;
    }
  } else if (source.length === width * height) {
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let pixel = 0; pixel < width * height; pixel++) {
      const value = source[pixel];
      const output = pixel * 4;
      rgba[output] = value;
      rgba[output + 1] = value;
      rgba[output + 2] = value;
      rgba[output + 3] = 255;
    }
  } else {
    return null;
  }

  const imageData = new ImageData(rgba, width, height);
  const sourceCanvas = createCanvas(width, height);
  sourceCanvas.getContext('2d').putImageData(imageData, 0, 0);
  const maxDimension = Math.max(256, Math.min(2048, Number(options.maxDimension) || 1600));
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  const outputWidth = Math.max(1, Math.round(width * scale));
  const outputHeight = Math.max(1, Math.round(height * scale));
  const outputCanvas = createCanvas(outputWidth, outputHeight);
  outputCanvas.getContext('2d').drawImage(sourceCanvas, 0, 0, outputWidth, outputHeight);
  return {
    data: outputCanvas.toBuffer('image/png'),
    width: outputWidth,
    height: outputHeight
  };
}

async function extractPdfImagePlacements(operatorList, page, viewport, OPS = {}, options = {}) {
  const fnArray = operatorList?.fnArray || [];
  const argsArray = operatorList?.argsArray || [];
  let matrix = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const images = [];
  const maxImages = Math.max(1, Math.min(32, Number(options.maxImages) || 24));
  const maxImageBytes = Math.max(256000, Math.min(8 * 1024 * 1024, Number(options.maxImageBytes) || 4 * 1024 * 1024));
  const maxTotalBytes = Math.max(maxImageBytes, Math.min(24 * 1024 * 1024, Number(options.maxTotalBytes) || 12 * 1024 * 1024));
  let totalImageBytes = 0;

  for (let index = 0; index < fnArray.length; index++) {
    const operation = fnArray[index];
    const args = argsArray[index];
    if (operation === OPS.save) {
      stack.push(matrix.slice());
      continue;
    }
    if (operation === OPS.restore) {
      const saved = stack.pop();
      if (saved) matrix = saved;
      continue;
    }
    if (operation === OPS.transform && Array.isArray(args) && args.length >= 6) {
      matrix = multiplyPdfMatrices(matrix, args.slice(0, 6).map(Number));
      continue;
    }

    let objectId = null;
    let imageObject = null;
    if (operation === OPS.paintImageXObject) {
      objectId = String(args?.[0] || '');
    } else if (operation === OPS.paintInlineImageXObject) {
      imageObject = args?.[0] || null;
    } else {
      continue;
    }

    if (!imageObject && objectId) {
      try {
        imageObject = await getPdfObject(page.objs, objectId);
      } catch {
        continue;
      }
    }
    if (images.length >= maxImages) continue;
    const png = await pdfImageObjectToPng(imageObject, options);
    if (!png || png.data.length > maxImageBytes ||
        totalImageBytes + png.data.length > maxTotalBytes) continue;
    totalImageBytes += png.data.length;

    const transform = multiplyPdfMatrices(viewport.transform, matrix);
    const corners = [
      transformPdfPoint(transform, 0, 0),
      transformPdfPoint(transform, 1, 0),
      transformPdfPoint(transform, 0, 1),
      transformPdfPoint(transform, 1, 1)
    ];
    const xs = corners.map(point => point[0]);
    const ys = corners.map(point => point[1]);
    const left = Math.min(...xs);
    const right = Math.max(...xs);
    const top = Math.min(...ys);
    const bottom = Math.max(...ys);
    const widthPoints = right - left;
    const heightPoints = bottom - top;
    if (widthPoints < 2 || heightPoints < 2) continue;

    images.push({
      type: 'image',
      sourceId: objectId,
      data: png.data,
      x: left,
      right,
      y: viewport.height - top,
      widthPoints,
      heightPoints,
      size: Math.min(40, Math.max(8, heightPoints))
    });
  }
  return images;
}

function mergePdfVectorLines(lines, tolerance = 1.5) {
  const output = [];
  for (const orientation of ['horizontal', 'vertical']) {
    const source = (lines || []).filter(line => line.orientation === orientation)
      .sort((a, b) => orientation === 'horizontal' ? a.y - b.y : a.x - b.x);
    const groups = [];
    for (const line of source) {
      const axis = orientation === 'horizontal' ? line.y : line.x;
      let group = groups.find(item => Math.abs(item.axis - axis) <= tolerance);
      if (!group) {
        group = { axis, parts: [] };
        groups.push(group);
      }
      group.parts.push(line);
      group.axis = group.parts.reduce((sum, part) =>
        sum + (orientation === 'horizontal' ? part.y : part.x), 0) / group.parts.length;
    }

    for (const group of groups) {
      const intervals = group.parts.map(part => orientation === 'horizontal'
        ? [part.x1, part.x2]
        : [part.y1, part.y2]).sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const interval of intervals) {
        const last = merged[merged.length - 1];
        if (last && interval[0] <= last[1] + tolerance) last[1] = Math.max(last[1], interval[1]);
        else merged.push(interval.slice());
      }
      for (const [start, end] of merged) {
        if (end - start < 5) continue;
        output.push(orientation === 'horizontal'
          ? { orientation, x1: start, x2: end, y: group.axis }
          : { orientation, x: group.axis, y1: start, y2: end });
      }
    }
  }
  return output;
}

function textItemsToLines(items, viewport = null) {
  const rows = [];
  for (const item of items || []) {
    if (!item.str || !item.str.trim()) continue;
    const geometry = viewport
      ? transformTextItemToViewport(item, viewport)
      : {
        x: Number(item.transform && item.transform[4]) || 0,
        y: Number(item.transform && item.transform[5]) || 0,
        width: Number(item.width) || 0
      };
    const { x, y, width } = geometry;
    let row = rows.find(candidate => Math.abs(candidate.y - y) <= 1.5);
    if (!row) {
      row = { y, items: [] };
      rows.push(row);
    }
    row.items.push({ x, width, text: item.str });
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
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('Ukuran halaman PDF tidak valid untuk dirender. Lebar dan tinggi harus berupa angka positif.');
  }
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
        const baseViewport = getPdfPageViewport(page, { scale: 1 }, pageNumber);
        const content = await page.getTextContent();
        const nativeText = textItemsToLines(content.items, baseViewport).trim();
        const textItemCount = (content.items || []).filter(item => String(item.str || '').trim()).length;
        let needsOcr = false;
        let imageObjectCount = 0;
        let imageCoverageRatio = 0;
        let largestImageCoverageRatio = 0;
        if (nativeText.length < minNativeCharacters) {
          const operatorList = await page.getOperatorList();
          const rasterCoverage = measureRasterImageCoverage(operatorList, baseViewport, pdfjs.OPS);
          imageObjectCount = rasterCoverage.imageCount;
          imageCoverageRatio = rasterCoverage.coverageRatio;
          largestImageCoverageRatio = rasterCoverage.largestCoverageRatio;
          // A logo or small decorative image must not trigger OCR on a digital page.
          needsOcr = imageObjectCount > 0 && (imageCoverageRatio >= 0.45 || largestImageCoverageRatio >= 0.45);
        }
        const record = {
          pageNumber,
          nativeText,
          text: nativeText,
          nativeTextCharacters: nativeText.length,
          textItemCount,
          imageObjectCount,
          imageCoverageRatio,
          largestImageCoverageRatio,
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
          const viewport = getPdfPageViewport(page, { scale }, pageNumber);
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
        const displayViewport = getPdfPageViewport(page, { scale: 1 }, pageNumber);
        const sourceRotation = ((Number(page.rotate) || 0) % 360 + 360) % 360;
        // Rebuild rotated PDF pages in their original media coordinate system.
        // Word paragraphs cannot rotate their glyph runs like a PDF page dictionary;
        // normalizing here keeps the converted text readable and editable.
        const baseViewport = sourceRotation
          ? getPdfPageViewport(page, { scale: 1, rotation: 0 }, pageNumber)
          : displayViewport;
        const content = await page.getTextContent();
        // Resolves page font objects and exposes vector paths without rasterizing the page.
        const operatorList = await page.getOperatorList();
        const vectorLines = extractPdfVectorLines(operatorList, baseViewport, pdfjs.OPS);
        const imagePlacements = await extractPdfImagePlacements(
          operatorList, page, baseViewport, pdfjs.OPS
        );
        const rows = [];
        for (const item of content.items || []) {
          if (!item.str || !item.str.trim()) continue;
          const geometry = transformTextItemToViewport(item, baseViewport);
          const { x, y, width, height, size } = geometry;
          const fontStyle = resolveTextFontStyle(page, item, content.styles);
          let row = rows.find(candidate => Math.abs(candidate.y - y) <= 2);
          if (!row) {
            row = { y, items: [] };
            rows.push(row);
          }
          row.items.push({
            x,
            y,
            width,
            height,
            size,
            text: item.str,
            hasEOL: item.hasEOL === true,
            ...fontStyle
          });
        }
        rows.sort((a, b) => b.y - a.y);
        for (const row of rows) {
          row.items.sort((a, b) => a.x - b.x);
          row.size = row.items.length
            ? Math.max(...row.items.map(cell => cell.size))
            : 10;
        }
        const hasNativeText = rows.some(row => row.items.length > 0);
        const images = imagePlacements.filter(image => {
          const nearlyFullPage = image.widthPoints >= baseViewport.width * 0.9 &&
            image.heightPoints >= baseViewport.height * 0.9;
          return !(hasNativeText && nearlyFullPage);
        });
        pages.push({
          pageNumber,
          widthPoints: baseViewport.width,
          heightPoints: baseViewport.height,
          displayWidthPoints: displayViewport.width,
          displayHeightPoints: displayViewport.height,
          sourceRotation,
          rotationNormalized: sourceRotation !== 0,
          rows,
          vectorLines,
          images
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

module.exports = {
  renderPdfPages,
  textItemsToLines,
  getRenderScale,
  transformTextItemToViewport,
  measureRasterImageCoverage,
  normalizePdfViewBox,
  getPdfPageViewport,
  mapPdfFontFamily,
  resolveTextFontStyle,
  extractPdfVectorLines,
  extractPdfImagePlacements,
  pdfImageObjectToPng,
  pathDataToLineSegments,
  extractPdfTextGeometry
};
