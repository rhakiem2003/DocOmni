# DocOmni OCR Engine

## Pipeline

Image uploads are processed through one shared OCR path (`ocr-engine.js`) used by both Extract Text and Extract Data.

1. Decode and cap image dimensions.
2. Detect a document quadrilateral using multiple edge/threshold strategies; apply perspective correction only when a plausible page boundary is found.
3. Estimate small rotation from horizontal text/line segments and deskew without cropping corners.
4. Normalize uneven illumination, upscale small images, apply CLAHE and edge-preserving denoising.
5. Generate full-frame and conservative receipt-center crop candidates; retain the original, CLAHE/denoised, and adaptive-threshold variants.
6. Run Tesseract (`eng+ind`) PSM 6 on each candidate. For receipt-like results, compare PSM 4 and PSM 3 on the two strongest candidates.
7. Rank receipt candidates using confidence plus structural completeness: item rows, subtotal, tax/PB1, service, total, table/guest/date signals, and suspected noise. Do not let confidence alone select a candidate.
8. Use TSV word boxes from the high-resolution receipt crop to isolate item rows and retry them with PSM 7. Accept only region results above the threshold; retain raw OCR and accepted/rejected refinement evidence.
9. Extract Text and Extract Data both consume the same refined text; raw OCR remains available separately for audit.
10. Run PaddleOCR PP-OCRv6 as an independent reader with orientation classification, document unwarping, and text-line orientation. Compare both transcripts; rank receipt candidates using arithmetic reconciliation as well as layout completeness, penalize low-confidence foreign-script noise on Latin receipts, and retain both engines' evidence. Run the lexical/name audit without silently correcting or deleting text.

## Dual-engine OCR and lexical review

The current image path keeps Tesseract as the original evidence source and adds PaddleOCR 3.7 / PP-OCRv6 as an independent second reader. Paddle is run in a persistent Python 3.12 CPU worker, using lang=id (the PP-OCRv6 unified Latin model also recognizes English), document orientation classification, document unwarping, and text-line orientation handling. The two engines are compared using text coverage and receipt structure. A higher raw confidence number alone never wins. If Paddle initialization/inference fails, Tesseract continues and the failure is recorded in diagnostics.

The language audit is deliberately conservative:
- known brands/product names are protected by ocr-lexicon.json; Wondr and Wondr by BNI are explicit protected entries;
- title-case, mixed-case and uncommon uppercase tokens are treated as possible names, not automatically as typos;
- common OCR character-confusion patterns can generate review-only word candidates when the transformed token is in the common vocabulary;
- isolated glyphs are marked ambiguous (code, initial, variant, or noise) unless stronger evidence identifies them; low-confidence tokens and engine disagreements are review findings; source text is never silently deleted or rewritten;
- the Extract Text metadata and Extract Data warning panel show the selected engine and review findings.

No dictionary can reliably identify every unknown brand or SKU. Add new product, merchant, acronym, and company names to ocr-lexicon.json. A suggestion such as rnenu -> menu remains a suggestion; the original token stays intact until a human confirms it.

## Important limitations

- This is a robust preprocessing + OCR pipeline, not a newly trained recognition model.
- Perspective correction is conditional: a receipt without a visible page boundary may only receive deskew and illumination correction.
- Curled/warped paper, severe motion blur, glare, occlusion, and clipped text can still require a vision-language fallback or human review.
- OCR confidence is not proof of correctness, especially for amounts, dates, and invoice identifiers.
- PDF scan-page OCR and multi-page rasterization remain separate follow-up work.

## Next upgrades

1. Expand the frozen benchmark with manually verified ground truth and report CER/WER, item-name exact match, monetary field exact match, and table-cell accuracy.
2. Compare PaddleOCR/PP-OCR and a document-parsing model against this same fixed benchmark before adding another runtime dependency.
3. Add stronger geometric page/receipt detection and reliable perspective correction; current crop/deskew does not guarantee four-corner recovery.
4. Add curved-page dewarping and orientation classification only when the benchmark demonstrates a measurable benefit.
5. Add scan-only PDF rasterization and route each page through the same OCR engine.


