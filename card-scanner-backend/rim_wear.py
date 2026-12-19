"""Wear along the cut edge, measured as a length in millimetres.

Corner and edge wear exposes the pale paper core at the rim of the card. This
module compares a thin band just inside the cut with a second band a little
further in, on the same printed border, bin by bin around the outline. A bin is
worn when the rim is clearly paler and less saturated than the border beside
it. The answer is a length of worn rim per corner and per edge.

What keeps it from inventing wear:

- The comparison is local and relative, so border colour, exposure and a
  lighting gradient cancel out.
- A guard strip next to the cut is never read. Its width grows with the
  localisation uncertainty and the blur of the cut edge, so the table showing
  through a soft edge is not read as whitening. When the guard would be wider
  than the wear it protects against, the measurement is refused.
- Sampling follows a rounded outline at least as tight as a real corner, so
  the table outside a rounded corner is never sampled.
- Both bands must lie on the plain printed border. A border that is too thin
  on a side makes that side unmeasurable rather than guessed.

Wear thinner than the guard, and nicks shorter than MIN_RUN_BINS bins, are not
seen. The scores derived from lengths are a stated heuristic with no held-out
calibration.
"""

from __future__ import annotations

from typing import Any

import cv2
import numpy as np

CARD_W_MM, CARD_H_MM = 63.0, 88.0
CORNER_RADIUS_MM = 3.5
BAND_MM = 0.45
GAP_MM = 0.4
REF_MM = 0.7
BIN_MM = 0.5
MIN_GUARD_MM = 0.25
MAX_GUARD_MM = 0.9
MIN_RUN_BINS = 2
MIN_BIN_PIXELS = 8
CORNER_STRAIGHT_MM = 2.5  # straight rim on each side of the arc that counts as the corner
MIN_DELTA_L = 18.0  # OpenCV L units (0..255); about 7 L*
PALE_CHROMA = 12.0
SIDES = ("top", "right", "bottom", "left")
CORNERS = ("top-left", "top-right", "bottom-right", "bottom-left")


def guard_mm(sigma_mm: float | None, blur_mm: float | None) -> float:
    """Width of the unread strip beside the cut."""
    sigma = 0.1 if sigma_mm is None else float(sigma_mm)
    blur = 0.2 if blur_mm is None else float(blur_mm)
    # `blur` is the 10-90 % width of the cut edge. Three quarters of it past the
    # cut, under 3 % of the card-to-table contrast is left.
    return max(MIN_GUARD_MM, 2.5 * sigma + 0.75 * blur)


def _layout(h: int, w: int) -> dict[str, np.ndarray]:
    """Per-pixel distance inside the rounded outline and perimeter segment/bin ids."""
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    u = (xs + 0.5) * (CARD_W_MM / w)
    v = (ys + 0.5) * (CARD_H_MM / h)
    r = CORNER_RADIUS_MM
    cx, cy = CARD_W_MM / 2.0, CARD_H_MM / 2.0
    qx = np.abs(u - cx) - (cx - r)
    qy = np.abs(v - cy) - (cy - r)
    outside = np.hypot(np.maximum(qx, 0.0), np.maximum(qy, 0.0)) + np.minimum(np.maximum(qx, qy), 0.0) - r
    depth = -outside  # millimetres inside the outline

    in_arc = (qx > 0) & (qy > 0)
    left, top = u < cx, v < cy
    # Segment ids clockwise from the top edge: top, tr arc, right, br arc, bottom, bl arc, left, tl arc.
    seg = np.zeros((h, w), dtype=np.int32)
    pos = np.zeros((h, w), dtype=np.float32)
    theta = np.arctan2(np.maximum(qy, 1e-6), np.maximum(qx, 1e-6))  # 0 at the side, pi/2 at top/bottom
    horizontal = ~in_arc & (qy > qx)  # nearer a top or bottom edge
    vertical = ~in_arc & ~horizontal

    seg[horizontal & top] = 0
    pos[horizontal & top] = (u - r)[horizontal & top]
    seg[horizontal & ~top] = 4
    pos[horizontal & ~top] = (CARD_W_MM - r - u)[horizontal & ~top]
    seg[vertical & ~left] = 2
    pos[vertical & ~left] = (v - r)[vertical & ~left]
    seg[vertical & left] = 6
    pos[vertical & left] = (CARD_H_MM - r - v)[vertical & left]
    arc = r * theta
    quarter = r * np.pi / 2.0
    m = in_arc & top & ~left  # top-right: runs from the top edge down to the right edge
    seg[m], pos[m] = 1, (quarter - arc)[m]
    m = in_arc & ~top & ~left  # bottom-right: right edge to bottom edge
    seg[m], pos[m] = 3, arc[m]
    m = in_arc & ~top & left  # bottom-left: bottom edge to left edge
    seg[m], pos[m] = 5, (quarter - arc)[m]
    m = in_arc & top & left  # top-left: left edge to top edge
    seg[m], pos[m] = 7, arc[m]
    return {"depth": depth, "seg": seg, "pos": np.maximum(pos, 0.0), "u": u, "v": v}


