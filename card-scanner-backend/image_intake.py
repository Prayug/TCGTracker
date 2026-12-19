"""Decode uploaded photos safely.

Order matters: the byte cap is enforced before decoding, the pixel cap is
checked from the header before any pixel is decoded, and the pixels are copied
into a fresh image so EXIF, GPS, ICC profiles, comments and thumbnails are gone
before anything else in the service can store, return or log the photo.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import io
import os
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

from PIL import Image, ImageOps, UnidentifiedImageError

import service_errors as errors

# Pillow's own bomb guard is replaced by the explicit, configurable pixel cap below.
Image.MAX_IMAGE_PIXELS = None

_GPS_IFD = 0x8825
_HEIF_BRANDS = (b"heic", b"heix", b"hevc", b"heim", b"heis", b"hevm", b"hevs", b"mif1", b"msf1", b"avif")


@dataclass
class IntakeImage:
    image: Image.Image  # RGB, upright, no metadata
    width: int
    height: int
    source_format: str
    source_bytes: int
    sha256: str
    had_exif: bool
    had_gps: bool
    orientation_applied: bool


def decode_base64_image(raw: str, field: str = "image") -> bytes:
    """Strict base64 (or data URL) to bytes."""
    if not isinstance(raw, str) or not raw.strip():
        raise errors.image_missing(field)
    text = raw.strip()
    if text.startswith("data:"):
        head, sep, body = text.partition(",")
        if not sep or ";base64" not in head:
            raise errors.image_undecodable(field, "data URL is not base64")
        text = body
    text = "".join(text.split())
    try:
        return base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError):
        raise errors.image_undecodable(field, "invalid base64") from None


def _sniff_heif(data: bytes) -> bool:
    return len(data) >= 12 and data[4:8] == b"ftyp" and data[8:12] in _HEIF_BRANDS


def _register_heif() -> bool:
    try:
        import pillow_heif  # type: ignore

        pillow_heif.register_heif_opener()
        return True
    except Exception:
        return False


def heif_supported() -> bool:
    return _register_heif()


def load_image(data: bytes, *, max_bytes: int, max_pixels: int, field: str = "image") -> IntakeImage:
    """Bytes to a clean upright RGB image, or a ServiceError with a stable code."""
    if not data:
        raise errors.image_missing(field)
    if len(data) > max_bytes:
        raise errors.image_too_large_bytes(field, len(data), max_bytes)
    if _sniff_heif(data) and not _register_heif():
        raise errors.image_format_unsupported(field, "HEIC")

    try:
        img = Image.open(io.BytesIO(data))
    except UnidentifiedImageError:
        raise errors.image_undecodable(field, "not an image") from None
    except Exception as exc:  # corrupt headers raise assorted errors
        raise errors.image_undecodable(field, type(exc).__name__) from None

    width, height = img.size
    if width <= 0 or height <= 0:
        raise errors.image_undecodable(field, "empty image")
    if width * height > max_pixels:
        raise errors.image_too_large_pixels(field, width, height, max_pixels)

    source_format = str(img.format or "unknown")
    had_exif = False
    had_gps = False
    orientation = 1
    try:
        exif = img.getexif()
        had_exif = len(exif) > 0
        orientation = int(exif.get(0x0112, 1) or 1)
        had_gps = bool(exif.get_ifd(_GPS_IFD))
    except Exception:
        pass

    try:
        img.seek(0)
        img.load()  # truncated files fail here
        upright = ImageOps.exif_transpose(img)
        rgb = upright.convert("RGB")
    except errors.ServiceError:
        raise
    except Exception as exc:
        raise errors.image_undecodable(field, type(exc).__name__) from None

    # A fresh image holds pixels only: no info dict, no EXIF, no ICC profile.
    clean = Image.new("RGB", rgb.size)
    clean.paste(rgb)
    if clean.width * clean.height > max_pixels:
        raise errors.image_too_large_pixels(field, clean.width, clean.height, max_pixels)

    return IntakeImage(
        image=clean,
        width=clean.width,
        height=clean.height,
        source_format=source_format,
        source_bytes=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        had_exif=had_exif,
        had_gps=had_gps,
        orientation_applied=orientation not in (0, 1),
    )


def read_capped(stream, max_bytes: int, field: str = "image") -> bytes:
    """Read an upload stream without ever buffering more than the cap plus one byte."""
    data = stream.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise errors.image_too_large_bytes(field, len(data), max_bytes)
    return data


def encode_jpeg_data_url(img: Image.Image, *, max_side: int | None = None, quality: int = 90) -> str:
    """JPEG data URL with no metadata. Downscaling uses area averaging only when asked."""
    out = img
    if max_side and max(out.size) > max_side:
        ratio = max_side / max(out.size)
        out = out.resize((max(1, int(out.width * ratio)), max(1, int(out.height * ratio))), Image.LANCZOS)
    buf = io.BytesIO()
    out.convert("RGB").save(buf, format="JPEG", quality=quality)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def bgr_jpeg_data_url(bgr, *, quality: int = 90) -> str:
    """JPEG data URL of an OpenCV image at its own size: no resampling, no metadata."""
    import cv2

    ok, buf = cv2.imencode(".jpg", bgr, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise ValueError("JPEG encoding failed")
    return "data:image/jpeg;base64," + base64.b64encode(buf).decode("ascii")


# ── Temporary files ───────────────────────────────────────────────────────────
# The grading path never writes a photo to disk. The optional OCR recogniser
# needs a file path, so that one path uses the helpers below.


def purge_stale_temp(directory: Path, max_age_seconds: int, *, now: float | None = None) -> int:
    """Delete temp photos older than the limit. Returns how many were removed."""
    if not directory.exists():
        return 0
    current = time.time() if now is None else now
    removed = 0
    for entry in directory.iterdir():
        if not entry.is_file():
            continue
        try:
            if current - entry.stat().st_mtime >= max_age_seconds:
                entry.unlink()
                removed += 1
        except OSError:
            continue
    return removed


@contextmanager
def temp_photo(img: Image.Image, directory: Path, max_age_seconds: int = 300) -> Iterator[Path]:
    """Write a metadata-free JPEG for a library that needs a path; always delete it."""
    directory.mkdir(parents=True, exist_ok=True)
    purge_stale_temp(directory, max_age_seconds)
    path = directory / f"scan_{uuid.uuid4().hex}.jpg"
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as handle:
            img.convert("RGB").save(handle, format="JPEG", quality=92)
        yield path
    finally:
        try:
            path.unlink()
        except FileNotFoundError:
            pass
