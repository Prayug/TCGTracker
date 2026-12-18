"""Readiness report: separate statuses for each thing the service depends on."""

from __future__ import annotations

from typing import Any

from service_config import CLASSICAL_VERSION, CONTRACT_VERSION, VERSION, Settings


def vision_status() -> dict[str, Any]:
    """The classical pipeline needs OpenCV, NumPy and Pillow, nothing else."""
    missing: list[str] = []
    for module in ("cv2", "numpy", "PIL"):
        try:
            __import__(module)
        except Exception:
            missing.append(module)
    if missing:
        return {"ready": False, "reason": "Missing Python packages: " + ", ".join(missing) + "."}
    try:
        import grading_service  # noqa: F401
    except Exception as exc:
        return {"ready": False, "reason": f"The grading pipeline failed to load ({type(exc).__name__})."}
    return {"ready": True, "reason": None}


def llm_status(settings: Settings) -> dict[str, Any]:
    base = {"id": "ollama-llm", "kind": "llm", "experimental": True, "version": None}
    if not settings.enable_llm:
        return {**base, "ready": False, "mode": "off",
                "reason": "Disabled. Set SCANNER_ENABLE_LLM=1 to allow the local Ollama grader."}
    try:
        import ollama_grader

        version = getattr(ollama_grader, "OLLAMA_MODEL", None)
    except Exception:
        return {**base, "ready": False, "mode": "off", "reason": "The ollama package is not installed."}
    # Whether the local Ollama daemon is up is only checked when the LLM route
    # is called, so this report never blocks on another process.
    return {**base, "ready": False, "mode": "off", "version": version,
            "reason": "Enabled for the separate LLM route only. It never changes the photo grade."}


def build_readiness(settings: Settings) -> dict[str, Any]:
    import ocr_engine
    from grading_service import surface_mode
    from model_inference import provider_report
    from reference_index import GAMES, index_status

    vision = vision_status()
    providers: list[dict[str, Any]] = [
        {
            "id": "classical-cv",
            "kind": "classical",
            "ready": vision["ready"],
            "version": CLASSICAL_VERSION,
            "reason": vision["reason"],
            "experimental": False,
            "mode": "active" if vision["ready"] else "off",
            "covers": ["capture", "centering", "corners", "edges"],
        },
        {
            "id": "classical-surface",
            "kind": "classical",
            "ready": surface_mode() == "active",
            "version": CLASSICAL_VERSION,
            "reason": None if surface_mode() == "active" else (
                "Experimental: cannot tell printed lines and artwork from scratches and creases without a "
                "reference image. Runs in shadow mode; the surface axis is reported as not scored."
            ),
            "experimental": True,
            "mode": surface_mode(),
            "covers": ["surface"],
        },
    ]
    providers.extend(provider_report())
    providers.append(llm_status(settings))

    return {
        "api": True,
        "version": VERSION,
        "contractVersion": CONTRACT_VERSION,
        "vision": vision,
        "referenceIndex": {game: index_status(settings.index_dir, game) for game in GAMES},
        "inference": {"providers": providers},
        "identification": {"ocr": ocr_engine.status()},
        "limits": {
            "maxBytes": settings.max_bytes,
            "maxPixels": settings.max_pixels,
            "maxRequestBytes": settings.max_request_bytes,
        },
        "storage": {"persistsPhotos": False, "operationTtlSeconds": settings.operation_ttl_seconds},
    }
