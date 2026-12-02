from __future__ import annotations

from pathlib import Path

import pytest

from src.services.native_helpers import (
    UnsupportedHelperPlatformError,
    helper_binary_candidates,
    helper_executable_name,
    host_helper_suffix,
    parse_schema_version_output,
)


@pytest.mark.parametrize(
    ("system", "machine", "expected"),
    [
        ("Darwin", "arm64", "aarch64-apple-darwin"),
        ("Darwin", "x86_64", "x86_64-apple-darwin"),
        ("Linux", "aarch64", "aarch64-unknown-linux-musl"),
        ("Linux", "x86_64", "x86_64-unknown-linux-musl"),
        ("Windows", "AMD64", "x86_64-pc-windows-msvc"),
        ("Windows", "ARM64", "aarch64-pc-windows-msvc"),
    ],
)
def test_host_helper_suffix_covers_all_targets(
    system: str, machine: str, expected: str
) -> None:
    assert host_helper_suffix(system, machine) == expected


def test_host_helper_suffix_rejects_unknown_platform() -> None:
    with pytest.raises(UnsupportedHelperPlatformError):
        host_helper_suffix("FreeBSD", "riscv64")


def test_helper_executable_name_appends_exe_on_windows() -> None:
    assert (
        helper_executable_name("dna-coverage", "x86_64-pc-windows-msvc")
        == "dna-coverage-x86_64-pc-windows-msvc.exe"
    )
    assert (
        helper_executable_name("dna-coverage", "aarch64-unknown-linux-musl")
        == "dna-coverage-aarch64-unknown-linux-musl"
    )


def test_helper_binary_candidates_follow_unified_search_order(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("DNA_COVERAGE_PATH", raising=False)
    monkeypatch.setenv("DNAFORGE_HELPERS_DIR", str(tmp_path / "helpers"))
    monkeypatch.setenv("WAYPOINT_DATA_DIR", str(tmp_path / "data"))
    candidates = helper_binary_candidates(
        "dna-coverage",
        env_var="DNA_COVERAGE_PATH",
        suffix="aarch64-apple-darwin",
        repo_root=tmp_path / "repo",
    )
    assert candidates == [
        tmp_path / "helpers" / "dna-coverage-aarch64-apple-darwin",
        tmp_path
        / "repo"
        / "apps"
        / "desktop"
        / "resources"
        / "helpers"
        / "dna-coverage-aarch64-apple-darwin",
        tmp_path / "repo" / "target" / "release" / "dna-coverage",
        tmp_path / "repo" / "target" / "debug" / "dna-coverage",
        tmp_path / "data" / "tools" / "aarch64-apple-darwin" / "dna-coverage",
    ]


def test_parse_schema_version_output_accepts_json_and_legacy_text() -> None:
    assert (
        parse_schema_version_output(
            '{"name":"dna-coverage","version":"0.1.0","schema_version":2}\n'
        )
        == 2
    )
    assert parse_schema_version_output("dna-coverage 0.1.0 schema 2\n") == 2
    assert parse_schema_version_output("garbage") is None