## Receipt photo recovery update

The preprocessing path now adds conservative center-strip OCR candidates for near-square camera photos (aspect ratio 0.78–1.35). This targets photos where a narrow portrait receipt is centered but the rest of the frame contains hands, newspapers, tables, or other background. The full-frame candidates are retained; the crop never replaces the original evidence.

OCR candidate selection compares Tesseract page segmentation modes 3 and 4 on the two strongest receipt candidates after the initial PSM 6 pass. Receipt completeness is weighted alongside OCR confidence, so a candidate missing the payment summary cannot win merely by having more recognized characters. Empty/near-empty OCR candidates are assigned no useful ranking score even if Tesseract reports a misleading high confidence.

This is a targeted recovery path, not a guarantee for off-center receipts, severe folds, hand occlusion, motion blur, or very low-resolution images. Always inspect the OCR text and amounts; no arithmetic or language model should silently overwrite the raw OCR transcript.

## Frozen receipt golden loop

`test/fixtures/warung-pasta.jpg` is the fixed Warung Pasta sample, copied from the existing local download. `warung-pasta.expected.json` stores the manual visual reference and image SHA-256. The benchmark asserts four item rows, all four amounts, merchant/branch/table/guest/date/time metadata, subtotal/service/PB1/total, and the full payment equation. It also retains `rawOcrText`, selected candidate diagnostics, and accepted/rejected PSM 7 region refinements. A region refinement is accepted only when its text is supported by another OCR view; otherwise the base text is preserved and flagged for review. The folded/shadowed Grand Lux fixture remains a regression test for subtotal/tax/total reconciliation. On the current Warung Pasta golden run, merchant/branch/table/guest/date/time and all four item amounts plus subtotal/service/PB1/total reconcile exactly. The first two item-name rows remain OCR-ambiguous on this sample; they are deliberately flagged for review rather than silently normalized. This is a partial acceptance, not a claim of perfect receipt OCR.

## Retail / supermarket receipt reconstruction

Retail receipts now use a separate spatial parser (retail-receipt-parser.js) rather than reusing restaurant item assumptions. It reads the DESKRIPSI/QTY/HARGA/TOTAL header, uses full-image PaddleOCR boxes when PaddleOCR is the selected engine (Tesseract TSV can belong to a cropped candidate), and uses repeated numeric x-alignments to recover quantity, unit-price, and line-total columns when header detections are fragmented. Tesseract TSV line IDs are honored to avoid merging adjacent printed rows.

The parser keeps every detected amount as numeric evidence. If multiple amounts land in one column (e.g. discounts/promotions), it does not choose one automatically. Missing quantities, missing prices, OCR-split numbers, and arithmetic mismatches remain incomplete/review-required. It does not silently assume quantity 1 or repair product/SKU names. Payment totals are reconciled separately; a matching debit payment and subtotal do not prove every item row is correct. The subtotal marked “Termasuk PPN” is not taxed a second time.

Regression coverage: test/retail-receipt-parser.test.js includes synthetic column/header tests and a frozen Paddle geometry fixture derived from test/fixtures/retail-supermarket-image6.jpeg. This fixture is a parser regression reference, not manually verified ground truth; it must not be used to claim exact OCR accuracy. Ambiguous RINSO/DOWNY/PRONAS rows remain review findings.

## Fast-path OCR and reusable workers

The default OCR path now uses one primary full-frame CLAHE/denoised candidate with PSM 6. It retries one alternate full-frame view only when the first result is near-empty or structurally unusable. Fast mode does not invoke PaddleOCR automatically; it returns the available text/dataset quickly and explicitly flags weak or incomplete extraction so the user can rerun with Deep OCR. Deep OCR compares a limited full-frame/cropped candidate set, runs one targeted PSM 4 retry, refines at most two item-line crops, and then runs PaddleOCR. Any deferred item-line refinement is explicitly recorded and warned; its OCR evidence remains intact. The Extract Data panel exposes this as an unchecked “Mode OCR mendalam (lebih lambat)” option.

