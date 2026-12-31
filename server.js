const express = require('express');
const multer = require('multer');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');
const AdmZip = require('adm-zip');
const { extractDocumentText, createOutputFile, createConversionWorkbook, SUPPORTED_INPUTS } = require('./document-engine');
const { createLayoutPreservingFile } = require('./layout-converter');
const { extractStructuredData, createStructuredExport, SUPPORTED_DATA_INPUTS } = require('./structured-data-engine');
const { paddleStatus } = require('./paddle-ocr-engine');
const { scanDocument } = require('./image-preprocessing-engine');
const PDFDocument = require('pdfkit');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const MAX_FILE_SIZE = 20 * 1024 * 1024;
const MAX_BATCH_BYTES = 100 * 1024 * 1024;
const MAX_EXPORT_CELLS = 150000;

app.disable('x-powered-by');
const EXTRA_ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((value) => value.trim().replace(/\/$/, ''))
  .filter(Boolean);

function isSameOrigin(origin, requestHost) {
  if (!origin || !requestHost) return false;
  try {
    return new URL(origin).host.toLowerCase() === requestHost.toLowerCase();
  } catch {
    return false;
  }
}

// Only same-origin requests (the bundled UI, including LAN clients that load
// the page from this server) and explicitly listed ALLOWED_ORIGINS are
// accepted. Other localhost ports are not trusted: any other local app could
// otherwise call the unauthenticated loopback API and read uploaded documents.
function isAllowedOrigin(origin, requestHost) {
  if (!origin) return true;
  if (EXTRA_ALLOWED_ORIGINS.includes(origin.replace(/\/$/, ''))) return true;
  return isSameOrigin(origin, requestHost);
}

// CORS is resolved per request so a deployed instance accepts its own public
// origin; the static `cors` origin callback cannot read the Host header.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (!isAllowedOrigin(origin, req.headers.host)) return next(new Error('Origin not allowed'));
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-DocOmni-Key');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  return next();
});
// Access is granted by possession of the Android bridge APK, not by IP or
// User-Agent. The APK carries DOCOMNI_BRIDGE_KEY, exchanges it for a short-lived
// single-use token, and the browser redeems that token for a signed session
// cookie. A device without the APK cannot obtain either one.
const BRIDGE_KEY = String(process.env.DOCOMNI_BRIDGE_KEY || '').trim();
const SIGNING_SECRET = crypto
  .createHash('sha256')
  .update('docomni-bridge-grant:' + BRIDGE_KEY)
  .digest();
const GRANT_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const TOKEN_MAX_AGE_MS = 60 * 1000;
const usedTokens = new Map();

function clientIp(req) {
  return String(req.socket.remoteAddress || '').replace(/^::ffff:/i, '');
}

function isLoopbackAddress(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

const ANDROID_RELEASE_DIR = path.join(__dirname, 'android-bridge');
const ANDROID_RELEASE_META = path.join(ANDROID_RELEASE_DIR, 'release.json');

function hasBridgeKey(req) {
  return Boolean(BRIDGE_KEY) && safeEqual(req.get('x-docomni-key') || '', BRIDGE_KEY);
}

// Reads the release manifest published by scripts/publish-apk.js. Read on
// every request so a freshly published APK is offered without restarting the
// server.
function readAndroidRelease() {
  try {
    const meta = JSON.parse(fs.readFileSync(ANDROID_RELEASE_META, 'utf8'));
    const versionCode = Number(meta.versionCode);
    const versionName = String(meta.versionName || '').trim();
    const sha256 = String(meta.sha256 || '').trim().toLowerCase();
    const filename = path.basename(String(meta.filename || 'DocOmniBridge.apk'));
    if (!Number.isInteger(versionCode) || versionCode <= 0) return null;
    if (!versionName || !/^[a-f0-9]{64}$/.test(sha256)) return null;
    const filePath = path.join(ANDROID_RELEASE_DIR, filename);
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size <= 0) return null;
    return {
      versionCode,
      versionName,
      sha256,
      size: stat.size,
      notes: String(meta.notes || '').slice(0, 2000),
      publishedAt: String(meta.publishedAt || ''),
      filePath
    };
  } catch {
    return null;
  }
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function signToken(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', SIGNING_SECRET).update(body).digest('base64url');
  return body + '.' + signature;
}

function readToken(token) {
  if (typeof token !== 'string') return null;
  const [body, signature] = token.split('.');
  if (!body || !signature) return null;
  const expected = crypto.createHmac('sha256', SIGNING_SECRET).update(body).digest('base64url');
  if (!safeEqual(signature, expected)) return null;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function readCookies(header) {
  const result = {};
  for (const part of String(header || '').split(';')) {
    const split = part.indexOf('=');
    if (split < 0) continue;
    const name = part.slice(0, split).trim();
    if (name) result[name] = part.slice(split + 1).trim();
  }
  return result;
}

function pruneUsedTokens(now) {
  for (const [nonce, expiry] of usedTokens) {
    if (expiry < now) usedTokens.delete(nonce);
  }
}

function hasValidGrant(req) {
  const grant = readToken(readCookies(req.headers.cookie).docomni_grant);
  return Boolean(grant && grant.scope === 'grant' && grant.exp > Date.now() && grant.ip === clientIp(req));
}

// Loopback is the processing computer itself and stays usable from its own
// browser. Every other request must present a signed session cookie obtained
// through the bridge APK. /api/health and the bridge handshake are the only
// public routes.
app.use((req, res, next) => {
  if (isLoopbackAddress(req.socket.remoteAddress)) return next();
  if (req.path === '/api/health'
    || req.path === '/api/bridge/token'
    || req.path === '/api/bridge/consume'
    || req.path === '/api/client-check'
    || req.path === '/api/app/version'
    || req.path === '/api/app/download') return next();
  if (hasValidGrant(req)) {
    const address = clientIp(req);
    if (/^100\./.test(address)) {
      console.log('[DocOmni] Klien Tailscale bersertifikat APK diterima:', address);
    }
    return next();
  }
  console.log('[DocOmni] Akses ditolak (tanpa kunci APK):', req.socket.remoteAddress, '| UA:', String(req.get('user-agent') || '').slice(0, 160));
  if (req.path.startsWith('/api/')) {
    return res.status(403).json({ success: false, error: 'Akses memerlukan APK DocOmni.' });
  }
  return res.status(403).type('text/plain').send('Akses memerlukan APK DocOmni.');
});

let heavyJobActive = false;
function limitHeavyJobs(req, res, next) {
  if (heavyJobActive) {
    return res.status(429).json({
      success: false,
      error: 'Komputer pemroses sedang mengerjakan dokumen lain. Tunggu hingga selesai, lalu coba kembali.'
    });
  }
  heavyJobActive = true;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    heavyJobActive = false;
  };
  // Release only once the handler has actually produced its response. Do NOT
  // release on socket 'close': an aborted client would otherwise free the slot
  // while the OCR/conversion job keeps running, allowing unlimited parallel
  // heavy jobs. Every route ends its response (success or error), which calls
  // the wrapped res.end and releases the lock even if the client is gone.
  const endResponse = res.end;
  res.end = function patchedEnd(...args) {
    const result = endResponse.apply(this, args);
    release();
    return result;
  };
  res.once('finish', release);
  next();
}

// Reject an oversized batch body before Multer buffers it in memory.
function rejectOversizedBatch(req, res, next) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BATCH_BYTES + 5 * 1024 * 1024) {
    return res.status(413).json({
      success: false,
      error: 'Ukuran total batch melebihi 100 MB. Kurangi jumlah atau ukuran file.'
    });
  }
  return next();
}

