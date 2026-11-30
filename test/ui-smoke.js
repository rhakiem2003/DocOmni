const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { chromium } = require('playwright-core');
const mammoth = require('mammoth');
const ExcelJS = require('exceljs');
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
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    const maliciousName = '<img src=x onerror=window.__xss=1>.pdf';
    await page.locator('#file-input-convert').setInputFiles({
      name: maliciousName,
      mimeType: 'application/pdf',
      buffer: fs.readFileSync(path.join(__dirname, 'fixtures', 'GAHub-PRD-V2-Astryx-V1-1.pdf'))
    });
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
    await page.locator('#file-input-extract').setInputFiles(path.join(__dirname, 'fixtures', 'ocr-sample.png'));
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

    await page.locator('#nav-data').click();
    assert.equal(await page.locator('#data-ocr-mode').inputValue(), 'auto',
      'Extract Data must default to Auto Detect');
    const pdfBytes = fs.readFileSync(path.join(__dirname, 'fixtures', 'GAHub-PRD-V2-Astryx-V1-1.pdf'));
    await page.locator('#file-input-data').setInputFiles([
      { name: 'GAHub-source-a.pdf', mimeType: 'application/pdf', buffer: pdfBytes },
      { name: 'GAHub-source-b.pdf', mimeType: 'application/pdf', buffer: pdfBytes }
    ]);
    await page.getByRole('button', { name: 'Ekstrak menjadi Dataset' }).click();
    await page.locator('#data-result-panel').waitFor({ state: 'visible' });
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

    await page.setViewportSize({ width: 390, height: 844 });
    const mobileDataNav = page.locator('[data-mobile-nav="data"]');
    await mobileDataNav.waitFor({ state: 'visible' });
    await mobileDataNav.click();
    assert.equal(await mobileDataNav.getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#tab-data').isVisible(), true);

    assert.deepEqual(consoleErrors, []);

    console.log(JSON.stringify({
      status: 'PASS',
      url: baseUrl,
      conversionShowsFileReady: true,
      conversionShowsExtractedText: false,
      downloadedFile: path.basename(outputPath),
      downloadedDocxReopened: true,
      ocrText,
      browserErrors: consoleErrors
    }, null, 2));
  } finally {
    await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