Tesseract worker initialization is reused across requests and released after an idle window. Requests are serialized through one recognition queue so the shared worker cannot receive overlapping jobs. Deep OCR retains PaddleOCR's orientation, unwarping, and textline-orientation checks for difficult or rotated pages. OCR diagnostics report duration, selected candidate, speed mode, Tesseract candidate, and OCR pass count. Fast mode prioritizes latency and may not produce reliable fields on low-resolution or difficult photos; Deep OCR remains the accuracy path.

## Receipt dataset output contract

Retail receipt extraction now returns a row-level Receipt Item Dataset: one row per detected item candidate, with receipt_id, date/date_raw, merchant, receipt_number, generated item_id, explicitly observed product_code (blank when absent), item, qty, unit_price, discount, line_total, currency, row_status, review_required, ocr_confidence, raw amount evidence, and source_text. Rows from OCR confidence below 75 are labelled low-confidence-review rather than candidate; truncated numeric strings such as “26.” are kept as raw evidence but are not parsed as final amounts. Receipt-level identifiers and metadata are repeated on each item row so the dataset can be filtered or joined without a separate header lookup.

A generated item_id identifies a row in this receipt; it is not a product SKU. product_code is never fabricated. Missing quantity is left blank rather than defaulting to one. Currency is left blank unless the receipt explicitly shows Rp. Numeric values are normalized for analysis while raw OCR amount strings are retained alongside them.

A separate Receipt Summary table carries subtotal, total, tax, service, discount, payment method/amount, change, payment evidence, and payment reconciliation. Receipt item totals and receipt-level payment totals are not mixed into the item rows. Discount is populated only when an explicit discount header and matching spatial column are detected; otherwise it remains blank and ambiguous amounts remain in numeric_evidence for review. The normalized item schema is shared by retail and generic receipt extraction and includes OCR confidence.

## Measured supermarket receipt benchmark

Using the existing user-provided retail-supermarket-image6.jpeg fixture through the local API:
- Fast mode: 7.4 seconds, one Tesseract pass, 21 preliminary item rows. The OCR confidence was 54 and the output was explicitly flagged for review; PaddleOCR was not started.
- Deep mode cold run: 147.2 seconds; warm run with the persistent Paddle worker: 119.2 seconds. Both used four OCR passes and selected PaddleOCR PP-OCRv6. The warm run returned 28 item candidates (12 candidate rows and 16 incomplete rows). Receipt date 2019-05-11 and receipt number 00018 were extracted. Subtotal and BCA debit payment both read Rp451,190 and reconciled.
- This is measured OCR output, not manually verified ground truth. The 16 incomplete rows remain review work; high engine confidence must not be interpreted as proof that every item field is correct. The slow deep path is opt-in in the UI; the default fast path prioritizes response time and warns when the result is not strong enough.

## General receipt normalization

Restaurant and other non-retail receipts are also normalized into the same Receipt Item Dataset schema when line-based receipt parsing can identify item rows. Their printed item amount is retained as line_total; unit_price stays blank unless printed separately. Receipt IDs and generated item-row IDs are repeated in the dataset, date/merchant metadata are carried forward when supported by OCR, and the legacy receipt totals table remains separate. Thus the main result is item-level data, not a prettified transcript.

The Receipt Summary table has separate subtotal, total, tax, service, discount, payment, and change fields. Tax/service/discount values are populated only from explicit labeled amounts. Phrases such as “Subtotal (Termasuk PPN)” do not create a separate tax amount.

