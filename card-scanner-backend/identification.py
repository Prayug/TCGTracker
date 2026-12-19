"""Identify a print from what could be read off the card.

Cheap retrieval first (collector number, name tokens, image signature), then a
rerank of the plausible candidates only. The result is one of:

  matched    one print is clearly ahead, backed by number or image evidence, and
             something read from the card fixes the set
  ambiguous  several prints fit; the collector picks
  unknown    nothing in the index is supported by what was read

A card outside the index must come back as unknown, not as its nearest
neighbour, so a collector number that no candidate carries vetoes a match.
"""

from __future__ import annotations

import re
from difflib import SequenceMatcher
from typing import Any

from image_signature import MATCH_BITS, MISMATCH_BITS, distance
from reference_index import ReferenceIndex, name_tokens, normalize_number, normalize_set_code, normalize_text

MATCH_SCORE = 0.72
MATCH_MARGIN = 0.12
PLAUSIBLE_SCORE = 0.45
NAME_SIMILAR = 0.82
MAX_RERANK = 400

# Weights of each kind of evidence when it was read and agrees.
W_NUMBER = 0.42
W_DENOMINATOR = 0.12
W_SET = 0.18
W_NAME = 0.30
W_LANGUAGE = 0.04
W_IMAGE = 0.30

# The catalogue stores ISO 639-1 codes; clients sometimes send these instead.
_LANGUAGE_ALIASES = {"jp": "ja", "jpn": "ja", "japanese": "ja", "eng": "en", "english": "en"}

_ONEPIECE_CODE = re.compile(r"\b((?:OP|ST|EB|PRB)\s?-?\s?\d{2})\s?-\s?(\d{3})\b|\b(P)\s?-\s?(\d{3})\b", re.IGNORECASE)
_FRACTION = re.compile(r"\b([A-Z]{0,4}\d{1,3}[A-Z]?)\s*/\s*([A-Z]{0,3}\d{1,3})\b", re.IGNORECASE)
_PROMO = re.compile(r"\b((?:SWSH|SVP|SM|XY|BW|DP|HGSS)\s?-?\s?\d{1,3})\b", re.IGNORECASE)
_JP_SET = re.compile(r"\b(s(?:v)?\d{1,2}[a-z]?|sm\d{1,2}[a-z+]?)\b", re.IGNORECASE)


def parse_printed_text(text: str, game: str) -> dict[str, str | None]:
    """Pull a collector number, set size and set code out of raw text from the card.

    Used for OCR output and for a typed string alike. Returns only what the
    text actually contains; nothing is guessed.
    """
    out: dict[str, str | None] = {"number": None, "denominator": None, "setCode": None}
    if not text:
        return out
    if game == "onepiece":
        m = _ONEPIECE_CODE.search(text)
        if m:
            if m.group(1):
                prefix = re.sub(r"[\s-]", "", m.group(1)).upper()
                out["number"] = f"{prefix}-{m.group(2)}"
                out["setCode"] = prefix
            else:
                out["number"] = f"P-{m.group(4)}"
                out["setCode"] = "P"
        return out
    m = _FRACTION.search(text)
    if m:
        out["number"] = m.group(1).upper()
        out["denominator"] = m.group(2).upper()
    else:
        p = _PROMO.search(text)
        if p:
            out["number"] = re.sub(r"[\s-]", "", p.group(1)).upper()
    s = _JP_SET.search(text)
    if s:
        out["setCode"] = s.group(1).upper()
    return out


