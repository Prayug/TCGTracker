"""Evaluation honesty: leak-free manifests, a report that cannot grade its own training data.

All rows and images are generated. The numbers asserted here are about the
bookkeeping (who is in which split, what counts as evidence), never about how
well a model grades real cards.
"""

from __future__ import annotations

import json
from pathlib import Path

import cv2
import pytest

import synth
from ml import eval_report, manifest as mf
from ml import metrics
from ml.datasets import prepare_crops

BACKEND = Path(__file__).resolve().parents[1]
REAL = {"source": "grading-company-return", "scope": "overall"}


def _row(row_id: str, **extra) -> dict:
    base = {"id": row_id, "file": f"{row_id}.jpg", "captureType": "raw", "gradeVisible": False,
            "label": {**REAL, "grade": 8.0}}
    base.update(extra)
    return base


def _linked_rows() -> list[dict]:
    rows: list[dict] = []
    for i in range(40):
        # Front, back and a retake of one physical card.
        rows.append(_row(f"card{i:02d}-front", specimen=f"spec-{i}", side="front"))
        rows.append(_row(f"card{i:02d}-back", specimen=f"spec-{i}", side="back"))
        rows.append(_row(f"card{i:02d}-retake", specimen=f"spec-{i}", side="front"))
    for i in range(12):
        # A slab photo and a raw photo of the same certificate, no specimen recorded.
        rows.append(_row(f"cert{i:02d}-slab", cert=f"9000{i:02d}", captureType="slab", gradeVisible=True))
        rows.append(_row(f"cert{i:02d}-raw", cert=f"9000{i:02d}"))
    for i in range(6):
        # One sitting: several cards shot on the same mat under the same light.
        for j in range(4):
            rows.append(_row(f"sess{i}-shot{j}", session=f"session-{i}"))
    return rows


# ── Grouping and splitting ────────────────────────────────────────────────────


def test_images_of_one_specimen_cert_or_session_share_a_split():
    manifest = mf.build_manifest(_linked_rows(), seed=11)
    assert mf.verify(manifest) == []
    by_id = {row["id"]: row for row in manifest["rows"]}
    for i in range(40):
        splits = {by_id[f"card{i:02d}-{part}"]["split"] for part in ("front", "back", "retake")}
        assert len(splits) == 1
    for i in range(12):
        assert by_id[f"cert{i:02d}-slab"]["group"] == by_id[f"cert{i:02d}-raw"]["group"]
    for i in range(6):
        assert len({by_id[f"sess{i}-shot{j}"]["split"] for j in range(4)}) == 1
    # 40 specimens + 12 certs + 6 sessions, and all three splits are in use.
    assert manifest["summary"]["groups"] == 58
    assert {row["split"] for row in manifest["rows"]} == {"train", "val", "test"}


def test_near_duplicate_images_form_one_family():
    rows = [
        _row("listing-a", imageHash="ffff0000ffff0000"),
        _row("listing-a-resized", imageHash="ffff0000ffff0003"),  # 2 bits away: the same picture
        _row("listing-a-reupload", imageHash="ffff0000ffff0000"),  # identical
        _row("another-card", imageHash="0123456789abcdef"),
    ]
    manifest = mf.build_manifest(rows, seed=3)
    groups = {row["id"]: row["group"] for row in manifest["rows"]}
    assert groups["listing-a"] == groups["listing-a-resized"] == groups["listing-a-reupload"]
    assert groups["another-card"] != groups["listing-a"]
    # With family grouping turned off the near duplicate would be free to leak.
    loose = mf.build_manifest(rows, seed=3, family_max_bits=0)
    loose_groups = {row["id"]: row["group"] for row in loose["rows"]}
    assert loose_groups["listing-a"] != loose_groups["listing-a-resized"]


