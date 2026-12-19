"""Leakage-safe splits, made before any cropping or augmentation.

Records that could leak into each other are linked into one group, and a group
never spans two splits:

  cert      the same grading-company certificate (or the same sample)
  session   the same capture session or listing
  file      byte-identical images
  family    near-duplicate images (re-uploads, resized copies)

A group's split comes from a hash of the seed and the group's smallest physical
key, never from record order, so adding unlinked data later does not move an
existing held-out card into training. A new record that links two existing
groups merges them, and the merged group can change split: compare `leaks()`
and the previous splits before reusing a model trained on the old split. A
record linked to nothing splits exactly as it did when only the physical key
was used.
"""

from __future__ import annotations

import hashlib
from collections import defaultdict

from grading_dataset.config import SplitConfig
from grading_dataset.schema import CardRecord, SplitName

HASH_BITS = 64


def _stable_unit(key: str, seed: int) -> float:
    digest = hashlib.sha256(f"{seed}:{key}".encode()).hexdigest()
    return int(digest[:12], 16) / float(16**12)


class _UnionFind:
    def __init__(self, size: int) -> None:
        self.parent = list(range(size))

    def find(self, i: int) -> int:
        while self.parent[i] != i:
            self.parent[i] = self.parent[self.parent[i]]
            i = self.parent[i]
        return i

    def union(self, a: int, b: int) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[max(ra, rb)] = min(ra, rb)


def _parse_hash(value: str) -> int | None:
    text = (value or "").strip()
    if not text:
        return None
    try:
        parsed = int(text, 16)
    except ValueError:
        return None
    return parsed if parsed < (1 << HASH_BITS) else None


def _link_families(hashes: list[tuple[int, int]], max_bits: int, uf: _UnionFind) -> None:
    """Union records whose hashes are within `max_bits` of each other.

    Two 64-bit values that differ in at most k bits agree exactly on at least
    one of k + 1 bands, so only records sharing a band are compared. That is
    exact, and it avoids comparing every pair in a large corpus.
    """
    first_with: dict[int, int] = {}
    distinct: list[tuple[int, int]] = []
    for index, value in hashes:
        if value in first_with:
            uf.union(first_with[value], index)
        else:
            first_with[value] = index
            distinct.append((index, value))
    if max_bits <= 0 or len(distinct) < 2:
        return
    bands = max_bits + 1
    edges = [round(HASH_BITS * i / bands) for i in range(bands + 1)]
    buckets: dict[tuple[int, int], list[tuple[int, int]]] = defaultdict(list)
    for index, value in distinct:
        for band in range(bands):
            width = edges[band + 1] - edges[band]
            chunk = (value >> edges[band]) & ((1 << width) - 1)
            buckets[(band, chunk)].append((index, value))
    for members in buckets.values():
        for a in range(len(members)):
            index_a, value_a = members[a]
            for b in range(a + 1, len(members)):
                index_b, value_b = members[b]
                if uf.find(index_a) != uf.find(index_b) and bin(value_a ^ value_b).count("1") <= max_bits:
                    uf.union(index_a, index_b)


def group_keys(records: list[CardRecord], family_max_bits: int = 6) -> list[str]:
    """One group key per record. Linked records share a key."""
    uf = _UnionFind(len(records))

    def link(values: list[tuple[int, str]]) -> None:
        first: dict[str, int] = {}
        for index, value in values:
            if value in first:
                uf.union(first[value], index)
            else:
                first[value] = index

    link([(i, r.physical_key()) for i, r in enumerate(records)])
    link([
        (i, f"{r.source}:{r.source_session.strip()}")
        for i, r in enumerate(records)
        if r.source_session.strip()
    ])
    link([
        (i, digest)
        for i, r in enumerate(records)
        for digest in (r.sha256_front, r.sha256_back)
        if digest
    ])
    hashes = [
        (i, parsed)
        for i, r in enumerate(records)
        for parsed in (_parse_hash(r.phash_front), _parse_hash(r.phash_back))
        if parsed is not None
    ]
    _link_families(hashes, family_max_bits, uf)

    smallest: dict[int, str] = {}
    for i, record in enumerate(records):
        root = uf.find(i)
        key = record.physical_key()
        if root not in smallest or key < smallest[root]:
            smallest[root] = key
    return [smallest[uf.find(i)] for i in range(len(records))]


def assign_splits(
    records: list[CardRecord], config: SplitConfig
) -> list[CardRecord]:
    train_end = config.train
    val_end = config.train + config.validation
    ood_sets = {item.strip().lower() for item in config.ood_holdout_sets if item.strip()}

    groups: dict[str, list[CardRecord]] = defaultdict(list)
    for record, key in zip(records, group_keys(records, config.family_max_bits)):
        groups[key].append(record)

    for key, group in groups.items():
        # One member from a held-out set sends the whole group there, so a
        # held-out set never reaches training through a linked image.
        in_ood = bool(ood_sets) and any((r.set_name or "").strip().lower() in ood_sets for r in group)
        if in_ood:
            split: SplitName = "ood_test"
        else:
            unit = _stable_unit(key, config.seed)
            if unit < train_end:
                split = "train"
            elif unit < val_end:
                split = "validation"
            else:
                split = "test"
        # Weak, duplicate and rejected records are split too, so every version
        # of a physical card stays on one side.
        for record in group:
            record.split = split
    return records


def leaks(records: list[CardRecord], family_max_bits: int = 6) -> list[str]:
    """Groups that sit in more than one split. Empty when the split is sound."""
    seen: dict[str, set[str]] = defaultdict(set)
    for record, key in zip(records, group_keys(records, family_max_bits)):
        seen[key].add(record.split)
    return sorted(f"{key} is in {sorted(splits)}" for key, splits in seen.items() if len(splits) > 1)
