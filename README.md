# DocOmni

DocOmni is a local-first document extraction and conversion workspace. It has three separate workflows:

1. **Extract Text & Table** — read source text and preserve detectable table-like separators without interpreting the meaning.
2. **Extract Data** — turn detected tables into editable structured datasets and export them to XLSX, CSV, or JSON.
3. **Convert Document** — create a new document format from extracted text. This is text-first conversion, not a promise of pixel-perfect layout preservation.

## Run locally

```powershell
npm install
npm start
``

Open http://127.0.0.1:3000. The server binds to loopback (127.0.0.1) by default. Uploaded files are held in memory and are not written into the project upload folder.

## Extract Data — Stage 1

The first stage focuses on structured rows and columns:

| Input | Extraction approach | Important caveat |
|---|---|---|
| XLSX / XLSM | Native worksheet and cell values through ExcelJS | Formula cells use cached results when available; this workflow extracts values, not workbook formatting or macros |
| CSV / TSV | Delimiter detection and quoted-field parser | CSV exports use comma as the delimiter |
| DOCX | Native Word table extraction through Mammoth HTML conversion | Nested/merged cells and unusual layouts require review |
| PPTX | Table cell extraction from slide XML | Complex slide/table structures may need review |
| Digital PDF | Reconstruct table-like rows from PDF text positions and column gaps | Not a general visual table detector; complex/borderless/multi-line tables may be misaligned |
| PNG / JPG / JPEG / WebP | Tesseract OCR word positions grouped into rows and estimated columns | OCR cell boundaries are heuristic; manually verify critical values |
| TXT / MD | Markdown/pipe, tab-separated, or consistently spaced table detection | Plain paragraphs are not silently promoted to factual data tables; fallback line lists are marked as low-confidence review items |

### Live camera capture (Pindai tab)

The web UI has a **Pindai** tab that captures document photos directly from the device camera:
- on a compatible device (secure context + `getUserMedia`) the live preview starts automatically when the tab opens, and restarts when a camera is connected through the browser's `devicechange` event;
- the browser prompts for camera permission; denial, missing camera, camera-in-use, and disconnected-camera cases each show a clear message plus a retry action;
- after the shutter, the captured frame is shown in a confirmation preview with **Gunakan Foto**, **Ambil Ulang**, and **Buang**; using the photo opens the existing OCR Teks flow with the JPEG already selected;
- the camera stops when leaving the tab, hiding the page, or capturing, and a camera picker appears when multiple video inputs exist;
- live preview needs HTTPS or localhost. On plain HTTP LAN/Tailscale (the usual phone connection), the tab explains this and falls back to the device camera (`<input type="file" accept="image/*" capture="environment">`) and gallery picker, which work over HTTP.

Run `npm run test:scan` to verify the camera flow with a fake media device, the permission-denied fallback, and the HTTP LAN fallback.

### Camera-photo preprocessing

Image OCR (Extract Text and image-based Extract Data) runs through a shared OpenCV preprocessing stage before Tesseract:
- detect and perspective-correct a document quadrilateral when the full boundary is visible;
- estimate and correct small skew angles;
- normalize uneven illumination, enhance local contrast, denoise, and upscale small phone photos;
- compare the original, full-frame prepared variants, and conservative center-strip/crop variants; keep all candidates as evidence;
- run Tesseract PSM 6 first, then test PSM 3 and 4 on the strongest receipt-like candidates;
- rank receipt candidates using confidence plus structural completeness (item rows, subtotal, service/tax, total, date/table signals), not confidence alone;
- for receipt item rows, use TSV word coordinates to re-read isolated line regions with PSM 7; accept a refinement only above a confidence threshold and preserve the unrefined OCR transcript;
- report whether perspective correction was actually applied, which candidate/PSM won, and all accepted/rejected region refinements.

Install Python dependencies with `py -3 -m pip install -r requirements.txt`. If OpenCV is unavailable, the pipeline falls back to the original image and adds a warning. Tesseract evaluates the original and every generated preprocessing candidate. Receipt-like candidates receive PSM 3/4 comparisons and a TSV-guided PSM 7 item-line pass. The refined text is used by both Extract Text and Extract Data, while the raw OCR transcript and refinement diagnostics remain available in extraction metadata.

The test fixtures `receipt-photo-held-tilted.jpg` and `receipt-photo-folded-shadow.jpg` are copied as test samples from the hand-captured restaurant receipt dataset by Auad et al. (Zenodo, 2024), licensed CC BY 4.0. They represent a receipt photographed while held at an angle and a folded/shadowed receipt. The existing local `warung-pasta.jpg` sample is also frozen as a golden test with a manually transcribed reference JSON and SHA-256 hash; the loop reuses this file and does not download replacement images. Photos with missing/covered corners, severe blur, curled paper, glare, or clipped content cannot always be geometrically restored; extracted names and amounts still require manual verification.

After extraction, the UI lets the user:
- choose between detected tables;
- edit column names and individual cell values;
- add rows or columns;
- copy the selected table as TSV;
- export all tables to an XLSX workbook (one worksheet per table plus an Extraction Notes worksheet);
- export the selected table to CSV;
- export all tables and extraction metadata to JSON.

The preview shows up to 200 rows per table for responsiveness. All extracted rows are kept in the in-memory dataset and included in export. XLSX columns detected as numeric are exported as real numeric cells with the Excel number format #,##0, so values can be summed and calculated. Identifier columns (such as IDs, invoice numbers, codes, values with significant leading zeros), dates, and other text remain text. CSV values retain their text representation; formula-like content is prefixed with an apostrophe to reduce spreadsheet formula injection risk.

Each dataset records its extraction method, review flag, and warnings. An OCR confidence score is shown only when the OCR engine provides a word-confidence measurement; native parsers do not receive invented accuracy scores. Review all important names, dates, quantities, and amounts against the original document.

### Stage 1 API

- `POST /api/extract-data` — upload one supported source file; returns tables, dataset metadata, methods, and warnings.
- `POST /api/extract-data/export` — export edited tables. JSON body fields: `format` (`xlsx`, `csv`, `json`), `tables`, `sourceInfo`, and `selectedTableIndex` (for CSV).
- `GET /api/health` — reports supported input and export formats.

### Independent OCR + language safety layer

Photo OCR now runs two independent engines:
- Tesseract (eng+ind) retains the existing OpenCV preprocessing, receipt-specific segmentation, TSV coordinates, and line-level retry.
- PaddleOCR 3.7 / PP-OCRv6 (Indonesian language code id; its unified Latin model also supports English) runs in a persistent, isolated Python 3.12 CPU worker. It enables document orientation classification, document unwarping, and text-line orientation handling. The worker is reused so model initialization is not repeated for each image.
- The engine selector compares text coverage and receipt structure; PaddleOCR is not selected merely because its confidence number is larger. Both transcripts, Paddle line boxes/confidences, engine diagnostics, and the chosen engine are retained. If PaddleOCR fails, Tesseract remains the fallback.
- First use downloads Paddle model weights. Keep the project online for the first model initialization; subsequent runs reuse the local model cache.

Install the isolated runtime with:
```powershell
py install 3.12
py -3.12 -m venv .venv-paddle
.\.venv-paddle\Scripts\python.exe -m pip install -r requirements-paddle.txt
```
The existing machine-wide Python is not modified. Set DOCOMNI_PADDLE_ENABLED=0 to temporarily disable PaddleOCR, or DOCOMNI_PADDLE_PYTHON to use a different Python executable.

The language-safety layer does not perform blind spell-correction:
- protects known brands and product names (including Wondr / Wondr by BNI) and preserves title-case, mixed-case, and acronym tokens as possible proper nouns;
- flags likely OCR character confusions only when the transformed candidate is a known common word (e.g. rnenu may suggest menu), without replacing the source token;
- flags isolated glyphs as ambiguous (could be a code, initial, product variant, or noise), and low-confidence tokens as review items; nothing is automatically deleted;
- compares Tesseract and PaddleOCR line text; disagreement is marked for visual review;
- stores the lexicon in ocr-lexicon.json so brand/product/domain names can be added without changing code.

Every correction candidate is review-only. No lexical suggestion changes the extracted text automatically. Names not in the lexicon are protected heuristically where possible, but unusual lowercase brand names should be added to the lexicon. PaddleOCR confidence is evidence, not proof of correctness.

## Existing text extraction and conversion

| Input | Engine | Notes |
|---|---|---|
| PDF | PDF.js + @napi-rs/canvas + Tesseract/PaddleOCR | Extracts selectable text page-by-page and renders scanned pages for OCR; preserves page numbers, native text, OCR confidence, and review warnings. Scanned pages are capped at 30 per document by default. |
| DOCX | Mammoth | Extracts document paragraphs and text |
| XLSX / XLSM | ExcelJS | Extracts worksheet names, rows, and cell values |
| PPTX | AdmZip + fast-xml-parser | Extracts text paragraphs from slides in slide order |
| PNG / JPG / JPEG / WebP | Tesseract.js + PaddleOCR PP-OCRv6 (Indonesian) | Independent OCR candidates, orientation/unwarping, lexical/name/noise audit, source-preserving review flags |
| CSV / TSV / TXT / MD | UTF-8 | Reads source text directly |

The conversion screen can generate real PDF, DOCX, XLSX, and PPTX files from extracted text. This text-first pipeline does not promise pixel-perfect layout preservation. Complex page layouts, embedded images, formulas, charts, merged cells, footnotes, and visual table structures need dedicated format-specific conversion work.

## Security and limits

- Maximum upload size: 20 MB per file.
- Uploads use in-memory Multer storage.
- Server binds to 127.0.0.1 by default; do not expose it directly to the internet.
- CORS accepts same-origin requests (including LAN clients that load the UI from this server) and any origins listed in `ALLOWED_ORIGINS`; other localhost ports are rejected.
- Export requests are limited to 30 tables and 150,000 cells in total.
- Password-protected PDFs are not handled with a password prompt yet.
- No user accounts, cloud storage, multi-user isolation, or remote deployment are configured.
- A public deployment needs HTTPS, authentication, rate limiting, per-user isolation, and a deliberate retention policy.

## Not included in Extract Data Stage 1

Invoice-specific field profiles, custom field schemas, cross-document reconciliation, duplicate detection, anomaly analysis, batch merging, and AI-assisted data interpretation are future stages. Receipt Understanding is an initial receipt-only profile; it does not generalize to invoices or silently infer missing item descriptions, quantities, or merchant identity.

## Verification

- `npm test` — unit and API integration tests for source extraction, table boundaries, exports, API validation, and existing document conversion.
- `node test/ui-smoke.js` — Chrome browser test for the conversion, image OCR text, Extract Data editing, and real XLSX download/reopen.
- `npm audit` — dependency vulnerability check.

Test fixtures include a real project PDF, a small OCR text image, and an OCR table image with known cells.


## Receipt Understanding & Confidence-Aware Reconstruction

Image-based receipt extraction now runs a separate `receipt-understanding.js` analysis layer after OCR. It keeps source OCR values distinct from arithmetic-selected candidates and inferred values.

- Observed values retain their OCR source line; no OCR confidence is fabricated when per-field confidence is unavailable.
- If duplicate subtotal/tax/total candidates exist, the analyzer may select a candidate only when exactly one candidate satisfies the payment equation. Other OCR candidates and their source lines remain in the analysis record.
- A missing payment amount is reconstructed only when the known subtotal/total and other visible charge components produce one non-negative arithmetic difference, there are no competing charge labels, and the source label supports a specific field. Without a label, the value is named `Unallocated difference`.
- If the missing component label is not visible, the result is named `Unallocated difference`; the engine will not call it tax or service without evidence.
- Reconstructed values are tagged `inferred` / `arithmetic-analysis`, include the equation and source evidence, and require explicit user acceptance or rejection in the UI. They are never passed off as OCR text.
- The displayed `high` confidence is qualitative rule confidence from a unique arithmetic identity, not a calibrated probability or OCR confidence score.
- Arithmetic mismatches and ambiguous duplicate values are preserved and flagged rather than silently corrected.
- XLSX exports include a separate `Receipt Analysis` worksheet; JSON exports include the full analysis and provenance in source metadata. CSV remains a single selected-table export and does not flatten analysis metadata.

This is a conservative initial ruleset for receipts. It parses item rows, service, PB1/tax, subtotal, total, suggested tips, and basic metadata. Arithmetic validation includes service and tax: subtotal + service + tax - discount = total. Item names are not reconstructed from arithmetic; uncertain OCR text remains flagged for review.

## Universal OCR and conversion modes

DocOmni now keeps three separate outcomes explicit:

- **Extract Text** prioritizes speed and returns the recognized text/transcript. It is not a promise to reconstruct layout.
- **Extract Data** identifies tables and structured datasets. It exports detected columns/cells to XLSX/CSV/JSON. Financial fields with uncertain evidence remain marked for review.
- **Convert Format** offers two modes:
  - **Preserve Layout**: for PDF sources, the text/tables/vector rules are reconstructed into editable DOCX or PPTX elements (paragraphs, headings, tables); scanned pages are OCR-reconstructed and a page that cannot be reconstructed aborts the conversion instead of being pasted as an image. Images are embedded as a full-page picture in DOCX/PPTX or as a page in PDF. PDF→PDF and same-format requests copy the original bytes. DOCX/XLSX→PDF uses local Microsoft Word/Excel on Windows (Excel also has a built-in local renderer). This preserves layout far better than plain reflow, but it is not pixel-identical and complex graphics/decorations are not reproduced.
  - **Editable Content**: extract/reconstruct text and basic structure in the target format. Complex layout, exact fonts, image anchors, headers/footers, formulas and page breaks can differ; the API response includes a warning.
  - For XLSX targets in Convert, the whole document is written to ONE worksheet (document workbook). One-sheet-per-table datasets belong to Extract Data.
  - When source and target formats match, the original file is copied unchanged.
- Visual-preserving DOCX/XLSX→PDF requires Microsoft Word/Excel on Windows; on Linux/Docker those routes return a clear error, and XLSX→PDF uses the built-in renderer. Use Editable Content or the same source format for an exact copy when Office is unavailable.

PDF page rendering uses PDF.js and @napi-rs/canvas. Layout reconstruction is limited to 40 rendered pages per document by default to control memory. PDF scan OCR runs page-by-page and has its own scan-page cap. Page-image fallback is used only for image sources; editable Word/PowerPoint outputs for PDF sources contain real text and tables.

## Universal OCR R&D

The independent vision-engine roadmap is in [DOCOMNI_VISION_ENGINE.md](DOCOMNI_VISION_ENGINE.md). Its printed-text benchmark is balanced across reports/articles, books/papers, letters/contracts/forms, tables/statements/spreadsheets, presentations/diagrams, business documents, receipts, and mixed PDFs. Receipt-specific extraction is a specialist adapter, not the generic OCR core.

## Deploy — free hosting

The server binds `127.0.0.1` by default so a local instance is never exposed. A hosted
container must set `HOST=0.0.0.0`; `PORT` is read from the environment.

CORS is resolved per request. The deployed app accepts its own origin automatically, so no
extra configuration is needed for the normal same-origin UI. Set `ALLOWED_ORIGINS` to a
comma-separated list only if a separate frontend must call the API cross-origin.

[![Deploy to Render](https://img.shields.io/badge/Deploy%20to-Render-46A358?logo=render&logoColor=white)](https://render.com/deploy?repo=https://github.com/rhakiem2003/DocOmni)

`render.yaml` in this repository defines the free web service, so the button above needs no
manual form: it creates the service, runs `npm ci --omit=dev`, starts `node server.js`, and
points the health check at `/api/health`.

Koyeb, Railway and Fly.io can build the included `Dockerfile` directly. The image is
`node:20-bookworm-slim`, listens on `PORT=10000`, and carries its own health check.
PaddleOCR is intentionally excluded from the image — it needs a Python virtualenv, and the
app degrades to Tesseract when it is absent.

Two limits matter before you advertise a public URL:

- Render's free plan has 512 MB RAM and sleeps after 15 idle minutes, so the first request
  after a gap takes roughly a minute. OCR on a large scan can exceed that budget; a photo or
  multi-page receipt is better served by the Docker/Koyeb route.
- There is no authentication in this build. Uploaded files stay in memory and are never
  written to disk, but anyone who knows the URL can make the server spend CPU on their
  documents. Add a password or request limiter before sharing widely.
### Advisory document classification

Extract Data attaches sourceInfo.documentClassification with:
- Semantic documentType and a human-readable label.
- A separate containerFormat (PDF, DOCX, XLSX, PPTX, image, CSV, etc.).
- Supporting evidence, secondary alternatives and strength (high, medium or low).
- reviewRequired when the evidence is weak or competing document types are close.

The rule-based first version covers bank statements/rekening koran, invoices/faktur, purchase orders, delivery notes/surat jalan, receipts, contracts/perjanjian, academic papers, forms, letters, reports, presentations, spreadsheets, generic tables and general documents. It is advisory only: it never edits OCR text, fabricates data, or treats the filename extension as definitive evidence.


## LAN processing node

DocOmni can run as a Windows LAN processing node so browser clients on a trusted local network use one selected computer for OCR and conversion. AA is currently configured as the initial low-resource node; run one heavy OCR/conversion job at a time. Setup, firewall, autostart, and bridge-key instructions are in [DOCOMNI_LAN_SETUP.md](DOCOMNI_LAN_SETUP.md). The node binds to all interfaces but accepts non-loopback clients only after they present a key embedded in the Android bridge APK and redeem the resulting one-time token for a signed session cookie; devices without the APK receive 403. Keep the Windows network profile Private only on trusted networks and never expose port 3000 to the public internet. The bridge APK (v1.3+) self-updates from the node: publish a new release with `npm run publish:apk -- --notes "..."` and the phone will offer to download and install it from `/api/app/version` + `/api/app/download` without sending the APK manually again.

On Windows, DocOmni starts 5 minutes after user logon and stays in the system tray (double-click to open, right-click for status/exit). For manual activation, double-click `Jalankan DocOmni.vbs` in the project root — no terminal, directory change, or typed command needed. Run `powershell -ExecutionPolicy Bypass -File .\scripts\install-win-app.ps1` once to register DocOmni in the Windows Start Menu; after that, search for "DocOmni" with Windows + S to launch it.