def test_links_chain_across_kinds():
    rows = [
        _row("a", specimen="s1"),
        _row("b", specimen="s1", cert="c9"),
        _row("c", cert="c9", session="day2"),
        _row("d", session="day2", imageHash="00000000000000ff"),
        _row("e", imageHash="00000000000000fe"),
        _row("f"),
    ]
    groups = mf.assign_groups(sorted(rows, key=lambda r: r["id"]))
    assert len(set(groups[:5])) == 1
    assert groups[5] != groups[0]


def test_the_split_is_deterministic_and_ignores_row_order():
    rows = _linked_rows()
    first = mf.build_manifest(rows, seed=11)
    second = mf.build_manifest(list(reversed(rows)), seed=11)
    assert first == second
    other_seed = mf.build_manifest(rows, seed=12)
    assert [r["split"] for r in other_seed["rows"]] != [r["split"] for r in first["rows"]]


def test_adding_data_later_never_moves_a_held_out_card_into_training():
    rows = _linked_rows()
    before = {row["id"]: row["split"] for row in mf.build_manifest(rows, seed=11)["rows"]}
    more = rows + [_row(f"new{i:03d}", specimen=f"new-spec-{i}") for i in range(200)]
    after = {row["id"]: row["split"] for row in mf.build_manifest(more, seed=11)["rows"]}
    assert all(after[row_id] == split for row_id, split in before.items())
    # A retake of an existing specimen joins that specimen's split.
    retake = rows + [_row("zz-late-retake", specimen="spec-7")]
    late = {row["id"]: row["split"] for row in mf.build_manifest(retake, seed=11)["rows"]}
    assert late["zz-late-retake"] == before["card07-front"]


def test_a_late_image_linking_a_held_out_card_to_a_training_card_is_refused():
    # Regression: a later photo that shares a session with a training card and a
    # specimen with a held-out card merged the two groups, and the merged group
    # could land in training, putting an already-evaluated card into training.
    rows = _linked_rows()
    first = mf.build_manifest(rows, seed=11)
    split_of = {row["id"]: row["split"] for row in first["rows"]}
    held_out = next(i for i in range(40) if split_of[f"card{i:02d}-front"] == "test")
    trained = next(i for i in range(40) if split_of[f"card{i:02d}-front"] == "train")
    rows_trained_session = [dict(r, session="mat-a") if r["id"] == f"card{trained:02d}-front" else r for r in rows]
    bridge = _row("zz-bridge", specimen=f"spec-{held_out}", session="mat-a")
    with pytest.raises(ValueError, match="held-out"):
        mf.build_manifest(rows_trained_session + [bridge], seed=11, previous=first)
    # Without the bridge the earlier splits are kept exactly, and a new image of
    # a held-out card joins it in the test split.
    late = mf.build_manifest(rows + [_row("zz-late", specimen=f"spec-{held_out}")], seed=11, previous=first)
    after = {row["id"]: row["split"] for row in late["rows"]}
    assert all(after[row_id] == split for row_id, split in split_of.items())
    assert after["zz-late"] == "test"
    assert mf.verify(late) == []


def test_duplicate_ids_are_refused():
    with pytest.raises(ValueError, match="unique"):
        mf.build_manifest([_row("a"), _row("a")], seed=1)


# ── What counts as evidence ───────────────────────────────────────────────────


def test_only_a_real_grade_on_a_raw_held_out_photo_counts():
    def why(**extra) -> str | None:
        return mf.evaluation_exclusion({**_row("x"), "split": "test", **extra})

    assert why() is None
    assert why(split="train") == "not in the held-out test split"
    assert why(split="val") == "not in the held-out test split"
    assert why(synthetic=True) == "synthetic image"
    assert why(label={"grade": 8, "source": "synthetic"}) == "synthetic image"
    assert why(label={"source": "grading-company-cert"}) == "no label"
    assert why(label={"grade": "nine", "source": "grading-company-cert"}) == "no label"
    assert "listing-title" in why(label={"grade": 9, "source": "listing-title"})
    assert "unverified-dataset-label" in why(label={"grade": 9, "source": "unverified-dataset-label"})
    # A slab shows its own grade: the model could read the label instead of the card.
    assert why(gradeVisible=True) == "the grade is visible in the image (slab label)"
    assert why(captureType="slab") == "photographed through a slab"
    assert why(captureType=None) == "capture type not recorded as a raw card photo"


