"""
ONNX specialist inference for corners / edges / surface.

The shipped ONNX files were trained on a synthetic bootstrap only (see
models/model_card.json), so by default they run in shadow mode: their output is
reported next to the classical score but never changes it. A model becomes
"active" only when its model card records an evaluation on real, held-out,
labelled cards and SCANNER_ONNX_MODE=active is set.
"""

from __future__ import annotations

import hashlib
import json
import os
import threading
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from crop_spec import (
    SCORE_MAX,
    SCORE_MIN,
    axis_crops,
    class_index_to_score,
    snap_half,
    to_tensor,
)

MODELS_DIR = Path(os.environ.get("SCANNER_MODELS_DIR") or (Path(__file__).resolve().parent / "models"))
AXES = ("corners", "edges", "surface")

_SESSIONS: dict[str, Any] = {}
_HASHES: dict[str, str] = {}
_ORT_AVAILABLE: bool | None = None
_SESSION_LOCK = threading.Lock()


def _ort():
    global _ORT_AVAILABLE
    if _ORT_AVAILABLE is False:
        return None
    try:
        import onnxruntime as ort  # type: ignore

        _ORT_AVAILABLE = True
        return ort
    except Exception:
        _ORT_AVAILABLE = False
        return None


def models_available() -> dict[str, bool]:
    return {name: (MODELS_DIR / f"{name}.onnx").exists() for name in (*AXES, "segmentation")}


def model_version(name: str) -> str | None:
    """Content hash of the model file, so a swapped file is visible in every response."""
    path = MODELS_DIR / f"{name}.onnx"
    if not path.exists():
        return None
    key = f"{path}:{path.stat().st_mtime_ns}:{path.stat().st_size}"
    if key not in _HASHES:
        h = hashlib.sha256()
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                h.update(chunk)
        _HASHES[key] = "sha256:" + h.hexdigest()[:12]
    return _HASHES[key]


def load_model_card() -> dict[str, Any]:
    path = MODELS_DIR / "model_card.json"
    if not path.exists():
        return {"models": {}}
    try:
        data = json.loads(path.read_text())
        return data if isinstance(data, dict) else {"models": {}}
    except (OSError, ValueError):
        return {"models": {}}


def held_out_evaluation(name: str) -> dict[str, Any] | None:
    """The recorded real held-out evaluation for a model, or None when there is none."""
    entry = (load_model_card().get("models") or {}).get(name) or {}
    ev = entry.get("heldOutEvaluation")
    if not isinstance(ev, dict):
        return None
    if ev.get("labelSource") != "real" or int(ev.get("specimens") or 0) <= 0:
        return None
    if entry.get("modelVersion") != model_version(name):
        # The evaluation was recorded for a different file.
        return None
    return ev


def requested_mode() -> str:
    mode = (os.environ.get("SCANNER_ONNX_MODE") or "shadow").strip().lower()
    return mode if mode in ("shadow", "active", "off") else "shadow"


def axis_mode(axis: str) -> str:
    """off | shadow | active for one axis model."""
    mode = requested_mode()
    if mode == "off" or not (MODELS_DIR / f"{axis}.onnx").exists() or _ort() is None:
        return "off"
    if mode == "active" and held_out_evaluation(axis) is not None:
        return "active"
    return "shadow"


def _get_session(name: str):
    path = MODELS_DIR / f"{name}.onnx"
    if not path.exists():
        return None
    key = str(path)
    with _SESSION_LOCK:
        if key in _SESSIONS:
            return _SESSIONS[key]
        ort = _ort()
        if ort is None:
            return None
        sess = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
        _SESSIONS[key] = sess
    return sess


def _softmax(x: np.ndarray) -> np.ndarray:
    x = x - np.max(x)
    e = np.exp(x)
    return e / (np.sum(e) + 1e-8)


def decode_output(out: np.ndarray) -> tuple[float, float | None]:
    """Model output to (score on 1..10, confidence or None).

    A single regression value carries no confidence of its own, so none is
    reported. Class heads report the winning probability.
    """
    out = np.asarray(out, dtype=np.float32).reshape(-1)
    if out.size == 1:
        return float(np.clip(out[0], SCORE_MIN, SCORE_MAX)), None
    probs = _softmax(out)
    idx = int(np.argmax(probs))
    return class_index_to_score(idx, int(out.size)), float(probs[idx])


def load_calibration(axis: str) -> dict[str, Any] | None:
    """A calibration curve fitted on the validation split of real cards, or None.

    The test split is reserved for ml/eval_report.py, so a curve fitted on it (or
    on an unnamed "held-out" set) is ignored, as are identity placeholders and
    curves that are not monotonic.
    """
    for path in (MODELS_DIR / f"{axis}_calibration.json", MODELS_DIR / "calibration.json"):
        if not path.exists():
            continue
        try:
            data = json.loads(path.read_text())
        except (OSError, ValueError):
            continue
        if data.get("status") != "fitted" or data.get("fittedOn") != "validation":
            continue
        bins = data.get("bins") or []
        try:
            xs = [float(b["x"]) for b in bins]
            ys = [float(b["y"]) for b in bins]
        except (KeyError, TypeError, ValueError):
            continue
        if len(xs) < 2 or any(b <= a for a, b in zip(xs, xs[1:])) or any(b < a for a, b in zip(ys, ys[1:])):
            continue
        if min(ys) < SCORE_MIN or max(ys) > SCORE_MAX:
            continue
        return {"xs": xs, "ys": ys, "path": str(path)}
    return None


