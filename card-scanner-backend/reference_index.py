"""Local reference index for card identification.

One SQLite file per game under the index directory. The index is built only
from data already on this machine (the app's own catalogue database, a JSONL
export, and optionally a folder of card images you already hold). Nothing is
downloaded. A build is resumable: it commits in batches with a cursor, and a
partial index stays searchable and says that it is partial.
"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable, Iterator

SCHEMA_VERSION = 1
GAMES = ("pokemon", "onepiece")
BATCH = 500

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cards (
  card_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_norm TEXT NOT NULL,
  match_name_norm TEXT,
  set_code TEXT NOT NULL,
  set_code_norm TEXT NOT NULL,
  set_name TEXT NOT NULL,
  number TEXT,
  number_norm TEXT,
  language TEXT NOT NULL,
  rarity TEXT,
  variant TEXT,
  image_sig TEXT
);
CREATE INDEX IF NOT EXISTS idx_cards_number ON cards(number_norm);
CREATE INDEX IF NOT EXISTS idx_cards_set ON cards(set_code_norm, number_norm);
CREATE TABLE IF NOT EXISTS name_tokens (token TEXT NOT NULL, card_id TEXT NOT NULL, PRIMARY KEY (token, card_id));
"""


def normalize_text(value: str | None) -> str:
    """Lower-case, strip accents and punctuation; keep letters and digits of any script."""
    if not value:
        return ""
    text = unicodedata.normalize("NFKC", str(value))
    text = "".join(c for c in unicodedata.normalize("NFD", text) if unicodedata.category(c) != "Mn")
    text = text.lower()
    return " ".join(re.findall(r"[^\W_]+", text, flags=re.UNICODE))


def normalize_number(value: str | None) -> str:
    """Collector number for matching: upper-case, no spaces, numeric parts without leading zeros."""
    if value is None:
        return ""
    text = unicodedata.normalize("NFKC", str(value)).upper().strip()
    text = text.split("/")[0]
    text = re.sub(r"[\s_]+", "", text)
    return re.sub(r"\d+", lambda m: str(int(m.group(0))), text)


def normalize_set_code(value: str | None) -> str:
    if not value:
        return ""
    return re.sub(r"[^A-Z0-9]", "", unicodedata.normalize("NFKC", str(value)).upper())


def name_tokens(value: str | None) -> list[str]:
    norm = normalize_text(value)
    tokens = [t for t in norm.split() if len(t) >= 2 or not t.isascii()]
    return sorted(set(tokens))


@dataclass(frozen=True)
class CardRecord:
    card_id: str
    name: str
    set_code: str
    set_name: str
    number: str | None
    language: str
    rarity: str | None = None
    match_name: str | None = None
    variant: str | None = None


def index_path(index_dir: Path, game: str) -> Path:
    if game not in GAMES:
        raise ValueError(f"unknown game: {game}")
    return Path(index_dir) / f"{game}.sqlite"


def _connect(path: Path, *, read_only: bool) -> sqlite3.Connection:
    if read_only:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, check_same_thread=False)
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    return conn


def _meta(conn: sqlite3.Connection) -> dict[str, str]:
    return {row["key"]: row["value"] for row in conn.execute("SELECT key, value FROM meta")}


def _set_meta(conn: sqlite3.Connection, **values: Any) -> None:
    conn.executemany(
        "INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [(k, str(v)) for k, v in values.items()],
    )


def _content_version(conn: sqlite3.Connection) -> str:
    h = hashlib.sha256()
    for row in conn.execute(
        "SELECT card_id, name_norm, set_code_norm, number_norm, language, COALESCE(variant, ''), COALESCE(image_sig, '') "
        "FROM cards ORDER BY card_id"
    ):
        h.update("\x1f".join(str(v) for v in row).encode("utf-8"))
        h.update(b"\x1e")
    return f"idx-{SCHEMA_VERSION}-{h.hexdigest()[:12]}"


