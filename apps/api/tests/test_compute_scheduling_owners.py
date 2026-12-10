import asyncio
import importlib
import os
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
from unittest.mock import patch

from src.services import remote_htslib_process as remote


class ComputeSchedulingOwnersTest(unittest.TestCase):
    def test_every_spawn_pool_initializes_its_worker_without_changing_capacity(self):
        pools = remote._EXECUTORS.copy()
        remote._EXECUTORS.clear()
        try:
            for lane, capacity in (
                ("control", 1),
                ("variant", min(2, os.cpu_count() or 1)),
            ):
                initialized = []
                with (
                    self.subTest(lane=lane),
                    patch.object(remote, "ProcessPoolExecutor") as create,
                    patch.object(
                        remote,
                        "prefer_current_thread",
                        side_effect=lambda initialized=initialized: initialized.append(
                            True
                        ),
                    ),
                ):
                    remote._executor(lane)
                    options = create.call_args.kwargs
                    self.assertEqual(options["max_workers"], capacity)
                    self.assertEqual(options["max_tasks_per_child"], 200)
                    self.assertEqual(options["mp_context"].get_start_method(), "spawn")
                    options["initializer"]()
                    self.assertEqual(initialized, [True])
        finally:
            remote._EXECUTORS.clear()
            remote._EXECUTORS.update(pools)

    def test_alignment_process_prefers_its_thread_before_native_work(self):
        events = []
        sender = SimpleNamespace(
            send=lambda result: events.append(result),
            close=lambda: events.append("closed"),
        )
        with patch.object(
            remote, "prefer_current_thread", side_effect=lambda: events.append("prefer")
        ):
            remote._alignment_worker(sender, lambda: events.append("work") or 7, ())
        self.assertEqual(events, ["prefer", "work", (True, 7), "closed"])

    def test_status_probes_actual_loop_and_default_executor(self):
        route = importlib.import_module("src.routes.sidecar")

        async def run():
            with (
                patch.object(
                    route,
                    "get_pool_manager",
                    return_value=SimpleNamespace(stats=lambda: {}),
                ),
                patch.object(
                    route,
                    "get_job_manager",
                    return_value=SimpleNamespace(counts=lambda: {}),
                ),
            ):
                result = await route.sidecar_status()
            observation = result["scheduling"]
            self.assertEqual(observation["eventLoop"]["pid"], os.getpid())
            self.assertEqual(
                observation["eventLoop"]["nativeThreadId"],
                str(threading.get_native_id()),
            )
            self.assertNotEqual(
                observation["eventLoop"]["nativeThreadId"],
                observation["defaultExecutor"]["nativeThreadId"],
            )
            self.assertEqual(observation["defaultExecutor"]["pid"], os.getpid())
            self.assertNotIn("effectiveQos", str(result))

        asyncio.run(run())

    def test_concurrent_coverage_build_waiter_can_cancel_without_entering(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory

        from src.services import coverage_pyramid as coverage

        waiting = threading.Event()
        cancel = threading.Event()

        def check_cancelled():
            waiting.set()
            if cancel.is_set():
                raise InterruptedError("view closed")

        def second_build(path):
            with coverage._base_layer_lock(path, check_cancelled):
                self.fail("two coverage builders were admitted at once")

        with TemporaryDirectory() as directory, ThreadPoolExecutor(1) as executor:
            path = Path(directory) / ".build-base"
            with coverage._base_layer_lock(path):
                future = executor.submit(second_build, path)
                self.assertTrue(waiting.wait(2))
                cancel.set()
                with self.assertRaises(InterruptedError):
                    future.result(timeout=2)
            with coverage._base_layer_lock(path):
                pass


if __name__ == "__main__":
    unittest.main()
