"""Card localisation and centering, checked against generated photos with known geometry.

These are geometry checks on synthetic images. They show the measurement code
recovers what was drawn; they say nothing about grading accuracy on real cards.
"""

from __future__ import annotations

import cv2
import numpy as np
import pytest

import synth
from card_geometry import localize_card, rectified_sigma_px, rectify
from centering_v2 import analyze_centering_v2

PLACEMENTS = [
    dict(scale=1.3),
    dict(scale=1.3, angle_deg=3),
    dict(scale=1.2, angle_deg=-11),
    dict(scale=1.1, angle_deg=25),
    dict(scale=1.2, perspective=0.04),
    dict(scale=1.2, angle_deg=6, perspective=0.03),
    dict(scale=0.8, offset=(90, 140)),
]


def _measure(card, *, is_front=True, **placement):
    photo, truth = synth.place_on_table(card, **placement)
    loc = localize_card(photo)
    assert loc.found, loc.reason
    raw = rectify(photo, loc.corners)
    centering = analyze_centering_v2(
        raw, is_front=is_front, outer_sigma_px=rectified_sigma_px(loc, raw.shape[1]), edge_observed=loc.edge_observed
    )
    return loc, truth, raw, centering


@pytest.mark.parametrize("placement", PLACEMENTS)
@pytest.mark.parametrize("kind", ["front", "back", "dark-border"])
def test_corners_are_found_within_the_reported_uncertainty(placement, kind):
    card = {
        "front": synth.make_card(),
        "back": synth.make_card(back=True),
        "dark-border": synth.make_card(border_bgr=(30, 30, 34)),
    }[kind]
    photo, truth = synth.place_on_table(card, **placement)
    loc = localize_card(photo)
    assert loc.found and loc.edge_observed
    error = float(np.max(np.linalg.norm(loc.corners - truth, axis=1)))
    assert loc.sigma_px is not None and loc.sigma_px >= 0.5  # never claims sub-half-pixel certainty
    assert error <= 2.0, f"corner error {error:.2f} px"
    assert error <= 4.0 * loc.sigma_px
    assert loc.sigma_mm() is not None and loc.sigma_mm() < 0.2


