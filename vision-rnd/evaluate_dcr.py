from __future__ import annotations
import argparse
import json
import re
from pathlib import Path

import torch
from torch.utils.data import DataLoader

from dcr_model import DCR1, ctc_greedy_decode
from train_dcr import Charset, LineDataset, collate, load_rows


def edit_distance(a: str, b: str) -> int:
    previous = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        current = [i]
        for j, cb in enumerate(b, 1):
            current.append(min(current[-1] + 1, previous[j] + 1,
                               previous[j - 1] + (ca != cb)))
        previous = current
    return previous[-1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--split", default="test")
    parser.add_argument("--batch-size", type=int, default=32)
    args = parser.parse_args()

    rows = [r for r in load_rows(args.manifest) if r["split"] == args.split]
    if not rows:
        raise ValueError(f"No rows for split={args.split!r}")
    checkpoint = torch.load(args.checkpoint, map_location="cpu", weights_only=False)
    tokens = checkpoint["vocabulary"]
    charset = Charset(["".join(tokens[1:])])
    charset.tokens = tokens
    charset.to_id = {token: i for i, token in enumerate(tokens)}
    dataset = LineDataset(rows, args.manifest.parent, charset, augment=False)
    loader = DataLoader(dataset, batch_size=args.batch_size, shuffle=False,
                        collate_fn=collate, num_workers=0)
    config = checkpoint.get("model_config", {})
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = DCR1(len(tokens), dim=config.get("dim", 192),
                 sequence_layers=config.get("sequence_layers", 4),
                 heads=config.get("heads", 4)).to(device)
    model.load_state_dict(checkpoint["model"])
    model.eval()

    char_errors = char_total = digit_errors = digit_total = 0
    exact = 0
    samples = []
    with torch.no_grad():
        for images, _, widths, _, texts in loader:
            images, widths = images.to(device), widths.to(device)
            log_probs, _ = model(images, widths)
            decoded = ctc_greedy_decode(log_probs)
            for reference, ids in zip(texts, decoded):
                hypothesis = "".join(tokens[i] for i in ids)
                ce = edit_distance(reference, hypothesis)
                ref_digits = "".join(re.findall(r"\d", reference))
                hyp_digits = "".join(re.findall(r"\d", hypothesis))
                de = edit_distance(ref_digits, hyp_digits)
                char_errors += ce
                char_total += len(reference)
                digit_errors += de
                digit_total += len(ref_digits)
                exact += int(reference == hypothesis)
                if reference != hypothesis and len(samples) < 50:
                    samples.append({"reference": reference, "hypothesis": hypothesis})
    report = {
        "split": args.split, "samples": len(rows), "device": str(device),
        "cer": char_errors / max(1, char_total),
        "digit_cer": digit_errors / max(1, digit_total),
        "exact_line_accuracy": exact / max(1, len(rows)),
        "character_errors": char_errors, "reference_characters": char_total,
        "digit_errors": digit_errors, "reference_digits": digit_total,
        "examples": samples,
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