def build_read(hints: dict[str, Any] | None, ocr_text: str | None, game: str, image_sig: str | None) -> dict[str, Any]:
    """Merge typed or client-read hints with OCR text. Hints win where both exist."""
    hints = hints or {}
    parsed = parse_printed_text(ocr_text or "", game)
    if isinstance(hints.get("number"), str) and "/" in hints["number"] and game != "onepiece":
        typed = parse_printed_text(hints["number"], game)
        hints = {**hints, "number": typed["number"] or hints["number"], "denominator": hints.get("denominator") or typed["denominator"]}

    def pick(key: str) -> str | None:
        value = hints.get(key)
        if isinstance(value, (str, int)) and str(value).strip():
            return str(value).strip()
        return parsed.get(key)

    name = hints.get("name")
    name = str(name).strip() if isinstance(name, str) and name.strip() else None
    language = hints.get("language")
    language = str(language).strip().lower() if isinstance(language, str) and language.strip() else None
    language = _LANGUAGE_ALIASES.get(language, language) if language else None
    used_hints = any(hints.get(k) for k in ("number", "denominator", "setCode", "name"))
    used_ocr = bool(ocr_text and any(parsed.values()))
    source = "hints+ocr" if used_hints and used_ocr else "hints" if used_hints else "ocr" if used_ocr else "none"
    return {
        "source": source,
        "number": pick("number"),
        "denominator": pick("denominator"),
        "setCode": pick("setCode"),
        "name": name,
        "language": language,
        "imageSignature": image_sig is not None,
    }


def _name_similarity(read_norm: str, row: Any) -> float:
    best = 0.0
    for candidate in (row["name_norm"], row["match_name_norm"]):
        if not candidate:
            continue
        if candidate == read_norm:
            return 1.0
        a, b = set(read_norm.split()), set(candidate.split())
        if a and b:
            best = max(best, 0.9 * len(a & b) / len(a | b) + (0.1 if a <= b or b <= a else 0.0))
        # Character-level comparison only when it could still change the answer.
        matcher = SequenceMatcher(None, read_norm, candidate, autojunk=False)
        if matcher.real_quick_ratio() > best and matcher.quick_ratio() > best:
            best = max(best, matcher.ratio())
    return best