def test_the_summary_counts_what_was_excluded_and_why():
    rows = [_row(f"raw{i:03d}", specimen=f"s{i}") for i in range(120)]
    rows += [_row(f"slab{i:03d}", captureType="slab", gradeVisible=True) for i in range(120)]
    rows += [_row(f"syn{i:03d}", synthetic=True, captureType="synthetic",
                  label={"grade": 7.0, "source": "synthetic"}) for i in range(120)]
    summary = mf.build_manifest(rows, seed=5)["summary"]
    test_images = summary["splits"]["test"]["images"]
    evaluation = summary["evaluation"]
    excluded = evaluation["excludedTestImages"]
    assert evaluation["eligibleSpecimens"] + sum(excluded.values()) == test_images
    assert set(excluded) == {"synthetic image", "the grade is visible in the image (slab label)"}
    assert evaluation["minimumSpecimens"] == mf.MIN_EVAL_SPECIMENS


def test_training_code_cannot_reach_the_test_split():
    manifest = mf.build_manifest(_linked_rows(), seed=11)
    with pytest.raises(ValueError, match="never handed to training"):
        mf.training_rows(manifest, "test")
    assert all(row["split"] == "train" for row in mf.training_rows(manifest))
    assert all(row["split"] == "val" for row in mf.training_rows(manifest, "val"))


def test_crops_of_one_card_are_never_split_and_test_crops_are_dropped():
    index = []
    for i in range(60):
        for part in ("tl", "tr", "bl", "br"):
            index.append({"axis": "corners", "file": f"corners/card{i:03d}_{part}.jpg", "grade": 8.0})
    # A crop index that still carries held-out rows: training must not see them.
    index += [{"axis": "corners", "file": f"corners/held{i}_tl.jpg", "grade": 9.0, "split": "test"} for i in range(5)]
    parts = mf.split_crop_index(index, seed=7)
    assert set(parts) == {"train", "val"}
    assert not any("held" in row["file"] for rows in parts.values() for row in rows)
    train_cards = {row["file"].rsplit("_", 1)[0] for row in parts["train"]}
    val_cards = {row["file"].rsplit("_", 1)[0] for row in parts["val"]}
    assert train_cards and val_cards and not (train_cards & val_cards)
    assert len(parts["train"]) + len(parts["val"]) == 240


def test_a_hand_edited_leak_is_caught():
    manifest = mf.build_manifest(_linked_rows(), seed=11)
    victim = next(row for row in manifest["rows"] if row["id"] == "card03-back")
    victim["split"] = "test" if victim["split"] != "test" else "train"
    problems = mf.verify(manifest)
    assert problems and any("is in both" in p for p in problems)
    report = eval_report.evaluate(manifest, Path("unused"))
    assert report["status"] == "not measured"
    assert report["manifestProblems"] == problems


def test_manifest_round_trips_and_rejects_other_files(tmp_path):
    manifest = mf.build_manifest(_linked_rows(), seed=11)
    path = tmp_path / "nested" / "manifest.json"
    mf.save(manifest, path)
    assert mf.load(path) == manifest
    (tmp_path / "other.json").write_text(json.dumps({"version": 99, "rows": []}), encoding="utf-8")
    with pytest.raises(ValueError):
        mf.load(tmp_path / "other.json")


# ── The report ────────────────────────────────────────────────────────────────


