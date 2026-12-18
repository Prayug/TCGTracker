"""
Deterministic train / validation / test manifests for grading data.

The split is made once, at the level of source images, before any cropping or
augmentation. Images that could leak into each other are put in one group and
a group never spans two splits:

  specimen   the same physical card (front, back, retakes)
  cert       the same grading-company certificate
  family     near-duplicate images (re-uploads, resized copies, stock photos)
  session    the same capture session or scrape batch

A group's split comes from a hash of the seed and the group's stable key, not
from file order. A rebuild passes the previous manifest, so earlier rows keep
their split and a new image that would link a held-out group to a training
group is refused instead of silently moving one of them. Only a real,
held-out, non-leaking label counts as evaluation data.

No torch here: this module is used by training, evaluation and the tests.
"""

from __future__ import annotations

import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Iterable

MANIFEST_VERSION = 1
SPLITS = ("train", "val", "test")
DEFAULT_FRACTIONS = {"train": 0.70, "val": 0.15, "test": 0.15}
FAMILY_MAX_BITS = 6  # Hamming distance between 64-bit image hashes that counts as the same picture

# Where a label came from. Only the first group is evidence about a real card.
REAL_LABEL_SOURCES = ("grading-company-cert", "grading-company-return")
WEAK_LABEL_SOURCES = ("listing-title", "seller-claim", "self-assessed")
SYNTHETIC_LABEL_SOURCE = "synthetic"

# The smallest held-out set that is reported as a measurement at all.
MIN_EVAL_SPECIMENS = 50


def image_hash(bgr) -> str:
    """64-bit perceptual hash of an image, as hex. Used only to group near-duplicates."""
    import cv2

    from image_signature import _phash

    return f"{_phash(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)):016x}"


def _hamming(a: str, b: str) -> int:
    return bin(int(a, 16) ^ int(b, 16)).count("1")


class _UnionFind:
    def __init__(self, n: int) -> None:
        self.parent = list(range(n))

    def find(self, i: int) -> int:
        while self.parent[i] != i:
            self.parent[i] = self.parent[self.parent[i]]
            i = self.parent[i]
        return i

    def union(self, a: int, b: int) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[max(ra, rb)] = min(ra, rb)


def assign_groups(rows: list[dict[str, Any]], *, family_max_bits: int = FAMILY_MAX_BITS) -> list[str]:
    """Return one group key per row. Rows that share a specimen, cert, session or image family share a key."""
    n = len(rows)
    uf = _UnionFind(n)
    for field in ("specimen", "cert", "session"):
        first: dict[str, int] = {}
        for i, row in enumerate(rows):
            value = row.get(field)
            if value is None or str(value).strip() == "":
                continue
            key = str(value).strip()
            if key in first:
                uf.union(first[key], i)
            else:
                first[key] = i

    hashed = [(i, str(row["imageHash"])) for i, row in enumerate(rows) if row.get("imageHash")]
    exact: dict[str, int] = {}
    distinct: list[tuple[int, str]] = []
    for i, h in hashed:
        if h in exact:
            uf.union(exact[h], i)
        else:
            exact[h] = i
            distinct.append((i, h))
    if family_max_bits > 0:
        for a in range(len(distinct)):
            ia, ha = distinct[a]
            for b in range(a + 1, len(distinct)):
                ib, hb = distinct[b]
                if _hamming(ha, hb) <= family_max_bits:
                    uf.union(ia, ib)

    members: dict[int, list[str]] = defaultdict(list)
    for i, row in enumerate(rows):
        members[uf.find(i)].append(str(row["id"]))
    keys: dict[int, str] = {}
    for root, ids in members.items():
        # The key is the smallest member id: stable when the group gains members.
        keys[root] = "g-" + hashlib.sha256(min(ids).encode("utf-8")).hexdigest()[:16]
    return [keys[uf.find(i)] for i in range(n)]


