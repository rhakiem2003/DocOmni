const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { chromium } = require('playwright-core');
const mammoth = require('mammoth');
const ExcelJS = require('exceljs');
process.env.NODE_TEST_CONTEXT ||= '1';
const app = require('../server');

(async () => {
  const server = process.env.DOCOMNI_URL ? null : app.listen(0, '127.0.0.1');
  if (server) await once(server, 'listening');
  const baseUrl = process.env.DOCOMNI_URL || `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({
    headless: true,
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args: ['--no-sandbox']
  });

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
    page.setDefaultTimeout(300000);
    page.setDefaultNavigationTimeout(300000);
    const consoleErrors = [];
    page.on('pageerror', error => consoleErrors.push(error.message));
    await page.route('https://**/*', route => route.abort());
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.locator('#tab-extract').isVisible(), true, 'Extract Text must be the first page shown on load');
    assert.equal(await page.locator('#tab-convert').isVisible(), false, 'Convert must remain available as the second tab');
    assert.equal(await page.locator('#nav-extract').getAttribute('aria-selected'), 'true');
    const initialVisualState = await page.evaluate(() => ({
      backgroundColor: getComputedStyle(document.body).backgroundColor,
      activePanels: [...document.querySelectorAll('[role="tabpanel"]')]
        .filter(panel => getComputedStyle(panel).display !== 'none').map(panel => panel.id),
      iconCount: document.querySelectorAll('svg.lucide').length,
      localStylesheetLoaded: [...document.styleSheets].some(sheet => sheet.href && new URL(sheet.href).pathname === '/app.css')
    }));
    assert.equal(initialVisualState.backgroundColor, 'rgb(15, 23, 42)', 'local CSS must style the app without internet access');
    assert.deepEqual(initialVisualState.activePanels, ['tab-extract'], 'only the selected workflow should be visible');
    assert.ok(initialVisualState.iconCount > 0, 'navigation and upload icons should load locally');
    assert.equal(initialVisualState.localStylesheetLoaded, true, 'the compiled stylesheet must be served locally');
    await page.screenshot({
      path: path.join(__dirname, '..', '.tools', 'docomni-home-extract-text.png'),
      fullPage: true
    });

    let pairStatusChecks = 0;
    await page.route('**/api/lan/pair-code', route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, code: '123456', expiresInSeconds: 120 })
    }));
    await page.route('**/api/lan/pair-status', route => {
      pairStatusChecks += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, connected: pairStatusChecks >= 2, expired: false })
      });
    });
    await page.locator('#lan-pair-button').click();
    await page.locator('#lan-pair-code-panel').waitFor({ state: 'visible' });
    await page.locator('#lan-pair-code-panel').waitFor({ state: 'hidden', timeout: 6000 });
    assert.ok(pairStatusChecks >= 2, 'the desktop should check whether the phone completed pairing');
    await page.unroute('**/api/lan/pair-code');
    await page.unroute('**/api/lan/pair-status');

    await page.locator('#nav-convert').click();
    await page.locator('#file-input-convert').setInputFiles({
      name: 'invoice.exe',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('not a conversion document')
    });
    const convertUploadError = page.locator('#upload-feedback-convert');
    await convertUploadError.waitFor({ state: 'visible' });
    assert.equal(await convertUploadError.getAttribute('role'), 'alert');
    assert.match(await convertUploadError.textContent(), /Pilih PDF, Word, Excel/);
    assert.equal(await page.locator('#file-config-convert').isVisible(), false);
    const maliciousName = '<img src=x onerror=window.__xss=1>.pdf';
    await page.locator('#file-input-convert').setInputFiles({
      name: maliciousName,
      mimeType: 'application/pdf',
      buffer: fs.readFileSync(path.join(__dirname, 'fixtures', 'GAHub-PRD-V2-Astryx-V1-1.pdf'))
    });
    await convertUploadError.waitFor({ state: 'hidden' });
    await page.locator('#file-config-convert').waitFor({ state: 'visible' });
    await page.locator('button[data-format="docx"]').click();
    assert.equal(await page.locator('#conversion-mode').inputValue(), 'preserve', 'visual layout preservation is the default conversion mode');
    await page.locator('#conversion-mode').selectOption('editable');
    await page.getByRole('button', { name: 'Proses Konversi Aman' }).click();
    await page.locator('#result-workspace').waitFor({ state: 'visible' });

    const convertedFileReady = page.locator('#result-file-ready');
    await convertedFileReady.waitFor({ state: 'visible' });
    const fileReadyText = await convertedFileReady.innerText();
    assert.match(fileReadyText, /siap diunduh/i);
    assert.match(fileReadyText, /\.docx/i);
    assert.match(await convertedFileReady.locator('#file-ready-detail').innerText(), /_converted\.docx/);
    assert.equal(await page.locator('#result-text-output').isVisible(), false,
      'Convert must not show an extracted-text preview panel');
    assert.equal(await page.locator('#result-text-output').inputValue(), '');
    assert.equal(await page.locator('#copy-result-button').isVisible(), false);
    assert.match(await page.locator('#result-meta').textContent(), /siap diunduh/i);
    assert.match(await page.locator('#download-label').textContent(), /docx/i);
    assert.equal(await page.locator('#history-table-body td').first().textContent(), maliciousName);
    assert.equal(await page.locator('#history-table-body img').count(), 0);
    assert.equal(await page.evaluate(() => window.__xss || false), false);

    const downloadPromise = page.waitForEvent('download');
    await page.locator('button[onclick="downloadResultFile()"]').click();
    const download = await downloadPromise;
    const outputPath = path.join(__dirname, 'artifacts', download.suggestedFilename());
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    await download.saveAs(outputPath);
    const docx = await mammoth.extractRawText({ path: outputPath });
    assert.match(docx.value, /GAHub/);
    assert.match(docx.value, /Perbandingan Platform/);

    await page.locator('#nav-extract').click();
    await page.locator('#file-input-extract').setInputFiles({
      name: 'invoice.exe',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('not an OCR document')
    });
    const extractUploadError = page.locator('#upload-feedback-extract');
    await extractUploadError.waitFor({ state: 'visible' });
    assert.equal(await extractUploadError.getAttribute('role'), 'alert',
      'unsupported OCR files should announce an actionable error');
    assert.match(await extractUploadError.textContent(), /Pilih PNG, JPG, WebP, atau PDF/);
    assert.equal(await page.locator('#file-config-extract').isVisible(), false,
      'unsupported files should not advance to OCR configuration');
    await page.locator('#file-input-extract').setInputFiles(path.join(__dirname, 'fixtures', 'ocr-sample.png'));
    await extractUploadError.waitFor({ state: 'hidden' });
    await page.locator('#file-config-extract').waitFor({ state: 'visible' });
    const textExtractionResponsePromise = page.waitForResponse(response =>
      response.url().endsWith('/api/extract') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Jalankan OCR & Ekstraksi' }).click();
    const textExtractionResponse = await textExtractionResponsePromise;
    const textExtractionData = await textExtractionResponse.json();
    assert.equal(textExtractionResponse.status(), 200, JSON.stringify(textExtractionData));
    assert.equal(textExtractionData.sourceInfo?.preprocessing?.speedMode, true,
      'Extract Text must explicitly run its fast OCR path');
    assert.equal(textExtractionData.sourceInfo?.preprocessing?.paddle?.status, 'skipped-fast-mode',
      'Extract Text must not wait for PaddleOCR');
    assert.equal(textExtractionData.sourceInfo?.preprocessing?.ocrPassCount, 1,
      'a short, high-confidence Extract Text result must not trigger a redundant OCR retry');
    await page.locator('#result-workspace').waitFor({ state: 'visible' });
    const ocrText = await page.locator('#result-text-output').inputValue();
    assert.match(ocrText, /INVOICE TOTAL 12345/);
    await page.locator('#raw-ocr-details').evaluate(details => { details.open = true; });
    const rawOcrText = await page.locator('#raw-ocr-text').inputValue();
    await page.locator('#result-text-output').evaluate(textarea => {
      textarea.setSelectionRange(0, Math.min(2, textarea.value.length));
      textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true }));
    });
    const selectedRawLabel = await page.locator('#ocr-review-selection').textContent();
    assert.match(selectedRawLabel, /OCR mentah:/, 'review selection should identify text observed by OCR');
    await page.locator('#ocr-manual-word-correction').fill('REVIEW-CORRECTED');
    await page.locator('#ocr-review-panel button[onclick="applyManualWordCorrection()"]')
      .click();
    const correctedOcrText = await page.locator('#result-text-output').inputValue();
    assert.notEqual(correctedOcrText, ocrText, 'manual correction should update the delivered text');
    assert.equal(await page.locator('#raw-ocr-text').inputValue(), rawOcrText,
      'manual correction must not change the raw OCR transcript');
    const reviewedLabel = await page.locator('#ocr-review-selection').textContent();
    assert.match(reviewedLabel, /OCR mentah:/);
    assert.match(reviewedLabel, /Teks terverifikasi: REVIEW-CORRECTED/,
      'review details should show the correction separately from raw OCR');

    await page.locator('#nav-data').click();
    assert.equal(await page.locator('#data-ocr-mode').inputValue(), 'auto',
      'Extract Data must default to Auto Detect');
    await page.locator('#file-input-data').setInputFiles({
      name: 'invoice.exe',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('not a data extraction document')
    });
    const dataUploadError = page.locator('#upload-feedback-data');
    await dataUploadError.waitFor({ state: 'visible' });
    assert.equal(await dataUploadError.getAttribute('role'), 'alert');
    assert.match(await dataUploadError.textContent(), /format tidak didukung/);
    assert.equal(await page.locator('#file-config-data').isVisible(), false);
    const pdfBytes = fs.readFileSync(path.join(__dirname, 'fixtures', 'GAHub-PRD-V2-Astryx-V1-1.pdf'));
    await page.locator('#file-input-data').setInputFiles([
      { name: 'GAHub-source-a.pdf', mimeType: 'application/pdf', buffer: pdfBytes },
      { name: 'GAHub-source-b.pdf', mimeType: 'application/pdf', buffer: pdfBytes }
    ]);
    await dataUploadError.waitFor({ state: 'hidden' });
    await page.locator('#file-config-data').waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Ekstrak menjadi Dataset' }).click();
    await page.locator('#data-result-panel').waitFor({ state: 'visible' });
    assert.match(await page.locator('#data-result-panel').textContent(), /Pratinjau Dataset/,
      'the extracted dataset heading should use the interface language');
    assert.match(await page.locator('#data-source-summary').textContent(), /2 dokumen diproses/);
    await page.locator('#data-table-select').selectOption({ index: 1 });
    assert.match(await page.locator('#data-table-meta').textContent(), /4 baris/);
    const headerEdit = page.locator('input[aria-label="Edit nama kolom 3"]');
    await headerEdit.fill('Platform Name');
    await page.locator('input[aria-label="Edit Platform baris 1"]').fill('Webapp PWA updated');

    const xlsxDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Unduh Excel (.xlsx)' }).click();
    const xlsxDownload = await xlsxDownloadPromise;
    const xlsxPath = path.join(__dirname, 'artifacts', 'structured-output.xlsx');
    await xlsxDownload.saveAs(xlsxPath);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(xlsxPath);
    const extractedSheet = workbook.worksheets.find(sheet => sheet.getRow(1).values.includes('Platform Name'));
    assert.ok(extractedSheet, 'the edited source table should be present as its own worksheet');
    assert.equal(extractedSheet.getCell('C1').value, 'Platform Name');
    assert.equal(extractedSheet.getCell('C2').value, 'Webapp PWA updated');

    const csvDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Unduh CSV (.csv)' }).click();
    const csvDownload = await csvDownloadPromise;
    const csvPath = path.join(__dirname, 'artifacts', 'structured-output.csv');
    await csvDownload.saveAs(csvPath);
    const csvContent = fs.readFileSync(csvPath, 'utf8').replace(/^\uFEFF/, '');
    assert.match(csvContent, /Platform Name/);
    assert.match(csvContent, /Webapp PWA updated/);

    const jsonDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Unduh JSON (.json)' }).click();
    const jsonDownload = await jsonDownloadPromise;
    const jsonPath = path.join(__dirname, 'artifacts', 'structured-output.json');
    await jsonDownload.saveAs(jsonPath);
    const structuredJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.equal(structuredJson.schemaVersion, 1);
    assert.ok(structuredJson.tables.some(table => table.headers.includes('Platform Name')),
      'JSON should include all tables and preserve edited headers');
    assert.ok(structuredJson.tables.some(table => table.rows.some(row => row.includes('Webapp PWA updated'))),
      'JSON should preserve edited cell values');

    await page.getByRole('button', { name: 'Pilih dokumen lain' }).click();
    await page.locator('#file-input-data').setInputFiles(path.join(__dirname, 'fixtures', 'warung-pasta.jpg'));
    await page.locator('input[name="data-output-mode"][value="receipt-items"]').check();
    await page.locator('#data-ocr-mode').selectOption('deep');
    const warungResponsePromise = page.waitForResponse(response =>
      response.url().includes('/api/extract-data') && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Ekstrak menjadi Dataset' }).click();
    const warungResponse = await warungResponsePromise;
    const warungApiResult = await warungResponse.json();
    assert.equal(warungResponse.status(), 200, JSON.stringify(warungApiResult));
    assert.equal(warungApiResult.sourceInfo?.ocrMode, 'deep', 'Manual Deep override must actually run deep OCR');
    assert.equal(warungApiResult.sourceInfo?.sourceFiles?.[0]?.ocrModeRequested, 'deep');
    assert.equal(warungApiResult.sourceInfo?.sourceFiles?.[0]?.ocrMode, 'deep');
    assert.equal(warungApiResult.receiptAnalysis?.type, 'receipt', JSON.stringify({
      warnings: warungApiResult.warnings, sourceInfo: warungApiResult.sourceInfo,
      receiptAnalysis: warungApiResult.receiptAnalysis
    }));
    await page.locator('#data-result-panel').waitFor({ state: 'visible' });
    await page.locator('#receipt-analysis-panel').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#toast').evaluate(toast => toast.classList.contains('opacity-0')), true,
      'the result summary should not be covered by a redundant success toast');
    const warungPanel = await page.locator('#data-result-panel').innerText();
    const warungRows = await page.locator('#structured-data-body input').evaluateAll(inputs => inputs.map(input => input.value).join('\n'));
    assert.match(warungPanel, /Warung Pasta/);
    assert.match(warungPanel, /92\.400/);
    assert.match(warungPanel, /Subtotal \+ Pajak \+ Service - Diskon = Total/);
    assert.match(warungRows, /Cheezy Freezy/);
    assert.match(warungRows, /Cappucinno Frozen/);
    assert.match(warungRows, /-ITEM-0001/);
    const warungHeaders = await page.locator('#structured-data-head input').evaluateAll(inputs => inputs.map(input => input.value).join('\\n'));
    assert.match(warungHeaders, /source_file/);
    assert.match(warungPanel, /Baris item/);
    assert.match(await page.locator('#data-table-meta').textContent(), /4 baris/);
    await page.locator('#receipt-analysis-panel').getByRole('button', { name: 'Terima' }).first().click();
    assert.equal(await page.locator('#receipt-analysis-review-status').textContent(), 'Perkiraan diterima',
      'accepting a receipt reconstruction should update its visible review status');
    assert.match(await page.locator('#receipt-analysis-panel').textContent(), /Disetujui pengguna/);
    assert.equal(await page.locator('#receipt-analysis-panel').getByRole('button', { name: /Terima|Tolak/ }).count(), 0,
      'decision buttons should disappear after the user records a decision');

    await page.setViewportSize({ width: 390, height: 844 });
    const mobileLayout = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth
    }));
    await page.screenshot({
      path: path.join(__dirname, '..', '.tools', 'docomni-mobile-data.png'),
      fullPage: true
    });
    assert.ok(mobileLayout.documentWidth <= mobileLayout.viewportWidth,
      `mobile Data view should not overflow horizontally (${mobileLayout.documentWidth}px > ${mobileLayout.viewportWidth}px)`);
    const mobileDataNav = page.locator('[data-mobile-nav="data"]');
    await mobileDataNav.waitFor({ state: 'visible' });
    await mobileDataNav.click();
    assert.equal(await mobileDataNav.getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#tab-data').isVisible(), true);

    const historyNav = page.locator('[data-mobile-nav="history"]');
    await historyNav.click();
    await page.locator('#tab-history').waitFor({ state: 'visible' });
    const historyRowsBeforeRestore = await page.locator('#history-table-body tr').count();
    assert.ok(historyRowsBeforeRestore >= 2, 'conversion and text extraction should be listed in History');
    assert.match(await page.locator('#history-table-body tr').first().innerText(), /ocr-sample\.png/,
      'the latest OCR result should be the first History entry');
    await page.locator('#history-table-body button').first().click();
    await page.locator('#result-workspace').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#ocr-review-panel').isVisible(), true,
      'reopening an OCR result from History should restore OCR Review');
    assert.equal(await page.locator('#result-text-output').inputValue(), correctedOcrText,
      'History should restore the corrected extraction text');
    assert.equal(await page.locator('#raw-ocr-text').inputValue(), rawOcrText,
      'History should restore the unchanged raw OCR transcript');
    assert.match(await page.locator('#ocr-review-mode-status').textContent(), /Mode digunakan: Cepat/,
      'History should restore the OCR mode label');
    assert.equal(await page.locator('#history-table-body tr').count(), historyRowsBeforeRestore,
      'opening a History result should not create a duplicate entry');

    assert.deepEqual(consoleErrors, []);

    console.log(JSON.stringify({
      status: 'PASS',
      url: baseUrl,
      conversionShowsFileReady: true,
      conversionShowsExtractedText: false,
      downloadedFile: path.basename(outputPath),
      downloadedDocxReopened: true,
      ocrText,
      historyRestoresOcrReview: true,
      localStylesheetLoaded: initialVisualState.localStylesheetLoaded,
      externalStylesAndScriptsBlocked: true,
      browserErrors: consoleErrors
    }, null, 2));
  } finally {
    for (const context of browser.contexts()) {
      await context.close();
    }
    await browser.close();
    if (server) {
      const serverClosed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      server.closeAllConnections?.();
      await serverClosed;
    }
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