def test_too_few_real_held_out_specimens_is_not_measured():
    rows = [_row(f"raw{i:03d}", specimen=f"s{i}") for i in range(60)]
    manifest = mf.build_manifest(rows, seed=5)
    eligible = manifest["summary"]["evaluation"]["eligibleSpecimens"]
    assert 0 < eligible < mf.MIN_EVAL_SPECIMENS
    report = eval_report.evaluate(manifest, Path("unused"))
    assert report["status"] == "not measured"
    assert report["specimens"] == 0
    assert f"{eligible} held-out specimens" in report["reason"]
    for axis in ("corners", "edges", "surface"):
        assert report["axes"][axis] == {"classical": "not measured", "onnx": "not measured", "fusion": "not measured"}
    assert report["overall"] == {"classical": "not measured"}
    assert report["pipeline"] == "not measured"


def test_a_corpus_of_slab_photos_and_generated_images_is_not_measured():
    # The shape of what exists today: slab photos with the grade on the label, plus generated images.
    rows = [_row(f"slab{i:04d}", captureType="slab", gradeVisible=True,
                 label={"grade": float(1 + i % 10), "source": "unverified-dataset-label"}) for i in range(1086)]
    rows += [_row(f"syn{i:04d}", synthetic=True, captureType="synthetic",
                  label={"grade": 8.0, "source": "synthetic"}) for i in range(400)]
    manifest = mf.build_manifest(rows, seed=7)
    assert manifest["summary"]["evaluation"]["eligibleSpecimens"] == 0
    report = eval_report.evaluate(manifest, Path("unused"))
    assert report["status"] == "not measured"
    assert "0 held-out specimens" in report["reason"]


def test_no_manifest_writes_not_measured_without_a_local_path(tmp_path):
    out = tmp_path / "eval_report.json"
    assert eval_report.main(["--manifest", str(tmp_path / "missing" / "manifest.json"), "--out", str(out)]) == 0
    report = json.loads(out.read_text(encoding="utf-8"))
    assert report["status"] == "not measured"
    assert str(tmp_path) not in json.dumps(report)


def test_the_shipped_report_quotes_no_accuracy():
    report = json.loads((BACKEND / "models" / "eval_report.json").read_text(encoding="utf-8"))
    assert report["status"] == "not measured" and report["specimens"] == 0
    text = json.dumps(report).lower()
    for claim in ("within_one", "withinone", "mae", "accuracy"):
        assert claim not in text


def _write_photo(path: Path, seed: int, **card) -> None:
    photo, _ = synth.place_on_table(synth.make_card(seed=seed, **card), scale=1.3, angle_deg=(seed % 5) - 2)
    cv2.imwrite(str(path), photo)


def test_the_classical_baseline_is_measured_even_without_the_onnx_models(tmp_path, monkeypatch):
    # Regression: one missing ONNX specialist dropped every card, so the
    # classical baseline could not be measured on its own.
    import model_inference

    monkeypatch.setattr(mf, "MIN_EVAL_SPECIMENS", 3)
    monkeypatch.setattr(model_inference, "predict_onnx", lambda axis, card: None)
    rows = [_row(f"card{i:03d}", specimen=f"s{i}", label={**REAL, "grade": float(7 + i % 4)}) for i in range(40)]
    manifest = mf.build_manifest(rows, seed=2, fractions={"train": 0.75, "val": 0.1, "test": 0.15})
    held_out = [row for row in manifest["rows"] if row["split"] == "test"]
    raw = tmp_path / "raw"
    raw.mkdir()
    for n, row in enumerate(held_out):
        _write_photo(raw / row["file"], seed=20 + n)
    ticks = iter(range(10_000))
    report = eval_report.evaluate(manifest, raw, seed=1, clock=lambda: next(ticks) * 0.25)
    assert report["status"] == "measured"
    assert report["specimens"] == len(held_out)
    for axis in ("corners", "edges", "surface"):
        assert report["axes"][axis]["classical"]["n"] == len(held_out)
        assert report["axes"][axis]["onnx"] == "not measured"
        assert report["axes"][axis]["fusion"] == "not measured"
    assert report["overall"]["classical"]["n"] == len(held_out)
    assert report["skipped"] == {"ONNX specialist could not run (classical still scored)": len(held_out)}