app.use(express.json({ limit: '25mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: 10 },
  fileFilter(req, file, callback) {
    const extension = path.extname(file.originalname || '').toLowerCase();
    if (!SUPPORTED_INPUTS.has(extension) || (req.path.startsWith('/api/extract-data') && !SUPPORTED_DATA_INPUTS.has(extension))) {
      return callback(new Error('Format file tidak didukung untuk fitur ini.'));
    }
    callback(null, true);
  }
});

function resolveOcrModeUsed(extracted, requestedMode) {
  const pages = extracted?.ocrReview?.pages || [];
  return pages.some(page => /tesseract|paddleocr/i.test(String(page.engine || ''))) ? requestedMode : 'native';
}

function safeDisplayName(value) {
  return path.basename(String(value || 'document')).replace(/[\u0000-\u001F]/g, '').slice(0, 180);
}

function createImagePdf(imageBuffer) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ autoFirstPage: false, margin: 0 });
      const chunks = [];
      doc.on('data', chunk => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      const image = doc.openImage(imageBuffer);
      const landscape = image.width > image.height;
      const pageWidth = landscape ? 841.89 : 595.28;
      const pageHeight = landscape ? 595.28 : 841.89;
      doc.addPage({ size: [pageWidth, pageHeight], margin: 0 });
      const margin = 16;
      const scale = Math.min((pageWidth - margin * 2) / image.width, (pageHeight - margin * 2) / image.height);
      const drawWidth = image.width * scale;
      const drawHeight = image.height * scale;
      doc.image(imageBuffer, (pageWidth - drawWidth) / 2, (pageHeight - drawHeight) / 2, {
        width: drawWidth,
        height: drawHeight
      });
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

function validateFileSignature(file) {
  const extension = path.extname(file.originalname || '').toLowerCase();
  const buffer = file.buffer;
  if (extension === '.pdf') return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  if (extension === '.png') return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (extension === '.jpg' || extension === '.jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (extension === '.webp') return buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  if (['.docx', '.xlsx', '.xlsm', '.pptx'].includes(extension)) {
    try {
      const zip = new AdmZip(buffer);
      const requiredEntry = extension === '.pptx' ? 'ppt/presentation.xml'
        : extension === '.docx' ? 'word/document.xml' : 'xl/workbook.xml';
      return Boolean(zip.getEntry(requiredEntry));
    } catch { return false; }
  }
  return !buffer.includes(0);
}

function getSourceInfo(file, extracted) {
  return {
    filename: safeDisplayName(file.originalname),
    sizeBytes: file.size,
    type: extracted.sourceType,
    pageCount: extracted.pageCount,
    characterCount: extracted.characterCount,
    hasText: extracted.hasText,
    confidence: extracted.confidence == null ? null : extracted.confidence,
    preprocessing: extracted.preprocessing || null
  };
}

async function processDocument(req, res, defaultFormat, purpose = 'convert') {
  if (!req.file) return res.status(400).json({ success: false, error: 'Pilih satu berkas terlebih dahulu.' });
  if (!validateFileSignature(req.file)) {
    return res.status(400).json({ success: false, error: 'Isi berkas tidak cocok dengan ekstensi. Berkas mungkin rusak atau formatnya salah.' });
  }

  const isExtraction = purpose === 'extract';
  const requestedOcrMode = ['accurate', 'deep'].includes(String(req.body.ocrMode || '').toLowerCase()) ? 'accurate' : 'fast';
  const sourceName = safeDisplayName(req.file.originalname);
  const extension = path.extname(sourceName).toLowerCase();
  const targetFormat = String(req.body.targetFormat || defaultFormat).toLowerCase().replace(/^\./, '');
  const conversionMode = req.body.conversionMode === 'preserve' ? 'preserve' : 'editable';
  const supportedTargets = new Set(['pdf', 'docx', 'xlsx', 'pptx', 'txt', 'md']);
  if (!supportedTargets.has(targetFormat)) {
    return res.status(400).json({ success: false, error: 'Format tujuan tidak didukung.' });
  }

  const mime = {
    pdf: 'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    txt: 'text/plain; charset=utf-8',
    md: 'text/markdown; charset=utf-8'
  }[targetFormat];

  // Same-format conversion keeps the original bytes for download. It never
  // runs extraction — Convert delivers a file, Extract Text delivers text.
  if (extension === '.' + targetFormat) {
    const base = path.basename(sourceName, extension).replace(/[^a-zA-Z0-9_-]+/g, '_') || 'document';
    const download = {
      filename: base + '_copy.' + targetFormat,
      mimeType: mime,
      dataBase64: req.file.buffer.toString('base64'),
      sizeBytes: req.file.size,
      conversionMode: 'copy-original',
      layoutMethod: 'original-file-copy'
    };
    if (!isExtraction) {
      return res.json({
        success: true,
        result: '',
        contentDisplay: 'none',
        sourceInfo: {
          filename: sourceName, sizeBytes: req.file.size, type: extension.slice(1),
          pageCount: null, characterCount: null, hasText: null,
          conversionMode: 'copy-original', layoutPreserved: true
        },
        warnings: [],
        download,
        conversionInfo: { mode: 'copy-original', layoutPreserved: true, editable: true }
      });
    }
    const extracted = await extractDocumentText(req.file.buffer, sourceName, {
      speedMode: requestedOcrMode === 'fast', includeOcrReview: true
    });
    return res.json({
      success: true,
      ocrMode: requestedOcrMode,
      rawText: extracted.rawText || extracted.text,
      ocrReview: extracted.ocrReview || null,
      result: extracted.text,
      sourceInfo: {
        filename: sourceName, sizeBytes: req.file.size, type: extension.slice(1),
        pageCount: extracted.pageCount ?? null,
        characterCount: extracted.characterCount,
        hasText: extracted.hasText,
        conversionMode: 'copy-original', layoutPreserved: true
      },
      warnings: extracted.warnings || [],
      download
    });
  }

  // Excel output for Convert is a document workbook: ONE worksheet holding
  // the full document. Per-table worksheets belong to Extract Data only.
  if (targetFormat === 'xlsx' && !isExtraction) {
    const ocrMode = ['fast', 'deep'].includes(req.body.ocrMode) ? req.body.ocrMode : 'auto';
    const extracted = await extractDocumentText(req.file.buffer, sourceName, { speedMode: ocrMode !== 'deep' });
    if (!extracted.hasText) {
      return res.status(422).json({
        success: false,
        error: 'Tidak ada teks yang dapat dibaca dari berkas ini untuk disusun ke Excel.',
        sourceInfo: { filename: sourceName, sizeBytes: req.file.size, type: extension.slice(1), pageCount: extracted.pageCount },
        warnings: extracted.warnings || []
      });
    }
    const download = await createConversionWorkbook(extracted.text, sourceName, extension);
    return res.json({
      success: true,
      result: '',
      contentDisplay: 'none',
      sourceInfo: {
        filename: sourceName, sizeBytes: req.file.size, type: extension.slice(1),
        pageCount: extracted.pageCount ?? null,
        characterCount: extracted.characterCount,
        hasText: extracted.hasText,
        conversionMode: 'document-workbook',
        layoutPreserved: false
      },
      warnings: extracted.warnings || [],
      download,
      conversionInfo: { mode: 'document-workbook', singleSheet: true, layoutPreserved: false, editable: true }
    });
  }

  // Extract Data keeps the structured-table pipeline (one sheet per table).
  if (targetFormat === 'xlsx') {
    const ocrMode = ['fast', 'deep'].includes(req.body.ocrMode) ? req.body.ocrMode : 'auto';
    const structured = await extractStructuredData(req.file.buffer, sourceName, { ocrMode });
    if (!structured.success) return res.status(422).json(structured);
    let tables = Array.isArray(structured.tables) ? structured.tables : [];
    const warnings = [...(structured.warnings || [])];
    if (!tables.length) {
      const extracted = await extractDocumentText(req.file.buffer, sourceName);
      const lines = String(extracted.text || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      if (!lines.length) {
        return res.status(422).json({
          success: false,
          error: 'Tidak ada teks atau tabel yang dapat disusun ke Excel.',
          sourceInfo: structured.sourceInfo,
          warnings
        });
      }
      tables = [{
        id: 'document-lines', name: 'Extracted Lines',
        headers: ['Line', 'Extracted text'],
        rows: lines.map((line, index) => [String(index + 1), line]),
        rowCount: lines.length, columnCount: 2,
        extractionMethod: 'text-lines-fallback', confidence: null,
        reviewRequired: true, headerDetected: true,
        warnings: ['Tidak ditemukan tabel terstruktur. Konten disimpan sebagai baris teks, bukan diklaim sebagai tabel sumber.']
      }];
      warnings.push('Tidak ditemukan tabel terstruktur; Excel berisi daftar baris teks untuk pemeriksaan.');
    }
    const download = await createStructuredExport('xlsx', tables, structured.sourceInfo, 0);
    return res.json({
      success: true,
      result: tables.map(table => table.name + '\n' + table.headers.join('\t') + '\n' +
        (table.rows || []).map(row => row.join('\t')).join('\n')).join('\n\n'),
      sourceInfo: {
        filename: sourceName, sizeBytes: req.file.size, type: extension.slice(1),
        pageCount: structured.sourceInfo?.pageCount ?? null,
        characterCount: structured.sourceInfo?.characterCount ?? null,
        tableCount: tables.length,
        conversionMode: 'structured-data',
        extractionMethod: structured.extractionMethod
      },
      warnings,
      download,
      conversionInfo: { mode: 'structured-data', layoutPreserved: false, editable: true }
    });
  }

  if (conversionMode === 'preserve') {
    try {
      const download = await createLayoutPreservingFile(targetFormat, req.file.buffer, sourceName);
      if (!isExtraction) {
        // Convert delivers the visual file only; no extracted-text preview.
        return res.json({
          success: true,
          result: '',
          contentDisplay: 'none',
          sourceInfo: {
            filename: sourceName, sizeBytes: req.file.size, type: extension.slice(1),
            pageCount: download.pageCount ?? null,
            characterCount: null, hasText: null,
            conversionMode: download.conversionMode,
            layoutMethod: download.layoutMethod,
            editableText: download.editableText ?? false,
            ocrPageCount: download.ocrPageCount ?? 0,
            ocrGeometryPageCount: download.ocrGeometryPageCount ?? 0,
            ocrTextFallbackPageCount: download.ocrTextFallbackPageCount ?? 0,
            ocrWordCount: download.ocrWordCount ?? 0,
            ocrMeanConfidence: download.ocrMeanConfidence ?? null,
            imageFallbackPageCount: download.imageFallbackPageCount ?? 0,
            ocrFailedPages: download.ocrFailedPages || [],
            layoutPreserved: true
          },
          warnings: [...(download.warnings || [])],
          download,
          conversionInfo: {
            mode: download.conversionMode,
            layoutMethod: download.layoutMethod,
            editableText: download.editableText ?? false,
            ocrPageCount: download.ocrPageCount ?? 0,
            ocrGeometryPageCount: download.ocrGeometryPageCount ?? 0,
            ocrTextFallbackPageCount: download.ocrTextFallbackPageCount ?? 0,
            ocrWordCount: download.ocrWordCount ?? 0,
            ocrMeanConfidence: download.ocrMeanConfidence ?? null,
            imageFallbackPageCount: download.imageFallbackPageCount ?? 0,
          }
        });
      }
      // Extraction still needs the real source text next to the visual file.
      let extracted = null;
      let extractionWarning = null;
      try {
        extracted = await extractDocumentText(req.file.buffer, sourceName);
      } catch (error) {
        extractionWarning = 'Teks sumber tidak dapat diekstrak; berkas visual tetap tersedia untuk diunduh.';
      }
      const warnings = [...(download.warnings || []), ...(extracted?.warnings || [])];
      if (extractionWarning) warnings.push(extractionWarning);
      return res.json({
        success: true,
        result: extracted?.text || '',
        sourceInfo: {
          filename: sourceName, sizeBytes: req.file.size, type: extension.slice(1),
          pageCount: download.pageCount ?? extracted?.pageCount ?? null,
          characterCount: extracted?.characterCount ?? null,
          hasText: extracted?.hasText ?? null,
          conversionMode: download.conversionMode,
          layoutMethod: download.layoutMethod,
          editableText: download.editableText ?? false,
          ocrPageCount: download.ocrPageCount ?? 0,
          ocrGeometryPageCount: download.ocrGeometryPageCount ?? 0,
          ocrTextFallbackPageCount: download.ocrTextFallbackPageCount ?? 0,
          ocrWordCount: download.ocrWordCount ?? 0,
          ocrMeanConfidence: download.ocrMeanConfidence ?? null,
          imageFallbackPageCount: download.imageFallbackPageCount ?? 0,
          ocrFailedPages: download.ocrFailedPages || [],
          layoutPreserved: true
        },
        warnings,
        download,
        conversionInfo: {
          mode: download.conversionMode,
          layoutMethod: download.layoutMethod,
          editableText: download.editableText ?? false,
          ocrPageCount: download.ocrPageCount ?? 0,
          ocrGeometryPageCount: download.ocrGeometryPageCount ?? 0,
          ocrTextFallbackPageCount: download.ocrTextFallbackPageCount ?? 0,
          ocrWordCount: download.ocrWordCount ?? 0,
          ocrMeanConfidence: download.ocrMeanConfidence ?? null,
          imageFallbackPageCount: download.imageFallbackPageCount ?? 0,
        }
      });
    } catch (error) {
      return res.status(422).json({
        success: false,
        error: String(error.message || error),
        suggestion: 'Pilih format tujuan DOCX atau PPTX untuk rekonstruksi layout yang dapat diedit, atau mode Editable Content untuk alur teks biasa.'
      });
    }
  }

  const extracted = await extractDocumentText(req.file.buffer, sourceName, isExtraction ? {
    speedMode: requestedOcrMode === 'fast', includeOcrReview: true
  } : {});
  if (!extracted.hasText) {
    return res.status(422).json({
      success: false,
      error: extracted.sourceType === 'pdf'
        ? 'Tidak ada teks yang dapat dibaca dari PDF. Untuk mempertahankan tampilan visual, gunakan mode Preserve Layout.'
        : 'Tidak ada teks yang berhasil dibaca dari berkas ini.',
      sourceInfo: {
        filename: sourceName, sizeBytes: req.file.size, type: extracted.sourceType,
        pageCount: extracted.pageCount
      },
      warnings: extracted.warnings
    });
  }
  const download = await createOutputFile(targetFormat, extracted.text, sourceName);
  const warnings = [...(extracted.warnings || []),
    'Mode Editable Content membangun ulang dokumen dari teks. Posisi teks, gambar, font, header/footer, formula, dan layout kompleks dapat berbeda dari sumber.'
  ];
  return res.json({
    success: true,
    ...(isExtraction ? {
      ocrMode: requestedOcrMode,
      rawText: extracted.rawText || extracted.text,
      ocrReview: extracted.ocrReview || null
    } : {}),
    result: isExtraction ? extracted.text : '',
    contentDisplay: isExtraction ? 'text' : 'none',
    sourceInfo: {
      ...getSourceInfo(req.file, extracted),
      ...(isExtraction ? { ocrModeUsed: resolveOcrModeUsed(extracted, requestedOcrMode) } : {}),
      conversionMode: 'editable-reflow',
      layoutPreserved: false
    },
    warnings,
    download,
    conversionInfo: { mode: 'editable-reflow', layoutPreserved: false, editableText: true }
  });
}
function validateExportTables(tables) {
  if (!Array.isArray(tables) || tables.length < 1 || tables.length > 30) return 'Data tabel tidak valid.';
  let totalCells = 0;
  for (const table of tables) {
    if (!table || !Array.isArray(table.headers) || !Array.isArray(table.rows)) return 'Struktur tabel tidak valid.';
    if (table.headers.length < 1 || table.headers.length > 100 || table.rows.length > 10000) return 'Ukuran tabel melewati batas ekspor.';
    totalCells += table.headers.length * (table.rows.length + 1);
    if (table.rows.some(row => !Array.isArray(row) || row.length > table.headers.length)) return 'Baris tabel tidak valid.';
    if (table.headers.some(value => String(value).length > 500)) return 'Nama kolom terlalu panjang.';
  }
  if (totalCells > MAX_EXPORT_CELLS) return 'Jumlah sel melewati batas ekspor lokal (' + MAX_EXPORT_CELLS.toLocaleString('id-ID') + ').';
  return null;
}

app.get(['/favicon.svg', '/favicon.ico'], (req, res) => {
  res.type('image/svg+xml').sendFile(path.join(__dirname, 'favicon.svg'));
});

app.get('/app.css', (req, res) => {
  res.type('text/css').sendFile(path.join(__dirname, 'app.css'));
});

app.get('/assets/lucide.js', (req, res) => {
  res.type('application/javascript').sendFile(path.join(__dirname, 'node_modules', 'lucide', 'dist', 'umd', 'lucide.min.js'));
});

app.get('/assets/pdfjs/:asset', (req, res) => {
  const allowedAssets = new Set(['pdf.min.mjs', 'pdf.worker.min.mjs']);
  if (!allowedAssets.has(req.params.asset)) return res.sendStatus(404);
  res.type('text/javascript').sendFile(path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build', req.params.asset));
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    system: 'DocOmni Document Extraction Engine',
    engine: 'real-document-parsers',
    ocrEngines: { tesseract: true, paddle: paddleStatus(), languageAudit: true },
    supportedInputs: [...SUPPORTED_INPUTS],
    structuredDataInputs: [...SUPPORTED_DATA_INPUTS],
    structuredExports: ['xlsx', 'csv', 'json'],
    maxFileSizeBytes: MAX_FILE_SIZE,
    timestamp: new Date().toISOString()
  });
});

// The bridge APK proves possession of the shared key and receives a
// single-use token bound to its source IP. No key, no token, no access.
app.get('/api/bridge/token', (req, res) => {
  if (!BRIDGE_KEY || !safeEqual(req.get('x-docomni-key') || '', BRIDGE_KEY)) {
    return res.status(403).json({ success: false, error: 'Kunci APK tidak valid.' });
  }
  const now = Date.now();
  pruneUsedTokens(now);
  const nonce = crypto.randomBytes(16).toString('hex');
  const token = signToken({
    scope: 'token',
    ip: clientIp(req),
    nonce,
    exp: now + TOKEN_MAX_AGE_MS
  });
  res.set('Cache-Control', 'no-store');
  res.json({ status: 'ok', token });
});

// The browser redeems the one-time token. The server sets a signed, IP-bound
// session cookie so subsequent page and API requests work without a header.
app.get('/api/bridge/consume', (req, res) => {
  const token = readToken(req.query.token);
  const now = Date.now();
  if (!token || token.scope !== 'token' || token.exp < now
    || token.ip !== clientIp(req) || usedTokens.has(token.nonce)) {
    return res.status(401).type('text/plain').send('Token APK tidak valid atau sudah dipakai.');
  }
  pruneUsedTokens(now);
  usedTokens.set(token.nonce, token.exp);
  const grant = signToken({
    scope: 'grant',
    ip: token.ip,
    exp: now + GRANT_MAX_AGE_MS,
    nonce: crypto.randomBytes(16).toString('hex')
  });
  res.cookie('docomni_grant', grant, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: GRANT_MAX_AGE_MS
  });
  res.redirect('/');
});

