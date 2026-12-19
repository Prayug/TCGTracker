"""Runtime settings for the vision service, read once from the environment."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

VERSION = "2.0.0"
CONTRACT_VERSION = 1
CLASSICAL_VERSION = f"cv-{VERSION}"

_BASE_DIR = Path(__file__).resolve().parent


def _int(env: dict[str, str], key: str, default: int, *, low: int = 1) -> int:
    raw = env.get(key)
    if raw is None or not str(raw).strip():
        return default
    try:
        return max(low, int(str(raw).strip()))
    except ValueError:
        return default


def _flag(env: dict[str, str], key: str, default: bool = False) -> bool:
    raw = env.get(key)
    if raw is None:
        return default
    return str(raw).strip().lower() in ("1", "true", "yes", "on")


@dataclass(frozen=True)
class Settings:
    # One image, after base64 decoding.
    max_bytes: int = 12 * 1024 * 1024
    # Width x height after decoding. 40 MP covers 12 and 24 MP phone cameras and
    # bounds the decoded RGB buffer at about 120 MB.
    max_pixels: int = 40_000_000
    # Whole request body (front, back and extra frames, base64 encoded).
    max_request_bytes: int = 64 * 1024 * 1024
    operation_ttl_seconds: int = 900
    operation_max_entries: int = 32
    operation_wait_ms: int = 20_000
    temp_dir: Path = field(default_factory=lambda: _BASE_DIR / "temp_uploads")
    temp_max_age_seconds: int = 300
    index_dir: Path = field(default_factory=lambda: _BASE_DIR / "index_data")
    feedback_dir: Path = field(default_factory=lambda: _BASE_DIR / "data")
    allowed_origins: tuple[str, ...] = ()
    enable_llm: bool = False

    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> "Settings":
        e = dict(os.environ if env is None else env)
        origins = tuple(
            o.strip().rstrip("/") for o in (e.get("SCANNER_ALLOWED_ORIGINS") or "").split(",") if o.strip()
        )
        return cls(
            max_bytes=_int(e, "SCANNER_MAX_IMAGE_BYTES", cls.max_bytes, low=1024),
            max_pixels=_int(e, "SCANNER_MAX_IMAGE_PIXELS", cls.max_pixels, low=10_000),
            max_request_bytes=_int(e, "SCANNER_MAX_REQUEST_BYTES", cls.max_request_bytes, low=1024),
            operation_ttl_seconds=_int(e, "SCANNER_OPERATION_TTL_SECONDS", cls.operation_ttl_seconds),
            operation_max_entries=_int(e, "SCANNER_OPERATION_MAX_ENTRIES", cls.operation_max_entries),
            operation_wait_ms=_int(e, "SCANNER_OPERATION_WAIT_MS", cls.operation_wait_ms, low=0),
            temp_dir=Path(e["SCANNER_TEMP_DIR"]) if e.get("SCANNER_TEMP_DIR") else _BASE_DIR / "temp_uploads",
            temp_max_age_seconds=_int(e, "SCANNER_TEMP_MAX_AGE_SECONDS", cls.temp_max_age_seconds),
            index_dir=Path(e["SCANNER_INDEX_DIR"]) if e.get("SCANNER_INDEX_DIR") else _BASE_DIR / "index_data",
            feedback_dir=Path(e["SCANNER_FEEDBACK_DIR"]) if e.get("SCANNER_FEEDBACK_DIR") else _BASE_DIR / "data",
            allowed_origins=origins,
            enable_llm=_flag(e, "SCANNER_ENABLE_LLM"),
        )
