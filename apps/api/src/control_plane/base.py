from __future__ import annotations

import logging
import sqlite3
import threading
from contextlib import contextmanager
from functools import wraps
from pathlib import Path
from typing import Any, Iterator, TypeVar

from .schema import default_db_path

logger = logging.getLogger(__name__)

_StoreType = TypeVar("_StoreType")
_UNSERIALIZED_STORE_METHODS = frozenset({"transaction", "durable_transaction"})


def serialize_store_methods(cls: type[_StoreType]) -> type[_StoreType]:
    for attr_name, attr_value in list(cls.__dict__.items()):
        if attr_name.startswith("__") or attr_name in _UNSERIALIZED_STORE_METHODS:
            continue
        if not callable(attr_value) or isinstance(
            attr_value, (staticmethod, classmethod, property)
        ):
            continue

        @wraps(attr_value)
        def _locked(
            self: Any, *args: Any, __fn: Any = attr_value, **kwargs: Any
        ) -> Any:
            with self._tx_lock:
                return __fn(self, *args, **kwargs)

        setattr(cls, attr_name, _locked)
    return cls


class StoreSession:
    def __init__(self, db_path: Path | str | None = None) -> None:
        self.db_path = Path(db_path) if db_path is not None else default_db_path()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(
            self.db_path, check_same_thread=False, isolation_level=None
        )
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode = WAL")
        self.conn.execute("PRAGMA busy_timeout = 5000")
        self.conn.execute("PRAGMA synchronous = NORMAL")
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.execute("PRAGMA cache_size = -2048")
        self.tx_lock = threading.RLock()
        self.tx_depth = 0

    def commit(self) -> None:
        if self.tx_depth > 0:
            return
        if self.conn.in_transaction:
            self.conn.commit()

    @contextmanager
    def transaction(self) -> Iterator[None]:
        with self.tx_lock:
            is_outer = self.tx_depth == 0
            if is_outer:
                self.conn.execute("BEGIN IMMEDIATE")
            self.tx_depth += 1
            try:
                yield
                if is_outer:
                    self.conn.execute("COMMIT")
            except Exception:
                if is_outer:
                    try:
                        self.conn.execute("ROLLBACK")
                    except sqlite3.OperationalError as rollback_exc:
                        if "no transaction is active" not in str(rollback_exc):
                            logger.warning(
                                "ROLLBACK failed during store.transaction()",
                                exc_info=True,
                            )
                raise
            finally:
                self.tx_depth -= 1

    @contextmanager
    def durable_transaction(self) -> Iterator[None]:
        with self.tx_lock:
            if self.tx_depth or self.conn.in_transaction:
                raise RuntimeError("A durable write must own the outermost transaction")
            if self.conn.execute("PRAGMA journal_mode").fetchone()[0] != "wal":
                raise RuntimeError("Durable document write intents require WAL mode")
            previous = int(self.conn.execute("PRAGMA synchronous").fetchone()[0])
            try:
                self.conn.execute(f"PRAGMA synchronous = {max(previous, 2)}")
                with self.transaction():
                    yield
            finally:
                if not self.conn.in_transaction:
                    self.conn.execute(f"PRAGMA synchronous = {previous}")

    def vacuum(self) -> None:
        with self.tx_lock:
            if self.tx_depth > 0:
                raise RuntimeError(
                    "vacuum() cannot run inside an explicit store.transaction(); "
                    "release the outer block first or run rotation in a separate "
                    "process."
                )
            self.conn.execute("VACUUM")

    def close(self) -> None:
        self.conn.close()


class DomainRepository:
    def __init__(self, session: StoreSession) -> None:
        self._session = session
        self._conn = session.conn
        self._tx_lock = session.tx_lock

    def _commit(self) -> None:
        self._session.commit()

    def transaction(self) -> Iterator[None]:
        return self._session.transaction()

    def durable_transaction(self) -> Iterator[None]:
        return self._session.durable_transaction()
