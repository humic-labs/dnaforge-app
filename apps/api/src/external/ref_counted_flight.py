"""Ref-counted, end-to-end cancellable single-flight coalescing."""

from __future__ import annotations

import asyncio
import inspect
from collections.abc import Awaitable, Callable, Coroutine, Hashable
from dataclasses import dataclass, field
from typing import Any, Generic, TypeVar

KeyT = TypeVar("KeyT", bound=Hashable)
ValueT = TypeVar("ValueT")


async def _await_value(awaitable: Awaitable[ValueT]) -> ValueT:
    return await awaitable


async def _wait_for_task(task: asyncio.Task[ValueT]) -> ValueT:
    if task.done():
        return task.result()
    waiter: asyncio.Future[ValueT] = asyncio.get_running_loop().create_future()

    def _on_done(completed: asyncio.Task[ValueT]) -> None:
        if waiter.done():
            return
        if completed.cancelled():
            waiter.cancel()
            return
        exc = completed.exception()
        if exc is not None:
            waiter.set_exception(exc)
        else:
            waiter.set_result(completed.result())

    task.add_done_callback(_on_done)
    try:
        return await waiter
    finally:
        task.remove_done_callback(_on_done)
        if waiter.done() and not waiter.cancelled():
            waiter.exception()


@dataclass(slots=True)
class _FlightEntry(Generic[ValueT]):
    task: asyncio.Task[ValueT]
    waiters: int = 0
    grace_predicates: list[Callable[[], bool]] = field(default_factory=list)

    def add_grace_predicate(self, predicate: Callable[[], bool] | None) -> None:
        if predicate is not None and predicate not in self.grace_predicates:
            self.grace_predicates.append(predicate)

    def should_grace_complete(self) -> bool:
        return any(predicate() for predicate in self.grace_predicates)


class RefCountedFlight(Generic[KeyT, ValueT]):
    """Coalesce concurrent calls by key while cancelling work when all waiters leave."""

    def __init__(self) -> None:
        self._entries: dict[KeyT, _FlightEntry[ValueT]] = {}
        self._cancelling_tasks: set[asyncio.Task[ValueT]] = set()

    async def run(
        self,
        key: KeyT,
        producer: Callable[[], Awaitable[ValueT]],
        *,
        grace_predicate: Callable[[], bool] | None = None,
    ) -> ValueT:
        """Join or start the flight for ``key`` and await its result."""
        entry = self._entries.get(key)
        if entry is not None and entry.task.done():
            self._entries.pop(key, None)
            entry = None
        if entry is None:
            awaitable = producer()
            coro: Coroutine[Any, Any, ValueT] = (
                awaitable if inspect.iscoroutine(awaitable) else _await_value(awaitable)
            )
            task = asyncio.create_task(coro)
            entry = _FlightEntry(task=task)
            entry.add_grace_predicate(grace_predicate)
            self._entries[key] = entry
            task.add_done_callback(
                lambda completed, flight_key=key, flight_entry=entry: self._on_task_done(
                    flight_key, flight_entry, completed
                )
            )
        else:
            entry.add_grace_predicate(grace_predicate)

        entry.waiters += 1
        cancelled = False
        try:
            return await _wait_for_task(entry.task)
        except asyncio.CancelledError:
            cancelled = True
            raise
        finally:
            entry.waiters -= 1
            if cancelled:
                if entry.waiters == 0:
                    self._handle_zero_waiters(key, entry)
            elif entry.task.done() and self._entries.get(key) is entry:
                self._entries.pop(key, None)

    def active_waiters(self, key: KeyT) -> int:
        """Return the number of live waiters attached to ``key``."""
        entry = self._entries.get(key)
        return entry.waiters if entry is not None else 0

    def active_count(self) -> int:
        """Return the number of active flights currently tracked."""
        return len(self._entries)

    async def aclose(self) -> None:
        """Cancel all active and detached flights and await their settlement."""
        entries = list(self._entries.values())
        self._entries.clear()
        tasks_to_await: list[asyncio.Task[ValueT]] = []
        seen: set[asyncio.Task[ValueT]] = set()
        for entry in entries:
            task = entry.task
            if task not in seen:
                seen.add(task)
                if not task.done():
                    task.cancel()
                tasks_to_await.append(task)
        for task in list(self._cancelling_tasks):
            if task not in seen:
                seen.add(task)
                tasks_to_await.append(task)
        if tasks_to_await:
            await asyncio.gather(*tasks_to_await, return_exceptions=True)

    def _handle_zero_waiters(self, key: KeyT, entry: _FlightEntry[ValueT]) -> None:
        task = entry.task
        if task.done():
            if self._entries.get(key) is entry:
                self._entries.pop(key, None)
            if not task.cancelled():
                task.exception()
            return
        if self._entries.get(key) is not entry:
            return
        try:
            keep_running = entry.should_grace_complete()
        except Exception:
            self._entries.pop(key, None)
            self._cancelling_tasks.add(task)
            task.cancel()
            raise
        if keep_running:
            return
        self._entries.pop(key, None)
        self._cancelling_tasks.add(task)
        task.cancel()

    def _on_task_done(
        self,
        key: KeyT,
        entry: _FlightEntry[ValueT],
        completed: asyncio.Task[ValueT],
    ) -> None:
        self._cancelling_tasks.discard(completed)
        if self._entries.get(key) is entry:
            self._entries.pop(key, None)
        if entry.waiters == 0 and not completed.cancelled():
            completed.exception()
