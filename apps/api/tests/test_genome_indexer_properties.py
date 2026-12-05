from __future__ import annotations

import gzip
import string
from pathlib import Path

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from src.services.genome_indexer import (
    NameValidationError,
    WorkspaceContainmentError,
    _resolve_inside,
    _validate_name,
    index_genome,
    is_index_stale,
)

_FIRST_SAFE = set(string.ascii_letters + string.digits)
_BODY_SAFE = _FIRST_SAFE | {".", "_", "-"}


def _is_expected_safe_name(name: str) -> bool:
    return bool(name) and name[0] in _FIRST_SAFE and all(ch in _BODY_SAFE for ch in name)


_name_strategy = st.one_of(
    st.text(
        alphabet=string.ascii_letters + string.digits + "._-/\n\r\t \\$` ;",
        min_size=0,
        max_size=24,
    ),
    st.from_regex(r"[A-Za-z0-9][A-Za-z0-9._-]{0,16}", fullmatch=True).flatmap(
        lambda valid: st.sampled_from(["", "\n", "\r\n", "\r", "/x", " "]).map(
            lambda suffix: valid + suffix
        )
    ),
)


@settings(max_examples=200, deadline=None)
@given(name=_name_strategy)
def test_validate_name_matches_strict_grammar_without_trailing_newline_bypass(
    name: str,
) -> None:
    if _is_expected_safe_name(name):
        assert _validate_name(name) == name
    else:
        with pytest.raises(NameValidationError):
            _validate_name(name)


@settings(max_examples=80, deadline=None)
@given(
    segments=st.lists(
        st.from_regex(r"[a-z]{1,6}", fullmatch=True), min_size=0, max_size=3
    ),
    extra_dotdot=st.integers(min_value=0, max_value=3),
)
def test_index_genome_rejects_workspace_root_and_external_outputs_without_leaking_staging(
    tmp_path_factory: pytest.TempPathFactory,
    segments: list[str],
    extra_dotdot: int,
) -> None:
    parent: Path = tmp_path_factory.mktemp("ws_contain")
    ws = parent / "workspace"
    ws.mkdir()
    src = ws / "source.gb"
    src.write_text("LOCUS test 4 bp DNA linear UNA 01-JAN-2000\nORIGIN\n1 acgt\n//\n")

    candidate = ws
    for seg in segments:
        candidate = candidate / seg
    for _ in range(len(segments) + extra_dotdot):
        candidate = candidate / ".."

    before = set(parent.iterdir())
    with pytest.raises(WorkspaceContainmentError):
        index_genome(
            input_path=src,
            output_dir=candidate,
            name="chr1",
            workspace_root=ws,
        )
    assert set(parent.iterdir()) == before


@settings(max_examples=100, deadline=None)
@given(
    sub_parts=st.lists(
        st.from_regex(r"[a-z0-9]{1,6}", fullmatch=True), min_size=1, max_size=4
    ),
    escape=st.booleans(),
)
def test_resolve_inside_enforces_workspace_boundary(
    tmp_path_factory: pytest.TempPathFactory,
    sub_parts: list[str],
    escape: bool,
) -> None:
    root: Path = tmp_path_factory.mktemp("resolve_inside").resolve()
    ws = root / "ws"
    ws.mkdir()

    if escape:
        target = ws / ".." / Path(*sub_parts)
        with pytest.raises(WorkspaceContainmentError):
            _resolve_inside(target, ws, must_exist=False)
    else:
        target = ws.joinpath(*sub_parts)
        resolved = _resolve_inside(target, ws, must_exist=False)
        assert resolved.is_relative_to(ws)


@settings(max_examples=100, deadline=None)
@given(
    cached_schema=st.one_of(
        st.none(),
        st.integers(min_value=0, max_value=10),
        st.sampled_from(["bad", "", "1.5"]),
    ),
    current_schema=st.integers(min_value=1, max_value=10),
)
def test_is_index_stale_matches_schema_ordering(
    tmp_path_factory: pytest.TempPathFactory,
    cached_schema: int | str | None,
    current_schema: int,
) -> None:
    directory: Path = tmp_path_factory.mktemp("schema_pragma")
    gff_gz = directory / "test.gff3.gz"
    lines = ["##gff-version 3\n"]
    if cached_schema is not None:
        lines.append(f"##dna-indexer-schema {cached_schema}\n")
    lines.append("chr1\tDNAForge\tgene\t1\t10\t.\t+\t.\tID=g1\n")
    with gzip.open(gff_gz, "wt", encoding="utf-8") as handle:
        handle.writelines(lines)

    expected_stale = not isinstance(cached_schema, int) or cached_schema < current_schema
    assert is_index_stale(gff_gz, current_schema) is expected_stale
