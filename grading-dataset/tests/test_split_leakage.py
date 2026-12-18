"""Leakage between splits: linked images share a split, and slab photos are not evidence."""

from __future__ import annotations

import random

from grading_dataset.config import SplitConfig
from grading_dataset.pipeline.splitter import _stable_unit, assign_splits, group_keys, leaks
from grading_dataset.pipeline.stats import render_markdown, summarize, summarize_evaluation
from grading_dataset.schema import (
    CardRecord,
    card_record_from_payload,
    evaluation_eligible,
    evaluation_exclusion,
    record_to_row,
)


def _card(sample_id: str, **kwargs) -> CardRecord:
    base = dict(
        sample_id=sample_id,
        source="test",
        certification_company="PSA",
        grade=8,
        grade_label_confidence="strong",
        validation_status="accepted",
        capture_type="slab",
        has_front=True,
    )
    base.update(kwargs)
    return CardRecord.model_validate(base)


def _splits(records: list[CardRecord]) -> dict[str, str]:
    return {record.sample_id: record.split for record in records}


def test_near_duplicate_images_share_a_split_for_every_seed():
    for seed in range(40):
        records = [
            _card("listing", phash_front="ffff0000ffff0000"),
            _card("resized", phash_front="ffff0000ffff0003"),  # 2 bits away
            _card("reupload", phash_front="ffff0000ffff0000"),
            _card("back-of-it", phash_back="ffff0000ffff0001"),
        ]
        assign_splits(records, SplitConfig(seed=seed))
        assert len(set(_splits(records).values())) == 1
        assert leaks(records) == []


def test_images_more_than_the_limit_apart_are_separate_groups():
    records = [
        _card("a", phash_front="0000000000000000"),
        _card("six-bits", phash_front="000000000000003f"),
        _card("seven-bits", phash_front="7f00000000000000"),
        _card("far", phash_front="ffffffffffffffff"),
    ]
    keys = group_keys(records, family_max_bits=6)
    assert keys[0] == keys[1]
    assert keys[2] != keys[0] and keys[3] != keys[0]
    # Family grouping can be turned off, and then only exact copies are linked.
    assert len(set(group_keys(records, family_max_bits=0))) == 4


def test_banded_family_search_agrees_with_comparing_every_pair():
    rng = random.Random(4)
    hashes = [rng.getrandbits(64) for _ in range(120)]
    for base in hashes[:40]:
        flipped = base
        for bit in rng.sample(range(64), rng.randint(1, 9)):
            flipped ^= 1 << bit
        hashes.append(flipped)
    records = [_card(f"s{i:03d}", phash_front=f"{value:016x}") for i, value in enumerate(hashes)]
    keys = group_keys(records, family_max_bits=6)

    parent = list(range(len(hashes)))

    def find(i: int) -> int:
        while parent[i] != i:
            i = parent[i]
        return i

    for a in range(len(hashes)):
        for b in range(a + 1, len(hashes)):
            if bin(hashes[a] ^ hashes[b]).count("1") <= 6:
                parent[max(find(a), find(b))] = min(find(a), find(b))
    for a in range(len(hashes)):
        for b in range(a + 1, len(hashes)):
            assert (keys[a] == keys[b]) == (find(a) == find(b))
    assert len(set(keys)) < len(hashes)


def test_one_session_or_one_file_shares_a_split():
    for seed in range(40):
        records = [
            _card("mat-1", source_session="desk-2026-12-18", capture_type="raw"),
            _card("mat-2", source_session="desk-2026-12-18", capture_type="raw"),
            _card("mat-3", source_session="desk-2026-12-18", capture_type="raw"),
            _card("copy-a", sha256_front="ab" * 32),
            _card("copy-b", sha256_back="ab" * 32),
        ]
        assign_splits(records, SplitConfig(seed=seed))
        splits = _splits(records)
        assert splits["mat-1"] == splits["mat-2"] == splits["mat-3"]
        assert splits["copy-a"] == splits["copy-b"]
    # The same session label from another source is a different session.
    keys = group_keys([_card("x", source_session="1"), _card("y", source="other", source_session="1")])
    assert keys[0] != keys[1]


def test_links_chain_through_cert_session_and_family():
    records = [
        _card("a", cert_number="111"),
        _card("b", cert_number="111", source_session="s1"),
        _card("c", source_session="s1", phash_front="00000000000000ff"),
        _card("d", phash_front="00000000000000fe"),
        _card("e"),
    ]
    keys = group_keys(records)
    assert len(set(keys[:4])) == 1
    assert keys[4] != keys[0]


def test_an_unlinked_record_splits_exactly_as_before():
    config = SplitConfig(seed=42)
    records = [_card(f"solo-{i}", cert_number=str(1000 + i)) for i in range(60)]
    assign_splits(records, config)
    for record in records:
        unit = _stable_unit(record.physical_key(), config.seed)
        expected = "train" if unit < 0.8 else "validation" if unit < 0.9 else "test"
        assert record.split == expected
    assert {record.split for record in records} == {"train", "validation", "test"}


