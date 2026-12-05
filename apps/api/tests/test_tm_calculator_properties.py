from __future__ import annotations

import math

from hypothesis import given, settings
from hypothesis import strategies as st

from src.tools.primer_bind import reverse_complement
from src.tools.tm_calculator import (
    calculate_gc_content,
    calculate_tm_nn,
    calculate_tm_wallace,
)

DNA_ALPHABET = "ACGT"


@settings(max_examples=150, deadline=None)
@given(
    seq=st.text(DNA_ALPHABET, min_size=1, max_size=50),
    primer_conc_nm=st.floats(min_value=10.0, max_value=5000.0, allow_nan=False),
    na_conc_mm=st.floats(min_value=5.0, max_value=500.0, allow_nan=False),
)
def test_tm_and_gc_are_symmetric_under_reverse_complement(
    seq: str, primer_conc_nm: float, na_conc_mm: float
) -> None:
    rc = reverse_complement(seq)
    tm_fwd = calculate_tm_nn(seq, primer_conc_nm=primer_conc_nm, na_conc_mm=na_conc_mm)
    tm_rc = calculate_tm_nn(rc, primer_conc_nm=primer_conc_nm, na_conc_mm=na_conc_mm)
    assert math.isfinite(tm_fwd)
    assert tm_fwd == tm_rc
    assert calculate_tm_wallace(seq) == calculate_tm_wallace(rc)
    assert calculate_gc_content(seq) == calculate_gc_content(rc)


@settings(max_examples=120, deadline=None)
@given(
    seq=st.text(DNA_ALPHABET, min_size=6, max_size=45),
    na_lo=st.floats(min_value=5.0, max_value=300.0, allow_nan=False),
    na_delta=st.floats(min_value=0.0, max_value=400.0, allow_nan=False),
    conc_lo=st.floats(min_value=10.0, max_value=2000.0, allow_nan=False),
    conc_delta=st.floats(min_value=0.0, max_value=5000.0, allow_nan=False),
)
def test_tm_nn_is_monotonic_in_salt_and_primer_concentration(
    seq: str,
    na_lo: float,
    na_delta: float,
    conc_lo: float,
    conc_delta: float,
) -> None:
    tm_base = calculate_tm_nn(seq, primer_conc_nm=conc_lo, na_conc_mm=na_lo)
    tm_more_salt = calculate_tm_nn(
        seq, primer_conc_nm=conc_lo, na_conc_mm=na_lo + na_delta
    )
    tm_more_conc = calculate_tm_nn(
        seq, primer_conc_nm=conc_lo + conc_delta, na_conc_mm=na_lo
    )
    assert tm_more_salt >= tm_base
    assert tm_more_conc >= tm_base


@settings(max_examples=100, deadline=None)
@given(
    half_len=st.integers(min_value=3, max_value=20),
    motif=st.sampled_from(["GC", "AT", "ACGT", "GGCC"]),
    repeats=st.integers(min_value=3, max_value=10),
)
def test_tm_nn_respects_gc_and_repeat_length_monotonicity(
    half_len: int, motif: str, repeats: int
) -> None:
    all_gc = "GC" * half_len
    all_at = "AT" * half_len
    assert calculate_tm_nn(all_gc) > calculate_tm_nn(all_at)

    shorter = motif * repeats
    longer = motif * (repeats + 1)
    assert calculate_tm_nn(longer) >= calculate_tm_nn(shorter)


@settings(max_examples=120, deadline=None)
@given(
    seq=st.text(DNA_ALPHABET, min_size=1, max_size=40),
    noise=st.text(" \t\nN123-", min_size=0, max_size=10),
    idx=st.integers(min_value=0, max_value=39),
)
def test_wallace_and_gc_invariants_and_non_atgc_stripping(
    seq: str, noise: str, idx: int
) -> None:
    gc = calculate_gc_content(seq)
    assert 0.0 <= gc <= 100.0
    mixed = (noise[: len(noise) // 2] + seq.lower() + noise[len(noise) // 2 :])
    assert calculate_gc_content(mixed) == gc
    assert calculate_tm_nn(mixed) == calculate_tm_nn(seq)

    if len(seq) < 6:
        assert calculate_tm_nn(seq) == calculate_tm_wallace(seq)

    pos = idx % len(seq)
    if seq[pos] in ("A", "T"):
        mutated = seq[:pos] + "G" + seq[pos + 1 :]
        assert calculate_tm_wallace(mutated) == calculate_tm_wallace(seq) + 2.0
        assert calculate_gc_content(mutated) >= gc
