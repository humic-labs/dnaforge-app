"""Tests for primer binding alignment accuracy.

Uses a synthetic 200bp test sequence with designed primers that have
specific mismatch patterns. Validates that edlib returns correct
binding positions and that 3' analysis is accurate.

Test sequence (200bp):
  Positions 0-19:   ATGCGATCGATCGATCGATC  (forward primer binding site)
  Positions 50-69:  GCTAGCTAGCTAGCTAGCTA  (reverse primer binding site)
  Positions 100-119: ATGCGATCGATCGATCGATC  (duplicate forward site)
  Rest: random fill

Primers:
  P1: Perfect match at 0-19 (forward)
  P2: 1 mismatch at 5' end (position 0)
  P3: 1 mismatch at 3' end (position 19)
  P4: 2 mismatches at 5' end (positions 0,1)
  P5: 2 mismatches in middle (positions 9,10)
  P6: Perfect reverse complement match at 50-69
"""

from src.tools.primer_bind import (
    _compute_three_prime_match,
    align_primer,
    reverse_complement,
)
from src.tools.tm_calculator import calculate_tm_nn

TEST_SEQUENCE = (
    "ATGCGATCGATCGATCGATC"
    "AAAAAAAAAAAAAAAAAAAA"
    "TTTTTTTTTTTTTTTTTTTT"
    "GCTAGCTAGCTAGCTAGCTA"
    "CCCCCCCCCCCCCCCCCCCC"
    "ATGCGATCGATCGATCGATC"
    "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
)
TEST_SEQUENCE = TEST_SEQUENCE[:200].ljust(200, "A")

FORWARD_SITE = "ATGCGATCGATCGATCGATC"

PRIMER_PERFECT = FORWARD_SITE

PRIMER_1MM_5PRIME = "TTGCGATCGATCGATCGATC"

PRIMER_1MM_3PRIME = "ATGCGATCGATCGATCGATA"

PRIMER_2MM_5PRIME = "TTCCGATCGATCGATCGATC"

PRIMER_2MM_MIDDLE = "ATGCGATCGTTCGATCGATC"
PRIMER_2MM_MIDDLE = "ATGCGATCGTACGATCGATC"


class TestAlignPrimerPositions:
    """Test that alignment positions are correct."""

    def test_perfect_match_position(self):
        """Perfect 20bp primer should match at exact positions."""
        hits = align_primer(PRIMER_PERFECT, TEST_SEQUENCE, max_edit_distance=3)

        forward_hits = [h for h in hits if h.strand == 1]
        positions = sorted((h.start, h.end) for h in forward_hits)

        assert (0, 20) in positions, f"Expected hit at 0-20, got {positions}"
        assert (100, 120) in positions, f"Expected hit at 100-120, got {positions}"

    def test_perfect_match_zero_mismatches(self):
        """Perfect match should report 0 mismatches."""
        hits = align_primer(PRIMER_PERFECT, TEST_SEQUENCE, max_edit_distance=3)
        fwd = [h for h in hits if h.strand == 1 and h.start == 0]

        assert len(fwd) >= 1
        assert fwd[0].edit_distance == 0
        assert fwd[0].mismatch_positions == []
        assert fwd[0].three_prime_match_length == 20

    def test_1mm_5prime_position_correct(self):
        """1 mismatch at 5' end should still bind at correct position."""
        hits = align_primer(PRIMER_1MM_5PRIME, TEST_SEQUENCE, max_edit_distance=3)
        fwd = [h for h in hits if h.strand == 1]

        positions = [(h.start, h.end) for h in fwd]
        assert any(
            s == 0 and e == 20 for s, e in positions
        ), f"1mm 5' primer should bind at 0-20, got {positions}"

    def test_1mm_5prime_3prime_match_full(self):
        """1 mismatch at 5' end: 3' match should be 19nt (all but first base)."""
        hits = align_primer(PRIMER_1MM_5PRIME, TEST_SEQUENCE, max_edit_distance=3)
        hit = next(h for h in hits if h.strand == 1 and h.start == 0)

        assert hit.three_prime_match_length == 19
        assert 0 in hit.mismatch_positions

    def test_1mm_3prime_short_match(self):
        """1 mismatch at 3' end: 3' match should be 0nt (mismatch at very end)."""
        hits = align_primer(PRIMER_1MM_3PRIME, TEST_SEQUENCE, max_edit_distance=3)
        hit = next(h for h in hits if h.strand == 1 and h.start == 0)

        assert hit.three_prime_match_length == 0
        assert 19 in hit.mismatch_positions

    def test_2mm_5prime_position_correct(self):
        """2 mismatches at 5' end should still bind at correct position."""
        hits = align_primer(PRIMER_2MM_5PRIME, TEST_SEQUENCE, max_edit_distance=3)
        fwd = [h for h in hits if h.strand == 1]

        positions = [(h.start, h.end) for h in fwd]
        assert any(
            s == 0 and e == 20 for s, e in positions
        ), f"2mm 5' primer should bind at 0-20, got {positions}"

    def test_2mm_5prime_3prime_match(self):
        """2 mismatches at 5' end (pos 0,2): 3' match should be 17nt (pos 3-19)."""
        hits = align_primer(PRIMER_2MM_5PRIME, TEST_SEQUENCE, max_edit_distance=3)
        hit = next(h for h in hits if h.strand == 1 and h.start == 0)

        assert hit.three_prime_match_length == 17
        assert hit.edit_distance == 2

    def test_2mm_middle_position_correct(self):
        """2 mismatches in middle: position should still be exact."""
        hits = align_primer(PRIMER_2MM_MIDDLE, TEST_SEQUENCE, max_edit_distance=3)
        fwd = [h for h in hits if h.strand == 1]

        positions = [(h.start, h.end) for h in fwd]
        assert any(
            s == 0 and e == 20 for s, e in positions
        ), f"2mm middle primer should bind at 0-20, got {positions}"

    def test_2mm_middle_3prime_match(self):
        """2 mismatches in middle: 3' match should be 10nt (positions 10-19 match)."""
        hits = align_primer(PRIMER_2MM_MIDDLE, TEST_SEQUENCE, max_edit_distance=3)
        hit = next(h for h in hits if h.strand == 1 and h.start == 0)

        assert hit.three_prime_match_length == 9
        assert 9 in hit.mismatch_positions
        assert 10 in hit.mismatch_positions


