"""Virtual block device and two-tier pinned paged cache over remote indexed files."""

from __future__ import annotations

import asyncio
import logging
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Protocol

DEFAULT_PAGE_SIZE = 65_536
DEFAULT_MAX_COALESCED_BYTES = 1_048_576
DEFAULT_COALESCE_GAP_BYTES = 32_768
DEFAULT_MAX_PINNED_BYTES = 16 * 1024 * 1024
DEFAULT_MAX_DATA_BYTES = 48 * 1024 * 1024
DEFAULT_PINNED_REQUEST_THRESHOLD = 16_384
DEFAULT_PERSISTENCE_QUEUE_BYTES = 16 * 1024 * 1024
DEFAULT_PERSISTENCE_QUEUE_ITEMS = 16

PageKey = tuple[str, str, int]
RangeFetcher = Callable[[int, int], Awaitable[bytes]]

_logger = logging.getLogger(__name__)


class PersistentRangeCache(Protocol):
    """Persistent byte-range cache contract compatible with PersistentTrackCache."""

    def get(
        self,
        source_key: str,
        generation_key: str,
        start: int,
        length: int,
    ) -> bytes | None: ...

    def put(
        self,
        source_key: str,
        generation_key: str,
        start: int,
        payload: bytes,
    ) -> bool: ...

    def close(self) -> None: ...


@dataclass(frozen=True)
class PagedStoreStats:
    """Point-in-time metrics snapshot for PagedBlockStore."""

    pinned_bytes: int
    data_bytes: int
    pinned_pages: int
    data_pages: int
    l1_hits: int
    l2_hits: int
    upstream_fetches: int
    upstream_bytes: int
    coalesced_pages: int


@dataclass(eq=False)
class _FetchRun:
    source_key: str
    generation_key: str
    byte_length: int
    run_start: int
    run_end: int
    page_futures: dict[int, asyncio.Future[bytes]]
    missing_pages: frozenset[int]
    pin_pages: set[int]
    epoch: int
    task: asyncio.Task[None] | None = None
    waiters: int = 0
    invalidated: bool = False
    completed: bool = False
    _owner_keys: tuple[PageKey, ...] = field(init=False)

    def __post_init__(self) -> None:
        self._owner_keys = tuple(
            (self.source_key, self.generation_key, page_index)
            for page_index in self.page_futures
        )


