"""Identification: top candidates with evidence, an explicit unknown, and a resumable index.

Every card here is invented. The cases are the ones a collector meets at a
table: a reprint with the same name and number, a One Piece parallel that
shares its code, a Japanese print, a promo number and a card newer than the index.
"""

from __future__ import annotations

from datetime import datetime, timezone

import pytest

from identification import build_read, identify, parse_printed_text
from reference_index import CardRecord, ReferenceIndex, build_index, index_status

FIXED_NOW = datetime(2026, 12, 18, 9, 30, tzinfo=timezone.utc)

POKEMON = [
    CardRecord("zz1-1", "Mossling", "zz1", "Invented Dawn", "1", "en", "Common"),
    CardRecord("zz1-2", "Pebblit", "zz1", "Invented Dawn", "2", "en", "Common"),
    CardRecord("zz1-3", "Glimmerfin", "zz1", "Invented Dawn", "3", "en", "Uncommon"),
    CardRecord("zz1-4", "Emberdrake", "zz1", "Invented Dawn", "4", "en", "Rare Holo"),
    CardRecord("zz1-5", "Emberdrake ex", "zz1", "Invented Dawn", "5", "en", "Double Rare"),
    # The same name and number again in a later reprint set.
    CardRecord("zz2-1", "Mossling", "zz2", "Invented Encore", "1", "en", "Common"),
    CardRecord("zz2-2", "Thornback", "zz2", "Invented Encore", "2", "en", "Common"),
    CardRecord("zz2-3", "Glimmerfin", "zz2", "Invented Encore", "3", "en", "Uncommon"),
    CardRecord("zz2-4", "Emberdrake", "zz2", "Invented Encore", "4", "en", "Rare Holo"),
    # A Japanese print: local name, with the English name as a second match name.
    CardRecord("zj1-4", "エンバードレイク", "S1a", "Invented Dawn JP", "4", "ja", "R", match_name="Emberdrake"),
    CardRecord("zzp-ZZP007", "Emberdrake", "zzp", "Invented Promos", "ZZP007", "en", "Promo"),
]

ONEPIECE = [
    CardRecord("OP77-001", "Invented Captain", "OP77", "Invented Tide", "OP77-001", "en", "L"),
    # A parallel artwork shares the printed code with the regular print.
    CardRecord("OP77-001_p1", "Invented Captain", "OP77", "Invented Tide", "OP77-001", "en", "L", variant="parallel"),
    CardRecord("OP77-002", "Invented Navigator", "OP77", "Invented Tide", "OP77-002", "en", "R"),
    CardRecord("ST77-001", "Invented Captain", "ST77", "Invented Starter", "ST77-001", "en", "L"),
]


@pytest.fixture()
def pokemon(tmp_path):
    build_index(tmp_path, "pokemon", sorted(POKEMON, key=lambda r: r.card_id), source="test", now=lambda: FIXED_NOW)
    index = ReferenceIndex(tmp_path, "pokemon")
    yield index
    index.close()


@pytest.fixture()
def onepiece(tmp_path):
    build_index(tmp_path, "onepiece", sorted(ONEPIECE, key=lambda r: r.card_id), source="test", now=lambda: FIXED_NOW)
    index = ReferenceIndex(tmp_path, "onepiece")
    yield index
    index.close()


def _ask(index, game, **hints):
    return identify(index, game, build_read(hints, None, game, None))


def _ids(result):
    return [c["cardId"] for c in result["candidates"]]


# ── A supported match ─────────────────────────────────────────────────────────


def test_number_name_and_set_code_give_one_match_with_its_evidence(pokemon):
    result = _ask(pokemon, "pokemon", number="4/5", name="Emberdrake", setCode="zz1")
    assert result["status"] == "matched"
    assert result["reason"] is None
    top = result["candidates"][0]
    assert top["cardId"] == "zz1-4"
    kinds = {e["kind"]: e for e in top["evidence"]}
    assert kinds["collector_number"]["matched"] is True
    assert kinds["set_code"]["matched"] is True
    assert kinds["name"]["matched"] is True
    assert all(isinstance(e["detail"], str) and e["detail"] for e in top["evidence"])
    # The fraction typed as one string is split, never matched as "4/5".
    assert result["read"]["number"] == "4" and result["read"]["denominator"] == "5"
    assert result["index"]["cards"] == len(POKEMON) and result["index"]["complete"] is True


def test_a_match_always_waits_for_the_collector_to_confirm(pokemon, onepiece):
    for result in (
        _ask(pokemon, "pokemon", number="4", name="Emberdrake", setCode="zz1"),
        _ask(pokemon, "pokemon", number="999", name="Nobody"),
        _ask(onepiece, "onepiece", number="OP77-002", name="Invented Navigator"),
    ):
        assert result["requiresConfirmation"] is True


