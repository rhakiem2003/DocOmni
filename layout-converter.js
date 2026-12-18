const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);
const { Document, Paragraph, ImageRun, Packer, SectionType } = require('docx');
const PptxGenJS = require('pptxgenjs');
const PDFDocument = require('pdfkit');
const { imageSize } = require('image-size');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { renderPdfPages, extractPdfTextGeometry } = require('./pdf-render-engine');
const {
  geometryRowsToEditableBlocks,
  textLinesToBlocks,
  blocksToDocx,
  blocksToPptx,
  countTables,
  vectorLinesToTableBlock,
  tsvToGeometryRows
} = require('./layout-rebuild-engine');
const { detectRasterTableLines } = require('./raster-grid-engine');
const { detectFinancialTable, buildDescriptionCropTargets, applyDescriptionCropResults, buildNumericCropTargets, applyNumericCropResults } = require('./ocr-table-engine');
const { findUnruledItemListTable, buildListNumberCropTargets, applyListNumberCropResults } = require('./unruled-list-table-engine');
const { renderExcelWorkbookToPdf } = require('./excel-pdf-renderer');

const VISUAL_OUTPUTS = new Set(['pdf', 'docx', 'pptx']);
const MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
};

function safeBaseName(sourceName) {
  return path.basename(sourceName, path.extname(sourceName))
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'document';
}

function findEmbeddedScanCandidates(page) {
  const pageWidth = Number(page?.widthPoints);
  const pageHeight = Number(page?.heightPoints);
  if (!(pageWidth > 0 && pageHeight > 0)) return [];
  const pageArea = pageWidth * pageHeight;
  const images = Array.isArray(page.images) ? page.images : [];
  return images.filter(image => {
    const x = Number(image?.x);
    const y = Number(image?.y);
    const width = Number(image?.widthPoints);
    const height = Number(image?.heightPoints);
    if (!image?.data || !image?.sourceId ||
        ![x, y, width, height].every(Number.isFinite) ||
        width <= 0 || height <= 0) return false;

    const widthRatio = width / pageWidth;
    const heightRatio = height / pageHeight;
    const areaRatio = (width * height) / pageArea;
    if (widthRatio < 0.45 || heightRatio < 0.16 || areaRatio < 0.08 ||
        (widthRatio >= 0.94 && heightRatio >= 0.94)) return false;

    // A raster object with native text drawn over it is left untouched. OCRing
    // it would duplicate existing PDF text and create overlapping Word content.
    const containsNativeText = (page.rows || []).some(row =>
      (row.items || []).some(item => {
        const itemX = Number(item.x);
        const itemY = Number(item.y ?? row.y);
        const itemWidth = Number(item.width);
        const itemHeight = Number(item.height || item.size);
        if (![itemX, itemY, itemWidth, itemHeight].every(Number.isFinite) ||
            itemWidth <= 0 || itemHeight <= 0) return false;
        const overlapX = Math.min(x + width, itemX + itemWidth) - Math.max(x, itemX);
        const overlapY = Math.min(y, itemY + itemHeight) -
          Math.max(y - height, itemY);
        return overlapX > 1 && overlapY > 1;
      })
    );
    return !containsNativeText;
  });
}

function cropRenderedPageRegion(sourceImage, page, image) {
  const pageWidth = Number(page.widthPoints);
  const pageHeight = Number(page.heightPoints);
  if (!sourceImage || !(pageWidth > 0 && pageHeight > 0)) return null;
  const scaleX = sourceImage.width / pageWidth;
  const scaleY = sourceImage.height / pageHeight;
  const left = Math.max(0, Math.floor(Number(image.x) * scaleX));
  const top = Math.max(0, Math.floor((pageHeight - Number(image.y)) * scaleY));
  const right = Math.min(sourceImage.width, Math.ceil((Number(image.x) + Number(image.widthPoints)) * scaleX));
  const bottom = Math.min(sourceImage.height, Math.ceil((pageHeight - Number(image.y) + Number(image.heightPoints)) * scaleY));
  const width = right - left;
  const height = bottom - top;
  if (width < 24 || height < 18) return null;
  const canvas = createCanvas(width, height);
  canvas.getContext('2d').drawImage(sourceImage, left, top, width, height, 0, 0, width, height);
  return {
    buffer: canvas.toBuffer('image/png'),
    width,
    height,
    xPoints: left / scaleX,
    bottomPoints: pageHeight - bottom / scaleY,
    widthPoints: width / scaleX,
    heightPoints: height / scaleY
  };
}

function removeMatchingImagePlacement(blocks, image) {
  return (blocks || []).filter(block => {
    if (block?.type !== 'image' || String(block.sourceId) !== String(image?.sourceId)) return true;
    const samePlacement = ['x', 'y', 'widthPoints', 'heightPoints'].every(key =>
      Number.isFinite(Number(block[key])) &&
      Math.abs(Number(block[key]) - Number(image[key])) <= 1
    );
    return !samePlacement;
  });
}

function translateRegionGeometry(geometry, region) {
  return (geometry?.rows || []).map(row => ({
    ...row,
    y: region.bottomPoints + Number(row.y || 0),
    items: (row.items || []).map(item => ({
      ...item,
      x: region.xPoints + Number(item.x || 0)
    }))
  }));
}

function pointsForImage(width, height, maxLongSidePoints = 842) {
  const scale = maxLongSidePoints / Math.max(width, height);
  return { width: width * scale, height: height * scale };
}

async function normalizeImage(buffer) {
  const image = await loadImage(buffer);
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext('2d').drawImage(image, 0, 0);
  return {
    buffer: canvas.toBuffer('image/png'),
    width: image.width,
    height: image.height
  };
}