def test_rectified_crop_is_a_plain_warp_of_the_photo(front_card, front_photo):
    photo, _ = front_photo
    loc = localize_card(photo)
    raw = rectify(photo, loc.corners)
    assert raw.shape[:2] == (1400, 1002)
    reference = cv2.resize(front_card, (1002, 1400), interpolation=cv2.INTER_LINEAR)
    inner = (slice(40, -40), slice(40, -40))
    diff = np.abs(raw[inner].astype(np.int16) - reference[inner].astype(np.int16))
    # Same picture, and nothing was smoothed away: fine detail energy is kept.
    assert float(np.median(diff)) <= 6.0
    lap_raw = cv2.Laplacian(cv2.cvtColor(raw, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var()
    lap_ref = cv2.Laplacian(cv2.cvtColor(reference, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var()
    assert lap_raw >= 0.5 * lap_ref


@pytest.mark.parametrize(
    "border,expected_lr,expected_tb,placement",
    [
        ((40, 40, 40, 40), 50.0, 50.0, dict(scale=1.3)),
        ((44, 36, 40, 40), 55.0, 50.0, dict(scale=1.3)),
        ((48, 32, 40, 40), 60.0, 50.0, dict(scale=1.3)),
        ((40, 40, 56, 24), 50.0, 70.0, dict(scale=1.3)),
        ((52, 28, 40, 40), 65.0, 50.0, dict(scale=1.3, angle_deg=7, perspective=0.03)),
        ((48, 32, 40, 40), 60.0, 50.0, dict(scale=1.1, angle_deg=-20)),
    ],
)
def test_centering_ratio_is_recovered_inside_its_own_interval(border, expected_lr, expected_tb, placement):
    _, _, _, c = _measure(synth.make_card(border=border), **placement)
    assert c["status"] == "measured"
    lr, tb = c["measurement"]["leftRight"], c["measurement"]["topBottom"]
    assert abs(lr["ratio"] - expected_lr) <= 1.0
    assert abs(tb["ratio"] - expected_tb) <= 1.0
    assert lr["low"] <= expected_lr <= lr["high"]
    assert tb["low"] <= expected_tb <= tb["high"]
    assert c["scoreLow"] <= c["score"] <= c["scoreHigh"]
    assert c["scoreHigh"] - c["scoreLow"] <= 2.0
    assert all(v is not None and 0 < v < 0.3 for v in c["measurement"]["sigmaMm"].values())


def test_off_centre_scores_lower_than_centred():
    centred = _measure(synth.make_card(border=(40, 40, 40, 40)), scale=1.3)[3]
    off = _measure(synth.make_card(border=(56, 24, 40, 40)), scale=1.3)[3]
    assert centred["score"] == 10.0
    assert off["score"] <= 7.0


def test_back_layout_uses_the_looser_back_standard():
    front = _measure(synth.make_card(border=(48, 32, 40, 40)), scale=1.3)[3]
    back = _measure(synth.make_card(border=(48, 32, 40, 40), back=True), is_front=False, scale=1.3)[3]
    assert back["status"] == "measured"
    assert abs(back["measurement"]["leftRight"]["ratio"] - 60.0) <= 1.0
    assert back["measurement"]["layout"] == "back"
    assert back["score"] > front["score"]


def test_borderless_art_is_withheld_not_scored_as_perfect():
    _, _, _, c = _measure(synth.make_card(borderless=True), scale=1.3)
    assert c["status"] == "withheld"
    assert c["score"] is None and c["scoreLow"] is None and c["scoreHigh"] is None
    assert "no plain border" in c["reason"]


def test_centering_is_withheld_when_the_cut_edge_was_not_observed(front_card):
    raw = cv2.resize(front_card, (1002, 1400))
    c = analyze_centering_v2(raw, is_front=True, outer_sigma_px=None, edge_observed=False)
    assert c["status"] == "withheld"
    assert c["score"] is None
    assert "not visible" in c["reason"]


def test_a_reflection_over_a_border_withholds_centering(front_card):
    raw = cv2.resize(front_card, (1002, 1400))
    mask = np.zeros(raw.shape[:2], dtype=np.uint8)
    mask[:, :140] = 255  # the whole left border is under a reflection
    c = analyze_centering_v2(raw, is_front=True, outer_sigma_px=0.6, edge_observed=True, exclude_mask=mask)
    assert c["status"] == "withheld"
    assert "reflection" in c["reason"].lower()


def test_worn_edges_do_not_turn_a_bordered_card_into_borderless():
    worn = synth.make_card(border=(48, 32, 40, 40), edge_whitening=("top", "left"), corner_whitening=("top-left",))
    _, _, _, c = _measure(worn, scale=1.3)
    assert c["status"] == "measured"
    assert abs(c["measurement"]["leftRight"]["ratio"] - 60.0) <= 1.5


def test_a_photo_already_cropped_to_the_card_reports_no_observed_edge(front_card):
    cropped = cv2.resize(front_card, (716, 1000))
    loc = localize_card(cropped)
    assert loc.found
    assert loc.method == "frame"
    assert loc.edge_observed is False
    assert loc.sigma_px is None


def test_blank_and_cluttered_frames_do_not_produce_a_card():
    blank = np.full((1600, 1200, 3), 90, dtype=np.uint8)
    assert localize_card(blank).found is False
    rng = np.random.default_rng(5)
    noise = rng.integers(0, 255, size=(800, 600, 3), dtype=np.uint8)
    assert localize_card(noise).found is False


def test_localisation_is_deterministic(front_photo):
    a = localize_card(front_photo[0])
    b = localize_card(front_photo[0].copy())
    assert np.array_equal(a.corners, b.corners)
    assert a.sigma_px == b.sigma_px
