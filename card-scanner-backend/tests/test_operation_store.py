"""X-Operation-Id idempotency store."""

from __future__ import annotations

import threading
import uuid

import pytest

from operation_store import OperationStore, fingerprint, normalize_operation_id
from service_errors import ServiceError


class Clock:
    def __init__(self) -> None:
        self.t = 0.0

    def __call__(self) -> float:
        return self.t


def _counter():
    calls = []

    def compute():
        calls.append(1)
        return {"n": len(calls)}, 200

    return calls, compute


def test_operation_id_must_be_a_uuid():
    assert normalize_operation_id(None) is None
    assert normalize_operation_id("  ") is None
    value = str(uuid.uuid4())
    assert normalize_operation_id(value.upper()) == value
    with pytest.raises(ServiceError) as err:
        normalize_operation_id("not-a-uuid")
    assert err.value.code == "operation_id_invalid"


def test_repeat_returns_the_stored_result_without_recomputing():
    store = OperationStore(clock=Clock())
    calls, compute = _counter()
    op = str(uuid.uuid4())
    first = store.run(op, "fp", compute)
    second = store.run(op, "fp", compute)
    assert first == ({"n": 1}, 200, False)
    assert second == ({"n": 1}, 200, True)
    assert len(calls) == 1


def test_no_operation_id_always_computes_and_stores_nothing():
    store = OperationStore(clock=Clock())
    calls, compute = _counter()
    store.run(None, "fp", compute)
    store.run(None, "fp", compute)
    assert len(calls) == 2
    assert len(store) == 0


def test_same_id_with_a_different_body_is_a_conflict():
    store = OperationStore(clock=Clock())
    _, compute = _counter()
    op = str(uuid.uuid4())
    store.run(op, fingerprint(b"a"), compute)
    with pytest.raises(ServiceError) as err:
        store.run(op, fingerprint(b"b"), compute)
    assert err.value.code == "operation_id_conflict"
    assert err.value.status == 409


def test_fingerprint_separates_parts():
    assert fingerprint(b"ab", b"c") != fingerprint(b"a", b"bc")


def test_stored_results_expire_after_the_ttl():
    clock = Clock()
    store = OperationStore(ttl_seconds=10, clock=clock)
    calls, compute = _counter()
    op = str(uuid.uuid4())
    store.run(op, "fp", compute)
    clock.t = 9.9
    assert store.run(op, "fp", compute)[2] is True
    clock.t = 10.0
    assert store.run(op, "fp", compute)[2] is False
    assert len(calls) == 2


def test_expected_failures_are_replayed_but_server_errors_are_not():
    store = OperationStore(clock=Clock())
    op4, op5 = str(uuid.uuid4()), str(uuid.uuid4())
    calls = []

    def rejected():
        calls.append("4xx")
        return {"code": "quality_rejected"}, 422

    def broken():
        calls.append("5xx")
        return {"code": "internal_error"}, 500

    assert store.run(op4, "fp", rejected)[2] is False
    assert store.run(op4, "fp", rejected) == ({"code": "quality_rejected"}, 422, True)
    store.run(op5, "fp", broken)
    assert store.run(op5, "fp", broken)[2] is False
    assert calls == ["4xx", "5xx", "5xx"]


def test_an_exception_leaves_nothing_behind():
    store = OperationStore(clock=Clock())
    op = str(uuid.uuid4())

    def explode():
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError):
        store.run(op, "fp", explode)
    assert len(store) == 0
    assert store.run(op, "fp", lambda: ({"ok": True}, 200)) == ({"ok": True}, 200, False)


def test_oldest_finished_entries_are_dropped_past_the_limit():
    store = OperationStore(max_entries=2, clock=Clock())
    calls, compute = _counter()
    ops = [str(uuid.uuid4()) for _ in range(3)]
    for op in ops:
        store.run(op, "fp", compute)
    assert len(store) == 2
    assert store.run(ops[2], "fp", compute)[2] is True
    assert store.run(ops[0], "fp", compute)[2] is False  # dropped, so recomputed


def test_a_duplicate_arriving_mid_flight_waits_for_the_first():
    store = OperationStore(wait_ms=5000, clock=Clock())
    op = str(uuid.uuid4())
    started, release = threading.Event(), threading.Event()
    calls = []

    def slow():
        calls.append(1)
        started.set()
        release.wait(5)
        return {"done": True}, 200

    results = []
    first = threading.Thread(target=lambda: results.append(store.run(op, "fp", slow)))
    first.start()
    assert started.wait(5)
    second = threading.Thread(target=lambda: results.append(store.run(op, "fp", slow)))
    second.start()
    release.set()
    first.join(5)
    second.join(5)
    assert len(calls) == 1
    assert sorted(r[2] for r in results) == [False, True]


def test_a_duplicate_that_outwaits_the_limit_is_told_to_retry():
    store = OperationStore(wait_ms=50, clock=Clock())
    op = str(uuid.uuid4())
    started, release = threading.Event(), threading.Event()

    def slow():
        started.set()
        release.wait(5)
        return {"done": True}, 200

    worker = threading.Thread(target=lambda: store.run(op, "fp", slow))
    worker.start()
    assert started.wait(5)
    try:
        with pytest.raises(ServiceError) as err:
            store.run(op, "fp", slow)
        assert err.value.code == "operation_in_progress"
        assert err.value.extra["retryAfterMs"] > 0
    finally:
        release.set()
        worker.join(5)
