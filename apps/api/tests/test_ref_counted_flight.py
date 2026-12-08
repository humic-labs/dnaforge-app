from __future__ import annotations

import asyncio
import gc
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import pytest

from src.external.ref_counted_flight import RefCountedFlight


@contextmanager
def _capture_loop_exceptions() -> Iterator[list[dict[str, Any]]]:
    loop = asyncio.get_running_loop()
    captured: list[dict[str, Any]] = []
    previous = loop.get_exception_handler()

    def _handler(_loop: asyncio.AbstractEventLoop, context: dict[str, Any]) -> None:
        captured.append(context)

    loop.set_exception_handler(_handler)
    try:
        yield captured
    finally:
        loop.set_exception_handler(previous)


@pytest.mark.asyncio
async def test_identical_concurrent_callers_share_one_producer() -> None:
    flights = RefCountedFlight[str, str]()
    started = asyncio.Event()
    release = asyncio.Event()
    producer_calls = 0

    async def produce() -> str:
        nonlocal producer_calls
        producer_calls += 1
        started.set()
        await release.wait()
        return "payload"

    first = asyncio.create_task(flights.run("same-key", produce))
    await started.wait()
    second = asyncio.create_task(flights.run("same-key", produce))
    third = asyncio.create_task(flights.run("same-key", produce))
    await asyncio.sleep(0)

    assert flights.active_count() == 1
    assert flights.active_waiters("same-key") == 3
    assert flights.active_waiters("absent-key") == 0

    release.set()

    assert await asyncio.gather(first, second, third) == ["payload", "payload", "payload"]
    assert producer_calls == 1
    assert flights.active_count() == 0
    assert flights.active_waiters("same-key") == 0


@pytest.mark.asyncio
async def test_cancelling_one_of_two_waiters_keeps_producer_alive() -> None:
    flights = RefCountedFlight[str, str]()
    started = asyncio.Event()
    release = asyncio.Event()
    producer_cancelled = False

    async def produce() -> str:
        nonlocal producer_cancelled
        started.set()
        try:
            await release.wait()
            return "payload"
        except asyncio.CancelledError:
            producer_cancelled = True
            raise

    first = asyncio.create_task(flights.run("shared", produce))
    await started.wait()
    second = asyncio.create_task(flights.run("shared", produce))
    await asyncio.sleep(0)

    assert flights.active_waiters("shared") == 2

    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first

    assert not producer_cancelled
    assert flights.active_count() == 1
    assert flights.active_waiters("shared") == 1

    release.set()

    assert await second == "payload"
    assert not producer_cancelled
    assert flights.active_count() == 0
    assert flights.active_waiters("shared") == 0


@pytest.mark.asyncio
async def test_cancelling_only_waiter_cancels_producer_and_runs_cleanup() -> None:
    flights = RefCountedFlight[str, str]()
    started = asyncio.Event()
    producer_saw_cancel = asyncio.Event()
    cleanup_ran = asyncio.Event()

    async def produce() -> str:
        started.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            producer_saw_cancel.set()
            raise
        finally:
            cleanup_ran.set()

    waiter = asyncio.create_task(flights.run("solo", produce))
    await started.wait()
    assert flights.active_count() == 1
    assert flights.active_waiters("solo") == 1

    waiter.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter

    assert flights.active_count() == 0
    assert flights.active_waiters("solo") == 0

    await asyncio.wait_for(producer_saw_cancel.wait(), timeout=1.0)
    await asyncio.wait_for(cleanup_ran.wait(), timeout=1.0)
    await flights.aclose()


@pytest.mark.asyncio
async def test_cancelling_all_waiters_cancels_shared_producer() -> None:
    flights = RefCountedFlight[str, str]()
    started = asyncio.Event()
    producer_cancelled = asyncio.Event()
    cleanup_ran = asyncio.Event()

    async def produce() -> str:
        started.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            producer_cancelled.set()
            raise
        finally:
            cleanup_ran.set()

    first = asyncio.create_task(flights.run("shared", produce))
    await started.wait()
    second = asyncio.create_task(flights.run("shared", produce))
    await asyncio.sleep(0)
    assert flights.active_waiters("shared") == 2

    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first
    assert not producer_cancelled.is_set()
    assert flights.active_count() == 1
    assert flights.active_waiters("shared") == 1

    second.cancel()
    with pytest.raises(asyncio.CancelledError):
        await second

    assert flights.active_count() == 0
    assert flights.active_waiters("shared") == 0
    await asyncio.wait_for(producer_cancelled.wait(), timeout=1.0)
    await asyncio.wait_for(cleanup_ran.wait(), timeout=1.0)
    await flights.aclose()


