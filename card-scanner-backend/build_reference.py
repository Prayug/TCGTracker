"""
Build the local reference index used for card identification.

Sources are local only. Nothing is downloaded and no API key is needed.

  # From the app's own catalogue database (opened read-only):
  python build_reference.py --from-app-db /path/to/tcg-prices.db --game pokemon --game onepiece

  # From a JSONL export (one card per line: cardId, name, setCode, setName, number, language):
  python build_reference.py --from-jsonl cards.jsonl --game pokemon

  # Add image signatures from card images you already hold, named <cardId>.jpg or .png:
  python build_reference.py --from-app-db ... --game pokemon --images-dir /path/to/images

The build is resumable: stop it at any point and run the same command again.
`--restart` discards a partial or older index and starts over.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Callable

from reference_index import (
    GAMES,
    CardRecord,
    build_index,
    index_status,
    records_from_app_db,
    records_from_jsonl,
)
from service_config import Settings


def _signature_reader(images_dir: Path | None) -> Callable[[CardRecord], str | None] | None:
    if images_dir is None:
        return None
    import cv2

    from image_signature import signature

    def read(record: CardRecord) -> str | None:
        safe = record.card_id.replace("/", "_").replace(":", "_")
        for ext in (".jpg", ".jpeg", ".png", ".webp"):
            path = images_dir / f"{safe}{ext}"
            if path.exists():
                img = cv2.imread(str(path))
                if img is not None:
                    return signature(img)
        return None

    return read


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--from-app-db", type=Path, help="App catalogue SQLite database (read-only)")
    parser.add_argument("--from-jsonl", type=Path, help="JSONL card export")
    parser.add_argument("--game", action="append", choices=GAMES, help="Game to index (repeatable)")
    parser.add_argument("--images-dir", type=Path, help="Folder of local card images named <cardId>.<ext>")
    parser.add_argument("--index-dir", type=Path, help="Where the index lives (default: SCANNER_INDEX_DIR)")
    parser.add_argument("--max-records", type=int, help="Stop after this many new records (resume later)")
    parser.add_argument("--restart", action="store_true", help="Discard the existing index for the game first")
    parser.add_argument("--status", action="store_true", help="Print coverage and exit")
    args = parser.parse_args(argv)

    index_dir = args.index_dir or Settings.from_env().index_dir
    games = args.game or list(GAMES)

    if args.status:
        print(json.dumps({game: index_status(index_dir, game) for game in GAMES}, indent=2))
        return 0
    if bool(args.from_app_db) == bool(args.from_jsonl):
        parser.error("give exactly one of --from-app-db or --from-jsonl")
    if args.from_jsonl and len(games) != 1:
        parser.error("--from-jsonl needs exactly one --game")

    for game in games:
        if args.from_app_db:
            if not args.from_app_db.exists():
                parser.error(f"database not found: {args.from_app_db}")
            records = records_from_app_db(args.from_app_db, game)
            source = f"app-db:{args.from_app_db.name}"
        else:
            records = records_from_jsonl(args.from_jsonl)
            source = f"jsonl:{args.from_jsonl.name}"
        result = build_index(
            index_dir,
            game,
            records,
            source=source,
            signature_for=_signature_reader(args.images_dir),
            max_records=args.max_records,
            restart=args.restart,
        )
        state = "complete" if result["complete"] else "partial, run again to continue"
        print(
            f"{game}: {result['cards']} cards in {result['sets']} sets ({state}); "
            f"added {result['written']} this run; version {result['version'] or 'pending'}"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
