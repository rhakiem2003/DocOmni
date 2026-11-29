# DocOmni Character Reader (DCR) — Recognition-Only R&D

## Scope boundary

This project begins AFTER text detection/cropping. Input is one text-line crop or one word crop. Output is a character sequence with per-step probabilities/alternatives. It does not detect text regions, find page corners, deskew whole documents, parse tables, infer fields, or build document intelligence.

Existing Tesseract/OpenCV code is only a baseline and must not be presented as the new recognizer.

## Goal

Develop an independently implemented and trained character-sequence recognizer that beats PP-OCRv6 recognition on a fixed target-domain benchmark of Indonesian/English printed text-line crops. "Better" is a measured result, not an assumption. Keep the same detected/cropped line images for every system so detection quality cannot contaminate recognition comparisons.

## Model hypothesis: DCR-1

A compact recognizer with:
- CNN visual stem preserving horizontal resolution while reducing crop height.
- Residual multi-scale depthwise convolution blocks for local glyph strokes and neighboring character interactions.
- Width-axis self-attention blocks for long-range sequence context.
- A vertical feature aggregation layer producing one feature vector per horizontal time step.
- CTC head for alignment-free character sequence training.
- Optional auxiliary character-boundary head for more stable alignment.
- Greedy decoding for baseline; prefix beam search for evaluation.
- Separate raw output and optional language-aware rescoring. Language rescoring must never silently rewrite digit strings, IDs, serial numbers, or monetary strings.

This is a proposed experiment, not a proven SOTA architecture. Ablate each component and compare against a strong independent baseline.

## Why this direction

PP-OCRv6 recognition itself uses a compact convolutional backbone plus LightSVTR local/global modeling and CTC-oriented decoding. A custom CNN + horizontal attention + CTC design gives us a practical, trainable baseline. Novelty must come from experiments, data quality, domain-specific hard cases, calibration and model improvements—not renaming standard components.

## Dataset

Train on line crops, not full pages. Every sample:
- image path and immutable SHA-256
- exact transcription (Unicode NFC)
- language/script and crop type (word/line)
- source family/vendor/template group
- difficulty tags: tiny print, low contrast, blur, perspective, compression, thermal/dot-matrix, condensed font, touching glyphs, broken strokes
- split: train/validation/test by source family, never random crop split from same document.

Use licensed/public datasets only after license review. Build synthetic text-line images with diverse fonts and controlled distortions. Real private receipts/invoices require permission and anonymization. Never synthesize fake ground truth from OCR predictions and treat it as truth.

## Target-specific character set

Start with Latin letters (upper/lower), digits 0-9, Indonesian diacritics if present, punctuation, currency signs, slash, backslash, colon, parentheses, percent, ampersand, hyphen, underscore and common symbols. Use Unicode-aware tokenizer. Preserve spaces. Unknown code points must be surfaced, not silently dropped.

## Benchmark protocol

Recognition-only: all systems receive identical ground-truth text-line crops. Compare DCR-1, Tesseract line recognition, and PP-OCRv6 recognition with identical crop boundaries and documented resizing. Include both natural and synthetic subsets.

Metrics:
- CER (primary), WER (secondary)
- exact-line accuracy
- digit-only CER and exact-match for numeric lines
- character confusion matrix (0/O, 1/I/l, 2/Z, 5/S, 6/G, 8/B, punctuation)
- confidence calibration / error-detection AUROC
- latency per crop, throughput, model size, CPU/GPU memory.

Report results by difficulty slice, not only a global average. Freeze test set and do not tune against it.

## Training compute

The connected desktop currently reports AMD integrated graphics, no NVIDIA tooling, Python 3.14.7, and no PyTorch installed. It is not a suitable model-training machine. Keep local work to annotation, synthetic data preparation, CPU tests and inference experiments. Train on a rented NVIDIA GPU or another supported environment with a pinned Python 3.11/3.12 + PyTorch/CUDA stack. Do not claim local GPU training.

## Milestones

1. Recognition-only input/output contract and dataset manifest.
2. Synthetic line-crop generator + manual annotation format.
3. DCR-1 PyTorch model and training/evaluation code.
4. Train a baseline checkpoint on GPU.
5. Compare against PP-OCRv6 on held-out target-domain crops.
6. Inspect character confusion and hard examples; improve dataset/model.
7. Only claim superiority when DCR wins reproducibly on the agreed benchmark, especially numeric exact-match and difficult print slices.

## Non-goals

- No document layout understanding.
- No table parsing or invoice field extraction.
- No OCR text detection.
- No whole-image restoration pipeline in this model.
- No automatic semantic correction of recognized strings.