Fast preprocessing skips adaptive-threshold and center-crop image variants as well as multi-candidate OCR; it keeps one full-frame CLAHE/denoised view and retries that same view with PSM 4 only when needed. Deep mode retains the heavier preprocessing variants and independent PaddleOCR evidence. The test script runs serially so multiple CPU-heavy OCR workers do not compete for memory and stall the suite.

## Multi-document output modes

Extract Data accepts up to 10 files per batch (20 MB per file, 100 MB total) and processes them sequentially to avoid concurrent OCR worker contention. The user selects one of two output modes:

- Receipt Summary: one row per uploaded document. Receipt fields include receipt_id, date, merchant, receipt number, subtotal, total, tax, service, discount, payment method/amount, change and reconciliation evidence. Non-receipt documents receive a summary row with document type, extraction method, table/row counts and review status; their native extracted tables remain available as separate sheets.
- Receipt Item Dataset: one row per detected receipt item across all uploaded receipts. document_id and receipt_id are repeated for joins; item_id is unique within the batch; source_file preserves provenance. Product code, quantity, unit price and discount remain blank if not explicitly supported by source evidence. Non-receipt tables are retained as separate provenance-tagged sheets rather than being misrepresented as receipt items.

Every batch document gets a distinct document_id even if two files contain identical image bytes. Item IDs are regenerated per document so items cannot collide across receipts. XLSX includes the combined selected dataset and any native document tables; CSV exports the selected table; JSON preserves all tables and batch metadata. The detailed single-receipt analysis panel is hidden for multi-file batches to avoid showing only the first receipt as if it represented the entire batch.

Batch API: POST /api/extract-data/batch, multipart field "files" (up to 10), with outputMode="receipt-summary" or "receipt-items" and ocrMode="fast" or "deep".

Verification after implementation:
- JavaScript syntax checks: passed for server, extraction engine, parser, integration tests and inline UI script.
- Focused API + parser + structured-data tests: 41/41 passed, including two-document summary and two-receipt item aggregation with distinct document/item IDs.
- UI smoke test: passed; browserErrors was empty. It exercised both output modes and a multi-document upload.
- Live local API test with two CSV documents returned HTTP 200, two summary rows, 24 columns per row, and distinct document IDs.
- Full npm test previously reported 66/67: the remaining failure is the Warung Pasta OCR golden fixture expecting an explicit PB1 tax row of 8,400, while current OCR/Receipt Totals output did not detect that line. It is not fabricated to force the test green; this remains a separate OCR accuracy issue to investigate.

## Receipt OCR ambiguity and arithmetic provenance (2026-11-29)

A tax amount with a leading OCR-confused glyph (for example, PaddleOCR reading the printed PB1 amount as `B.400`) is now retained verbatim in the Receipt Totals table. DocOmni does not convert `B` to `8` and does not treat that raw token as a numeric observation. When the receipt explicitly labels PB1/tax and the remaining observed components leave one uniquely solvable gap (e.g. subtotal 80,000 + service 4,000 versus total 92,400), Receipt Analysis may separately report tax 8,400 with status `inferred`, origin `arithmetic-analysis`, and null OCR confidence. The source text `B.400` remains alongside the inferred value.

The arithmetic check exposes `basis: includes-inferred-tax` and `taxValueOrigin: arithmetic-analysis` when a reconstructed tax is used. Such a check may explain the total, but it is not independent OCR evidence and must not receive the candidate-ranking bonus reserved for observed arithmetic agreement. Explicit or unallocated charges that could also explain the difference continue to block tax reconstruction. Header identifiers and product-line amounts do not count as unallocated summary charges.

Deep OCR candidate selection was tightened: one full-frame original view, one CLAHE view, and a focused receipt crop are considered, with one targeted PSM 4 retry and at most two line-level re-reads. Deferred line reads are reported; original text and Paddle/Tesseract evidence remain available. The updated Warung Pasta golden image completed in about 53 seconds in the latest run (five golden tests passed). This is an individual fixture measurement, not a universal latency guarantee.

