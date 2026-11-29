# DocOmni Vision Engine — Independent OCR R&D Plan

Status: architecture and feasibility baseline, 2026-11-29.

## Product objective

Build an **independent universal printed-document OCR and document-intelligence engine**. It must handle documents across general office, education, administration, finance, law, logistics, science, retail, and personal workflowsâ€”not only Indonesian business paperwork.

Supported document families must include:
- Articles, essays, research papers, books, manuals and technical reports.
- Letters, contracts, policies, forms, applications and certificates.
- Tables, schedules, statements, ledgers, spreadsheets and multi-column reports.
- Presentations, brochures, posters, diagrams, charts and mixed text/image pages.
- Invoices, purchase orders, delivery notes, tax documents, bank statements and receipts.
- Digital PDFs, scanned PDFs, camera photos, screenshots, mixed digital/scan PDFs, and multi-page documents.

Initial recognition priority is **printed text**, multilingual and layout-aware. Handwriting and signature recognition are later specialist capabilities, not silently implied by printed-text support. Receipt parsing is one optional document-type adapter among many; it must not dominate the base OCR model, benchmark allocation, or reading-order logic.

The target is not to claim universal superiority from a few examples. The target is to outperform selected baselines on a fixed, reproducible benchmark that spans the document families above and includes difficult out-of-template samples.

PaddleOCR is a benchmark competitor only. It must not be a runtime dependency of the independent engine.


## Universal document coverage and benchmark balance

The core OCR layer must not assume receipt semantics, currency columns, merchant headers, or fixed table positions. Type-specific adapters run **after** generic page detection, layout analysis, text recognition and reading-order reconstruction.

Use a balanced benchmark with these initial strata (weights are starting targets, not a claim about real-world traffic):
| Document family | Initial share | Main evaluation target |
|---|---:|---|
| Articles, essays, reports and manuals | 20% | paragraphs, headings, footnotes, multi-column reading order |
| Books and academic papers | 15% | dense print, columns, references, mathematical symbols |
| Letters, contracts, policies and forms | 15% | key-value fields, clauses, labels, checkboxes and signatures as regions |
| Tables, statements and spreadsheets | 15% | cell boundaries, merged cells, row/column assignment |
| Presentations, brochures and diagrams | 10% | text blocks, titles, captions, labels and visual hierarchy |
| Business documents (invoice, PO, delivery note, tax, bank statement) | 15% | generic key-value extraction and domain validation |
| Receipts and retail slips | 5% | line items and payment components as a specialist adapter |
| Mixed/multi-page and difficult scans | 5% | page classification, continuity, image/text mixtures and page order |

Each stratum must contain digital-origin renders, real scans/photos, varied templates and held-out sources. Do not split by random page only: keep whole source documents, publishers, vendors or templates isolated across train/validation/test. Publish per-stratum results; an aggregate score must never hide a regression in books, forms, tables or presentations.

## Conversion is a separate product capability

OCR answers â€œwhat is on the pageâ€; conversion answers â€œhow do I reproduce or transform the documentâ€. Keep these pipelines separate but connected through a shared page/layout representation.

Conversion modes:
1. **Preserve visual layout**: render each source page and reproduce it as a page image or slide where editable reconstruction is unavailable. This is visually faithful, but text inside the page is not individually editable.
2. **Editable reconstruction**: rebuild text, paragraphs, headings, tables, images and page geometry as native target elements. This is editable but may differ from the source; provide a fidelity report and unsupported-element warnings.
3. **Structured data conversion**: for spreadsheet targets, extract detected tables and typed values instead of putting every line into one text column.
4. **Original copy**: when input and target formats match, return the original bytes unchanged.

The long-term editable path uses source polygons, region types, reading order, table-cell relations, page dimensions, margins, styles, image anchors, headers/footers and section breaks. Never label a full-page image in DOCX/PPTX as editable text. Never state â€œlayout preservedâ€ for a plain-text reflow output.
## Important distinction

The current `ocr-engine.js` + Tesseract + OpenCV work is a baseline/preprocessing path. It is not a new OCR model and must never be described as better than PaddleOCR. Keep it available as a baseline while the independent model is developed.

## Proposed independent architecture

### A. Image understanding and recovery
- Input decoder, EXIF orientation and color management.
- Document/page detection and quadrilateral localization.
- Orientation classifier (0/90/180/270 degrees).
- Perspective rectification and non-rigid page dewarping.
- Shadow/glare/uneven illumination estimation.
- Blur, resolution, glare, clipping and occlusion quality estimators.
- Multi-view generation only when the quality estimator predicts a likely gain; avoid blindly running every filter.

### B. Text localization
- Train an independent text-region detector with rotated quadrilateral/polygon output.
- Support horizontal, rotated, vertical and curved text lines.
- Preserve original-image coordinates through every transform.
- Detect text regions separately from stamps, logos, signatures, table rules and background graphics.