_SEG_LENGTH = [
    CARD_W_MM - 2 * CORNER_RADIUS_MM, CORNER_RADIUS_MM * np.pi / 2.0,
    CARD_H_MM - 2 * CORNER_RADIUS_MM, CORNER_RADIUS_MM * np.pi / 2.0,
    CARD_W_MM - 2 * CORNER_RADIUS_MM, CORNER_RADIUS_MM * np.pi / 2.0,
    CARD_H_MM - 2 * CORNER_RADIUS_MM, CORNER_RADIUS_MM * np.pi / 2.0,
]
_SEG_BINS = [max(1, int(np.ceil(length / BIN_MM))) for length in _SEG_LENGTH]
_SEG_START = np.concatenate([[0], np.cumsum(_SEG_BINS)[:-1]]).astype(int)
_TOTAL_BINS = int(sum(_SEG_BINS))
_SIDE_OF_SEG = {0: "top", 2: "right", 4: "bottom", 6: "left"}
_CORNER_OF_SEG = {1: "top-right", 3: "bottom-right", 5: "bottom-left", 7: "top-left"}


def _zone_of_bin(index: int) -> tuple[str, str]:
    """('corner' | 'edge', name) for a perimeter bin."""
    seg = int(np.searchsorted(_SEG_START, index, side="right") - 1)
    if seg in _CORNER_OF_SEG:
        return "corner", _CORNER_OF_SEG[seg]
    offset_mm = (index - _SEG_START[seg] + 0.5) * BIN_MM
    if offset_mm < CORNER_STRAIGHT_MM:
        return "corner", _CORNER_OF_SEG[(seg - 1) % 8]
    if offset_mm > _SEG_LENGTH[seg] - CORNER_STRAIGHT_MM:
        return "corner", _CORNER_OF_SEG[(seg + 1) % 8]
    return "edge", _SIDE_OF_SEG[seg]


