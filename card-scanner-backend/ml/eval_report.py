"""
Evaluate the grading providers on genuinely held-out, genuinely labelled cards.

  python -m ml.eval_report --manifest ml/data/manifest.json --images ml/data/raw

Rules this script enforces:

- It only reads rows the manifest marks as the test split, and it refuses to
  run when the manifest lets linked images cross splits.
- A row counts only when its label is a grading-company grade for a real
  photographed card and the grade is not visible in the image. Synthetic
  images, listing-title labels and slab photos are counted and excluded.
- With fewer than ml.manifest.MIN_EVAL_SPECIMENS such specimens it reports
  "not measured" for every provider. It never falls back to training crops.
- The classical baseline, each ONNX specialist and the fused score are scored
  independently against the same cards, next to a constant-guess baseline.
- Each provider gets the raw-score error (MAE with a bootstrap interval, bias)
  and whole-grade agreement: exact, within one, quadratic weighted kappa, the
  9-versus-10 table and the false gem rate, each with its count.
- The whole pipeline is scored as the service returns it (`pipeline`): the
  overall estimate, how often its low to high range held the real grade and how
  wide it was, the error when only the most certain share is graded, how many
  cards were withheld or rejected, and median and 95th percentile latency.

The label is one overall grade per card, so per-axis numbers measure agreement
with the overall grade (weak supervision), and the report says so.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import numpy as np  # noqa: E402

from ml import manifest as mf  # noqa: E402
from ml.metrics import grade_metrics, interval_metrics, latency_summary, selective_risk  # noqa: E402

AXES = ("corners", "edges", "surface")
PROVIDERS = ("classical", "onnx", "fusion")
NOT_MEASURED = "not measured"


def not_measured_report(reason: str, summary: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "status": NOT_MEASURED,
        "reason": reason,
        "specimens": 0,
        "manifest": summary,
        "axes": {axis: {provider: NOT_MEASURED for provider in PROVIDERS} for axis in AXES},
        "overall": {"classical": NOT_MEASURED},
        "pipeline": NOT_MEASURED,
    }


def _metrics(pred: list[float], true: list[float], seed: int) -> dict[str, Any]:
    p = np.asarray(pred, dtype=np.float64)
    t = np.asarray(true, dtype=np.float64)
    err = np.abs(p - t)
    rng = np.random.default_rng(seed)
    boots = [float(err[rng.integers(0, len(err), len(err))].mean()) for _ in range(1000)]
    return {
        "n": int(len(err)),
        "mae": round(float(err.mean()), 3),
        "maeCi95": [round(float(np.percentile(boots, 2.5)), 3), round(float(np.percentile(boots, 97.5)), 3)],
        "withinHalf": round(float((err <= 0.5).mean()), 3),
        "withinOne": round(float((err <= 1.0).mean()), 3),
        "bias": round(float((p - t).mean()), 3),
        # Agreement on whole grades: exact, within one, weighted kappa, the
        # 9-versus-10 table and the false gem rate (ml/metrics.py).
        "wholeGrade": grade_metrics(pred, true),
    }


def _pipeline_report(
    cards: list[tuple[Any, Any, float]], clock: Callable[[], float]
) -> dict[str, Any]:
    """Score what the service actually returns: the overall estimate and its range.

    `cards` holds (front BGR, back BGR or None, real grade) per specimen. A card
    the capture checks reject, or one whose estimate is withheld, is counted and
    left out of the error: that share is the price of abstaining.
    """
    import cv2
    from PIL import Image

    from grading_service import grade_card_image
    from service_errors import ServiceError

    def to_pil(bgr: Any) -> Image.Image:
        return Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))

    estimates: list[float] = []
    lows: list[float] = []
    highs: list[float] = []
    truth: list[float] = []
    durations: list[float] = []
    outcomes: Counter[str] = Counter()
    for front, back, grade in cards:
        started = clock()
        try:
            grading = grade_card_image(to_pil(front), to_pil(back) if back is not None else None)
        except ServiceError as err:
            outcomes[f"rejected: {err.code}"] += 1
            continue
        finally:
            durations.append((clock() - started) * 1000.0)
        overall = grading["overall"]
        if overall["estimate"] is None:
            outcomes["withheld"] += 1
            continue
        outcomes["graded"] += 1
        estimates.append(float(overall["estimate"]))
        lows.append(float(overall["low"]))
        highs.append(float(overall["high"]))
        truth.append(grade)
    return {
        "what": "the overall estimate and low to high range the service returns for these photos",
        "specimens": len(cards),
        "outcomes": dict(sorted(outcomes.items())),
        "fractionGraded": round(len(estimates) / len(cards), 4) if cards else None,
        "estimate": grade_metrics(estimates, truth),
        "interval": interval_metrics(lows, highs, truth),
        # Most certain first: the cards with the narrowest stated range.
        "selectiveRisk": selective_risk(estimates, truth, [hi - lo for lo, hi in zip(lows, highs)]),
        "latency": latency_summary(durations),
    }


def evaluate(
    manifest: dict[str, Any],
    images_root: Path,
    *,
    seed: int = 0,
    clock: Callable[[], float] = time.perf_counter,
) -> dict[str, Any]:
    problems = mf.verify(manifest)
    if problems:
        report = not_measured_report("The manifest lets linked images cross splits: " + "; ".join(problems[:3]))
        report["manifestProblems"] = problems
        return report

    summary = mf.summarize(manifest)
    rows = mf.evaluation_rows(manifest)
    specimens = {row["group"] for row in rows}
    if len(specimens) < mf.MIN_EVAL_SPECIMENS:
        return not_measured_report(
            f"{len(specimens)} held-out specimens with a real grade; at least {mf.MIN_EVAL_SPECIMENS} are needed.",
            summary,
        )

    import cv2

    from card_geometry import localize_card, rectify
    from extraction import normalize_canonical
    from model_inference import fuse, predict_classical, predict_onnx

    # One front image per specimen, chosen by id, so a card with retakes counts once.
    chosen: dict[str, dict[str, Any]] = {}
    for row in sorted(rows, key=lambda r: str(r["id"])):
        if row.get("side", "front") == "front":
            chosen.setdefault(row["group"], row)

    backs: dict[str, dict[str, Any]] = {}
    for row in sorted(rows, key=lambda r: str(r["id"])):
        if row.get("side") == "back":
            backs.setdefault(row["group"], row)

    truth: list[float] = []
    # Each provider keeps its own (prediction, truth) pairs: a missing ONNX file
    # must not stop the classical baseline from being measured on its own.
    preds: dict[str, dict[str, list[tuple[float, float]]]] = {axis: {p: [] for p in PROVIDERS} for axis in AXES}
    worst: list[float] = []
    skipped: Counter[str] = Counter()
    cards: list[tuple[Any, Any, float]] = []
    for row in chosen.values():
        bgr = cv2.imread(str(images_root / row["file"]))
        if bgr is None:
            skipped["image missing or unreadable"] += 1
            continue
        loc = localize_card(bgr)
        if not loc.found:
            skipped["card outline not found"] += 1
            continue
        card = normalize_canonical(rectify(bgr, loc.corners))
        grade = float(row["label"]["grade"])
        truth.append(grade)
        onnx_missing = False
        classical_scores: list[float] = []
        for axis in AXES:
            classical = float(predict_classical(axis, card)["score"])
            classical_scores.append(classical)
            preds[axis]["classical"].append((classical, grade))
            try:
                onnx = predict_onnx(axis, card)
            except Exception:  # a broken model file is reported, not fatal
                onnx = None
            if onnx is None:
                onnx_missing = True
                continue
            fused, _ = fuse(classical, onnx, "active")
            preds[axis]["onnx"].append((float(onnx["score"]), grade))
            if fused is not None:
                preds[axis]["fusion"].append((float(fused), grade))
        if onnx_missing:
            skipped["ONNX specialist could not run (classical still scored)"] += 1
        worst.append(min(classical_scores))
        back_row = backs.get(row["group"])
        back_bgr = cv2.imread(str(images_root / back_row["file"])) if back_row is not None else None
        cards.append((bgr, back_bgr, float(row["label"]["grade"])))

    if len(truth) < mf.MIN_EVAL_SPECIMENS:
        report = not_measured_report(
            f"Only {len(truth)} of {len(chosen)} held-out specimens could be scored; "
            f"at least {mf.MIN_EVAL_SPECIMENS} are needed.",
            summary,
        )
        report["skipped"] = dict(skipped)
        return report

    def provider_cell(pairs: list[tuple[float, float]]) -> dict[str, Any] | str:
        if len(pairs) < mf.MIN_EVAL_SPECIMENS:
            return NOT_MEASURED
        return _metrics([p for p, _ in pairs], [t for _, t in pairs], seed)

    train_grades = [
        float(r["label"]["grade"]) for r in mf.training_rows(manifest, "train") if (r.get("label") or {}).get("grade") is not None
    ]
    constant = float(np.median(train_grades)) if train_grades else float(np.median(truth))
    report: dict[str, Any] = {
        "status": "measured",
        "reason": None,
        "specimens": len(truth),
        "labelScope": "overall grade per card (weak supervision for per-axis models)",
        "manifest": summary,
        "skipped": dict(skipped),
        "gradeCounts": dict(sorted(Counter(str(t) for t in truth).items())),
        "constantBaseline": {"guess": constant, **_metrics([constant] * len(truth), truth, seed)},
        "axes": {axis: {provider: provider_cell(preds[axis][provider]) for provider in PROVIDERS} for axis in AXES},
    }
    report["overall"] = {"classical": _metrics(worst, truth, seed)}
    report["pipeline"] = _pipeline_report(cards, clock)
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--manifest", type=Path, default=ROOT / "ml" / "data" / "manifest.json")
    parser.add_argument("--images", type=Path, default=ROOT / "ml" / "data" / "raw")
    parser.add_argument("--out", type=Path, default=ROOT / "models" / "eval_report.json")
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args(argv)

    if not args.manifest.exists():
        try:
            shown = args.manifest.resolve().relative_to(ROOT)
        except ValueError:
            shown = Path(args.manifest.name)
        report = not_measured_report(
            f"No manifest at {shown}. Build one with ml.datasets.prepare_crops from labelled, photographed cards."
        )
    else:
        report = evaluate(mf.load(args.manifest), args.images, seed=args.seed)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    if report["status"] == NOT_MEASURED:
        print(f"{NOT_MEASURED}: {report['reason']}")
    else:
        print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
