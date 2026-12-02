from __future__ import annotations

import asyncio

import pytest

from src.concurrency.pools import ManagedPool, PoolConfig, default_pool_configs
from src.concurrency.refusals import QueueRefusal


@pytest.mark.asyncio
async def test_cancelled_waiter_after_semaphore_wakeup_does_not_leak_permit() -> None:
    pool = ManagedPool(PoolConfig("cpu_slow", size=1, max_queued_jobs=2, backing="asyncio"))
    first_entered = asyncio.Event()
    release_first = asyncio.Event()
    second_entered = asyncio.Event()

    async def holder() -> None:
        async with pool.slot():
            first_entered.set()
            await release_first.wait()
        waiter_task.cancel()

    async def waiter() -> None:
        async with pool.slot():
            second_entered.set()

    holder_task = asyncio.create_task(holder())
    await first_entered.wait()

    waiter_task = asyncio.create_task(waiter())
    await asyncio.sleep(0)
    assert pool.stats()["queued"] == 1

    release_first.set()
    await holder_task
    with pytest.raises(asyncio.CancelledError):
        await waiter_task

    assert not second_entered.is_set()
    assert not hasattr(pool, "_lock")
    assert pool.stats()["active"] == 0
    assert pool.stats()["queued"] == 0

    async with asyncio.timeout(0.5):
        async with pool.slot():
            assert pool.stats()["active"] == 1
    assert pool.stats()["active"] == 0


@pytest.mark.asyncio
async def test_cancellation_right_after_semaphore_acquire_does_not_leak_permit() -> None:
    pool = ManagedPool(PoolConfig("cpu_slow", size=1, max_queued_jobs=2, backing="asyncio"))
    original_acquire = pool._semaphore.acquire
    internal_lock = getattr(pool, "_lock", None)

    async def acquire_then_cancel_task() -> bool:
        result = await original_acquire()
        if internal_lock is not None and not internal_lock.locked():
            await internal_lock.acquire()
        task = asyncio.current_task()
        assert task is not None
        task.cancel()
        return result

    pool._semaphore.acquire = acquire_then_cancel_task  # type: ignore[method-assign]

    async def worker() -> None:
        async with pool.slot():
            await asyncio.sleep(0)

    task = asyncio.create_task(worker())
    with pytest.raises(asyncio.CancelledError):
        await task
    if internal_lock is not None and internal_lock.locked():
        internal_lock.release()

    assert not hasattr(pool, "_lock")
    assert pool.stats()["active"] == 0
    assert pool.stats()["queued"] == 0
    pool._semaphore.acquire = original_acquire  # type: ignore[method-assign]

    async with asyncio.timeout(0.5):
        async with pool.slot():
            assert pool.stats()["active"] == 1


@pytest.mark.asyncio
async def test_queue_full_refusal_reports_saturated_for_nonzero_queue_limit() -> None:
    pool = ManagedPool(PoolConfig("cpu_slow", size=1, max_queued_jobs=1, backing="asyncio"))
    entered = asyncio.Event()
    release = asyncio.Event()

    async def holder() -> None:
        async with pool.slot():
            entered.set()
            await release.wait()

    async def queued_waiter() -> None:
        async with pool.slot():
            pass

    first = asyncio.create_task(holder())
    await entered.wait()
    second = asyncio.create_task(queued_waiter())
    await asyncio.sleep(0)
    assert pool.stats()["queued"] == 1

    with pytest.raises(QueueRefusal) as exc_info:
        async with pool.slot():
            pass

    assert exc_info.value.refusal_kind == "saturated"
    assert exc_info.value.queue_depth == 1
    assert exc_info.value.pool_capacity == 1

    release.set()
    await first
    await second
    assert not hasattr(pool, "_lock")
    assert pool.stats()["active"] == 0
    assert pool.stats()["queued"] == 0


def test_default_pool_configs_report_asyncio_backing() -> None:
    configs = default_pool_configs()
    assert configs
    assert all(config.backing == "asyncio" for config in configs)
