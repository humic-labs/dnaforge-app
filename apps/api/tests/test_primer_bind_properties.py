from __future__ import annotations

from hypothesis import given, settings
from hypothesis import strategies as st

from src.tools.primer_bind import (
    BindingHit,
    _compute_three_prime_match,
    _filter_hits,
    align_primer,
    reverse_complement,
)
from src.tools.tm_calculator import calculate_tm_nn

DNA_ALPHABET = "ACGT"
IUPAC_ALPHABET = "ACGTRYSWKMBDHVN"


def _brute_force_align_primer(
    primer: str,
    sequence: str,
    max_edit_distance: int,
    circular: bool,
) -> list[BindingHit]:
    query = primer.upper()
    template = sequence.upper()
    primer_len = len(query)
    seq_len = len(template)
    if primer_len == 0 or seq_len == 0:
        return []
    if not circular and primer_len > seq_len:
        return []
    if circular and primer_len > 2 * seq_len:
        return []

    rc_query = reverse_complement(query)
    hits: list[BindingHit] = []
    seen: set[tuple[int, int, int]] = set()
    max_start = seq_len if circular else seq_len - primer_len + 1

    for strand, match_seq in ((1, query), (-1, rc_query)):
        for start in range(max_start):
            raw_mm = [
                i
                for i in range(primer_len)
                if match_seq[i] != template[(start + i) % seq_len]
            ]
            if len(raw_mm) > max_edit_distance:
                continue
            mismatches = (
                raw_mm
                if strand == 1
                else [primer_len - 1 - i for i in reversed(raw_mm)]
            )
            ed = len(mismatches)
            identity = round(1.0 - (ed / primer_len), 4)
            end = (
                ((start + primer_len - 1) % seq_len) + 1
                if circular
                else start + primer_len
            )
            key = (start, end, strand)
            if circular:
                if key in seen:
                    continue
                seen.add(key)
            three_prime = _compute_three_prime_match(mismatches, primer_len)
            effective_tm = (
                calculate_tm_nn(query[primer_len - three_prime :])
                if three_prime >= 6
                else 0.0
            )
            hits.append(
                BindingHit(
                    start=start,
                    end=end,
                    strand=strand,
                    identity=identity,
                    edit_distance=ed,
                    mismatch_positions=mismatches,
                    three_prime_match_length=three_prime,
                    effective_tm=effective_tm,
                )
            )

    hits.sort(key=lambda h: (-h.identity, h.start))
    return hits


@st.composite
def _planted_binding_case(draw: st.DrawFn) -> tuple[str, str, int, bool]:
    primer_len = draw(st.integers(min_value=6, max_value=22))
    seq_len = draw(st.integers(min_value=primer_len, max_value=52))
    primer = draw(st.text(DNA_ALPHABET, min_size=primer_len, max_size=primer_len))
    template = list(draw(st.text(DNA_ALPHABET, min_size=seq_len, max_size=seq_len)))
    circular = draw(st.booleans())
    strand = draw(st.sampled_from([1, -1]))
    max_edit = draw(st.integers(min_value=0, max_value=3))

    max_start = seq_len - 1 if circular else seq_len - primer_len
    start_choices = [0, max_start]
    if seq_len >= primer_len:
        start_choices.append(seq_len - primer_len)
    start = draw(
        st.one_of(
            st.sampled_from(start_choices),
            st.integers(min_value=0, max_value=max_start),
        )
    )

    site = list(primer if strand == 1 else reverse_complement(primer))
    mut_count = draw(st.integers(min_value=0, max_value=min(3, primer_len)))
    mut_positions = draw(
        st.lists(
            st.integers(min_value=0, max_value=primer_len - 1),
            min_size=mut_count,
            max_size=mut_count,
            unique=True,
        )
    )
    for pos in mut_positions:
        alternatives = [b for b in DNA_ALPHABET if b != site[pos]]
        site[pos] = draw(st.sampled_from(alternatives))

    for i, base in enumerate(site):
        template[(start + i) % seq_len] = base

    return primer, "".join(template), max_edit, circular


@settings(max_examples=120, deadline=None)
@given(case=_planted_binding_case())
def test_align_primer_matches_brute_force_oracle(
    case: tuple[str, str, int, bool],
) -> None:
    primer, template, max_edit, circular = case
    actual = align_primer(
        primer, template, max_edit_distance=max_edit, circular=circular
    )
    expected = _brute_force_align_primer(primer, template, max_edit, circular)

    keys = [(h.start, h.end, h.strand) for h in actual]
    assert len(keys) == len(set(keys))

    def _sig(h: BindingHit) -> tuple:
        return (
            h.start,
            h.end,
            h.strand,
            h.identity,
            h.edit_distance,
            tuple(h.mismatch_positions),
            h.three_prime_match_length,
            h.effective_tm,
        )

    assert sorted(_sig(h) for h in actual) == sorted(_sig(h) for h in expected)
    for left, right in zip(actual, actual[1:], strict=False):
        assert (-left.identity, left.start) <= (-right.identity, right.start)