def _predict_score(session, bgr: np.ndarray, axis: str | None = None) -> tuple[float, float | None]:
    x = to_tensor(bgr)
    input_name = session.get_inputs()[0].name
    score, conf = decode_output(session.run(None, {input_name: x})[0])
    cal = load_calibration(axis) if axis else None
    if cal is not None:
        score = float(np.interp(score, cal["xs"], cal["ys"]))
    return snap_half(score), conf


# ── Classical baselines ───────────────────────────────────────────────────────


def _whitening_ratio(edge_bgr: np.ndarray) -> float:
    lab = cv2.cvtColor(edge_bgr, cv2.COLOR_BGR2LAB)
    L, a, b = cv2.split(lab)
    # Near-white, low chroma
    white = (L > 185) & (np.abs(a.astype(np.int16) - 128) < 18) & (np.abs(b.astype(np.int16) - 128) < 18)
    return float(np.mean(white))


def _heuristic_corners(card_bgr: np.ndarray) -> tuple[float, list[str]]:
    h, w = card_bgr.shape[:2]
    cw, ch = max(24, int(w * 0.18)), max(24, int(h * 0.18))
    regions = {
        "top-left": card_bgr[0:ch, 0:cw],
        "top-right": card_bgr[0:ch, w - cw : w],
        "bottom-left": card_bgr[h - ch : h, 0:cw],
        "bottom-right": card_bgr[h - ch : h, w - cw : w],
    }
    defects: list[str] = []
    scores: list[float] = []
    for name, roi in regions.items():
        wr = _whitening_ratio(roi)
        gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
        gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
        tip = float(np.mean(np.hypot(gx, gy)[: max(4, ch // 5), : max(4, cw // 5)]))
        tip_norm = float(np.clip(tip / 40.0, 0, 1))

        local = 10.0
        if wr > 0.12:
            local -= min(5.0, wr * 18)
            defects.append(f"{name}: corner whitening")
        elif wr > 0.05:
            local -= wr * 10
        if tip_norm < 0.25:
            local -= 1.2
            if tip_norm < 0.15:
                defects.append(f"{name}: soft/rounded corner")
        scores.append(max(1.0, local))
    return snap_half(float(np.min(scores))), defects


def _heuristic_edges(card_bgr: np.ndarray) -> tuple[float, list[str]]:
    h, w = card_bgr.shape[:2]
    t = max(6, int(min(h, w) * 0.035))
    strips = {
        "top": card_bgr[0:t, int(w * 0.1) : int(w * 0.9)],
        "bottom": card_bgr[h - t : h, int(w * 0.1) : int(w * 0.9)],
        "left": card_bgr[int(h * 0.1) : int(h * 0.9), 0:t],
        "right": card_bgr[int(h * 0.1) : int(h * 0.9), w - t : w],
    }
    defects: list[str] = []
    scores: list[float] = []
    for name, strip in strips.items():
        wr = _whitening_ratio(strip)
        local = 10.0
        if wr > 0.18:
            local -= min(5.5, wr * 16)
            defects.append(f"{name} edge: whitening")
        elif wr > 0.08:
            local -= wr * 8
        scores.append(max(1.0, local))
    return snap_half(float(np.min(scores))), defects


def _heuristic_surface(card_bgr: np.ndarray) -> tuple[float, list[str]]:
    h, w = card_bgr.shape[:2]
    m = max(8, min(h, w) // 20)
    inner = card_bgr[m : h - m, m : w - m]
    gray = cv2.cvtColor(inner, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    high = cv2.subtract(gray, blur)
    thr = float(np.percentile(np.abs(high.astype(np.float32)), 97))
    mask = (np.abs(high.astype(np.float32)) > max(thr, 12)).astype(np.uint8)
    ratio = float(np.mean(mask))
    lab = cv2.cvtColor(inner, cv2.COLOR_BGR2LAB)
    L = lab[:, :, 0].astype(np.float32)
    cloud = float(np.std(cv2.GaussianBlur(L, (31, 31), 0)))

    defects: list[str] = []
    score = 10.0
    if ratio > 0.04:
        score -= min(4.0, ratio * 40)
        defects.append("Surface scuffs / scratches detected")
    elif ratio > 0.02:
        score -= ratio * 25
    if cloud > 22:
        score -= min(2.0, (cloud - 22) / 10)
        defects.append("Possible surface clouding / print wear")
    return snap_half(max(1.0, score)), defects


def predict_classical(axis: str, card_bgr: np.ndarray) -> dict[str, Any]:
    """The classical baseline for one axis. No confidence is claimed: it is uncalibrated."""
    if axis == "corners":
        score, defects = _heuristic_corners(card_bgr)
    elif axis == "edges":
        score, defects = _heuristic_edges(card_bgr)
    elif axis == "surface":
        score, defects = _heuristic_surface(card_bgr)
    else:
        raise ValueError(f"unknown axis: {axis}")
    return {"score": score, "confidence": None, "defects": defects, "source": "classical"}


def predict_onnx(axis: str, card_bgr: np.ndarray) -> dict[str, Any] | None:
    """The ONNX specialist for one axis, or None when it cannot run."""
    if axis not in AXES:
        raise ValueError(f"unknown axis: {axis}")
    sess = _get_session(axis)
    if sess is None:
        return None
    scores: list[float] = []
    confs: list[float] = []
    for crop in axis_crops(axis, card_bgr).values():
        if crop.size == 0:
            continue
        s, cf = _predict_score(sess, crop, axis)
        scores.append(s)
        if cf is not None:
            confs.append(cf)
    if not scores:
        return None
    ev = held_out_evaluation(axis)
    return {
        "score": float(min(scores)),
        "confidence": float(np.mean(confs)) if confs else None,
        "defects": [],
        "source": "onnx",
        "version": model_version(axis),
        # Fusion weight comes from the recorded held-out evaluation, never a constant.
        "weight": float(ev.get("fusionWeight") or 0.0) if ev else 0.0,
    }


def predict_axis(axis: str, card_bgr: np.ndarray, *, allow_fallback: bool = True) -> dict[str, Any] | None:
    """ONNX prediction for an axis; the classical baseline when ONNX is unavailable."""
    try:
        pred = predict_onnx(axis, card_bgr)
    except Exception as exc:  # a broken model file must not take grading down
        print(f"[model_inference] ONNX {axis} failed: {type(exc).__name__}")
        pred = None
    if pred is not None:
        return pred
    return predict_classical(axis, card_bgr) if allow_fallback else None


def fuse(classical: float | None, onnx: dict[str, Any] | None, mode: str) -> tuple[float | None, str]:
    """Combine the classical score with an ONNX prediction. Returns (score, source)."""
    if classical is None:
        return None, "withheld"
    if onnx is None or mode != "active":
        return float(classical), "classical"
    weight = float(np.clip(onnx.get("weight") or 0.0, 0.0, 1.0))
    if weight <= 0.0:
        return float(classical), "classical"
    return round(float(classical) * (1.0 - weight) + float(onnx["score"]) * weight, 1), "classical+onnx"


def provider_report() -> list[dict[str, Any]]:
    """Per-model status for /readiness."""
    card = load_model_card().get("models") or {}
    report: list[dict[str, Any]] = []
    for name in (*AXES, "segmentation"):
        path = MODELS_DIR / f"{name}.onnx"
        entry = card.get(name) or {}
        version = model_version(name)
        if not path.exists():
            report.append({"id": f"onnx-{name}", "kind": "onnx", "ready": False, "version": None,
                           "reason": "Model file is not installed.", "experimental": True, "mode": "off", "loaded": False})
            continue
        if _ort() is None:
            report.append({"id": f"onnx-{name}", "kind": "onnx", "ready": False, "version": version,
                           "reason": "onnxruntime is not installed.", "experimental": True, "mode": "off", "loaded": False})
            continue
        loaded = True
        try:
            _get_session(name)
        except Exception as exc:
            loaded = False
            load_error = type(exc).__name__
        if name == "segmentation":
            report.append({
                "id": "onnx-segmentation", "kind": "onnx", "ready": False, "version": version,
                "reason": entry.get("reason") or "Not used. Card outlines come from classical edge fitting.",
                "experimental": True, "mode": "off", "loaded": loaded,
            })
            continue
        mode = axis_mode(name) if loaded else "off"
        validated = held_out_evaluation(name) is not None
        if not loaded:
            reason = f"Model file could not be loaded ({load_error})."
        elif mode == "active":
            reason = None
        elif validated:
            reason = "Validated, but SCANNER_ONNX_MODE is not active."
        else:
            reason = (
                "Experimental: no evaluation on real held-out graded cards. "
                + ("Runs in shadow mode and does not change scores." if mode == "shadow" else "Turned off.")
            )
        report.append({
            "id": f"onnx-{name}", "kind": "onnx", "ready": mode == "active", "version": version,
            "reason": reason, "experimental": not validated, "mode": mode, "loaded": loaded,
            "training": entry.get("training"),
        })
    return report


def provider_info() -> dict[str, Any]:
    """Compact legacy summary kept for older clients of the grading payload."""
    avail = models_available()
    return {
        "onnxRuntime": _ort() is not None,
        "models": avail,
        "modes": {axis: axis_mode(axis) for axis in AXES},
        "usingHeuristics": all(axis_mode(axis) != "active" for axis in AXES),
    }
