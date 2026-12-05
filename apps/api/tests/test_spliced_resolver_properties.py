from __future__ import annotations

import math

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from src.services.spliced_resolver import (
    BpInterval,
    GenomeFeature,
    ResolvedTranscript,
    _collapse_overlapping_cds,
    _interval_coverage_ratio,
    _interval_length,
    _interval_span,
    _merge_intervals,
    resolve_transcripts,
    synthesize_transcript,
)


def _bases(intervals: list[BpInterval]) -> set[int]:
    out: set[int] = set()
    for iv in intervals:
        if iv.end >= iv.start:
            out.update(range(iv.start, iv.end + 1))
    return out


_bp_interval = st.tuples(
    st.integers(min_value=1, max_value=60),
    st.integers(min_value=0, max_value=25),
).map(lambda pair: BpInterval(pair[0], pair[0] + pair[1]))


@settings(max_examples=150, deadline=None)
@given(
    query=st.lists(_bp_interval, min_size=0, max_size=8),
    cover=st.lists(_bp_interval, min_size=0, max_size=8),
)
def test_inclusive_interval_operations_match_discrete_base_set_oracle(
    query: list[BpInterval],
    cover: list[BpInterval],
) -> None:
    merged = _merge_intervals(query)
    q_bases = _bases(query)
    c_bases = _bases(cover)

    assert _bases(merged) == q_bases
    for left, right in zip(merged, merged[1:], strict=False):
        assert left.start <= left.end
        assert left.end + 1 < right.start

    assert _interval_length(query) == len(q_bases)

    expected_span = (
        float("inf") if not q_bases else float(max(q_bases) - min(q_bases) + 1)
    )
    actual_span = _interval_span(query)
    if math.isinf(expected_span):
        assert math.isinf(actual_span)
    else:
        assert actual_span == expected_span

    expected_ratio = 0.0 if not q_bases else len(q_bases & c_bases) / len(q_bases)
    assert _interval_coverage_ratio(query, cover) == pytest.approx(expected_ratio)


@settings(max_examples=150, deadline=None)
@given(
    intervals=st.lists(_bp_interval, min_size=0, max_size=10),
)
def test_collapse_overlapping_cds_is_strictly_disjoint_and_keeps_longer_on_touch(
    intervals: list[BpInterval],
) -> None:
    sorted_cds = sorted(intervals, key=lambda iv: (iv.start, iv.end))
    collapsed = _collapse_overlapping_cds(sorted_cds)

    for left, right in zip(collapsed, collapsed[1:], strict=False):
        assert left.end < right.start

    input_pairs = {(iv.start, iv.end) for iv in sorted_cds}
    for iv in collapsed:
        assert (iv.start, iv.end) in input_pairs


@settings(max_examples=120, deadline=None)
@given(
    start1=st.integers(min_value=1, max_value=60),
    len1=st.integers(min_value=0, max_value=30),
    len2=st.integers(min_value=0, max_value=30),
)
def test_collapse_overlapping_cds_single_base_touch_picks_strictly_longer(
    start1: int, len1: int, len2: int
) -> None:
    end1 = start1 + len1
    first = BpInterval(start1, end1)
    second = BpInterval(end1, end1 + len2)
    collapsed = _collapse_overlapping_cds([first, second])
    assert len(collapsed) == 1
    expected = second if (len2 + 1) > (len1 + 1) else first
    assert (collapsed[0].start, collapsed[0].end) == (expected.start, expected.end)


@settings(max_examples=150, deadline=None)
@given(
    exons=st.lists(_bp_interval, min_size=1, max_size=8),
    cds=st.lists(_bp_interval, min_size=0, max_size=8),
    strand=st.sampled_from(["+", "-", "."]),
)
def test_synthesize_transcript_bbox_clipping_and_cds_invariants(
    exons: list[BpInterval],
    cds: list[BpInterval],
    strand: str,
) -> None:
    tx = synthesize_transcript(
        transcript_id="tx-1",
        chrom="chr1",
        source="test",
        type="mRNA",
        strand=strand,
        exon_parts=exons,
        cds_parts=cds,
        cds_translations=["MPEPTIDE"],
    )

    assert tx.start == min(e.start for e in exons) - 1
    assert tx.end == max(e.end for e in exons)
    assert tx.strand == strand

    exon_pairs = [(e.start, e.end) for e in tx.exons]
    assert exon_pairs == sorted(set(exon_pairs))

    assert _bases(tx.cds) <= _bases(tx.exons)
    for left, right in zip(tx.cds, tx.cds[1:], strict=False):
        assert left.end < right.start

    if not tx.cds:
        assert tx.translation is None
    else:
        assert tx.translation == "MPEPTIDE"


@settings(max_examples=100, deadline=None)
@given(
    exons=st.lists(_bp_interval, min_size=1, max_size=5),
    strand=st.sampled_from(["+", "-"]),
)
def test_resolve_transcripts_recovers_bare_1bp_cds_inside_any_exon(
    exons: list[BpInterval],
    strand: str,
) -> None:
    exon_bases = sorted(_bases(exons))
    point_1based = exon_bases[len(exon_bases) // 2]
    tx_start0 = min(e.start for e in exons) - 1
    tx_end = max(e.end for e in exons)

    features = [
        GenomeFeature(
            type="mRNA",
            start=tx_start0,
            end=tx_end,
            strand=strand,
            attributes={"ID": ["tx-1"], "gene": ["G1"]},
        ),
        *[
            GenomeFeature(
                type="exon",
                start=e.start - 1,
                end=e.end,
                strand=strand,
                attributes={"Parent": ["tx-1"]},
            )
            for e in exons
        ],
        GenomeFeature(
            type="CDS",
            start=point_1based - 1,
            end=point_1based,
            strand=strand,
            attributes={"ID": ["cds-1"], "gene": ["G1"]},
        ),
    ]

    out = resolve_transcripts(features)
    transcripts = [f for f in out if isinstance(f, ResolvedTranscript)]
    assert len(transcripts) == 1
    tx = transcripts[0]
    assert tx.start == tx_start0
    assert tx.end == tx_end
    assert [(c.start, c.end) for c in tx.cds] == [(point_1based, point_1based)]
    assert [f for f in out if getattr(f, "type", None) in ("exon", "CDS")] == []
