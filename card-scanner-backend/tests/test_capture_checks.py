"""Capture checks: one specific correction, with a region, for each way a photo goes wrong."""

from __future__ import annotations

import cv2
import numpy as np
import pytest

import synth
from capture_quality import assess_capture, glare_regions
from card_geometry import localize_card, rectify

TABLE = np.array((52, 58, 60), dtype=np.int16)


def _region_ok(region) -> bool:
    return (
        set(region) == {"x", "y", "width", "height"}
        and all(0.0 <= region[k] <= 1.0 for k in region)
        and region["width"] > 0
        and region["height"] > 0
    )


def _centre(region) -> tuple[float, float]:
    return region["x"] + region["width"] / 2, region["y"] + region["height"] / 2


def test_a_good_photo_needs_no_correction(front_photo):
    q = assess_capture(front_photo[0], "front")
    assert q.ok is True
    assert q.correction is None
    assert q.surface_usable is True
    assert {c.id for c in q.checks} >= {
        "framing", "corners_visible", "blur", "resolution", "glare", "perspective",
        "darkness", "exposure", "shadow", "sleeve", "toploader", "slab",
    }
    assert all(c.status == "pass" for c in q.checks)
    payload = q.to_dict()
    assert payload["localization"]["found"] is True
    assert 0 < payload["localization"]["uncertaintyPx"] < 2
    assert 0 < payload["localization"]["uncertaintyMm"] < 0.2
    assert payload["resolution"]["pxPerMm"] == pytest.approx(13.0, abs=0.3)
    assert q.rectified_raw is not None and q.rectified_raw.shape[:2] == (1400, 1002)


def _blocking(photo, side="front"):
    q = assess_capture(photo, side)
    assert q.correction is not None
    assert _region_ok(q.correction["region"])
    assert q.correction["regionSpace"] == "original"
    assert q.correction["side"] == side
    assert f"retake the {side}" in q.correction["message"] or q.correction["code"] == "slab"
    return q


def test_darkness(front_photo):
    q = _blocking((front_photo[0] * 0.12).astype(np.uint8))
    assert q.correction["code"] == "darkness" and q.correction["blocking"] is True


def test_blur(front_photo):
    q = _blocking(cv2.GaussianBlur(front_photo[0], (31, 31), 0))
    assert q.correction["code"] == "blur" and q.correction["blocking"] is True


def test_a_sharp_plain_card_back_is_not_called_blurry(back_photo):
    # A low-texture back has little image energy however sharp it is.
    q = assess_capture(back_photo[0], "back")
    assert q.correction is None
    assert next(c for c in q.checks if c.id == "blur").status == "pass"


def test_corner_cut_off_by_the_frame(front_card):
    photo, _ = synth.place_on_table(front_card, scale=1.3, offset=(-60, 200))
    q = _blocking(photo)
    assert q.correction["code"] == "framing_clipped" and q.correction["blocking"] is True
    cx, _ = _centre(q.correction["region"])
    assert cx < 0.3  # the region points at the side that is cut off
    assert "corner is cut off" in q.correction["message"]


def test_card_too_small(front_card):
    photo, _ = synth.place_on_table(front_card, scale=0.35)
    q = _blocking(photo)
    assert q.correction["code"] == "framing_too_small" and q.correction["blocking"] is True


def test_resolution_at_card_scale(front_card):
    photo, _ = synth.place_on_table(front_card, scale=1.0)
    small = cv2.resize(photo, (300, 400), interpolation=cv2.INTER_AREA)
    q = _blocking(small)
    assert q.correction["code"] == "resolution" and q.correction["blocking"] is True
    assert "pixels per millimetre" in q.correction["message"]
    assert q.to_dict()["resolution"]["pxPerMm"] < 5


def test_glare_names_where_it_is_and_withholds_the_surface(back_photo):
    photo, corners = back_photo
    glared = synth.add_glare(photo, (int(corners[2][0] - 110), int(corners[2][1] - 130)), 90)
    q = _blocking(glared, "back")
    assert q.correction["code"] == "glare"
    assert q.correction["blocking"] is False  # the rest of the card can still be measured
    assert "lower right corner" in q.correction["message"]
    cx, cy = _centre(q.correction["region"])
    assert cx > 0.55 and cy > 0.6
    assert q.surface_usable is False
    assert q.glare_boxes_rectified


