from __future__ import annotations

import atexit
import json
import struct
import subprocess
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Callable, Optional

from .dna_coverage_shellout import (
    CoverageTileResult,
    DnaCoverageError,
    find_dna_coverage_binary,
    use_rust_coverage,
)

_STATUS_OK_BINARY = 0
_STATUS_OK_JSON = 1
_STATUS_ERR_JSON = 2
_RESPONSE_HEADER = struct.Struct("<IIBI")
_REQUEST_LEN = struct.Struct("<I")


class DnaCoverageWorkerError(DnaCoverageError):
    def __init__(
        self,
        code: str,
        message: str,
        *,
        is_transport: bool = False,
        context: Optional[dict] = None,
    ) -> None:
        super().__init__(code, message, context)
        self.is_transport = is_transport


@dataclass
class _PendingRequest:
    event: threading.Event = field(default_factory=threading.Event)
    status: int = -1
    payload: bytes = b""
    transport_error: Optional[str] = None


@lru_cache(maxsize=8)
def _probe_serve_support(path: str, size: int, mtime_ns: int) -> bool:
    del size, mtime_ns
    try:
        proc = subprocess.run(
            [path, "serve", "--help"],
            capture_output=True,
            text=True,
            timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return proc.returncode == 0


def _resolve_serve_binary(
    binary: Optional[Path] = None,
) -> Optional[tuple[Path, tuple[str, int, int]]]:
    if binary is None and not use_rust_coverage():
        return None
    try:
        path = (binary or find_dna_coverage_binary()).resolve()
        st = path.stat()
    except (DnaCoverageError, OSError):
        return None
    identity = (str(path), int(st.st_size), int(st.st_mtime_ns))
    if not _probe_serve_support(*identity):
        return None
    return path, identity


def _read_exact(stream, count: int) -> Optional[bytes]:
    if count == 0:
        return b""
    buf = bytearray(count)
    view = memoryview(buf)
    received = 0
    while received < count:
        chunk = stream.read(count - received)
        if not chunk:
            return None
        n = len(chunk)
        view[received : received + n] = chunk
        received += n
    return bytes(buf)


class _ServeProcessClient:
    def __init__(self, binary: Path, identity: tuple[str, int, int]) -> None:
        self.binary = binary
        self.identity = identity
        self._state_lock = threading.Lock()
        self._write_lock = threading.Lock()
        self._proc: Optional[subprocess.Popen[bytes]] = None
        self._next_id = 0
        self._waiters: dict[int, _PendingRequest] = {}
        self._stderr_tail: deque[str] = deque(maxlen=16)
        self._closed = False

    def _ensure_started(self) -> subprocess.Popen[bytes]:
        with self._state_lock:
            if self._closed:
                raise DnaCoverageWorkerError(
                    "WORKER_CLOSED", "dna-coverage worker is shut down", is_transport=True
                )
            proc = self._proc
            if proc is not None and proc.poll() is None:
                return proc
            proc = subprocess.Popen(
                [str(self.binary), "serve"],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                bufsize=0,
            )
            self._proc = proc
            reader = threading.Thread(
                target=self._reader_loop,
                args=(proc,),
                name="dna-coverage-serve-reader",
                daemon=True,
            )
            reader.start()
            stderr_drainer = threading.Thread(
                target=self._stderr_loop,
                args=(proc,),
                name="dna-coverage-serve-stderr",
                daemon=True,
            )
            stderr_drainer.start()
            return proc

    def _stderr_loop(self, proc: subprocess.Popen[bytes]) -> None:
        stream = proc.stderr
        if stream is None:
            return
        try:
            for line in iter(stream.readline, b""):
                text = line.decode("utf-8", errors="replace").strip()
                if text:
                    self._stderr_tail.append(text)
        except OSError:
            pass

    def _fail_all_waiters(self, proc: subprocess.Popen[bytes], reason: str) -> None:
        with self._state_lock:
            if self._proc is proc:
                self._proc = None
            waiters = list(self._waiters.values())
            self._waiters.clear()
        for waiter in waiters:
            waiter.transport_error = reason
            waiter.event.set()

    def _reader_loop(self, proc: subprocess.Popen[bytes]) -> None:
        stdout = proc.stdout
        if stdout is None:
            self._fail_all_waiters(proc, "worker stdout unavailable")
            return
        reason = "dna-coverage worker exited unexpectedly"
        try:
            while True:
                header = _read_exact(stdout, _RESPONSE_HEADER.size)
                if header is None:
                    break
                id_lo, id_hi, status, payload_len = _RESPONSE_HEADER.unpack(header)
                payload = _read_exact(stdout, payload_len)
                if payload is None:
                    break
                req_id = id_lo | (id_hi << 32)
                with self._state_lock:
                    waiter = self._waiters.pop(req_id, None)
                if waiter is not None:
                    waiter.status = status
                    waiter.payload = payload
                    waiter.event.set()
        except OSError as exc:
            reason = f"dna-coverage worker read failed: {exc}"
        finally:
            tail = " | ".join(self._stderr_tail)
            if tail:
                reason = f"{reason} ({tail[:400]})"
            self._fail_all_waiters(proc, reason)

    def _call_once(
        self,
        body: dict[str, object],
        *,
        timeout_sec: float,
        check_cancelled: Callable[[], None] | None,
    ) -> tuple[int, bytes]:
        if check_cancelled is not None:
            check_cancelled()
        proc = self._ensure_started()
        stdin = proc.stdin
        if stdin is None:
            raise DnaCoverageWorkerError(
                "WORKER_BROKEN", "dna-coverage stdin unavailable", is_transport=True
            )

        waiter = _PendingRequest()
        with self._state_lock:
            self._next_id += 1
            req_id = self._next_id
            self._waiters[req_id] = waiter

        frame_body = json.dumps(
            {"id": req_id, **body}, separators=(",", ":"), ensure_ascii=False
        ).encode("utf-8")
        frame = _REQUEST_LEN.pack(len(frame_body)) + frame_body

        try:
            with self._write_lock:
                stdin.write(frame)
                stdin.flush()
        except OSError as exc:
            with self._state_lock:
                self._waiters.pop(req_id, None)
                if self._proc is proc:
                    self._proc = None
            raise DnaCoverageWorkerError(
                "WORKER_BROKEN",
                f"dna-coverage worker write failed: {exc}",
                is_transport=True,
            ) from exc

        try:
            deadline = time.monotonic() + timeout_sec
            while True:
                if check_cancelled is not None:
                    check_cancelled()
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise DnaCoverageWorkerError(
                            "TIMEOUT",
                            f"dna-coverage worker timed out after {timeout_sec:.1f}s",
                            is_transport=True,
                        )
                    if waiter.event.wait(timeout=min(0.01, remaining)):
                        break
                else:
                    if waiter.event.wait(timeout=timeout_sec):
                        break
                    raise DnaCoverageWorkerError(
                        "TIMEOUT",
                        f"dna-coverage worker timed out after {timeout_sec:.1f}s",
                        is_transport=True,
                    )
        except BaseException:
            with self._state_lock:
                self._waiters.pop(req_id, None)
            raise

        if check_cancelled is not None:
            check_cancelled()
        if waiter.transport_error is not None:
            raise DnaCoverageWorkerError("WORKER_BROKEN", waiter.transport_error, is_transport=True)
        return waiter.status, waiter.payload

    def request(
        self,
        body: dict[str, object],
        *,
        timeout_sec: float = 30.0,
        check_cancelled: Callable[[], None] | None = None,
    ) -> tuple[int, bytes]:
        for attempt in range(2):
            try:
                return self._call_once(
                    body, timeout_sec=timeout_sec, check_cancelled=check_cancelled
                )
            except DnaCoverageWorkerError as exc:
                if exc.is_transport and exc.code == "WORKER_BROKEN" and attempt == 0:
                    continue
                raise
        raise DnaCoverageWorkerError(
            "WORKER_BROKEN", "dna-coverage worker request failed", is_transport=True
        )

    def shutdown(self) -> None:
        with self._state_lock:
            self._closed = True
            proc = self._proc
            self._proc = None
        if proc is None:
            return
        try:
            if proc.stdin is not None:
                proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=1.0)
        except subprocess.TimeoutExpired:
            proc.terminate()
            try:
                proc.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=1.0)
        for stream in (proc.stdout, proc.stderr):
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass


