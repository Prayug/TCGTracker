"""The grade payload as the Node API receives it, from real pipeline runs on generated cards.

What must hold on the wire: an axis is measured or withheld, never a stand-in
number; the overall estimate says which axes fed it; each flaw is one claim with
its crop, side and severity; and no odds are stated that nothing measured.
"""

from __future__ import annotations

import base64

import pytest

import synth
from grading_service import grade_card_image

AXES = ("centering", "corners", "edges", "surface")
BASES = {"border-fit", "heuristic-band", "calibration"}


def _assert_axis_shape(entry: dict) -> None:
    assert entry["status"] in ("measured", "withheld")
    if entry["status"] == "withheld":
        assert entry["score"] is None
        assert entry["uncertainty"] is None
        assert isinstance(entry["reason"], str) and entry["reason"]
    else:
        assert 1.0 <= entry["score"] <= 10.0
        assert float(entry["score"] * 2).is_integer(), "axis scores are on half steps"
        assert entry["reason"] is None
        bound = entry["uncertainty"]
        assert bound["low"] <= entry["score"] <= bound["high"]
        assert bound["basis"] in BASES


@pytest.fixture(scope="module")
def worn_grade(back_photo):
    """A front with whitening drawn on the top left corner and along the bottom edge."""
    worn = synth.make_card(corner_whitening=("top-left",), edge_whitening=("bottom",))
    photo, _ = synth.place_on_table(worn, scale=1.3, angle_deg=3)
    return grade_card_image(synth.to_pil(photo), synth.to_pil(back_photo[0]))


@pytest.fixture(scope="module")
def glare_grade(front_photo, back_photo):
    photo = front_photo[0]
    h, w = photo.shape[:2]
    glared = synth.add_glare(photo, (int(w * 0.62), int(h * 0.70)), 150)
    return grade_card_image(synth.to_pil(glared), synth.to_pil(back_photo[0]))


# ── Axes ──────────────────────────────────────────────────────────────────────


def test_every_axis_and_side_is_measured_or_withheld(clean_grade, worn_grade, glare_grade):
    for grade in (clean_grade, worn_grade, glare_grade):
        assert set(grade["axes"]) == set(AXES)
        for axis in AXES:
            entry = grade["axes"][axis]
            _assert_axis_shape(entry)
            assert set(entry["sides"]) == {"front", "back"}
            for side in entry["sides"].values():
                _assert_axis_shape(side)
            if entry["status"] == "withheld":
                assert entry["sources"] == []


def test_a_withheld_axis_is_null_in_the_legacy_fields_too(clean_grade):
    surface = clean_grade["axes"]["surface"]
    assert surface["status"] == "withheld" and surface["score"] is None
    legacy = clean_grade["surface"]
    assert legacy["score"] is None
    assert legacy["withheld"] is True
    assert legacy["withheldReason"] == surface["reason"]
    # Measured axes mirror their score.
    for axis in ("centering", "corners", "edges"):
        assert clean_grade[axis]["score"] == clean_grade["axes"][axis]["score"]


def test_the_overall_estimate_names_exactly_what_fed_it(clean_grade, worn_grade):
    for grade in (clean_grade, worn_grade):
        overall = grade["overall"]
        measured = [axis for axis in AXES if grade["axes"][axis]["status"] == "measured"]
        withheld = [axis for axis in AXES if grade["axes"][axis]["status"] == "withheld"]
        assert overall["status"] == "measured"
        assert overall["axesUsed"] == measured
        assert [item["axis"] for item in overall["axesWithheld"]] == withheld
        assert all(item["reason"] for item in overall["axesWithheld"])
        assert overall["sidesUsed"] == ["front", "back"]
        assert overall["low"] <= overall["estimate"] <= overall["high"]
        assert grade["grade"] == overall["estimate"]
        assert "not a grade from a grading company" in overall["certification"]


def test_the_estimate_follows_the_documented_blend_of_the_axes_used(worn_grade):
    overall = worn_grade["overall"]
    scores = [worn_grade["axes"][axis]["score"] for axis in overall["axesUsed"]]
    blend = 0.25 * (sum(scores) / len(scores)) + 0.75 * min(scores)
    # Flaws can only pull the estimate down from the blend, never above it.
    assert overall["estimate"] <= round(blend, 1)
    assert overall["estimate"] >= min(scores) - 1.2
    # Worn below clean, and the wear is on the axes that were drawn on.
    assert worn_grade["axes"]["edges"]["score"] < 10.0
    assert worn_grade["axes"]["corners"]["score"] < 10.0
    assert worn_grade["axes"]["centering"]["score"] == 10.0


