"""One definition of the crops and tensor layout the axis models see.

Training (ml/datasets/prepare_crops.py, ml/train_axis.py), evaluation
(ml/eval_report.py) and runtime inference (model_inference.py) all import
these functions, so the crop position, channel order and normalisation cannot
drift apart between them.
"""

from __future__ import annotations

import cv2
import numpy as np

INPUT_SIZE = 224
IMAGENET_MEAN = (0.485, 0.456, 0.406)
IMAGENET_STD = (0.229, 0.224, 0.225)
CORNER_RATIO = 0.2
EDGE_RATIO = 0.08
SCORE_MIN, SCORE_MAX = 1.0, 10.0
# Half-point classes 1.0, 1.5, ..., 10.0.
HALF_STEP_CLASSES = int(round((SCORE_MAX - SCORE_MIN) / 0.5)) + 1


def corner_crops(card: np.ndarray, ratio: float = CORNER_RATIO) -> dict[str, np.ndarray]:
    h, w = card.shape[:2]
    cw, ch = max(32, int(w * ratio)), max(32, int(h * ratio))
    return {
        "tl": card[0:ch, 0:cw],
        "tr": card[0:ch, w - cw : w],
        "bl": card[h - ch : h, 0:cw],
        "br": card[h - ch : h, w - cw : w],
    }


def edge_crops(card: np.ndarray, ratio: float = EDGE_RATIO) -> dict[str, np.ndarray]:
    h, w = card.shape[:2]
    t = max(12, int(min(h, w) * ratio))
    return {
        "top": card[0:t, :],
        "bottom": card[h - t : h, :],
        "left": card[:, 0:t],
        "right": card[:, w - t : w],
    }


def surface_crop(card: np.ndarray) -> np.ndarray:
    """The surface model sees the whole rectified card face."""
    return card


def axis_crops(axis: str, card: np.ndarray) -> dict[str, np.ndarray]:
    if axis == "corners":
        return corner_crops(card)
    if axis == "edges":
        return edge_crops(card)
    if axis == "surface":
        return {"full": surface_crop(card)}
    raise ValueError(f"unknown axis: {axis}")


def to_tensor(bgr: np.ndarray, size: int = INPUT_SIZE) -> np.ndarray:
    """BGR uint8 crop to a float32 NCHW tensor: RGB order, 0..1, ImageNet normalised."""
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    if rgb.shape[0] != size or rgb.shape[1] != size:
        rgb = cv2.resize(rgb, (size, size), interpolation=cv2.INTER_AREA)
    x = rgb.astype(np.float32) / 255.0
    x = (x - np.array(IMAGENET_MEAN, dtype=np.float32)) / np.array(IMAGENET_STD, dtype=np.float32)
    return np.transpose(x, (2, 0, 1))[None, ...].astype(np.float32)


def class_index_to_score(index: int, classes: int) -> float:
    """Map an argmax class index to a 1..10 score. Never leaves the scale."""
    if classes <= 1:
        raise ValueError("a classification head needs at least two classes")
    if classes == HALF_STEP_CLASSES:
        score = SCORE_MIN + 0.5 * index
    else:
        score = SCORE_MIN + (index / (classes - 1)) * (SCORE_MAX - SCORE_MIN)
    return float(min(SCORE_MAX, max(SCORE_MIN, score)))


def snap_half(score: float) -> float:
    return float(min(SCORE_MAX, max(SCORE_MIN, round(float(score) * 2.0) / 2.0)))
