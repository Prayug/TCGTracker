"""
Geometric centering v2 — measure borders on a warped canonical card.

Assumes outer edges of the image ARE the card edges (post-warp).
Detects art-frame transition with Lab + gradient fusion.

Every measurement carries an error bound built from two measured quantities:
how much the border width varies between independent scanlines, and how well
the card's cut edge was localised in the photo. When the bound is too wide,
when the print has no plain border, or when the cut edge was never observed,
centering is withheld instead of being given a cautious-looking number.
"""

from __future__ import annotations

from typing import Any

import cv2
import numpy as np


FRONT_CENTERING_BANDS: list[tuple[int, float]] = [
    (55, 10.0),
    (60, 9.0),
    (65, 8.0),
    (70, 7.0),
    (80, 6.0),
]

BACK_CENTERING_BANDS: list[tuple[int, float]] = [
    (75, 10.0),
    (90, 9.0),
]


def centering_ratio_to_subgrade(max_ratio_pct: int, is_front: bool = True) -> float:
    bands = FRONT_CENTERING_BANDS if is_front else BACK_CENTERING_BANDS
    for max_ok, grade in bands:
        if max_ratio_pct <= max_ok:
            return grade
    last_band = bands[-1]
    extra = (max_ratio_pct - last_band[0]) / 20.0
    return max(1.0, round(last_band[1] - extra, 1))


# Scores are bounded with +/- BOUND_K sigma on each border width.
BOUND_K = 2.0
# Withhold when the bound spans more than this many grade points.
MAX_SCORE_SPAN = 2.0
MIN_SCANLINE_FRACTION = 0.3
# A printed frame line must be backed by this share of scanlines to count.
MIN_LINE_SUPPORT = 0.55
# Card-relative search window for the printed border, in millimetres.
MIN_BORDER_MM = 0.8
MAX_BORDER_MM = 9.0
# Colour spread (Lab units) allowed across a border band for it to count as plain.
MAX_BORDER_SPREAD = 16.0
# Print-to-cut rotation searched, as pixels of drift per pixel along the side.
_SKEWS = np.linspace(-0.02, 0.02, 17)


def _side_strip(lab: np.ndarray, side: str, depth: int) -> np.ndarray:
    """Return the strip for one side as (along, depth, 3), depth 0 at the cut edge."""
    h, w = lab.shape[:2]
    if side == "left":
        return lab[int(h * 0.18) : int(h * 0.82), :depth]
    if side == "right":
        return lab[int(h * 0.18) : int(h * 0.82), w - depth :][:, ::-1]
    if side == "top":
        return np.transpose(lab[:depth, int(w * 0.18) : int(w * 0.82)], (1, 0, 2))
    return np.transpose(lab[h - depth :, int(w * 0.18) : int(w * 0.82)][::-1], (1, 0, 2))


def _mask_strip(mask: np.ndarray, side: str, depth: int) -> np.ndarray:
    h, w = mask.shape[:2]
    if side == "left":
        return mask[int(h * 0.18) : int(h * 0.82), :depth]
    if side == "right":
        return mask[int(h * 0.18) : int(h * 0.82), w - depth :][:, ::-1]
    if side == "top":
        return mask[:depth, int(w * 0.18) : int(w * 0.82)].T
    return mask[h - depth :, int(w * 0.18) : int(w * 0.82)][::-1].T