@settings(max_examples=100, deadline=None)
@given(case=_planted_binding_case())
def test_align_primer_obeys_strand_duality(
    case: tuple[str, str, int, bool],
) -> None:
    primer, template, max_edit, circular = case
    seq_len = len(template)
    hits = align_primer(
        primer, template, max_edit_distance=max_edit, circular=circular
    )
    rc_hits = align_primer(
        primer,
        reverse_complement(template),
        max_edit_distance=max_edit,
        circular=circular,
    )

    def _mirror(h: BindingHit) -> tuple:
        if circular:
            new_start = (seq_len - h.end) % seq_len
            new_end = ((seq_len - h.start - 1) % seq_len) + 1
        else:
            new_start = seq_len - h.end
            new_end = seq_len - h.start
        return (
            new_start,
            new_end,
            -h.strand,
            h.identity,
            h.edit_distance,
            tuple(h.mismatch_positions),
            h.three_prime_match_length,
            h.effective_tm,
        )

    def _sig(h: BindingHit) -> tuple:
        return (
            h.start,
            h.end,
            h.strand,
            h.identity,
            h.edit_distance,
            tuple(h.mismatch_positions),
            h.three_prime_match_length,
            h.effective_tm,
        )

    assert sorted(_mirror(h) for h in hits) == sorted(_sig(h) for h in rc_hits)


@settings(max_examples=80, deadline=None)
@given(
    case=_planted_binding_case(),
    shift_raw=st.integers(min_value=1, max_value=64),
)
def test_circular_rotation_shifts_hits_equivariantly(
    case: tuple[str, str, int, bool], shift_raw: int
) -> None:
    primer, template, max_edit, _ = case
    seq_len = len(template)
    shift = shift_raw % seq_len
    rotated = template[shift:] + template[:shift]

    orig = align_primer(primer, template, max_edit_distance=max_edit, circular=True)
    rot = align_primer(primer, rotated, max_edit_distance=max_edit, circular=True)

    def _shifted(h: BindingHit) -> tuple:
        return (
            (h.start - shift) % seq_len,
            ((h.end - 1 - shift) % seq_len) + 1,
            h.strand,
            h.identity,
            h.edit_distance,
            tuple(h.mismatch_positions),
            h.three_prime_match_length,
            h.effective_tm,
        )

    def _sig(h: BindingHit) -> tuple:
        return (
            h.start,
            h.end,
            h.strand,
            h.identity,
            h.edit_distance,
            tuple(h.mismatch_positions),
            h.three_prime_match_length,
            h.effective_tm,
        )

    assert sorted(_shifted(h) for h in orig) == sorted(_sig(h) for h in rot)


@settings(max_examples=80, deadline=None)
@given(
    case=_planted_binding_case(),
    min_match=st.integers(min_value=0, max_value=22),
    min_tm=st.floats(min_value=0.0, max_value=80.0, allow_nan=False),
    max_mm=st.integers(min_value=0, max_value=4),
)
def test_edit_distance_monotonicity_and_filter_contract(
    case: tuple[str, str, int, bool],
    min_match: int,
    min_tm: float,
    max_mm: int,
) -> None:
    primer, template, max_edit, circular = case
    lo_hits = align_primer(
        primer, template, max_edit_distance=max_edit, circular=circular
    )
    hi_hits = align_primer(
        primer, template, max_edit_distance=max_edit + 1, circular=circular
    )
    lo_keys = {(h.start, h.end, h.strand) for h in lo_hits}
    hi_keys = {(h.start, h.end, h.strand) for h in hi_hits}
    assert lo_keys <= hi_keys

    filtered = _filter_hits(hi_hits, min_match, min_tm, max_mm)
    if min_match <= 0 and min_tm <= 0:
        assert filtered == hi_hits
    else:
        expected = [
            h
            for h in hi_hits
            if h.three_prime_match_length >= min_match
            and h.effective_tm >= min_tm
            and h.edit_distance <= max_mm
        ]
        assert filtered == expected


@settings(max_examples=100, deadline=None)
@given(seq=st.text(IUPAC_ALPHABET, min_size=0, max_size=60))
def test_reverse_complement_is_an_involution_on_iupac_dna(seq: str) -> None:
    rc = reverse_complement(seq)
    assert len(rc) == len(seq)
    assert reverse_complement(rc) == seq