Spreadsheet export now preserves numeric dataset values as actual XLSX numeric cells (including negative discounts) rather than forcing every cell to text. Text cells beginning with formula-control characters are still neutralized. CSV export likewise keeps numeric negative values numeric while escaping untrusted text. Regression tests reopen the generated workbook and verify numeric cell types and formula neutralization.


## Pemisahan prioritas Extract Text dan Extract Data (2026-11-29)

Prioritas kinerja sekarang dibedakan secara eksplisit:
- **Extract Text / Convert gambar:** selalu memakai jalur OCR cepat Tesseract, preprocessing fast, satu kandidat utama dengan retry terbatas hanya ketika hasil awal sangat lemah, dan PaddleOCR dinonaktifkan untuk jalur ini. Pengaturan kualitas global tidak boleh mengubah jalur ini menjadi Deep.
- **Extract Data:** mode akurasi tinggi / Deep menjadi default di UI, endpoint single-file, endpoint batch, dan fungsi ekstraksi data ketika `ocrMode` tidak diberikan. Pengguna masih dapat menonaktifkan checkbox untuk meminta Fast secara sengaja.
- **Deep receipt analysis:** tetap menjalankan beberapa kandidat Tesseract, retry PSM terarah, PaddleOCR independen, pembacaan ulang area item, parsing spasial kolom, dan pemeriksaan konsistensi. Batas pembacaan ulang per dokumen dinaikkan menjadi 24 baris item; baris di luar batas tetap menyimpan bukti OCR awal dan ditandai untuk review.
- Fast Extract Text adalah hasil transkripsi cepat, bukan janji data terstruktur yang akurat. Extract Data adalah jalur yang diprioritaskan untuk pemetaan dataset dan pemeriksaan angka; waktu prosesnya dapat lebih lama.

Validasi UI/API ditambahkan untuk memastikan Extract Text mengirim jalur cepat tanpa PaddleOCR, sedangkan Extract Data membuka dengan Deep aktif dan benar-benar melaporkan `ocrMode: deep` saat memproses gambar.


### Verifikasi pemisahan mode OCR (2026-11-29)
- Syntax checks untuk seluruh file yang berubah: lulus.
- Backend suite setelah penyesuaian bukti audit region: 68/68 lulus, 0 gagal.
- UI smoke: status PASS; PDF menjadi DOCX dapat dibuka kembali, Extract Text menghasilkan `INVOICE TOTAL 12345`, tidak ada browser error.
- Assertion UI memverifikasi jalur Extract Text memakai `speedMode=true` dan Paddle berstatus `skipped-fast-mode`.
- UI memverifikasi checkbox akurasi tinggi aktif secara default dan permintaan Extract Data pada foto Warung Pasta benar-benar melaporkan `sourceInfo.ocrMode=deep`.
- Server lokal direstart dengan kode terbaru; `/api/health` mengembalikan `status=ok`, Tesseract aktif, Paddle terkonfigurasi, dan audit bahasa aktif. Halaman yang disajikan memuat checkbox Deep dalam status checked serta label mode akurasi tinggi.


## Auto Detect sumber gambar untuk Extract Data (2026-11-29)

Mode Extract Data sekarang menyediakan tiga pilihan: Auto Detect (default), Fast (Tesseract saja), dan Deep (Tesseract multi-candidate + PaddleOCR). Untuk gambar, Auto Detect memakai metadata format dan dimensi sebelum menjalankan OCR:
- PNG beresolusi tinggi dengan rasio layar umum (desktop 16:9/16:10 atau ultrawide yang didukung) dan sisi pendek minimal 900 px serta total minimal 1,5 MP diklasifikasikan sebagai screenshot-like; jalur Tesseract Fast dipilih.
- JPEG, gambar rasio dokumen/kertas, resolusi kecil, dan semua gambar yang tidak cocok dengan ciri kuat tersebut diarahkan ke Deep sebagai fallback konservatif.
- Confidence classifier hanya 0.90 untuk pola screenshot tersebut dan 0.35 untuk kategori tidak pasti; ambang pemilihan Fast 0.85. Ini heuristic awal berbasis format/geometri, bukan detektor visual sempurna. Screenshot yang disimpan ulang sebagai JPEG atau dipotong ke rasio kertas bisa masuk Deep; ini sengaja lebih aman daripada salah menganggap foto/scan sebagai screenshot.
- Mode Fast/Deep manual tetap mengalahkan Auto Detect. File PDF, DOCX, XLSX, PPTX, CSV, dan teks tetap menggunakan parser native yang sudah ada, bukan OCR gambar.