@pytest.fixture(scope="module")
def front_only_worn_grade():
    worn = synth.make_card(corner_whitening=("top-left",))
    photo, _ = synth.place_on_table(worn, scale=1.3, angle_deg=3)
    return grade_card_image(synth.to_pil(photo))


def test_a_one_sided_axis_reports_its_side_score_on_a_half_step(front_only_worn_grade, worn_grade):
    # Regression: a front-only corner reading of 9.3 was sent as the axis score
    # while the same axis said 9.5 for its only side.
    for grade in (front_only_worn_grade, worn_grade):
        for axis in AXES:
            entry = grade["axes"][axis]
            _assert_axis_shape(entry)
            measured_sides = [s for s in entry["sides"].values() if s is not None and s["status"] == "measured"]
            if len(measured_sides) == 1:
                assert entry["score"] == measured_sides[0]["score"]
            # The legacy mirror carries the same number as the contract field.
            assert grade[axis]["score"] == entry["score"]


def test_the_estimate_can_be_recomputed_from_the_reported_axes(front_only_worn_grade, clean_grade, worn_grade):
    # A client that applies the documented blend to the axis scores it was sent
    # gets the estimate back, unless a flaw lowered it.
    for grade in (front_only_worn_grade, clean_grade, worn_grade):
        overall = grade["overall"]
        scores = [grade["axes"][axis]["score"] for axis in overall["axesUsed"]]
        blend = round(0.25 * (sum(scores) / len(scores)) + 0.75 * min(scores), 1)
        assert overall["estimate"] <= blend
    overall = front_only_worn_grade["overall"]
    if not any(c["affectsScore"] and c["severity"] in ("moderate", "heavy", "severe") for c in front_only_worn_grade["claims"]):
        scores = [front_only_worn_grade["axes"][axis]["score"] for axis in overall["axesUsed"]]
        assert overall["estimate"] == round(0.25 * (sum(scores) / len(scores)) + 0.75 * min(scores), 1)


def test_the_same_photo_grades_the_same_every_time(front_only_worn_grade):
    worn = synth.make_card(corner_whitening=("top-left",))
    photo, _ = synth.place_on_table(worn, scale=1.3, angle_deg=3)
    again = grade_card_image(synth.to_pil(photo))
    for key in ("axes", "overall", "claims", "reflections", "cannotRuleOut", "models"):
        assert again[key] == front_only_worn_grade[key], key


def test_glare_on_a_corner_is_never_scored_as_whitening(front_photo, back_photo):
    # The brief's example: glare covers the lower right corner. The flare is
    # bright like whitening, so the corner must be left unscored, not penalised.
    photo, corners = front_photo
    glared = synth.add_glare(photo, (int(corners[2][0]) - 10, int(corners[2][1]) - 10), 90)
    grade = grade_card_image(synth.to_pil(glared), synth.to_pil(back_photo[0]))
    assert not [c for c in grade["claims"] if c["side"] == "front" and c["category"] in ("corners", "edges")]
    front_corners = grade["axes"]["corners"]["sides"]["front"]
    assert front_corners["status"] == "withheld" and front_corners["score"] is None
    assert "bottom right corner" in front_corners["reason"]
    correction = grade["capture"]["front"]["correction"]
    assert correction["code"] == "glare" and "lower right corner" in correction["message"]
    assert "retake the front" in correction["message"]
    assert any(r["side"] == "front" and r["region"]["x"] > 0.5 and r["region"]["y"] > 0.5 for r in grade["reflections"])


def test_a_withheld_surface_widens_the_range_instead_of_inventing_a_score(clean_grade):
    overall = clean_grade["overall"]
    assert "surface" not in overall["axesUsed"]
    assert overall["high"] - overall["low"] >= 2


def test_no_odds_are_stated_without_calibration(clean_grade, worn_grade):
    # A percentage per grade needs a calibration on real graded cards. None
    # exists, so the service states a range and no distribution.
    for grade in (clean_grade, worn_grade):
        assert grade["psaDistribution"] == []
        distribution = grade["overall"]["distribution"]
        assert distribution["status"] == "withheld"
        assert distribution["bins"] == []
        assert "calibrat" in distribution["reason"]
        assert grade["estimatedGradedValue"] is None


def test_front_only_marks_the_back_as_absent_not_as_clean(front_photo):
    grade = grade_card_image(synth.to_pil(front_photo[0]))
    for axis in AXES:
        assert grade["axes"][axis]["sides"]["back"] is None
    assert grade["overall"]["sidesUsed"] == ["front"]
    assert grade["rectified"]["back"] is None
    assert grade["capture"]["back"] is None