def test_held_out_cards_are_scored_per_provider_and_training_files_are_never_opened(tmp_path, monkeypatch):
    pytest.importorskip("onnxruntime", reason="the ONNX specialists need onnxruntime; the classical pipeline does not")
    # Mechanics only: generated photos stand in for labelled cards and the
    # minimum is lowered so a handful is enough. The numbers mean nothing.
    monkeypatch.setattr(mf, "MIN_EVAL_SPECIMENS", 3)
    rows = [_row(f"card{i:03d}", specimen=f"s{i}", label={**REAL, "grade": float(7 + i % 4)}) for i in range(40)]
    manifest = mf.build_manifest(rows, seed=2, fractions={"train": 0.75, "val": 0.1, "test": 0.15})
    held_out = [row for row in manifest["rows"] if row["split"] == "test"]
    assert 3 <= len(held_out) <= 12
    raw = tmp_path / "raw"
    raw.mkdir()
    # Only the held-out photos exist on disk. If the report touched a training
    # or validation image it would have to count it as unreadable.
    for n, row in enumerate(held_out):
        _write_photo(raw / row["file"], seed=20 + n)

    ticks = iter(range(10_000))
    report = eval_report.evaluate(manifest, raw, seed=1, clock=lambda: next(ticks) * 0.25)
    assert report["status"] == "measured"
    assert report["specimens"] == len(held_out)
    assert report["skipped"] == {}
    assert "weak supervision" in report["labelScope"]
    for axis in ("corners", "edges", "surface"):
        for provider in ("classical", "onnx", "fusion"):
            cell = report["axes"][axis][provider]
            assert cell["n"] == len(held_out)
            assert cell["wholeGrade"]["n"] == len(held_out)
            assert cell["maeCi95"][0] <= cell["mae"] <= cell["maeCi95"][1]
        # No real evaluation is recorded, so fusion is the classical score.
        assert report["axes"][axis]["fusion"] == report["axes"][axis]["classical"]
    assert report["constantBaseline"]["n"] == len(held_out)
    assert sum(report["gradeCounts"].values()) == len(held_out)
    # The pipeline is scored as the service returns it: every specimen is graded,
    # withheld or rejected, and only graded ones enter the error.
    pipeline = report["pipeline"]
    assert pipeline["specimens"] == len(held_out)
    assert sum(pipeline["outcomes"].values()) == len(held_out)
    graded = pipeline["outcomes"].get("graded", 0)
    assert graded >= 1
    assert pipeline["fractionGraded"] == round(graded / len(held_out), 4)
    assert pipeline["estimate"]["n"] == pipeline["interval"]["n"] == graded
    assert 0.0 <= pipeline["interval"]["coverage"] <= 1.0
    assert pipeline["selectiveRisk"][-1] == {"fractionGraded": 1.0, "n": graded, "mae": pipeline["estimate"]["mae"]}
    # The injected clock advances a quarter second per reading: one reading
    # before and one after each card.
    assert pipeline["latency"] == {"n": len(held_out), "medianMs": 250.0, "p95Ms": 250.0}
    # The same run again gives the same report.
    ticks = iter(range(10_000))
    assert eval_report.evaluate(manifest, raw, seed=1, clock=lambda: next(ticks) * 0.25) == report


# ── Cropping happens after the split ──────────────────────────────────────────