def test_shadow(front_photo):
    photo, c = front_photo
    shaded = synth.add_shadow(photo, (int(c[0][0]) - 20, int(c[0][1]) - 20, 500, 450), 0.25)
    q = _blocking(shaded)
    assert q.correction["code"] == "shadow"
    assert "upper left" in q.correction["message"]
    cx, cy = _centre(q.correction["region"])
    assert cx < 0.55 and cy < 0.5


def test_steep_perspective(front_card):
    photo, _ = synth.place_on_table(front_card, scale=1.2, perspective=0.10)
    q = _blocking(photo)
    assert q.correction["code"] == "perspective"


def test_slab_is_refused(front_card):
    slab = np.full((1350, 800, 3), 235, dtype=np.uint8)
    slab[40:300, 40:760] = (60, 60, 200)
    slab[380 : 380 + 880, 85 : 85 + 630] = front_card
    photo, _ = synth.place_on_table(slab, scale=0.95)
    q = _blocking(photo)
    assert q.correction["code"] == "slab" and q.correction["blocking"] is True


def test_top_loader_is_refused(front_card):
    holder = np.zeros((880 + 140, 630 + 130, 3), dtype=np.uint8)
    holder[:, :] = np.clip(TABLE + 14, 0, 255)
    holder[70 : 70 + 880, 65 : 65 + 630] = front_card
    cv2.rectangle(holder, (0, 0), (holder.shape[1] - 1, holder.shape[0] - 1), (150, 150, 150), 3)
    photo, _ = synth.place_on_table(holder, scale=1.15)
    q = _blocking(photo)
    assert q.correction["code"] == "toploader" and q.correction["blocking"] is True
    assert q.surface_usable is False


def test_sleeve_is_flagged(front_card):
    sleeve = np.zeros((880 + 50, 630 + 40, 3), dtype=np.uint8)
    sleeve[:, :] = np.clip(TABLE + 14, 0, 255)
    sleeve[40 : 40 + 880, 20 : 20 + 630] = front_card
    photo, _ = synth.place_on_table(sleeve, scale=1.25)
    q = _blocking(photo)
    assert q.correction["code"] == "sleeve"
    assert q.surface_usable is False


def test_white_bordered_card_is_not_mistaken_for_a_sleeve_or_glare():
    photo, _ = synth.place_on_table(synth.make_card(border_bgr=(238, 238, 238)), scale=1.3)
    q = assess_capture(photo, "front")
    assert q.correction is None
    assert q.glare_boxes_rectified == []


def test_no_card_in_frame():
    q = assess_capture(np.full((1600, 1200, 3), 90, dtype=np.uint8), "front")
    assert q.ok is False
    assert q.correction["blocking"] is True
    assert q.correction["code"] in ("no_card", "low_contrast")
    assert _region_ok(q.correction["region"])
    assert q.rectified_raw is None
    assert q.to_dict()["localization"]["found"] is False
    assert q.to_dict()["localization"]["uncertaintyPx"] is None


def test_card_filling_the_frame_asks_for_some_background(front_card):
    q = assess_capture(cv2.resize(front_card, (716, 1000)), "front")
    assert q.correction["code"] == "framing_clipped"
    assert q.correction["blocking"] is False


def test_only_one_correction_and_root_cause_first(front_photo):
    # Dark and blurred at once: light is the thing to fix first.
    bad = cv2.GaussianBlur((front_photo[0] * 0.12).astype(np.uint8), (21, 21), 0)
    q = assess_capture(bad, "front")
    assert isinstance(q.correction, dict)
    assert q.correction["code"] == "darkness"


def test_glare_regions_ignore_white_print(front_photo):
    photo, _ = front_photo
    loc = localize_card(photo)
    raw = rectify(photo, loc.corners)
    printed = raw.copy()
    cv2.putText(printed, "HP 120", (120, 150), cv2.FONT_HERSHEY_SIMPLEX, 2.0, (255, 255, 255), 5)
    boxes, covered, mask = glare_regions(printed)
    assert boxes == []
    assert covered < 0.004
    blown = raw.copy()
    cv2.circle(blown, (500, 700), 120, (255, 255, 255), -1)
    boxes, covered, mask = glare_regions(blown)
    assert len(boxes) == 1
    assert 0.02 < covered < 0.06
    assert mask[700, 500] > 0 and mask[100, 100] == 0