def test_japanese_print_is_reached_by_its_set_code_and_either_name(pokemon):
    by_english = _ask(pokemon, "pokemon", number="4", name="Emberdrake", setCode="S1a", language="ja")
    by_local = _ask(pokemon, "pokemon", number="4", name="エンバードレイク", setCode="S1a")
    for result in (by_english, by_local):
        assert result["status"] == "matched"
        assert result["candidates"][0]["cardId"] == "zj1-4"
        assert result["candidates"][0]["language"] == "ja"


def test_promo_number_is_not_confused_with_the_set_print(pokemon):
    result = _ask(pokemon, "pokemon", number="ZZP007", name="Emberdrake", setCode="zzp")
    assert result["status"] == "matched"
    assert _ids(result) == ["zzp-ZZP007"]


# ── Several prints fit: never pick one silently ───────────────────────────────


def test_a_reprint_with_the_same_name_and_number_is_ambiguous_without_a_set_code(pokemon):
    result = _ask(pokemon, "pokemon", number="4", name="Emberdrake")
    assert result["status"] == "ambiguous"
    assert {"zz1-4", "zz2-4", "zj1-4"} <= set(_ids(result))
    assert "prints fit" in result["reason"]


def test_one_piece_parallel_sharing_a_code_is_ambiguous(onepiece):
    result = _ask(onepiece, "onepiece", number="OP77-001", name="Invented Captain")
    assert result["status"] == "ambiguous"
    assert set(_ids(result)) == {"OP77-001", "OP77-001_p1"}
    # The starter-deck print with the same name is a different code and is ruled out.
    assert "ST77-001" not in _ids(result)
    variants = {c["cardId"]: c["variant"] for c in result["candidates"]}
    assert variants == {"OP77-001": None, "OP77-001_p1": "parallel"}


def test_artwork_evidence_separates_a_parallel_from_the_regular_print(tmp_path):
    signatures = {
        "OP77-001": "00000000000000ff:00000000000000ff",
        "OP77-001_p1": "ffffffff00000000:ffffffff00000000",
    }
    build_index(
        tmp_path,
        "onepiece",
        sorted(ONEPIECE, key=lambda r: r.card_id),
        source="test",
        signature_for=lambda record: signatures.get(record.card_id),
        now=lambda: FIXED_NOW,
    )
    assert index_status(tmp_path, "onepiece")["withImageSignature"] == 2
    index = ReferenceIndex(tmp_path, "onepiece")
    try:
        seen = signatures["OP77-001_p1"]
        read = build_read({"number": "OP77-001", "name": "Invented Captain"}, None, "onepiece", seen)
        result = identify(index, "onepiece", read, image_sig=seen)
    finally:
        index.close()
    assert result["status"] == "matched"
    assert result["candidates"][0]["cardId"] == "OP77-001_p1"
    image = [e for e in result["candidates"][0]["evidence"] if e["kind"] == "image"]
    assert image and image[0]["matched"] is True
    other = next(c for c in result["candidates"] if c["cardId"] == "OP77-001")
    assert [e["matched"] for e in other["evidence"] if e["kind"] == "image"] == [False]


def test_a_name_alone_never_matches_an_exact_print(pokemon):
    result = _ask(pokemon, "pokemon", name="Emberdrake")
    assert result["status"] == "ambiguous"
    assert len(result["candidates"]) >= 2


# ── Outside the index: unknown, not the nearest neighbour ─────────────────────


def test_a_number_no_card_carries_is_unknown(pokemon):
    result = _ask(pokemon, "pokemon", number="188", name="Emberdrake")
    assert result["status"] == "unknown"
    assert "188" in result["reason"]
    assert all(c["score"] < 0.72 for c in result["candidates"])


def test_a_set_code_missing_from_the_index_is_unknown_even_when_a_reprint_fits(pokemon):
    # Emberdrake 4 exists in three indexed sets; the card in hand says zz9.
    result = _ask(pokemon, "pokemon", number="4", name="Emberdrake", setCode="zz9")
    assert result["status"] == "unknown"
    assert "zz9" in result["reason"] and "not in the index" in result["reason"]
    # The near misses are shown for a manual pick, each marked as the wrong set.
    assert result["candidates"]
    for candidate in result["candidates"]:
        set_evidence = [e for e in candidate["evidence"] if e["kind"] == "set_code"]
        assert set_evidence and set_evidence[0]["matched"] is False


def test_a_name_that_contradicts_the_number_is_unknown(pokemon):
    result = _ask(pokemon, "pokemon", number="2", name="Emberdrake", setCode="zz1")
    assert result["status"] == "unknown"


def test_a_one_piece_code_from_an_unindexed_set_is_unknown(onepiece):
    result = _ask(onepiece, "onepiece", number="OP88-001", name="Invented Captain")
    assert result["status"] == "unknown"
    assert "OP88-001" in result["reason"]


