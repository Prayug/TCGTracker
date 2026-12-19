"""Optional OCR. The service runs without it.

An engine counts as available only when its package imports and its model
weights are already on disk. Weights are never downloaded from here: with no
engine, identification works from typed or client-read hints and says so.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import numpy as np

_READER: Any = None


def _easyocr_weights_dir() -> Path:
    return Path(os.environ.get("EASYOCR_MODULE_PATH") or (Path.home() / ".EasyOCR")) / "model"


def status() -> dict[str, Any]:
    if os.environ.get("SCANNER_ENABLE_OCR", "").strip().lower() not in ("1", "true", "yes", "on"):
        return {
            "ready": False,
            "engine": None,
            "reason": "OCR is off. Identification uses typed or client-read hints. Set SCANNER_ENABLE_OCR=1 to use a local engine.",
        }
    try:
        import importlib.util

        if importlib.util.find_spec("easyocr") is None:
            raise ImportError
    except ImportError:
        return {"ready": False, "engine": None, "reason": "No OCR engine is installed. Identification uses typed or client-read hints."}
    weights = _easyocr_weights_dir()
    needed = ("craft_mlt_25k.pth", "english_g2.pth")
    missing = [name for name in needed if not (weights / name).exists()]
    if missing:
        return {
            "ready": False,
            "engine": "easyocr",
            "reason": "EasyOCR is installed but its model files are not on disk. They are not downloaded automatically.",
        }
    return {"ready": True, "engine": "easyocr", "reason": None}


def read_text(card_bgr: np.ndarray) -> str | None:
    """Text from the name bar and the number strip of a rectified card, or None when OCR is unavailable."""
    global _READER
    if not status()["ready"]:
        return None
    if _READER is None:
        import easyocr  # type: ignore

        _READER = easyocr.Reader(["en"], gpu=False, download_enabled=False, verbose=False)
    h, w = card_bgr.shape[:2]
    regions = (card_bgr[: int(h * 0.13), :], card_bgr[int(h * 0.86) :, :])
    words: list[str] = []
    for region in regions:
        for _box, text, _conf in _READER.readtext(region, detail=1):
            words.append(str(text))
    return " ".join(words) if words else None