def _score(row: Any, read: dict[str, Any], index: ReferenceIndex, image_sig: str | None, game: str) -> dict[str, Any]:
    """Score one candidate against what was read.

    contradicted  the number or the name read from the card rules this print out
    setConflict   a set code was read and this print is from another set
    pinsSet       some evidence fixes the set, not just the name and number
    """
    evidence: list[dict[str, Any]] = []
    gained = 0.0
    available = 0.0
    contradicted = False
    set_conflict = False
    pins_set = False

    number = normalize_number(read.get("number"))
    if number:
        available += W_NUMBER
        ok = row["number_norm"] == number
        gained += W_NUMBER if ok else 0.0
        contradicted = contradicted or not ok
        # A One Piece number (OP01-077) names its set. A Pokemon number does not:
        # the same name and number recur across reprints and languages.
        pins_set = pins_set or (ok and game == "onepiece")
        evidence.append({
            "kind": "collector_number", "matched": ok,
            "detail": f"Collector number {read['number']} matches." if ok
            else f"Collector number read as {read['number']}; this print is {row['number'] or 'unnumbered'}.",
        })

    denominator = normalize_number(read.get("denominator"))
    if denominator and denominator.isdigit():
        available += W_DENOMINATOR
        sizes = index.set_sizes(row["set_code_norm"])
        want = int(denominator)
        # The printed set size never exceeds the highest number in the set and
        # is rarely far below the count of cards catalogued for it.
        ok = sizes["maxNumber"] >= want and sizes["count"] >= int(want * 0.6)
        gained += W_DENOMINATOR if ok else 0.0
        evidence.append({
            "kind": "denominator", "matched": ok,
            "detail": f"Set size {denominator} is consistent with {row['set_name']} ({sizes['count']} cards catalogued)." if ok
            else f"Set size {denominator} does not fit {row['set_name']} ({sizes['count']} cards catalogued).",
        })

    set_code = normalize_set_code(read.get("setCode"))
    if set_code:
        available += W_SET
        ok = row["set_code_norm"] == set_code
        gained += W_SET if ok else 0.0
        pins_set = pins_set or ok
        set_conflict = not ok
        evidence.append({
            "kind": "set_code", "matched": ok,
            "detail": f"Set code {read['setCode']} matches." if ok
            else f"Set code read as {read['setCode']}; this print is from {row['set_code']}.",
        })

    name_norm = normalize_text(read.get("name"))
    if name_norm:
        available += W_NAME
        sim = _name_similarity(name_norm, row)
        ok = sim >= NAME_SIMILAR
        gained += W_NAME * sim if ok else 0.0
        contradicted = contradicted or sim < 0.5
        evidence.append({
            "kind": "name", "matched": ok,
            "detail": f"Name matches {row['name']} (similarity {sim:.2f})." if ok
            else f"Name read as {read['name']}; this print is {row['name']} (similarity {sim:.2f}).",
        })

    language = read.get("language")
    language_conflict = False
    if language:
        available += W_LANGUAGE
        ok = row["language"] == language
        gained += W_LANGUAGE if ok else 0.0
        language_conflict = not ok
        evidence.append({
            "kind": "language", "matched": ok,
            "detail": f"Language {language} matches." if ok else f"Language read as {language}; this print is {row['language']}.",
        })

    if image_sig and row["image_sig"]:
        dist = distance(image_sig, row["image_sig"])
        if dist is not None:
            available += W_IMAGE
            face, art = dist
            if art <= MATCH_BITS and face <= MISMATCH_BITS:
                gained += W_IMAGE
                pins_set = True
                evidence.append({"kind": "image", "matched": True,
                                 "detail": f"Artwork matches the reference image ({art} of 64 bits differ)."})
            elif art >= MISMATCH_BITS:
                contradicted = contradicted or not number
                evidence.append({"kind": "image", "matched": False,
                                 "detail": f"Artwork differs from the reference image ({art} of 64 bits differ)."})
            else:
                gained += W_IMAGE * 0.4
                evidence.append({"kind": "image", "matched": False,
                                 "detail": f"Artwork is similar to the reference image but not a clear match ({art} of 64 bits differ)."})

    return {
        "score": gained / available if available > 0 else 0.0,
        "evidence": evidence,
        "contradicted": contradicted,
        "setConflict": set_conflict,
        "languageConflict": language_conflict,
        "pinsSet": pins_set,
        "row": row,
    }


def _candidate(row: Any, game: str, score: float, evidence: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "cardId": row["card_id"],
        "game": game,
        "name": row["name"],
        "setCode": row["set_code"],
        "setName": row["set_name"],
        "number": row["number"],
        "language": row["language"],
        "rarity": row["rarity"],
        "variant": row["variant"],
        "score": round(float(score), 3),
        "evidence": evidence,
    }