_CLIENT_LOCK = threading.Lock()
_CLIENT: Optional[_ServeProcessClient] = None


def _get_client(binary: Optional[Path] = None) -> Optional[_ServeProcessClient]:
    global _CLIENT
    resolved = _resolve_serve_binary(binary)
    if resolved is None:
        return None
    bin_path, identity = resolved
    stale: Optional[_ServeProcessClient] = None
    with _CLIENT_LOCK:
        if _CLIENT is not None and _CLIENT.identity == identity:
            return _CLIENT
        stale = _CLIENT
        _CLIENT = _ServeProcessClient(bin_path, identity)
        client = _CLIENT
    if stale is not None:
        stale.shutdown()
    return client


def shutdown_worker() -> None:
    global _CLIENT
    with _CLIENT_LOCK:
        client = _CLIENT
        _CLIENT = None
    if client is not None:
        client.shutdown()


atexit.register(shutdown_worker)


def is_worker_available(binary: Optional[Path] = None) -> bool:
    return _resolve_serve_binary(binary) is not None


def _raise_worker_error(payload: bytes) -> None:
    try:
        obj = json.loads(payload.decode("utf-8"))
        code = str(obj.get("code", "INTERNAL_ERROR"))
        message = str(obj.get("message", "dna-coverage worker error"))
    except (ValueError, UnicodeDecodeError):
        code = "INTERNAL_ERROR"
        message = payload.decode("utf-8", errors="replace")[:500]
    raise DnaCoverageWorkerError(code, message, is_transport=False)


