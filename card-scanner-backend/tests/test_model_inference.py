"""The axis models: one crop and tensor definition, honest confidence, shadow by default.

The ONNX files that ship were trained on generated images only, so these tests
check the plumbing (layout, scale, gating). They say nothing about accuracy on
real cards; that is ml/eval_report.py's job and it reports "not measured".
"""

from __future__ import annotations

import ast
import json
import shutil
from pathlib import Path

import numpy as np
import pytest

import crop_spec
import model_inference
from crop_spec import HALF_STEP_CLASSES, IMAGENET_MEAN, IMAGENET_STD, class_index_to_score, snap_half, to_tensor
from model_inference import decode_output, fuse, predict_classical

BACKEND = Path(__file__).resolve().parents[1]
AXES = ("corners", "edges", "surface")


def _on_half_step(score: float) -> bool:
    return 1.0 <= score <= 10.0 and float(score * 2).is_integer()


# ── Decoding a model output ───────────────────────────────────────────────────


def test_a_single_regression_output_claims_no_confidence():
    score, confidence = decode_output(np.array([[7.3]], dtype=np.float32))
    assert score == pytest.approx(7.3, abs=1e-5)
    # One number carries no spread. No constant stands in for a confidence.
    assert confidence is None


def test_regression_output_is_clamped_to_the_scale():
    assert decode_output(np.array([12.4]))[0] == 10.0
    assert decode_output(np.array([-3.0]))[0] == 1.0


def test_half_step_head_maps_each_class_to_its_score():
    assert HALF_STEP_CLASSES == 19
    assert [class_index_to_score(i, 19) for i in (0, 1, 17, 18)] == [1.0, 1.5, 9.5, 10.0]
    # Every index of the half-step head lands on a half step inside the scale.
    assert all(_on_half_step(class_index_to_score(i, 19)) for i in range(19))


def test_other_class_counts_span_the_scale_and_never_leave_it():
    assert class_index_to_score(0, 10) == 1.0
    assert class_index_to_score(9, 10) == 10.0
    assert class_index_to_score(40, 10) == 10.0
    assert class_index_to_score(-3, 10) == 1.0
    with pytest.raises(ValueError):
        class_index_to_score(0, 1)


def test_a_class_head_reports_the_winning_probability():
    logits = np.zeros(19, dtype=np.float32)
    logits[16] = 4.0  # class 16 is 9.0
    score, confidence = decode_output(logits)
    assert score == 9.0
    expected = float(np.exp(4.0) / (np.exp(4.0) + 18.0))
    assert confidence == pytest.approx(expected, abs=1e-4)


def test_snap_half_rounds_and_clamps():
    assert [snap_half(v) for v in (0.2, 7.24, 7.26, 9.75, 11.0)] == [1.0, 7.0, 7.5, 10.0, 10.0]


# ── One tensor layout for training and runtime ────────────────────────────────


def test_tensor_is_rgb_channel_first_and_imagenet_normalised():
    blue_bgr = np.zeros((224, 224, 3), dtype=np.uint8)
    blue_bgr[:, :, 0] = 255  # OpenCV order: channel 0 is blue
    x = to_tensor(blue_bgr)
    assert x.shape == (1, 3, 224, 224) and x.dtype == np.float32
    # Red and green are 0, blue is 1, each normalised with its own mean and std.
    assert x[0, 0, 0, 0] == pytest.approx((0.0 - IMAGENET_MEAN[0]) / IMAGENET_STD[0], abs=1e-5)
    assert x[0, 1, 0, 0] == pytest.approx((0.0 - IMAGENET_MEAN[1]) / IMAGENET_STD[1], abs=1e-5)
    assert x[0, 2, 0, 0] == pytest.approx((1.0 - IMAGENET_MEAN[2]) / IMAGENET_STD[2], abs=1e-5)


def test_any_crop_is_resized_to_the_model_input():
    strip = np.full((70, 880, 3), 128, dtype=np.uint8)
    assert to_tensor(strip).shape == (1, 3, 224, 224)


