from __future__ import annotations

import asyncio
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

import src.tools.alignment as alignment_mod
from src.tools.alignment import (
    AlignmentAlgorithm,
    CacheDeleteRequest,
    PairwiseAlignmentRequest,
    _execute_pairwise_alignment,
    _find_column_for_position,
    analyze_alignment,
    canonicalize_complete_circular_alignment,
    compute_checksum,
    delete_cache_entry,
    trim_circular_alignment,
)

DNA_BASES = "ACGT"
ALIGN_CHARS = "ACGTN-"


@settings(max_examples=150, deadline=None)
@given(
    left=st.text(alphabet="abc01:\0\n", min_size=1, max_size=12),
    mid=st.text(alphabet="abc01:\0\n", min_size=1, max_size=12),
    right=st.text(alphabet="abc01:\0\n", min_size=1, max_size=12),
)
def test_compute_checksum_is_boundary_injective(
    left: str, mid: str, right: str
) -> None:
    h1 = compute_checksum(left + mid, right)
    h2 = compute_checksum(left, mid + right)
    assert len(h1) == 64
    assert all(ch in "0123456789abcdef" for ch in h1)
    assert h1 == compute_checksum(left + mid, right)
    assert h1 != h2


@settings(max_examples=120, deadline=None)
@given(
    columns=st.lists(
        st.tuples(st.sampled_from(ALIGN_CHARS), st.sampled_from(ALIGN_CHARS)).filter(
            lambda pair: pair != ("-", "-")
        ),
        min_size=1,
        max_size=60,
    )
)
def test_analyze_alignment_statistics_and_column_lookup_invariants(
    columns: list[tuple[str, str]],
) -> None:
    aligned_query = "".join(q for q, _ in columns)
    aligned_ref = "".join(r for _, r in columns)
    result = analyze_alignment(aligned_query, aligned_ref)

    matches = result["matches"]
    mismatches = result["mismatches"]
    gaps = result["gaps"]
    total = matches + mismatches + gaps
    assert matches >= 0 and mismatches >= 0 and gaps >= 0
    if total == 0:
        assert result["identity"] == 0
    else:
        assert 0.0 <= result["identity"] <= 100.0
        assert result["identity"] == pytest.approx(matches / total * 100)

    ungapped_ref_len = len(aligned_ref.replace("-", ""))
    for mut in result["mutations"]:
        assert mut.length >= 1
        assert 1 <= mut.position <= ungapped_ref_len + 1
        if mut.type in ("substitution", "deletion"):
            col = _find_column_for_position(mut.position, aligned_ref)
            assert 0 <= col < len(aligned_ref)
            assert aligned_ref[col] != "-"
            ref_count = sum(1 for c in aligned_ref[: col + 1] if c != "-")
            assert ref_count == mut.position


@settings(max_examples=60, deadline=None)
@given(
    ref_len=st.integers(min_value=40, max_value=120),
    offset=st.integers(min_value=1, max_value=119),
    local_len=st.integers(min_value=15, max_value=39),
    sub_local_idx=st.integers(min_value=2, max_value=12),
    data=st.data(),
)
def test_circular_partial_alignment_registers_local_columns_with_plasmid_positions(
    ref_len: int,
    offset: int,
    local_len: int,
    sub_local_idx: int,
    data: st.DataObject,
) -> None:
    circular_offset = offset % ref_len
    if circular_offset == 0:
        circular_offset = 1
    span = min(local_len, ref_len - 1)
    mut_idx = min(sub_local_idx, span - 3)
    if mut_idx < 1:
        mut_idx = 1

    reference = data.draw(st.text(DNA_BASES, min_size=ref_len, max_size=ref_len))
    doubled = reference + reference
    local_ref = doubled[circular_offset : circular_offset + span]
    alt_base = next(b for b in DNA_BASES if b != local_ref[mut_idx])
    local_query = local_ref[:mut_idx] + alt_base + local_ref[mut_idx + 1 :]
    full_query = (
        "-" * circular_offset
        + local_query
        + "-" * (2 * ref_len - circular_offset - span)
    )
    mock_output = f">reference\n{doubled}\n>query\n{full_query}\n"

    with patch("src.tools.alignment.run_mafft", new_callable=AsyncMock) as mock_run:
        mock_run.return_value = (mock_output, "")
        result = asyncio.run(
            _execute_pairwise_alignment(
                PairwiseAlignmentRequest(
                    query=local_query,
                    reference=reference,
                    is_circular=True,
                    use_cache=False,
                )
            )
        )

    expected_plasmid_pos = ((mut_idx + circular_offset) % ref_len) + 1
    assert result.circular_offset == circular_offset
    assert len(result.mutations) == 1
    assert result.mutations[0].type == "substitution"
    assert result.mutations[0].position == expected_plasmid_pos

    point_muts = result.analysis["point_mutations"]
    assert len(point_muts) == 1
    assert point_muts[0]["position"] == expected_plasmid_pos
    assert point_muts[0]["column"] == mut_idx
    assert result.aligned_reference[point_muts[0]["column"]] == local_ref[mut_idx]


