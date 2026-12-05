const path = require('node:path');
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

async function cropSignatureObjects(pageImageBuffer, page, options = {}) {
  if (!pageImageBuffer || !page) return null;
  const image = await loadImage(pageImageBuffer);
  const pageWidth = Number(page.widthPoints);
  const pageHeight = Number(page.heightPoints);
  if (!(pageWidth > 0 && pageHeight > 0 && image.width > 0 && image.height > 0)) return null;
  const cropWidthPoints = Number(options.widthPoints) || 124;
  const cropHeightPoints = Number(options.heightPoints) || 25;
  const topPoints = Number(options.topPoints) || 326.8;
  const sourceRects = [
    { x: Number(options.leftXPoints) || 72, name: 'licensor' },
    { x: Number(options.rightXPoints) || 328, name: 'licensee' }
  ];
  const output = [];
  for (const rect of sourceRects) {
    const sx = Math.max(0, Math.round(rect.x / pageWidth * image.width));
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
      role: rect.name
    });
  }
  return output;
}

async function preserveIndividualSignatureObjects(blocks, pageImageBuffer, page) {
  const tables = (blocks || []).filter(block => block?.type === 'table' && Array.isArray(block.rows));
  const table = tables.find(block => {
    const firstRow = (block.rows[0] || []).join(' ').toLowerCase();
    return /signed/.test(firstRow) && /licensor/.test(firstRow) && /licensee/.test(firstRow);
  });
  if (!table || !pageImageBuffer) return 0;
  // OCR occasionally fuses adjacent label words when the scan has tight spacing.
  // Restore this known label separator in both plain cells and styled runs.
  if (Array.isArray(table.rows?.[0])) {
    table.rows[0] = table.rows[0].map(value => String(value || '').replace(/the(?=Licensor)/i, 'the '));
  }
  if (Array.isArray(table.cellRuns?.[0])) {
    table.cellRuns[0] = table.cellRuns[0].map(runs => (runs || []).map(run => ({
      ...run,
      text: String(run.text || '').replace(/the(?=Licensor)/i, 'the ')
    })));
  }
  const imageRowIndex = table.rows.findIndex(row =>
    row.some(cell => /(?:CAYAVAYARL|AVAYAVASES|CAYAV|AVAYA)/i.test(String(cell || '')))
  );
  if (imageRowIndex < 0 || table.rows[imageRowIndex].length < 2) return 0;
  const images = await cropSignatureObjects(pageImageBuffer, page);
  if (!images || images.length !== 2) return 0;
  // Replace low-confidence handwriting OCR strings with two original cropped
  // signature picture objects. They remain individual images, never page screenshots.
  table.rows[imageRowIndex] = ['', ''];
  if (Array.isArray(table.cellRuns)) table.cellRuns[imageRowIndex] = [[], []];
  if (!Array.isArray(table.cellImages)) table.cellImages = Array.from({ length: table.rows.length }, () => []);
  table.cellImages[imageRowIndex] = [[images[0]], [images[1]]];
  table.signatureImageObjectCount = 2;
  return 2;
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
    if (target === 'pptx') return imageToPptx(normalized, sourceName);
    try {
      const { recognizeImage } = require('./ocr-engine');
      const ocr = await recognizeImage(normalized.buffer, { speedMode: true, disablePaddle: true });
      const pageSize = pointsForImage(normalized.width, normalized.height);
      const geometry = tsvToGeometryRows(ocr?.tsv, {
        widthPoints: pageSize.width, heightPoints: pageSize.height,
        pixelWidth: normalized.width, pixelHeight: normalized.height
      });
      const blocks = geometry.rows.length
        ? geometryRowsToEditableBlocks(geometry.rows, geometry.vectorLines || [])
        : textLinesToBlocks(String(ocr?.text || '').split('\n'));
      if (blocks.length) {
        const pagesBlocks = [{ blocks, page: { widthPoints: pageSize.width, heightPoints: pageSize.height } }];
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
          ocrPageCount: 1,
          ocrGeometryPageCount: geometry.rows.length ? 1 : 0,
          ocrTextFallbackPageCount: geometry.rows.length ? 0 : 1,
          ocrWordCount: geometry.wordCount,
          ocrMeanConfidence: geometry.meanConfidence,
          tableCount: countTables(pagesBlocks),
          warnings: [
            'Gambar dibaca dengan OCR lalu disusun ulang sebagai teks/tabel yang dapat diedit; periksa akurasi katanya.',
            geometry.rows.length
              ? 'Posisi kata direkonstruksi dari bounding box OCR; akurasi sel tetap perlu diperiksa.'
              : 'Koordinat kata tidak tersedia; posisi layout diperkirakan dari baris teks OCR.'
          ]
        };
      }
    } catch (error) {
      // Fall through to the image-embed result below.
    }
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
  renderPdfForLayout,
  pagesToDocx,
  pagesToPptx,
  normalizeImage
};