def _measure_side(lab: np.ndarray, side: str, exclude_mask: np.ndarray | None) -> dict[str, float]:
    """
    Find the printed frame line on one side.

    The frame is the nearest straight line to the cut edge that most scanlines
    agree on. Artwork has edges too, but they are not straight, parallel to
    the cut and present along most of the side, so they do not gather support.
    """
    h, w = lab.shape[:2]
    px_per_mm = (w / 63.0) if side in ("left", "right") else (h / 88.0)
    d_min = max(4, int(round(MIN_BORDER_MM * px_per_mm)))
    depth = int(min(round(MAX_BORDER_MM * px_per_mm) + 4, min(h, w) // 3))
    strip = _side_strip(lab, side, depth).astype(np.float32)
    n_along = strip.shape[0]
    usable = np.ones(n_along, dtype=bool)
    if exclude_mask is not None:
        usable = ~np.any(_mask_strip(exclude_mask, side, depth) > 0, axis=1)
    kept_fraction = float(usable.mean()) if n_along else 0.0
    if n_along < 20 or int(usable.sum()) < max(12, int(n_along * MIN_SCANLINE_FRACTION)):
        return {"width": 0.0, "sigma": float("inf"), "support": 0.0, "kept": kept_fraction, "skew": 0.0}

    # Average along the side only: this suppresses sensor noise and artwork
    # texture without softening the step in the depth direction.
    k = max(3, (n_along // 60) | 1)
    smooth = cv2.blur(strip, (1, k))
    grad = np.linalg.norm(smooth[:, 2:, :] - smooth[:, :-2, :], axis=2) / 2.0  # (along, depth-2), column j is depth j+1
    noise = float(np.median(grad[usable]))
    thr = max(5.0, 4.0 * noise + 2.0)
    strong = grad >= thr
    strong[~usable] = False

    t = np.arange(n_along, dtype=np.float32) - (n_along - 1) / 2.0
    cols = np.arange(grad.shape[1])
    n_usable = float(usable.sum())
    best: tuple[int, float, float] | None = None  # (column, skew, support)
    support_by_skew = []
    for skew in _SKEWS:
        shift = np.round(skew * t).astype(np.int64)
        src = cols[None, :] + shift[:, None]
        valid = (src >= 0) & (src < grad.shape[1])
        picked = np.where(valid, strong[np.arange(n_along)[:, None], np.clip(src, 0, grad.shape[1] - 1)], False)
        # Allow one pixel of wobble either way.
        wob = picked | np.roll(picked, 1, axis=1) | np.roll(picked, -1, axis=1)
        support_by_skew.append(wob.sum(axis=0) / n_usable)
    support = np.stack(support_by_skew)  # (skews, columns)
    column_best = support.max(axis=0)
    candidates = np.where((column_best >= MIN_LINE_SUPPORT) & (cols + 1 >= d_min))[0]
    if candidates.size == 0:
        return {"width": 0.0, "sigma": float("inf"), "support": float(column_best[cols + 1 >= d_min].max(initial=0.0)), "kept": kept_fraction, "skew": 0.0}
    # Nearest supported line to the cut edge, then the local support peak.
    first = int(candidates[0])
    run_end = first
    while run_end + 1 < grad.shape[1] and column_best[run_end + 1] >= MIN_LINE_SUPPORT and run_end - first < 6:
        run_end += 1
    col = first + int(np.argmax(column_best[first : run_end + 1]))
    skew = float(_SKEWS[int(np.argmax(support[:, col]))])

    # The band between the cut edge and the line must be a plain colour.
    # Artwork that happens to contain a straight line is not a border.
    # The first MIN_BORDER_MM is left out: that is where edge wear lives, and
    # worn stock must not turn a bordered card into a "borderless" one.
    if col - 1 - d_min >= 2:
        band = smooth[usable][:, d_min : col - 1, :]
        spread = float(np.median(np.linalg.norm(np.std(band, axis=1), axis=1))) if band.shape[1] >= 2 else 0.0
        if spread > MAX_BORDER_SPREAD:
            return {"width": 0.0, "sigma": float("inf"), "support": 0.0, "kept": kept_fraction, "skew": 0.0}

    # Per-scanline sub-pixel position near the line, then a robust line fit.
    centre = col + skew * t
    offsets = np.arange(-3, 4)
    idx = np.clip(np.round(centre)[:, None].astype(np.int64) + offsets[None, :], 0, grad.shape[1] - 1)
    window = grad[np.arange(n_along)[:, None], idx]
    peak_i = np.argmax(window, axis=1)
    peak = window[np.arange(n_along), peak_i]
    rows = usable & (peak >= thr)
    if int(rows.sum()) < 12:
        return {"width": 0.0, "sigma": float("inf"), "support": float(column_best[col]), "kept": kept_fraction, "skew": skew}
    left = window[np.arange(n_along), np.clip(peak_i - 1, 0, 6)]
    right = window[np.arange(n_along), np.clip(peak_i + 1, 0, 6)]
    denom = left - 2.0 * peak + right
    safe = np.where(np.abs(denom) > 1e-6, denom, 1.0)
    sub = np.clip(np.where(np.abs(denom) > 1e-6, 0.5 * (left - right) / safe, 0.0), -0.5, 0.5)
    pos = idx[np.arange(n_along), peak_i].astype(np.float32) + sub + 1.0  # +1: column j is depth j+1

    x, y = t[rows], pos[rows]
    # Theil-Sen on a thinned sample keeps this cheap on long sides.
    step = max(1, x.size // 120)
    xs, ys = x[::step], y[::step]
    i, j = np.triu_indices(xs.size, k=1)
    dx = xs[j] - xs[i]
    slope = float(np.median((ys[j] - ys[i])[dx != 0] / dx[dx != 0])) if np.any(dx != 0) else 0.0
    intercept = float(np.median(y - slope * x))
    resid = y - (slope * x + intercept)
    sigma = float(np.hypot(1.4826 * np.median(np.abs(resid - np.median(resid))), 0.5))
    return {
        "width": intercept,
        "sigma": sigma,
        "support": float(column_best[col]),
        "kept": kept_fraction,
        "skew": slope,
    }


def detect_borders_v2(card_bgr: np.ndarray, exclude_mask: np.ndarray | None = None) -> dict[str, Any]:
    """
    Measure left/right/top/bottom printed-border widths on a warped card image.

    `exclude_mask` (same size as the card, non-zero = unusable, for example a
    reflection) removes scanlines whose border zone it touches.
    """
    lab = cv2.cvtColor(card_bgr, cv2.COLOR_BGR2LAB)
    sides = {name: _measure_side(lab, name, exclude_mask) for name in ("left", "right", "top", "bottom")}
    found = {name: m["support"] >= MIN_LINE_SUPPORT and np.isfinite(m["sigma"]) for name, m in sides.items()}
    borders = {name: int(round(m["width"])) if found[name] else 0 for name, m in sides.items()}
    widths = {name: float(m["width"]) if found[name] else 0.0 for name, m in sides.items()}
    confidences = {name: float(np.clip(m["support"], 0.0, 1.0)) for name, m in sides.items()}
    sigmas = {name: float(m["sigma"]) if found[name] else float("inf") for name, m in sides.items()}
    kept = {name: float(m["kept"]) for name, m in sides.items()}
    mean_conf = float(np.mean(list(confidences.values())))
    mean_w = float(np.mean(list(widths.values())))
    # A side with no supported frame line means there is no plain border there.
    # Scanlines removed by the exclusion mask are a capture problem, not a layout.
    unblocked_missing = [name for name in sides if not found[name] and kept[name] >= MIN_SCANLINE_FRACTION]
    return {
        "borders": borders,
        "widths": widths,
        "confidences": confidences,
        "sigmas": sigmas,
        "keptFraction": kept,
        "skews": {name: float(m["skew"]) for name, m in sides.items()},
        "meanConfidence": round(mean_conf, 3),
        "isBorderless": bool(unblocked_missing),
        "missingSides": unblocked_missing,
        "meanWidth": round(mean_w, 1),
    }


def _ratio_interval(a: float, b: float, sa: float, sb: float) -> tuple[float, float, float]:
    """Larger-side share of a + b, in percent, with a +/- BOUND_K sigma interval."""
    share = a / (a + b + 1e-6) * 100.0
    a_lo, a_hi = max(0.5, a - BOUND_K * sa), a + BOUND_K * sa
    b_lo, b_hi = max(0.5, b - BOUND_K * sb), b + BOUND_K * sb
    lo_share = a_lo / (a_lo + b_hi) * 100.0
    hi_share = a_hi / (a_hi + b_lo) * 100.0

    def worst(p: float) -> float:
        return max(p, 100.0 - p)

    high = max(worst(lo_share), worst(hi_share))
    low = 50.0 if lo_share <= 50.0 <= hi_share else min(worst(lo_share), worst(hi_share))
    return worst(share), low, high


def analyze_centering_v2(
    card_bgr: np.ndarray,
    is_front: bool = True,
    *,
    outer_sigma_px: float | None = None,
    edge_observed: bool = True,
    exclude_mask: np.ndarray | None = None,
) -> dict[str, Any]:
    """
    Centering with an error bound, or an explicit withheld result.

    outer_sigma_px is the cut-edge localisation uncertainty in rectified
    pixels (None when unknown: a floor of one pixel is used). The returned
    dict keeps the fields older callers read and adds:

      status       "measured" | "withheld"
      reason       why it was withheld, else None
      scoreLow/High  bound on the score from the border-width uncertainty
      measurement  ratios with intervals, borders and sigmas in millimetres
    """
    from measurement import centering_mm, px_scale

    info = detect_borders_v2(card_bgr, exclude_mask=exclude_mask)
    borders = info["borders"]
    widths = info["widths"]
    left, right = float(widths["left"]), float(widths["right"])
    top, bottom = float(widths["top"]), float(widths["bottom"])

    outer = 1.0 if outer_sigma_px is None else max(0.5, float(outer_sigma_px))
    sig = {k: float(np.hypot(v, outer)) if np.isfinite(v) else float("inf") for k, v in info["sigmas"].items()}

    lr_max, lr_lo, lr_hi = _ratio_interval(left, right, sig["left"], sig["right"])
    tb_max, tb_lo, tb_hi = _ratio_interval(top, bottom, sig["top"], sig["bottom"])
    worst_max = max(lr_max, tb_max)
    worst_lo, worst_hi = max(lr_lo, tb_lo), max(lr_hi, tb_hi)

    score = centering_ratio_to_subgrade(int(round(worst_max)), is_front=is_front)
    score_high = centering_ratio_to_subgrade(int(round(worst_lo)), is_front=is_front)
    score_low = centering_ratio_to_subgrade(int(round(min(100.0, worst_hi))), is_front=is_front)
    confidence = float(info["meanConfidence"])
    layout = "back" if not is_front else "bordered"

    reason: str | None = None
    blocked = [k for k, v in info["keptFraction"].items() if v < MIN_SCANLINE_FRACTION]
    if not edge_observed:
        reason = "The cut edges of the card are not visible in the photo, so centering was not measured."
    elif blocked:
        reason = f"A reflection covers the {blocked[0]} border, so centering was not measured."
    elif info["isBorderless"]:
        layout = "borderless"
        reason = (
            "This print has no plain border to measure against, so centering was not scored. "
            "It needs a reference image of the same print."
        )
    elif score_high - score_low > MAX_SCORE_SPAN:
        reason = "The border widths vary too much between measurements to score centering."

    sx, sy = px_scale(card_bgr)
    mm = centering_mm(widths, card_bgr)
    sigma_mm = {
        "left": sig["left"] * sx,
        "right": sig["right"] * sx,
        "top": sig["top"] * sy,
        "bottom": sig["bottom"] * sy,
    }
    measurement = {
        "layout": layout,
        "leftRight": {"ratio": round(lr_max, 1), "low": round(lr_lo, 1), "high": round(lr_hi, 1)},
        "topBottom": {"ratio": round(tb_max, 1), "low": round(tb_lo, 1), "high": round(tb_hi, 1)},
        "bordersMm": {k: mm[f"{k}Mm"] for k in ("left", "right", "top", "bottom")},
        "sigmaMm": {k: (round(v, 3) if np.isfinite(v) else None) for k, v in sigma_mm.items()},
        "boundSigmas": BOUND_K,
    }

    withheld = reason is not None
    details = (
        f"L/R {mm['leftRight']}, T/B {mm['topBottom']} "
        f"({mm['leftMm']:.2f} / {mm['rightMm']:.2f} mm, "
        f"{mm['topMm']:.2f} / {mm['bottomMm']:.2f} mm)"
    )
    if withheld:
        details = reason or details

    return {
        "score": None if withheld else float(score),
        "scoreLow": None if withheld else float(score_low),
        "scoreHigh": None if withheld else float(score_high),
        "status": "withheld" if withheld else "measured",
        "reason": reason,
        "measurement": measurement,
        "details": details,
        "defects": [],
        "deviations": {
            "leftRight": round(lr_max, 1),
            "topBottom": round(tb_max, 1),
            "borders": borders,
            "mm": mm,
            "confidence": round(confidence, 3),
            "lowConfidence": withheld,
            "isBorderless": bool(info["isBorderless"]),
            "layout": layout,
        },
        "confidence": confidence,
        "lowConfidence": withheld,
    }
