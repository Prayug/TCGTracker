"""Layouts the measurement has to survive: sideways photos, foil, dark borders, pale tables.

Generated photos with known geometry. A layout the pipeline cannot measure must
come back withheld with its reason, not as a clean score.
"""

from __future__ import annotations

import numpy as np
import pytest

import synth
from card_geometry import localize_card, rectified_sigma_px, rectify
from centering_v2 import analyze_centering_v2
from grading_service import grade_card_image

# Left border 3.0 mm, right border 5.0 mm: 62.5 / 37.5 left to right, 50 / 50 top to bottom.
OFF_CENTRE = dict(border=(30, 50, 40, 40))
TRUE_LR, TRUE_TB = 62.5, 50.0


def _centering(card, **placement):
    photo, _ = synth.place_on_table(card, **placement)
    loc = localize_card(photo)
    assert loc.found, loc.reason
    raw = rectify(photo, loc.corners)
    return analyze_centering_v2(
        raw, is_front=True, outer_sigma_px=rectified_sigma_px(loc, raw.shape[1]), edge_observed=loc.edge_observed
    )


@pytest.mark.parametrize("angle", [0, 90, 180, 270, 15, -15, 100])
def test_a_card_photographed_sideways_or_upside_down_measures_the_same(angle):
    c = _centering(synth.make_card(**OFF_CENTRE), scale=1.2, angle_deg=angle, canvas=(1600, 1600))
    assert c["status"] == "measured"
    lr, tb = c["measurement"]["leftRight"], c["measurement"]["topBottom"]
    # The long side is found whichever way the card lies, so the wide border is
    # reported on the left-right axis and never swapped onto top-bottom.
    assert abs(lr["ratio"] - TRUE_LR) <= 1.0
    assert abs(tb["ratio"] - TRUE_TB) <= 1.0
    assert lr["low"] <= TRUE_LR <= lr["high"]
    assert c["score"] == 8.0


def test_perspective_is_corrected_before_borders_are_measured():
    flat = _centering(synth.make_card(**OFF_CENTRE), scale=1.2)
    tilted = _centering(synth.make_card(**OFF_CENTRE), scale=1.2, angle_deg=4, perspective=0.08)
    assert tilted["status"] == "measured"
    assert abs(tilted["measurement"]["leftRight"]["ratio"] - TRUE_LR) <= 1.0
    # A tilted camera costs certainty, and the interval says so.
    width = lambda c: c["measurement"]["leftRight"]["high"] - c["measurement"]["leftRight"]["low"]  # noqa: E731
    assert width(tilted) >= width(flat)


def _foil_card() -> np.ndarray:
    card = synth.make_card()
    w = card.shape[1]
    rng = np.random.default_rng(5)
    window = card[120:520, 60 : w - 60].astype(np.int16)
    stripes = (np.sin(np.arange(window.shape[1]) / 6.0)[None, :, None] * 45).astype(np.int16)
    card[120:520, 60 : w - 60] = np.clip(window + stripes + rng.integers(-25, 25, window.shape), 0, 255).astype(np.uint8)
    return card


def test_a_foil_pattern_is_not_read_as_damage():
    photo, _ = synth.place_on_table(_foil_card(), scale=1.3, angle_deg=3)
    grade = grade_card_image(synth.to_pil(photo))
    assert grade["axes"]["centering"]["status"] == "measured"
    assert grade["axes"]["centering"]["score"] == 10.0
    assert grade["claims"] == []
    # The foil itself is where two photos fall short, and the report says so.
    assert "holo_scratches" in {item["kind"] for item in grade["cannotRuleOut"]}


def test_a_dark_bordered_card_on_a_dark_table_is_still_measured():
    c = _centering(synth.make_card(border_bgr=(28, 28, 30)), scale=1.3, angle_deg=2)
    assert c["status"] == "measured"
    assert abs(c["measurement"]["leftRight"]["ratio"] - 50.0) <= 1.0


def test_a_pale_table_withholds_edge_and_corner_wear_and_the_overall_estimate():
    # White wear cannot be told from a pale background, so nothing is claimed about it.
    card = synth.make_card(border_bgr=(28, 28, 30))
    photo, _ = synth.place_on_table(card, scale=1.3, angle_deg=2, table_bgr=(200, 205, 210))
    grade = grade_card_image(synth.to_pil(photo))
    for axis in ("corners", "edges"):
        entry = grade["axes"][axis]
        assert entry["status"] == "withheld" and entry["score"] is None
        assert "pale surface" in entry["reason"]
    assert grade["axes"]["centering"]["status"] == "measured"
    overall = grade["overall"]
    assert overall["status"] == "withheld"
    assert overall["estimate"] is None and overall["low"] is None and overall["high"] is None
    assert overall["axesUsed"] == []
    assert grade["grade"] is None
    assert {item["axis"] for item in overall["axesWithheld"]} == {"corners", "edges", "surface"}