def split_for_group(group: str, seed: int, fractions: dict[str, float] | None = None) -> str:
    """Deterministic split for one group key."""
    fractions = fractions or DEFAULT_FRACTIONS
    digest = hashlib.sha256(f"{seed}:{group}".encode("utf-8")).digest()
    u = int.from_bytes(digest[:8], "big") / float(1 << 64)
    edge = 0.0
    for name in SPLITS:
        edge += fractions[name]
        if u < edge:
            return name
    return SPLITS[-1]


def _label_grade(row: dict[str, Any]) -> float | None:
    label = row.get("label") or {}
    grade = label.get("grade")
    try:
        return None if grade is None else float(grade)
    except (TypeError, ValueError):
        return None


def evaluation_exclusion(row: dict[str, Any]) -> str | None:
    """Why a row cannot be used to measure accuracy, or None when it can."""
    label = row.get("label") or {}
    if row.get("split") != "test":
        return "not in the held-out test split"
    if row.get("synthetic") or label.get("source") == SYNTHETIC_LABEL_SOURCE:
        return "synthetic image"
    if _label_grade(row) is None:
        return "no label"
    if label.get("source") not in REAL_LABEL_SOURCES:
        return f"label source is {label.get('source') or 'unknown'}, not a grading-company grade"
    if row.get("gradeVisible"):
        return "the grade is visible in the image (slab label)"
    if row.get("captureType") == "slab":
        return "photographed through a slab"
    if row.get("captureType") != "raw":
        return "capture type not recorded as a raw card photo"
    return None


