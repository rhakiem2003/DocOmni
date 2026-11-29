#!/usr/bin/env python3
"""Small, dependency-free benchmark scorer for DocOmni OCR experiments.

Input JSONL:
{"id":"page-001","split":"test","document_type":"receipt",
 "ground_truth":"...","fields":{"total":"125000"},
 "predictions":{"docomni":{"text":"...","fields":{"total":"125000"}},
                "paddleocr":{"text":"...","fields":{"total":"125000"}}}}

The scorer never normalizes away digits or punctuation by default.
"""
from __future__ import annotations
import argparse
import json
import re
import unicodedata
from collections import defaultdict
from pathlib import Path


def normalize(value: object, *, casefold: bool = True) -> str:
    text = unicodedata.normalize("NFKC", str(value or ""))
    text = text.replace("\u00a0", " ")
    text = re.sub(r"\s+", " ", text).strip()
    return text.casefold() if casefold else text


def edit_distance(a: str, b: str) -> int:
    if len(a) < len(b):
        a, b = b, a
    previous = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        current = [i]
        for j, cb in enumerate(b, 1):
            current.append(min(current[-1] + 1, previous[j] + 1,
                               previous[j - 1] + (ca != cb)))
        previous = current
    return previous[-1]


def text_metrics(reference: str, hypothesis: str) -> dict:
    ref = normalize(reference)
    hyp = normalize(hypothesis)
    char_errors = edit_distance(ref, hyp)
    ref_words = ref.split()
    hyp_words = hyp.split()
    word_errors = edit_distance("\0".join(ref_words), "\0".join(hyp_words))
    return {
        "cer": char_errors / max(1, len(ref)),
        "wer": word_errors / max(1, len(ref_words)),
        "char_errors": char_errors,
        "reference_chars": len(ref),
        "word_errors": word_errors,
        "reference_words": len(ref_words),
        "exact_text": ref == hyp,
    }


def score_file(path: Path, split: str) -> dict:
    rows = []
    with path.open("r", encoding="utf-8") as handle:
        for line_no, line in enumerate(handle, 1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(f"Invalid JSONL at line {line_no}: {exc}") from exc
            if row.get("split", "test") == split:
                rows.append(row)

    systems = sorted({name for row in rows for name in (row.get("predictions") or {})})
    report = {"split": split, "pages": len(rows), "systems": {}}
    for system in systems:
        totals = defaultdict(float)
        by_type = defaultdict(lambda: defaultdict(float))
        field_correct = defaultdict(int)
        field_total = defaultdict(int)
        evaluated = 0
        for row in rows:
            prediction = (row.get("predictions") or {}).get(system)
            if prediction is None:
                continue
            metrics = text_metrics(row.get("ground_truth", ""), prediction.get("text", ""))
            evaluated += 1
            doc_type = row.get("document_type", "unknown")
            for key in ("char_errors", "reference_chars", "word_errors", "reference_words"):
                totals[key] += metrics[key]
                by_type[doc_type][key] += metrics[key]
            totals["exact_pages"] += int(metrics["exact_text"])
            by_type[doc_type]["pages"] += 1
            by_type[doc_type]["exact_pages"] += int(metrics["exact_text"])
            expected_fields = row.get("fields") or {}
            actual_fields = prediction.get("fields") or {}
            for field, expected in expected_fields.items():
                field_total[field] += 1
                field_correct[field] += int(normalize(expected) == normalize(actual_fields.get(field)))
        report["systems"][system] = {
            "evaluated_pages": evaluated,
            "cer": totals["char_errors"] / max(1, totals["reference_chars"]),
            "wer": totals["word_errors"] / max(1, totals["reference_words"]),
            "exact_page_accuracy": totals["exact_pages"] / max(1, evaluated),
            "field_exact_match": {
                field: field_correct[field] / count for field, count in sorted(field_total.items())
            },
            "by_document_type": {
                kind: {
                    "pages": int(values["pages"]),
                    "cer": values["char_errors"] / max(1, values["reference_chars"]),
                    "wer": values["word_errors"] / max(1, values["reference_words"]),
                    "exact_page_accuracy": values["exact_pages"] / max(1, values["pages"]),
                }
                for kind, values in sorted(by_type.items())
            },
        }
    return report


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset", type=Path, help="JSONL annotations and system predictions")
    parser.add_argument("--split", default="test")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    report = score_file(args.dataset, args.split)
    rendered = json.dumps(report, ensure_ascii=False, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)


if __name__ == "__main__":
    main()
