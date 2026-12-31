const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { chromium } = require('playwright-core');

process.env.DOCOMNI_BRIDGE_KEY = process.env.DOCOMNI_BRIDGE_KEY || 'test-bridge-key-1234567890';
const app = require('../server');

const KEY = process.env.DOCOMNI_BRIDGE_KEY;

function getLanAddress() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.')) return entry.address;
    }
  }
  return null;
}

async function waitForCameraReady(page) {
  await page.locator('#scan-camera-panel').waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const button = document.getElementById('scan-shutter');
    const video = document.getElementById('scan-video');
    return Boolean(button && !button.disabled && video && video.videoWidth > 0 && video.videoHeight > 0);
  });
}

async function waitForScanReady(page, expectedFilter) {
  await page.locator('#scan-review-panel').waitFor({ state: 'visible' });
  await page.waitForFunction(filterLabel => {
    const overlay = document.getElementById('scan-processing');
    const useButton = document.getElementById('scan-use-button');
    const image = document.getElementById('scan-capture-preview');
    const note = document.getElementById('scan-detect-note');
    const meta = document.getElementById('scan-review-meta');
    return Boolean(
      overlay && overlay.classList.contains('hidden') &&
      useButton && !useButton.disabled &&
      image && /^blob:/.test(image.getAttribute('src') || '') &&
      image.naturalWidth > 0 &&
      meta && /\d+×\d+ · \d+ KB/.test(meta.textContent || '') &&
      note && /Filter: /.test(note.textContent || '') &&
      (!filterLabel || (note.textContent || '').includes('Filter: ' + filterLabel))
    );
  }, expectedFilter || '');
}