async function officeFileToPdf(buffer, sourceName, options = {}) {
  const extension = path.extname(sourceName || '').toLowerCase();
  const isWord = ['.docx', '.docm'].includes(extension);
  const isExcel = ['.xlsx', '.xlsm'].includes(extension);
  if (!isWord && !isExcel) {
    throw new Error('Format Office tidak didukung untuk ekspor PDF: ' + (extension || '(tanpa ekstensi)'));
  }
  if (isExcel) {
    return renderExcelWorkbookToPdf(buffer, sourceName);
  }
  if (process.platform !== 'win32') {
    throw new Error('Ekspor PDF dengan layout asli dari DOCX/XLSX memerlukan Microsoft Office pada Windows atau renderer Office yang kompatibel.');
  }

  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'docomni-office-pdf-'));
  const inputPath = path.join(temporaryDirectory, 'source' + extension);
  const outputPath = path.join(temporaryDirectory, 'converted.pdf');
  const scriptPath = path.join(__dirname, 'scripts', 'office-to-pdf.ps1');
  const officeName = isWord ? 'Microsoft Word' : 'Microsoft Excel';

  try {
    await fs.writeFile(inputPath, buffer);
    await execFileAsync(options.powershellPath || process.env.POWERSHELL_PATH || 'powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-InputPath', inputPath,
      '-OutputPath', outputPath
    ], {
      cwd: __dirname,
      windowsHide: true,
      timeout: Math.max(10000, Number(options.officeTimeoutMs) || 180000),
      maxBuffer: 1024 * 1024,
      encoding: 'utf8'
    });

    const pdf = await fs.readFile(outputPath);
    if (pdf.length < 100 || pdf.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new Error('Aplikasi Office tidak menghasilkan PDF yang valid.');
    }

    return {
      filename: safeBaseName(sourceName) + '_converted.pdf',
      mimeType: MIME.pdf,
      dataBase64: pdf.toString('base64'),
      sizeBytes: pdf.length,
      pageCount: null,
      conversionMode: 'preserve-layout',
      layoutMethod: isWord ? 'microsoft-word-pdf-export' : 'microsoft-excel-pdf-export',
      editableText: false,
      renderer: officeName,
      warnings: isWord
        ? ['PDF dirender langsung oleh Microsoft Word lokal; halaman, font, tabel, gambar, header, dan footer mengikuti hasil cetak Word.']
        : [
          'PDF diekspor langsung oleh Microsoft Excel lokal menggunakan pengaturan cetak dan Print Area setiap worksheet.',
          'Worksheet tersembunyi tidak diekspor; periksa Print Area dan Page Layout bila ada kolom/baris yang tidak tampak.'
        ]
    };
  } catch (error) {
    const details = [error?.stderr, error?.stdout, error?.message]
      .map(value => String(value || '').trim())
      .filter(Boolean)[0] || 'Renderer Office gagal atau tidak tersedia.';
    throw new Error('Konversi ' + path.basename(sourceName) + ' ke PDF melalui ' + officeName + ' gagal: ' + details.slice(0, 500));
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

const SIGNATURE_LABEL_PATTERN = /\b(?:signed|signature|tanda\s*tangan|ttd|witness|saksi)\b/i;
const SIGNATURE_LABEL_WORD = /^(?:SIGNED|SIGNATURE|TANDA|TANGAN|TTD|WITNESS|SAKSI|NAME|NAMA|DATE|TANGGAL|LICENSOR|LICENSEE|BY|OLEH)$/;

// OCR sometimes fuses adjacent label words when the scan has tight spacing
// ("theLicensor"). Split lowercase->uppercase boundaries inside label cells.
function splitFusedLabel(value) {
  return String(value || '').replace(/([a-z])([A-Z])/g, '$1 $2');
}

function findSignatureTable(blocks) {
  return (blocks || []).find(block => {
    if (block?.type !== 'table' || !Array.isArray(block.rows) || block.rows.length < 2) return false;
    const labelRow = block.rows[0] || [];
    return labelRow.length >= 2 && SIGNATURE_LABEL_PATTERN.test(labelRow.join(' '));
  }) || null;
}

// A row of handwritten signatures is usually OCR'd as one long ALL-CAPS token
// per cell ("CAYAVAYARL."). Printed labels, names and dates do not match.
function isHandwritingOcrRow(row) {
  const cells = (row || []).map(value => String(value ?? '').trim()).filter(Boolean);
  if (cells.length < 2) return false;
  return cells.every(text => /^[A-Z]{5,}[.]?$/.test(text) && !SIGNATURE_LABEL_WORD.test(text.replace(/\.$/, '')));
}

// Derive the crop rectangle of every cell in a row from the table's own
// column anchors and row baselines instead of fixed page coordinates.
function signatureCellCrops(block, rowIndex, page) {
  const anchors = Array.isArray(block?.anchors) ? block.anchors.map(Number).filter(Number.isFinite) : [];
  const top = Number(block?.y);
  const bottom = Number(block?.lastY);
  const pageWidth = Number(page?.widthPoints);
  const pageHeight = Number(page?.heightPoints);
  const rowCount = Array.isArray(block?.rows) ? block.rows.length : 0;
  if (anchors.length < 2 || rowCount < 2 || !(top > bottom) || !(pageWidth > 0) || !(pageHeight > 0)) return null;
  const spacing = (top - bottom) / (rowCount - 1);
  if (!(spacing > 0)) return null;
  const baseline = top - rowIndex * spacing;
  const heightPoints = Math.max(12, Math.min(36, spacing * 0.8));
  const topPoints = Math.min(pageHeight - 4, baseline + heightPoints * 0.22);
  const rightEdge = Number(block.right);
  return anchors.map((anchor, column) => {
    const xPoints = Math.max(0, anchor - 2);
    const nextStart = column + 1 < anchors.length
      ? anchors[column + 1] - 4
      : Math.min(pageWidth - 6, Number.isFinite(rightEdge) ? rightEdge : anchor + 160);
    return {
      xPoints,
      topPoints,
      widthPoints: Math.max(24, Math.min(160, nextStart - xPoints)),
      heightPoints,
      role: 'signature-' + (column + 1)
    };
  });
}

async function cropSignatureObjects(pageImageBuffer, page, crops = []) {
  if (!pageImageBuffer || !page) return null;
  const image = await loadImage(pageImageBuffer);
  const pageWidth = Number(page.widthPoints);
  const pageHeight = Number(page.heightPoints);
  if (!(pageWidth > 0 && pageHeight > 0 && image.width > 0 && image.height > 0)) return null;
  if (!Array.isArray(crops) || !crops.length) return null;
  const output = [];
  for (const crop of crops) {
    const xPoints = Number(crop.xPoints);
    const topPoints = Number(crop.topPoints);
    const cropWidthPoints = Number(crop.widthPoints);
    const cropHeightPoints = Number(crop.heightPoints);
    if (![xPoints, topPoints, cropWidthPoints, cropHeightPoints].every(Number.isFinite) ||
        cropWidthPoints <= 0 || cropHeightPoints <= 0) return null;
    const sx = Math.max(0, Math.round(xPoints / pageWidth * image.width));
    const sy = Math.max(0, Math.round((pageHeight - topPoints) / pageHeight * image.height));
    const sw = Math.min(image.width - sx, Math.max(1, Math.round(cropWidthPoints / pageWidth * image.width)));
    const sh = Math.min(image.height - sy, Math.max(1, Math.round(cropHeightPoints / pageHeight * image.height)));
    if (sw <= 0 || sh <= 0) return null;
    const canvas = createCanvas(sw, sh);
    canvas.getContext('2d').drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
    output.push({
      data: canvas.toBuffer('image/png'),
      widthPoints: cropWidthPoints,
      heightPoints: cropHeightPoints,
      role: crop.role || 'signature'
    });
  }
  return output;
}

async function preserveIndividualSignatureObjects(blocks, pageImageBuffer, page) {
  const table = findSignatureTable(blocks);
  if (!table || !pageImageBuffer) return 0;
  // Repair OCR-fused words only inside the signature label row.
  if (Array.isArray(table.rows?.[0])) {
    table.rows[0] = table.rows[0].map(splitFusedLabel);
  }
  if (Array.isArray(table.cellRuns?.[0])) {
    table.cellRuns[0] = table.cellRuns[0].map(runs => (runs || []).map(run => ({
      ...run,
      text: splitFusedLabel(run.text)
    })));
  }
  const imageRowIndex = table.rows.findIndex((row, index) => index > 0 && isHandwritingOcrRow(row));
  if (imageRowIndex < 0) return 0;
  const cellCount = table.rows[imageRowIndex].length;
  if (cellCount < 2) return 0;
  const crops = signatureCellCrops(table, imageRowIndex, page);
  if (!crops || crops.length !== cellCount) return 0;
  const images = await cropSignatureObjects(pageImageBuffer, page, crops);
  if (!images || images.length !== cellCount) return 0;
  // Replace low-confidence handwriting OCR strings with the original cropped
  // signature picture objects. They remain individual images, never page screenshots.
  table.rows[imageRowIndex] = table.rows[imageRowIndex].map(() => '');
  if (Array.isArray(table.cellRuns)) table.cellRuns[imageRowIndex] = table.cellRuns[imageRowIndex].map(() => []);
  if (!Array.isArray(table.cellImages)) table.cellImages = Array.from({ length: table.rows.length }, () => []);
  table.cellImages[imageRowIndex] = images.map(image => [image]);
  table.signatureImageObjectCount = images.length;
  return images.length;
}
async function renderPdfForLayout(buffer, options = {}) {
  const rendered = await renderPdfPages(buffer, {
    renderAllPages: true,
    maxRenderPages: options.maxRenderPages || 40,
    maxScannedPages: options.maxRenderPages || 40,
    scale: options.scale || 2,
    maxDimension: options.maxDimension || 2800,
    maxPixels: options.maxPixels || 6000000
  });
  if (!rendered.pageCount || !rendered.pages.length) {
    throw new Error('PDF tidak memiliki halaman yang dapat dirender.');
  }
  if (rendered.renderPagesDeferred || rendered.pages.some(page => !page.image)) {
    throw new Error(
      'PDF memiliki ' + rendered.pageCount + ' halaman. Batas preservasi visual saat ini ' +
      (options.maxRenderPages || 40) + ' halaman per proses; pisahkan PDF menjadi beberapa bagian.'
    );
  }
  return rendered;
}

function docxSectionForPage(page, index) {
  const widthPoints = Number(page.widthPoints) || Number(page.width) * 72 / 96;
  const heightPoints = Number(page.heightPoints) || Number(page.height) * 72 / 96;
  const widthPx = widthPoints * 96 / 72;
  const heightPx = heightPoints * 96 / 72;
  return {
    properties: {
      type: index === 0 ? SectionType.CONTINUOUS : SectionType.NEXT_PAGE,
      page: {
        size: {
          width: Math.max(1, Math.round(widthPoints * 20)),
          height: Math.max(1, Math.round(heightPoints * 20))
        },
        margin: { top: 0, right: 0, bottom: 0, left: 0, header: 0, footer: 0 }
      }
    },
    children: [
      new Paragraph({
        alignment: 'center',
        // NEVER set lineRule 'exact' here: Word clips inline images to the
        // exact line height, which rendered every preserved page blank.
        spacing: { before: 0, after: 0 },
        indent: { left: 0, right: 0 },
        children: [
          new ImageRun({
            type: 'png',
            data: page.image,
            transformation: { width: widthPx, height: heightPx }
          })
        ]
      })
    ]
  };
}

async function pagesToDocx(pages, sourceName, options = {}) {
  const document = new Document({
    creator: 'DocOmni',
    title: path.basename(sourceName),
    subject: 'Visual-layout-preserving document conversion',
    description: 'Each source page is preserved as a full-page image. Text is not individually editable.',
    sections: pages.map(docxSectionForPage)
  });
  const buffer = await Packer.toBuffer(document);
  return {
    filename: safeBaseName(sourceName) + '_layout-preserved.docx',
    mimeType: MIME.docx,
    dataBase64: buffer.toString('base64'),
    sizeBytes: buffer.length,
    pageCount: pages.length,
    conversionMode: 'preserve-layout',
    layoutMethod: 'full-page-image',
    editableText: false,
    warnings: [
      'Tampilan visual tiap halaman dipertahankan sebagai gambar halaman penuh pada resolusi render yang dipilih.',
      'Teks dan tabel di dalam gambar tidak dapat dipilih atau diedit per kata/sel. Gunakan mode Editable Content atau Extract Data untuk memperoleh teks/tabel yang dapat diubah.',
      ...(options.scale ? ['Resolusi render: skala ' + options.scale + '× dari ukuran halaman PDF.'] : [])
    ]
  };
}

async function pagesToPptx(pages, sourceName) {
  const first = pages[0];
  const firstWidth = Number(first.widthPoints) / 72;
  const firstHeight = Number(first.heightPoints) / 72;
  const pptx = new PptxGenJS();
  pptx.defineLayout({
    name: 'DOCOMNI_PDF_PAGE',
    width: Math.max(1, firstWidth),
    height: Math.max(1, firstHeight)
  });
  pptx.layout = 'DOCOMNI_PDF_PAGE';
  pptx.author = 'DocOmni';
  pptx.subject = 'Visual-layout-preserving PDF conversion';

  for (const page of pages) {
    const slide = pptx.addSlide();
    slide.background = { color: 'FFFFFF' };
    const pageWidth = Number(page.widthPoints) / 72;
    const pageHeight = Number(page.heightPoints) / 72;
    const scale = Math.min(firstWidth / pageWidth, firstHeight / pageHeight);
    const width = pageWidth * scale;
    const height = pageHeight * scale;
    slide.addImage({
      data: 'data:image/png;base64,' + page.image.toString('base64'),
      x: (firstWidth - width) / 2,
      y: (firstHeight - height) / 2,
      w: width,
      h: height
    });
  }

  const buffer = await pptx.write({ outputType: 'nodebuffer' });
  const mixedSize = pages.some(page =>
    Math.abs(page.widthPoints - first.widthPoints) > 1 ||
    Math.abs(page.heightPoints - first.heightPoints) > 1
  );
  return {
    filename: safeBaseName(sourceName) + '_layout-preserved.pptx',
    mimeType: MIME.pptx,
    dataBase64: buffer.toString('base64'),
    sizeBytes: buffer.length,
    pageCount: pages.length,
    conversionMode: 'preserve-layout',
    layoutMethod: 'full-page-image-slides',
    editableText: false,
    warnings: [
      'Setiap halaman sumber ditempatkan sebagai gambar utuh pada satu slide; tampilan visual dipertahankan.',
      'Teks, tabel, dan gambar di dalam slide tidak dapat diedit terpisah. Gunakan mode Editable Content untuk rekonstruksi elemen.',
      ...(mixedSize ? ['Ukuran halaman sumber berbeda; halaman selain halaman pertama diskalakan agar muat tanpa dipotong pada ukuran slide yang sama.'] : [])
    ]
  };
}

async function imageToPdf(normalized, sourceName) {
  const page = pointsForImage(normalized.width, normalized.height);
  const doc = new PDFDocument({
    size: [page.width, page.height],
    margin: 0,
    autoFirstPage: false,
    compress: true
  });
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  doc.addPage({ size: [page.width, page.height], margin: 0 });
  doc.image(normalized.buffer, 0, 0, { width: page.width, height: page.height });
  doc.end();
  await done;
  const buffer = Buffer.concat(chunks);
  return {
    filename: safeBaseName(sourceName) + '_layout-preserved.pdf',
    mimeType: MIME.pdf,
    dataBase64: buffer.toString('base64'),
    sizeBytes: buffer.length,
    pageCount: 1,
    conversionMode: 'preserve-layout',
    layoutMethod: 'original-image-as-page',
    editableText: false,
    warnings: ['Gambar asli ditempatkan sebagai halaman PDF tanpa OCR atau penyusunan ulang teks.']
  };
}

async function imageToDocx(normalized, sourceName) {
  const page = pointsForImage(normalized.width, normalized.height);
  return pagesToDocx([{
    image: normalized.buffer,
    widthPoints: page.width,
    heightPoints: page.height
  }], sourceName);
}

async function imageToPptx(normalized, sourceName) {
  return pagesToPptx([{
    image: normalized.buffer,
    widthPoints: pointsForImage(normalized.width, normalized.height).width,
    heightPoints: pointsForImage(normalized.width, normalized.height).height
  }], sourceName);
}

async function rebuildPdfLayout(buffer, sourceName, target, options = {}) {
  const geometry = await extractPdfTextGeometry(buffer);
  if (!geometry.pages.length) {
    throw new Error('PDF tidak memiliki halaman yang dapat diproses.');
  }
  const rendered = await renderPdfPages(buffer, {
    renderAllPages: true,
    maxRenderPages: Math.min(40, geometry.pages.length),
    maxScannedPages: Math.min(40, geometry.pages.length),
    scale: options.scale || 2,
    maxDimension: options.maxDimension || 2400,
    maxPixels: options.maxPixels || 4500000
  });
  const pagesBlocks = await Promise.all(geometry.pages.map(async page => {
    const renderedPage = rendered.pages.find(candidate => candidate.pageNumber === page.pageNumber);
    const scanDetected = renderedPage?.scanned === true || !(page.rows || []).length;
    let layoutLines = page.vectorLines || [];
    let rasterGridUsed = false;
    let rasterGridPartialUsed = false;
    let rasterGridDiagnostic = null;

    if (!scanDetected) {
      const totalTextItems = (page.rows || []).reduce((sum, row) =>
        sum + (Array.isArray(row.items) ? row.items.length : 0), 0
      );
      const imagesCompleteFor = candidate =>
        (candidate?.embeddedImageIds?.length || 0) >= (page.images || []).length;
      const textCoverageFor = candidate => candidate && totalTextItems > 0
        ? candidate.vectorTextItemCount / totalTextItems
        : 0;
      const minimumCells = Math.max(4, Math.ceil(totalTextItems * 0.02));
      const candidateIsUsable = candidate =>
        candidate &&
        candidate.vectorCellCount >= minimumCells &&
        textCoverageFor(candidate) >= 0.68 &&
        imagesCompleteFor(candidate);

      // Prefer native PDF vector rules whenever they already describe a
      // sufficiently complete editable table. Raster detection is a fallback
      // for form lines that PDF.js exposes only as flattened/rendered strokes.
      const nativeCandidate = page.vectorLines?.length
        ? vectorLinesToTableBlock(page.rows, page.vectorLines, page.images || [])
        : null;
      if (candidateIsUsable(nativeCandidate)) {
        layoutLines = page.vectorLines;
      } else if (renderedPage?.image) {
        const raster = await detectRasterTableLines(renderedPage.image, page, {
          imagePlacements: page.images || []
        });
        rasterGridDiagnostic = raster.diagnostic || null;
        if (raster.lines.length) {
          const baseLines = Array.isArray(raster.baseLines) ? raster.baseLines : raster.lines;
          const baseCandidate = baseLines.length
            ? vectorLinesToTableBlock(page.rows, baseLines, page.images || [])
            : null;
          const expandedCandidate = vectorLinesToTableBlock(page.rows, raster.lines, page.images || []);
          const baseUsable = candidateIsUsable(baseCandidate);
          const expandedUsable = candidateIsUsable(expandedCandidate);
          const cellImprovement = baseUsable && expandedUsable
            ? (expandedCandidate.vectorCellCount - baseCandidate.vectorCellCount) /
              Math.max(1, baseCandidate.vectorCellCount)
            : 0;

          // Preserve an already-complete baseline grid. Partial line recovery
          // is used only when the baseline is unusable or when it adds a
          // substantial number of structurally valid cells. This prevents
          // text strokes in dense forms from fragmenting otherwise-correct
          // merged cells and pushing content onto extra Word pages.
          const useExpandedGrid = expandedUsable &&
            (!baseUsable || cellImprovement >= 0.25);
          if (useExpandedGrid) {
            layoutLines = raster.lines;
            rasterGridUsed = true;
            rasterGridPartialUsed = true;
          } else if (baseUsable) {
            layoutLines = baseLines;
            rasterGridUsed = true;
          }
        }
      }
    }

    const editableBlocks = scanDetected ? [] : geometryRowsToEditableBlocks(
      page.rows,
      layoutLines,
      page.images || []
    );
    if (rasterGridPartialUsed) {
      // A slightly shorter ATLEAST baseline recovers small Word pagination
      // overhead from many partial rows. Word can still expand any row whose
      // actual text or image content requires more room.
      for (const block of editableBlocks) {
        if (block?.type === 'table' && Array.isArray(block.rowHeightsPoints)) {
          block.rowHeightScale = 0.98;
        }
      }
    }

    return {
      blocks: editableBlocks,
      page,
      scanDetected,
      rasterGridUsed,
      rasterGridPartialUsed,
      rasterGridDiagnostic,
      ocrImage: scanDetected ? renderedPage?.image || null : null,
      ocrPixelWidth: renderedPage?.width || null,
      ocrPixelHeight: renderedPage?.height || null,
      renderedPageImage: renderedPage?.image || null,
      mixedOcrCandidates: scanDetected ? [] : findEmbeddedScanCandidates(page),
      mixedOcrRegions: [],
      mixedOcrFailures: [],
      renderDeferred: renderedPage?.renderDeferred === true
    };
  }));

  // OCR scanned pages into editable text geometry. A rendered page is used
  // only as OCR input and is never inserted into the DOCX/PPTX output.
  let recognizeImage = null;
  for (const record of pagesBlocks) {
    if (!record.scanDetected) continue;
    try {
      if (!record.ocrImage) {
        throw new Error(record.renderDeferred
          ? 'Halaman melewati batas render/OCR per dokumen.'
          : 'Halaman scan tidak berhasil dirender untuk OCR.');
      }
      if (!recognizeImage) ({ recognizeImage } = require('./ocr-engine'));
      const ocr = await recognizeImage(record.ocrImage, {
        speedMode: options.ocrSpeedMode !== false,
        forcePsm4: options.ocrForcePsm4 === true,
        pageSegmentationMode: options.ocrPageSegmentationMode || 11,
        suppressAutoRetry: options.ocrSuppressAutoRetry === true,
        disablePaddle: options.disablePaddleOcr !== false
      });
      const geometry = tsvToGeometryRows(ocr?.spatialTsv || ocr?.tsv, {
        widthPoints: record.page.widthPoints,
        heightPoints: record.page.heightPoints,
        pixelWidth: record.ocrPixelWidth || ocr?.preprocessing?.width,
        pixelHeight: record.ocrPixelHeight || ocr?.preprocessing?.height
      });

      let numericTableDiagnostics = null;
      let reconstructed = [];
      if (geometry.rows.length) {
        const financialTable = detectFinancialTable(geometry.rows, {
          pageWidthPoints: record.page.widthPoints,
          pageHeightPoints: record.page.heightPoints
        });
        const unruledListTable = financialTable ? null : findUnruledItemListTable(geometry.rows, {
          pageWidthPoints: record.page.widthPoints,
          pageHeightPoints: record.page.heightPoints
        });
        const table = financialTable || unruledListTable;
        if (table) {
          const geometryImage = ocr.geometryImageBuffer || record.ocrImage;
          let listNumberDiagnostics = null;
          if (financialTable) {
            let cropTargets = [];
            try {
              const { recognizeTextCrops } = require('./ocr-engine');
              const descriptionTargets = buildDescriptionCropTargets(table, imageSize(geometryImage));
              if (descriptionTargets.length) {
                const descriptionResults = await recognizeTextCrops(geometryImage, descriptionTargets);
                table.diagnostics.descriptionRefinement = applyDescriptionCropResults(table, descriptionTargets, descriptionResults);
              }
            } catch (descriptionError) {
              table.diagnostics.descriptionRefinement = { error: String(descriptionError?.message || descriptionError).slice(0, 180), acceptedCount: 0, reviewRequiredCount: 0 };
            }
            try {
              cropTargets = buildNumericCropTargets(table, imageSize(geometryImage));
              if (cropTargets.length) {
                const { recognizeNumericCrops } = require('./ocr-engine');
                const cropResults = await recognizeNumericCrops(geometryImage, cropTargets);
                numericTableDiagnostics = applyNumericCropResults(table, cropTargets, cropResults);
              } else {
                numericTableDiagnostics = { acceptedCount: 0, rejectedCount: 0, reviewRequiredCount: 0, cells: [] };
              }
            } catch (refinementError) {
              numericTableDiagnostics = {
                acceptedCount: 0, rejectedCount: 0,
                reviewRequiredCount: cropTargets.length,
                error: String(refinementError?.message || refinementError).slice(0, 220)
              };
            }
            table.diagnostics.numericRefinement = numericTableDiagnostics;
          } else {
            try {
              const listTargets = buildListNumberCropTargets(table, imageSize(geometryImage));
              const { recognizeNumericCrops } = require('./ocr-engine');
              const listResults = await recognizeNumericCrops(geometryImage, listTargets);
              listNumberDiagnostics = applyListNumberCropResults(table, listTargets, listResults);
            } catch (listError) {
              listNumberDiagnostics = { acceptedCount: 0, reviewRequiredCount: table.dataRows.length, rows: [], error: String(listError?.message || listError).slice(0, 220) };
            }
            table.diagnostics.numberRefinement = listNumberDiagnostics;
            record.ocrUnruledListDiagnostics = listNumberDiagnostics;
          }
          const consumed = new Set(table.consumedRowIndexes);
          const remainingRows = geometry.rows.filter((row, index) => !consumed.has(index));
          reconstructed = geometryRowsToEditableBlocks(remainingRows, geometry.vectorLines || []);
          reconstructed.push(table.block);
          reconstructed.sort((a, b) => (Number(b.y) || 0) - (Number(a.y) || 0));
          record.ocrTableDiagnostics = table.diagnostics;
          record.ocrStructuredTableRowCount = table.dataRows.length;
          if (financialTable) record.ocrNumericTableDiagnostics = numericTableDiagnostics;
          if (unruledListTable) record.ocrUnruledListRowCount = unruledListTable.dataRows.length;
        } else {
          reconstructed = geometryRowsToEditableBlocks(geometry.rows, geometry.vectorLines || []);
        }
      } else {
        reconstructed = textLinesToBlocks(String(ocr?.text || '').split('\n'));
      }
      if (!reconstructed.length) {
        throw new Error('OCR tidak menghasilkan teks yang dapat direkonstruksi.');
      }
      // OCR can mistake handwriting strokes for very tall text. Keep generic
      // OCR tables close to the printed body font so signatures do not become
      // giant Word tables. Native PDF vector-grid tables are left untouched.
      const printedSizes = geometry.rows.map(row => Number(row.size)).filter(size => size >= 6 && size <= 18).sort((a, b) => a - b);
      const printedBodySize = printedSizes.length ? printedSizes[Math.floor(printedSizes.length / 2)] : 10;
      for (const block of reconstructed) {
        if (block?.type === 'table' && block.source !== 'vector-grid' && Number(block.size) > printedBodySize * 1.3) {
          block.size = Number((printedBodySize * 1.3).toFixed(2));
        }
      }
      const signatureImageObjectCount = await preserveIndividualSignatureObjects(
        reconstructed, record.ocrImage, record.page
      );
      record.signatureImageObjectCount = signatureImageObjectCount;
      record.blocks = reconstructed;
      record.ocrReconstructed = true;
      record.ocrGeometryWordCount = geometry.wordCount;
      record.ocrGeometryConfidence = geometry.meanConfidence;
      record.ocrGeometryUsed = geometry.rows.length > 0;
    } catch (error) {
      record.ocrFailureReason = String(error?.message || error).slice(0, 240);
    }
  }

  // Pages that already contain native PDF text may also contain placed
  // scan images. OCR only substantial image regions that do not overlap native
  // text, then map their word boxes back into the original page coordinate space.
  for (const record of pagesBlocks) {
    if (record.scanDetected || !record.mixedOcrCandidates?.length) continue;
    let renderedImage = null;
    for (const image of record.mixedOcrCandidates) {
      try {
        if (!record.renderedPageImage) {
          record.mixedOcrFailures.push({ sourceId: image.sourceId, reason: 'Halaman tidak tersedia sebagai raster untuk pemotongan OCR.' });
          continue;
        }
        if (!renderedImage) renderedImage = await loadImage(record.renderedPageImage);
        const region = cropRenderedPageRegion(renderedImage, record.page, image);
        if (!region) {
          record.mixedOcrFailures.push({ sourceId: image.sourceId, reason: 'Area gambar terlalu kecil atau berada di luar halaman.' });
          continue;
        }
        if (!recognizeImage) ({ recognizeImage } = require('./ocr-engine'));
        const ocr = await recognizeImage(region.buffer, {
          speedMode: options.ocrSpeedMode !== false,
          pageSegmentationMode: options.ocrPageSegmentationMode || 11,
          suppressAutoRetry: options.ocrSuppressAutoRetry === true,
          disablePaddle: options.disablePaddleOcr !== false
        });
        const geometry = tsvToGeometryRows(ocr?.spatialTsv || ocr?.tsv, {
          widthPoints: region.widthPoints,
          heightPoints: region.heightPoints,
          pixelWidth: region.width,
          pixelHeight: region.height
        });
        const regionRows = translateRegionGeometry(geometry, region);
        const regionBlocks = regionRows.length
          ? geometryRowsToEditableBlocks(regionRows, [], [])
          : [];
        if (!regionBlocks.length || geometry.wordCount < 2 ||
            !Number.isFinite(geometry.meanConfidence) || geometry.meanConfidence < 45) {
          record.mixedOcrFailures.push({
            sourceId: image.sourceId,
            reason: 'Bukti OCR belum cukup kuat (minimal dua kata dengan confidence rata-rata 45); gambar sumber dipertahankan.'
          });
          continue;
        }

        // Replace only this raster object after successful OCR geometry.
        // If OCR fails, the original object stays in the DOCX to avoid data loss.
        record.blocks = removeMatchingImagePlacement(record.blocks, image);
        record.blocks.push(...regionBlocks);
        record.blocks.sort((a, b) => (Number(b.y) || 0) - (Number(a.y) || 0));
        record.mixedOcrRegions.push({
          sourceId: image.sourceId,
          wordCount: geometry.wordCount,
          meanConfidence: geometry.meanConfidence
        });
      } catch (error) {
        record.mixedOcrFailures.push({
          sourceId: image.sourceId,
          reason: String(error?.message || error).slice(0, 220)
        });
      }
    }
  }

  const missingPages = pagesBlocks.filter(({ blocks }) => !blocks.length);
  if (missingPages.length) {
    const details = missingPages.map(record => {
      const reason = record.ocrFailureReason || 'Tidak ada teks native yang dapat dibaca.';
      return 'halaman ' + record.page.pageNumber + ': ' + reason;
    });
    throw new Error(
      'Konversi DOCX dibatalkan karena konten tidak berhasil direkonstruksi sebagai teks/tabel yang dapat diedit (' +
      details.join('; ') +
      '). DocOmni tidak akan mengganti halaman yang gagal dengan gambar.'
    );
  }

  const tableCount = countTables(pagesBlocks);
  const ocrPageCount = pagesBlocks.filter(record => record.ocrReconstructed).length;
  const ocrMixedRegionCount = pagesBlocks.reduce((sum, record) => sum + (record.mixedOcrRegions?.length || 0), 0);
  const ocrMixedWordCount = pagesBlocks.reduce((sum, record) =>
    sum + (record.mixedOcrRegions || []).reduce((regionSum, region) => regionSum + (Number(region.wordCount) || 0), 0), 0
  );
  const ocrMixedRegionFailureCount = pagesBlocks.reduce((sum, record) => sum + (record.mixedOcrFailures?.length || 0), 0);
  const ocrGeometryPageCount = pagesBlocks.filter(record => record.ocrGeometryUsed).length;
  const ocrTextFallbackPageCount = Math.max(0, ocrPageCount - ocrGeometryPageCount);
  const ocrWordCount = pagesBlocks.reduce((sum, record) => sum + (record.ocrGeometryWordCount || 0), 0);
  const ocrStructuredTableRowCount = pagesBlocks.reduce((sum, record) => sum + (record.ocrStructuredTableRowCount || 0), 0);
  const ocrUnruledListRowCount = pagesBlocks.reduce((sum, record) => sum + (record.ocrUnruledListRowCount || 0), 0);
  const ocrSignatureImageObjectCount = pagesBlocks.reduce((sum, record) => sum + (record.signatureImageObjectCount || 0), 0);
  const ocrUnruledListDiagnostics = pagesBlocks.filter(record => record.ocrUnruledListDiagnostics).map(record => ({ pageNumber: record.page.pageNumber, ...record.ocrUnruledListDiagnostics }));
  const ocrNumericTableDiagnostics = pagesBlocks.filter(record => record.ocrNumericTableDiagnostics).map(record => ({ pageNumber: record.page.pageNumber, ...record.ocrTableDiagnostics, numericRefinement: record.ocrNumericTableDiagnostics }));
  const confidenceRecords = pagesBlocks.filter(record => Number.isFinite(record.ocrGeometryConfidence));
  const ocrMeanConfidence = confidenceRecords.length
    ? Number((confidenceRecords.reduce((sum, record) => sum + record.ocrGeometryConfidence, 0) / confidenceRecords.length).toFixed(2))
    : null;
  const ocrFailedPages = pagesBlocks
    .filter(record => record.ocrFailureReason)
    .map(record => ({ pageNumber: record.page.pageNumber, reason: record.ocrFailureReason }));
  const bufferOut = target === 'docx'
    ? await blocksToDocx(pagesBlocks, sourceName, options)
    : await blocksToPptx(pagesBlocks, sourceName);
  const extensionName = target === 'docx' ? 'docx' : 'pptx';
  const warnings = [
    'Teks dan tabel direkonstruksi menjadi elemen Word yang dapat diedit; halaman PDF tidak ditempel sebagai gambar.',
    'Rekonstruksi saat ini memakai alur paragraf dan tabel berdasarkan geometri teks. Posisi grafis, ilustrasi, dan dekorasi kompleks belum direkonstruksi secara presisi.'
  ];
  if (tableCount) warnings.push(tableCount + ' tabel terdeteksi dari kesejajaran kolom dan disusun ulang sebagai tabel asli.');
  const rasterGridPageCount = pagesBlocks.filter(record => record.rasterGridUsed).length;
  const rasterGridPartialPageCount = pagesBlocks.filter(record => record.rasterGridPartialUsed).length;
  if (rasterGridPageCount) warnings.push(rasterGridPageCount + ' halaman formulir menggunakan rekonstruksi garis tabel lokal dari raster PDF; teks tetap editable dan gambar sumber ditempatkan sebagai objek gambar pada selnya.');
  if (ocrPageCount) warnings.push(ocrPageCount + ' halaman pindai berhasil direkonstruksi dari OCR; periksa ejaan dan susunan kolomnya.');
  if (ocrMixedRegionCount) warnings.push(ocrMixedRegionCount + ' area gambar yang berisi scan pada halaman digital direkonstruksi sebagai teks editable tanpa mengulang OCR teks native.');
  if (ocrMixedRegionFailureCount) warnings.push(ocrMixedRegionFailureCount + ' area gambar campuran tidak dapat direkonstruksi dari OCR; gambar sumber tetap dipertahankan agar konten tidak hilang.');
  if (ocrGeometryPageCount) warnings.push(ocrGeometryPageCount + ' halaman scan direkonstruksi menggunakan posisi kata (bounding box) OCR.');
  if (ocrStructuredTableRowCount) warnings.push(ocrStructuredTableRowCount + ' baris tabel hasil scan dibangun dari header dan koordinat OCR; periksa sel yang masih ditandai perlu tinjauan.');
  if (ocrUnruledListRowCount) warnings.push(ocrUnruledListRowCount + ' baris daftar tanpa garis dibentuk dari header Item/Number; angka tanpa dua pembacaan crop yang sepakat dibiarkan kosong untuk tinjauan.');
  if (ocrSignatureImageObjectCount) warnings.push(ocrSignatureImageObjectCount + ' potongan tanda tangan sumber dipertahankan sebagai objek gambar terpisah di dalam sel Word; tidak ada gambar halaman penuh.');
  const ocrListReviewCount = ocrUnruledListDiagnostics.reduce((sum, item) => sum + (Number(item.reviewRequiredCount) || 0), 0);
  if (ocrListReviewCount) warnings.push(ocrListReviewCount + ' angka pada daftar tanpa garis masih ambigu dan perlu tinjauan manusia.');
  const ocrNumericReviewCount = ocrNumericTableDiagnostics.reduce((sum, item) => sum + (Number(item.numericRefinement?.reviewRequiredCount) || 0), 0);
  const ocrDescriptionReviewCount = ocrNumericTableDiagnostics.reduce((sum, item) => sum + (Number(item.descriptionRefinement?.reviewRequiredCount) || 0), 0);
  if (ocrNumericReviewCount) warnings.push(ocrNumericReviewCount + ' sel angka tidak lolos validasi keyakinan/aritmetika dari pembacaan ulang; teks OCR asli dipertahankan dan perlu diperiksa.');
  if (ocrDescriptionReviewCount) warnings.push(ocrDescriptionReviewCount + ' deskripsi item tidak lolos pembacaan ulang yang didukung bukti; teks awal dipertahankan.');
  if (ocrTextFallbackPageCount) warnings.push(ocrTextFallbackPageCount + ' halaman scan memakai fallback teks per baris karena koordinat kata tidak tersedia; susunan kolom perlu diperiksa.');
  const rotationNormalizedPageCount = pagesBlocks.filter(record => record.page.rotationNormalized).length;
  if (rotationNormalizedPageCount) {
    warnings.push(rotationNormalizedPageCount + ' halaman dengan rotasi PDF 90°/180°/270° dinormalkan ke orientasi bidang media asli agar teks Word tetap terbaca dan dapat diedit; orientasi tampilan PDF tidak dipertahankan persis.');
  }
  return {
    filename: safeBaseName(sourceName) + '_layout-preserved.' + extensionName,
    mimeType: MIME[target],
    dataBase64: bufferOut.toString('base64'),
    sizeBytes: bufferOut.length,
    pageCount: pagesBlocks.length,
    conversionMode: 'preserve-layout',
    layoutMethod: 'editable-layout-rebuild',
    editableText: true,
    ocrPageCount,
    ocrMixedRegionCount,
    ocrMixedWordCount,
    ocrMixedRegionFailureCount,
    ocrGeometryPageCount,
    ocrTextFallbackPageCount,
    ocrWordCount,
    ocrMeanConfidence,
    ocrStructuredTableRowCount,
    ocrNumericTableDiagnostics,
    ocrUnruledListRowCount,
    ocrUnruledListDiagnostics,
    ocrSignatureImageObjectCount,
    imageFallbackPageCount: 0,
    ocrFailedPages: [],
    tableCount,
    rasterGridPageCount,
    rasterGridPartialPageCount,
    warnings
  };
}

async function rebuildTextLayout(buffer, sourceName, target, options = {}) {
  const { extractDocumentText } = require('./document-engine');
  const extracted = await extractDocumentText(buffer, sourceName, options);
  const lines = String(extracted.text || '').split('\n');
  if (!lines.some(line => line.trim())) {
    throw new Error('Tidak ada teks yang dapat disusun ulang dari berkas ini.');
  }
  const pagesBlocks = [{ blocks: textLinesToBlocks(lines), page: { widthPoints: 595, heightPoints: 842 } }];
  const bufferOut = target === 'docx'
    ? await blocksToDocx(pagesBlocks, sourceName, options)
    : await blocksToPptx(pagesBlocks, sourceName);
  return {
    filename: safeBaseName(sourceName) + '_layout-preserved.' + target,
    mimeType: MIME[target],
    dataBase64: bufferOut.toString('base64'),
    sizeBytes: bufferOut.length,
    pageCount: 1,
    conversionMode: 'preserve-layout',
    layoutMethod: 'editable-layout-rebuild',
    editableText: true,
    tableCount: countTables(pagesBlocks),
    warnings: [
      'Layout direkonstruksi dari baris teks sumber sebagai heading, paragraf, dan tabel yang dapat diedit.',
      'Sumber non-PDF tidak memiliki posisi kolom presisi; kolom tabel dideteksi dari tab/spasi ganda.'
    ]
  };
}

async function createLayoutPreservingFile(format, input, sourceName, options = {}) {
  const target = String(format || '').toLowerCase().replace(/^\./, '');
  if (!VISUAL_OUTPUTS.has(target)) {
    throw new Error('Mode preservasi layout visual hanya tersedia untuk PDF, DOCX, dan PPTX.');
  }
  const extension = path.extname(sourceName || '').toLowerCase();
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);

  if (target === 'pdf' && ['.docx', '.docm', '.xlsx', '.xlsm'].includes(extension)) {
    return officeFileToPdf(buffer, sourceName, options);
  }

  if (extension === '.pdf') {
    if (target === 'pdf') {
      return {
        filename: safeBaseName(sourceName) + '_copy.pdf',
        mimeType: MIME.pdf,
        dataBase64: buffer.toString('base64'),
        sizeBytes: buffer.length,
        pageCount: null,
        conversionMode: 'preserve-layout',
        layoutMethod: 'original-pdf-copy',
        editableText: true,
        warnings: ['PDF sumber disalin apa adanya; tidak ada layout yang dirender ulang.']
      };
    }
    if (target === 'docx' || target === 'pptx') {
      return rebuildPdfLayout(buffer, sourceName, target, options);
    }
    return rebuildPdfLayout(buffer, sourceName, target, options);
  }

  if (['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) {
    const normalized = await normalizeImage(buffer);
    if (target === 'pdf') return imageToPdf(normalized, sourceName);
    // Visual preservation must not replace the source image with OCR reconstruction.
    if (target === 'docx') return imageToDocx(normalized, sourceName);
    return imageToPptx(normalized, sourceName);
  }

  if (['.txt', '.md', '.markdown', '.csv', '.tsv', '.docx', '.doc', '.odt', '.rtf', '.html', '.htm', '.xlsx', '.xls', '.ods', '.json'].includes(extension)) {
    if (target === 'pdf') {
      throw new Error(
        'Preservasi layout sumber teks/Office ke PDF belum tersedia; ' +
        'pilih DOCX atau PPTX yang direkonstruksi penuh sebagai konten editable.'
      );
    }
    return rebuildTextLayout(buffer, sourceName, target, options);
  }

  throw new Error(
    'Konversi layout-preserving untuk ' + extension + ' ke ' + target +
    ' belum tersedia pada mesin ini. Pilih mode Editable Content atau format sumber PDF/gambar/teks.'
  );
}

module.exports = {
  createLayoutPreservingFile,
  removeMatchingImagePlacement,
  renderPdfForLayout,
  pagesToDocx,
  pagesToPptx,
  normalizeImage,
  officeFileToPdf
};