### C. Text recognition
- Train/fine-tune a recognizer independent of PaddleOCR weights and runtime.
- Initial candidate families to evaluate: SVTR/ViT-style recognizer and a CTC recognizer; compare an attention-based recognizer for irregular text.
- Character vocabulary must include Indonesian/English letters, digits, currency signs, punctuation, common invoice codes and Indonesian number/date formats.
- Keep raw character probabilities, alternatives, word boxes and confidence. Do not silently autocorrect amounts or identifiers.

### D. Document structure
- Layout detector for title, paragraph, table, header/footer, form field, stamp and image.
- Reading-order graph instead of sorting all boxes only by y-coordinate.
- Table structure model for row/column boundaries, merged cells and cell-to-text assignment.
- Key-value relation model for invoice number/date/vendor/tax/subtotal/total.
- Return normalized JSON plus source polygons and raw recognized text.

### E. Verification and recovery
- Independent second-pass recognizer only for low-confidence regions.
- Cross-check numeric fields using arithmetic and domain constraints, but never rewrite source text invisibly.
- Compare duplicate occurrences (e.g. total printed twice), date/number formats, currency and subtotal/tax/total relationships.
- Mark uncertain or conflicting values for review with crop coordinates.
- Never invent a missing word, digit, row, or cell.


## Model shortlist for the next benchmark (research only)

Do not install a large VLM on the current desktop. First benchmark CPU-capable recognizers; benchmark document VLMs on a separate GPU environment or on a controlled optional service. Keep code licenses and model-weight licenses separate.

| Candidate | Role to evaluate | Resource profile / published capability | Licensing gate |
|---|---|---|---|
| Tesseract 5 | Existing CPU baseline for clean printed text and fast screenshots | CPU; keep as a fast/reference baseline | Apache-2.0 |
| PaddleOCR PP-OCRv6 tiny/small/medium | Lightweight detector + recognizer baseline for printed text | Official project describes 1.5Mâ€“34.5M parameter tiers and 50-language coverage; measure actual Windows CPU throughput locally | PaddleOCR repository Apache-2.0; verify each model package |
| PaddleOCR-VL 1.5/1.6 | High-accuracy document parsing: text, tables, formulas, charts, layout and reading order | 0.9B-class VLM; project documentation describes broad multilingual document parsing; GPU/remote benchmark first | Repository Apache-2.0; verify the exact model card/weights before redistribution |
| GLM-OCR | Independent high-accuracy OCR/layout candidate | 0.9B-class model; published pipeline includes layout analysis plus region recognition and returns Markdown/structured output | Code Apache-2.0; model MIT; PP-DocLayout-V3 component has its own Apache-2.0 terms |
| Surya 2.5 | Independent comparison for multilingual detection, reading order and tables | 689M-class OCR/layout model; public project reports 90+ language evaluation; benchmark on a supported inference backend | Code Apache-2.0, but current model weights use a modified AI Pubs Open Rail-M license. Do not assume unrestricted commercial use |
| MinerU 2.x | Academic/complex PDF parsing and Markdown/JSON extraction | Evaluate for paper/report PDFs, formula/table extraction and multi-column reading order | Uses a custom MinerU Open Source License based on Apache-2.0 with additional conditions; legal review required before production |
| Docling | CPU/GPU document pipeline comparison, not a replacement OCR recognizer | Evaluate as a parser/orchestration baseline for PDF and Office input | Check the pinned release and each model dependency license |

These candidates are not yet ranked by DocOmni accuracy. Public leaderboard scores come from different datasets, language mixes, render settings and hardware; they must not be compared as if they were one controlled experiment.

Primary references checked on 2026-11-29:
- PaddleOCR and PP-OCRv6: https://github.com/PaddlePaddle/PaddleOCR and https://swhl.github.io/PaddleOCR/latest/en/
- PaddleOCR-VL: https://github.com/PaddlePaddle/PaddleOCR/blob/main/docs/version3.x/algorithm/PaddleOCR-VL/PaddleOCR-VL.en.md
- GLM-OCR: https://github.com/zai-org/GLM-OCR
- Surya: https://github.com/datalab-to/surya
- MinerU: https://github.com/opendatalab/MinerU
- Gotenberg / LibreOffice conversion API: https://gotenberg.dev/docs/libreoffice/convert

## Staged model evaluation for the current machine

1. Keep Tesseract Fast as the lowest-cost CPU baseline; keep the existing OCR disagreement and source-provenance checks.
2. Benchmark PP-OCRv6 tiny/small/medium in the existing Python 3.12 Paddle environment on a balanced sample. Measure cold-start cost separately from warm per-page latency.
3. Build a model-agnostic inference contract: page image -> layout regions -> OCR tokens -> original-coordinate polygons -> reading-order graph -> table/cell relations -> review warnings.
4. Evaluate GLM-OCR and PaddleOCR-VL on a rented/available GPU with the exact same frozen pages. Only use cloud APIs in a separately marked experiment; do not put API keys or paid services in the default local workflow.
5. Run Surya and MinerU only after weight/license review. Surya's current weight terms are not equivalent to its Apache-licensed code; MinerU has additional license conditions.
6. Select a model only after per-family CER/WER, digits-only CER, layout order, cell accuracy, latency, peak memory, model size and license review are complete.

