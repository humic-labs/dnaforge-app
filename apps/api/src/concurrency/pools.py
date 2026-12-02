"""Named pool accounting for sidecar tool execution."""

from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import AsyncIterator

from .refusals import QueueRefusal
from .schema import PoolName


@dataclass(frozen=True)
class PoolConfig:
    name: str
    size: int
    max_queued_jobs: int
    backing: str


class ManagedPool:
    def __init__(self, config: PoolConfig):
        self.config = config
        self._semaphore = asyncio.Semaphore(config.size)
        self._active = 0
        self._queued = 0

    @asynccontextmanager
    async def slot(self) -> AsyncIterator[None]:
        marked_queued = False
        if self._semaphore.locked():
            if self._queued >= self.config.max_queued_jobs:
                raise QueueRefusal(
                    pool=self.config.name,
                    queue_depth=self._queued,
                    pool_capacity=self.config.size,
                    refusal_kind="saturated",
                )
            self._queued += 1
            marked_queued = True
        acquired = False
        try:
            await self._semaphore.acquire()
            acquired = True
            if marked_queued:
                self._queued -= 1
                marked_queued = False
            self._active += 1
            yield
        finally:
            if acquired:
                self._active -= 1
                self._semaphore.release()
            elif marked_queued:
                self._queued = max(0, self._queued - 1)

    def stats(self) -> dict:
        return {
            "size": self.config.size,
            "active": self._active,
            "queued": self._queued,
            "backing": self.config.backing,
            "max_queued_jobs": self.config.max_queued_jobs,
        }


class PoolManager:
    def __init__(self, configs: list[PoolConfig] | None = None):
        configs = configs or default_pool_configs()
        self._pools = {config.name: ManagedPool(config) for config in configs}

    def get(self, name: str) -> ManagedPool:
        try:
            return self._pools[name]
        except KeyError as exc:
            raise KeyError(f"Unknown pool: {name}") from exc

    async def run(self, pool_name: str, coro):
        async with self.get(pool_name).slot():
            return await coro

    def stats(self) -> dict:
        return {name: pool.stats() for name, pool in self._pools.items()}


def default_pool_configs() -> list[PoolConfig]:
    cpu_count = os.cpu_count() or 4
    return [
        PoolConfig(PoolName.CPU_FAST.value, max(1, cpu_count), 32, "asyncio"),
        PoolConfig(
            PoolName.CPU_SLOW.value, min(4, max(2, cpu_count // 2)), 16, "asyncio"
        ),
        PoolConfig(PoolName.WARM_MODEL.value, 1, 8, "asyncio"),
        PoolConfig(PoolName.NETWORK_IO.value, 10, 64, "asyncio"),
        PoolConfig(PoolName.GPU.value, 1, 4, "asyncio"),
        PoolConfig(PoolName.TILE_IO.value, min(8, max(2, cpu_count)), 64, "asyncio"),
        PoolConfig(PoolName.ALIGNMENT_CONTROL.value, 2, 16, "asyncio"),
    ]


_POOL_MANAGER: PoolManager | None = None


def get_pool_manager() -> PoolManager:
    global _POOL_MANAGER
    if _POOL_MANAGER is None:
        _POOL_MANAGER = PoolManager()
    return _POOL_MANAGER


def reset_pool_manager(configs: list[PoolConfig] | None = None) -> PoolManager:
    global _POOL_MANAGER
    _POOL_MANAGER = PoolManager(configs)
    return _POOL_MANAGER
