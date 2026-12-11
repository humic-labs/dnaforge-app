"""Shell-out path to the Rust `dna-coverage` helper.

This helper is for exact local coverage tiles only. Broad overview coverage must
come from the resident pyramid path; it must not be hidden behind foreground BAM
scans, no matter how fast the scanner is.
"""

from __future__ import annotations

import hashlib
import json
import os
import platform
import subprocess
import time
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path
from typing import NotRequired, Optional, TypedDict

try:
    from .native_helpers import (
        UnsupportedHelperPlatformError,
        find_repo_root as _find_repo_root,
        host_helper_suffix,
        locate_helper_binary,
        parse_schema_version_output,
        runtime_tools_dir as _runtime_tools_dir,
    )
except ImportError:
    import importlib.util as _importlib_util

    _nh_path = Path(__file__).resolve().parent / "native_helpers.py"
    _nh_spec = _importlib_util.spec_from_file_location("native_helpers", _nh_path)
    _nh_mod = _importlib_util.module_from_spec(_nh_spec)  # type: ignore[arg-type]
    _nh_spec.loader.exec_module(_nh_mod)  # type: ignore[union-attr]
    UnsupportedHelperPlatformError = _nh_mod.UnsupportedHelperPlatformError
    _find_repo_root = _nh_mod.find_repo_root
    host_helper_suffix = _nh_mod.host_helper_suffix
    locate_helper_binary = _nh_mod.locate_helper_binary
    parse_schema_version_output = _nh_mod.parse_schema_version_output
    _runtime_tools_dir = _nh_mod.runtime_tools_dir


class DnaCoverageError(Exception):
    """Raised when the Rust coverage helper fails."""

    def __init__(self, code: str, message: str, context: Optional[dict] = None):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.context = context or {}


class DnaCoverageNotFoundError(DnaCoverageError):
    """The helper binary is not available in any supported location."""

    def __init__(self, searched: list[Path]):
        super().__init__(
            "BINARY_NOT_FOUND",
            "dna-coverage binary not found",
            {"searched": [str(path) for path in searched]},
        )


class CoverageTileResult(TypedDict):
    chrom: str
    start: int
    end: int
    bins: list[float]
    binSize: int
    maxDepth: float
    provenance: dict


class BaseLayerResult(TypedDict):
    alignedBaseCount: NotRequired[int]
    meanDepth: NotRequired[float]
    chrom: str
    chromLength: int
    baseBins: int
    baseBinBp: int
    maxDepth: float
    outPath: str
    provenance: dict


SUPPORTED_SCHEMA_VERSIONS = frozenset({2})
REQUIRED_COMMAND_FLAGS = {
    "tile": ("--bin-size",),
    "build-base": ("--threads",),
}


def _host_suffix() -> str:
    try:
        return host_helper_suffix(
            platform.system(),
            platform.machine(),
            run_sysctl=subprocess.run,
        )
    except UnsupportedHelperPlatformError as exc:
        raise DnaCoverageError("UNSUPPORTED_PLATFORM", str(exc)) from exc


def find_dna_coverage_binary() -> Path:
    try:
        binary, searched = locate_helper_binary(
            "dna-coverage",
            env_var="DNA_COVERAGE_PATH",
            tool_dir_name="dna-coverage",
            suffix_resolver=_host_suffix,
            repo_root_resolver=lambda: _find_repo_root(),
        )
    except UnsupportedHelperPlatformError as exc:
        raise DnaCoverageError("UNSUPPORTED_PLATFORM", str(exc)) from exc
    if binary is None:
        if platform.system() == "Windows" and "DNA_COVERAGE_PATH" not in os.environ:
            raise DnaCoverageError("UNSUPPORTED_PLATFORM", "Native coverage is not bundled on Windows")
        raise DnaCoverageNotFoundError(searched)
    return binary