# ── Claims ────────────────────────────────────────────────────────────────────


def test_each_drawn_flaw_is_one_claim_with_crop_side_and_severity(worn_grade):
    claims = worn_grade["claims"]
    by_category = {}
    for claim in claims:
        by_category.setdefault((claim["side"], claim["category"]), []).append(claim)
    # One corner and one edge were drawn on: one claim each, not one per detector.
    assert len(by_category[("front", "corners")]) == 1
    assert len(by_category[("front", "edges")]) == 1
    assert not any(side == "back" for side, _ in by_category)

    corner = by_category[("front", "corners")][0]
    edge = by_category[("front", "edges")][0]
    assert corner["kind"] == "whitening" and "top left corner" in corner["label"]
    assert edge["kind"] == "whitening" and "bottom edge" in edge["label"]
    # Where it is: the corner claim sits in the top left, the edge claim along the bottom.
    assert corner["region"]["x"] < 0.1 and corner["region"]["y"] < 0.1
    assert edge["region"]["y"] > 0.9 and edge["region"]["width"] > 0.4

    ids = [claim["id"] for claim in claims]
    assert len(set(ids)) == len(ids)
    for claim in claims:
        assert claim["side"] in ("front", "back")
        assert claim["severity"] in ("light", "moderate", "heavy", "severe")
        assert 0.0 < claim["confidence"] <= 1.0
        assert claim["regionSpace"] == "rectified"
        region = claim["region"]
        assert 0.0 <= region["x"] <= 1.0 and 0.0 <= region["y"] <= 1.0
        assert region["x"] + region["width"] <= 1.0001 and region["y"] + region["height"] <= 1.0001
        assert claim["mergedFrom"] >= 1
        assert isinstance(claim["affectsScore"], bool)
        # The exact crop travels with the claim, as a metadata-free JPEG.
        prefix = "data:image/jpeg;base64,"
        assert claim["crop"].startswith(prefix)
        jpeg = base64.b64decode(claim["crop"][len(prefix) :])
        assert jpeg[:2] == b"\xff\xd8" and b"Exif" not in jpeg[:64]


def test_a_clean_card_has_no_claims(clean_grade):
    assert clean_grade["claims"] == []


# ── Reflections and what two photos cannot show ───────────────────────────────


def test_glare_withholds_the_surface_and_is_a_reflection_not_a_defect(glare_grade):
    surface = glare_grade["axes"]["surface"]
    assert surface["status"] == "withheld" and surface["score"] is None
    assert surface["reason"].startswith("Glare covers")
    assert surface["sides"]["front"]["status"] == "withheld"
    reflections = glare_grade["reflections"]
    assert len(reflections) == 1 and reflections[0]["side"] == "front"
    assert reflections[0]["regionSpace"] == "rectified"
    assert "not a defect" in reflections[0]["note"]
    assert 0.0 < reflections[0]["coverage"] < 1.0
    # Nothing was invented from the bright patch.
    assert not [claim for claim in glare_grade["claims"] if claim["category"] == "surface"]
    assert {"axis": "surface", "reason": surface["reason"]} in glare_grade["overall"]["axesWithheld"]


def test_the_report_says_what_two_static_photos_cannot_rule_out(clean_grade):
    kinds = {item["kind"] for item in clean_grade["cannotRuleOut"]}
    assert {"light_scratches", "holo_scratches"} <= kinds
    assert all(isinstance(item["reason"], str) and item["reason"] for item in clean_grade["cannotRuleOut"])


# ── Models ────────────────────────────────────────────────────────────────────


def test_shadow_models_are_listed_with_their_output_and_change_nothing(clean_grade):
    models = {model["id"]: model for model in clean_grade["models"]}
    assert models["classical-cv"]["mode"] == "active"
    for model_id, model in models.items():
        assert model["version"]
        if model["kind"] == "onnx":
            assert model["mode"] == "shadow"
    # Only the classical pipeline fed the measured axes.
    for axis in ("centering", "corners", "edges"):
        assert clean_grade["axes"][axis]["sources"] == ["classical"]


def test_rectified_crops_are_returned_without_metadata(clean_grade):
    for side in ("front", "back"):
        url = clean_grade["rectified"][side]
        prefix = "data:image/jpeg;base64,"
        assert url.startswith(prefix)
        jpeg = base64.b64decode(url[len(prefix) :])
        assert jpeg[:2] == b"\xff\xd8" and b"Exif" not in jpeg[:64] and b"GPS" not in jpeg[:256]