def build_index(
    index_dir: Path,
    game: str,
    records: Iterable[CardRecord],
    *,
    source: str,
    signature_for: Callable[[CardRecord], str | None] | None = None,
    now: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
    max_records: int | None = None,
    restart: bool = False,
) -> dict[str, Any]:
    """
    Build or resume the index for one game.

    `records` must be yielded in a stable order (the builders sort by card id).
    Progress is committed every BATCH records together with a cursor, so an
    interrupted build resumes after the last committed card. `max_records`
    stops early (used to prove resumption in tests and to build in slices).
    """
    path = index_path(index_dir, game)
    if restart and path.exists():
        path.unlink()
    conn = _connect(path, read_only=False)
    try:
        conn.executescript(_SCHEMA)
        meta = _meta(conn)
        if meta.get("source") not in (None, source) or meta.get("schema") not in (None, str(SCHEMA_VERSION)):
            raise ValueError(
                f"{path.name} was built from a different source ({meta.get('source')}). "
                "Pass restart=True (--restart) to rebuild it."
            )
        cursor = meta.get("cursor") or ""
        _set_meta(conn, schema=SCHEMA_VERSION, game=game, source=source, complete=0, cursor=cursor)
        conn.commit()

        written = 0
        pending = 0
        finished = True
        for record in records:
            if cursor and record.card_id <= cursor:
                continue
            if max_records is not None and written >= max_records:
                finished = False
                break
            sig = signature_for(record) if signature_for is not None else None
            conn.execute(
                "INSERT OR REPLACE INTO cards(card_id, name, name_norm, match_name_norm, set_code, set_code_norm, "
                "set_name, number, number_norm, language, rarity, variant, image_sig) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    record.card_id,
                    record.name,
                    normalize_text(record.name),
                    normalize_text(record.match_name) or None,
                    record.set_code,
                    normalize_set_code(record.set_code),
                    record.set_name,
                    record.number,
                    normalize_number(record.number) or None,
                    record.language or "en",
                    record.rarity,
                    record.variant,
                    sig,
                ),
            )
            tokens = set(name_tokens(record.name)) | set(name_tokens(record.match_name))
            conn.executemany(
                "INSERT OR IGNORE INTO name_tokens(token, card_id) VALUES(?, ?)",
                [(t, record.card_id) for t in tokens],
            )
            written += 1
            pending += 1
            cursor = record.card_id
            if pending >= BATCH:
                _set_meta(conn, cursor=cursor)
                conn.commit()
                pending = 0
        _set_meta(conn, cursor=cursor)
        if finished:
            _set_meta(
                conn,
                complete=1,
                version=_content_version(conn),
                built_at=now().strftime("%Y-%m-%dT%H:%M:%SZ"),
            )
        conn.commit()
        return {**status_from_connection(conn), "written": written}
    finally:
        conn.close()


def status_from_connection(conn: sqlite3.Connection) -> dict[str, Any]:
    meta = _meta(conn)
    cards = int(conn.execute("SELECT COUNT(*) FROM cards").fetchone()[0])
    complete = meta.get("complete") == "1"
    languages = {row[0]: int(row[1]) for row in conn.execute("SELECT language, COUNT(*) FROM cards GROUP BY language")}
    sets = int(conn.execute("SELECT COUNT(DISTINCT set_code_norm) FROM cards").fetchone()[0])
    with_sig = int(conn.execute("SELECT COUNT(*) FROM cards WHERE image_sig IS NOT NULL").fetchone()[0])
    return {
        "ready": complete and cards > 0,
        "cards": cards,
        "version": meta.get("version") if complete else None,
        "builtAt": meta.get("built_at") if complete else None,
        "complete": complete,
        "sets": sets,
        "languages": languages,
        "withImageSignature": with_sig,
    }


def index_status(index_dir: Path, game: str) -> dict[str, Any] | None:
    """Coverage for one game, or None when no index file exists."""
    path = index_path(index_dir, game)
    if not path.exists():
        return None
    try:
        conn = _connect(path, read_only=True)
    except sqlite3.Error:
        return None
    try:
        return status_from_connection(conn)
    except sqlite3.Error:
        return None
    finally:
        conn.close()