@pytest.mark.asyncio
async def test_grace_predicate_completes_producer_in_background_and_aclose_cancels() -> None:
    flights = RefCountedFlight[str, str]()
    started = asyncio.Event()
    release = asyncio.Event()
    completed = asyncio.Event()

    async def produce_complete() -> str:
        started.set()
        await release.wait()
        completed.set()
        return "cached"

    waiter = asyncio.create_task(
        flights.run("grace-finish", produce_complete, grace_predicate=lambda: True)
    )
    await started.wait()

    waiter.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter

    assert not completed.is_set()
    assert flights.active_waiters("grace-finish") == 0
    assert flights.active_count() == 1

    release.set()
    await asyncio.wait_for(completed.wait(), timeout=1.0)
    await asyncio.sleep(0)
    assert flights.active_count() == 0

    grace_started = asyncio.Event()
    grace_cancelled = asyncio.Event()

    async def produce_stuck() -> str:
        grace_started.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            grace_cancelled.set()
            raise

    waiter2 = asyncio.create_task(
        flights.run("grace-close", produce_stuck, grace_predicate=lambda: True)
    )
    await grace_started.wait()
    waiter2.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter2

    assert not grace_cancelled.is_set()
    assert flights.active_count() == 1

    await flights.aclose()

    assert grace_cancelled.is_set()
    assert flights.active_count() == 0


@pytest.mark.asyncio
async def test_grace_predicate_preserved_across_joining_callers_and_failed_grace_is_clean() -> None:
    with _capture_loop_exceptions() as unhandled:
        flights = RefCountedFlight[str, str]()
        started = asyncio.Event()
        release = asyncio.Event()

        async def produce_fail() -> str:
            started.set()
            await release.wait()
            raise RuntimeError("background boom")

        first = asyncio.create_task(flights.run("grace-err", produce_fail))
        await started.wait()
        second = asyncio.create_task(
            flights.run("grace-err", produce_fail, grace_predicate=lambda: True)
        )
        await asyncio.sleep(0)

        second.cancel()
        with pytest.raises(asyncio.CancelledError):
            await second
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first

        assert flights.active_count() == 1
        assert flights.active_waiters("grace-err") == 0

        release.set()
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        assert flights.active_count() == 0

        del flights
        gc.collect()
        await asyncio.sleep(0)

    assert unhandled == []


@pytest.mark.asyncio
async def test_new_caller_can_reattach_to_detached_grace_flight() -> None:
    flights = RefCountedFlight[str, str]()
    started = asyncio.Event()
    release = asyncio.Event()
    producer_calls = 0

    async def produce() -> str:
        nonlocal producer_calls
        producer_calls += 1
        started.set()
        await release.wait()
        return "reused"

    first = asyncio.create_task(flights.run("grace-join", produce, grace_predicate=lambda: True))
    await started.wait()
    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first

    assert flights.active_count() == 1
    assert flights.active_waiters("grace-join") == 0

    second = asyncio.create_task(flights.run("grace-join", produce))
    await asyncio.sleep(0)
    assert flights.active_waiters("grace-join") == 1

    release.set()
    assert await second == "reused"
    assert producer_calls == 1
    assert flights.active_count() == 0


@pytest.mark.asyncio
async def test_grace_predicate_returning_false_cancels_producer_immediately() -> None:
    flights = RefCountedFlight[str, str]()
    started = asyncio.Event()
    cancelled = asyncio.Event()
    allow_grace = False

    async def produce() -> str:
        started.set()
        try:
            await asyncio.Future()
        except asyncio.CancelledError:
            cancelled.set()
            raise

    waiter = asyncio.create_task(
        flights.run("grace-false", produce, grace_predicate=lambda: allow_grace)
    )
    await started.wait()

    waiter.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter

    assert flights.active_count() == 0
    await asyncio.wait_for(cancelled.wait(), timeout=1.0)
    await flights.aclose()


