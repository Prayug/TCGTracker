"""Perceptual signature of a rectified card, for reference-image retrieval.

Two 64-bit DCT hashes: one of the whole face and one of the artwork window.
Parallel prints that share a collector number differ in the artwork window.
The signature is evidence, never proof: photos differ from scans in light and
colour, so it only ever adds to or subtracts from text evidence.
"""

from __future__ import annotations

import cv2
import numpy as np

ART_WINDOW = (0.08, 0.10, 0.92, 0.56)  # x0, y0, x1, y1 as fractions of the card face
MATCH_BITS = 12  # Hamming distance at or below this counts as the same image
MISMATCH_BITS = 26  # at or above this counts as a different image


def _phash(gray: np.ndarray) -> int:
    small = cv2.resize(gray, (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
    dct = cv2.dct(small)[:8, :8]
    median = float(np.median(dct.ravel()[1:]))
    bits = (dct > median).ravel()
    value = 0
    for bit in bits:
        value = (value << 1) | int(bool(bit))
    return value


def signature(card_bgr: np.ndarray) -> str:
    """Hex signature `<face>:<art>` of a rectified card image."""
    gray = cv2.cvtColor(card_bgr, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape
    x0, y0, x1, y1 = ART_WINDOW
    art = gray[int(y0 * h) : int(y1 * h), int(x0 * w) : int(x1 * w)]
    return f"{_phash(gray):016x}:{_phash(art):016x}"


def distance(a: str, b: str) -> tuple[int, int] | None:
    """(face bits, art bits) Hamming distances, or None when either signature is malformed."""
    try:
        a_face, a_art = (int(part, 16) for part in a.split(":"))
        b_face, b_art = (int(part, 16) for part in b.split(":"))
    except (ValueError, AttributeError):
        return None
    return bin(a_face ^ b_face).count("1"), bin(a_art ^ b_art).count("1")
