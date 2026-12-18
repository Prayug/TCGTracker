"""Deterministic synthetic card photos for tests.

Every image here is generated from a seed, never from a real photo, so the
suite carries no personal data and results are reproducible. Synthetic images
exercise geometry and plumbing; they are not evidence of grading accuracy.
"""

from __future__ import annotations

import io

import cv2
import numpy as np
from PIL import Image

CARD_W, CARD_H = 630, 880  # 63 x 88 mm at 10 px/mm


def make_card(
    *,
    seed: int = 7,
    border: tuple[int, int, int, int] = (40, 40, 40, 40),  # left, right, top, bottom px
    border_bgr: tuple[int, int, int] = (40, 200, 235),
    borderless: bool = False,
    back: bool = False,
    corner_whitening: tuple[str, ...] = (),
    edge_whitening: tuple[str, ...] = (),
    scratches: int = 0,
    size: tuple[int, int] = (CARD_W, CARD_H),
) -> np.ndarray:
    """A flat, fronto-parallel card face in BGR."""
    rng = np.random.default_rng(seed)
    w, h = size
    left, right, top, bottom = border
    if back:
        border_bgr = (150, 70, 30)
    card = np.zeros((h, w, 3), dtype=np.uint8)
    card[:, :] = border_bgr

    art_h, art_w = h - top - bottom, w - left - right
    if borderless:
        left = right = top = bottom = 0
        art_h, art_w = h, w
    # Low-frequency artwork: smooth colour fields plus mid-frequency detail so
    # the image has real edges for focus metrics without looking like noise.
    coarse = rng.integers(40, 215, size=(max(2, art_h // 60), max(2, art_w // 60), 3), dtype=np.uint8)
    art = cv2.resize(coarse, (art_w, art_h), interpolation=cv2.INTER_CUBIC)
    # Curved shapes rather than a grid: real artwork has no long straight
    # lines parallel to the cut, and the border detector relies on that.
    for _ in range(40):
        centre = (int(rng.integers(0, art_w)), int(rng.integers(0, art_h)))
        colour = tuple(int(v) for v in rng.integers(30, 230, size=3))
        cv2.circle(art, centre, int(rng.integers(8, 70)), colour, int(rng.integers(1, 5)))
    if back:
        art = (art * 0.35).astype(np.uint8)
        art[:, :, 0] = np.clip(art[:, :, 0].astype(np.int16) + 120, 0, 255).astype(np.uint8)
        cv2.circle(art, (art_w // 2, art_h // 2), min(art_w, art_h) // 4, (40, 40, 220), -1)
        cv2.circle(art, (art_w // 2, art_h // 2), min(art_w, art_h) // 12, (240, 240, 240), -1)
    card[top : top + art_h, left : left + art_w] = art
    if not borderless and not back:
        # Text-like strokes so OCR-ish regions and sharpness checks have signal.
        for i in range(6):
            y = top + art_h - 60 - i * 14
            cv2.line(card, (left + 60, y), (left + art_w - 150 - 30 * (i % 3), y), (25, 25, 25), 2)

    r = max(6, w // 60)
    spots = {
        "top-left": (0, 0),
        "top-right": (w - 1, 0),
        "bottom-left": (0, h - 1),
        "bottom-right": (w - 1, h - 1),
    }
    for name in corner_whitening:
        cx, cy = spots[name]
        cv2.circle(card, (cx, cy), r * 3, (246, 246, 246), -1)
    t = max(3, w // 120)
    for name in edge_whitening:
        if name == "top":
            card[0:t, w // 5 : 4 * w // 5] = (244, 244, 244)
        elif name == "bottom":
            card[h - t : h, w // 5 : 4 * w // 5] = (244, 244, 244)
        elif name == "left":
            card[h // 5 : 4 * h // 5, 0:t] = (244, 244, 244)
        elif name == "right":
            card[h // 5 : 4 * h // 5, w - t : w] = (244, 244, 244)
    for _ in range(scratches):
        x1, y1 = int(rng.integers(left + 20, w - right - 20)), int(rng.integers(top + 20, h - bottom - 20))
        x2, y2 = x1 + int(rng.integers(-120, 120)), y1 + int(rng.integers(-120, 120))
        cv2.line(card, (x1, y1), (x2, y2), (235, 235, 235), 1)
    return card


def place_on_table(
    card: np.ndarray,
    *,
    canvas: tuple[int, int] = (1200, 1600),  # width, height
    scale: float = 1.0,
    offset: tuple[int, int] | None = None,
    angle_deg: float = 0.0,
    perspective: float = 0.0,
    table_bgr: tuple[int, int, int] = (52, 58, 60),
    seed: int = 3,
) -> tuple[np.ndarray, np.ndarray]:
    """Composite the card onto a table. Returns (photo_bgr, corners[4,2] TL,TR,BR,BL)."""
    rng = np.random.default_rng(seed)
    cw, ch = canvas
    photo = np.zeros((ch, cw, 3), dtype=np.uint8)
    photo[:, :] = table_bgr
    photo = np.clip(photo.astype(np.int16) + rng.integers(-3, 4, size=photo.shape), 0, 255).astype(np.uint8)

    h, w = card.shape[:2]
    tw, th = w * scale, h * scale
    if offset is None:
        ox, oy = (cw - tw) / 2.0, (ch - th) / 2.0
    else:
        ox, oy = offset
    dst = np.array([[ox, oy], [ox + tw, oy], [ox + tw, oy + th], [ox, oy + th]], dtype=np.float32)
    if perspective:
        dst[0, 0] += perspective * tw
        dst[1, 0] -= perspective * tw
    if angle_deg:
        centre = dst.mean(axis=0)
        theta = np.deg2rad(angle_deg)
        rot = np.array([[np.cos(theta), -np.sin(theta)], [np.sin(theta), np.cos(theta)]], dtype=np.float32)
        dst = (dst - centre) @ rot.T + centre
    src = np.array([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]], dtype=np.float32)
    m = cv2.getPerspectiveTransform(src, dst.astype(np.float32))
    warped = cv2.warpPerspective(card, m, (cw, ch), flags=cv2.INTER_LINEAR)
    mask = cv2.warpPerspective(np.full((h, w), 255, dtype=np.uint8), m, (cw, ch))
    photo[mask > 127] = warped[mask > 127]
    return photo, dst


def add_glare(photo: np.ndarray, centre: tuple[int, int], radius: int) -> np.ndarray:
    out = photo.copy()
    cv2.circle(out, centre, radius, (255, 255, 255), -1)
    return out


def add_shadow(photo: np.ndarray, rect: tuple[int, int, int, int], strength: float = 0.25) -> np.ndarray:
    out = photo.copy()
    x, y, w, h = rect
    out[y : y + h, x : x + w] = (out[y : y + h, x : x + w].astype(np.float32) * strength).astype(np.uint8)
    return out


def to_jpeg_bytes(bgr: np.ndarray, quality: int = 92, exif: bytes | None = None) -> bytes:
    img = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
    buf = io.BytesIO()
    if exif is not None:
        img.save(buf, format="JPEG", quality=quality, exif=exif)
    else:
        img.save(buf, format="JPEG", quality=quality)
    return buf.getvalue()


def to_pil(bgr: np.ndarray) -> Image.Image:
    return Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
