"""Image intake: size caps, metadata stripping, temporary files."""

from __future__ import annotations

import base64
import io
import os

import numpy as np
import pytest
from PIL import Image

import image_intake
import synth
from service_errors import ServiceError

MB = 1024 * 1024


def _jpeg_with_exif(orientation: int | None = None) -> bytes:
    img = Image.fromarray(np.full((120, 200, 3), (200, 40, 40), dtype=np.uint8))
    exif = Image.Exif()
    exif[0x010F] = "InventedCameraCo"  # Make
    exif[0x0132] = "2026:01:02 03:04:05"  # DateTime
    if orientation is not None:
        exif[0x0112] = orientation
    gps = exif.get_ifd(0x8825)
    gps[1] = "N"
    gps[2] = (12.0, 34.0, 56.0)
    gps[3] = "E"
    gps[4] = (98.0, 7.0, 6.0)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=90, exif=exif.tobytes())
    return buf.getvalue()


def test_byte_cap_rejects_before_decoding():
    data = b"\xff\xd8" + b"0" * 5000
    with pytest.raises(ServiceError) as err:
        image_intake.load_image(data, max_bytes=4096, max_pixels=10**9)
    assert err.value.code == "image_too_large"
    assert err.value.status == 413
    assert err.value.detail["limit"] == "bytes"
    assert err.value.detail["actualBytes"] == len(data)
    assert err.value.detail["maxBytes"] == 4096


def test_pixel_cap_rejects_a_small_file_that_decodes_huge():
    # A flat 6000 x 5000 PNG is a few kilobytes on disk and 90 MB decoded.
    buf = io.BytesIO()
    Image.new("L", (6000, 5000), 128).save(buf, format="PNG")
    data = buf.getvalue()
    assert len(data) < 200_000
    with pytest.raises(ServiceError) as err:
        image_intake.load_image(data, max_bytes=12 * MB, max_pixels=10_000_000)
    assert err.value.code == "image_too_large"
    assert err.value.detail["limit"] == "pixels"
    assert err.value.detail["actualPixels"] == 30_000_000
    assert err.value.detail["maxPixels"] == 10_000_000


def test_exif_and_gps_are_gone_from_the_loaded_image_and_any_reencode():
    data = _jpeg_with_exif()
    assert b"InventedCameraCo" in data
    source = Image.open(io.BytesIO(data))
    assert source.getexif().get_ifd(0x8825), "fixture must really carry GPS"

    photo = image_intake.load_image(data, max_bytes=MB, max_pixels=10**7)
    assert photo.had_exif is True
    assert photo.had_gps is True
    assert dict(photo.image.getexif()) == {}
    assert not photo.image.info.get("exif")

    url = image_intake.encode_jpeg_data_url(photo.image)
    out = base64.b64decode(url.split(",", 1)[1])
    assert b"InventedCameraCo" not in out
    assert b"Exif" not in out
    assert dict(Image.open(io.BytesIO(out)).getexif()) == {}


def test_exif_orientation_is_applied_then_dropped():
    photo = image_intake.load_image(_jpeg_with_exif(orientation=6), max_bytes=MB, max_pixels=10**7)
    assert photo.orientation_applied is True
    assert (photo.width, photo.height) == (120, 200)  # stored 200 x 120, shown rotated
    assert 0x0112 not in photo.image.getexif()


def test_undecodable_bytes_and_bad_base64():
    with pytest.raises(ServiceError) as err:
        image_intake.load_image(b"this is not an image at all", max_bytes=MB, max_pixels=10**7)
    assert err.value.code == "image_undecodable"
    with pytest.raises(ServiceError) as err:
        image_intake.decode_base64_image("@@@ not base64 @@@")
    assert err.value.code == "image_undecodable"
    with pytest.raises(ServiceError) as err:
        image_intake.decode_base64_image("")
    assert err.value.code == "image_missing"


def test_truncated_jpeg_is_undecodable(front_photo):
    data = synth.to_jpeg_bytes(front_photo[0])
    with pytest.raises(ServiceError) as err:
        image_intake.load_image(data[: len(data) // 3], max_bytes=12 * MB, max_pixels=10**8)
    assert err.value.code == "image_undecodable"


def test_heic_without_a_decoder_is_named_not_guessed(monkeypatch):
    monkeypatch.setattr(image_intake, "_register_heif", lambda: False)
    data = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic" + b"\x00" * 64
    with pytest.raises(ServiceError) as err:
        image_intake.load_image(data, max_bytes=MB, max_pixels=10**7)
    assert err.value.code == "image_format_unsupported"
    assert err.value.status == 415


def test_temp_photo_is_deleted_on_success_and_on_error(tmp_path):
    img = Image.new("RGB", (40, 60), (10, 20, 30))
    with image_intake.temp_photo(img, tmp_path) as path:
        assert path.exists()
        assert oct(path.stat().st_mode & 0o777) == "0o600"
    assert not path.exists()

    with pytest.raises(RuntimeError):
        with image_intake.temp_photo(img, tmp_path) as path2:
            raise RuntimeError("the consumer failed")
    assert not path2.exists()
    assert list(tmp_path.iterdir()) == []


def test_purge_removes_only_files_older_than_the_limit(tmp_path):
    old = tmp_path / "scan_old.jpg"
    new = tmp_path / "scan_new.jpg"
    old.write_bytes(b"x")
    new.write_bytes(b"y")
    os.utime(old, (1_000, 1_000))
    os.utime(new, (1_290, 1_290))
    removed = image_intake.purge_stale_temp(tmp_path, 300, now=1_300.0)
    assert removed == 1
    assert not old.exists() and new.exists()
    assert image_intake.purge_stale_temp(tmp_path / "missing", 300, now=1_300.0) == 0