class TestComputeThreePrimeMatch:
    """Test 3' contiguous match calculation."""

    def test_perfect_match(self):
        assert _compute_three_prime_match([], 20) == 20

    def test_mismatch_at_5prime(self):
        assert _compute_three_prime_match([0], 20) == 19

    def test_mismatch_at_3prime(self):
        assert _compute_three_prime_match([19], 20) == 0

    def test_mismatch_in_middle(self):
        assert _compute_three_prime_match([10], 20) == 9

    def test_two_mismatches_at_5prime(self):
        assert _compute_three_prime_match([0, 1], 20) == 18

    def test_two_mismatches_middle(self):
        assert _compute_three_prime_match([9, 10], 20) == 9


class TestReverseStrandAndCircularPrimerBind:
    def test_reverse_strand_5prime_indexed_mismatches_3prime_match_and_effective_tm(
        self,
    ):
        asymmetric_primer = "ATATATATATGCGCGCGCGC"
        rc_perfect = reverse_complement(asymmetric_primer)
        flank = "T" * 20

        mm_5prime = "G" + asymmetric_primer[1:]
        template_5prime = flank + rc_perfect + flank
        hits_5prime = align_primer(mm_5prime, template_5prime, max_edit_distance=2)
        rev_5prime = next(h for h in hits_5prime if h.strand == -1 and h.start == 20)
        assert rev_5prime.mismatch_positions == [0]
        assert rev_5prime.three_prime_match_length == 19
        assert rev_5prime.effective_tm == calculate_tm_nn(mm_5prime[1:])

        mm_3prime = asymmetric_primer[:-1] + "A"
        hits_3prime = align_primer(mm_3prime, template_5prime, max_edit_distance=2)
        rev_3prime = next(h for h in hits_3prime if h.strand == -1 and h.start == 20)
        assert rev_3prime.mismatch_positions == [19]
        assert rev_3prime.three_prime_match_length == 0
        assert rev_3prime.effective_tm == 0.0

        mm_pos4 = asymmetric_primer[:4] + "C" + asymmetric_primer[5:]
        hits_pos4 = align_primer(mm_pos4, template_5prime, max_edit_distance=2)
        rev_pos4 = next(h for h in hits_pos4 if h.strand == -1 and h.start == 20)
        assert rev_pos4.mismatch_positions == [4]
        assert rev_pos4.three_prime_match_length == 15
        assert rev_pos4.effective_tm == calculate_tm_nn(mm_pos4[5:])
        assert rev_pos4.effective_tm != calculate_tm_nn(mm_pos4[:4])

    def test_strand_duality_symmetry_forward_vs_reverse_complement_template(self):
        primer = "AATTCCGGATCGTAGCTACG"
        mutated_site = list(primer)
        mutated_site[2] = "G"
        mutated_site[6] = "A"
        site_str = "".join(mutated_site)
        template = "CCCCCCCCCC" + reverse_complement(site_str) + "TTTTTTTTTT"
        rc_template = reverse_complement(template)

        rev_hits = [
            h
            for h in align_primer(primer, template, max_edit_distance=3)
            if h.strand == -1
        ]
        fwd_hits = [
            h
            for h in align_primer(primer, rc_template, max_edit_distance=3)
            if h.strand == 1
        ]

        assert len(rev_hits) == 1
        assert len(fwd_hits) == 1
        rev_hit = rev_hits[0]
        fwd_hit = fwd_hits[0]
        assert rev_hit.mismatch_positions == fwd_hit.mismatch_positions == [2, 6]
        assert (
            rev_hit.three_prime_match_length
            == fwd_hit.three_prime_match_length
            == 13
        )
        assert rev_hit.effective_tm == fwd_hit.effective_tm
        assert rev_hit.edit_distance == fwd_hit.edit_distance == 2
        assert rev_hit.identity == fwd_hit.identity
        assert fwd_hit.start == len(template) - rev_hit.end
        assert fwd_hit.end == len(template) - rev_hit.start

    def test_circular_flush_at_end_emits_single_hit_for_both_strands(self):
        primer = "ATGCTAGCTAGTCGATCGAT"
        fwd_template = "A" * 30 + primer
        assert len(fwd_template) == 50
        fwd_hits = align_primer(
            primer, fwd_template, max_edit_distance=0, circular=True
        )
        assert [(h.start, h.end, h.strand) for h in fwd_hits] == [(30, 50, 1)]

        rev_template = "A" * 30 + reverse_complement(primer)
        assert len(rev_template) == 50
        rev_hits = align_primer(
            primer, rev_template, max_edit_distance=0, circular=True
        )
        assert [(h.start, h.end, h.strand) for h in rev_hits] == [(30, 50, -1)]

        spanning_template = primer[10:] + "C" * 30 + primer[:10]
        spanning_hits = align_primer(
            primer, spanning_template, max_edit_distance=0, circular=True
        )
        assert [(h.start, h.end, h.strand) for h in spanning_hits] == [(40, 10, 1)]
