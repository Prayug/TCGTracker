"""HTTP contract: readiness, errors, caps, idempotency, privacy. See CONTRACT.md."""

from __future__ import annotations

import base64
import io
import json
import os
import subprocess
import sys
import uuid

import numpy as np
import pytest
from PIL import Image

import synth
from service_config import Settings

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _b64(bgr, **kwargs) -> str:
    return base64.b64encode(synth.to_jpeg_bytes(bgr, **kwargs)).decode("ascii")


def _decode_data_url(url: str) -> Image.Image:
    return Image.open(io.BytesIO(base64.b64decode(url.split(",", 1)[1])))


@pytest.fixture()
def stub_grader(monkeypatch):
    """Replace the grading pipeline with a counter so HTTP behaviour is tested alone."""
    import grading_service

    calls = []

    def fake(front, back=None, **kwargs):
        calls.append((front.size, None if back is None else back.size))
        return {"id": f"grade-{len(calls)}", "grade": None, "axes": {}, "overall": {"estimate": None, "status": "withheld"}}

    monkeypatch.setattr(grading_service, "grade_card_image", fake)
    return calls


# ── Startup, liveness, readiness ──────────────────────────────────────────────


def test_startup_needs_no_recognizer_llm_or_training_stack(tmp_path):
    code = (
        "import sys, json; import app; c = app.create_app().test_client(); "
        "h = c.get('/health'); r = c.get('/readiness'); "
        "heavy = [m for m in ('pokemon_card_recognizer', 'card_recognizer', 'ollama', 'torch', 'easyocr', 'requests') "
        "if m in sys.modules]; "
        "print(json.dumps({'health': h.status_code, 'ready': r.status_code, 'heavy': heavy}))"
    )
    env = {**os.environ, "SCANNER_TEMP_DIR": str(tmp_path / "t"), "SCANNER_INDEX_DIR": str(tmp_path / "i")}
    out = subprocess.run([sys.executable, "-c", code], cwd=ROOT, env=env, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr[-2000:]
    report = json.loads(out.stdout.strip().splitlines()[-1])
    assert report == {"health": 200, "ready": 200, "heavy": []}


def test_health_is_liveness_only(client):
    body = client.get("/health").get_json()
    assert body == {"status": "ok", "service": "card-scanner", "version": "2.0.0"}


def test_readiness_reports_each_dependency_separately(client, settings):
    body = client.get("/readiness").get_json()
    assert body["api"] is True
    assert body["version"] == "2.0.0"
    assert body["contractVersion"] == 1
    assert body["vision"] == {"ready": True, "reason": None}
    assert body["referenceIndex"] == {"pokemon": None, "onepiece": None}
    assert body["limits"] == {
        "maxBytes": settings.max_bytes,
        "maxPixels": settings.max_pixels,
        "maxRequestBytes": settings.max_request_bytes,
    }
    assert body["storage"]["persistsPhotos"] is False
    providers = {p["id"]: p for p in body["inference"]["providers"]}
    for p in providers.values():
        assert set(("id", "kind", "ready", "version", "reason")) <= set(p)
        assert p["kind"] in ("classical", "onnx", "llm")
        # A provider that is not ready always says why.
        assert p["ready"] or p["reason"]
    assert providers["classical-cv"]["ready"] is True
    assert providers["ollama-llm"]["ready"] is False
    assert body["identification"]["ocr"]["ready"] is False


def test_models_without_a_real_held_out_evaluation_stay_experimental(client):
    providers = {p["id"]: p for p in client.get("/readiness").get_json()["inference"]["providers"]}
    for axis in ("corners", "edges", "surface"):
        p = providers[f"onnx-{axis}"]
        assert p["ready"] is False
        assert p["experimental"] is True
        assert p["mode"] in ("shadow", "off")
    assert providers["classical-surface"]["experimental"] is True
    assert providers["classical-surface"]["ready"] is False


def test_readiness_reports_a_built_index(client, settings):
    from reference_index import CardRecord, build_index

    build_index(
        settings.index_dir,
        "onepiece",
        [CardRecord("X::OP01-001", "Invented Captain", "OP01", "Test Dawn", "OP01-001", "en")],
        source="test",
    )
    index = client.get("/readiness").get_json()["referenceIndex"]
    assert index["pokemon"] is None
    assert index["onepiece"]["ready"] is True
    assert index["onepiece"]["cards"] == 1
    assert index["onepiece"]["version"].startswith("idx-1-")
    assert index["onepiece"]["builtAt"].endswith("Z")


# ── Errors ────────────────────────────────────────────────────────────────────


def test_every_error_is_json_with_a_stable_code(client):
    cases = [
        (client.get("/no-such-route"), 404, "not_found"),
        (client.get("/api/grade-card"), 405, "method_not_allowed"),
        (client.post("/api/grade-card", json={}), 400, "image_missing"),
        (client.post("/api/grade-card", data="{nope", content_type="application/json"), 400, "invalid_request"),
        (client.post("/api/grade-card", json={"image": "!!!"}), 400, "image_undecodable"),
        (client.post("/api/grade-card", json={"image": base64.b64encode(b"plain text").decode()}), 400, "image_undecodable"),
        (client.post("/api/grade-card", json={"image": "AAAA"}, headers={"X-Operation-Id": "nope"}), 400, "operation_id_invalid"),
        (client.post("/api/capture-quality", json={"image": "AAAA", "side": "top"}), 400, "invalid_request"),
        (client.post("/api/grade-card-llm", json={"image": "AAAA"}), 503, "not_ready"),
    ]
    for response, status, code in cases:
        body = response.get_json()
        assert response.status_code == status, body
        assert body["success"] is False
        assert body["code"] == code
        assert isinstance(body["error"], str) and body["error"]


def test_unexpected_failure_is_a_plain_internal_error(client, monkeypatch, front_photo):
    import grading_service

    def explode(*args, **kwargs):
        raise RuntimeError("secret detail /private/path")

    monkeypatch.setattr(grading_service, "grade_card_image", explode)
    response = client.post("/api/grade-card", json={"image": _b64(front_photo[0])})
    body = response.get_json()
    assert response.status_code == 500
    assert body["code"] == "internal_error"
    assert "secret" not in json.dumps(body)


def test_identify_without_an_index_says_what_is_missing(client):
    response = client.post("/api/identify", json={"game": "pokemon", "hints": {"name": "Invented"}})
    body = response.get_json()
    assert response.status_code == 503
    assert body["code"] == "not_ready"
    assert body["missing"] == ["referenceIndex.pokemon"]
    assert body["fallback"] == "manual_lookup"


# ── Size caps ─────────────────────────────────────────────────────────────────


def test_byte_cap_over_http(tmp_path, front_photo, stub_grader):
    from app import create_app

    small = Settings(temp_dir=tmp_path / "t", index_dir=tmp_path / "i", feedback_dir=tmp_path / "f", max_bytes=20_000)
    response = create_app(small).test_client().post("/api/grade-card", json={"image": _b64(front_photo[0])})
    body = response.get_json()
    assert response.status_code == 413
    assert body["code"] == "image_too_large"
    assert body["detail"]["limit"] == "bytes"
    assert body["detail"]["maxBytes"] == 20_000
    assert stub_grader == []


def test_pixel_cap_over_http(tmp_path, front_photo, stub_grader):
    from app import create_app

    small = Settings(temp_dir=tmp_path / "t", index_dir=tmp_path / "i", feedback_dir=tmp_path / "f", max_pixels=500_000)
    c = create_app(small).test_client()
    for payload in ({"image": _b64(front_photo[0])}, {"image": _b64(front_photo[0][:400, :400]), "backImage": _b64(front_photo[0])}):
        response = c.post("/api/grade-card", json=payload)
        body = response.get_json()
        assert response.status_code == 413
        assert body["code"] == "image_too_large"
        assert body["detail"]["limit"] == "pixels"
        assert body["detail"]["actualPixels"] == 1200 * 1600
    assert stub_grader == []


def test_whole_request_cap(tmp_path):
    from app import create_app

    small = Settings(temp_dir=tmp_path / "t", index_dir=tmp_path / "i", feedback_dir=tmp_path / "f", max_request_bytes=2048)
    response = create_app(small).test_client().post("/api/grade-card", json={"image": "A" * 10_000})
    assert response.status_code == 413
    assert response.get_json()["code"] == "image_too_large"


def test_multipart_upload_is_capped_too(tmp_path, front_photo, stub_grader):
    from app import create_app

    small = Settings(temp_dir=tmp_path / "t", index_dir=tmp_path / "i", feedback_dir=tmp_path / "f", max_bytes=20_000)
    data = {"image": (io.BytesIO(synth.to_jpeg_bytes(front_photo[0])), "front.jpg")}
    response = create_app(small).test_client().post("/api/grade-card", data=data, content_type="multipart/form-data")
    assert response.status_code == 413
    assert response.get_json()["detail"]["limit"] == "bytes"


# ── Idempotency ───────────────────────────────────────────────────────────────


def test_repeat_with_the_same_operation_id_is_not_recomputed(client, front_photo, stub_grader):
    op = str(uuid.uuid4())
    payload = {"image": _b64(front_photo[0])}
    first = client.post("/api/grade-card", json=payload, headers={"X-Operation-Id": op})
    second = client.post("/api/grade-card", json=payload, headers={"X-Operation-Id": op})
    assert first.status_code == second.status_code == 200
    assert len(stub_grader) == 1
    a, b = first.get_json(), second.get_json()
    assert a["operationId"] == b["operationId"] == op
    assert a["replayed"] is False and b["replayed"] is True
    assert first.headers["X-Operation-Replayed"] == "false"
    assert second.headers["X-Operation-Replayed"] == "true"
    assert a["grading"] == b["grading"]


def _multipart(boundary: str, fields: dict[str, str], files: dict[str, bytes]) -> bytes:
    out = b""
    for name, value in fields.items():
        out += f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
    for name, data in files.items():
        out += (
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{name}.jpg"\r\n'
            "Content-Type: image/jpeg\r\n\r\n"
        ).encode() + data + b"\r\n"
    return out + f"--{boundary}--\r\n".encode()


def test_a_multipart_retry_with_a_fresh_boundary_is_replayed(client, front_photo, stub_grader):
    # Browsers and HTTP clients pick a new multipart boundary for every send, so
    # a genuine retry differs in its raw bytes. It must replay, not conflict.
    op = str(uuid.uuid4())
    jpeg = synth.to_jpeg_bytes(front_photo[0])
    responses = []
    for boundary in ("----retry-boundary-one", "----retry-boundary-two"):
        body = _multipart(boundary, {"cardName": "Invented"}, {"image": jpeg})
        responses.append(
            client.post(
                "/api/grade-card",
                data=body,
                content_type=f"multipart/form-data; boundary={boundary}",
                headers={"X-Operation-Id": op},
            )
        )
    first, second = responses
    assert first.status_code == 200, first.get_json()
    assert second.status_code == 200, second.get_json()
    assert second.get_json()["replayed"] is True
    assert len(stub_grader) == 1
    # A different photo under the same id is still a conflict.
    other = _multipart("----retry-boundary-three", {"cardName": "Invented"}, {"image": jpeg[:-200] + b"\x00" * 200})
    third = client.post(
        "/api/grade-card",
        data=other,
        content_type="multipart/form-data; boundary=----retry-boundary-three",
        headers={"X-Operation-Id": op},
    )
    assert third.status_code == 409 and third.get_json()["code"] == "operation_id_conflict"


def test_without_an_operation_id_each_request_computes(client, front_photo, stub_grader):
    payload = {"image": _b64(front_photo[0])}
    client.post("/api/grade-card", json=payload)
    body = client.post("/api/grade-card", json=payload).get_json()
    assert len(stub_grader) == 2
    assert body["operationId"] is None and body["replayed"] is False


def test_same_operation_id_with_another_body_conflicts(client, front_photo, stub_grader):
    op = str(uuid.uuid4())
    client.post("/api/grade-card", json={"image": _b64(front_photo[0])}, headers={"X-Operation-Id": op})
    response = client.post("/api/grade-card", json={"image": _b64(front_photo[0]), "cardId": "other"}, headers={"X-Operation-Id": op})
    assert response.status_code == 409
    assert response.get_json()["code"] == "operation_id_conflict"
    assert len(stub_grader) == 1


def test_a_rejected_photo_is_replayed_not_reprocessed(client, front_photo, monkeypatch):
    import grading_service

    calls = []
    real = grading_service.grade_card_image

    def counting(*args, **kwargs):
        calls.append(1)
        return real(*args, **kwargs)

    monkeypatch.setattr(grading_service, "grade_card_image", counting)
    op = str(uuid.uuid4())
    dark = (front_photo[0] * 0.12).astype(np.uint8)
    first = client.post("/api/grade-card", json={"image": _b64(dark)}, headers={"X-Operation-Id": op})
    second = client.post("/api/grade-card", json={"image": _b64(dark)}, headers={"X-Operation-Id": op})
    assert first.status_code == second.status_code == 422
    assert second.get_json()["replayed"] is True
    assert second.get_json()["correction"] == first.get_json()["correction"]
    assert len(calls) == 1


def test_identify_is_idempotent_too(client, settings):
    from reference_index import CardRecord, build_index

    build_index(settings.index_dir, "pokemon", [CardRecord("zz1-7", "Inventedmon", "zz1", "Invented Set", "7", "en")], source="test")
    op = str(uuid.uuid4())
    payload = {"game": "pokemon", "hints": {"name": "Inventedmon", "number": "7", "setCode": "zz1"}}
    first = client.post("/api/identify", json=payload, headers={"X-Operation-Id": op}).get_json()
    second = client.post("/api/scan-card", json=payload, headers={"X-Operation-Id": op})
    # The alias is a different route, so the same id there is a different request.
    assert second.status_code == 409
    third = client.post("/api/identify", json=payload, headers={"X-Operation-Id": op}).get_json()
    assert first["identification"]["status"] == "matched"
    assert third["replayed"] is True
    assert third["identification"] == first["identification"]


# ── Quality rejection ─────────────────────────────────────────────────────────


def test_quality_rejection_carries_one_correction_with_a_region(client, front_photo):
    dark = (front_photo[0] * 0.12).astype(np.uint8)
    response = client.post("/api/grade-card", json={"image": _b64(dark)})
    body = response.get_json()
    assert response.status_code == 422
    assert body["code"] == "quality_rejected"
    assert body["retakeRecommended"] is True
    assert body["acceptedSides"] == []
    correction = body["correction"]
    assert correction["code"] == "darkness"
    assert correction["side"] == "front"
    assert correction["blocking"] is True
    assert correction["regionSpace"] == "original"
    region = correction["region"]
    assert set(region) == {"x", "y", "width", "height"}
    assert all(0.0 <= region[k] <= 1.0 for k in region)
    assert "retake the front" in correction["message"]
    assert body["error"] == correction["message"]


def test_a_bad_back_keeps_the_accepted_front(client, front_photo, back_photo):
    import cv2

    blurred_back = cv2.GaussianBlur(back_photo[0], (31, 31), 0)
    response = client.post("/api/grade-card", json={"image": _b64(front_photo[0]), "backImage": _b64(blurred_back)})
    body = response.get_json()
    assert response.status_code == 422
    assert body["correction"]["side"] == "back"
    assert body["correction"]["code"] == "blur"
    assert body["acceptedSides"] == ["front"]


# ── Privacy ───────────────────────────────────────────────────────────────────


def _exif_bytes() -> bytes:
    exif = Image.Exif()
    exif[0x010F] = "InventedCameraCo"
    gps = exif.get_ifd(0x8825)
    gps[1] = "N"
    gps[2] = (12.0, 34.0, 56.0)
    return exif.tobytes()


def test_no_exif_or_gps_in_any_returned_image_and_nothing_left_on_disk(client, settings, front_photo, capsys, caplog):
    raw = synth.to_jpeg_bytes(front_photo[0], exif=_exif_bytes())
    assert b"InventedCameraCo" in raw
    payload = {"image": base64.b64encode(raw).decode("ascii")}

    quality = client.post("/api/capture-quality", json=payload).get_json()["quality"]
    graded = client.post("/api/grade-card", json=payload).get_json()["grading"]
    images = [quality["original"], quality["rectified"], graded["imageUrl"], graded["rectified"]["front"]]
    for url in images:
        decoded = base64.b64decode(url.split(",", 1)[1])
        assert b"InventedCameraCo" not in decoded
        assert b"Exif" not in decoded
        assert dict(_decode_data_url(url).getexif()) == {}

    # Nothing was written: no temp photo, no history, no feedback file.
    for folder in (settings.temp_dir, settings.feedback_dir, settings.index_dir):
        assert not folder.exists() or list(folder.iterdir()) == []
    assert client.get("/api/grading-history/anything").get_json() == {"success": True, "history": [], "count": 0}

    logged = capsys.readouterr()
    for text in (logged.out, logged.err, caplog.text):
        assert "InventedCameraCo" not in text
        assert "base64" not in text


def test_startup_purges_stale_temp_photos(tmp_path):
    from app import create_app

    temp = tmp_path / "temp"
    temp.mkdir()
    stale = temp / "scan_left_by_a_crash.jpg"
    stale.write_bytes(b"x")
    os.utime(stale, (1_000, 1_000))
    create_app(Settings(temp_dir=temp, index_dir=tmp_path / "i", feedback_dir=tmp_path / "f"))
    assert not stale.exists()


def test_feedback_is_text_only(client, settings):
    ok = client.post("/api/grading-feedback", json={"predictedDefect": "Whitening on top edge", "verdict": "reject", "side": "front"})
    assert ok.status_code == 200
    assert ok.get_json()["usedForTraining"] is False
    rows = [json.loads(line) for line in (settings.feedback_dir / "hard_negatives.jsonl").read_text().splitlines()]
    assert len(rows) == 1
    assert rows[0]["predictedDefect"] == "Whitening on top edge"
    assert set(rows[0]) == {"predictedDefect", "verdict", "side", "timestamp", "officialGradeUnchanged", "usedForTraining"}

    for bad in (
        {"predictedDefect": "x", "image": "data:image/jpeg;base64,AAAA"},
        {"predictedDefect": "x", "note": "data:image/jpeg;base64,AAAA"},
        {"predictedDefect": "x", "note": "n" * 501},
        {"predictedDefect": "x", "note": {"nested": "object"}},
        {"verdict": "reject"},
    ):
        response = client.post("/api/grading-feedback", json=bad)
        assert response.status_code == 400
        assert response.get_json()["code"] == "invalid_request"
    assert len((settings.feedback_dir / "hard_negatives.jsonl").read_text().splitlines()) == 1


# ── CORS and price ────────────────────────────────────────────────────────────


def test_cors_is_off_unless_an_origin_is_allowed(client, tmp_path):
    from app import create_app

    assert "Access-Control-Allow-Origin" not in client.get("/health", headers={"Origin": "http://evil.example"}).headers
    allowed = Settings(temp_dir=tmp_path / "t", index_dir=tmp_path / "i", feedback_dir=tmp_path / "f",
                       allowed_origins=("http://localhost:5173",))
    c = create_app(allowed).test_client()
    assert c.get("/health", headers={"Origin": "http://localhost:5173"}).headers["Access-Control-Allow-Origin"] == "http://localhost:5173"
    assert "Access-Control-Allow-Origin" not in c.get("/health", headers={"Origin": "http://evil.example"}).headers


def test_no_resale_value_is_invented(client, front_photo, stub_grader):
    body = client.post("/api/grade-card", json={"image": _b64(front_photo[0]), "rawPrice": 120.0, "cardId": "zz1-7"}).get_json()
    assert body["grading"]["estimatedGradedValue"] is None
    assert body["grading"]["cardId"] == "zz1-7"
    assert body["grading"]["grade"] is None  # a withheld grade stays null on the wire