def identify(
    index: ReferenceIndex,
    game: str,
    read: dict[str, Any],
    *,
    image_sig: str | None = None,
    limit: int = 5,
) -> dict[str, Any]:
    status = index.status()
    base = {
        "requiresConfirmation": True,
        "game": game,
        "read": read,
        "index": {"version": status["version"], "cards": status["cards"], "complete": status["complete"]},
    }
    number = normalize_number(read.get("number"))
    name_norm = normalize_text(read.get("name"))
    if not number and not name_norm and not image_sig:
        return {
            **base,
            "status": "unknown",
            "reason": "Nothing on the card could be read. Type the name or the number printed on the card.",
            "candidates": [],
        }
    if not number and not name_norm and not status.get("withImageSignature"):
        return {
            **base,
            "status": "unknown",
            "reason": (
                "No text was read from the photo, and this index has no artwork to compare it with. "
                "Type the name or the number printed on the card."
            ),
            "candidates": [],
        }

    # Cheap retrieval: number hits, name-token hits and image-signature hits.
    pool: dict[str, Any] = {}
    if number:
        for row in index.by_number(number, MAX_RERANK):
            pool[row["card_id"]] = row
    if name_norm:
        for row in index.by_name_tokens(name_tokens(read.get("name")), MAX_RERANK):
            pool.setdefault(row["card_id"], row)
    if image_sig:
        for row in index.with_signature():
            if row["card_id"] in pool:
                continue
            dist = distance(image_sig, row["image_sig"])
            if dist is not None and dist[1] <= MISMATCH_BITS - 6:
                pool[row["card_id"]] = row
                if len(pool) >= MAX_RERANK:
                    break

    scored = [_score(row, read, index, image_sig, game) for row in pool.values()]
    scored.sort(key=lambda item: (-item["score"], item["row"]["card_id"]))

    def as_candidates(items: list[dict[str, Any]], count: int) -> list[dict[str, Any]]:
        return [_candidate(i["row"], game, i["score"], i["evidence"]) for i in items[:count]]

    fits = [item for item in scored if not item["contradicted"] and item["score"] >= PLAUSIBLE_SCORE]
    if not fits:
        weak = as_candidates([item for item in scored if item["score"] > 0], min(3, limit))
        if number and not any(item["row"]["number_norm"] == number for item in scored):
            reason = f"No card in the index has collector number {read['number']}. It may be newer than the index or from another game."
        elif number and name_norm:
            reason = f"No card in the index has number {read['number']} with a name like {read['name']}."
        else:
            reason = "Nothing in the index is supported by what was read from the card."
        return {**base, "status": "unknown", "reason": reason, "candidates": weak}

    # A set code read from the card outranks everything else about which print
    # this is. If no fitting print is from that set, the card as read is not in
    # the index: say so and show the near misses, rather than match a reprint.
    set_code = normalize_set_code(read.get("setCode"))
    plausible = [item for item in fits if not item["setConflict"]]
    if set_code and not plausible:
        if index.has_set(set_code):
            reason = f"Set {read['setCode']} is in the index, but no print in it fits what was read."
        else:
            reason = (
                f"Set code {read['setCode']} is not in the index. The card may be newer than the index, "
                "or the code is written differently here."
            )
        return {**base, "status": "unknown", "reason": reason, "candidates": as_candidates(fits, min(3, limit))}

    # The language read from the card is part of the print, like the set: a
    # Japanese card is never priced as the English print that shares its code.
    language = read.get("language")
    if language:
        same_language = [item for item in plausible if not item["languageConflict"]]
        if not same_language:
            others = ", ".join(sorted({str(item["row"]["language"]) for item in plausible}))
            reason = (
                f"The card was read as {language}, and the index has this card only in {others}. "
                f"The {language} print is not in the index."
            )
            return {**base, "status": "unknown", "reason": reason, "candidates": as_candidates(plausible, min(3, limit))}
        plausible = same_language

    candidates = as_candidates(plausible, limit)
    top = plausible[0]
    runner_up = plausible[1]["score"] if len(plausible) > 1 else 0.0
    strong = any(e["matched"] and e["kind"] in ("collector_number", "image") for e in top["evidence"])
    agreeing = sum(1 for e in top["evidence"] if e["matched"])
    clear = top["score"] >= MATCH_SCORE and top["score"] - runner_up >= MATCH_MARGIN and strong and agreeing >= 2
    if clear and top["pinsSet"]:
        return {**base, "status": "matched", "reason": None, "candidates": candidates}

    if len(plausible) > 1 and top["score"] - runner_up < MATCH_MARGIN:
        reason = f"{len(plausible)} prints fit what was read. Pick the one that matches the card in hand."
    elif clear:
        reason = (
            "The name and number fit one print in the index, but nothing read from the card confirms the set. "
            "The same name and number can recur in a set that is not in the index. Confirm it, or add the set code."
        )
    elif not strong:
        reason = "The name fits, but no collector number or artwork match confirms the exact print."
    else:
        reason = "Only one kind of evidence was read. Confirm the print, or add the name or number."
    return {**base, "status": "ambiguous", "reason": reason, "candidates": candidates}
