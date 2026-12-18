"""
Vision service for TCGTracker: capture checks, card identification and photo grading.

The contract lives in CONTRACT.md. This module is HTTP only: request intake,
size caps, idempotency, error shapes. The work happens in the modules it calls.

Nothing here needs a download or another process to start. The classical
pipeline needs OpenCV, NumPy and Pillow; the reference index, ONNX models, OCR
and the local LLM are optional and reported separately by /readiness.
"""

from __future__ import annotations

import json
import logging
import os
import sys
import threading
import uuid
from datetime import datetime, timezone
from typing import Any, Callable

from flask import Flask, Response, jsonify, request
from werkzeug.exceptions import HTTPException, RequestEntityTooLarge

import image_intake
import service_errors as errors
from operation_store import OperationStore, fingerprint, normalize_operation_id
from readiness import build_readiness
from service_config import VERSION, Settings
from service_errors import ServiceError

log = logging.getLogger("card-scanner")

MAX_EXTRA_FRAMES = 8
FEEDBACK_TEXT_FIELDS = ("predictedDefect", "verdict", "category", "side", "gradingId", "note", "kind", "claimId")
FEEDBACK_MAX_CHARS = 500


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def create_app(settings: Settings | None = None, *, now: Callable[[], datetime] = _utc_now) -> Flask:
    settings = settings or Settings.from_env()
    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = settings.max_request_bytes
    app.config["SCANNER_SETTINGS"] = settings

    store = OperationStore(
        ttl_seconds=settings.operation_ttl_seconds,
        max_entries=settings.operation_max_entries,
        wait_ms=settings.operation_wait_ms,
    )
    app.extensions["operation_store"] = store
    # Grading is CPU bound and holds full-size photos in memory. One at a time
    # keeps peak memory at one request's worth however many arrive together.
    work_lock = threading.Lock()
    indexes: dict[str, Any] = {}
    indexes_lock = threading.Lock()

    # Photos left behind by a crash are removed at startup, before any request.
    image_intake.purge_stale_temp(settings.temp_dir, settings.temp_max_age_seconds)

    if settings.allowed_origins:
        from flask_cors import CORS

        CORS(
            app,
            origins=list(settings.allowed_origins),
            allow_headers=["Content-Type", "X-Operation-Id"],
            expose_headers=["X-Operation-Replayed"],
        )

    # ── Errors ────────────────────────────────────────────────────────────────

    def _operation_id_or_none() -> str | None:
        try:
            return normalize_operation_id(request.headers.get("X-Operation-Id"))
        except ServiceError:
            return None

    def _error_response(err: ServiceError) -> tuple[Response, int]:
        payload = err.to_payload()
        payload["operationId"] = _operation_id_or_none()
        return jsonify(payload), err.status

    @app.errorhandler(ServiceError)
    def _handle_service_error(err: ServiceError):
        return _error_response(err)

    @app.errorhandler(RequestEntityTooLarge)
    def _handle_too_large(_err: RequestEntityTooLarge):
        actual = request.content_length or 0
        return _error_response(
            ServiceError(
                "image_too_large",
                f"The request is larger than {settings.max_request_bytes / (1024 * 1024):.0f} MB.",
                status=413,
                detail={"limit": "bytes", "maxBytes": settings.max_request_bytes, "actualBytes": actual, "field": "request"},
            )
        )

    @app.errorhandler(HTTPException)
    def _handle_http(err: HTTPException):
        code = {404: "not_found", 405: "method_not_allowed"}.get(err.code or 500, "invalid_request")
        return _error_response(ServiceError(code, err.description or err.name, status=err.code or 500))

    @app.errorhandler(Exception)
    def _handle_unexpected(err: Exception):
        # The exception type is logged; request bodies and photos never are.
        log.error("unhandled %s in %s", type(err).__name__, request.path, exc_info=err)
        return _error_response(
            ServiceError("internal_error", "Something went wrong on our side. Nothing was stored.", status=500)
        )

    # ── Request helpers ───────────────────────────────────────────────────────

    def _json_body() -> dict[str, Any]:
        if request.mimetype == "application/json" or (not request.files and not request.form and request.get_data()):
            try:
                body = json.loads(request.get_data() or b"{}")
            except (ValueError, UnicodeDecodeError):
                raise errors.invalid_request("The request body is not valid JSON.") from None
            if not isinstance(body, dict):
                raise errors.invalid_request("The request body must be a JSON object.")
            return body
        return {}

    def _field(body: dict[str, Any], name: str, default: Any = None) -> Any:
        if name in body:
            return body[name]
        return request.form.get(name, default)

    def _image_bytes(body: dict[str, Any], name: str) -> bytes | None:
        """Raw bytes of one image field, byte-capped, or None when the field is absent."""
        if name in request.files:
            upload = request.files[name]
            if not upload.filename:
                return None
            return image_intake.read_capped(upload.stream, settings.max_bytes, name)
        raw = body.get(name)
        if raw is None or raw == "":
            return None
        if not isinstance(raw, str):
            raise errors.image_undecodable(name, "image field is not a string")
        # 4 base64 characters carry 3 bytes: reject before decoding anything.
        if len(raw) * 3 // 4 > settings.max_bytes + 1024:
            raise errors.image_too_large_bytes(name, len(raw) * 3 // 4, settings.max_bytes)
        return image_intake.decode_base64_image(raw, name)

    def _load(body: dict[str, Any], name: str, *, required: bool) -> image_intake.IntakeImage | None:
        data = _image_bytes(body, name)
        if data is None:
            if required:
                raise errors.image_missing(name)
            return None
        return image_intake.load_image(data, max_bytes=settings.max_bytes, max_pixels=settings.max_pixels, field=name)

    def _request_fingerprint() -> str:
        parts = [request.method.encode(), request.path.encode()]
        if request.mimetype != "multipart/form-data":
            parts.append(request.get_data(cache=True) or b"")
        # A multipart retry is re-encoded with a fresh boundary, so its raw bytes
        # differ: it is compared by its fields and files instead.
        for name in sorted(request.files):
            stream = request.files[name].stream
            data = stream.read()
            stream.seek(0)
            parts.extend([name.encode(), data])
        for name in sorted(request.form):
            parts.extend([name.encode(), request.form[name].encode()])
        return fingerprint(*parts)

    def _idempotent(compute: Callable[[], dict[str, Any]]) -> tuple[Response, int]:
        """Run `compute` once per X-Operation-Id. Expected failures are stored like results."""
        operation_id = normalize_operation_id(request.headers.get("X-Operation-Id"))

        def run() -> tuple[dict[str, Any], int]:
            try:
                with work_lock:
                    payload = compute()
                return {"success": True, **payload}, 200
            except ServiceError as err:
                if err.status >= 500:
                    raise
                return err.to_payload(), err.status

        payload, status, replayed = store.run(operation_id, _request_fingerprint() if operation_id else "", run)
        body = {**payload, "operationId": operation_id, "replayed": replayed}
        response = jsonify(body)
        response.headers["X-Operation-Replayed"] = "true" if replayed else "false"
        return response, status

    def _require_vision() -> None:
        from readiness import vision_status

        status = vision_status()
        if not status["ready"]:
            raise errors.not_ready(status["reason"] or "The vision pipeline is not available.", ["vision"])

    def _index_for(game: str):
        from reference_index import GAMES, ReferenceIndex, index_path, index_status

        if game not in GAMES:
            raise errors.invalid_request(f"Unknown game: {game}. Use one of {', '.join(GAMES)}.", "game")
        status = index_status(settings.index_dir, game)
        if status is None or status["cards"] == 0:
            raise errors.not_ready(
                f"No reference index has been built for {game}. Look the card up by name instead.",
                [f"referenceIndex.{game}"],
                fallback="manual_lookup",
            )
        path = index_path(settings.index_dir, game)
        stamp = (path.stat().st_mtime_ns, path.stat().st_size)
        with indexes_lock:
            cached = indexes.get(game)
            if cached is None or cached[0] != stamp:
                if cached is not None:
                    cached[1].close()
                cached = (stamp, ReferenceIndex(settings.index_dir, game))
                indexes[game] = cached
            return cached[1]

    # ── Liveness and readiness ────────────────────────────────────────────────

    @app.route("/health", methods=["GET"])
    def health():
        return jsonify({"status": "ok", "service": "card-scanner", "version": VERSION})

    @app.route("/readiness", methods=["GET"])
    def readiness():
        return jsonify(build_readiness(settings))

    @app.route("/api/reference-status", methods=["GET"])
    def reference_status():
        from reference_index import index_status

        status = index_status(settings.index_dir, "pokemon")
        return jsonify(
            {
                "success": True,
                "ready": bool(status and status["ready"]),
                "cards": status["cards"] if status else 0,
                "version": status["version"] if status else None,
                "error": None if status and status["ready"] else "No reference index has been built. See SETUP_REFERENCE.md.",
            }
        )

    # ── Capture checks ────────────────────────────────────────────────────────

    @app.route("/api/capture-quality", methods=["POST"])
    def capture_quality():
        def compute() -> dict[str, Any]:
            _require_vision()
            import cv2

            from capture_quality import assess_capture
            from extraction import pil_to_bgr

            body = _json_body()
            side = str(_field(body, "side", "front") or "front").lower()
            if side not in ("front", "back"):
                raise errors.invalid_request("side must be front or back.", "side")
            photo = _load(body, "image", required=True)
            assert photo is not None
            bgr = pil_to_bgr(photo.image)
            max_side = 2400
            if max(bgr.shape[:2]) > max_side:
                scale = max_side / max(bgr.shape[:2])
                bgr = cv2.resize(bgr, (int(bgr.shape[1] * scale), int(bgr.shape[0] * scale)), interpolation=cv2.INTER_AREA)
            capture = assess_capture(bgr, side)
            quality = capture.to_dict()
            quality["original"] = image_intake.bgr_jpeg_data_url(bgr, quality=88)
            quality["rectified"] = (
                None if capture.rectified_raw is None else image_intake.bgr_jpeg_data_url(capture.rectified_raw, quality=92)
            )
            return {"quality": quality}

        return _idempotent(compute)

    # ── Identification ────────────────────────────────────────────────────────

    def _identify():
        def compute() -> dict[str, Any]:
            from identification import build_read, identify

            body = _json_body()
            game = str(_field(body, "game", "pokemon") or "pokemon").lower()
            hints = body.get("hints") if isinstance(body.get("hints"), dict) else {}
            for key in ("number", "denominator", "setCode", "name", "language"):
                value = request.form.get(key)
                if value and key not in hints:
                    hints[key] = value
            try:
                limit = max(1, min(10, int(_field(body, "limit", 5) or 5)))
            except (TypeError, ValueError):
                raise errors.invalid_request("limit must be a number from 1 to 10.", "limit") from None

            photo = _load(body, "image", required=False)
            if photo is None and not any(hints.get(k) for k in ("number", "name")):
                raise errors.image_missing("image")
            index = _index_for(game)

            image_sig = None
            ocr_text = None
            located = None
            if photo is not None:
                _require_vision()
                import ocr_engine
                from card_geometry import localize_card, rectify
                from extraction import pil_to_bgr
                from image_signature import signature

                bgr = pil_to_bgr(photo.image)
                loc = localize_card(bgr)
                located = bool(loc.found)
                if loc.found:
                    card = rectify(bgr, loc.corners)
                    image_sig = signature(card)
                    ocr_text = ocr_engine.read_text(card)

            read = build_read(hints, ocr_text, game, image_sig)
            read["cardLocated"] = located
            result = identify(index, game, read, image_sig=image_sig, limit=limit)
            out: dict[str, Any] = {"identification": result}
            if result["status"] == "matched":
                top = result["candidates"][0]
                out["card"] = {
                    "id": top["cardId"],
                    "name": top["name"],
                    "set": top["setName"],
                    "number": top["number"] or "",
                    "confidence": top["score"],
                    "source": "reference_index",
                }
            else:
                out["message"] = result["reason"]
            return out

        return _idempotent(compute)

    app.add_url_rule("/api/identify", "identify", _identify, methods=["POST"])
    app.add_url_rule("/api/scan-card", "scan_card", _identify, methods=["POST"])

    # ── Grading ───────────────────────────────────────────────────────────────

    @app.route("/api/grade-card", methods=["POST"])
    def grade_card():
        def compute() -> dict[str, Any]:
            _require_vision()
            from grading_service import grade_card_image

            body = _json_body()
            front = _load(body, "image", required=True)
            back = _load(body, "backImage", required=False)
            assert front is not None

            extra_frames = []
            raw_extra = body.get("extraFrames") or []
            if not isinstance(raw_extra, list):
                raise errors.invalid_request("extraFrames must be a list.", "extraFrames")
            if len(raw_extra) > MAX_EXTRA_FRAMES:
                raise errors.invalid_request(f"At most {MAX_EXTRA_FRAMES} extra frames are accepted.", "extraFrames")
            for i, item in enumerate(raw_extra):
                if not isinstance(item, dict) or not isinstance(item.get("image"), str) or not item["image"]:
                    raise errors.invalid_request("Each extra frame needs a role and an image.", f"extraFrames[{i}]")
                name = f"extraFrames[{i}]"
                if len(item["image"]) * 3 // 4 > settings.max_bytes + 1024:
                    raise errors.image_too_large_bytes(name, len(item["image"]) * 3 // 4, settings.max_bytes)
                data = image_intake.decode_base64_image(item["image"], name)
                frame = image_intake.load_image(data, max_bytes=settings.max_bytes, max_pixels=settings.max_pixels, field=name)
                extra_frames.append((str(item.get("role") or "extra")[:40], frame.image))

            grading = grade_card_image(
                front.image,
                back.image if back is not None else None,
                extra_frames=extra_frames or None,
                scan_mode=str(_field(body, "scanMode", "quick") or "quick")[:20],
            )
            result = {
                **grading,
                "cardId": str(_field(body, "cardId", "") or "")[:200],
                "cardName": str(_field(body, "cardName", "") or "")[:200] or "Unknown Card",
                "game": str(_field(body, "game", "pokemon") or "pokemon")[:40],
                # Clean re-encodes of the uploads: no EXIF, GPS or other metadata.
                "imageUrl": image_intake.encode_jpeg_data_url(front.image, max_side=2000, quality=88),
                "backImageUrl": (
                    image_intake.encode_jpeg_data_url(back.image, max_side=2000, quality=88) if back is not None else ""
                ),
                "timestamp": now().strftime("%Y-%m-%dT%H:%M:%SZ"),
                # A resale value needs sold prices for this print at this grade.
                # This service has none, so it never states one.
                "estimatedGradedValue": None,
            }
            return {"grading": result}

        return _idempotent(compute)

    @app.route("/api/grading-history/<card_id>", methods=["GET"])
    def grading_history(card_id: str):
        # Graded photos are not kept here. History lives in the Node database.
        return jsonify({"success": True, "history": [], "count": 0})

    @app.route("/api/grading-feedback", methods=["POST"])
    def grading_feedback():
        body = _json_body()
        predicted = body.get("predictedDefect") or body.get("predicted_defect")
        if not isinstance(predicted, str) or not predicted.strip():
            raise errors.invalid_request("predictedDefect is required.", "predictedDefect")
        row: dict[str, Any] = {"predictedDefect": predicted.strip()[:FEEDBACK_MAX_CHARS]}
        for key, value in body.items():
            if key in ("predictedDefect", "predicted_defect"):
                continue
            if key not in FEEDBACK_TEXT_FIELDS:
                raise errors.invalid_request(
                    f"Feedback is text only. The field {key[:40]} is not accepted.", key[:40]
                )
            if value is None:
                continue
            if not isinstance(value, (str, int, float, bool)):
                raise errors.invalid_request(f"{key} must be text.", key)
            text = str(value)
            if text.startswith("data:") or len(text) > FEEDBACK_MAX_CHARS:
                raise errors.invalid_request(f"{key} is too long or is not text. Images are not accepted here.", key)
            row[key] = text
        row["timestamp"] = now().strftime("%Y-%m-%dT%H:%M:%SZ")
        row["officialGradeUnchanged"] = True
        row["usedForTraining"] = False
        settings.feedback_dir.mkdir(parents=True, exist_ok=True)
        with (settings.feedback_dir / "hard_negatives.jsonl").open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
        return jsonify({"success": True, "stored": True, "officialGradeUnchanged": True, "usedForTraining": False})

    # ── Optional local LLM grader (separate route; never changes the photo grade) ──

    @app.route("/api/grade-card-llm", methods=["POST"])
    def grade_card_llm():
        if not settings.enable_llm:
            raise errors.not_ready(
                "The local LLM grader is disabled. Use /api/grade-card.",
                ["inference.ollama-llm"],
                fallback="/api/grade-card",
            )
        try:
            from ollama_grader import OLLAMA_MODEL, grade_card_with_ollama
        except ImportError:
            raise errors.not_ready(
                "The ollama package is not installed. Use /api/grade-card.",
                ["inference.ollama-llm"],
                fallback="/api/grade-card",
            ) from None

        body = _json_body()
        front = _load(body, "image", required=True)
        back = _load(body, "backImage", required=False)
        assert front is not None
        model = str(_field(body, "model", OLLAMA_MODEL) or OLLAMA_MODEL)[:80]
        with work_lock:
            graded = grade_card_with_ollama(front.image, back.image if back is not None else None, model=model)
        if graded is None:
            raise errors.not_ready(
                "The local Ollama model did not answer. Check that Ollama is running and the model is installed.",
                ["inference.ollama-llm"],
                fallback="/api/grade-card",
            )
        return jsonify(
            {
                "success": True,
                "grading": {
                    "id": str(uuid.uuid4()),
                    "experimental": True,
                    "provider": "ollama",
                    "model": model,
                    "grade": graded.overall,
                    "centering": graded.centering,
                    "corners": graded.corners,
                    "edges": graded.edges,
                    "surface": graded.surface,
                    "confidence": graded.confidence,
                    "notes": graded.notes,
                    "limitations": graded.limitations,
                    "processingTimeMs": graded.processing_time_ms,
                    "timestamp": now().strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "estimatedGradedValue": None,
                },
            }
        )

    return app


def __getattr__(name: str) -> Any:
    # `app:app` for WSGI servers, built on first use so importing this module
    # for tests does not read the environment or touch the temp folder.
    if name == "app":
        instance = create_app()
        globals()["app"] = instance
        return instance
    raise AttributeError(name)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    port = int(os.environ.get("PORT", "5001"))
    # Loopback unless told otherwise: the Node API is the only intended caller.
    host = os.environ.get("HOST", "127.0.0.1")
    application = create_app()
    print(f"Card scanner {VERSION} on http://{host}:{port}  (readiness: /readiness)", flush=True)
    sys.stdout.flush()
    application.run(debug=False, host=host, port=port, use_reloader=False, threaded=True)