class ReferenceIndex:
    """Read-only access to one game's index."""

    def __init__(self, index_dir: Path, game: str) -> None:
        self.game = game
        self.path = index_path(index_dir, game)
        self._conn = _connect(self.path, read_only=True)
        self._set_sizes: dict[str, dict[str, int]] = {}

    def close(self) -> None:
        self._conn.close()

    def status(self) -> dict[str, Any]:
        return status_from_connection(self._conn)

    def by_number(self, number_norm: str, limit: int = 400) -> list[sqlite3.Row]:
        return self._conn.execute("SELECT * FROM cards WHERE number_norm = ? LIMIT ?", (number_norm, limit)).fetchall()

    def by_name_tokens(self, tokens: list[str], limit: int = 400) -> list[sqlite3.Row]:
        if not tokens:
            return []
        marks = ",".join("?" for _ in tokens)
        return self._conn.execute(
            f"SELECT c.*, COUNT(*) AS hits FROM name_tokens t JOIN cards c ON c.card_id = t.card_id "
            f"WHERE t.token IN ({marks}) GROUP BY c.card_id ORDER BY hits DESC, c.card_id LIMIT ?",
            (*tokens, limit),
        ).fetchall()

    def with_signature(self) -> Iterator[sqlite3.Row]:
        yield from self._conn.execute("SELECT * FROM cards WHERE image_sig IS NOT NULL")

    def has_set(self, set_code_norm: str) -> bool:
        row = self._conn.execute("SELECT 1 FROM cards WHERE set_code_norm = ? LIMIT 1", (set_code_norm,)).fetchone()
        return row is not None

    def set_sizes(self, set_code_norm: str) -> dict[str, int]:
        cached = self._set_sizes.get(set_code_norm)
        if cached is not None:
            return cached
        row = self._conn.execute(
            "SELECT COUNT(*) AS n, MAX(CAST(number_norm AS INTEGER)) AS top FROM cards WHERE set_code_norm = ?",
            (set_code_norm,),
        ).fetchone()
        sizes = {"count": int(row["n"] or 0), "maxNumber": int(row["top"] or 0)}
        self._set_sizes[set_code_norm] = sizes
        return sizes


# ── Sources (all local) ───────────────────────────────────────────────────────


def records_from_app_db(db_path: Path, game: str) -> Iterator[CardRecord]:
    """Read the app's own catalogue tables. The database is opened read-only and immutable."""
    conn = sqlite3.connect(f"file:{db_path}?mode=ro&immutable=1", uri=True)
    conn.row_factory = sqlite3.Row
    try:
        if game == "pokemon":
            query = (
                "SELECT cardId, cardName, setId, setName, cardNumber, rarity, language, matchName "
                "FROM catalog_cards ORDER BY cardId"
            )
            for row in conn.execute(query):
                yield CardRecord(
                    card_id=str(row["cardId"]),
                    name=str(row["cardName"]),
                    set_code=str(row["setId"]),
                    set_name=str(row["setName"]),
                    number=row["cardNumber"],
                    language=str(row["language"] or "en"),
                    rarity=row["rarity"],
                    match_name=row["matchName"],
                )
        elif game == "onepiece":
            query = (
                "SELECT catalogId, cardSetId, cardImageId, cardName, setId, setName, rarity "
                "FROM onepiece_catalog ORDER BY catalogId"
            )
            for row in conn.execute(query):
                code = str(row["cardSetId"])
                image_id = str(row["cardImageId"] or "")
                variant = image_id[len(code) :].strip("_- ") if image_id.startswith(code) else None
                yield CardRecord(
                    card_id=str(row["catalogId"]),
                    name=str(row["cardName"]),
                    set_code=code.split("-")[0] if "-" in code else str(row["setId"]),
                    set_name=str(row["setName"]),
                    number=code,
                    language="en",
                    rarity=row["rarity"],
                    variant=variant or None,
                )
        else:
            raise ValueError(f"unknown game: {game}")
    finally:
        conn.close()


def records_from_jsonl(path: Path) -> Iterator[CardRecord]:
    rows = []
    with Path(path).open(encoding="utf-8") as handle:
        for line in handle:
            if line.strip():
                rows.append(json.loads(line))
    rows.sort(key=lambda r: str(r["cardId"]))
    for r in rows:
        yield CardRecord(
            card_id=str(r["cardId"]),
            name=str(r["name"]),
            set_code=str(r.get("setCode") or ""),
            set_name=str(r.get("setName") or ""),
            number=r.get("number"),
            language=str(r.get("language") or "en"),
            rarity=r.get("rarity"),
            match_name=r.get("matchName"),
            variant=r.get("variant"),
        )
