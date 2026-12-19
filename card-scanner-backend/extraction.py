"""
Card extraction: localise the card, then warp it to a canonical size.

Localisation lives in card_geometry (edge-fitted outline with a measured
uncertainty). This module turns that into the images the graders use:

  raw_card_bgr  the plain perspective warp, untouched. Evidence crops and the
                rectified preview are cut from this.
  card_bgr      the same warp after mild white balance and local contrast
                normalisation, so detectors share a lighting space.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import cv2
import numpy as np
from PIL import Image

from card_geometry import (
    CANONICAL_H,
    CANONICAL_W,
    CARD_ASPECT,
    Localization,
    localize_card,
    rectify,
)

__all__ = [
    "CANONICAL_H",
    "CANONICAL_W",
    "CARD_ASPECT",
    "ExtractionResult",
    "extract_card",
    "normalize_canonical",
    "pil_to_bgr",
    "bgr_to_pil",
    "warp_card",
]


@dataclass
class ExtractionResult:
    found: bool
    card_bgr: np.ndarray  # normalised canonical card (or best crop)
    display_bgr: np.ndarray  # original view
    corners: np.ndarray | None  # 4x2 float32 in source image coords
    tilt_deg: float = 0.0
    confidence: float = 0.0
    method: str = "none"
    overlay_b64: str | None = None
    code: str | None = None  # card_not_detected | tilted_too_much
    message: str | None = None
    meta: dict[str, Any] = field(default_factory=dict)
    raw_card_bgr: np.ndarray | None = None  # canonical warp with no tone change
    localization: Localization | None = None

    def to_debug_dict(self) -> dict[str, Any]:
        loc = self.localization
        return {
            "found": self.found,
            "method": self.method,
            "confidence": round(self.confidence, 3),
            "tiltDeg": round(self.tilt_deg, 2),
            "canonicalSize": [CANONICAL_W, CANONICAL_H],
            "overlay": self.overlay_b64,
            "code": self.code,
            "message": self.message,
            "uncertaintyPx": None if loc is None or loc.sigma_px is None else round(float(loc.sigma_px), 2),
            "edgeObserved": bool(loc.edge_observed) if loc is not None else False,
        }


def pil_to_bgr(img: Image.Image) -> np.ndarray:
    return cv2.cvtColor(np.array(img.convert("RGB")), cv2.COLOR_RGB2BGR)


def bgr_to_pil(bgr: np.ndarray) -> Image.Image:
    return Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))


def normalize_canonical(card_bgr: np.ndarray) -> np.ndarray:
    """
    Gray-world white balance + gentle CLAHE so detectors share a lighting space.

    Neither step blurs: fine wear stays as sharp as it was photographed. The
    correction is kept mild so holofoil speculars are not invented or crushed.
    """
    if card_bgr is None or card_bgr.size == 0:
        return card_bgr
    bgr = card_bgr.astype(np.float32)
    means = bgr.reshape(-1, 3).mean(axis=0)
    gray = float(np.mean(means))
    scale = gray / np.maximum(means, 1.0)
    scale = np.clip(scale, 0.88, 1.14)
    balanced = np.clip(bgr * scale, 0, 255).astype(np.uint8)
    lab = cv2.cvtColor(balanced, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=1.35, tileGridSize=(8, 8))
    l2 = clahe.apply(l_ch)
    return cv2.cvtColor(cv2.merge([l2, a_ch, b_ch]), cv2.COLOR_LAB2BGR)


def warp_card(bgr: np.ndarray, corners: np.ndarray, out_w: int = CANONICAL_W, out_h: int = CANONICAL_H) -> np.ndarray:
    return rectify(bgr, corners, out_w, out_h)


def _encode_overlay(bgr: np.ndarray, corners: np.ndarray | None) -> str | None:
    try:
        vis = bgr.copy()
        if corners is not None:
            pts = corners.astype(np.int32).reshape((-1, 1, 2))
            cv2.polylines(vis, [pts], True, (0, 220, 80), 3)
            for x, y in corners.astype(int):
                cv2.circle(vis, (int(x), int(y)), 8, (0, 140, 255), -1)
        max_dim = 1200
        h, w = vis.shape[:2]
        if max(h, w) > max_dim:
            s = max_dim / max(h, w)
            vis = cv2.resize(vis, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
        ok, buf = cv2.imencode(".jpg", vis, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
        if not ok:
            return None
        import base64

        return "data:image/jpeg;base64," + base64.b64encode(buf).decode("ascii")
    except Exception:
        return None


def extract_card(
    image: Image.Image | np.ndarray,
    max_tilt_deg: float = 28.0,
    require_detection: bool = False,
    localization: Localization | None = None,
) -> ExtractionResult:
    """
    Detect and warp the trading card to canonical dimensions.

    If require_detection is True and no outline is found, returns found=False
    with code card_not_detected instead of a soft inset crop. Pass an existing
    `localization` to avoid locating the same photo twice.
    """
    bgr = pil_to_bgr(image) if isinstance(image, Image.Image) else image
    h, w = bgr.shape[:2]
    loc = localization if localization is not None else localize_card(bgr)

    if not loc.found or loc.corners is None:
        if require_detection:
            return ExtractionResult(
                found=False,
                card_bgr=bgr,
                display_bgr=bgr,
                corners=None,
                confidence=0.0,
                method="none",
                code="card_not_detected",
                message="Could not find a card. Use a solid contrasting background and fill most of the frame.",
                overlay_b64=_encode_overlay(bgr, None),
                localization=loc,
            )
        inset_x, inset_y = int(w * 0.06), int(h * 0.06)
        crop = bgr[inset_y : h - inset_y, inset_x : w - inset_x].copy()
        raw = cv2.resize(crop, (CANONICAL_W, CANONICAL_H), interpolation=cv2.INTER_AREA)
        return ExtractionResult(
            found=False,
            card_bgr=normalize_canonical(raw),
            display_bgr=bgr,
            corners=None,
            confidence=0.2,
            method="inset_fallback",
            code="card_not_detected",
            message="Card boundary uncertain — grading may be less accurate.",
            meta={"mx": inset_x, "my": inset_y, "card_w": w - 2 * inset_x, "card_h": h - 2 * inset_y},
            raw_card_bgr=raw,
            localization=loc,
        )

    corners = loc.corners
    tilt = float(loc.tilt_deg)
    if tilt > max_tilt_deg and require_detection:
        return ExtractionResult(
            found=False,
            card_bgr=bgr,
            display_bgr=bgr,
            corners=corners,
            tilt_deg=tilt,
            confidence=float(loc.confidence),
            method=loc.method,
            code="tilted_too_much",
            message=f"Card is tilted ~{tilt:.0f}°. Hold the camera more parallel to the card and retake.",
            overlay_b64=_encode_overlay(bgr, corners),
            localization=loc,
        )

    raw = rectify(bgr, corners)
    return ExtractionResult(
        found=True,
        card_bgr=normalize_canonical(raw),
        display_bgr=bgr,
        corners=corners,
        tilt_deg=tilt,
        confidence=float(min(1.0, loc.confidence)),
        method=loc.method,
        overlay_b64=_encode_overlay(bgr, corners),
        meta={
            "mx": 0,
            "my": 0,
            "card_w": CANONICAL_W,
            "card_h": CANONICAL_H,
            "warped": True,
            "corners": corners.astype(float).tolist(),
        },
        raw_card_bgr=raw,
        localization=loc,
    )