// Lightweight probe used by the APK before it requests a token. The key is
// required here too, so this endpoint cannot be used as a free reachability
// oracle by a device that does not have the APK.
app.get('/api/client-check', (req, res) => {
  if (!hasBridgeKey(req)) {
    return res.status(403).json({ success: false, error: 'Kunci APK tidak valid.' });
  }
  res.set('Cache-Control', 'no-store');
  res.json({ status: 'ok', authorized: true });
});

// Auto-update for the bridge APK. Both routes require the same embedded APK
// key as the bridge handshake, so devices without the APK cannot enumerate
// versions or download the package.
app.get('/api/app/version', (req, res) => {
  if (!hasBridgeKey(req)) {
    return res.status(403).json({ success: false, error: 'Kunci APK tidak valid.' });
  }
  const release = readAndroidRelease();
  if (!release) {
    return res.status(404).json({ success: false, error: 'Rilis APK belum tersedia di server.' });
  }
  res.set('Cache-Control', 'no-store');
  res.json({
    success: true,
    versionCode: release.versionCode,
    versionName: release.versionName,
    sha256: release.sha256,
    size: release.size,
    notes: release.notes,
    publishedAt: release.publishedAt,
    url: '/api/app/download'
  });
});

app.get('/api/app/download', (req, res) => {
  if (!hasBridgeKey(req)) {
    return res.status(403).json({ success: false, error: 'Kunci APK tidak valid.' });
  }
  const release = readAndroidRelease();
  if (!release) {
    return res.status(404).json({ success: false, error: 'Rilis APK belum tersedia di server.' });
  }
  res.set('Cache-Control', 'no-store');
  res.set('X-DocOmni-Version-Code', String(release.versionCode));
  res.set('X-DocOmni-Sha256', release.sha256);
  res.sendFile(release.filePath, {
    headers: {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': 'attachment; filename="DocOmniBridge.apk"'
    }
  });
});

