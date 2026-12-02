from __future__ import annotations

import threading

import pytest

from src.control_plane.store import ControlPlaneStore
from src.external.service import ExternalResourcesService


def test_concurrent_write_is_not_rolled_back_by_unrelated_transaction(tmp_path) -> None:
    store = ControlPlaneStore(tmp_path / "race.sqlite3")
    store.initialize()
    try:
        tx_entered = threading.Event()
        release_tx = threading.Event()
        writer_started = threading.Event()
        writer_finished = threading.Event()
        writer_errors: list[BaseException] = []

        def failing_tx_thread() -> None:
            try:
                with store.transaction():
                    store.upsert_data_file(
                        sha256="a" * 64, byte_size=10, source_provider="rcsb"
                    )
                    tx_entered.set()
                    release_tx.wait(timeout=2.0)
                    raise RuntimeError("abort outer tx")
            except RuntimeError:
                pass

        def independent_writer_thread() -> None:
            tx_entered.wait(timeout=2.0)
            writer_started.set()
            try:
                store.upsert_data_file(
                    sha256="b" * 64, byte_size=20, source_provider="uniprot"
                )
            except BaseException as exc:
                writer_errors.append(exc)
            finally:
                writer_finished.set()

        t_tx = threading.Thread(target=failing_tx_thread)
        t_writer = threading.Thread(target=independent_writer_thread)
        t_tx.start()
        t_writer.start()

        writer_started.wait(timeout=2.0)
        writer_finished.wait(timeout=0.05)
        release_tx.set()

        t_tx.join(timeout=5.0)
        t_writer.join(timeout=5.0)

        assert not writer_errors, f"unexpected writer errors: {writer_errors}"
        assert store.get_data_file("a" * 64) is None
        assert store.get_data_file("b" * 64) is not None
    finally:
        store.close()


def test_concurrent_transactions_durable_writes_and_reads_do_not_corrupt_state(
    tmp_path,
) -> None:
    store = ControlPlaneStore(tmp_path / "stress.sqlite3")
    store.initialize()
    try:
        assert store._conn.isolation_level is None
        errors: list[BaseException] = []

        def direct_writer() -> None:
            try:
                for i in range(40):
                    store.upsert_data_file(
                        sha256=f"{i:064x}", byte_size=i + 1, source_provider="rcsb"
                    )
            except BaseException as exc:
                errors.append(exc)

        def durable_writer() -> None:
            try:
                for i in range(40):
                    with store.durable_transaction():
                        store.upsert_data_file(
                            sha256=f"{1000 + i:064x}",
                            byte_size=i + 1,
                            source_provider="uniprot",
                        )
            except BaseException as exc:
                errors.append(exc)

        def reader() -> None:
            try:
                for i in range(40):
                    store.get_data_file(f"{i:064x}")
                    store.list_data_files_by_lru(limit=10)
            except BaseException as exc:
                errors.append(exc)

        threads = [
            threading.Thread(target=direct_writer),
            threading.Thread(target=durable_writer),
            threading.Thread(target=reader),
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10.0)

        assert not errors, f"concurrent sqlite errors: {errors}"
        for i in range(40):
            assert store.get_data_file(f"{i:064x}") is not None
            assert store.get_data_file(f"{1000 + i:064x}") is not None
    finally:
        store.close()


def test_external_resources_service_does_not_rely_on_event_loop_dao_lock(
    tmp_path,
) -> None:
    store = ControlPlaneStore(tmp_path / "service.sqlite3")
    store.initialize()
    try:
        service = ExternalResourcesService(store)
        assert not hasattr(service, "_dao_lock")
    finally:
        store.close()