def test_crops_sit_where_the_runtime_looks(front_card):
    h, w = front_card.shape[:2]
    corners = crop_spec.corner_crops(front_card)
    assert set(corners) == {"tl", "tr", "bl", "br"}
    ch, cw = corners["tl"].shape[:2]
    assert (ch, cw) == (int(h * crop_spec.CORNER_RATIO), int(w * crop_spec.CORNER_RATIO))
    assert np.array_equal(corners["br"], front_card[h - ch :, w - cw :])
    edges = crop_spec.edge_crops(front_card)
    t = int(min(h, w) * crop_spec.EDGE_RATIO)
    assert edges["top"].shape[:2] == (t, w) and edges["left"].shape[:2] == (h, t)
    assert np.array_equal(edges["right"], front_card[:, w - t :])
    assert crop_spec.axis_crops("surface", front_card)["full"] is front_card
    with pytest.raises(ValueError):
        crop_spec.axis_crops("gloss", front_card)


def _imports_from(path: Path, module: str) -> set[str]:
    names: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.ImportFrom) and node.module == module:
            names.update(alias.name for alias in node.names)
    return names


def _float_literals(path: Path) -> set[float]:
    return {
        node.value
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.Constant) and isinstance(node.value, float)
    }


def test_training_and_runtime_share_one_crop_and_tensor_definition():
    from ml.datasets import prepare_crops

    # Same function objects, not look-alike copies.
    assert prepare_crops.axis_crops is crop_spec.axis_crops
    assert model_inference.axis_crops is crop_spec.axis_crops
    assert model_inference.to_tensor is crop_spec.to_tensor

    # The trainer needs torch, which the service does not install, so it is
    # read as source: it must take its input size and normalisation from
    # crop_spec and must not carry its own copy of the constants.
    trainer = BACKEND / "ml" / "train_axis.py"
    assert {"IMAGENET_MEAN", "IMAGENET_STD", "INPUT_SIZE"} <= _imports_from(trainer, "crop_spec")
    private_copies = set(IMAGENET_MEAN) | set(IMAGENET_STD)
    for path in (trainer, BACKEND / "ml" / "export_onnx.py", BACKEND / "model_inference.py"):
        assert not (_float_literals(path) & private_copies), f"{path.name} redefines the normalisation"


# ── Classical baseline ────────────────────────────────────────────────────────


@pytest.mark.parametrize("axis", AXES)
def test_classical_baseline_scores_on_the_scale_without_a_confidence(front_card, axis):
    pred = predict_classical(axis, front_card)
    assert pred["source"] == "classical"
    assert _on_half_step(pred["score"])
    assert pred["confidence"] is None


def test_classical_baseline_reacts_to_drawn_corner_whitening(front_card):
    worn = front_card.copy()
    h, w = worn.shape[:2]
    size = int(min(h, w) * 0.12)
    worn[:size, :size] = 250
    worn[h - size :, w - size :] = 250
    assert predict_classical("corners", worn)["score"] < predict_classical("corners", front_card)["score"]


# ── Fusion ────────────────────────────────────────────────────────────────────


def test_a_shadow_model_never_changes_the_score():
    onnx = {"score": 3.0, "weight": 0.9}
    assert fuse(8.0, onnx, "shadow") == (8.0, "classical")
    assert fuse(8.0, onnx, "off") == (8.0, "classical")
    assert fuse(8.0, None, "active") == (8.0, "classical")


def test_fusion_weight_comes_from_the_recorded_evaluation():
    assert fuse(8.0, {"score": 6.0, "weight": 0.25}, "active") == (7.5, "classical+onnx")
    # No recorded weight means the model has no say, whatever the mode.
    assert fuse(8.0, {"score": 6.0, "weight": 0.0}, "active") == (8.0, "classical")
    assert fuse(8.0, {"score": 6.0}, "active") == (8.0, "classical")
    # A weight outside 0..1 is clipped, so the result stays between the inputs.
    assert fuse(8.0, {"score": 6.0, "weight": 7.0}, "active") == (6.0, "classical+onnx")


