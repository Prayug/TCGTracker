"""Idempotency for identify and grade requests.

A request that carries an X-Operation-Id is computed once. A repeat with the
same id and the same body gets the stored result, so a retry after a dropped
connection never becomes a second upload or a second, different answer.

Results stay in memory only, for a bounded time and count: they contain the
collector's photos, so nothing here is written to disk.
"""

from __future__ import annotations

import hashlib
import threading
import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass, field
from typing import Any, Callable

from service_errors import ServiceError


def normalize_operation_id(raw: str | None) -> str | None:
    """Return the canonical UUID string, None when absent, or raise when malformed."""
    if raw is None:
        return None
    text = raw.strip()
    if not text:
        return None
    try:
        return str(uuid.UUID(text))
    except (ValueError, AttributeError):
        raise ServiceError(
            "operation_id_invalid",
            "X-Operation-Id must be a UUID.",
            status=400,
        ) from None


def fingerprint(*parts: bytes) -> str:
    h = hashlib.sha256()
    for part in parts:
        h.update(len(part).to_bytes(8, "big"))
        h.update(part)
    return h.hexdigest()


@dataclass
class _Entry:
    fingerprint: str
    created: float
    done: threading.Event = field(default_factory=threading.Event)
    payload: dict[str, Any] | None = None
    status: int | None = None


class OperationStore:
    def __init__(
        self,
        *,
        ttl_seconds: int = 900,
        max_entries: int = 32,
        wait_ms: int = 20_000,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._ttl = ttl_seconds
        self._max = max_entries
        self._wait = wait_ms / 1000.0
        self._clock = clock
        self._lock = threading.Lock()
        self._entries: "OrderedDict[str, _Entry]" = OrderedDict()

    def __len__(self) -> int:
        with self._lock:
            self._expire_locked()
            return len(self._entries)

    def _expire_locked(self) -> None:
        now = self._clock()
        stale = [k for k, e in self._entries.items() if e.done.is_set() and now - e.created >= self._ttl]
        for key in stale:
            del self._entries[key]

    def _trim_locked(self) -> None:
        # Drop the oldest finished entries first; never drop one still running.
        while len(self._entries) > self._max:
            victim = next((k for k, e in self._entries.items() if e.done.is_set()), None)
            if victim is None:
                break
            del self._entries[victim]

    def run(
        self,
        operation_id: str | None,
        request_fingerprint: str,
        compute: Callable[[], tuple[dict[str, Any], int]],
    ) -> tuple[dict[str, Any], int, bool]:
        """Return (payload, status, replayed)."""
        if operation_id is None:
            payload, status = compute()
            return payload, status, False

        with self._lock:
            self._expire_locked()
            entry = self._entries.get(operation_id)
            owner = entry is None
            if owner:
                entry = _Entry(fingerprint=request_fingerprint, created=self._clock())
                self._entries[operation_id] = entry
                self._trim_locked()

        assert entry is not None
        if not owner:
            if entry.fingerprint != request_fingerprint:
                raise ServiceError(
                    "operation_id_conflict",
                    "This operation id was already used for a different request.",
                    status=409,
                )
            if not entry.done.wait(timeout=self._wait):
                raise ServiceError(
                    "operation_in_progress",
                    "The first request with this operation id is still running.",
                    status=409,
                    extra={"retryAfterMs": 2000},
                )
            if entry.payload is None or entry.status is None:
                # The first attempt failed with a server error and stored nothing.
                return self.run(operation_id, request_fingerprint, compute)
            return entry.payload, entry.status, True

        try:
            payload, status = compute()
        except BaseException:
            with self._lock:
                self._entries.pop(operation_id, None)
            entry.done.set()
            raise
        if status >= 500:
            with self._lock:
                self._entries.pop(operation_id, None)
            entry.done.set()
            return payload, status, False
        entry.payload = payload
        entry.status = status
        with self._lock:
            entry.created = self._clock()
        entry.done.set()
        return payload, status, False

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()