def measure_rim(
    card_bgr: np.ndarray,
    *,
    borders_mm: dict[str, float] | None,
    sigma_mm: float | None,
    blur_mm: float | None,
    exclude_mask: np.ndarray | None = None,
) -> dict[str, Any]:
    """Measure pale rim wear on a rectified card. See the module docstring."""
    guard = guard_mm(sigma_mm, blur_mm)
    base = {"guardMm": round(guard, 3), "binMm": BIN_MM, "minRunMm": MIN_RUN_BINS * BIN_MM}
    if guard > MAX_GUARD_MM:
        return {
            **base, "measurable": False,
            "reason": "The cut edge is too soft in the photo to tell edge wear from the background.",
        }
    if not borders_mm:
        return {**base, "measurable": False, "reason": "The printed border was not measured, so the rim has nothing to be compared with."}
    need = guard + BAND_MM + GAP_MM + REF_MM + 0.2
    thin = [side for side in SIDES if float(borders_mm.get(side) or 0.0) < need]
    if thin:
        return {
            **base, "measurable": False,
            "reason": f"The printed border on the {thin[0]} is too thin to compare the rim against.",
        }

    h, w = card_bgr.shape[:2]
    layout = _layout(h, w)
    depth, seg, pos = layout["depth"], layout["seg"], layout["pos"]
    bins = (_SEG_START[seg] + np.minimum((pos / BIN_MM).astype(np.int32), np.asarray(_SEG_BINS)[seg] - 1)).astype(np.int32)

    lab = cv2.cvtColor(card_bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    usable = np.ones((h, w), dtype=bool) if exclude_mask is None else (exclude_mask == 0)
    outer = usable & (depth >= guard) & (depth < guard + BAND_MM)
    inner_start = guard + BAND_MM + GAP_MM
    ref = usable & (depth >= inner_start) & (depth < inner_start + REF_MM)

    def stats(mask: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        idx = bins[mask]
        count = np.bincount(idx, minlength=_TOTAL_BINS).astype(np.float32)
        safe = np.maximum(count, 1.0)
        mean = [np.bincount(idx, weights=lab[:, :, c][mask], minlength=_TOTAL_BINS) / safe for c in range(3)]
        chroma = np.hypot(mean[1] - 128.0, mean[2] - 128.0)
        return count, mean[0], chroma

    n_out, l_out, c_out = stats(outer)
    n_ref, l_ref, c_ref = stats(ref)
    valid = (n_out >= MIN_BIN_PIXELS) & (n_ref >= MIN_BIN_PIXELS)
    delta = l_out - l_ref
    paler = delta >= MIN_DELTA_L
    washed = (c_out <= PALE_CHROMA) | (c_out <= 0.75 * c_ref)
    flagged = valid & paler & washed

    # Keep runs of at least MIN_RUN_BINS neighbouring bins, around the closed outline.
    keep = np.zeros(_TOTAL_BINS, dtype=bool)
    if flagged.all():
        keep[:] = True
    elif flagged.any():
        start = int(np.argmin(flagged))  # begin at a gap so no run wraps
        order = (np.arange(_TOTAL_BINS) + start) % _TOTAL_BINS
        run: list[int] = []
        for i in list(order) + [-1]:
            if i >= 0 and flagged[i]:
                run.append(int(i))
                continue
            if len(run) >= MIN_RUN_BINS:
                keep[run] = True
            run = []

    corners = {name: {"wearMm": 0.0, "bins": 0} for name in CORNERS}
    edges = {name: {"wearMm": 0.0, "bins": 0} for name in SIDES}
    zones: dict[tuple[str, str], list[int]] = {}
    for i in range(_TOTAL_BINS):
        kind, name = _zone_of_bin(i)
        target = corners if kind == "corner" else edges
        target[name]["bins"] += 1
        if keep[i]:
            target[name]["wearMm"] += BIN_MM
            zones.setdefault((kind, name), []).append(i)
    for target in (corners, edges):
        for item in target.values():
            item["zoneMm"] = round(item.pop("bins") * BIN_MM, 1)
            item["wearMm"] = round(item["wearMm"], 1)

    segments = []
    for (kind, name), members in sorted(zones.items()):
        mask = outer & np.isin(bins, members)
        ys, xs = np.nonzero(mask)
        if xs.size == 0:
            continue
        pad = 6
        x0, x1 = max(0, int(xs.min()) - pad), min(w, int(xs.max()) + pad + 1)
        y0, y1 = 0 if ys.min() < h * 0.02 else max(0, int(ys.min()) - pad), min(h, int(ys.max()) + pad + 1)
        # Include the cut itself so the crop shows the edge, not just the band.
        if x0 < w * 0.05:
            x0 = 0
        if x1 > w * 0.95:
            x1 = w
        if y0 < h * 0.05:
            y0 = 0
        if y1 > h * 0.95:
            y1 = h
        segments.append(
            {
                "zone": kind,
                "name": name,
                "lengthMm": round(len(members) * BIN_MM, 1),
                "contrast": round(float(np.mean(delta[members])), 1),
                "box": {"x": x0 / w, "y": y0 / h, "width": (x1 - x0) / w, "height": (y1 - y0) / h},
            }
        )

    covered = float(valid.mean())
    return {
        **base,
        "measurable": covered >= 0.9,
        "reason": None if covered >= 0.9 else "Too little of the rim could be read to score edge wear.",
        "coverage": round(covered, 3),
        "corners": corners,
        "edges": edges,
        "segments": segments,
    }


def background_lab(photo_bgr: np.ndarray, corners: np.ndarray) -> tuple[float, float] | None:
    """Median (L, chroma) of the surface just outside the card outline, or None when the card touches the frame."""
    quad = np.asarray(corners, dtype=np.float32)
    centre = quad.mean(axis=0)
    grown = centre + (quad - centre) * 1.05
    h, w = photo_bgr.shape[:2]
    size = (252, 352)
    target = np.array([[0, 0], [size[0] - 1, 0], [size[0] - 1, size[1] - 1], [0, size[1] - 1]], dtype=np.float32)
    patch = cv2.warpPerspective(photo_bgr, cv2.getPerspectiveTransform(grown, target), size, flags=cv2.INTER_AREA)
    inside = cv2.warpPerspective(np.full((h, w), 255, dtype=np.uint8), cv2.getPerspectiveTransform(grown, target), size)
    ring = np.zeros((size[1], size[0]), dtype=bool)
    t = max(2, int(round(size[0] * 0.012)))
    ring[:t, :] = ring[-t:, :] = True
    ring[:, :t] = ring[:, -t:] = True
    ring &= inside > 250  # only pixels that exist in the photo
    if ring.mean() < 0.02:
        return None
    lab = cv2.cvtColor(patch, cv2.COLOR_BGR2LAB).astype(np.float32)[ring]
    return float(np.median(lab[:, 0])), float(np.median(np.hypot(lab[:, 1] - 128.0, lab[:, 2] - 128.0)))


def background_hides_whitening(photo_bgr: np.ndarray, corners: np.ndarray) -> bool:
    """True when the card lies on a pale, colourless surface: exposed paper at the rim looks the same as the table."""
    measured = background_lab(photo_bgr, corners)
    return measured is not None and measured[0] >= 185.0 and measured[1] <= 22.0


# Heuristic mapping from worn length to a 1..10 score. Not calibrated: no
# held-out graded cards exist to fit it against (see CURRENT_STATUS.md).
_CORNER_STEPS = ((0.0, 10.0), (2.0, 9.0), (4.0, 8.0), (7.0, 7.0), (float("inf"), 6.0))
_EDGE_STEPS = ((0.0, 10.0), (2.0, 9.5), (5.0, 9.0), (12.0, 8.0), (25.0, 7.0), (45.0, 6.0), (float("inf"), 5.0))


def _step(length_mm: float, steps: tuple[tuple[float, float], ...]) -> float:
    for limit, score in steps:
        if length_mm <= limit:
            return score
    return steps[-1][1]


def severity_for(length_mm: float) -> str:
    return "light" if length_mm <= 2.0 else "moderate" if length_mm <= 6.0 else "heavy"


def scores(rim: dict[str, Any]) -> dict[str, Any]:
    """Corner and edge scores from worn lengths. The worst corner or edge weighs most."""
    per_corner = {name: _step(item["wearMm"], _CORNER_STEPS) for name, item in rim["corners"].items()}
    per_edge = {name: _step(item["wearMm"], _EDGE_STEPS) for name, item in rim["edges"].items()}
    corner = 0.35 * float(np.mean(list(per_corner.values()))) + 0.65 * min(per_corner.values())
    edge = 0.4 * float(np.mean(list(per_edge.values()))) + 0.6 * min(per_edge.values())
    return {
        "corners": round(corner, 1),
        "edges": round(edge, 1),
        "perCorner": per_corner,
        "perEdge": per_edge,
    }
