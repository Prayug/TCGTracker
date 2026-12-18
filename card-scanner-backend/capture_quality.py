"""Capture checks that end in one specific, located correction.

Each check answers a single question about the photo (is the whole card in
frame, is it sharp, is light bouncing off it, ...) and, when it fails, points
at the part of the photo that needs fixing. The collector is shown exactly one
correction: the first failing check in priority order.

A check that could not run reports `unknown`. It never reports `pass`.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import cv2
import numpy as np

from card_geometry import (
    CANONICAL_H,
    CANONICAL_W,
    CARD_ASPECT,
    Localization,
    localize_card,
    outer_rim,
    rectified_to_source,
    rectify,
)
from quality_gate import _block_luma_std, classify_finish

# Pixels across a millimetre of card. Below the floor, a 0.2 mm corner nick is
# about one pixel and cannot be told from noise.
MIN_PX_PER_MM = 5.0
WARN_PX_PER_MM = 8.0
SLAB_ASPECT_MAX = 0.655  # graded slabs are much taller than a card (about 0.59)
TOPLOADER_ASPECT_MIN = 0.74  # 3 x 4 inch top loaders are squarer (about 0.75)
TOPLOADER_ASPECT_MAX = 0.78
# The outline's shape only says something about a holder when the phone was
# held flat: tilt foreshortens one side and shifts the ratio by itself.
MAX_KEYSTONE_FOR_ASPECT = 0.03
# Width of the card's own cut edge in the photo, in millimetres of card.
BLUR_FAIL_MM = 0.5
BLUR_WARN_MM = 0.3
BLOCKING = {
    "no_card",
    "framing_clipped",
    "framing_too_small",
    "corner_hidden",
    "resolution",
    "blur",
    "darkness",
    "overexposed",
    "low_contrast",
    "slab",
    "toploader",
}


@dataclass
class Check:
    id: str
    status: str  # pass | warn | fail | unknown
    message: str
    value: float | None = None
    region: dict[str, float] | None = None  # original-photo fractions
    code: str | None = None  # correction code when this check fails or warns
    fix: str | None = None  # what to do about it

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "status": self.status,
            "message": self.message,
            "value": None if self.value is None else round(float(self.value), 4),
            "region": self.region,
        }


@dataclass
class CaptureQuality:
    side: str
    ok: bool
    checks: list[Check]
    correction: dict[str, Any] | None
    localization: Localization
    width: int
    height: int
    surface_usable: bool
    surface_reason: str | None
    glare_boxes_rectified: list[dict[str, float]] = field(default_factory=list)
    glare_coverage: float = 0.0
    finish: str = "unknown"
    rectified_raw: np.ndarray | None = None

    @property
    def blocking(self) -> bool:
        return bool(self.correction and self.correction.get("blocking"))

    def to_dict(self) -> dict[str, Any]:
        loc = self.localization
        return {
            "ok": self.ok,
            "side": self.side,
            "checks": [c.to_dict() for c in self.checks],
            "correction": self.correction,
            "localization": loc.to_dict(self.width, self.height),
            "resolution": {
                "pxPerMm": None if not loc.px_per_mm else round(float(loc.px_per_mm), 2),
                "cardShortSidePx": None if not loc.px_per_mm else int(round(loc.px_per_mm * 63.0)),
            },
            "surfaceUsable": self.surface_usable,
            "surfaceReason": self.surface_reason,
            "finishHint": self.finish,
            "originalSize": [self.width, self.height],
            "rectifiedSize": [CANONICAL_W, CANONICAL_H] if self.rectified_raw is not None else None,
        }


def describe_location(box: dict[str, float]) -> str:
    """Name where a box sits on the card in the words a collector would use."""
    cx = box["x"] + box["width"] / 2.0
    cy = box["y"] + box["height"] / 2.0
    if box["width"] * box["height"] >= 0.45:
        return "most of the card"
    horiz = "left" if cx < 0.36 else "right" if cx > 0.64 else "middle"
    vert = "upper" if cy < 0.36 else "lower" if cy > 0.64 else "middle"
    if horiz == "middle" and vert == "middle":
        return "the middle of the card"
    if horiz == "middle":
        return "the top edge" if vert == "upper" else "the bottom edge"
    if vert == "middle":
        return f"the {horiz} edge"
    return f"the {vert} {horiz} corner"


def _clip_box(x0: float, y0: float, x1: float, y1: float) -> dict[str, float]:
    x0, y0 = float(np.clip(x0, 0, 1)), float(np.clip(y0, 0, 1))
    x1, y1 = float(np.clip(x1, 0, 1)), float(np.clip(y1, 0, 1))
    return {
        "x": round(x0, 4),
        "y": round(y0, 4),
        "width": round(max(0.0, x1 - x0), 4),
        "height": round(max(0.0, y1 - y0), 4),
    }


def _rect_box_to_original(box: dict[str, float], matrix: np.ndarray, width: int, height: int) -> dict[str, float]:
    """Map a rectified-space box to the bounding box of its outline in the photo."""
    pts = np.array(
        [
            [box["x"] * CANONICAL_W, box["y"] * CANONICAL_H],
            [(box["x"] + box["width"]) * CANONICAL_W, box["y"] * CANONICAL_H],
            [(box["x"] + box["width"]) * CANONICAL_W, (box["y"] + box["height"]) * CANONICAL_H],
            [box["x"] * CANONICAL_W, (box["y"] + box["height"]) * CANONICAL_H],
        ],
        dtype=np.float32,
    ).reshape(-1, 1, 2)
    mapped = cv2.perspectiveTransform(pts, matrix).reshape(-1, 2)
    return _clip_box(
        mapped[:, 0].min() / width,
        mapped[:, 1].min() / height,
        mapped[:, 0].max() / width,
        mapped[:, 1].max() / height,
    )


def _card_outline_box(loc: Localization, width: int, height: int) -> dict[str, float] | None:
    if loc.corners is None:
        return None
    xs, ys = loc.corners[:, 0], loc.corners[:, 1]
    return _clip_box(xs.min() / width, ys.min() / height, xs.max() / width, ys.max() / height)


def glare_regions(card_bgr: np.ndarray, min_fraction: float = 0.004) -> tuple[list[dict[str, float]], float, np.ndarray]:
    """Clipped highlights on a rectified card.

    Returns (boxes largest first, covered fraction, mask). Only fully clipped
    pixels count as reflection: bright printed white (a white border, a text
    box, real edge whitening) is rarely driven to the sensor limit, so it is
    not mistaken for glare and glare is not mistaken for whitening.
    """
    h, w = card_bgr.shape[:2]
    clipped = (card_bgr.min(axis=2) >= 250).astype(np.uint8)
    clipped = cv2.morphologyEx(clipped, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
    count, labels, stats, _ = cv2.connectedComponentsWithStats(clipped, connectivity=8)
    boxes: list[tuple[int, dict[str, float]]] = []
    mask = np.zeros((h, w), dtype=np.uint8)
    for i in range(1, count):
        area = int(stats[i, cv2.CC_STAT_AREA])
        if area < min_fraction * h * w:
            continue
        x, y, bw, bh = (int(stats[i, k]) for k in (cv2.CC_STAT_LEFT, cv2.CC_STAT_TOP, cv2.CC_STAT_WIDTH, cv2.CC_STAT_HEIGHT))
        # A long thin clipped strip hugging one edge is the white of the card
        # stock, not a reflection.
        hugging = x <= 2 or y <= 2 or x + bw >= w - 2 or y + bh >= h - 2
        if hugging and min(bw, bh) <= 0.03 * min(w, h):
            continue
        # A frame-shaped component that spans the card is a washed-out light
        # border, not a highlight.
        if bw >= 0.9 * w and bh >= 0.9 * h and area < 0.5 * bw * bh:
            continue
        mask[labels == i] = 255
        boxes.append((area, _clip_box(x / w, y / h, (x + bw) / w, (y + bh) / h)))
    boxes.sort(key=lambda item: -item[0])
    covered = float(np.mean(mask > 0))
    # Pad the mask: the halo around a clipped highlight is not trustworthy either.
    pad = max(5, int(min(h, w) * 0.012)) | 1
    mask = cv2.dilate(mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (pad, pad)))
    return [b for _, b in boxes], covered, mask


def _shadow_region(card_bgr: np.ndarray) -> tuple[dict[str, float] | None, float]:
    """A large region much darker than the rest of the card, by low-frequency luma."""
    gray = cv2.cvtColor(card_bgr, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape
    k = max(31, (min(h, w) // 6) | 1)
    low = cv2.GaussianBlur(gray, (k, k), 0).astype(np.float32)
    median = float(np.median(low))
    if median < 30:
        return None, 0.0
    dark = (low < median * 0.45).astype(np.uint8)
    dark = cv2.morphologyEx(dark, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (15, 15)))
    count, _, stats, _ = cv2.connectedComponentsWithStats(dark, connectivity=8)
    best: tuple[int, dict[str, float]] | None = None
    for i in range(1, count):
        area = int(stats[i, cv2.CC_STAT_AREA])
        if best is None or area > best[0]:
            x, y, bw, bh = (int(stats[i, j]) for j in (cv2.CC_STAT_LEFT, cv2.CC_STAT_TOP, cv2.CC_STAT_WIDTH, cv2.CC_STAT_HEIGHT))
            best = (area, _clip_box(x / w, y / h, (x + bw) / w, (y + bh) / h))
    if best is None:
        return None, 0.0
    return best[1], best[0] / float(h * w)


def _side_label(side: str) -> str:
    return "back" if side == "back" else "front"


def assess_capture(
    bgr: np.ndarray,
    side: str = "front",
    localization: Localization | None = None,
) -> CaptureQuality:
    """Run every capture check on one photo and pick the single correction."""
    side = _side_label(side)
    height, width = bgr.shape[:2]
    full = {"x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0}
    checks: list[Check] = []

    gray_full = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    small = gray_full
    if max(height, width) > 640:
        s = 640 / max(height, width)
        small = cv2.resize(gray_full, (int(width * s), int(height * s)), interpolation=cv2.INTER_AREA)
    mean_luma = float(np.mean(small))
    contrast = float(np.std(small))

    loc = localization if localization is not None else localize_card(bgr)
    outline = _card_outline_box(loc, width, height) if loc.found else None

    # ── Exposure, judged on the whole photo so it works even with no card found ──
    if mean_luma < 35.0:
        checks.append(Check("darkness", "fail", "The photo is too dark to see wear.", mean_luma, outline or full,
                            "darkness", f"Add light and retake the {side}."))
    elif mean_luma < 60.0:
        checks.append(Check("darkness", "warn", "The photo is dim. Faint wear may be missed.", mean_luma, outline or full,
                            "darkness", f"Add light and retake the {side}."))
    else:
        checks.append(Check("darkness", "pass", "There is enough light.", mean_luma))
    if mean_luma > 245.0:
        checks.append(Check("exposure", "fail", "The photo is washed out.", mean_luma, outline or full,
                            "overexposed", f"Move away from the light and retake the {side}."))
    elif contrast < 14.0 and not loc.found:
        checks.append(Check("exposure", "fail", "The card does not stand out from what it is lying on.", contrast, full,
                            "low_contrast", f"Put the card on a plain surface of a different colour and retake the {side}."))
    else:
        checks.append(Check("exposure", "pass", "Exposure is usable.", mean_luma))

    # ── Framing ──
    if not loc.found or loc.corners is None:
        checks.append(Check("framing", "fail", "No card outline was found in the photo.", None, full,
                            "no_card", f"Lay the card flat on a plain surface, fit all four corners in the frame and retake the {side}."))
        for cid in ("corners_visible", "resolution", "blur", "glare", "perspective", "shadow", "sleeve", "toploader", "slab"):
            checks.append(Check(cid, "unknown", "Not checked because no card was found."))
        return _finish(side, checks, loc, width, height, None, True, None, [], 0.0, "unknown")

    corners = loc.corners
    margin_px = float(min(corners[:, 0].min(), corners[:, 1].min(), width - 1 - corners[:, 0].max(), height - 1 - corners[:, 1].max()))
    margin = margin_px / float(min(width, height))
    names = ("top left", "top right", "bottom right", "bottom left")
    edge_tol = 0.004 * min(width, height)
    clipped = [
        names[i]
        for i, (x, y) in enumerate(corners)
        if x <= edge_tol or y <= edge_tol or x >= width - 1 - edge_tol or y >= height - 1 - edge_tol
    ]
    if not loc.edge_observed:
        checks.append(Check("framing", "warn", "The card fills the whole photo, so its cut edges cannot be checked.", loc.area_ratio, full,
                            "framing_clipped", f"Leave a little of the table visible around the card and retake the {side}."))
    elif clipped:
        i = names.index(clipped[0])
        cx, cy = corners[i][0] / width, corners[i][1] / height
        checks.append(Check("framing", "fail", f"The {clipped[0]} corner is cut off by the edge of the photo.", margin,
                            _clip_box(cx - 0.12, cy - 0.12, cx + 0.12, cy + 0.12),
                            "framing_clipped", f"Move back so all four corners are in frame and retake the {side}."))
    elif loc.area_ratio < 0.10:
        checks.append(Check("framing", "fail", "The card is too small in the photo.", loc.area_ratio, outline,
                            "framing_too_small", f"Move closer so the card fills most of the frame and retake the {side}."))
    else:
        checks.append(Check("framing", "pass", "The whole card is in frame.", loc.area_ratio))

    # ── Corners visible: every side of the outline must be backed by a real edge ──
    weak = [name for name, support in loc.side_support.items() if support < 0.45]
    if not loc.edge_observed:
        checks.append(Check("corners_visible", "unknown", "Corners cannot be checked when the card fills the photo."))
    elif weak:
        side_boxes = {
            "top": _clip_box(outline["x"], outline["y"] - 0.03, outline["x"] + outline["width"], outline["y"] + 0.08),
            "bottom": _clip_box(outline["x"], outline["y"] + outline["height"] - 0.08, outline["x"] + outline["width"], outline["y"] + outline["height"] + 0.03),
            "left": _clip_box(outline["x"] - 0.03, outline["y"], outline["x"] + 0.08, outline["y"] + outline["height"]),
            "right": _clip_box(outline["x"] + outline["width"] - 0.08, outline["y"], outline["x"] + outline["width"] + 0.03, outline["y"] + outline["height"]),
        }
        checks.append(Check("corners_visible", "fail", f"The {weak[0]} edge of the card is not clear in the photo.",
                            loc.side_support[weak[0]], side_boxes[weak[0]], "corner_hidden",
                            f"Use a plain surface that contrasts with the card, keep fingers off the edges, hold still and retake the {side}."))
    else:
        checks.append(Check("corners_visible", "pass", "All four edges and corners are visible.", float(min(loc.side_support.values()))))

    # ── Resolution at card scale ──
    ppm = float(loc.px_per_mm or 0.0)
    if ppm < MIN_PX_PER_MM:
        checks.append(Check("resolution", "fail", f"Only {ppm:.1f} pixels per millimetre of card. Small wear cannot be seen.", ppm, outline,
                            "resolution", f"Move closer or use the main camera and retake the {side}."))
    elif ppm < WARN_PX_PER_MM:
        checks.append(Check("resolution", "warn", f"{ppm:.1f} pixels per millimetre of card. Fine wear may be missed.", ppm, outline,
                            "resolution", f"Move closer and retake the {side}."))
    else:
        checks.append(Check("resolution", "pass", f"{ppm:.1f} pixels per millimetre of card.", ppm))

    raw = rectify(bgr, corners)
    to_source = rectified_to_source(corners)

    def to_original(box: dict[str, float]) -> dict[str, float]:
        return _rect_box_to_original(box, to_source, width, height)

    # ── Focus ──
    # Two measures: Laplacian energy of the card face, and the width of the
    # card's own cut edge. The edge is a step everywhere, so its width reads
    # defocus without being fooled by flat artwork.
    lap = float(cv2.Laplacian(cv2.cvtColor(raw, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var())
    widths_mm = {k: v / ppm for k, v in loc.side_edge_width_px.items()} if ppm > 0 else {}
    edge_mm = float(np.median(list(widths_mm.values()))) if widths_mm else None
    soft_side = max(widths_mm, key=lambda k: widths_mm[k]) if len(widths_mm) == 4 else None
    falloff = (
        soft_side is not None
        and widths_mm[soft_side] >= BLUR_WARN_MM
        and widths_mm[soft_side] >= 2.5 * min(widths_mm.values())
    )
    worst_mm = max(widths_mm.values()) if widths_mm else None
    if edge_mm is not None:
        # The edge measure is trusted over image energy whenever it exists: a
        # plain dark card back has little energy however sharp it is.
        blurred = edge_mm >= BLUR_FAIL_MM or (worst_mm is not None and worst_mm >= 2.0 * BLUR_FAIL_MM)
        soft = edge_mm >= BLUR_WARN_MM
    else:
        blurred = lap < 18.0
        soft = lap < 40.0
    blur_value = edge_mm if edge_mm is not None else lap
    if blurred:
        checks.append(Check("blur", "fail", "The photo is out of focus.", blur_value, outline,
                            "blur", f"Hold still, tap the card to focus and retake the {side}."))
    elif falloff and soft_side is not None:
        boxes_by_side = {
            "top": {"x": 0.0, "y": 0.0, "width": 1.0, "height": 0.3},
            "bottom": {"x": 0.0, "y": 0.7, "width": 1.0, "height": 0.3},
            "left": {"x": 0.0, "y": 0.0, "width": 0.3, "height": 1.0},
            "right": {"x": 0.7, "y": 0.0, "width": 0.3, "height": 1.0},
        }
        checks.append(Check("blur", "warn", f"The {soft_side} edge of the card is out of focus.", widths_mm[soft_side],
                            to_original(boxes_by_side[soft_side]), "blur",
                            f"Hold the phone flat above the card so all of it is sharp and retake the {side}."))
    elif soft:
        checks.append(Check("blur", "warn", "Focus is soft. Corner wear may be misjudged.", blur_value, outline,
                            "blur", f"Tap the card to focus and retake the {side}."))
    else:
        checks.append(Check("blur", "pass", "The card is in focus.", blur_value))

    # ── Reflection ──
    boxes, covered, _ = glare_regions(raw)
    finish = classify_finish(raw)
    surface_usable = True
    surface_reason: str | None = None
    if boxes:
        where = describe_location(boxes[0])
        message = f"Glare covers {where}."
        checks.append(Check("glare", "fail" if covered >= 0.02 else "warn", message, covered, to_original(boxes[0]),
                            "glare", f"Tilt the light and retake the {side}."))
        surface_usable = False
        surface_reason = message
    else:
        checks.append(Check("glare", "pass", "No reflection on the card.", covered))

    # ── Perspective ──
    if loc.keystone >= 0.14:
        checks.append(Check("perspective", "fail", "The photo was taken at a steep angle.", loc.keystone, outline,
                            "perspective", f"Hold the phone flat above the card and retake the {side}."))
    elif loc.keystone >= 0.07:
        checks.append(Check("perspective", "warn", "The photo was taken at an angle.", loc.keystone, outline,
                            "perspective", f"Hold the phone flat above the card and retake the {side}."))
    else:
        checks.append(Check("perspective", "pass", "The phone was held flat enough.", loc.keystone))

    # ── Shadow ──
    shadow_box, shadow_frac = _shadow_region(raw)
    lighting_std = _block_luma_std(cv2.cvtColor(raw, cv2.COLOR_BGR2GRAY))
    if shadow_box is not None and shadow_frac >= 0.06:
        where = describe_location(shadow_box)
        checks.append(Check("shadow", "warn" if shadow_frac < 0.2 else "fail", f"A shadow falls across {where}.", shadow_frac,
                            to_original(shadow_box), "shadow", f"Move so your hand and phone do not shade the card and retake the {side}."))
        if shadow_frac >= 0.2:
            surface_usable = False
            surface_reason = surface_reason or f"A shadow falls across {where}."
    elif lighting_std >= 36:
        checks.append(Check("shadow", "warn", "The light is much stronger on one side of the card.", lighting_std, outline,
                            "shadow", f"Use one soft, even light and retake the {side}."))
        surface_usable = False
        surface_reason = surface_reason or "The light is much stronger on one side of the card."
    else:
        checks.append(Check("shadow", "pass", "Light is even across the card.", shadow_frac))

    # ── Holders: slab, top loader, sleeve ──
    aspect = float(loc.aspect or CARD_ASPECT)
    aspect_trustworthy = loc.edge_observed and loc.keystone <= MAX_KEYSTONE_FOR_ASPECT
    rim = outer_rim(bgr, loc)
    rim_mm = rim["medianMm"]
    if not aspect_trustworthy:
        checks.append(Check("slab", "unknown", "Outline shape could not be checked at this angle."))
    elif aspect <= SLAB_ASPECT_MAX:
        checks.append(Check("slab", "fail", "This looks like a graded slab, not a loose card.", aspect, outline,
                            "slab", "A slab hides the edges and corners. Photograph a loose card, or use the grade on the label."))
    else:
        checks.append(Check("slab", "pass", "The outline has the shape of a loose card.", aspect))

    wide_outline = aspect_trustworthy and TOPLOADER_ASPECT_MIN <= aspect <= TOPLOADER_ASPECT_MAX
    wide_rim = rim["count"] >= 3 and rim_mm is not None and rim_mm >= 4.0
    if wide_outline or wide_rim:
        detail = (
            "The outline is wider than a loose card, as if it is in a top loader."
            if wide_outline
            else "There is a clear plastic margin around the card, as if it is in a top loader."
        )
        checks.append(Check("toploader", "fail", detail, aspect if wide_outline else rim_mm, outline,
                            "toploader", f"Take the card out of the top loader and retake the {side}."))
        surface_usable = False
        surface_reason = surface_reason or "The card looks like it is in a top loader, so the surface cannot be judged."
    elif not loc.edge_observed:
        checks.append(Check("toploader", "unknown", "Not checked because the card fills the photo."))
    else:
        checks.append(Check("toploader", "pass", "No top loader margin around the card.", rim_mm))

    if not loc.edge_observed:
        checks.append(Check("sleeve", "unknown", "Not checked because the card fills the photo."))
    elif rim["count"] >= 3 and rim_mm is not None and rim_mm < 4.0:
        status = "fail" if rim["count"] == 4 else "warn"
        checks.append(Check("sleeve", status, "A thin clear margin runs around the card, as if it is sleeved.", rim_mm, outline,
                            "sleeve", f"Take the card out of the sleeve and retake the {side}."))
        if status == "fail":
            surface_usable = False
            surface_reason = surface_reason or "The card looks sleeved, so the surface cannot be judged."
    else:
        checks.append(Check("sleeve", "pass", "No sleeve margin around the card.", rim_mm))

    return _finish(side, checks, loc, width, height, raw, surface_usable, surface_reason, boxes, covered, finish)


# Root causes first: a dark or tiny photo also looks blurred and edgeless, so
# the lighting and size checks outrank the checks they would otherwise trip.
_PRIORITY = (
    "darkness",
    "exposure",
    "framing",
    "resolution",
    "blur",
    "corners_visible",
    "slab",
    "toploader",
    "glare",
    "sleeve",
    "shadow",
    "perspective",
)


def _finish(
    side: str,
    checks: list[Check],
    loc: Localization,
    width: int,
    height: int,
    raw: np.ndarray | None,
    surface_usable: bool,
    surface_reason: str | None,
    boxes: list[dict[str, float]],
    covered: float,
    finish: str,
) -> CaptureQuality:
    by_id = {c.id: c for c in checks}
    chosen: Check | None = None
    if not loc.found:
        # When nothing was found, a lighting failure is the cause to fix first.
        for cid in ("darkness", "exposure"):
            c = by_id.get(cid)
            if c is not None and c.status == "fail":
                chosen = c
                break
    for status in ("fail", "warn"):
        if chosen is not None:
            break
        for cid in _PRIORITY:
            c = by_id.get(cid)
            if c is not None and c.status == status and c.code:
                chosen = c
                break
        if chosen is not None:
            break

    correction: dict[str, Any] | None = None
    if chosen is not None:
        blocking = chosen.status == "fail" and chosen.code in BLOCKING
        message = chosen.message if not chosen.fix else f"{chosen.message} {chosen.fix}"
        correction = {
            "code": chosen.code,
            "side": side,
            "message": message,
            "region": chosen.region or {"x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0},
            "regionSpace": "original",
            "blocking": blocking,
        }
    ok = not any(c.status == "fail" for c in checks)
    if raw is None:
        surface_usable = False
        surface_reason = surface_reason or "No card was found."
    return CaptureQuality(
        side=side,
        ok=ok,
        checks=checks,
        correction=correction,
        localization=loc,
        width=width,
        height=height,
        surface_usable=surface_usable,
        surface_reason=surface_reason,
        glare_boxes_rectified=boxes,
        glare_coverage=covered,
        finish=finish,
        rectified_raw=raw,
    )
