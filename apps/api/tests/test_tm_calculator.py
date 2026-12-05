"""Tests for SantaLucia nearest-neighbor Tm calculator.

Cross-validates against the TypeScript implementation's known outputs.
Both implementations must produce identical results for the same inputs.
"""

import pytest

from src.tools.tm_calculator import (
    calculate_gc_content,
    calculate_tm_nn,
)


class TestCalculateTmNN:
    """Test nearest-neighbor Tm calculation."""

    def test_20bp_50_percent_gc(self):
        """Standard 20bp primer at 50% GC — matches JS implementation."""
        tm = calculate_tm_nn("ATCGATCGATCGATCGATCG")
        assert tm == pytest.approx(53.9, abs=0.1)

    def test_m13_forward(self):
        """M13 forward primer — well-known Tm."""
        tm = calculate_tm_nn("GTAAAACGACGGCCAGT")
        assert 48.0 < tm < 56.0

    def test_short_sequence_uses_wallace(self):
        """Sequences < 6bp use Wallace rule."""
        tm = calculate_tm_nn("ATCG")
        assert tm == 12.0

    def test_cross_validate_js_values(self):
        """Cross-validate specific sequences against JS implementation outputs.

        These values were computed by running the JS calculateTmNN with default
        params (250nM primer, 50mM Na+). The Python implementation must match.
        """
        test_cases = [
            ("ATCGATCGATCGATCGATCG", 53.9),
            ("GCTAGCTAGCTAGCTAGCTA", 51.9),
        ]
        for seq, expected_tm in test_cases:
            tm = calculate_tm_nn(seq)
            assert tm == pytest.approx(
                expected_tm, abs=0.1
            ), f"Tm mismatch for {seq}: expected {expected_tm}, got {tm}"


class TestGCContent:
    """Test GC content calculation."""

    def test_empty(self):
        assert calculate_gc_content("") == 0.0