def build_manifest(
    rows: Iterable[dict[str, Any]],
    *,
    seed: int,
    fractions: dict[str, float] | None = None,
    family_max_bits: int = FAMILY_MAX_BITS,
    previous: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Group and split source images.

    Each input row needs `id` and `file`; optional `specimen`, `cert`, `session`,
    `imageHash`, `side`, `captureType` ("raw" | "slab" | "synthetic"),
    `gradeVisible`, `synthetic`, and `label` = {grade, source, scope}, where
    scope is "overall" (one grade for the whole card) or "axis".

    `previous` is the manifest an earlier build wrote. Its rows keep their split,
    and new rows linked to them join that split. A new row that links groups
    which were in different splits is refused: whichever way the merged group
    went, a card would cross between training and evaluation.
    """
    ordered = sorted((dict(r) for r in rows), key=lambda r: str(r["id"]))
    ids = [str(r["id"]) for r in ordered]
    if len(set(ids)) != len(ids):
        raise ValueError("manifest rows must have unique ids")
    groups = assign_groups(ordered, family_max_bits=family_max_bits)
    earlier = {str(row["id"]): str(row["split"]) for row in (previous or {}).get("rows") or []}
    kept: dict[str, set[str]] = defaultdict(set)
    for row, group in zip(ordered, groups):
        if str(row["id"]) in earlier:
            kept[group].add(earlier[str(row["id"])])
    for group, splits in sorted(kept.items()):
        if len(splits) > 1:
            members = sorted(str(r["id"]) for r, g in zip(ordered, groups) if g == group and str(r["id"]) not in earlier)
            raise ValueError(
                f"{', '.join(members) or 'a changed row'} links images that an earlier build put in "
                f"{' and '.join(sorted(splits))}; a held-out card would cross into training or a trained "
                "card into evaluation. Fix the specimen, cert or session ids by hand."
            )
    for row, group in zip(ordered, groups):
        row["group"] = group
        row["split"] = next(iter(kept[group])) if kept.get(group) else split_for_group(group, seed, fractions)
    manifest = {
        "version": MANIFEST_VERSION,
        "seed": seed,
        "fractions": dict(fractions or DEFAULT_FRACTIONS),
        "familyMaxBits": family_max_bits,
        "rows": ordered,
    }
    manifest["summary"] = summarize(manifest)
    return manifest


def summarize(manifest: dict[str, Any]) -> dict[str, Any]:
    rows = manifest["rows"]
    per_split: dict[str, Counter[str]] = {name: Counter() for name in SPLITS}
    groups_per_split: dict[str, set[str]] = {name: set() for name in SPLITS}
    for row in rows:
        split = row["split"]
        groups_per_split[split].add(row["group"])
        per_split[split]["images"] += 1
        source = (row.get("label") or {}).get("source") or "none"
        per_split[split][f"label:{source}"] += 1
    excluded: Counter[str] = Counter()
    eligible_groups: set[str] = set()
    for row in rows:
        if row["split"] != "test":
            continue
        why = evaluation_exclusion(row)
        if why is None:
            eligible_groups.add(row["group"])
        else:
            excluded[why] += 1
    return {
        "images": len(rows),
        "groups": len({row["group"] for row in rows}),
        "splits": {
            name: {**dict(sorted(per_split[name].items())), "groups": len(groups_per_split[name])} for name in SPLITS
        },
        "evaluation": {
            "eligibleSpecimens": len(eligible_groups),
            "minimumSpecimens": MIN_EVAL_SPECIMENS,
            "excludedTestImages": dict(sorted(excluded.items())),
        },
    }


def verify(manifest: dict[str, Any]) -> list[str]:
    """Problems that would let test data leak. An empty list means the manifest is sound."""
    problems: list[str] = []
    rows = manifest.get("rows") or []
    seen: dict[str, str] = {}
    for row in rows:
        if row.get("split") not in SPLITS:
            problems.append(f"{row.get('id')}: unknown split {row.get('split')}")
            continue
        prior = seen.setdefault(row["group"], row["split"])
        if prior != row["split"]:
            problems.append(f"group {row['group']} is in both {prior} and {row['split']}")
    regrouped = assign_groups(rows, family_max_bits=int(manifest.get("familyMaxBits", FAMILY_MAX_BITS)))
    merged: dict[str, set[str]] = defaultdict(set)
    for row, group in zip(rows, regrouped):
        merged[group].add(row["split"])
    for group, splits in merged.items():
        if len(splits) > 1:
            problems.append(f"linked images are split across {sorted(splits)} (recomputed group {group})")
    return sorted(set(problems))


def evaluation_rows(manifest: dict[str, Any]) -> list[dict[str, Any]]:
    return [row for row in manifest["rows"] if evaluation_exclusion(row) is None]


def training_rows(manifest: dict[str, Any], split: str = "train") -> list[dict[str, Any]]:
    if split == "test":
        raise ValueError("the test split is never handed to training code")
    return [row for row in manifest["rows"] if row["split"] == split]


def split_crop_index(index: list[dict[str, Any]], seed: int) -> dict[str, list[dict[str, Any]]]:
    """
    Train and validation crops from a crop index, split by source image group.

    Crops of one card always land on the same side. A row that carries a split
    from prepare_crops keeps it; an older index without one is split here by
    its source image. Test rows are dropped: training code never sees them.
    """
    out: dict[str, list[dict[str, Any]]] = {"train": [], "val": []}
    for row in index:
        split = row.get("split")
        if split is None:
            source = row.get("group") or row.get("sourceId") or str(row["file"]).rsplit("/", 1)[-1].rsplit("_", 1)[0]
            split = split_for_group(str(source), seed, {"train": 0.85, "val": 0.15, "test": 0.0})
        if split in out:
            out[split].append(row)
    return out


def load(path: Path) -> dict[str, Any]:
    manifest = json.loads(Path(path).read_text(encoding="utf-8"))
    if manifest.get("version") != MANIFEST_VERSION or "rows" not in manifest:
        raise ValueError(f"{path} is not a version {MANIFEST_VERSION} manifest")
    return manifest


def save(manifest: dict[str, Any], path: Path) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(manifest, indent=2, ensure_ascii=False, sort_keys=True) + "\n", encoding="utf-8")