@pytest.mark.asyncio
async def test_non_coroutine_awaitable_producer_is_supported() -> None:
    flights = RefCountedFlight[str, int]()
    future: asyncio.Future[int] = asyncio.get_running_loop().create_future()

    task = asyncio.create_task(flights.run("future-key", lambda: future))
    await asyncio.sleep(0)
    assert flights.active_count() == 1
    assert flights.active_waiters("future-key") == 1

    future.set_result(42)
    assert await task == 42
    assert flights.active_count() == 0


@pytest.mark.asyncio
async def test_failed_producer_propagates_to_all_waiters_and_retires_for_retry() -> None:
    with _capture_loop_exceptions() as unhandled:
        flights = RefCountedFlight[str, str]()
        started = asyncio.Event()
        release = asyncio.Event()
        producer_calls = 0

        async def produce() -> str:
            nonlocal producer_calls
            producer_calls += 1
            if producer_calls == 1:
                started.set()
                await release.wait()
                raise RuntimeError("transient upstream failure")
            return "recovered"

        first = asyncio.create_task(flights.run("flaky", produce))
        await started.wait()
        second = asyncio.create_task(flights.run("flaky", produce))
        await asyncio.sleep(0)

        release.set()
        results = await asyncio.gather(first, second, return_exceptions=True)

        assert len(results) == 2
        assert all(
            isinstance(result, RuntimeError) and str(result) == "transient upstream failure"
            for result in results
        )
        assert flights.active_count() == 0
        assert flights.active_waiters("flaky") == 0

        assert await flights.run("flaky", produce) == "recovered"
        assert producer_calls == 2
        assert flights.active_count() == 0

        gc.collect()
        await asyncio.sleep(0)

    assert unhandled == []


@pytest.mark.asyncio
async def test_cancelled_producer_retires_so_next_caller_starts_fresh() -> None:
    flights = RefCountedFlight[str, str]()
    producer_calls = 0
    first_started = asyncio.Event()

    async def produce() -> str:
        nonlocal producer_calls
        producer_calls += 1
        if producer_calls == 1:
            first_started.set()
            await asyncio.Future()
        return "fresh-result"

    first = asyncio.create_task(flights.run("retry-after-cancel", produce))
    await first_started.wait()
    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first

    assert flights.active_count() == 0
    assert await flights.run("retry-after-cancel", produce) == "fresh-result"
    assert producer_calls == 2
    assert flights.active_count() == 0
    await flights.aclose()


@pytest.mark.asyncio
async def test_internally_cancelled_producer_retires_cleanly() -> None:
    flights = RefCountedFlight[str, str]()
    producer_calls = 0

    async def produce() -> str:
        nonlocal producer_calls
        producer_calls += 1
        if producer_calls == 1:
            await asyncio.sleep(0)
            raise asyncio.CancelledError()
        return "fresh"

    with pytest.raises(asyncio.CancelledError):
        await flights.run("self-cancel", produce)

    assert flights.active_count() == 0
    assert await flights.run("self-cancel", produce) == "fresh"
    assert producer_calls == 2