// Camera scan: detects the document quadrilateral, corrects perspective and
// skew, and applies a document filter. The cleaned page can be previewed,
// downloaded, turned into a one-page PDF, or passed on to OCR.
app.post('/api/scan', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: 'Pilih foto terlebih dahulu.' });
    const extension = path.extname(req.file.originalname || '').toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp'].includes(extension)) {
      return res.status(415).json({ success: false, error: 'Format foto tidak didukung. Gunakan JPG, PNG, atau WebP.' });
    }
    if (!validateFileSignature(req.file)) {
      return res.status(400).json({ success: false, error: 'Isi berkas tidak cocok dengan ekstensi. Berkas mungkin rusak atau formatnya salah.' });
    }
    const filter = ['auto', 'original', 'gray', 'bw'].includes(req.body.filter) ? req.body.filter : 'auto';
    const result = await scanDocument(req.file.buffer, { filter });
    return res.json({
      success: true,
      imageBase64: result.buffer.toString('base64'),
      mime: result.mime,
      width: result.width,
      height: result.height,
      metadata: result.metadata
    });
  } catch (error) {
    console.error('[DocOmni] Scan error:', error);
    return res.status(500).json({ success: false, error: 'Foto gagal dirapikan. Coba lagi atau gunakan foto lain.' });
  }
});