def test_the_split_ignores_record_order_and_survives_new_data():
    def build() -> list[CardRecord]:
        records = [_card(f"s{i:03d}", cert_number=str(5000 + i)) for i in range(80)]
        records += [_card(f"dup{i:02d}", phash_front=f"{0xABCD0000 + i * 4096:016x}") for i in range(10)]
        return records

    first = build()
    assign_splits(first, SplitConfig(seed=9))
    shuffled = build()
    random.Random(1).shuffle(shuffled)
    assign_splits(shuffled, SplitConfig(seed=9))
    assert _splits(first) == _splits(shuffled)

    grown = build() + [_card(f"new{i:03d}", cert_number=str(9000 + i)) for i in range(150)]
    assign_splits(grown, SplitConfig(seed=9))
    after = _splits(grown)
    assert all(after[sample_id] == split for sample_id, split in _splits(first).items())


def test_a_held_out_set_takes_its_linked_images_with_it():
    records = [
        _card("hidden", set_name="Hidden Fates", phash_front="1111000011110000"),
        _card("same-photo-no-set", phash_front="1111000011110001"),
        _card("other", set_name="Base"),
    ]
    assign_splits(records, SplitConfig(ood_holdout_sets=["Hidden Fates"], seed=1))
    splits = _splits(records)
    assert splits["hidden"] == splits["same-photo-no-set"] == "ood_test"
    assert splits["other"] != "ood_test"


def test_leaks_reports_a_group_that_was_split_by_hand():
    records = [_card("a", cert_number="1"), _card("b", cert_number="1"), _card("c", cert_number="2")]
    assign_splits(records, SplitConfig(seed=3))
    assert leaks(records) == []
    records[1].split = "test" if records[0].split != "test" else "train"
    assert leaks(records) == [f"cert:PSA:1 is in {sorted({records[0].split, records[1].split})}"]


def test_only_a_verified_raw_held_out_photo_can_measure_accuracy():
    good = _card("good", capture_type="raw", grade_label_confidence="authoritative", split="test")
    assert evaluation_exclusion(good) is None and evaluation_eligible(good)
    assert evaluation_eligible(good.model_copy(update={"split": "ood_test"}))

    def why(**update) -> str | None:
        return evaluation_exclusion(good.model_copy(update=update))

    assert why(split="train") == "not in a held-out split"
    assert why(split="validation") == "not in a held-out split"
    assert why(split="unassigned") == "not in a held-out split"
    assert why(capture_type="slab") == "slab photo: the grade is visible on the label"
    assert why(capture_type="catalog") == "capture type is catalog, not a raw card photo"
    assert why(grade_label_confidence="strong") == "grade not verified against the grading company's record"
    assert why(grade=None) == "no grade"
    assert why(validation_status="duplicate") == "validation status is duplicate"
    assert why(has_front=False) == "no front image"


def test_a_slab_only_corpus_reports_accuracy_as_not_measured():
    # The shape of the pilot: marketplace slab photos, grade agreed with the file name.
    records = [_card(f"hf_{i:04d}", grade=1 + i % 10) for i in range(300)]
    assign_splits(records, SplitConfig(seed=42))
    evaluation = summarize_evaluation(records)
    assert evaluation["held_out_records"] > 0
    assert evaluation["eligible_specimens"] == 0
    assert evaluation["excluded"] == {"slab photo: the grade is visible on the label": evaluation["held_out_records"]}
    report = render_markdown(summarize(records), "Test report")
    assert "## Held-out evaluation" in report
    assert "Specimens that can measure accuracy on raw card photos: 0" in report
    assert "**not measured**" in report


def test_eligible_specimens_are_counted_once_per_physical_card():
    records = [
        _card("front", cert_number="77", capture_type="raw", grade_label_confidence="authoritative"),
        _card("retake", cert_number="77", capture_type="raw", grade_label_confidence="authoritative"),
    ]
    for record in records:
        record.split = "test"
    evaluation = summarize_evaluation(records)
    assert evaluation == {"held_out_records": 2, "eligible_specimens": 1, "excluded": {}, "unassigned_records": 0}
    assert "not measured" not in render_markdown(summarize(records), "Test report")


def test_a_summary_without_the_section_does_not_claim_a_measurement():
    summary = summarize([_card("a")])
    del summary["evaluation"]
    assert "Not measured" in render_markdown(summary, "Old summary")


def test_the_session_survives_storage_and_old_rows_still_load():
    record = _card("a", source_session="desk-1")
    row = record_to_row(record)
    assert row["source_session"] == "desk-1"
    assert card_record_from_payload(row).source_session == "desk-1"
    row.pop("source_session")
    assert card_record_from_payload(row).source_session == ""
