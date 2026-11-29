"""Train DCR-1 on annotated text-line crops.

Dataset JSONL rows: {"image":"relative/path.png","text":"exact transcription","split":"train|val|test"}
Run in a pinned PyTorch environment; this workstation currently lacks PyTorch.
"""
from __future__ import annotations

import argparse
import json
import random
from pathlib import Path

import cv2
import numpy as np
import torch
from torch.utils.data import Dataset, DataLoader

from dcr_model import DCR1, make_ctc_loss


class Charset:
    def __init__(self, texts: list[str]):
        chars = sorted(set("".join(texts)))
        self.tokens = ["<blank>"] + chars
        self.to_id = {token: i for i, token in enumerate(self.tokens)}

    def encode(self, text: str) -> list[int]:
        try:
            return [self.to_id[ch] for ch in text]
        except KeyError as exc:
            raise ValueError(f"Character missing from vocabulary: {exc.args[0]!r}") from exc

    def save(self, path: Path) -> None:
        path.write_text(json.dumps(self.tokens, ensure_ascii=False, indent=2), encoding="utf-8")


class LineDataset(Dataset):
    def __init__(self, rows: list[dict], root: Path, charset: Charset,
                 height: int = 48, augment: bool = False):
        self.rows, self.root, self.charset = rows, root, charset
        self.height, self.augment = height, augment

    def __len__(self):
        return len(self.rows)

    def __getitem__(self, index):
        row = self.rows[index]
        path = (self.root / row["image"]).resolve()
        image = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
        if image is None:
            raise FileNotFoundError(path)
        h, w = image.shape
        target_w = max(8, int(round(w * self.height / max(1, h))))
        image = cv2.resize(image, (target_w, self.height), interpolation=cv2.INTER_CUBIC)
        if self.augment:
            if random.random() < 0.25:
                image = cv2.GaussianBlur(image, (3, 3), random.uniform(0.2, 1.2))
            if random.random() < 0.25:
                alpha = random.uniform(0.65, 1.35)
                beta = random.randint(-25, 25)
                image = cv2.convertScaleAbs(image, alpha=alpha, beta=beta)
            if random.random() < 0.15:
                quality = random.randint(35, 90)
                ok, encoded = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, quality])
                if ok:
                    image = cv2.imdecode(encoded, cv2.IMREAD_GRAYSCALE)
                    image = cv2.resize(image, (target_w, self.height))
        tensor = torch.from_numpy(image.copy()).float().div_(127.5).sub_(1.0).unsqueeze(0)
        label = torch.tensor(self.charset.encode(row["text"]), dtype=torch.long)
        return tensor, label, target_w, row["text"]


def collate(batch):
    images, labels, widths, texts = zip(*batch)
    max_width = max(widths)
    canvas = torch.ones((len(batch), 1, images[0].shape[1], max_width), dtype=torch.float32)
    for i, image in enumerate(images):
        canvas[i, :, :, :image.shape[-1]] = image
    flat_labels = torch.cat(labels)
    label_lengths = torch.tensor([len(x) for x in labels], dtype=torch.long)
    widths = torch.tensor(widths, dtype=torch.long)
    return canvas, flat_labels, widths, label_lengths, list(texts)


def load_rows(manifest: Path):
    rows = [json.loads(line) for line in manifest.read_text(encoding="utf-8-sig").splitlines() if line.strip()]
    for row in rows:
        if not {"image", "text", "split"} <= row.keys():
            raise ValueError("Every manifest row requires image, text, and split")
    return rows


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("runs/dcr1"))
    parser.add_argument("--epochs", type=int, default=40)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--lr", type=float, default=3e-4)
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()

    rows = load_rows(args.manifest)
    train_rows = [r for r in rows if r["split"] == "train"]
    val_rows = [r for r in rows if r["split"] == "val"]
    if not train_rows or not val_rows:
        raise ValueError("Manifest must contain non-empty train and val splits")
    charset = Charset([r["text"] for r in train_rows])
    # Validation may not introduce unseen characters.
    for row in val_rows:
        charset.encode(row["text"])

    args.output.mkdir(parents=True, exist_ok=True)
    charset.save(args.output / "vocabulary.json")
    root = args.manifest.parent
    train_ds = LineDataset(train_rows, root, charset, augment=True)
    val_ds = LineDataset(val_rows, root, charset, augment=False)
    train_loader = DataLoader(train_ds, batch_size=args.batch_size, shuffle=True,
                               num_workers=args.workers, collate_fn=collate,
                               pin_memory=True)
    val_loader = DataLoader(val_ds, batch_size=args.batch_size, shuffle=False,
                            num_workers=args.workers, collate_fn=collate,
                            pin_memory=True)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = DCR1(len(charset.tokens)).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=args.epochs)
    criterion = make_ctc_loss(blank_id=0)
    scaler = torch.amp.GradScaler("cuda", enabled=device.type == "cuda")
    best_val = float("inf")

    for epoch in range(1, args.epochs + 1):
        model.train()
        train_loss = 0.0
        for images, targets, widths, target_lengths, _ in train_loader:
            images, targets = images.to(device), targets.to(device)
            widths, target_lengths = widths.to(device), target_lengths.to(device)
            optimizer.zero_grad(set_to_none=True)
            with torch.autocast(device_type=device.type, enabled=device.type == "cuda"):
                log_probs, input_lengths = model(images, widths)
                loss = criterion(log_probs, targets, input_lengths, target_lengths)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 5.0)
            scaler.step(optimizer)
            scaler.update()
            train_loss += float(loss.detach())
        scheduler.step()

        model.eval()
        val_loss = 0.0
        with torch.no_grad():
            for images, targets, widths, target_lengths, _ in val_loader:
                images, targets = images.to(device), targets.to(device)
                widths, target_lengths = widths.to(device), target_lengths.to(device)
                log_probs, input_lengths = model(images, widths)
                val_loss += float(criterion(log_probs, targets, input_lengths, target_lengths))
        train_loss /= max(1, len(train_loader))
        val_loss /= max(1, len(val_loader))
        print(f"epoch={epoch} train_ctc={train_loss:.4f} val_ctc={val_loss:.4f} device={device}")
        checkpoint = {
            "model": model.state_dict(), "vocabulary": charset.tokens,
            "epoch": epoch, "val_ctc": val_loss, "model_config": {"dim": 192, "sequence_layers": 4, "heads": 4}
        }
        torch.save(checkpoint, args.output / "last.pt")
        if val_loss < best_val:
            best_val = val_loss
            torch.save(checkpoint, args.output / "best.pt")


if __name__ == "__main__":
    main()
