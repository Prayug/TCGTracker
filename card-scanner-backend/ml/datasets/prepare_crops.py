"""
Prepare corner / edge / surface training crops from labelled card photos.

  python -m ml.datasets.prepare_crops --raw ml/data/raw/psa --out ml/data/crops --seed 7

Order of operations, which is what keeps the evaluation honest:

1. Read the raw manifest. A row with no grade is skipped and counted; a grade
   is never invented.
2. Hash every image and build the split manifest (ml/manifest.py) so the same
   specimen, cert, near-duplicate image or session never crosses splits.
3. Only then crop, and only the train and validation images. Test images are
   never cropped into the training index.

Crops come from crop_spec.py, the same functions the runtime uses, taken from
the rectified card. A slab photo is skipped by default: its corners are the
corners of the plastic case and its label shows the grade.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import cv2  # noqa: E402
import numpy as np  # noqa: E402

from crop_spec import axis_crops  # noqa: E402
from ml import manifest as mf  # noqa: E402

AXES = ("corners", "edges", "surface")
_GRADE_IN_NAME = re.compile(r"_g(\d+(?:\.\d+)?)")


def parse_grade(name: str, meta_grade: Any) -> float | None:
    """The grade recorded for an image, or None. Nothing is assumed when it is missing."""
    for candidate in (meta_grade, (_GRADE_IN_NAME.search(name) or [None, None])[1]):
        if candidate is None:
            continue
        try:
            grade = float(candidate)
        except (TypeError, ValueError):
            continue
        if 1.0 <= grade <= 10.0:
            return grade
    return None


def _read_index(out_dir: Path) -> list[dict[str, Any]]:
    path = out_dir / "index.json"
    return json.loads(path.read_text()) if path.exists() else []


def _write_index(out_dir: Path, rows: list[dict[str, Any]]) -> None:
    (out_dir / "index.json").write_text(json.dumps(rows, indent=2))


def _write_crops(out_dir: Path, stem: str, card: np.ndarray, base: dict[str, Any]) -> list[dict[str, Any]]:
    rows = []
    for axis in AXES:
        for name, crop in axis_crops(axis, card).items():
            fname = f"{stem}_{name}.jpg"
            cv2.imwrite(str(out_dir / axis / fname), crop, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
            rows.append({"axis": axis, "file": f"{axis}/{fname}", **base})
    return rows


def raw_rows(raw_dir: Path) -> tuple[list[dict[str, Any]], Counter]:
    """Rows for ml.manifest.build_manifest from a raw folder, plus counts of what was left out."""
    skipped: Counter = Counter()
    manifest_path = raw_dir / "manifest.json"
    if manifest_path.exists():
        listed = json.loads(manifest_path.read_text())
    else:
        listed = [{"file": p.name} for p in sorted(raw_dir.glob("*.jpg")) + sorted(raw_dir.glob("*.png"))]
    rows: list[dict[str, Any]] = []
    for item in listed:
        path = raw_dir / item["file"]
        if not path.exists():
            skipped["file missing"] += 1
            continue
        grade = parse_grade(item["file"], item.get("grade"))
        if grade is None:
            skipped["no grade recorded"] += 1
            continue
        bgr = cv2.imread(str(path))
        if bgr is None:
            skipped["unreadable image"] += 1
            continue
        rows.append(
            {
                "id": Path(item["file"]).stem,
                "file": item["file"],
                "specimen": item.get("specimen"),
                "cert": item.get("cert"),
                "session": item.get("session"),
                "side": item.get("side", "front"),
                # Unknown capture type is treated as a slab: the public PSA image sets are slab photos.
                "captureType": item.get("captureType", "slab"),
                "gradeVisible": bool(item.get("gradeVisible", item.get("captureType", "slab") == "slab")),
                "imageHash": mf.image_hash(bgr),
                "label": {
                    "grade": grade,
                    "source": item.get("labelSource", "unverified-dataset-label"),
                    "scope": "overall",
                },
            }
        )
    return rows, skipped


def prepare(raw_dir: Path, out_dir: Path, *, seed: int = 7, allow_slab: bool = False) -> dict[str, Any]:
    from card_geometry import localize_card, rectify

    out_dir.mkdir(parents=True, exist_ok=True)
    for axis in AXES:
        (out_dir / axis).mkdir(exist_ok=True)

    rows, skipped = raw_rows(raw_dir)
    # A rebuild keeps every split the last build assigned, so photos added later
    # never move a held-out card into training (see mf.build_manifest).
    manifest_path = out_dir / "manifest.json"
    previous = mf.load(manifest_path) if manifest_path.exists() else None
    manifest = mf.build_manifest(rows, seed=seed, previous=previous)
    mf.save(manifest, manifest_path)

    index = [row for row in _read_index(out_dir) if row.get("synthetic")]
    cropped = 0
    for row in manifest["rows"]:
        if row["split"] == "test":
            skipped["held out for testing (never cropped for training)"] += 1
            continue
        if row["captureType"] == "slab" and not allow_slab:
            skipped["slab photo"] += 1
            continue
        bgr = cv2.imread(str(raw_dir / row["file"]))
        loc = localize_card(bgr)
        if not loc.found:
            skipped["card outline not found"] += 1
            continue
        card = rectify(bgr, loc.corners)
        index.extend(
            _write_crops(
                out_dir,
                row["id"],
                card,
                {
                    "grade": row["label"]["grade"],
                    "sourceId": row["id"],
                    "group": row["group"],
                    "split": row["split"],
                    "labelSource": row["label"]["source"],
                    "labelScope": "overall",
                    "synthetic": False,
                },
            )
        )
        cropped += 1
    _write_index(out_dir, index)
    result = {"images": len(rows), "cropped": cropped, "skipped": dict(skipped), "manifest": manifest["summary"]}
    print(json.dumps(result, indent=2))
    return result


def synthesize_bootstrap(out_dir: Path, n: int = 400, *, seed: int = 42) -> dict[str, Any]:
    """
    Generate card-like images with drawn whitening and scratches.

    These exercise the training and export code. They are not evidence about
    real cards: every row is marked synthetic and no evaluation counts them.
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    for axis in AXES:
        (out_dir / axis).mkdir(exist_ok=True)

    rng = np.random.default_rng(seed)
    index = [row for row in _read_index(out_dir) if not row.get("synthetic")]

    for i in range(n):
        h, w = 880, 630
        card = np.full((h, w, 3), 40, dtype=np.uint8)
        art = rng.integers(30, 200, size=(h - 80, w - 80, 3), dtype=np.uint8)
        card[40 : h - 40, 40 : w - 40] = art
        card[:40, :] = (30, 180, 220)
        card[h - 40 :, :] = (30, 180, 220)
        card[:, :40] = (30, 180, 220)
        card[:, w - 40 :] = (30, 180, 220)

        severity = float(rng.random())
        grade = float(np.clip(round((10.0 - severity * 8.5) * 2) / 2, 1.0, 10.0))

        if severity > 0.15:
            for y0, x0 in [(0, 0), (0, w - 50), (h - 50, 0), (h - 50, w - 50)]:
                if rng.random() < severity:
                    cv2.circle(card, (x0 + 25, y0 + 25), int(8 + severity * 20), (245, 245, 245), -1)
        if severity > 0.25:
            thick = int(2 + severity * 8)
            if rng.random() < 0.7:
                card[0:thick, 40 : w - 40] = (240, 240, 240)
            if rng.random() < 0.7:
                card[h - thick : h, 40 : w - 40] = (240, 240, 240)
        if severity > 0.35:
            for _ in range(int(severity * 12)):
                x1, y1 = int(rng.integers(50, w - 50)), int(rng.integers(50, h - 50))
                x2, y2 = x1 + int(rng.integers(-80, 80)), y1 + int(rng.integers(-80, 80))
                cv2.line(card, (x1, y1), (x2, y2), (220, 220, 220), 1)

        if rng.random() < 0.4:
            card = cv2.GaussianBlur(card, (3, 3), 0)
        if rng.random() < 0.3:
            noise = rng.normal(0, 6, card.shape).astype(np.float32)
            card = np.clip(card.astype(np.float32) + noise, 0, 255).astype(np.uint8)

        stem = f"syn_{i:04d}"
        group = f"g-syn-{i:04d}"
        index.extend(
            _write_crops(
                out_dir,
                stem,
                card,
                {
                    "grade": grade,
                    "sourceId": stem,
                    "group": group,
                    # Synthetic images are split too, so validation loss is not read off training crops.
                    "split": mf.split_for_group(group, seed, {"train": 0.85, "val": 0.15, "test": 0.0}),
                    "labelSource": mf.SYNTHETIC_LABEL_SOURCE,
                    "labelScope": "overall",
                    "synthetic": True,
                },
            )
        )

    _write_index(out_dir, index)
    print(f"Synthetic bootstrap: {n} generated images in {out_dir} (not evaluation data)")
    return {"count": n}


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--raw", type=Path, default=None)
    p.add_argument("--out", type=Path, default=ROOT / "ml" / "data" / "crops")
    p.add_argument("--seed", type=int, default=7)
    p.add_argument("--allow-slab", action="store_true", help="Crop slab photos too (weak, leaky: not for evaluation)")
    p.add_argument("--synthesize", type=int, default=0, help="Also generate N synthetic images")
    args = p.parse_args()
    if args.raw and args.raw.exists():
        prepare(args.raw, args.out, seed=args.seed, allow_slab=args.allow_slab)
    if args.synthesize > 0:
        synthesize_bootstrap(args.out, args.synthesize)
    if not args.raw and args.synthesize <= 0:
        p.error("give --raw, --synthesize N, or both")


if __name__ == "__main__":
    main()