class PagedBlockStore:
    """Fixed-size aligned paged cache with pinned metadata and ref-counted coalescing."""

    def __init__(
        self,
        *,
        page_size: int = DEFAULT_PAGE_SIZE,
        max_coalesced_bytes: int = DEFAULT_MAX_COALESCED_BYTES,
        coalesce_gap_bytes: int = DEFAULT_COALESCE_GAP_BYTES,
        max_pinned_bytes: int = DEFAULT_MAX_PINNED_BYTES,
        max_data_bytes: int = DEFAULT_MAX_DATA_BYTES,
        pinned_request_threshold: int = DEFAULT_PINNED_REQUEST_THRESHOLD,
        persistent_cache: PersistentRangeCache | None = None,
        persistence_queue_bytes: int = DEFAULT_PERSISTENCE_QUEUE_BYTES,
        persistence_queue_items: int = DEFAULT_PERSISTENCE_QUEUE_ITEMS,
    ) -> None:
        if page_size < 1:
            raise ValueError("page_size must be positive")
        if max_coalesced_bytes < 1:
            raise ValueError("max_coalesced_bytes must be positive")
        if coalesce_gap_bytes < 0:
            raise ValueError("coalesce_gap_bytes must be non-negative")
        if max_pinned_bytes < 0:
            raise ValueError("max_pinned_bytes must be non-negative")
        if max_data_bytes < 0:
            raise ValueError("max_data_bytes must be non-negative")
        if pinned_request_threshold < 0:
            raise ValueError("pinned_request_threshold must be non-negative")
        if persistence_queue_bytes < 0:
            raise ValueError("persistence_queue_bytes must be non-negative")
        if persistence_queue_items < 1:
            raise ValueError("persistence_queue_items must be positive")

        self._page_size = page_size
        self._max_coalesced_bytes = max_coalesced_bytes
        self._coalesce_gap_bytes = coalesce_gap_bytes
        self._max_pinned_bytes = max_pinned_bytes
        self._max_data_bytes = max_data_bytes
        self._pinned_request_threshold = pinned_request_threshold
        self._persistent_cache = persistent_cache
        self._persistence_queue_bytes = persistence_queue_bytes

        self._pinned: OrderedDict[PageKey, bytes] = OrderedDict()
        self._data: OrderedDict[PageKey, bytes] = OrderedDict()
        self._pinned_bytes = 0
        self._data_bytes = 0

        self._l1_hits = 0
        self._l2_hits = 0
        self._upstream_fetches = 0
        self._upstream_bytes = 0
        self._coalesced_pages = 0

        self._in_flight: dict[PageKey, _FetchRun] = {}
        self._active_runs: set[_FetchRun] = set()
        self._generation_epochs: dict[tuple[str, str], int] = {}

        self._persistence_queue: asyncio.Queue[tuple[str, str, int, bytes, int]] = (
            asyncio.Queue(maxsize=persistence_queue_items)
        )
        self._persistence_queued_bytes = 0
        self._persistence_worker: asyncio.Task[None] | None = None
        self._closing = False
        self._persistent_cache_closed = False

    async def read(
        self,
        *,
        source_key: str,
        generation_key: str,
        byte_length: int,
        start: int,
        length: int,
        fetch_range: RangeFetcher,
        pin_metadata: bool | None = None,
    ) -> bytes:
        """Read an arbitrary byte slice backed by aligned pages and two-tier caching."""

        if not source_key:
            raise ValueError("source_key must be non-empty")
        if not generation_key:
            raise ValueError("generation_key must be non-empty")
        if byte_length < 1:
            raise ValueError("byte_length must be positive")
        if start < 0 or start >= byte_length:
            raise ValueError("start must be within [0, byte_length)")
        if length < 1:
            raise ValueError("length must be positive")
        if self._closing:
            raise RuntimeError("PagedBlockStore is closed")

        bounded_length = min(length, byte_length - start)
        should_pin = (
            pin_metadata
            if pin_metadata is not None
            else bounded_length <= self._pinned_request_threshold
        )
        first_page = start // self._page_size
        last_page = (start + bounded_length - 1) // self._page_size

        resolved: dict[int, bytes] = {}
        missing_after_l1: list[int] = []
        for page_index in range(first_page, last_page + 1):
            key = (source_key, generation_key, page_index)
            cached = self._get_l1(key, pin_if_hit=(page_index == 0 or should_pin))
            if cached is not None:
                self._l1_hits += 1
                resolved[page_index] = cached
            else:
                missing_after_l1.append(page_index)

        if not missing_after_l1:
            return self._assemble_slice(
                resolved=resolved,
                first_page=first_page,
                last_page=last_page,
                start=start,
                bounded_length=bounded_length,
            )

        if self._persistent_cache is not None:
            l2_candidates = [
                page_index
                for page_index in missing_after_l1
                if (source_key, generation_key, page_index) not in self._in_flight
            ]
            if l2_candidates:
                generation_id = (source_key, generation_key)
                epoch_before_l2 = self._generation_epochs.get(generation_id, 0)
                page_specs = [
                    (
                        page_index,
                        page_index * self._page_size,
                        self._expected_page_length(page_index, byte_length),
                    )
                    for page_index in l2_candidates
                ]
                l2_hits = await asyncio.to_thread(
                    self._read_l2_pages,
                    source_key,
                    generation_key,
                    page_specs,
                )
                if self._closing:
                    raise RuntimeError("PagedBlockStore is closed")
                if self._generation_epochs.get(generation_id, 0) == epoch_before_l2:
                    for page_index, payload in l2_hits:
                        resolved[page_index] = payload
                        self._l2_hits += 1
                        self._put_l1(
                            (source_key, generation_key, page_index),
                            payload,
                            pinned=(page_index == 0 or should_pin),
                        )

            for page_index in missing_after_l1:
                if page_index in resolved:
                    continue
                key = (source_key, generation_key, page_index)
                cached = self._get_l1(key, pin_if_hit=(page_index == 0 or should_pin))
                if cached is not None:
                    self._l1_hits += 1
                    resolved[page_index] = cached

        still_missing = [
            page_index for page_index in missing_after_l1 if page_index not in resolved
        ]
        if not still_missing:
            return self._assemble_slice(
                resolved=resolved,
                first_page=first_page,
                last_page=last_page,
                start=start,
                bounded_length=bounded_length,
            )

        page_wait_futures: dict[int, asyncio.Future[bytes]] = {}
        subscribed_runs: dict[int, _FetchRun] = {}
        to_fetch_pages: list[int] = []

        for page_index in still_missing:
            key = (source_key, generation_key, page_index)
            existing_run = self._in_flight.get(key)
            if existing_run is not None:
                self._coalesced_pages += 1
                if page_index == 0 or should_pin:
                    existing_run.pin_pages.add(page_index)
                page_wait_futures[page_index] = existing_run.page_futures[page_index]
                subscribed_runs[id(existing_run)] = existing_run
            else:
                to_fetch_pages.append(page_index)

        if to_fetch_pages:
            loop = asyncio.get_running_loop()
            epoch = self._generation_epochs.get((source_key, generation_key), 0)
            for run_start, run_end, run_pages in self._group_page_runs(to_fetch_pages):
                self._upstream_fetches += 1
                self._coalesced_pages += len(run_pages) - 1
                page_futures: dict[int, asyncio.Future[bytes]] = {}
                for page_index in range(run_start, run_end + 1):
                    key = (source_key, generation_key, page_index)
                    if key not in self._in_flight:
                        page_futures[page_index] = loop.create_future()
                pin_pages = {
                    page_index
                    for page_index in run_pages
                    if page_index == 0 or should_pin
                }
                if run_start == 0:
                    pin_pages.add(0)
                run = _FetchRun(
                    source_key=source_key,
                    generation_key=generation_key,
                    byte_length=byte_length,
                    run_start=run_start,
                    run_end=run_end,
                    page_futures=page_futures,
                    missing_pages=frozenset(run_pages),
                    pin_pages=pin_pages,
                    epoch=epoch,
                )
                for key in run._owner_keys:
                    self._in_flight[key] = run
                self._active_runs.add(run)
                for page_index in run_pages:
                    page_wait_futures[page_index] = page_futures[page_index]
                subscribed_runs[id(run)] = run
                task = asyncio.create_task(self._execute_run(run, fetch_range))
                run.task = task
                task.add_done_callback(
                    lambda _completed, active_run=run: self._active_runs.discard(
                        active_run
                    )
                )

        for run in subscribed_runs.values():
            run.waiters += 1

        ordered_pages = list(page_wait_futures)
        try:
            fetched_pages = await asyncio.gather(
                *(asyncio.shield(page_wait_futures[page_index]) for page_index in ordered_pages)
            )
        finally:
            for run in subscribed_runs.values():
                self._release_run_waiter(run)

        for page_index, payload in zip(ordered_pages, fetched_pages, strict=True):
            resolved[page_index] = payload

        return self._assemble_slice(
            resolved=resolved,
            first_page=first_page,
            last_page=last_page,
            start=start,
            bounded_length=bounded_length,
        )

    async def invalidate_generation(
        self, source_key: str, generation_key: str
    ) -> None:
        """Evict all L1 pages and detach in-flight runs for a source generation."""

        generation_id = (source_key, generation_key)
        self._generation_epochs[generation_id] = (
            self._generation_epochs.get(generation_id, 0) + 1
        )

        pinned_evicted = [
            key
            for key in self._pinned
            if key[0] == source_key and key[1] == generation_key
        ]
        for key in pinned_evicted:
            self._pinned_bytes -= len(self._pinned.pop(key))

        data_evicted = [
            key
            for key in self._data
            if key[0] == source_key and key[1] == generation_key
        ]
        for key in data_evicted:
            self._data_bytes -= len(self._data.pop(key))

        for run in list(self._active_runs):
            if run.source_key == source_key and run.generation_key == generation_key:
                run.invalidated = True
                self._detach_run(run)

    def stats(self) -> PagedStoreStats:
        """Return a snapshot of cache occupancy and hit/fetch counters."""

        return PagedStoreStats(
            pinned_bytes=self._pinned_bytes,
            data_bytes=self._data_bytes,
            pinned_pages=len(self._pinned),
            data_pages=len(self._data),
            l1_hits=self._l1_hits,
            l2_hits=self._l2_hits,
            upstream_fetches=self._upstream_fetches,
            upstream_bytes=self._upstream_bytes,
            coalesced_pages=self._coalesced_pages,
        )

    async def drain_persistence(self) -> None:
        """Wait for all queued L2 persistence writes to finish."""

        if self._persistence_worker is not None:
            await self._persistence_queue.join()

    async def aclose(self) -> None:
        """Cancel active upstream flights, drain queued persistence writes, and close."""

        self._closing = True
        runs = list(self._active_runs)
        self._in_flight.clear()
        for run in runs:
            run.invalidated = True
            run.completed = True
            if run.task is not None and not run.task.done():
                run.task.cancel()
            for future in run.page_futures.values():
                if not future.done():
                    future.cancel()
        tasks = [run.task for run in runs if run.task is not None]
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._active_runs.clear()

        worker = self._persistence_worker
        if worker is not None:
            await self._persistence_queue.join()
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)
            self._persistence_worker = None

        if self._persistent_cache is not None and not self._persistent_cache_closed:
            self._persistent_cache_closed = True
            await asyncio.to_thread(self._persistent_cache.close)

    def _expected_page_length(self, page_index: int, byte_length: int) -> int:
        page_start = page_index * self._page_size
        return min(self._page_size, byte_length - page_start)

    def _group_page_runs(
        self, missing_pages: list[int]
    ) -> list[tuple[int, int, list[int]]]:
        if not missing_pages:
            return []
        max_span_bytes = max(self._page_size, self._max_coalesced_bytes)
        runs: list[tuple[int, int, list[int]]] = []
        run_start = missing_pages[0]
        prev_page = missing_pages[0]
        current_pages = [missing_pages[0]]

        for page_index in missing_pages[1:]:
            gap_bytes = (page_index - prev_page - 1) * self._page_size
            span_bytes = (page_index - run_start + 1) * self._page_size
            if gap_bytes <= self._coalesce_gap_bytes and span_bytes <= max_span_bytes:
                current_pages.append(page_index)
                prev_page = page_index
            else:
                runs.append((run_start, prev_page, current_pages))
                run_start = page_index
                prev_page = page_index
                current_pages = [page_index]

        runs.append((run_start, prev_page, current_pages))
        return runs

    async def _execute_run(
        self, run: _FetchRun, fetch_range: RangeFetcher
    ) -> None:
        run_byte_start = run.run_start * self._page_size
        run_byte_end = min((run.run_end + 1) * self._page_size, run.byte_length)
        run_byte_len = run_byte_end - run_byte_start

        try:
            run_payload = await fetch_range(run_byte_start, run_byte_len)
            if not isinstance(run_payload, bytes) or len(run_payload) != run_byte_len:
                actual_len = (
                    len(run_payload)
                    if isinstance(run_payload, (bytes, bytearray))
                    else type(run_payload).__name__
                )
                raise RuntimeError(
                    f"Upstream range fetch returned {actual_len} bytes, expected {run_byte_len}"
                )
        except asyncio.CancelledError:
            run.completed = True
            self._detach_run(run)
            for future in run.page_futures.values():
                if not future.done():
                    future.cancel()
            raise
        except Exception as exc:
            run.completed = True
            self._detach_run(run)
            for future in run.page_futures.values():
                if not future.done():
                    future.set_exception(exc)
                    future.exception()
            return
        except BaseException as exc:
            run.completed = True
            self._detach_run(run)
            for future in run.page_futures.values():
                if not future.done():
                    future.set_exception(exc)
                    future.exception()
            raise

        self._upstream_bytes += run_byte_len
        generation_id = (run.source_key, run.generation_key)
        is_current = (
            not run.invalidated
            and not run.completed
            and not self._closing
            and self._generation_epochs.get(generation_id, 0) == run.epoch
        )

        page_payloads: dict[int, bytes] = {}
        for page_index in range(run.run_start, run.run_end + 1):
            page_byte_start = page_index * self._page_size
            page_byte_end = min(page_byte_start + self._page_size, run.byte_length)
            rel_start = page_byte_start - run_byte_start
            rel_end = page_byte_end - run_byte_start
            page_payload = run_payload[rel_start:rel_end]
            page_payloads[page_index] = page_payload

            if is_current:
                key = (run.source_key, run.generation_key, page_index)
                self._put_l1(
                    key,
                    page_payload,
                    pinned=(page_index == 0 or page_index in run.pin_pages),
                )
                if page_index in run.missing_pages:
                    self._enqueue_persistence(
                        run.source_key,
                        run.generation_key,
                        page_byte_start,
                        page_payload,
                        epoch=run.epoch,
                    )

        run.completed = True
        self._detach_run(run)
        for page_index, future in run.page_futures.items():
            if not future.done():
                future.set_result(page_payloads[page_index])

    def _release_run_waiter(self, run: _FetchRun) -> None:
        run.waiters -= 1
        if run.waiters > 0 or run.completed:
            return
        run.completed = True
        self._detach_run(run)
        for future in run.page_futures.values():
            if not future.done():
                future.cancel()
        if run.task is not None and not run.task.done():
            run.task.cancel()

    def _detach_run(self, run: _FetchRun) -> None:
        for key in run._owner_keys:
            if self._in_flight.get(key) is run:
                del self._in_flight[key]

    def _get_l1(self, key: PageKey, *, pin_if_hit: bool) -> bytes | None:
        pinned_payload = self._pinned.get(key)
        if pinned_payload is not None:
            self._pinned.move_to_end(key)
            return pinned_payload

        data_payload = self._data.get(key)
        if data_payload is None:
            return None

        if pin_if_hit and len(data_payload) <= self._max_pinned_bytes:
            self._data.pop(key)
            self._data_bytes -= len(data_payload)
            self._pinned[key] = data_payload
            self._pinned_bytes += len(data_payload)
            self._trim_pinned()
        else:
            self._data.move_to_end(key)
        return data_payload

    def _put_l1(self, key: PageKey, payload: bytes, *, pinned: bool) -> None:
        payload_len = len(payload)

        if key in self._pinned:
            previous = self._pinned[key]
            self._pinned[key] = payload
            self._pinned_bytes += payload_len - len(previous)
            self._pinned.move_to_end(key)
            self._trim_pinned()
            return

        if pinned:
            if key in self._data:
                self._data_bytes -= len(self._data.pop(key))
            if payload_len <= self._max_pinned_bytes:
                self._pinned[key] = payload
                self._pinned_bytes += payload_len
                self._trim_pinned()
            return

        if key in self._data:
            previous = self._data[key]
            self._data[key] = payload
            self._data_bytes += payload_len - len(previous)
            self._data.move_to_end(key)
            self._trim_data()
            return

        if payload_len <= self._max_data_bytes:
            self._data[key] = payload
            self._data_bytes += payload_len
            self._trim_data()

    def _trim_pinned(self) -> None:
        while self._pinned_bytes > self._max_pinned_bytes and self._pinned:
            _, evicted = self._pinned.popitem(last=False)
            self._pinned_bytes -= len(evicted)

    def _trim_data(self) -> None:
        while self._data_bytes > self._max_data_bytes and self._data:
            _, evicted = self._data.popitem(last=False)
            self._data_bytes -= len(evicted)

    def _read_l2_pages(
        self,
        source_key: str,
        generation_key: str,
        page_specs: list[tuple[int, int, int]],
    ) -> list[tuple[int, bytes]]:
        cache = self._persistent_cache
        if cache is None:
            return []
        hits: list[tuple[int, bytes]] = []
        for page_index, page_start, expected_len in page_specs:
            try:
                payload = cache.get(source_key, generation_key, page_start, expected_len)
            except Exception:
                _logger.warning(
                    "Failed to read persistent page cache entry for %s",
                    source_key,
                    exc_info=True,
                )
                continue
            if isinstance(payload, bytes) and len(payload) == expected_len:
                hits.append((page_index, payload))
        return hits

    def _enqueue_persistence(
        self,
        source_key: str,
        generation_key: str,
        start: int,
        payload: bytes,
        *,
        epoch: int,
    ) -> None:
        if self._closing or self._persistent_cache is None:
            return
        payload_bytes = len(payload)
        if (
            payload_bytes > self._persistence_queue_bytes
            or self._persistence_queued_bytes + payload_bytes
            > self._persistence_queue_bytes
            or self._persistence_queue.full()
        ):
            return
        self._persistence_queued_bytes += payload_bytes
        self._persistence_queue.put_nowait(
            (source_key, generation_key, start, payload, epoch)
        )
        if self._persistence_worker is None or self._persistence_worker.done():
            self._persistence_worker = asyncio.create_task(
                self._run_persistence_worker()
            )

    async def _run_persistence_worker(self) -> None:
        while True:
            source_key, generation_key, start, payload, epoch = (
                await self._persistence_queue.get()
            )
            try:
                if (
                    self._persistent_cache is not None
                    and self._generation_epochs.get((source_key, generation_key), 0)
                    == epoch
                ):
                    await asyncio.to_thread(
                        self._persistent_cache.put,
                        source_key,
                        generation_key,
                        start,
                        payload,
                    )
            except Exception:
                _logger.warning(
                    "Failed to persist paged cache entry for %s",
                    source_key,
                    exc_info=True,
                )
            finally:
                self._persistence_queued_bytes -= len(payload)
                self._persistence_queue.task_done()

    def _assemble_slice(
        self,
        *,
        resolved: dict[int, bytes],
        first_page: int,
        last_page: int,
        start: int,
        bounded_length: int,
    ) -> bytes:
        end = start + bounded_length
        if first_page == last_page:
            page_start = first_page * self._page_size
            offset = start - page_start
            return resolved[first_page][offset : offset + bounded_length]

        chunks: list[bytes] = []
        for page_index in range(first_page, last_page + 1):
            page_start = page_index * self._page_size
            page_payload = resolved[page_index]
            slice_start = max(0, start - page_start)
            slice_end = min(len(page_payload), end - page_start)
            chunks.append(page_payload[slice_start:slice_end])
        return b"".join(chunks)