app.post('/api/scan/pdf', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: 'Pilih foto hasil scan terlebih dahulu.' });
    const extension = path.extname(req.file.originalname || '').toLowerCase();
    if (!['.png', '.jpg', '.jpeg'].includes(extension)) {
      return res.status(415).json({ success: false, error: 'PDF scan hanya mendukung gambar JPG atau PNG.' });
    }
    if (!validateFileSignature(req.file)) {
      return res.status(400).json({ success: false, error: 'Isi berkas tidak cocok dengan ekstensi. Berkas mungkin rusak atau formatnya salah.' });
    }
    const pdf = await createImagePdf(req.file.buffer);
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', 'attachment; filename="pindai.pdf"');
    res.set('Cache-Control', 'no-store');
    return res.send(pdf);
  } catch (error) {
    console.error('[DocOmni] Scan PDF error:', error);
    return res.status(500).json({ success: false, error: 'PDF hasil scan gagal dibuat. Coba lagi.' });
  }
});

app.post('/api/convert', limitHeavyJobs, upload.single('file'), async (req, res, next) => {
  try { await processDocument(req, res, 'pdf', 'convert'); }
  catch (error) { next(error); }
});

app.post('/api/extract', limitHeavyJobs, upload.single('file'), async (req, res, next) => {
  try { await processDocument(req, res, 'txt', 'extract'); }
  catch (error) { next(error); }
});

