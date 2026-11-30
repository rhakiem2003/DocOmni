const path = require('node:path');
const { Document, Paragraph, ImageRun, Packer, SectionType } = require('docx');
const PptxGenJS = require('pptxgenjs');
const PDFDocument = require('pdfkit');
const imageSize = require('image-size');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { renderPdfPages, extractPdfTextGeometry } = require('./pdf-render-engine');
const {
  geometryRowsToBlocks,
  textLinesToBlocks,
  blocksToDocx,
  blocksToPptx,
  countTables
} = require('./layout-rebuild-engine');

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
  const emptyPages = geometry.pages.filter(page => !(page.rows || []).length);
  let rendered = null;
  if (emptyPages.length) {
    rendered = await renderPdfPages(buffer, {
      maxScannedPages: Math.min(40, geometry.pages.length),
      scale: options.scale || 2,
      maxDimension: options.maxDimension || 2800,
      maxPixels: options.maxPixels || 6000000
    });
  }
  const pagesBlocks = geometry.pages.map(page => {
    const blocks = geometryRowsToBlocks(page.rows);
    if (!blocks.length) {
      const renderedPage = rendered?.pages.find(candidate => candidate.pageNumber === page.pageNumber);
      if (renderedPage?.image) {
        blocks.push({
          type: 'pageImage',
          image: renderedPage.image,
          widthPoints: page.widthPoints,
          heightPoints: page.heightPoints
        });
      }
    }
    return { blocks, page };
  });

  const hasEditableContent = pagesBlocks.some(({ blocks }) =>
    blocks.some(block => block.type !== 'pageImage'));
  if (!hasEditableContent) {
    // Fully scanned document: try OCR so the result is still editable.
    const images = pagesBlocks.map(({ blocks }) => blocks.find(block => block.type === 'pageImage')).filter(Boolean);
    if (images.length) {
      try {
        const { recognizeImage } = require('./ocr-engine');
        let recovered = false;
        for (const record of pagesBlocks) {
          const imageBlock = record.blocks.find(block => block.type === 'pageImage');
          if (!imageBlock) continue;
          const ocr = await recognizeImage(imageBlock.image, { speedMode: true });
          const lines = String(ocr?.text || '').split('\n');
          const blocks = textLinesToBlocks(lines);
          if (blocks.length) {
            record.blocks = blocks;
            record.ocrReconstructed = true;
            recovered = true;
          }
        }
        if (!recovered) {
          throw new Error(
            'PDF ini hasil pindai tanpa teks yang terbaca dan OCR tidak memperoleh konten; ' +
            'gunakan Extract Text/OCR dulu, lalu konversi dari teks tersebut.'
          );
        }
      } catch (error) {
        if (/hasil pindai/.test(String(error?.message))) throw error;
        throw new Error(
          'PDF hasil pindai belum bisa direkonstruksi otomatis (OCR gagal: ' +
          String(error?.message || error) + '). Coba mode Extract Text dengan OCR lebih dulu.'
        );
      }
    } else {
      throw new Error('Tidak ada teks yang dapat disusun ulang dari PDF ini.');
    }
  }

  const tableCount = countTables(pagesBlocks);
  const pageImageCount = pagesBlocks.reduce(
    (sum, { blocks }) => sum + blocks.filter(block => block.type === 'pageImage').length, 0);
  const ocrPageCount = pagesBlocks.filter(record => record.ocrReconstructed).length;
  const bufferOut = target === 'docx'
    ? await blocksToDocx(pagesBlocks, sourceName, options)
    : await blocksToPptx(pagesBlocks, sourceName);
  const extensionName = target === 'docx' ? 'docx' : 'pptx';
  const warnings = [
    'Layout direkonstruksi sebagai teks, heading, dan tabel yang dapat diedit — bukan gambar halaman.',
    'Rekonstruksi berbasis posisi teks; presisi per-piksel terhadap sumber tidak dijamin, tetapi seluruh kata dapat dipilih dan diedit.'
  ];
  if (tableCount) warnings.push(tableCount + ' tabel terdeteksi dari kesejajaran kolom dan disusun ulang sebagai tabel asli.');
  if (ocrPageCount) warnings.push(ocrPageCount + ' halaman pindai direkonstruksi dari hasil OCR; periksa ejaan dan kolomnya.');
  if (pageImageCount) warnings.push(pageImageCount + ' halaman tanpa teks tertanam sebagai gambar karena tidak ada konten yang dapat dibaca bahkan setelah OCR.');
  return {
    filename: safeBaseName(sourceName) + '_layout-preserved.' + extensionName,
    mimeType: MIME[target],
    dataBase64: bufferOut.toString('base64'),
    sizeBytes: bufferOut.length,
    pageCount: pagesBlocks.length,
    conversionMode: 'preserve-layout',
    layoutMethod: pageImageCount ? 'editable-layout-rebuild+image-fallback' : 'editable-layout-rebuild',
    editableText: true,
    tableCount,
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
    return rebuildPdfLayout(buffer, sourceName, target, options);
  }

  if (['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) {
    const normalized = await normalizeImage(buffer);
    if (target === 'pdf') return imageToPdf(normalized, sourceName);
    // For docx/pptx, OCR the image so the preserved layout stays editable.
    try {
      const { recognizeImage } = require('./ocr-engine');
      const ocr = await recognizeImage(normalized.buffer, { speedMode: true });
      const blocks = textLinesToBlocks(String(ocr?.text || '').split('\n'));
      if (blocks.length) {
        const pagesBlocks = [{ blocks, page: { widthPoints: pointsForImage(normalized.width, normalized.height).width, heightPoints: pointsForImage(normalized.width, normalized.height).height } }];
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
            'Gambar dibaca dengan OCR lalu disusun ulang sebagai teks/tabel yang dapat diedit; periksa akurasi katanya.',
            'Posisi layout perkiraan dari baris OCR, bukan koordinas piksel asli.'
          ]
        };
      }
    } catch (error) {
      // Fall through to the image-embed result below.
    }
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
  renderPdfForLayout,
  pagesToDocx,
  pagesToPptx,
  normalizeImage
};
