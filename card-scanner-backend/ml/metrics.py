"""
Metrics for a grade estimate against a grading-company grade.

Plain lists in, plain numbers out, so every figure can be checked by hand. A
metric that the data cannot support comes back as None; the report prints that
as "not measured". Nothing here is ever filled in with a default.

Whole grades: a grading company that issues whole grades gives a 9.5-quality
card a 9, so an estimate is turned into a whole grade by rounding down. An
estimate of 9.5 is never counted as a predicted gem.
"""

from __future__ import annotations

import math
from typing import Any, Sequence

GRADES = tuple(range(1, 11))
GEM = 10
SELECTIVE_FRACTIONS = (0.25, 0.5, 0.75, 1.0)


def whole_grade(score: float) -> int:
    """The whole grade an estimate stands for: rounded down, inside 1..10."""
    return int(min(GRADES[-1], max(GRADES[0], math.floor(float(score) + 1e-9))))


def _check(pred: Sequence[float], true: Sequence[float]) -> None:
    if len(pred) != len(true):
        raise ValueError("predictions and labels differ in length")


def quadratic_weighted_kappa(pred: Sequence[int], true: Sequence[int]) -> float | None:
    """Agreement on whole grades, penalising a miss by the square of its distance.

    None when it is undefined: no rows, or both sides sit in one single grade.
    """
    _check(pred, true)
    n = len(true)
    if n == 0:
        return None
    k = len(GRADES)
    observed = [[0.0] * k for _ in range(k)]
    hist_true = [0.0] * k
    hist_pred = [0.0] * k
    for p, t in zip(pred, true):
        i, j = whole_grade(t) - 1, whole_grade(p) - 1
        observed[i][j] += 1.0
        hist_true[i] += 1.0
        hist_pred[j] += 1.0
    disagreement = 0.0
    expected = 0.0
    for i in range(k):
        for j in range(k):
            weight = ((i - j) ** 2) / float((k - 1) ** 2)
            disagreement += weight * observed[i][j]
            expected += weight * hist_true[i] * hist_pred[j] / n
    if expected == 0.0:
        return None
    return round(1.0 - disagreement / expected, 4)


def grade_metrics(pred: Sequence[float], true: Sequence[float]) -> dict[str, Any]:
    """Exact and within-one agreement, error, kappa, the 9-versus-10 table and the false gem rate."""
    _check(pred, true)
    n = len(true)
    if n == 0:
        return {
            "n": 0, "exact": None, "withinOne": None, "mae": None, "bias": None, "weightedKappa": None,
            "nineVsTen": {"true9pred9": 0, "true9pred10": 0, "true10pred9": 0, "true10pred10": 0},
            "predictedGems": 0, "falseGems": 0, "falseGemRate": None, "trueGems": 0, "gemRecall": None,
        }
    pred_whole = [whole_grade(p) for p in pred]
    true_whole = [whole_grade(t) for t in true]
    exact = sum(1 for p, t in zip(pred_whole, true_whole) if p == t)
    within_one = sum(1 for p, t in zip(pred_whole, true_whole) if abs(p - t) <= 1)
    errors = [float(p) - float(t) for p, t in zip(pred, true)]
    table = {"true9pred9": 0, "true9pred10": 0, "true10pred9": 0, "true10pred10": 0}
    for p, t in zip(pred_whole, true_whole):
        if t in (9, 10) and p in (9, 10):
            table[f"true{t}pred{p}"] += 1
    predicted_gems = sum(1 for p in pred_whole if p == GEM)
    false_gems = sum(1 for p, t in zip(pred_whole, true_whole) if p == GEM and t != GEM)
    true_gems = sum(1 for t in true_whole if t == GEM)
    found_gems = sum(1 for p, t in zip(pred_whole, true_whole) if p == GEM and t == GEM)
    return {
        "n": n,
        "exact": round(exact / n, 4),
        "withinOne": round(within_one / n, 4),
        "mae": round(sum(abs(e) for e in errors) / n, 4),
        "bias": round(sum(errors) / n, 4),
        "weightedKappa": quadratic_weighted_kappa(pred_whole, true_whole),
        "nineVsTen": table,
        "predictedGems": predicted_gems,
        "falseGems": false_gems,
        # Of the cards called a 10, the share that were not. None when no 10 was called.
        "falseGemRate": round(false_gems / predicted_gems, 4) if predicted_gems else None,
        "trueGems": true_gems,
        "gemRecall": round(found_gems / true_gems, 4) if true_gems else None,
    }