app.post('/api/extract-data', limitHeavyJobs, upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: 'Pilih satu dokumen atau spreadsheet terlebih dahulu.' });
    if (!validateFileSignature(req.file)) {
      return res.status(400).json({ success: false, error: 'Isi berkas tidak cocok dengan ekstensi. Berkas mungkin rusak atau formatnya salah.' });
    }
    const ocrMode = ['fast', 'deep'].includes(req.body.ocrMode) ? req.body.ocrMode : 'auto';
    const result = await extractStructuredData(req.file.buffer, req.file.originalname, { ocrMode });
    if (!result.success) return res.status(422).json(result);
    if (!result.tables.length) {
      return res.status(422).json({ success: false, error: 'Tidak ada tabel atau baris data yang dapat disusun dari dokumen ini.', ...result });
    }
    return res.json(result);
  } catch (error) { next(error); }
});

app.post('/api/extract-data/batch', rejectOversizedBatch, limitHeavyJobs, upload.array('files', 10), async (req, res, next) => {
  try {
    const files = Array.isArray(req.files) ? req.files : [];
    if (!files.length) return res.status(400).json({ success: false, error: 'Pilih minimal satu dokumen.' });
    const totalUploadBytes = files.reduce((sum, file) => sum + file.size, 0);
    if (totalUploadBytes > MAX_BATCH_BYTES) {
      return res.status(413).json({ success: false, error: 'Ukuran total batch melebihi 100 MB. Kurangi jumlah atau ukuran file.' });
    }
    const outputMode = req.body.outputMode === 'receipt-items' ? 'receipt-items' : 'receipt-summary';
    const ocrMode = ['fast', 'deep'].includes(req.body.ocrMode) ? req.body.ocrMode : 'auto';
    const batchId = 'B-' + require('node:crypto').randomBytes(4).toString('hex').toUpperCase();
    const warnings = [];
    const sourceFiles = [];
    const summaryRows = [];
    const itemRows = [];
    const genericTables = [];
    let firstReceiptAnalysis = null;
    let firstRetailAnalysis = null;
    let totalSize = 0;
    let totalCharacters = 0;
    let totalOcrDurationMs = 0;
    let totalOcrPasses = 0;

    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      if (!validateFileSignature(file)) {
        warnings.push(file.originalname + ': tanda tangan file tidak cocok; file dilewati.');
        continue;
      }
      const result = await extractStructuredData(file.buffer, file.originalname, { ocrMode });
      if (!result.success) {
        warnings.push(file.originalname + ': ' + (result.error || 'gagal diproses.'));
        continue;
      }
      const documentId = batchId + '-' + String(index + 1).padStart(3, '0');
      totalSize += file.size;
      totalCharacters += Number(result.sourceInfo?.characterCount || 0);
      totalOcrDurationMs += Number(result.sourceInfo?.preprocessing?.durationMs || 0);
      totalOcrPasses += Number(result.sourceInfo?.preprocessing?.ocrPassCount || 0);
      sourceFiles.push({
        document_id: documentId, filename: safeDisplayName(file.originalname),
        type: path.extname(file.originalname).slice(1).toLowerCase(),
        sizeBytes: file.size, extractionMethod: result.extractionMethod,
        ocrMode: result.sourceInfo?.ocrMode || null,
        ocrModeRequested: result.sourceInfo?.ocrModeRequested || ocrMode,
        ocrModeReason: result.sourceInfo?.ocrModeReason || null,
        imageSourceDetection: result.sourceInfo?.imageSourceDetection || null,
        tableCount: result.tables.length, rowCount: result.sourceInfo?.rowCount || 0,
        receiptDetected: Boolean(result.tables.find(table => table.name === 'Receipt Summary' || table.name === 'Receipt Item Dataset'))
      });
      warnings.push(...(result.warnings || []).map(message => file.originalname + ': ' + message));
      if (!firstReceiptAnalysis && result.receiptAnalysis) firstReceiptAnalysis = result.receiptAnalysis;
      if (!firstRetailAnalysis && result.retailReceiptAnalysis) firstRetailAnalysis = result.retailReceiptAnalysis;

      const summary = result.tables.find(table => table.name === 'Receipt Summary');
      const items = result.tables.find(table => table.name === 'Receipt Item Dataset');
      if (summary?.rows?.length) {
        const row = summary.rows[0].slice();
        row[0] = documentId;
        summaryRows.push([
          documentId, safeDisplayName(file.originalname), ...row,
          path.extname(file.originalname).slice(1).toLowerCase(), String(result.tables.length),
          String(result.sourceInfo?.rowCount || 0), result.extractionMethod || '',
          'review-required', (result.warnings || []).join(' | ')
        ]);
      } else {
        const receiptMetadata = result.receiptAnalysis?.metadata || {};
        summaryRows.push([
          documentId, safeDisplayName(file.originalname), documentId,
          receiptMetadata.date?.value || '', receiptMetadata.date?.value || '',
          receiptMetadata.merchant?.value || '', '',
          '', '', '', '', '', '', '', '', 'not-checked', '',
          result.sourceInfo?.rawOcrText || '',
          path.extname(file.originalname).slice(1).toLowerCase(), String(result.tables.length),
          String(result.sourceInfo?.rowCount || 0), result.extractionMethod || '',
          result.tables.length ? 'review-required' : 'no-structured-data',
          (result.warnings || []).join(' | ')
        ]);
      }

      if (items?.rows?.length) {
        for (let rowIndex = 0; rowIndex < items.rows.length; rowIndex++) {
          const row = items.rows[rowIndex].slice();
          row[0] = documentId;
          row[5] = documentId + '-ITEM-' + String(rowIndex + 1).padStart(4, '0');
          itemRows.push([documentId, safeDisplayName(file.originalname), ...row]);
        }
      } else {
        warnings.push(file.originalname + ': tidak ditemukan Receipt Item Dataset; tidak ada baris item yang ditambahkan.');
      }

      for (const table of result.tables) {
        if (table.name === 'Receipt Summary' || table.name === 'Receipt Item Dataset') continue;
        genericTables.push({
          ...table,
          id: documentId + '-' + table.id,
          name: safeDisplayName(file.originalname).slice(0, 18) + ' · ' + table.name,
          headers: ['document_id', 'source_file', ...table.headers],
          rows: (table.rows || []).map(row => [documentId, safeDisplayName(file.originalname), ...row]),
          rowCount: table.rowCount,
          warnings: [...(table.warnings || [])]
        });
      }
    }

    if (!sourceFiles.length) return res.status(422).json({ success: false, error: 'Tidak ada file yang berhasil diproses.', warnings });
    const tables = [];
    if (outputMode === 'receipt-summary') {
      tables.push({
        id: 'batch-receipt-summary', name: 'Receipt Summary',
        headers: ['document_id', 'source_file', 'receipt_id', 'date', 'date_raw', 'merchant', 'receipt_number',
          'subtotal', 'total', 'tax', 'service', 'discount', 'payment_method', 'payment_amount',
          'change_amount', 'payment_validation', 'payment_evidence', 'source_text',
          'document_type', 'extracted_table_count', 'extracted_row_count', 'extraction_method', 'review_status', 'warnings'],
        rows: summaryRows, rowCount: summaryRows.length, columnCount: 24,
        extractionMethod: 'multi-document-summary', confidence: null, reviewRequired: true, headerDetected: true,
        warnings: ['Satu baris mewakili satu dokumen. Untuk dokumen non-struk, kolom ringkasan struk dibiarkan kosong; metadata ekstraksi tetap dicatat.']
      });
      tables.push(...genericTables);
    } else {
      if (itemRows.length) {
        tables.push({
          id: 'batch-receipt-items', name: 'Receipt Item Dataset',
          headers: ['document_id', 'source_file', 'receipt_id', 'date', 'date_raw', 'merchant', 'receipt_number',
            'item_id', 'product_code', 'item', 'qty', 'unit_price', 'discount', 'line_total', 'currency',
            'row_status', 'review_required', 'ocr_confidence', 'unit_price_raw', 'line_total_raw', 'numeric_evidence', 'source_text'],
          rows: itemRows, rowCount: itemRows.length, columnCount: 22,
          extractionMethod: 'multi-receipt-item-dataset', confidence: null, reviewRequired: true, headerDetected: true,
          warnings: ['Satu baris mewakili satu item. document_id dan receipt_id menghubungkan setiap item ke dokumen sumber. Item yang tidak ditemukan tetap dicatat dalam peringatan batch.']
        });
      }
      tables.push(...genericTables);
    }
    if (!tables.length) return res.status(422).json({ success: false, error: 'Tidak ditemukan data yang dapat disusun.', warnings });
    const sourceInfo = {
      filename: files.length === 1 ? safeDisplayName(files[0].originalname) : files.length + '-documents',
      type: 'batch', batchId, outputMode, ocrMode, ocrModeRequested: ocrMode, fileCount: files.length,
      processedFileCount: sourceFiles.length, sizeBytes: totalSize, characterCount: totalCharacters,
      tableCount: tables.length, rowCount: tables.reduce((sum, table) => sum + table.rowCount, 0),
      ocrDurationMs: totalOcrDurationMs, ocrPassCount: totalOcrPasses,
      sourceFiles, receiptAnalysis: firstReceiptAnalysis
    };
    return res.json({ success: true, tables, warnings, sourceInfo, extractionMethod: 'multi-document-batch', receiptAnalysis: firstReceiptAnalysis, retailReceiptAnalysis: firstRetailAnalysis });
  } catch (error) { next(error); }
});