def test_test_images_and_slabs_are_never_cropped_and_a_missing_grade_is_never_invented(tmp_path):
    raw, out = tmp_path / "raw", tmp_path / "crops"
    raw.mkdir()
    listed = []
    for i in range(14):
        name = f"photo{i:02d}.jpg"
        _write_photo(raw / name, seed=40 + i)
        listed.append({"file": name, "grade": 8, "specimen": f"s{i}", "captureType": "raw",
                       "labelSource": "grading-company-return"})
    _write_photo(raw / "slab00.jpg", seed=70)
    listed.append({"file": "slab00.jpg", "grade": 10})  # capture type not given: treated as a slab
    _write_photo(raw / "nograde.jpg", seed=71)
    listed.append({"file": "nograde.jpg", "captureType": "raw"})
    listed.append({"file": "gone.jpg", "grade": 9, "captureType": "raw"})
    (raw / "manifest.json").write_text(json.dumps(listed), encoding="utf-8")

    result = prepare_crops.prepare(raw, out, seed=1)
    manifest = mf.load(out / "manifest.json")
    assert mf.verify(manifest) == []
    by_file = {row["file"]: row for row in manifest["rows"]}
    assert "nograde.jpg" not in by_file and "gone.jpg" not in by_file
    assert result["skipped"]["no grade recorded"] == 1
    assert result["skipped"]["file missing"] == 1
    assert by_file["slab00.jpg"]["captureType"] == "slab" and by_file["slab00.jpg"]["gradeVisible"] is True

    held_out = {row["id"] for row in manifest["rows"] if row["split"] == "test"}
    raw_test = {row_id for row_id in held_out if row_id.startswith("photo")}
    assert raw_test, "the seed should hold out at least one raw photo"
    index = json.loads((out / "index.json").read_text(encoding="utf-8"))
    cropped_sources = {row["sourceId"] for row in index}
    assert not (cropped_sources & held_out)
    assert "slab00" not in cropped_sources
    assert all(row["split"] in ("train", "val") and row["synthetic"] is False for row in index)
    on_disk = {path.name for axis in ("corners", "edges", "surface") for path in (out / axis).iterdir()}
    assert not any(name.startswith(tuple(held_out)) for name in on_disk)
    # Each cropped photo gives 4 corners, 4 edges and the face, all in one split.
    assert len(index) == 9 * len(cropped_sources)
    for source in cropped_sources:
        assert len({row["split"] for row in index if row["sourceId"] == source}) == 1
    assert result["cropped"] == len(cropped_sources)


def test_a_grade_comes_from_the_record_or_the_file_name_or_not_at_all():
    assert prepare_crops.parse_grade("card_g9.jpg", None) == 9.0
    assert prepare_crops.parse_grade("card_g8.5_front.jpg", None) == 8.5
    assert prepare_crops.parse_grade("card.jpg", "7") == 7.0
    assert prepare_crops.parse_grade("card_g9.jpg", 4) == 4.0
    assert prepare_crops.parse_grade("card.jpg", None) is None
    assert prepare_crops.parse_grade("card_g11.jpg", None) is None
    assert prepare_crops.parse_grade("card.jpg", 0) is None
    assert prepare_crops.parse_grade("card.jpg", "mint") is None


# ── Metrics, on cases small enough to check by hand ───────────────────────────


def test_whole_grade_rounds_down_so_a_nine_and_a_half_is_never_a_gem():
    assert [metrics.whole_grade(v) for v in (9.5, 9.99, 10.0, 0.2, 12.0, 8.0)] == [9, 9, 10, 1, 10, 8]


def test_grade_metrics_by_hand():
    #        estimate  real   whole  miss
    pred = [10.0, 9.5, 9.0, 10.0, 7.0, 4.0]
    true = [10.0, 10.0, 9.0, 9.0, 8.0, 7.0]
    out = metrics.grade_metrics(pred, true)
    assert out["n"] == 6
    assert out["exact"] == round(2 / 6, 4)  # 10=10 and 9=9
    assert out["withinOne"] == round(5 / 6, 4)  # only the 4-versus-7 is further off
    assert out["mae"] == round((0 + 0.5 + 0 + 1 + 1 + 3) / 6, 4)
    assert out["bias"] == round((0 - 0.5 + 0 + 1 - 1 - 3) / 6, 4)
    assert out["nineVsTen"] == {"true9pred9": 1, "true9pred10": 1, "true10pred9": 1, "true10pred10": 1}
    assert out["predictedGems"] == 2 and out["falseGems"] == 1
    assert out["falseGemRate"] == 0.5
    assert out["trueGems"] == 2 and out["gemRecall"] == 0.5