@settings(max_examples=40, deadline=None)
@given(
    query=st.text(DNA_BASES, min_size=10, max_size=24),
    reference=st.text(DNA_BASES, min_size=10, max_size=24),
    algorithm=st.sampled_from(list(AlignmentAlgorithm)),
    is_circular=st.booleans(),
    prefix_ws=st.sampled_from(["", "  ", "\n\t"]),
    suffix_ws=st.sampled_from(["", " ", "\r\n"]),
)
def test_pairwise_cache_write_hit_and_delete_round_trip(
    tmp_path_factory: pytest.TempPathFactory,
    query: str,
    reference: str,
    algorithm: AlignmentAlgorithm,
    is_circular: bool,
    prefix_ws: str,
    suffix_ws: str,
) -> None:
    cache_dir: Path = tmp_path_factory.mktemp("align_cache_prop")
    orig_cache_dir = alignment_mod.CACHE_DIR
    alignment_mod.CACHE_DIR = cache_dir
    try:
        effective_ref = reference + reference if is_circular else reference
        aligned_q = query.ljust(len(effective_ref), "-")[: len(effective_ref)]
        aligned_r = effective_ref.ljust(len(aligned_q), "-")
        mock_out = f">reference\n{aligned_r}\n>query\n{aligned_q}\n"
        req = PairwiseAlignmentRequest(
            query=query,
            reference=reference,
            algorithm=algorithm,
            is_circular=is_circular,
            use_cache=True,
        )
        with patch("src.tools.alignment.run_mafft", new_callable=AsyncMock) as mock_run:
            mock_run.return_value = (mock_out, "")
            first = asyncio.run(_execute_pairwise_alignment(req))
            assert first.cached is False
            calls_after_first = mock_run.call_count
            assert calls_after_first >= 1

            second = asyncio.run(_execute_pairwise_alignment(req))
            assert second.cached is True
            assert mock_run.call_count == calls_after_first

            deleted = asyncio.run(
                delete_cache_entry(
                    CacheDeleteRequest(
                        query=f"{prefix_ws}{query.lower()}{suffix_ws}",
                        reference=f"{prefix_ws}{reference.lower()}{suffix_ws}",
                        algorithm=algorithm,
                        is_circular=is_circular,
                    )
                )
            )
            assert deleted["deleted"] is True

            third = asyncio.run(_execute_pairwise_alignment(req))
            assert third.cached is False
            assert mock_run.call_count == calls_after_first * 2
    finally:
        alignment_mod.CACHE_DIR = orig_cache_dir


@settings(max_examples=80, deadline=None)
@given(
    reference=st.text(DNA_BASES, min_size=10, max_size=50),
    offset_raw=st.integers(min_value=0, max_value=100),
)
def test_circular_trim_and_canonicalize_restore_origin(
    reference: str, offset_raw: int
) -> None:
    ref_len = len(reference)
    offset = offset_raw % ref_len
    doubled = reference + reference
    rotated = reference[offset:] + reference[:offset]
    full_query = "-" * offset + rotated + "-" * (ref_len - offset)

    trimmed_q, trimmed_r, detected_offset = trim_circular_alignment(
        full_query, doubled, ref_len
    )
    assert detected_offset == offset
    assert trimmed_q == rotated
    assert trimmed_r == rotated

    canon_q, canon_r, canon_offset = canonicalize_complete_circular_alignment(
        trimmed_q, trimmed_r, detected_offset, ref_len
    )
    assert canon_offset == 0
    assert canon_r == reference
    assert canon_q == reference
