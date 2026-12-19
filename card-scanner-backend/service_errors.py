"""Typed service errors. Every error leaves the service as JSON with a stable code."""

from __future__ import annotations

from typing import Any


class ServiceError(Exception):
    """An expected failure with a stable machine code and a plain message."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status: int = 400,
        detail: dict[str, Any] | None = None,
        extra: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.detail = detail or {}
        self.extra = extra or {}

    def to_payload(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"success": False, "code": self.code, "error": self.message}
        if self.detail:
            payload["detail"] = self.detail
        payload.update(self.extra)
        return payload


def image_missing(field: str) -> ServiceError:
    label = {"image": "front", "backImage": "back"}.get(field, field)
    return ServiceError("image_missing", f"No {label} photo was sent.", status=400, detail={"field": field})


def image_undecodable(field: str, why: str) -> ServiceError:
    return ServiceError(
        "image_undecodable",
        "That file could not be read as a photo. Retake it and try again.",
        status=400,
        detail={"field": field, "why": why},
    )


def image_format_unsupported(field: str, fmt: str) -> ServiceError:
    return ServiceError(
        "image_format_unsupported",
        f"{fmt} photos are not supported here. Send a JPEG or PNG.",
        status=415,
        detail={"field": field, "format": fmt},
    )


def _mb(n: int) -> str:
    return f"{n / (1024 * 1024):.1f} MB"


def image_too_large_bytes(field: str, actual: int, limit: int) -> ServiceError:
    return ServiceError(
        "image_too_large",
        f"Photo is {_mb(actual)}. The limit is {_mb(limit)}.",
        status=413,
        detail={"field": field, "limit": "bytes", "maxBytes": limit, "actualBytes": actual},
    )


def image_too_large_pixels(field: str, width: int, height: int, limit: int) -> ServiceError:
    return ServiceError(
        "image_too_large",
        f"Photo is {width} x {height} pixels ({width * height / 1e6:.1f} MP). "
        f"The limit is {limit / 1e6:.0f} MP.",
        status=413,
        detail={
            "field": field,
            "limit": "pixels",
            "maxPixels": limit,
            "actualPixels": width * height,
            "width": width,
            "height": height,
        },
    )


def not_ready(message: str, missing: list[str], fallback: str | None = None) -> ServiceError:
    extra: dict[str, Any] = {"missing": missing}
    if fallback:
        extra["fallback"] = fallback
    return ServiceError("not_ready", message, status=503, extra=extra)


def invalid_request(message: str, field: str | None = None) -> ServiceError:
    return ServiceError("invalid_request", message, status=400, detail={"field": field} if field else None)


class QualityRejected(ServiceError):
    """The photo cannot be graded as taken. Carries one specific correction."""

    def __init__(
        self,
        correction: dict[str, Any],
        quality: dict[str, Any] | None = None,
        accepted_sides: list[str] | None = None,
    ) -> None:
        extra: dict[str, Any] = {
            "correction": correction,
            "retakeRecommended": True,
            "acceptedSides": list(accepted_sides or []),
        }
        if quality is not None:
            extra["quality"] = quality
        super().__init__("quality_rejected", str(correction.get("message") or "Retake the photo."), status=422, extra=extra)
        self.correction = correction