def interval_metrics(low: Sequence[float], high: Sequence[float], true: Sequence[float]) -> dict[str, Any]:
    """How often the stated range held the real grade, and how wide the range was."""
    if not (len(low) == len(high) == len(true)):
        raise ValueError("interval bounds and labels differ in length")
    n = len(true)
    if n == 0:
        return {"n": 0, "coverage": None, "meanWidth": None, "medianWidth": None}
    if any(float(hi) < float(lo) for lo, hi in zip(low, high)):
        raise ValueError("an interval has its high bound below its low bound")
    widths = sorted(float(hi) - float(lo) for lo, hi in zip(low, high))
    covered = sum(1 for lo, hi, t in zip(low, high, true) if float(lo) <= float(t) <= float(hi))
    return {
        "n": n,
        "coverage": round(covered / n, 4),
        "meanWidth": round(sum(widths) / n, 4),
        "medianWidth": round(_quantile(widths, 0.5), 4),
    }


def selective_risk(
    pred: Sequence[float], true: Sequence[float], uncertainty: Sequence[float]
) -> list[dict[str, Any]]:
    """Error when only the most certain share of cards is graded.

    Cards are ordered by ascending uncertainty (for example interval width).
    If the uncertainty means anything, the error grows as more cards are kept.
    """
    _check(pred, true)
    if len(uncertainty) != len(true):
        raise ValueError("uncertainties and labels differ in length")
    n = len(true)
    if n == 0:
        return []
    order = sorted(range(n), key=lambda i: (float(uncertainty[i]), i))
    out: list[dict[str, Any]] = []
    for fraction in SELECTIVE_FRACTIONS:
        kept = order[: max(1, math.ceil(fraction * n - 1e-9))]
        mae = sum(abs(float(pred[i]) - float(true[i])) for i in kept) / len(kept)
        out.append({"fractionGraded": fraction, "n": len(kept), "mae": round(mae, 4)})
    return out


def repeatability(captures: dict[str, Sequence[float]]) -> dict[str, Any]:
    """Spread of the estimate across repeated captures of the same card.

    `captures` maps a specimen to its estimates under different light or
    devices. A specimen with a single capture says nothing and is not counted.
    """
    spreads: list[float] = []
    same_whole = 0
    for scores in captures.values():
        values = [float(s) for s in scores]
        if len(values) < 2:
            continue
        spreads.append(max(values) - min(values))
        same_whole += int(len({whole_grade(v) for v in values}) == 1)
    if not spreads:
        return {"specimens": 0, "meanSpread": None, "maxSpread": None, "sameWholeGrade": None}
    return {
        "specimens": len(spreads),
        "meanSpread": round(sum(spreads) / len(spreads), 4),
        "maxSpread": round(max(spreads), 4),
        "sameWholeGrade": round(same_whole / len(spreads), 4),
    }


def _quantile(ordered: Sequence[float], q: float) -> float:
    """Linear-interpolation quantile of an already sorted list."""
    if not ordered:
        raise ValueError("no values")
    position = q * (len(ordered) - 1)
    lower = int(math.floor(position))
    upper = min(len(ordered) - 1, lower + 1)
    return float(ordered[lower]) + (float(ordered[upper]) - float(ordered[lower])) * (position - lower)


def latency_summary(durations_ms: Sequence[float]) -> dict[str, Any]:
    """Median and 95th percentile of request times, with the count they rest on."""
    values = sorted(float(v) for v in durations_ms)
    if not values:
        return {"n": 0, "medianMs": None, "p95Ms": None}
    return {"n": len(values), "medianMs": round(_quantile(values, 0.5), 1), "p95Ms": round(_quantile(values, 0.95), 1)}
