"""Unit tests for PagedBlockStore aligned paging, tiering, L2 cache, and ref-counted flights."""

from __future__ import annotations

import asyncio
import random
import threading

import pytest

from src.external.paged_block_store import (
    DEFAULT_PAGE_SIZE,
    PagedBlockStore,
)
from src.external.persistent_track_cache import PersistentTrackCache


def _make_bytes(length: int, *, seed: int = 1) -> bytes:
    return random.Random(seed).randbytes(length)


class _BlockingPersistentCache:
    def __init__(self) -> None:
        self.started = threading.Event()
        self.release = threading.Event()
        self.put_calls = 0
        self.put_ranges: list[tuple[int, int]] = []
        self.closed = False

    def get(
        self,
        source_key: str,
        generation_key: str,
        start: int,
        length: int,
    ) -> bytes | None:
        return None

    def put(
        self,
        source_key: str,
        generation_key: str,
        start: int,
        payload: bytes,
    ) -> bool:
        self.put_calls += 1
        self.put_ranges.append((start, len(payload)))
        self.started.set()
        assert self.release.wait(timeout=5)
        return True

    def close(self) -> None:
        self.closed = True


@pytest.mark.asyncio
async def test_overlapping_and_adjacent_small_reads_coalesce_to_single_aligned_fetch() -> None:
    payload = _make_bytes(4_500_000, seed=101)
    fetches: list[tuple[int, int]] = []

    async def fetch_range(start: int, length: int) -> bytes:
        fetches.append((start, length))
        return payload[start : start + length]

    store = PagedBlockStore()
    try:
        r1 = await store.read(
            source_key="src:k562",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=4_140_553,
            length=4_149_001 - 4_140_553,
            fetch_range=fetch_range,
        )
        r2 = await store.read(
            source_key="src:k562",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=4_132_237,
            length=4_140_553 - 4_132_237,
            fetch_range=fetch_range,
        )
        r3 = await store.read(
            source_key="src:k562",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=4_132_237,
            length=4_149_001 - 4_132_237,
            fetch_range=fetch_range,
        )

        assert r1 == payload[4_140_553:4_149_001]
        assert r2 == payload[4_132_237:4_140_553]
        assert r3 == payload[4_132_237:4_149_001]
        expected_page_start = (4_132_237 // DEFAULT_PAGE_SIZE) * DEFAULT_PAGE_SIZE
        assert fetches == [(expected_page_start, DEFAULT_PAGE_SIZE)]

        stats = store.stats()
        assert stats.upstream_fetches == 1
        assert stats.upstream_bytes == DEFAULT_PAGE_SIZE
        assert stats.l1_hits == 2
        assert stats.pinned_pages == 1
    finally:
        await store.aclose()


@pytest.mark.asyncio
async def test_concurrent_overlapping_small_reads_share_single_in_flight_fetch() -> None:
    payload = _make_bytes(4_500_000, seed=102)
    fetches: list[tuple[int, int]] = []
    fetch_started = asyncio.Event()
    release_fetch = asyncio.Event()

    async def fetch_range(start: int, length: int) -> bytes:
        fetches.append((start, length))
        fetch_started.set()
        await release_fetch.wait()
        return payload[start : start + length]

    store = PagedBlockStore()
    try:
        t1 = asyncio.create_task(
            store.read(
                source_key="src:a549",
                generation_key="gen:v1",
                byte_length=len(payload),
                start=4_140_553,
                length=4_149_001 - 4_140_553,
                fetch_range=fetch_range,
            )
        )
        await fetch_started.wait()
        t2 = asyncio.create_task(
            store.read(
                source_key="src:a549",
                generation_key="gen:v1",
                byte_length=len(payload),
                start=4_132_237,
                length=4_140_553 - 4_132_237,
                fetch_range=fetch_range,
            )
        )
        t3 = asyncio.create_task(
            store.read(
                source_key="src:a549",
                generation_key="gen:v1",
                byte_length=len(payload),
                start=4_132_237,
                length=4_149_001 - 4_132_237,
                fetch_range=fetch_range,
            )
        )
        await asyncio.sleep(0)
        release_fetch.set()

        r1, r2, r3 = await asyncio.gather(t1, t2, t3)
        assert r1 == payload[4_140_553:4_149_001]
        assert r2 == payload[4_132_237:4_140_553]
        assert r3 == payload[4_132_237:4_149_001]
        assert len(fetches) == 1
        stats = store.stats()
        assert stats.upstream_fetches == 1
        assert stats.coalesced_pages == 2
    finally:
        await store.aclose()


@pytest.mark.asyncio
async def test_multi_page_coalescing_caps_runs_and_skips_or_bridges_cached_gaps() -> None:
    page_size = 1024
    payload = _make_bytes(page_size * 10, seed=201)
    fetches: list[tuple[int, int]] = []

    async def fetch_range(start: int, length: int) -> bytes:
        fetches.append((start, length))
        return payload[start : start + length]

    store = PagedBlockStore(
        page_size=page_size,
        max_coalesced_bytes=page_size * 3,
        coalesce_gap_bytes=page_size // 2,
    )
    try:
        result = await store.read(
            source_key="src:multi",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=100,
            length=page_size * 5,
            fetch_range=fetch_range,
        )
        assert result == payload[100 : 100 + page_size * 5]
        assert fetches == [
            (0, page_size * 3),
            (page_size * 3, page_size * 3),
        ]

        fetches.clear()
        await store.read(
            source_key="src:skip",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=page_size * 2,
            length=page_size,
            fetch_range=fetch_range,
        )
        assert fetches == [(page_size * 2, page_size)]
        fetches.clear()

        spanned = await store.read(
            source_key="src:skip",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=page_size * 1,
            length=page_size * 3,
            fetch_range=fetch_range,
        )
        assert spanned == payload[page_size : page_size * 4]
        assert fetches == [
            (page_size * 1, page_size),
            (page_size * 3, page_size),
        ]
    finally:
        await store.aclose()

    fetches.clear()
    bridging_store = PagedBlockStore(
        page_size=page_size,
        max_coalesced_bytes=page_size * 4,
        coalesce_gap_bytes=page_size,
    )
    try:
        await bridging_store.read(
            source_key="src:bridge",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=page_size * 2,
            length=page_size,
            fetch_range=fetch_range,
        )
        fetches.clear()
        bridged = await bridging_store.read(
            source_key="src:bridge",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=page_size * 1,
            length=page_size * 3,
            fetch_range=fetch_range,
        )
        assert bridged == payload[page_size : page_size * 4]
        assert fetches == [(page_size * 1, page_size * 3)]
    finally:
        await bridging_store.aclose()


@pytest.mark.asyncio
async def test_eof_clamping_requests_exact_final_partial_page() -> None:
    page_size = 1024
    byte_length = page_size * 2 + 317
    payload = _make_bytes(byte_length, seed=301)
    fetches: list[tuple[int, int]] = []

    async def fetch_range(start: int, length: int) -> bytes:
        fetches.append((start, length))
        assert start + length <= byte_length
        return payload[start : start + length]

    store = PagedBlockStore(page_size=page_size)
    try:
        tail = await store.read(
            source_key="src:eof",
            generation_key="gen:v1",
            byte_length=byte_length,
            start=page_size * 2 + 100,
            length=1000,
            fetch_range=fetch_range,
        )
        assert tail == payload[page_size * 2 + 100 :]
        assert len(tail) == 217
        assert fetches == [(page_size * 2, 317)]

        fetches.clear()
        second = await store.read(
            source_key="src:eof",
            generation_key="gen:v1",
            byte_length=byte_length,
            start=page_size * 2,
            length=317,
            fetch_range=fetch_range,
        )
        assert second == payload[page_size * 2 :]
        assert fetches == []
    finally:
        await store.aclose()


@pytest.mark.asyncio
async def test_pinned_metadata_tier_survives_heavy_data_lru_eviction() -> None:
    page_size = 1024
    payload = _make_bytes(page_size * 16, seed=401)
    fetches: list[tuple[int, int]] = []

    async def fetch_range(start: int, length: int) -> bytes:
        fetches.append((start, length))
        return payload[start : start + length]

    store = PagedBlockStore(
        page_size=page_size,
        max_pinned_bytes=page_size * 4,
        max_data_bytes=page_size * 2,
        pinned_request_threshold=256,
    )
    try:
        header = await store.read(
            source_key="src:tiered",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=0,
            length=page_size,
            fetch_range=fetch_range,
            pin_metadata=False,
        )
        assert header == payload[:page_size]

        index_slice = await store.read(
            source_key="src:tiered",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=page_size * 3 + 12,
            length=128,
            fetch_range=fetch_range,
        )
        assert index_slice == payload[page_size * 3 + 12 : page_size * 3 + 140]

        for page_index in range(4, 14):
            chunk = await store.read(
                source_key="src:tiered",
                generation_key="gen:v1",
                byte_length=len(payload),
                start=page_size * page_index,
                length=page_size,
                fetch_range=fetch_range,
            )
            assert chunk == payload[page_size * page_index : page_size * (page_index + 1)]

        stats_after_stream = store.stats()
        assert stats_after_stream.data_bytes <= page_size * 2
        assert stats_after_stream.data_pages == 2
        assert stats_after_stream.pinned_pages == 2
        assert stats_after_stream.pinned_bytes == page_size * 2

        fetches.clear()
        header_again = await store.read(
            source_key="src:tiered",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=0,
            length=64,
            fetch_range=fetch_range,
        )
        index_again = await store.read(
            source_key="src:tiered",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=page_size * 3 + 200,
            length=64,
            fetch_range=fetch_range,
        )
        assert header_again == payload[:64]
        assert index_again == payload[page_size * 3 + 200 : page_size * 3 + 264]
        assert fetches == []

        evicted_data = await store.read(
            source_key="src:tiered",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=page_size * 4,
            length=page_size,
            fetch_range=fetch_range,
        )
        assert evicted_data == payload[page_size * 4 : page_size * 5]
        assert fetches == [(page_size * 4, page_size)]
    finally:
        await store.aclose()


@pytest.mark.asyncio
async def test_l2_persistent_cache_survives_restart_and_serves_different_subranges(
    tmp_path,
) -> None:
    page_size = 4096
    byte_length = page_size * 3 + 500
    payload = _make_bytes(byte_length, seed=501)
    cache_root = tmp_path / "paged-l2-cache"
    fetches: list[tuple[int, int]] = []

    async def fetch_range(start: int, length: int) -> bytes:
        fetches.append((start, length))
        return payload[start : start + length]

    first_store = PagedBlockStore(
        page_size=page_size,
        persistent_cache=PersistentTrackCache(cache_root, max_bytes=1024 * 1024),
    )
    try:
        first_slice = await first_store.read(
            source_key="src:persist",
            generation_key="gen:v1",
            byte_length=byte_length,
            start=100,
            length=120,
            fetch_range=fetch_range,
        )
        tail_slice = await first_store.read(
            source_key="src:persist",
            generation_key="gen:v1",
            byte_length=byte_length,
            start=page_size * 3 + 10,
            length=50,
            fetch_range=fetch_range,
        )
        assert first_slice == payload[100:220]
        assert tail_slice == payload[page_size * 3 + 10 : page_size * 3 + 60]
        assert fetches == [(0, page_size), (page_size * 3, 500)]
    finally:
        await first_store.aclose()

    async def fail_if_called(start: int, length: int) -> bytes:
        raise AssertionError(f"Unexpected upstream fetch: {(start, length)}")

    reopened_store = PagedBlockStore(
        page_size=page_size,
        persistent_cache=PersistentTrackCache(cache_root, max_bytes=1024 * 1024),
    )
    try:
        reopened_subrange = await reopened_store.read(
            source_key="src:persist",
            generation_key="gen:v1",
            byte_length=byte_length,
            start=2048,
            length=900,
            fetch_range=fail_if_called,
        )
        reopened_tail = await reopened_store.read(
            source_key="src:persist",
            generation_key="gen:v1",
            byte_length=byte_length,
            start=page_size * 3 + 100,
            length=400,
            fetch_range=fail_if_called,
        )
        assert reopened_subrange == payload[2048:2948]
        assert reopened_tail == payload[page_size * 3 + 100 : page_size * 3 + 500]

        stats = reopened_store.stats()
        assert stats.l2_hits == 2
        assert stats.upstream_fetches == 0

        l1_followup = await reopened_store.read(
            source_key="src:persist",
            generation_key="gen:v1",
            byte_length=byte_length,
            start=0,
            length=32,
            fetch_range=fail_if_called,
        )
        assert l1_followup == payload[:32]
        assert reopened_store.stats().l1_hits == 1
    finally:
        await reopened_store.aclose()


@pytest.mark.asyncio
async def test_ref_counted_cancellation_preserves_shared_fetch_and_cancels_when_last_waiter_cancels() -> (
    None
):
    page_size = 4096
    payload = _make_bytes(page_size * 4, seed=601)

    fetch_started = asyncio.Event()
    release_fetch = asyncio.Event()
    fetch_calls = 0

    async def shared_fetch(start: int, length: int) -> bytes:
        nonlocal fetch_calls
        fetch_calls += 1
        fetch_started.set()
        await release_fetch.wait()
        return payload[start : start + length]

    store = PagedBlockStore(page_size=page_size)
    try:
        caller1 = asyncio.create_task(
            store.read(
                source_key="src:cancel-shared",
                generation_key="gen:v1",
                byte_length=len(payload),
                start=100,
                length=500,
                fetch_range=shared_fetch,
            )
        )
        await fetch_started.wait()

        caller2 = asyncio.create_task(
            store.read(
                source_key="src:cancel-shared",
                generation_key="gen:v1",
                byte_length=len(payload),
                start=1000,
                length=600,
                fetch_range=shared_fetch,
            )
        )
        await asyncio.sleep(0)

        caller1.cancel()
        with pytest.raises(asyncio.CancelledError):
            await caller1

        release_fetch.set()
        assert await caller2 == payload[1000:1600]
        assert fetch_calls == 1

        solo_started = asyncio.Event()
        solo_cancelled = asyncio.Event()
        solo_calls = 0

        async def cancellable_fetch(start: int, length: int) -> bytes:
            nonlocal solo_calls
            solo_calls += 1
            if solo_calls == 1:
                solo_started.set()
                try:
                    await asyncio.Future()
                except asyncio.CancelledError:
                    solo_cancelled.set()
                    raise
            return payload[start : start + length]

        solo_caller = asyncio.create_task(
            store.read(
                source_key="src:cancel-solo",
                generation_key="gen:v1",
                byte_length=len(payload),
                start=page_size,
                length=200,
                fetch_range=cancellable_fetch,
            )
        )
        await solo_started.wait()
        solo_caller.cancel()
        with pytest.raises(asyncio.CancelledError):
            await solo_caller

        await asyncio.wait_for(solo_cancelled.wait(), timeout=1.0)
        assert not store._in_flight

        fresh = await store.read(
            source_key="src:cancel-solo",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=page_size + 10,
            length=200,
            fetch_range=cancellable_fetch,
        )
        assert fresh == payload[page_size + 10 : page_size + 210]
        assert solo_calls == 2

        both_started = asyncio.Event()
        both_cancelled = asyncio.Event()

        async def both_fetch(start: int, length: int) -> bytes:
            both_started.set()
            try:
                await asyncio.Future()
            except asyncio.CancelledError:
                both_cancelled.set()
                raise

        w1 = asyncio.create_task(
            store.read(
                source_key="src:cancel-both",
                generation_key="gen:v1",
                byte_length=len(payload),
                start=page_size * 2,
                length=100,
                fetch_range=both_fetch,
            )
        )
        await both_started.wait()
        w2 = asyncio.create_task(
            store.read(
                source_key="src:cancel-both",
                generation_key="gen:v1",
                byte_length=len(payload),
                start=page_size * 2 + 50,
                length=100,
                fetch_range=both_fetch,
            )
        )
        await asyncio.sleep(0)

        w1.cancel()
        with pytest.raises(asyncio.CancelledError):
            await w1
        assert not both_cancelled.is_set()

        w2.cancel()
        with pytest.raises(asyncio.CancelledError):
            await w2
        await asyncio.wait_for(both_cancelled.wait(), timeout=1.0)
        assert not store._in_flight
    finally:
        await store.aclose()


@pytest.mark.asyncio
async def test_invalidate_generation_evicts_l1_and_prevents_stale_in_flight_commit() -> None:
    page_size = 1024
    v1_payload = _make_bytes(page_size * 3, seed=701)
    v2_payload = _make_bytes(page_size * 3, seed=702)
    active_payload = {"data": v1_payload}
    fetches: list[tuple[int, int]] = []

    async def fetch_range(start: int, length: int) -> bytes:
        fetches.append((start, length))
        return active_payload["data"][start : start + length]

    store = PagedBlockStore(page_size=page_size)
    try:
        p0 = await store.read(
            source_key="src:mut",
            generation_key="gen:1",
            byte_length=len(v1_payload),
            start=0,
            length=64,
            fetch_range=fetch_range,
        )
        p1 = await store.read(
            source_key="src:mut",
            generation_key="gen:1",
            byte_length=len(v1_payload),
            start=page_size,
            length=page_size,
            fetch_range=fetch_range,
        )
        assert p0 == v1_payload[:64]
        assert p1 == v1_payload[page_size : page_size * 2]

        other = await store.read(
            source_key="src:other",
            generation_key="gen:1",
            byte_length=len(v1_payload),
            start=0,
            length=64,
            fetch_range=fetch_range,
        )
        assert other == v1_payload[:64]

        stale_started = asyncio.Event()
        release_stale = asyncio.Event()

        async def slow_stale_fetch(start: int, length: int) -> bytes:
            stale_started.set()
            await release_stale.wait()
            return v1_payload[start : start + length]

        stale_task = asyncio.create_task(
            store.read(
                source_key="src:mut",
                generation_key="gen:1",
                byte_length=len(v1_payload),
                start=page_size * 2,
                length=100,
                fetch_range=slow_stale_fetch,
            )
        )
        await stale_started.wait()

        active_payload["data"] = v2_payload
        await store.invalidate_generation("src:mut", "gen:1")

        release_stale.set()
        assert await stale_task == v1_payload[page_size * 2 : page_size * 2 + 100]

        fetches.clear()
        fresh_p0 = await store.read(
            source_key="src:mut",
            generation_key="gen:1",
            byte_length=len(v2_payload),
            start=0,
            length=64,
            fetch_range=fetch_range,
        )
        fresh_p1 = await store.read(
            source_key="src:mut",
            generation_key="gen:1",
            byte_length=len(v2_payload),
            start=page_size,
            length=page_size,
            fetch_range=fetch_range,
        )
        fresh_p2 = await store.read(
            source_key="src:mut",
            generation_key="gen:1",
            byte_length=len(v2_payload),
            start=page_size * 2,
            length=100,
            fetch_range=fetch_range,
        )
        assert fresh_p0 == v2_payload[:64]
        assert fresh_p1 == v2_payload[page_size : page_size * 2]
        assert fresh_p2 == v2_payload[page_size * 2 : page_size * 2 + 100]
        assert fetches == [
            (0, page_size),
            (page_size, page_size),
            (page_size * 2, page_size),
        ]

        fetches.clear()
        other_again = await store.read(
            source_key="src:other",
            generation_key="gen:1",
            byte_length=len(v1_payload),
            start=0,
            length=64,
            fetch_range=fetch_range,
        )
        assert other_again == v1_payload[:64]
        assert fetches == []
    finally:
        await store.aclose()


@pytest.mark.asyncio
async def test_bounded_persistence_queue_never_blocks_reads_and_enforces_limits() -> None:
    page_size = 64
    payload = _make_bytes(page_size * 8, seed=801)
    blocking_cache = _BlockingPersistentCache()

    async def fetch_range(start: int, length: int) -> bytes:
        return payload[start : start + length]

    store = PagedBlockStore(
        page_size=page_size,
        persistent_cache=blocking_cache,
        persistence_queue_bytes=page_size * 2,
        persistence_queue_items=2,
    )
    try:
        first = await store.read(
            source_key="src:slow-disk",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=0,
            length=page_size,
            fetch_range=fetch_range,
        )
        assert first == payload[:page_size]
        assert await asyncio.to_thread(blocking_cache.started.wait, 2.0)

        results = await asyncio.gather(
            *[
                store.read(
                    source_key="src:slow-disk",
                    generation_key="gen:v1",
                    byte_length=len(payload),
                    start=page_size * idx,
                    length=page_size,
                    fetch_range=fetch_range,
                )
                for idx in range(1, 7)
            ]
        )
        for idx, chunk in enumerate(results, start=1):
            assert chunk == payload[page_size * idx : page_size * (idx + 1)]

        assert store._persistence_worker is not None
        assert store._persistence_queued_bytes == page_size * 2
        assert store._persistence_queue.qsize() == 1

        blocking_cache.release.set()
        await store.drain_persistence()
        assert blocking_cache.put_calls == 2
        assert store._persistence_queued_bytes == 0
    finally:
        blocking_cache.release.set()
        await store.aclose()

    assert blocking_cache.closed is True


@pytest.mark.asyncio
async def test_short_upstream_payload_raises_and_sibling_run_failure_cancels_orphan() -> None:
    page_size = 1024
    payload = _make_bytes(page_size * 4, seed=901)

    async def short_fetch(start: int, length: int) -> bytes:
        return payload[start : start + length - 1]

    store = PagedBlockStore(
        page_size=page_size,
        max_coalesced_bytes=page_size,
        coalesce_gap_bytes=0,
    )
    try:
        with pytest.raises(RuntimeError, match="expected"):
            await store.read(
                source_key="src:short",
                generation_key="gen:v1",
                byte_length=len(payload),
                start=0,
                length=100,
                fetch_range=short_fetch,
            )
        assert not store._in_flight
        assert store.stats().pinned_pages == 0

        sibling_started = asyncio.Event()
        sibling_cancelled = asyncio.Event()

        async def mixed_fetch(start: int, length: int) -> bytes:
            if start == 0:
                await sibling_started.wait()
                raise RuntimeError("page 0 failed")
            sibling_started.set()
            try:
                await asyncio.Future()
            except asyncio.CancelledError:
                sibling_cancelled.set()
                raise

        with pytest.raises(RuntimeError, match="page 0 failed"):
            await store.read(
                source_key="src:sibling-fail",
                generation_key="gen:v1",
                byte_length=len(payload),
                start=0,
                length=page_size * 2,
                fetch_range=mixed_fetch,
            )
        await asyncio.wait_for(sibling_cancelled.wait(), timeout=1.0)
        assert not store._in_flight
    finally:
        await store.aclose()


@pytest.mark.asyncio
async def test_aclose_cancels_active_flights_and_drains_queued_persistence() -> None:
    page_size = 128
    payload = _make_bytes(page_size * 3, seed=950)
    blocking_cache = _BlockingPersistentCache()

    async def fast_fetch(start: int, length: int) -> bytes:
        return payload[start : start + length]

    flight_started = asyncio.Event()
    flight_cancelled = asyncio.Event()

    async def hung_fetch(start: int, length: int) -> bytes:
        flight_started.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            flight_cancelled.set()
            raise

    store = PagedBlockStore(
        page_size=page_size,
        persistent_cache=blocking_cache,
    )
    assert (
        await store.read(
            source_key="src:close",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=0,
            length=page_size,
            fetch_range=fast_fetch,
        )
        == payload[:page_size]
    )
    assert await asyncio.to_thread(blocking_cache.started.wait, 2.0)

    pending_reader = asyncio.create_task(
        store.read(
            source_key="src:close-hung",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=page_size,
            length=page_size,
            fetch_range=hung_fetch,
        )
    )
    await flight_started.wait()

    close_task = asyncio.create_task(store.aclose())
    await asyncio.wait_for(flight_cancelled.wait(), timeout=1.0)
    with pytest.raises(asyncio.CancelledError):
        await pending_reader

    blocking_cache.release.set()
    await close_task
    assert blocking_cache.put_calls == 1
    assert blocking_cache.closed is True

    with pytest.raises(RuntimeError, match="closed"):
        await store.read(
            source_key="src:after-close",
            generation_key="gen:v1",
            byte_length=len(payload),
            start=0,
            length=10,
            fetch_range=fast_fetch,
        )