def test_a_japanese_one_piece_card_is_not_matched_to_the_english_print(onepiece):
    # One Piece prints the same code in English and Japanese. With only the
    # English print indexed, a card read as Japanese is not in the index.
    result = _ask(onepiece, "onepiece", number="OP77-002", name="Invented Navigator", language="ja")
    assert result["status"] == "unknown"
    assert "ja" in result["reason"] and "en" in result["reason"]
    assert _ids(result) == ["OP77-002"]  # shown as a near miss to pick from, never as a match
    english = _ask(onepiece, "onepiece", number="OP77-002", name="Invented Navigator", language="en")
    assert english["status"] == "ambiguous" or english["status"] == "matched"
    assert _ids(english)[0] == "OP77-002"


def test_the_language_read_picks_the_print_in_that_language(pokemon):
    result = _ask(pokemon, "pokemon", number="4", name="Emberdrake", language="ja")
    assert result["status"] in ("matched", "ambiguous")
    assert _ids(result) == ["zj1-4"]
    english_set_japanese_card = _ask(pokemon, "pokemon", number="4", name="Emberdrake", setCode="zz1", language="ja")
    assert english_set_japanese_card["status"] == "unknown"


def test_a_photo_with_nothing_readable_and_no_artwork_index_asks_for_typing(pokemon):
    # Regression: the answer said nothing in the index was supported, as if the
    # card had been read and was missing, when nothing could be read at all.
    result = identify(pokemon, "pokemon", build_read({}, None, "pokemon", "f" * 32), image_sig="f" * 32)
    assert result["status"] == "unknown"
    assert result["candidates"] == []
    assert "Type the name or the number" in result["reason"]
    assert "no artwork" in result["reason"]


def test_nothing_read_is_unknown_with_a_next_step(pokemon):
    result = identify(pokemon, "pokemon", build_read({}, None, "pokemon", None))
    assert result["status"] == "unknown"
    assert result["candidates"] == []
    assert "Type the name or the number" in result["reason"]


def test_unknown_over_http_attaches_no_card(client, settings):
    build_index(settings.index_dir, "pokemon", sorted(POKEMON, key=lambda r: r.card_id), source="test")
    response = client.post("/api/identify", json={"game": "pokemon", "hints": {"number": "188", "name": "Emberdrake"}})
    body = response.get_json()
    assert response.status_code == 200
    assert body["identification"]["status"] == "unknown"
    # No legacy `card` object, so nothing downstream can price a guess.
    assert "card" not in body
    assert body["message"] == body["identification"]["reason"]


# ── Reading what is printed ───────────────────────────────────────────────────


def test_printed_text_is_parsed_not_guessed():
    assert parse_printed_text("Illus. Someone 025/165 ★", "pokemon") == {
        "number": "025", "denominator": "165", "setCode": None,
    }
    assert parse_printed_text("sv2a 006/165 R", "pokemon") == {"number": "006", "denominator": "165", "setCode": "SV2A"}
    assert parse_printed_text("SWSH 123 promo", "pokemon")["number"] == "SWSH123"
    assert parse_printed_text("OP01 - 077 SR", "onepiece") == {"number": "OP01-077", "denominator": None, "setCode": "OP01"}
    assert parse_printed_text("P-041", "onepiece") == {"number": "P-041", "denominator": None, "setCode": "P"}
    assert parse_printed_text("no code here", "onepiece") == {"number": None, "denominator": None, "setCode": None}
    assert parse_printed_text("", "pokemon") == {"number": None, "denominator": None, "setCode": None}


def test_typed_hints_win_over_ocr_and_the_source_is_recorded():
    read = build_read({"number": "4"}, "Emberdrake 9/102", "pokemon", None)
    assert read["number"] == "4"
    assert read["denominator"] == "102"
    assert read["source"] == "hints+ocr"
    assert build_read({}, None, "pokemon", None)["source"] == "none"


# ── The index builder ─────────────────────────────────────────────────────────