def test_a_withheld_classical_score_is_not_replaced_by_a_model():
    assert fuse(None, {"score": 9.5, "weight": 1.0}, "active") == (None, "withheld")


# ── Gating: shadow until a real held-out evaluation is recorded ───────────────


@pytest.fixture()
def models_dir(tmp_path, monkeypatch):
    """A scratch models folder holding a copy of one shipped model."""
    pytest.importorskip("onnxruntime", reason="onnxruntime is optional; the classical pipeline grades without it")
    target = tmp_path / "models"
    target.mkdir()
    shutil.copy(BACKEND / "models" / "corners.onnx", target / "corners.onnx")
    monkeypatch.setattr(model_inference, "MODELS_DIR", target)
    monkeypatch.setattr(model_inference, "_SESSIONS", {})
    monkeypatch.setattr(model_inference, "_HASHES", {})
    return target


def _write_card(models_dir: Path, evaluation: dict | None, *, version: str | None = None) -> None:
    card = {"models": {"corners": {"modelVersion": version or model_inference.model_version("corners"),
                                   "heldOutEvaluation": evaluation}}}
    (models_dir / "model_card.json").write_text(json.dumps(card), encoding="utf-8")


def test_shipped_models_stay_in_shadow_even_when_active_is_requested(monkeypatch):
    pytest.importorskip("onnxruntime", reason="onnxruntime is optional; the classical pipeline grades without it")
    monkeypatch.setenv("SCANNER_ONNX_MODE", "active")
    for axis in AXES:
        assert model_inference.held_out_evaluation(axis) is None
        assert model_inference.axis_mode(axis) == "shadow"
    monkeypatch.setenv("SCANNER_ONNX_MODE", "off")
    assert all(model_inference.axis_mode(axis) == "off" for axis in AXES)
    monkeypatch.setenv("SCANNER_ONNX_MODE", "something-else")
    assert all(model_inference.axis_mode(axis) == "shadow" for axis in AXES)


def test_a_model_turns_active_only_with_a_real_evaluation_of_this_exact_file(models_dir, monkeypatch):
    monkeypatch.setenv("SCANNER_ONNX_MODE", "active")
    real = {"labelSource": "real", "specimens": 120, "fusionWeight": 0.4}

    _write_card(models_dir, None)
    assert model_inference.axis_mode("corners") == "shadow"

    _write_card(models_dir, {**real, "labelSource": "synthetic"})
    assert model_inference.axis_mode("corners") == "shadow"

    _write_card(models_dir, {**real, "specimens": 0})
    assert model_inference.axis_mode("corners") == "shadow"

    # An evaluation recorded for another file does not carry over to this one.
    _write_card(models_dir, real, version="sha256:000000000000")
    assert model_inference.axis_mode("corners") == "shadow"

    _write_card(models_dir, real)
    assert model_inference.axis_mode("corners") == "active"
    # Still opt-in: the default mode keeps even a validated model in shadow.
    monkeypatch.delenv("SCANNER_ONNX_MODE")
    assert model_inference.axis_mode("corners") == "shadow"
    # A model with no file is off.
    assert model_inference.axis_mode("edges") == "off"