def test_false_gem_rate_is_unknown_when_no_ten_was_called():
    out = metrics.grade_metrics([9.0, 8.0], [10.0, 8.0])
    assert out["predictedGems"] == 0 and out["falseGemRate"] is None
    assert out["gemRecall"] == 0.0
    empty = metrics.grade_metrics([], [])
    assert empty["n"] == 0 and empty["exact"] is None and empty["mae"] is None and empty["weightedKappa"] is None


def test_weighted_kappa_by_hand():
    assert metrics.quadratic_weighted_kappa([9, 10, 8, 7], [9, 10, 8, 7]) == 1.0
    # Two right, two swapped between 9 and 10: observed disagreement equals chance.
    assert metrics.quadratic_weighted_kappa([9, 10, 10, 9], [9, 10, 9, 10]) == 0.0
    # Every card on the wrong one of two grades: worse than chance.
    assert metrics.quadratic_weighted_kappa([10, 8], [8, 10]) == -1.0
    # A far miss costs more than a near miss.
    near = metrics.quadratic_weighted_kappa([9, 5, 2], [10, 5, 1])
    far = metrics.quadratic_weighted_kappa([6, 5, 5], [10, 5, 1])
    assert far < near < 1.0
    # One grade on both sides: agreement beyond chance is undefined, not perfect.
    assert metrics.quadratic_weighted_kappa([9, 9, 9], [9, 9, 9]) is None
    assert metrics.quadratic_weighted_kappa([], []) is None
    with pytest.raises(ValueError):
        metrics.quadratic_weighted_kappa([9], [9, 10])


def test_interval_coverage_and_width_by_hand():
    out = metrics.interval_metrics([8, 7, 9, 5], [10, 8, 10, 6], [9, 9, 9, 5.5])
    assert out == {"n": 4, "coverage": 0.75, "meanWidth": 1.25, "medianWidth": 1.0}
    assert metrics.interval_metrics([], [], []) == {"n": 0, "coverage": None, "meanWidth": None, "medianWidth": None}
    with pytest.raises(ValueError):
        metrics.interval_metrics([9], [8], [9])


def test_selective_risk_grades_the_most_certain_cards_first():
    pred = [9.0, 8.0, 7.0, 6.0]
    true = [9.0, 8.5, 5.0, 9.0]
    width = [1.0, 2.0, 3.0, 4.0]
    assert metrics.selective_risk(pred, true, width) == [
        {"fractionGraded": 0.25, "n": 1, "mae": 0.0},
        {"fractionGraded": 0.5, "n": 2, "mae": 0.25},
        {"fractionGraded": 0.75, "n": 3, "mae": round(2.5 / 3, 4)},
        {"fractionGraded": 1.0, "n": 4, "mae": 1.375},
    ]
    assert metrics.selective_risk([], [], []) == []


def test_repeatability_needs_more_than_one_capture_per_card():
    out = metrics.repeatability({"a": [9.0, 9.5, 9.0], "b": [8.0, 9.0], "c": [7.0]})
    assert out == {"specimens": 2, "meanSpread": 0.75, "maxSpread": 1.0, "sameWholeGrade": 0.5}
    assert metrics.repeatability({"c": [7.0]})["meanSpread"] is None


def test_latency_summary_by_hand():
    assert metrics.latency_summary([100, 200, 300, 400, 500]) == {"n": 5, "medianMs": 300.0, "p95Ms": 480.0}
    assert metrics.latency_summary([]) == {"n": 0, "medianMs": None, "p95Ms": None}
