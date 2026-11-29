# Recognition dataset format

One JSON object per line in `manifest.jsonl`:

```json
{"image":"crops/line_000001.png","text":"INV-2026/001 Rp 125.000","split":"train","source_group":"vendor_a_template_03","tags":["receipt","small_print"]}
```

- `image`: path relative to the manifest file.
- `text`: exact transcription, including spaces and punctuation; use Unicode NFC.
- `split`: `train`, `val`, or `test`.
- `source_group`: group by original document/vendor/template so related crops never leak across splits.
- `tags`: optional difficulty labels.

Images must be already-cropped text lines/words. The model does not find text in full pages. Prefer lossless PNG crops and retain original source crop coordinates in a separate annotation record if needed.

Do not put OCR-generated pseudo-labels in validation/test ground truth. Manually verify labels, especially numeric strings. Remove personal identifiers or use permissioned samples.

Recommended first pilot: 2,000–5,000 verified line crops, with a held-out vendor/template split and balanced coverage of letters, digits, punctuation, thermal print, low contrast, and small fonts. This is a pilot, not enough to claim general superiority.