def check_binary_compatibility(binary: Path) -> int:
    proc = subprocess.run(
        [str(binary), "schema-version"],
        capture_output=True,
        text=True,
        timeout=5,
    )
    if proc.returncode != 0:
        raise DnaCoverageError(
            "BINARY_NOT_FOUND",
            f"dna-coverage schema-version exited {proc.returncode}: {proc.stderr.strip()}",
        )
    schema = parse_schema_version_output(proc.stdout)
    if schema is None:
        raise DnaCoverageError(
            "VERSION_MISMATCH",
            f"could not parse schema version from: {proc.stdout.strip()!r}",
        )
    if schema not in SUPPORTED_SCHEMA_VERSIONS:
        raise DnaCoverageError(
            "VERSION_MISMATCH",
            f"dna-coverage reports schema {schema}, sidecar supports {sorted(SUPPORTED_SCHEMA_VERSIONS)}",
        )
    for command, required_flags in REQUIRED_COMMAND_FLAGS.items():
        help_probe = subprocess.run(
            [str(binary), command, "--help"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        help_text = f"{help_probe.stdout}\n{help_probe.stderr}"
        missing = [flag for flag in required_flags if flag not in help_text]
        if help_probe.returncode != 0 or missing:
            detail = (
                f"exited {help_probe.returncode}: {help_text.strip()[:500]}"
                if help_probe.returncode != 0
                else f"does not support {', '.join(missing)}"
            )
            raise DnaCoverageError(
                "VERSION_MISMATCH",
                f"dna-coverage {command} {detail}",
                {
                    "binary": str(binary),
                    "command": command,
                    "missingFlags": missing,
                },
            )
    return schema


@lru_cache(maxsize=8)
def _binary_content_identity(path: str, size: int, mtime_ns: int) -> str:
    del size, mtime_ns
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


@lru_cache(maxsize=8)
def _coverage_engine_identity(path: str, size: int, mtime_ns: int) -> str:
    """Cache compatibility and content identity for one immutable binary."""
    binary = Path(path)
    schema = check_binary_compatibility(binary)
    digest = _binary_content_identity(path, size, mtime_ns)
    return f"dna-coverage:schema-{schema}:sha256-{digest}"


def coverage_engine_identity(binary: Optional[Path] = None) -> str:
    """Exact identity of the executable that owns persisted coverage semantics."""
    path = (binary or find_dna_coverage_binary()).resolve()
    stat = path.stat()
    return _coverage_engine_identity(str(path), stat.st_size, stat.st_mtime_ns)


@lru_cache(maxsize=8)
def coverage_base_layer_contract(exact_identity: str) -> str | None:
    """Read the writer's coverage semantics once per immutable executable."""
    del exact_identity  # cache key, including the helper content digest
    try:
        probe = subprocess.run(
            [str(find_dna_coverage_binary()), "schema-version", "--json"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        metadata = json.loads(probe.stdout) if probe.returncode == 0 else None
    except (ValueError, OSError, subprocess.TimeoutExpired, DnaCoverageError):
        return None
    contract = metadata.get("base_layer_contract") if isinstance(metadata, dict) else None
    return contract if isinstance(contract, str) else None


def run_coverage_tile(
    *,
    bam_path: Path,
    chrom: str,
    start: int,
    end: int,
    bins: int,
    bin_size_bp: Optional[int] = None,
    index_path: Optional[Path] = None,
    reference_fasta: Optional[Path] = None,
    binary: Optional[Path] = None,
    timeout_sec: float = 15.0,
) -> CoverageTileResult:
    bin_path = binary or find_dna_coverage_binary()
    coverage_engine_identity(bin_path)
    cmd = [
        str(bin_path),
        "tile",
        "--bam",
        str(bam_path),
        "--chrom",
        chrom,
        "--start",
        str(start),
        "--end",
        str(end),
        "--bins",
        str(bins),
    ]
    if bin_size_bp is not None:
        cmd.extend(["--bin-size", str(int(bin_size_bp))])
    if index_path is not None:
        cmd.extend(["--index", str(index_path)])
    if reference_fasta is not None:
        cmd.extend(["--reference-fasta", str(reference_fasta)])

    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=timeout_sec,
    )
    if proc.returncode != 0:
        raise DnaCoverageError(
            "COVERAGE_TILE_FAILED",
            f"dna-coverage tile exited {proc.returncode}: {proc.stderr.strip()[:500]}",
            {"stderr": proc.stderr.strip(), "stdout": proc.stdout.strip()},
        )
    try:
        obj = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise DnaCoverageError(
            "COVERAGE_TILE_FAILED",
            f"dna-coverage produced invalid JSON: {proc.stdout[:500]!r}",
        ) from exc

    return {
        "chrom": str(obj["chrom"]),
        "start": int(obj["start"]),
        "end": int(obj["end"]),
        "bins": [float(v) for v in obj["bins"]],
        "binSize": int(obj["binSize"]),
        "maxDepth": float(obj["maxDepth"]),
        "provenance": dict(obj["provenance"]),
    }


def run_build_base_layer(
    *,
    bam_path: Path,
    chrom: str,
    out_path: Path,
    base_bins: int,
    window_bp: int,
    threads: int = 1,
    index_path: Optional[Path] = None,
    reference_fasta: Optional[Path] = None,
    binary: Optional[Path] = None,
    timeout_sec: float = 300.0,
    check_cancelled: Callable[[], None] | None = None,
) -> BaseLayerResult:
    if threads < 1:
        raise ValueError("threads must be positive")
    bin_path = binary or find_dna_coverage_binary()
    coverage_engine_identity(bin_path)
    cmd = [
        str(bin_path),
        "build-base",
        "--bam",
        str(bam_path),
        "--chrom",
        chrom,
        "--out",
        str(out_path),
        "--base-bins",
        str(base_bins),
        "--window-bp",
        str(window_bp),
        "--threads",
        str(threads),
    ]
    if index_path is not None:
        cmd.extend(["--index", str(index_path)])
    if reference_fasta is not None:
        cmd.extend(["--reference-fasta", str(reference_fasta)])

    if check_cancelled is not None:
        check_cancelled()
    deadline = time.monotonic() + timeout_sec
    with subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        creationflags=getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0),
    ) as proc:
        try:
            if os.name == "posix":
                try:
                    os.setpriority(os.PRIO_PROCESS, proc.pid, 19)
                except ProcessLookupError:
                    pass  # A short build can already have exited.
            while True:
                if check_cancelled is not None:
                    check_cancelled()
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise subprocess.TimeoutExpired(cmd, timeout_sec)
                try:
                    stdout, stderr = proc.communicate(
                        timeout=min(remaining, 0.1) if check_cancelled else remaining
                    )
                    break
                except subprocess.TimeoutExpired:
                    continue
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.communicate(timeout=1)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.communicate()
    if proc.returncode != 0:
        raise DnaCoverageError(
            "COVERAGE_BASE_LAYER_FAILED",
            f"dna-coverage build-base exited {proc.returncode}: {stderr.strip()[:500]}",
            {"stderr": stderr.strip(), "stdout": stdout.strip()},
        )
    try:
        obj = json.loads(stdout)
    except json.JSONDecodeError as exc:
        raise DnaCoverageError(
            "COVERAGE_BASE_LAYER_FAILED",
            f"dna-coverage produced invalid JSON: {stdout[:500]!r}",
        ) from exc

    result: BaseLayerResult = {
        "chrom": str(obj["chrom"]),
        "chromLength": int(obj["chromLength"]),
        "baseBins": int(obj["baseBins"]),
        "baseBinBp": int(obj["baseBinBp"]),
        "maxDepth": float(obj["maxDepth"]),
        "outPath": str(obj["outPath"]),
        "provenance": dict(obj["provenance"]),
    }
    if "alignedBaseCount" in obj and "meanDepth" in obj:
        result["alignedBaseCount"] = int(obj["alignedBaseCount"])
        result["meanDepth"] = float(obj["meanDepth"])
    return result


def use_rust_coverage() -> bool:
    return os.environ.get("DNA_COVERAGE_USE_RUST", "1").lower() not in (
        "0",
        "false",
        "no",
    )