app.post('/api/extract-data/export', limitHeavyJobs, async (req, res, next) => {
  try {
    const body = req.body || {};
    const validationError = validateExportTables(body.tables);
    if (validationError) return res.status(400).json({ success: false, error: validationError });
    const format = String(body.format || 'xlsx').toLowerCase();
    if (!['xlsx', 'csv', 'json'].includes(format)) {
      return res.status(400).json({ success: false, error: 'Format ekspor tidak didukung. Pilih XLSX, CSV, atau JSON.' });
    }
    const selectedTableIndex = Number.isInteger(body.selectedTableIndex) ? body.selectedTableIndex : 0;
    if (format === 'csv' && (selectedTableIndex < 0 || selectedTableIndex >= body.tables.length)) {
      return res.status(400).json({ success: false, error: 'Pilih tabel yang valid untuk ekspor CSV.' });
    }
    const download = await createStructuredExport(format, body.tables, body.sourceInfo || {}, selectedTableIndex);
    return res.json({ success: true, download });
  } catch (error) { next(error); }
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ success: false, error: 'Ukuran berkas melebihi batas 20 MB.' });
    }
    if (error.code === 'LIMIT_FILE_COUNT') {
      return res.status(413).json({ success: false, error: 'Maksimal 10 file dalam satu batch.' });
    }
    return res.status(400).json({ success: false, error: 'Unggahan berkas tidak valid (' + error.code + ').' });
  }
  if (error.message && error.message.startsWith('Format file tidak didukung')) {
    return res.status(415).json({ success: false, error: error.message });
  }
  if (error.message === 'Origin not allowed') return res.status(403).json({ success: false, error: 'Origin tidak diizinkan.' });
  if (error.message && (error.message.startsWith('Unsupported format') || error.message.startsWith('Format ekspor tidak didukung'))) {
    return res.status(415).json({ success: false, error: error.message });
  }
  if (error?.name === 'PasswordException') {
    return res.status(422).json({ success: false, error: 'PDF terlindungi kata sandi. Buka kunci PDF terlebih dahulu, lalu unggah kembali.' });
  }
  if (error?.name === 'InvalidPDFException') {
    return res.status(422).json({ success: false, error: 'Struktur PDF rusak atau tidak valid dan tidak dapat dibaca.' });
  }
  console.error('[DocOmni] Processing error:', error);
  return res.status(500).json({
    success: false,
    error: 'Dokumen gagal diproses. Pastikan berkas tidak rusak atau terenkripsi, lalu coba lagi.'
  });
});

if (require.main === module) {
  const isLanBind = HOST === '0.0.0.0' || HOST === '::';
  if (isLanBind && !BRIDGE_KEY) {
    console.log('[DocOmni] LAN bind aktif tanpa DOCOMNI_BRIDGE_KEY: semua permintaan non-loopback akan ditolak.');
  }
  app.listen(PORT, HOST, () => console.log('[DocOmni] listening on http://' + HOST + ':' + PORT));
}

module.exports = app;