(async () => {
  const server = app.listen(0, '0.0.0.0');
  await once(server, 'listening');
  const port = server.address().port;
  const localBase = 'http://127.0.0.1:' + port;
  const browser = await chromium.launch({
    headless: true,
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args: [
      '--no-sandbox',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream'
    ]
  });

  try {
    // 1. Compatible device: camera starts automatically on the Scan tab,
    //    shows a live preview, captures, auto-detects/cleans the document,
    //    applies filters, downloads JPG/PDF, retakes, and hands the cleaned
    //    scan to the existing OCR flow.
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('pageerror', error => consoleErrors.push(error.message));
    await page.route('https://**/*', route => route.abort());
    await page.goto(localBase, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.locator('#nav-scan').isVisible(), true, 'Scan navigation item must be visible');
    await page.locator('#nav-scan').click();
    await waitForCameraReady(page);
    const status = await page.locator('#scan-camera-status').textContent();
    assert.match(status, /Kamera aktif/i);
    await page.screenshot({ path: path.join(__dirname, '..', '.tools', 'docomni-scan-camera.png'), fullPage: true });

    const scanRequestPromise = page.waitForRequest(request => request.url().endsWith('/api/scan') && request.method() === 'POST');
    await page.locator('#scan-shutter').click();
    await scanRequestPromise;
    await waitForScanReady(page);
    const preview = await page.evaluate(() => {
      const image = document.getElementById('scan-capture-preview');
      const video = document.getElementById('scan-video');
      return {
        width: image.naturalWidth,
        height: image.naturalHeight,
        src: image.getAttribute('src') || '',
        meta: document.getElementById('scan-review-meta').textContent,
        note: document.getElementById('scan-detect-note').textContent,
        filter: (document.querySelector('.scan-filter-btn.is-active') || { dataset: {} }).dataset.scanFilter || '',
        cameraStopped: video.srcObject === null
      };
    });
    assert.ok(preview.width > 0 && preview.height > 0, 'captured preview must contain the frame');
    assert.match(preview.src, /^blob:/);
    assert.match(preview.meta, /\d+×\d+ · \d+ KB/);
    assert.match(preview.note, /Tepi dokumen (terdeteksi|tidak terdeteksi)/, 'review must explain what auto-detection did');
    assert.match(preview.note, /Filter: Jernih/, 'default cleanup filter must be Jernih');
    assert.equal(preview.filter, 'auto');
    assert.equal(preview.cameraStopped, true, 'camera must stop while the photo is reviewed');
    await page.screenshot({ path: path.join(__dirname, '..', '.tools', 'docomni-scan-review.png'), fullPage: true });

    // Filter chips re-run the cleanup on the server and update the preview.
    const grayResponse = page.waitForResponse(response => response.url().endsWith('/api/scan') && response.request().method() === 'POST');
    await page.locator('.scan-filter-btn[data-scan-filter="gray"]').click();
    await grayResponse;
    await waitForScanReady(page, 'Abu-abu');
    const bwResponse = page.waitForResponse(response => response.url().endsWith('/api/scan') && response.request().method() === 'POST');
    await page.locator('.scan-filter-btn[data-scan-filter="bw"]').click();
    await bwResponse;
    await waitForScanReady(page, 'Hitam-putih');
    const autoResponse = page.waitForResponse(response => response.url().endsWith('/api/scan') && response.request().method() === 'POST');
    await page.locator('.scan-filter-btn[data-scan-filter="auto"]').click();
    await autoResponse;
    await waitForScanReady(page, 'Jernih');
    assert.equal(await page.locator('.scan-filter-btn[data-scan-filter="auto"]').getAttribute('aria-pressed'), 'true');

    // Downloading the cleaned scan as JPG and PDF uses the same base name.
    const [jpgDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#scan-download-jpg').click()
    ]);
    assert.match(jpgDownload.suggestedFilename(), /^pindai-\d{8}-\d{6}\.jpg$/, 'JPG download must keep the scan name');
    const [pdfDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('#scan-download-pdf').click()
    ]);
    assert.match(pdfDownload.suggestedFilename(), /^pindai-\d{8}-\d{6}\.pdf$/, 'PDF download must keep the scan name');
    await page.waitForFunction(() => {
      const button = document.getElementById('scan-use-button');
      return Boolean(button && !button.disabled);
    });

    await page.getByRole('button', { name: 'Ambil Ulang' }).click();
    await waitForCameraReady(page);
    await page.locator('#scan-shutter').click();
    await waitForScanReady(page);
    await page.locator('#scan-use-button').click();
    await page.locator('#tab-extract').waitFor({ state: 'visible' });
    await page.locator('#file-config-extract').waitFor({ state: 'visible' });
    const selectedName = await page.locator('#extract-file-name').textContent();
    assert.match(selectedName, /^pindai-\d{8}-\d{6}\.jpg$/, 'cleaned scan must be handed to OCR with a clear name');
    assert.equal(await page.locator('#tab-scan').isVisible(), false);
    assert.equal(await page.locator('#scan-video').evaluate(video => video.srcObject), null, 'leaving the Scan tab must release the camera');

    // Camera also stops when switching away from the tab.
    await page.locator('#nav-scan').click();
    await waitForCameraReady(page);
    await page.locator('#nav-convert').click();
    assert.equal(await page.locator('#scan-video').evaluate(video => video.srcObject), null, 'camera must stop when switching tabs');
    assert.deepEqual(consoleErrors, [], 'no page errors expected in the camera flow');
    await context.close();

    // 2. Permission denied: clear message plus fallback actions.
    const deniedContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await deniedContext.addInitScript(() => {
      if (navigator.mediaDevices) {
        Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
          configurable: true,
          value: () => Promise.reject(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }))
        });
      }
    });
    const deniedPage = await deniedContext.newPage();
    await deniedPage.goto(localBase, { waitUntil: 'domcontentloaded' });
    await deniedPage.locator('#nav-scan').click();
    await deniedPage.locator('#scan-fallback-panel').waitFor({ state: 'visible' });
    const deniedText = await deniedPage.locator('#scan-feedback').textContent();
    assert.match(deniedText, /Izin kamera ditolak/i);
    assert.match(await deniedPage.locator('#scan-fallback-reason').textContent(), /kamera perangkat|galeri/i);
    assert.equal(await deniedPage.locator('#scan-camera-input').count(), 1);
    assert.equal(await deniedPage.locator('#scan-gallery-input').count(), 1);
    assert.equal(await deniedPage.locator('#scan-camera-panel').isVisible(), false);

    // Fallback upload also gets automatic document detection and cleanup.
    await deniedPage.locator('#scan-gallery-input').setInputFiles(path.join(__dirname, 'fixtures', 'colored-background-contrast.jpg'));
    await waitForScanReady(deniedPage, 'Jernih');
    const fallbackNote = await deniedPage.locator('#scan-detect-note').textContent();
    assert.match(fallbackNote, /Tepi dokumen terdeteksi dan perspektif diluruskan/, 'a real document photo must be detected and perspective-corrected');
    const fallbackPreview = await deniedPage.evaluate(() => {
      const image = document.getElementById('scan-capture-preview');
      return { width: image.naturalWidth, height: image.naturalHeight, src: image.getAttribute('src') || '' };
    });
    assert.match(fallbackPreview.src, /^blob:/);
    assert.ok(fallbackPreview.width > 0 && fallbackPreview.height > 0);
    await deniedPage.screenshot({ path: path.join(__dirname, '..', '.tools', 'docomni-scan-fallback-review.png'), fullPage: true });
    await deniedContext.close();

    // 3. Insecure HTTP LAN context (phone via LAN/Tailscale): live preview is
    //    unavailable, so the fallback camera/gallery inputs are shown.
    const lanAddress = getLanAddress();
    if (lanAddress) {
      const lanBase = 'http://' + lanAddress + ':' + port;
      const tokenRes = await fetch(lanBase + '/api/bridge/token', { headers: { 'x-docomni-key': KEY } });
      assert.equal(tokenRes.status, 200);
      const token = (await tokenRes.json()).token;
      const consume = await fetch(lanBase + '/api/bridge/consume?token=' + encodeURIComponent(token), { redirect: 'manual' });
      assert.equal(consume.status, 302);
      const cookie = consume.headers.getSetCookie()[0].split(';')[0].split('=');
      const lanContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await lanContext.addCookies([{ name: cookie[0], value: cookie.slice(1).join('='), url: lanBase }]);
      const lanPage = await lanContext.newPage();
      await lanPage.goto(lanBase, { waitUntil: 'domcontentloaded' });
      await lanPage.locator('[data-mobile-nav="scan"]').click();
      await lanPage.locator('#scan-fallback-panel').waitFor({ state: 'visible' });
      const reason = await lanPage.locator('#scan-fallback-reason').textContent();
      assert.match(reason, /HTTPS atau localhost/i, 'HTTP LAN must explain the secure-context requirement');
      const insecureState = await lanPage.evaluate(() => ({
        secure: window.isSecureContext,
        feedback: document.getElementById('scan-feedback').textContent,
        fallbackVisible: !document.getElementById('scan-fallback-panel').classList.contains('hidden')
      }));
      assert.equal(insecureState.secure, false);
      assert.match(insecureState.feedback, /tidak tersedia/i);
      assert.equal(insecureState.fallbackVisible, true);
      await lanPage.screenshot({ path: path.join(__dirname, '..', '.tools', 'docomni-scan-fallback-mobile.png'), fullPage: true });
      await lanContext.close();
    }

    console.log('scan-ui: all camera flows passed');
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