@pytest.mark.asyncio
async def test_same_tick_completion_and_waiter_cancellation_edges() -> None:
    with _capture_loop_exceptions() as unhandled:

        async def _run_cases() -> None:
            flights = RefCountedFlight[str, str]()

            release_ok = asyncio.Event()

            async def produce_ok_then_cancel_waiter() -> str:
                await release_ok.wait()
                w_ok.cancel()
                return "value"

            w_ok = asyncio.create_task(
                flights.run("same-tick-ok", produce_ok_then_cancel_waiter)
            )
            await asyncio.sleep(0)
            release_ok.set()
            with pytest.raises(asyncio.CancelledError):
                await w_ok
            assert flights.active_count() == 0
            assert flights.active_waiters("same-tick-ok") == 0

            release_err_before = asyncio.Event()

            async def produce_err_after_cancel_same_tick() -> str:
                await release_err_before.wait()
                w_err_before.cancel()
                raise RuntimeError("same tick failure after cancel")

            w_err_before = asyncio.create_task(
                flights.run("same-tick-err-before", produce_err_after_cancel_same_tick)
            )
            await asyncio.sleep(0)
            release_err_before.set()
            with pytest.raises(asyncio.CancelledError):
                await w_err_before
            assert flights.active_count() == 0
            assert flights.active_waiters("same-tick-err-before") == 0

            release_err_after = asyncio.Event()

            async def produce_err_then_cancel_in_done_cb() -> str:
                await release_err_after.wait()
                raise RuntimeError("same tick failure before cancel")

            w_err_after = asyncio.create_task(
                flights.run("same-tick-err-after", produce_err_then_cancel_in_done_cb)
            )
            await asyncio.sleep(0)
            flights._entries["same-tick-err-after"].task.add_done_callback(
                lambda _done: w_err_after.cancel()
            )
            release_err_after.set()
            with pytest.raises(asyncio.CancelledError):
                await w_err_after
            assert flights.active_count() == 0
            assert flights.active_waiters("same-tick-err-after") == 0

            release_two = asyncio.Event()

            async def produce_err_two_waiters() -> str:
                await release_two.wait()
                w1.cancel()
                raise RuntimeError("surviving waiter sees this")

            w1 = asyncio.create_task(flights.run("same-tick-two", produce_err_two_waiters))
            w2 = asyncio.create_task(flights.run("same-tick-two", produce_err_two_waiters))
            await asyncio.sleep(0)
            release_two.set()
            with pytest.raises(asyncio.CancelledError):
                await w1
            with pytest.raises(RuntimeError, match="surviving waiter sees this"):
                await w2
            assert flights.active_count() == 0
            assert flights.active_waiters("same-tick-two") == 0

        await _run_cases()
        gc.collect()
        await asyncio.sleep(0)

    assert unhandled == []


@pytest.mark.asyncio
async def test_aclose_cancels_in_flight_and_grace_tasks_without_unhandled_warnings() -> None:
    with _capture_loop_exceptions() as unhandled:
        flights = RefCountedFlight[str, str]()
        in_flight_started = asyncio.Event()
        in_flight_cancelled = asyncio.Event()
        grace_started = asyncio.Event()
        grace_cancelled = asyncio.Event()
        failing_grace_started = asyncio.Event()

        async def produce_in_flight() -> str:
            in_flight_started.set()
            try:
                await asyncio.Future()
            except asyncio.CancelledError:
                in_flight_cancelled.set()
                raise

        async def produce_grace() -> str:
            grace_started.set()
            try:
                await asyncio.Future()
            except asyncio.CancelledError:
                grace_cancelled.set()
                raise

        async def produce_failing_on_cancel() -> str:
            failing_grace_started.set()
            try:
                await asyncio.Future()
            except asyncio.CancelledError as exc:
                raise RuntimeError("error during shutdown cleanup") from exc

        active_waiter = asyncio.create_task(flights.run("active", produce_in_flight))
        grace_waiter = asyncio.create_task(
            flights.run("grace", produce_grace, grace_predicate=lambda: True)
        )
        failing_grace_waiter = asyncio.create_task(
            flights.run("grace-fail", produce_failing_on_cancel, grace_predicate=lambda: True)
        )

        await asyncio.gather(
            in_flight_started.wait(),
            grace_started.wait(),
            failing_grace_started.wait(),
        )

        grace_waiter.cancel()
        failing_grace_waiter.cancel()
        with pytest.raises(asyncio.CancelledError):
            await grace_waiter
        with pytest.raises(asyncio.CancelledError):
            await failing_grace_waiter

        assert flights.active_count() == 3

        await flights.aclose()

        assert in_flight_cancelled.is_set()
        assert grace_cancelled.is_set()
        assert flights.active_count() == 0

        with pytest.raises(asyncio.CancelledError):
            await active_waiter

        await flights.aclose()

        del active_waiter, grace_waiter, failing_grace_waiter, flights
        gc.collect()
        await asyncio.sleep(0)

    assert unhandled == []