def ping(*, binary: Optional[Path] = None, timeout_sec: float = 5.0) -> dict:
    client = _get_client(binary)
    if client is None:
        raise DnaCoverageWorkerError(
            "WORKER_UNAVAILABLE", "dna-coverage serve is unavailable", is_transport=True
        )
    status, payload = client.request({"op": "ping"}, timeout_sec=timeout_sec)
    if status == _STATUS_ERR_JSON:
        _raise_worker_error(payload)
    if status != _STATUS_OK_JSON:
        raise DnaCoverageWorkerError(
            "WORKER_BROKEN", f"unexpected ping status {status}", is_transport=True
        )
    return json.loads(payload.decode("utf-8"))


def fetch_alignment_tile_binary(
    *,
    bam_path: str | Path,
    chrom: str,
    level: int,
    tile_index: int,
    start: Optional[int] = None,
    end: Optional[int] = None,
    chrom_global_start: int = 0,
    index_path: Optional[str | Path] = None,
    reference_fasta: Optional[str | Path] = None,
    guides_only: bool = False,
    binary: Optional[Path] = None,
    timeout_sec: float = 30.0,
    check_cancelled: Callable[[], None] | None = None,
) -> bytes:
    client = _get_client(binary)
    if client is None:
        raise DnaCoverageWorkerError(
            "WORKER_UNAVAILABLE", "dna-coverage serve is unavailable", is_transport=True
        )
    req: dict[str, object] = {
        "op": "alignment-tile",
        "bam": str(bam_path),
        "chrom": chrom,
        "level": int(level),
        "tileIndex": int(tile_index),
        "chromGlobalStart": int(chrom_global_start),
        "guidesOnly": bool(guides_only),
    }
    if start is not None and end is not None:
        req["start"] = int(start)
        req["end"] = int(end)
    if index_path is not None:
        req["index"] = str(index_path)
    if reference_fasta is not None:
        req["referenceFasta"] = str(reference_fasta)

    status, payload = client.request(req, timeout_sec=timeout_sec, check_cancelled=check_cancelled)
    if status == _STATUS_ERR_JSON:
        _raise_worker_error(payload)
    if status != _STATUS_OK_BINARY:
        raise DnaCoverageWorkerError(
            "WORKER_BROKEN",
            f"unexpected alignment-tile status {status}",
            is_transport=True,
        )
    return payload


def fetch_coverage_tile(
    *,
    bam_path: str | Path,
    chrom: str,
    start: int,
    end: int,
    bins: int,
    bin_size_bp: Optional[int] = None,
    index_path: Optional[str | Path] = None,
    reference_fasta: Optional[str | Path] = None,
    binary: Optional[Path] = None,
    timeout_sec: float = 15.0,
    check_cancelled: Callable[[], None] | None = None,
) -> CoverageTileResult:
    client = _get_client(binary)
    if client is None:
        raise DnaCoverageWorkerError(
            "WORKER_UNAVAILABLE", "dna-coverage serve is unavailable", is_transport=True
        )
    req: dict[str, object] = {
        "op": "coverage-tile",
        "bam": str(bam_path),
        "chrom": chrom,
        "start": int(start),
        "end": int(end),
        "bins": int(bins),
    }
    if bin_size_bp is not None:
        req["binSize"] = int(bin_size_bp)
    if index_path is not None:
        req["index"] = str(index_path)
    if reference_fasta is not None:
        req["referenceFasta"] = str(reference_fasta)

    status, payload = client.request(req, timeout_sec=timeout_sec, check_cancelled=check_cancelled)
    if status == _STATUS_ERR_JSON:
        _raise_worker_error(payload)
    if status != _STATUS_OK_JSON:
        raise DnaCoverageWorkerError(
            "WORKER_BROKEN",
            f"unexpected coverage-tile status {status}",
            is_transport=True,
        )
    obj = json.loads(payload.decode("utf-8"))
    return {
        "chrom": str(obj["chrom"]),
        "start": int(obj["start"]),
        "end": int(obj["end"]),
        "bins": [float(v) for v in obj["bins"]],
        "binSize": int(obj["binSize"]),
        "maxDepth": float(obj["maxDepth"]),
        "provenance": dict(obj["provenance"]),
    }
