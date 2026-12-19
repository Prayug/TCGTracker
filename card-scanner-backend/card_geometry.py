"""Card localisation with a measured uncertainty.

Finds the four cut edges of a card in a photo, fits a straight line to each
edge from many independent cross-edge profiles, and reports how well those
profiles agree. The residual of the fit is the localisation uncertainty that
centering error bounds are built on.

Nothing here alters the photo that is later analysed: blurring is applied only
to private working copies used to find edges.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

import cv2
import numpy as np

CARD_W_MM = 63.0
CARD_H_MM = 88.0
CARD_ASPECT = CARD_W_MM / CARD_H_MM
CANONICAL_H = 1400
CANONICAL_W = int(round(CANONICAL_H * CARD_ASPECT))

SIDES = ("top", "right", "bottom", "left")
_DETECT_MAX_SIDE = 900
_REFINE_MAX_SIDE = 1800
_PROFILES_PER_SIDE = 56
_MIN_SIDE_SUPPORT = 0.45
_SYSTEMATIC_PX = 0.5


@dataclass
class Localization:
    found: bool
    corners: np.ndarray | None = None  # 4x2 float32, TL TR BR BL, source pixels
    method: str = "none"
    confidence: float = 0.0
    sigma_px: float | None = None  # robust edge residual in source pixels
    side_sigma_px: dict[str, float] = field(default_factory=dict)
    side_support: dict[str, float] = field(default_factory=dict)
    # Width of the cut-edge transition per side, in source pixels. A sharp
    # photo has a narrow step; defocus widens it regardless of the artwork.
    side_edge_width_px: dict[str, float] = field(default_factory=dict)
    px_per_mm: float | None = None
    aspect: float | None = None  # short side / long side of the outline
    tilt_deg: float = 0.0
    keystone: float = 0.0  # 0 = parallel opposite sides, larger = more perspective
    area_ratio: float = 0.0
    edge_observed: bool = False  # false when the outline is the photo frame itself
    reason: str | None = None

    def sigma_mm(self) -> float | None:
        if self.sigma_px is None or not self.px_per_mm:
            return None
        return self.sigma_px / self.px_per_mm

    def to_dict(self, width: int, height: int) -> dict[str, Any]:
        corners = None
        if self.corners is not None:
            corners = [
                [round(float(x) / max(1, width), 4), round(float(y) / max(1, height), 4)] for x, y in self.corners
            ]
        sigma_mm = self.sigma_mm()
        return {
            "found": self.found,
            "method": self.method,
            "confidence": round(float(self.confidence), 3),
            "corners": corners,
            "uncertaintyPx": None if self.sigma_px is None else round(float(self.sigma_px), 2),
            "uncertaintyMm": None if sigma_mm is None else round(float(sigma_mm), 3),
            "sideSupport": {k: round(float(v), 3) for k, v in self.side_support.items()},
            "edgeObserved": self.edge_observed,
            "tiltDeg": round(float(self.tilt_deg), 2),
            "keystone": round(float(self.keystone), 4),
            "aspect": None if self.aspect is None else round(float(self.aspect), 4),
            "reason": self.reason,
        }


def order_corners(pts: np.ndarray) -> np.ndarray:
    """Order four points TL, TR, BR, BL by angle around their centroid."""
    pts = np.asarray(pts, dtype=np.float32).reshape(4, 2)
    centre = pts.mean(axis=0)
    angles = np.arctan2(pts[:, 1] - centre[1], pts[:, 0] - centre[0])
    ring = pts[np.argsort(angles)]  # clockwise in image coordinates
    # Start the ring at the point nearest the top-left of the bounding box.
    start = int(np.argmin(ring.sum(axis=1)))
    return np.roll(ring, -start, axis=0).astype(np.float32)


def _side_lengths(corners: np.ndarray) -> tuple[float, float, float, float]:
    tl, tr, br, bl = corners
    return (
        float(np.linalg.norm(tr - tl)),
        float(np.linalg.norm(br - tr)),
        float(np.linalg.norm(br - bl)),
        float(np.linalg.norm(bl - tl)),
    )


def quad_metrics(corners: np.ndarray) -> dict[str, float]:
    top, right, bottom, left = _side_lengths(corners)
    width = (top + bottom) / 2.0
    height = (left + right) / 2.0
    short, long_ = min(width, height), max(width, height)
    tl, tr, br, bl = corners
    ang_top = math.degrees(math.atan2(tr[1] - tl[1], tr[0] - tl[0]))
    ang_bot = math.degrees(math.atan2(br[1] - bl[1], br[0] - bl[0]))
    tilt = abs((ang_top + ang_bot) / 2.0)
    tilt = min(tilt, abs(90.0 - tilt)) if tilt > 45 else tilt
    keystone = max(
        abs(top - bottom) / max(1.0, max(top, bottom)),
        abs(left - right) / max(1.0, max(left, right)),
    )
    return {
        "width": width,
        "height": height,
        "short": short,
        "long": long_,
        "aspect": short / max(1.0, long_),
        "tilt": float(tilt),
        "keystone": float(keystone),
        "area": float(cv2.contourArea(corners.reshape(-1, 1, 2).astype(np.float32))),
    }


def _candidate_masks(bgr: np.ndarray) -> list[tuple[str, np.ndarray]]:
    h, w = bgr.shape[:2]
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    masks: list[tuple[str, np.ndarray]] = []

    # Background colour from the whole frame perimeter, not just the corners.
    band = max(3, min(h, w) // 40)
    rim = np.concatenate(
        [
            lab[:band, :].reshape(-1, 3),
            lab[h - band :, :].reshape(-1, 3),
            lab[:, :band].reshape(-1, 3),
            lab[:, w - band :].reshape(-1, 3),
        ]
    )
    bg = np.median(rim, axis=0)
    rim_dist = np.linalg.norm(rim - bg, axis=1)
    dist = np.linalg.norm(lab - bg, axis=2)
    thr = max(14.0, float(np.percentile(rim_dist, 75)) * 2.2 + 6.0)
    masks.append(("background", (dist > thr).astype(np.uint8) * 255))

    _, otsu = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    masks.append(("otsu", otsu))
    masks.append(("otsu_inv", cv2.bitwise_not(otsu)))

    edges = cv2.Canny(blur, 40, 120)
    k = cv2.getStructuringElement(cv2.MORPH_RECT, (7, 7))
    closed = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, k, iterations=2)
    masks.append(("edges", closed))

    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (7, 7))
    cleaned: list[tuple[str, np.ndarray]] = []
    for name, m in masks:
        m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, kernel, iterations=2)
        m = cv2.morphologyEx(m, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)))
        cleaned.append((name, m))
    return cleaned


def _quads_from_mask(mask: np.ndarray, min_area: float) -> list[np.ndarray]:
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    quads: list[np.ndarray] = []
    for c in sorted(contours, key=cv2.contourArea, reverse=True)[:4]:
        if cv2.contourArea(c) < min_area:
            break
        hull = cv2.convexHull(c)
        peri = cv2.arcLength(hull, True)
        approx = cv2.approxPolyDP(hull, 0.02 * peri, True)
        if len(approx) == 4:
            quads.append(order_corners(approx.reshape(4, 2)))
        quads.append(order_corners(cv2.boxPoints(cv2.minAreaRect(hull))))
    return quads


def _prior_score(corners: np.ndarray, img_w: int, img_h: int) -> float:
    m = quad_metrics(corners)
    area_ratio = m["area"] / float(img_w * img_h)
    if area_ratio < 0.012 or m["short"] < 40:
        return 0.0
    # Slabs and top loaders are deliberately not excluded here: they are found
    # as an outline first and named by the capture checks afterwards.
    aspect_err = abs(m["aspect"] - CARD_ASPECT) / CARD_ASPECT
    aspect_score = max(0.0, 1.0 - aspect_err * 2.0)
    rect_area = m["width"] * m["height"]
    rectness = float(np.clip(m["area"] / max(rect_area, 1.0), 0.0, 1.0))
    return float(0.5 * aspect_score + 0.2 * min(area_ratio / 0.3, 1.0) + 0.3 * rectness)


def _lab_working(bgr: np.ndarray) -> np.ndarray:
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    return cv2.GaussianBlur(lab, (3, 3), 0)


def _side_profiles(
    lab: np.ndarray,
    a: np.ndarray,
    b: np.ndarray,
    inward: np.ndarray,
    reach: float,
    count: int = _PROFILES_PER_SIDE,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Sample colour profiles across one side.

    Returns (s, offsets, strength, width): position along the side (0..1), the
    sub-pixel offset of the strongest colour step along the outward-to-inward
    normal, that step's strength, and the width of the step in pixels. A
    profile that leaves the image gets strength 0.
    """
    h, w = lab.shape[:2]
    s = np.linspace(0.08, 0.92, count, dtype=np.float32)
    base = a[None, :] + s[:, None] * (b - a)[None, :]
    r = int(max(3, round(reach)))
    t = np.arange(-r, r + 1, dtype=np.float32)
    xs = base[:, 0:1] + t[None, :] * inward[0]
    ys = base[:, 1:2] + t[None, :] * inward[1]
    inside = (xs >= 0) & (xs <= w - 1) & (ys >= 0) & (ys <= h - 1)
    samples = cv2.remap(lab, xs.astype(np.float32), ys.astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    step = np.linalg.norm(np.diff(samples, axis=1), axis=2)  # (count, 2r)
    valid = inside[:, 1:] & inside[:, :-1]
    step = np.where(valid, step, 0.0)
    idx = np.argmax(step, axis=1)
    rows = np.arange(count)
    peak = step[rows, idx]
    # Parabolic refinement of the peak position.
    left = step[rows, np.clip(idx - 1, 0, step.shape[1] - 1)]
    right = step[rows, np.clip(idx + 1, 0, step.shape[1] - 1)]
    denom = left - 2.0 * peak + right
    safe = np.where(np.abs(denom) > 1e-6, denom, 1.0)
    shift = np.where(np.abs(denom) > 1e-6, 0.5 * (left - right) / safe, 0.0)
    shift = np.clip(shift, -0.5, 0.5)
    offsets = (idx.astype(np.float32) + 0.5 + shift) - r
    noise = np.median(step, axis=1) + 1.0
    strength = np.where(peak >= np.maximum(6.0, 3.0 * noise), peak, 0.0)
    all_inside = valid.all(axis=1)
    strength = np.where(all_inside, strength, 0.0)
    # Step width: area under the gradient near the peak divided by its height.
    # For a step blurred by a Gaussian of sigma s this is about 2.5 s.
    cols = np.arange(step.shape[1])[None, :]
    near = np.abs(cols - idx[:, None]) <= max(3, r // 2)
    excess = np.clip(step - noise[:, None], 0.0, None)
    width = (excess * near).sum(axis=1) / np.maximum(peak - noise, 1e-3)
    return s, offsets.astype(np.float32), strength.astype(np.float32), width.astype(np.float32)


def _theil_sen(x: np.ndarray, y: np.ndarray) -> tuple[float, float]:
    if x.size < 2:
        return 0.0, float(np.median(y)) if y.size else 0.0
    i, j = np.triu_indices(x.size, k=1)
    dx = x[j] - x[i]
    ok = np.abs(dx) > 1e-6
    slope = float(np.median((y[j] - y[i])[ok] / dx[ok])) if np.any(ok) else 0.0
    intercept = float(np.median(y - slope * x))
    return slope, intercept


def _fit_side(
    lab: np.ndarray, a: np.ndarray, b: np.ndarray, inward: np.ndarray, reach: float
) -> tuple[np.ndarray, np.ndarray, float, float, float]:
    """Refit one side. Returns (new_a, new_b, sigma_px, support, edge_width_px)."""
    s, offsets, strength, widths = _side_profiles(lab, a, b, inward, reach)
    clear = strength > 0
    if int(clear.sum()) < 6:
        return a, b, float("nan"), float(clear.mean()), float("nan")
    slope, intercept = _theil_sen(s[clear], offsets[clear])
    resid = offsets[clear] - (slope * s[clear] + intercept)
    mad = float(np.median(np.abs(resid - np.median(resid))))
    sigma = 1.4826 * mad
    inlier = np.abs(resid) <= max(1.5, 3.0 * sigma)
    support = float(inlier.sum()) / float(s.size)
    if int(inlier.sum()) >= 6:
        slope, intercept = _theil_sen(s[clear][inlier], offsets[clear][inlier])
        resid_in = offsets[clear][inlier] - (slope * s[clear][inlier] + intercept)
        sigma = float(np.sqrt(np.mean(resid_in**2)))
    # The fit residual cannot see a shared half-pixel offset in where a colour
    # step is taken to sit, so that systematic term is added in quadrature.
    sigma = math.sqrt(sigma * sigma + _SYSTEMATIC_PX * _SYSTEMATIC_PX)
    new_a = a + inward * intercept
    new_b = b + inward * (slope + intercept)
    edge_width = float(np.median(widths[clear][inlier])) if int(inlier.sum()) else float("nan")
    return new_a.astype(np.float32), new_b.astype(np.float32), sigma, support, edge_width


def _intersect(p1: np.ndarray, p2: np.ndarray, p3: np.ndarray, p4: np.ndarray) -> np.ndarray | None:
    d1, d2 = p2 - p1, p4 - p3
    denom = d1[0] * d2[1] - d1[1] * d2[0]
    if abs(float(denom)) < 1e-6:
        return None
    t = ((p3[0] - p1[0]) * d2[1] - (p3[1] - p1[1]) * d2[0]) / denom
    return (p1 + t * d1).astype(np.float32)


_SIDE_PAIRS = {"top": (0, 1), "right": (1, 2), "bottom": (2, 3), "left": (3, 0)}


def _inward_normal(corners: np.ndarray, i: int, j: int) -> np.ndarray:
    centre = corners.mean(axis=0)
    a, b = corners[i], corners[j]
    d = b - a
    n = np.array([-d[1], d[0]], dtype=np.float32)
    n /= max(1e-6, float(np.linalg.norm(n)))
    if float(np.dot(centre - (a + b) / 2.0, n)) < 0:
        n = -n
    return n


def _refine(
    lab: np.ndarray, corners: np.ndarray, reach: float
) -> tuple[np.ndarray, dict[str, float], dict[str, float], dict[str, float]]:
    lines: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    sigmas: dict[str, float] = {}
    supports: dict[str, float] = {}
    widths: dict[str, float] = {}
    for name, (i, j) in _SIDE_PAIRS.items():
        a, b = corners[i], corners[j]
        n = _inward_normal(corners, i, j)
        na, nb, sigma, support, width = _fit_side(lab, a, b, n, reach)
        lines[name] = (na, nb)
        sigmas[name] = sigma
        supports[name] = support
        widths[name] = width
    order = [("left", "top"), ("top", "right"), ("right", "bottom"), ("bottom", "left")]
    out = []
    for k, (first, second) in enumerate(order):
        p = _intersect(*lines[first], *lines[second])
        out.append(corners[k] if p is None else p)
    return np.array(out, dtype=np.float32), sigmas, supports, widths


def _edge_support(lab: np.ndarray, corners: np.ndarray) -> float:
    m = quad_metrics(corners)
    reach = max(4.0, m["short"] * 0.03)
    _, _, supports, _ = _refine(lab, corners, reach)
    return float(np.mean(list(supports.values())))


def _scaled(bgr: np.ndarray, max_side: int) -> tuple[np.ndarray, float]:
    h, w = bgr.shape[:2]
    if max(h, w) <= max_side:
        return bgr, 1.0
    scale = max_side / float(max(h, w))
    return cv2.resize(bgr, (max(1, int(round(w * scale))), max(1, int(round(h * scale)))), interpolation=cv2.INTER_AREA), scale


def localize_card(bgr: np.ndarray, extra_quads: list[tuple[str, np.ndarray]] | None = None) -> Localization:
    """Locate the card outline. `extra_quads` are optional seeds in source pixels."""
    h, w = bgr.shape[:2]
    det, det_scale = _scaled(bgr, _DETECT_MAX_SIDE)
    dh, dw = det.shape[:2]
    det_lab = _lab_working(det)

    seeds: list[tuple[str, np.ndarray]] = []
    min_area = dh * dw * 0.012
    for name, mask in _candidate_masks(det):
        for quad in _quads_from_mask(mask, min_area):
            seeds.append((name, quad))
    for name, quad in extra_quads or []:
        seeds.append((name, order_corners(np.asarray(quad, dtype=np.float32) * det_scale)))

    best: tuple[float, str, np.ndarray] | None = None
    seen: set[tuple[int, ...]] = set()
    for name, quad in seeds:
        key = tuple(int(round(v / 6.0)) for v in quad.ravel())
        if key in seen:
            continue
        seen.add(key)
        prior = _prior_score(quad, dw, dh)
        if prior <= 0.2:
            continue
        support = _edge_support(det_lab, quad)
        score = 0.4 * prior + 0.6 * support
        if support >= 0.3 and (best is None or score > best[0]):
            best = (score, name, quad)

    # A photo that is already cropped to the card (a scan, a stock image): the
    # frame is the outline, and no cut edge was observed. The aspect tolerance
    # is tight on purpose: an ordinary 3:4 phone photo must not be read as one.
    frame_aspect = min(w, h) / float(max(w, h))
    frame_is_card = (
        abs(frame_aspect - CARD_ASPECT) / CARD_ASPECT < 0.025
        and float(np.std(cv2.cvtColor(det, cv2.COLOR_BGR2GRAY))) >= 18.0
    )
    if best is not None and frame_is_card:
        # With the frame already card-shaped, an outline sitting a border's
        # width inside it on every side is the printed inner frame, not the cut.
        quad = best[2]
        insets = (
            float(quad[:, 0].min()) / dw,
            1.0 - float(quad[:, 0].max()) / dw,
            float(quad[:, 1].min()) / dh,
            1.0 - float(quad[:, 1].max()) / dh,
        )
        if all(0.0 <= v <= 0.12 for v in insets):
            best = None

    if best is None:
        if frame_is_card:
            corners = np.array([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]], dtype=np.float32)
            m = quad_metrics(corners)
            return Localization(
                found=True,
                corners=corners,
                method="frame",
                confidence=0.3,
                sigma_px=None,
                px_per_mm=(m["short"] / CARD_W_MM + m["long"] / CARD_H_MM) / 2.0,
                aspect=m["aspect"],
                area_ratio=1.0,
                edge_observed=False,
                reason="The card fills the photo, so its cut edges are not visible.",
            )
        return Localization(found=False, reason="No card outline with clear edges was found.")

    _, method, quad_det = best
    ref, ref_scale = _scaled(bgr, _REFINE_MAX_SIDE)
    ref_lab = _lab_working(ref)
    corners = quad_det * (ref_scale / det_scale)
    m = quad_metrics(corners)
    corners, _, _, _ = _refine(ref_lab, corners, max(6.0, m["short"] * 0.035))
    corners, sigmas, supports, widths = _refine(ref_lab, corners, max(4.0, m["short"] * 0.012))
    corners = order_corners(corners)

    src_corners = (corners / ref_scale).astype(np.float32)
    m = quad_metrics(src_corners)
    finite = [v for v in sigmas.values() if math.isfinite(v)]
    weak = [name for name in SIDES if supports.get(name, 0.0) < _MIN_SIDE_SUPPORT or not math.isfinite(sigmas.get(name, float("nan")))]
    sigma_src = (float(np.sqrt(np.mean(np.square(finite)))) / ref_scale) if finite else None
    side_sigma = {k: (float(v) / ref_scale if math.isfinite(v) else float("nan")) for k, v in sigmas.items()}
    mean_support = float(np.mean([supports[k] for k in SIDES]))
    confidence = float(np.clip(mean_support * (0.6 if weak else 1.0), 0.0, 1.0))
    reason = None
    if weak:
        reason = "The " + " and ".join(weak) + (" edge is" if len(weak) == 1 else " edges are") + " not clearly visible."

    return Localization(
        found=True,
        corners=src_corners,
        method=f"edge-fit:{method}",
        confidence=confidence,
        sigma_px=sigma_src,
        side_sigma_px=side_sigma,
        side_support={k: float(supports[k]) for k in SIDES},
        side_edge_width_px={k: float(widths[k]) / ref_scale for k in SIDES if math.isfinite(widths[k])},
        px_per_mm=(m["short"] / CARD_W_MM + m["long"] / CARD_H_MM) / 2.0,
        aspect=m["aspect"],
        tilt_deg=m["tilt"],
        keystone=m["keystone"],
        area_ratio=m["area"] / float(w * h),
        edge_observed=True,
        reason=reason,
    )


def rectify(bgr: np.ndarray, corners: np.ndarray, out_w: int = CANONICAL_W, out_h: int = CANONICAL_H) -> np.ndarray:
    """Plain perspective warp to the canonical portrait card. No smoothing, no tone change."""
    tl, tr, br, bl = np.asarray(corners, dtype=np.float32)
    width = (np.linalg.norm(tr - tl) + np.linalg.norm(br - bl)) / 2.0
    height = (np.linalg.norm(bl - tl) + np.linalg.norm(br - tr)) / 2.0
    src = np.array([tl, tr, br, bl], dtype=np.float32)
    if width > height * 1.05:
        # A card photographed sideways: turn it upright.
        src = np.array([bl, tl, tr, br], dtype=np.float32)
    dst = np.array([[0, 0], [out_w - 1, 0], [out_w - 1, out_h - 1], [0, out_h - 1]], dtype=np.float32)
    matrix = cv2.getPerspectiveTransform(src, dst)
    scale = max(width, height) / float(out_h)
    interp = cv2.INTER_CUBIC if scale < 1.0 else cv2.INTER_LINEAR
    return cv2.warpPerspective(bgr, matrix, (out_w, out_h), flags=interp)


def rectified_to_source(corners: np.ndarray, out_w: int = CANONICAL_W, out_h: int = CANONICAL_H) -> np.ndarray:
    """3x3 matrix mapping rectified pixel coordinates back to the source photo."""
    tl, tr, br, bl = np.asarray(corners, dtype=np.float32)
    width = (np.linalg.norm(tr - tl) + np.linalg.norm(br - bl)) / 2.0
    height = (np.linalg.norm(bl - tl) + np.linalg.norm(br - tr)) / 2.0
    src = np.array([tl, tr, br, bl], dtype=np.float32)
    if width > height * 1.05:
        src = np.array([bl, tl, tr, br], dtype=np.float32)
    dst = np.array([[0, 0], [out_w - 1, 0], [out_w - 1, out_h - 1], [0, out_h - 1]], dtype=np.float32)
    return cv2.getPerspectiveTransform(dst, src)


def rectified_sigma_px(loc: Localization, out_w: int = CANONICAL_W) -> float | None:
    """Edge localisation uncertainty expressed in rectified-card pixels."""
    if loc.sigma_px is None or loc.corners is None:
        return None
    m = quad_metrics(loc.corners)
    return float(loc.sigma_px) * out_w / max(1.0, m["short"])


def outer_rim(bgr: np.ndarray, loc: Localization, max_mm: float = 9.0) -> dict[str, Any]:
    """Look for a second straight edge just outside the card on each side.

    A sleeve or top loader shows as a clear plastic margin: a line parallel to
    the card edge, a few millimetres out, on most sides. A loose card on a
    table has no such line (a cast shadow gives a soft step on one or two
    sides at most).

    Returns {"sides": {side: offset_mm}, "count": n, "medianMm": x | None}.
    """
    if not loc.found or loc.corners is None or not loc.px_per_mm or not loc.edge_observed:
        return {"sides": {}, "count": 0, "medianMm": None}
    ref, scale = _scaled(bgr, _REFINE_MAX_SIDE)
    lab = _lab_working(ref)
    corners = loc.corners * scale
    ppm = loc.px_per_mm * scale
    start = max(3.0, 0.7 * ppm)  # skip the card edge itself
    reach = max(start + 4.0, max_mm * ppm)
    centre_off = (start + reach) / 2.0
    half = (reach - start) / 2.0
    found: dict[str, float] = {}
    for name, (i, j) in _SIDE_PAIRS.items():
        n = _inward_normal(corners, i, j)
        a = corners[i] - n * centre_off
        b = corners[j] - n * centre_off
        s, offsets, strength, _ = _side_profiles(lab, a, b, n, half)
        clear = strength > 0
        if float(clear.mean()) < 0.6:
            continue
        slope, intercept = _theil_sen(s[clear], offsets[clear])
        resid = offsets[clear] - (slope * s[clear] + intercept)
        sigma = 1.4826 * float(np.median(np.abs(resid - np.median(resid))))
        inlier = np.abs(resid) <= max(1.5, 3.0 * sigma)
        # A real rim is straight and parallel to the card edge.
        if float(inlier.sum()) / float(s.size) < 0.6 or abs(slope) > 0.35 * ppm:
            continue
        mid = slope * 0.5 + intercept
        found[name] = float((centre_off - mid) / ppm)
    median = float(np.median(list(found.values()))) if found else None
    return {"sides": {k: round(v, 2) for k, v in found.items()}, "count": len(found), "medianMm": median}
