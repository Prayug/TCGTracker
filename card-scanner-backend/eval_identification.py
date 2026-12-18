"""
Measure identification on the local reference index. Text evidence only.

Two questions, each answered with counts:

  closed set  Cards that are in the index, queried by what is printed on them.
              How often is the right print the single match, among the
              candidates, or missed?
  open set    Whole sets are left out of a scratch copy of the index and their
              cards are queried against it. Every "matched" answer is a
              confident wrong match by construction.

This does not measure reading a photo (OCR or image signature); the queries are
the catalogue's own name and number, as a collector would type them.

  python eval_identification.py --index-dir index_data --game pokemon --scratch /tmp/scratch-dir
"""

from __future__ import annotations

import argparse
import json
import shutil
import sqlite3
import sys
from collections import Counter
from pathlib import Path

from identification import build_read, identify
from reference_index import CardRecord, ReferenceIndex, build_index, index_path

MODES = {
    "number+name": lambda row: {"number": row["number"], "name": row["name"]},
    "number+name+set": lambda row: {"number": row["number"], "name": row["name"], "setCode": row["set_code"]},
    "number only": lambda row: {"number": row["number"]},
    "name only": lambda row: {"name": row["name"]},
}


def _rows(index_dir: Path, game: str) -> list[sqlite3.Row]:
    conn = sqlite3.connect(f"file:{index_path(index_dir, game)}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    try:
        return conn.execute("SELECT * FROM cards WHERE number IS NOT NULL AND number != '' ORDER BY card_id").fetchall()
    finally:
        conn.close()


def _record(row: sqlite3.Row) -> CardRecord:
    return CardRecord(
        card_id=row["card_id"], name=row["name"], set_code=row["set_code"], set_name=row["set_name"],
        number=row["number"], language=row["language"], rarity=row["rarity"], variant=row["variant"],
    )


def closed_set(index_dir: Path, game: str, stride: int) -> dict[str, dict[str, int]]:
    rows = _rows(index_dir, game)[::stride]
    index = ReferenceIndex(index_dir, game)
    out: dict[str, dict[str, int]] = {}
    try:
        for mode, make in MODES.items():
            tally: Counter[str] = Counter()
            for row in rows:
                result = identify(index, game, build_read(make(row), None, game, None), limit=10)
                ids = [c["cardId"] for c in result["candidates"]]
                if result["status"] == "matched":
                    tally["matched correct" if ids[0] == row["card_id"] else "matched WRONG"] += 1
                elif result["status"] == "ambiguous":
                    if ids == [row["card_id"]]:
                        tally["ambiguous, truth is the only candidate"] += 1
                    elif row["card_id"] in ids:
                        tally["ambiguous, truth among the candidates"] += 1
                    else:
                        tally["ambiguous, truth beyond the first 10"] += 1
                else:
                    tally["unknown"] += 1
            out[mode] = {"queries": len(rows), **dict(sorted(tally.items()))}
    finally:
        index.close()
    return out


def open_set(index_dir: Path, game: str, scratch: Path, every: int, stride: int) -> dict[str, dict[str, int]]:
    rows = _rows(index_dir, game)
    sets = sorted({row["set_code_norm"] for row in rows})
    held = set(sets[::every])
    kept = [_record(row) for row in rows if row["set_code_norm"] not in held]
    queries = [row for row in rows if row["set_code_norm"] in held][::stride]
    target = scratch / "open-set-index"
    if target.exists():
        shutil.rmtree(target)
    build_index(target, game, kept, source="eval-open-set", restart=True)
    index = ReferenceIndex(target, game)
    out: dict[str, dict[str, int]] = {}
    try:
        for mode, make in MODES.items():
            tally: Counter[str] = Counter()
            for row in queries:
                result = identify(index, game, build_read(make(row), None, game, None), limit=10)
                tally[{"matched": "matched WRONG", "ambiguous": "ambiguous (collector must pick; none is right)",
                       "unknown": "unknown (correct)"}[result["status"]]] += 1
            out[mode] = {"queries": len(queries), "setsHeldOut": len(held), **dict(sorted(tally.items()))}
    finally:
        index.close()
        shutil.rmtree(target, ignore_errors=True)
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--index-dir", type=Path, required=True)
    parser.add_argument("--game", default="pokemon")
    parser.add_argument("--scratch", type=Path, required=True, help="Folder for the temporary open-set index")
    parser.add_argument("--stride", type=int, default=7, help="Query every Nth card")
    parser.add_argument("--hold-out-every", type=int, default=10, help="Hold out every Nth set")
    args = parser.parse_args(argv)
    if not index_path(args.index_dir, args.game).exists():
        print(f"not measured: no {args.game} index in {args.index_dir}")
        return 1
    report = {
        "game": args.game,
        "evidence": "typed name and collector number from the catalogue (no photo reading)",
        "closedSet": closed_set(args.index_dir, args.game, args.stride),
        "openSet": open_set(args.index_dir, args.game, args.scratch, args.hold_out_every, args.stride),
    }
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