Metadata per file pada batch kini mencatat mode yang diminta, mode aktual, alasan pemilihan, serta hasil klasifikasi sumber gambar. Pengguna dapat mengaudit kenapa suatu file diarahkan ke Fast atau Deep.

### Verifikasi Auto Detect
- Backend test suite penuh: 69/69 lulus, 0 gagal (durasi sekitar 158 detik). Ini dijalankan sebelum penambahan satu assertion portrait-PNG; assertion baru tersebut kemudian lulus pada focused test.
- Focused classifier test setelah aturan diperketat: 1/1 lulus, termasuk screenshot desktop PNG, portrait PNG yang harus fallback Deep, JPEG foto, dan gambar invalid.
- UI smoke test: PASS. DOCX hasil konversi dapat dibuka kembali, Extract Text menghasilkan `INVOICE TOTAL 12345`, selector Auto Detect terpilih secara default, manual Deep override tetap melaporkan Deep, dan tidak ada browser error.
- Syntax check untuk structured-data-engine.js, server.js, dan test/ui-smoke.js: lulus.
- `image-size` ditambahkan sebagai dependency langsung agar classifier tidak bergantung pada dependency transitif.
- Server lokal telah direstart dari kode terbaru. Verifikasi HTTP: `/api/health` status `ok`; halaman menyajikan selector `data-ocr-mode`, opsi Auto terpilih, dan checkbox lama sudah tidak ada.
- Catatan package manager: npm melaporkan 2 high severity vulnerabilities pada dependency tree. Belum menjalankan `npm audit fix --force` karena dapat memicu perubahan versi mayor yang tidak terkait pekerjaan Auto Detect.

Aturan classifier sengaja hanya auto-promote PNG landscape desktop dengan geometri layar umum; portrait PNG tetap Deep karena dapat berupa scan struk/dokumen. Screenshot yang dipotong atau disimpan ulang ke JPEG juga akan masuk Deep, bukan dipaksa Fast.


## Fast OCR redundant-retry guard (2026-11-29)

Fast Extract Text previously retried solely when the transcript contained fewer than 24 characters, even if Tesseract confidence was already high. A measured fixture (1200x260 PNG, transcript `INVOICE TOTAL 12345`, confidence 96) therefore used two OCR passes and took 2.22 seconds. This short transcript is valid and does not justify a second pass.

The retry decision is now evidence-based:
- retry when output is near-empty (under 8 characters);
- retry short output under 24 characters only when confidence is below 60;
- retry any output below 42 confidence;
- preserve the Deep receipt retry when fewer than two item lines are detected.

A regression unit test covers each condition. The UI smoke test asserts that the short, high-confidence Extract Text fixture runs exactly one OCR pass and that PaddleOCR remains skipped. Deep OCR and its 24-row item-region review budget are unchanged.

Verification on 2026-11-29: 75/75 backend tests passed (0 failed; 172.4 seconds); UI smoke passed, the extracted text remained `INVOICE TOTAL 12345`, DOCX conversion reopened successfully, and browserErrors was empty. The before-change baseline was 2.22 seconds/two passes; after-change verification confirms one pass, but a separate wall-clock after-measurement was not used as a universal latency claim.