## Conversion quality gates

The local implementation currently supports visual preservation for PDF/image sources by rendering one source page to one full-page image in DOCX, or one page to one PPTX slide. This is visually faithful at the selected raster resolution, but text within the page image is not individually editable. Same-format conversion copies the original bytes. PDF-to-XLSX uses structured data extraction.

Office-native visual conversion for DOCX/XLSX/PPTX source files is not enabled in this local build. Word COM automation did not complete reliably in the headless test session, and LibreOffice is not installed. Do not claim layout fidelity for those cross-format routes. A future Office-to-PDF backend can use a tested LibreOffice/Gotenberg renderer or a reliable native Office service; then the PDF visual-preservation path can be reused.

Future acceptance checks:
- Page count/order, paper size, orientation and page breaks match the source.
- Screenshot similarity (SSIM or equivalent) is measured per page, not inferred from text equality.
- Tables, charts, diagrams, images, formulas, headers/footers and footnotes are explicitly counted.
- Every unsupported or omitted element is reported; a full-page image is never labelled as editable text.
- Editable reconstruction is tested separately for text selection, table-cell fidelity and retained styles.

## Training strategy

Do not attempt to train a competitive general OCR foundation model from zero on the current desktop. Start from legally usable research checkpoints or train compact specialist models, then fine-tune on a DocOmni dataset. The inference pipeline, data curation, training recipes, post-processing, layout graph and verification layer will be ours.

Build a versioned dataset with:
1. Clean digital documents rendered to images.
2. Real camera photos: perspective, rotation, shadow, glare, folds, blur, low light and partial occlusion.
3. Indonesian receipts and invoices from multiple print styles and vendors.
4. Tax, logistics and procurement documents.
5. Synthetic samples with controlled distortions and exact ground truth.
6. Hard negatives: logos, stamps, handwritten notes, ruled lines, patterned backgrounds and similar-looking digits.

All private business samples must be permissioned and anonymized before entering training or benchmark datasets. Split train/validation/test by source/vendor/template, not random page split, to avoid template leakage.

## Benchmark and acceptance gates

Keep a frozen, versioned test set with image hashes and ground-truth annotations. Compare DocOmni, Tesseract baseline, PaddleOCR current stable release, and at least one independent document model under the same image resolution and hardware constraints.

Report:
- Text detection precision/recall and polygon IoU.
- CER and WER, including separate digits-only CER.
- Exact-match accuracy for invoice number, date, tax ID and monetary fields.
- Table TEDS / cell-level precision, recall and exact cell match.
- Reading-order error.
- Robustness slices: skew, perspective, blur, shadow, glare, folds, small text, low resolution, rotation, Indonesian/English mix.
- Latency, peak RAM/VRAM, model size and CPU/GPU environment.

No claim of "better than PaddleOCR" until DocOmni wins on a statistically meaningful number of held-out pages in the target domain without unacceptable regressions on any critical slice.

## Current machine feasibility

Observed on 2026-11-29:
- Windows desktop.
- AMD Radeon integrated graphics reported with 2 GB shared/adapter memory.
- Python 3.14.7 only.
- PyTorch, TensorFlow, Paddle, Transformers and Ultralytics are not installed.
- No NVIDIA CUDA tooling detected.

This machine is suitable for data curation, annotation tools, preprocessing, CPU inference experiments and small tests. It is not a practical environment for training large vision models. Training needs a separate GPU environment (rented GPU or a supported local GPU) and pinned Python/runtime versions. Do not assume AMD GPU acceleration works on this Windows setup.

## Immediate engineering sequence

1. Preserve the current Tesseract/OpenCV pipeline as a clearly labeled baseline.
2. Create a dataset manifest, annotation schema and repeatable benchmark runner.
3. Add page-quality/orientation/geometry outputs to a model-agnostic interface.
4. Evaluate candidate independent detectors/recognizers on the frozen DocOmni test set.
5. Select the best legally compatible model family and train/fine-tune it.
6. Integrate the independent detector + recognizer behind a new `docomni-vision` interface.
7. Add layout/table models and numeric verification.
8. Run regression tests and compare against PaddleOCR before switching the default engine.

## Annotation schema (initial)

Each page annotation should contain:
- page_id, source_group, document_type, language, image_hash
- page_polygon, orientation, page_quality labels
- regions: polygon, region_type, reading_order
- text_lines: polygon, transcription, script, text_direction
- table_regions: polygon, rows, columns, cells, row_span, col_span, cell_text_line_ids
- key_values: field_type, text_line_ids, normalized_value, source_polygon
- review_status and annotator agreement

## Output contract

Every OCR result must preserve:
- `raw_text`
- `normalized_text` (only reversible/traceable normalization)
- `polygon` in original-image coordinates
- `confidence` and alternatives
- `reading_order`
- `region_type`
- `table/cell relationships`
- `warnings` and `review_required`

No confidence score alone may authorize automatic financial posting or tax filing.