def test_calibration_is_used_only_when_fitted_on_held_out_data(models_dir):
    # Fitted on the validation split only: a curve fitted on the test split
    # would be scored by eval_report on the very cards it was fitted to.
    path = models_dir / "calibration.json"
    fitted = {"status": "fitted", "fittedOn": "validation",
              "bins": [{"x": 1.0, "y": 1.0}, {"x": 5.0, "y": 4.0}, {"x": 10.0, "y": 9.5}]}

    assert model_inference.load_calibration("corners") is None  # no file

    shutil.copy(BACKEND / "models" / "calibration.json", path)  # the shipped marker
    assert model_inference.load_calibration("corners") is None

    for broken in (
        {**fitted, "status": "unfitted"},
        {**fitted, "fittedOn": "training"},
        {**fitted, "fittedOn": "test"},
        {**fitted, "fittedOn": "held-out"},  # which held-out split is not said
        {**fitted, "bins": [{"x": 1.0, "y": 1.0}]},
        {**fitted, "bins": [{"x": 1.0, "y": 5.0}, {"x": 5.0, "y": 4.0}, {"x": 10.0, "y": 9.0}]},  # not monotonic
        {**fitted, "bins": [{"x": 1.0, "y": 0.0}, {"x": 10.0, "y": 12.0}]},  # leaves the scale
        {**fitted, "bins": [{"x": 5.0, "y": 4.0}, {"x": 5.0, "y": 6.0}]},  # repeated x
    ):
        path.write_text(json.dumps(broken), encoding="utf-8")
        assert model_inference.load_calibration("corners") is None

    path.write_text(json.dumps(fitted), encoding="utf-8")
    loaded = model_inference.load_calibration("corners")
    assert loaded is not None and loaded["xs"] == [1.0, 5.0, 10.0] and loaded["ys"] == [1.0, 4.0, 9.5]


def test_shipped_calibration_and_model_card_claim_nothing():
    calibration = json.loads((BACKEND / "models" / "calibration.json").read_text(encoding="utf-8"))
    assert calibration["status"] == "unfitted" and calibration["bins"] == []
    # The withdrawn MAE on crops that overlap training must not ship anywhere,
    # not even with a disclaimer beside it.
    assert set(calibration) == {"status", "fittedOn", "reason", "bins"}
    card = json.loads((BACKEND / "models" / "model_card.json").read_text(encoding="utf-8"))["models"]
    for name in (*AXES, "segmentation"):
        assert card[name]["heldOutEvaluation"] is None
        assert card[name]["training"] == "synthetic-bootstrap"
        # The card describes the file that actually ships.
        assert card[name]["modelVersion"] == model_inference.model_version(name)


# ── The ONNX specialists, run for real ────────────────────────────────────────


@pytest.mark.parametrize("axis", AXES)
def test_onnx_specialist_runs_and_reports_itself_honestly(front_card, axis):
    pytest.importorskip("onnxruntime", reason="onnxruntime is optional; the classical pipeline grades without it")
    pred = model_inference.predict_onnx(axis, front_card)
    assert pred is not None
    assert pred["source"] == "onnx"
    assert _on_half_step(pred["score"])
    # A regression head: no confidence, and certainly not a fixed 0.75.
    assert pred["confidence"] is None
    assert pred["weight"] == 0.0
    assert pred["version"].startswith("sha256:")
    # Deterministic: the same crop gives the same score.
    assert model_inference.predict_onnx(axis, front_card)["score"] == pred["score"]


def test_each_onnx_file_takes_the_tensor_the_spec_produces():
    ort = pytest.importorskip("onnxruntime", reason="onnxruntime is optional; the classical pipeline grades without it")
    for axis in AXES:
        session = ort.InferenceSession(str(BACKEND / "models" / f"{axis}.onnx"), providers=["CPUExecutionProvider"])
        (model_input,) = session.get_inputs()
        assert list(model_input.shape) == [1, 3, crop_spec.INPUT_SIZE, crop_spec.INPUT_SIZE]
        assert model_input.type == "tensor(float)"
        out = session.run(None, {model_input.name: to_tensor(np.full((300, 200, 3), 90, dtype=np.uint8))})[0]
        assert out.size == 1 and 1.0 <= float(out.reshape(-1)[0]) <= 10.0


def test_unknown_axis_is_an_error_not_a_guess(front_card):
    with pytest.raises(ValueError):
        predict_classical("gloss", front_card)
    with pytest.raises(ValueError):
        model_inference.predict_onnx("gloss", front_card)