def test_an_interrupted_build_resumes_and_ends_with_the_same_version(tmp_path):
    records = sorted(POKEMON, key=lambda r: r.card_id)
    sliced, whole = tmp_path / "sliced", tmp_path / "whole"

    first = build_index(sliced, "pokemon", records, source="test", max_records=4, now=lambda: FIXED_NOW)
    assert first["written"] == 4 and first["cards"] == 4
    assert first["complete"] is False and first["ready"] is False
    assert first["version"] is None and first["builtAt"] is None
    # A partial index reports its real coverage and is not called ready.
    partial = index_status(sliced, "pokemon")
    assert partial["cards"] == 4 and partial["ready"] is False

    second = build_index(sliced, "pokemon", records, source="test", max_records=4, now=lambda: FIXED_NOW)
    assert second["written"] == 4 and second["cards"] == 8 and second["complete"] is False

    third = build_index(sliced, "pokemon", records, source="test", now=lambda: FIXED_NOW)
    assert third["written"] == len(records) - 8
    assert third["complete"] is True and third["ready"] is True
    assert third["builtAt"] == "2026-12-18T09:30:00Z"

    one_shot = build_index(whole, "pokemon", records, source="test", now=lambda: FIXED_NOW)
    assert one_shot["written"] == len(records)
    assert third["version"] == one_shot["version"]
    assert third["version"].startswith("idx-1-")

    # Running a finished build again writes nothing and keeps the version.
    again = build_index(sliced, "pokemon", records, source="test", now=lambda: FIXED_NOW)
    assert again["written"] == 0 and again["version"] == third["version"]


def test_coverage_is_reported_per_game_language_and_set(tmp_path):
    build_index(tmp_path, "pokemon", sorted(POKEMON, key=lambda r: r.card_id), source="test", now=lambda: FIXED_NOW)
    status = index_status(tmp_path, "pokemon")
    assert status["cards"] == len(POKEMON)
    assert status["languages"] == {"en": 10, "ja": 1}
    assert status["sets"] == 4
    assert status["withImageSignature"] == 0
    assert index_status(tmp_path, "onepiece") is None


def test_a_different_source_needs_an_explicit_restart(tmp_path):
    records = sorted(POKEMON, key=lambda r: r.card_id)
    build_index(tmp_path, "pokemon", records, source="first", now=lambda: FIXED_NOW)
    with pytest.raises(ValueError, match="different source"):
        build_index(tmp_path, "pokemon", records, source="second", now=lambda: FIXED_NOW)
    rebuilt = build_index(tmp_path, "pokemon", records[:3], source="second", restart=True, now=lambda: FIXED_NOW)
    assert rebuilt["cards"] == 3 and rebuilt["complete"] is True


def test_the_version_changes_when_the_catalogue_does(tmp_path):
    records = sorted(POKEMON, key=lambda r: r.card_id)
    a = build_index(tmp_path / "a", "pokemon", records, source="test", now=lambda: FIXED_NOW)
    b = build_index(tmp_path / "b", "pokemon", records[:-1], source="test", now=lambda: FIXED_NOW)
    assert a["version"] != b["version"]


# ── Reading a photo: the artwork as evidence ──────────────────────────────────


def _art_index(index_dir, cards):
    """An index whose image signatures come from flat scans of the generated cards."""
    from image_signature import signature

    records = [
        CardRecord("zz1-4", "Emberdrake", "zz1", "Invented Dawn", "4", "en", "Rare Holo"),
        CardRecord("zz2-4", "Emberdrake", "zz2", "Invented Encore", "4", "en", "Rare Holo"),
    ]
    scans = {"zz1-4": cards["dawn"], "zz2-4": cards["encore"]}
    build_index(index_dir, "pokemon", records, source="test", signature_for=lambda r: signature(scans[r.card_id]))


def test_a_photo_picks_the_reprint_whose_artwork_it_shows(client, settings):
    import base64

    import synth

    # The same name and number in two sets, told apart only by the artwork.
    cards = {"dawn": synth.make_card(seed=11), "encore": synth.make_card(seed=12), "other": synth.make_card(seed=13)}
    _art_index(settings.index_dir, cards)
    assert client.get("/readiness").get_json()["referenceIndex"]["pokemon"]["withImageSignature"] == 2

    def ask(card):
        photo, _ = synth.place_on_table(card, scale=1.3, angle_deg=4)
        body = {
            "game": "pokemon",
            "image": base64.b64encode(synth.to_jpeg_bytes(photo)).decode(),
            "hints": {"number": "4", "name": "Emberdrake"},
        }
        response = client.post("/api/identify", json=body)
        assert response.status_code == 200
        return response.get_json()

    for name, card_id in (("dawn", "zz1-4"), ("encore", "zz2-4")):
        body = ask(cards[name])
        result = body["identification"]
        assert result["read"]["cardLocated"] is True and result["read"]["imageSignature"] is True
        assert result["status"] == "matched"
        assert result["candidates"][0]["cardId"] == card_id
        assert body["card"]["id"] == card_id
        image = [e for e in result["candidates"][0]["evidence"] if e["kind"] == "image"]
        assert image and image[0]["matched"] is True

    # A third printing that is not in the index: the typed name and number fit
    # both indexed prints, the artwork fits neither, and no print is chosen.
    body = ask(cards["other"])
    assert body["identification"]["status"] != "matched"
    assert "card" not in body
    for candidate in body["identification"]["candidates"]:
        assert [e["matched"] for e in candidate["evidence"] if e["kind"] == "image"] == [False]
