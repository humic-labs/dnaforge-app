"""Deterministic-synthetic Python fixture for the language-aware code viewer.

exercises the CodeMirror Python grammar (keywords, decorators,
type hints, f-strings, docstrings, comments). Not lab-derived; safe to ship.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class Codon:
    """A single codon and the amino acid it encodes."""

    triplet: str
    amino_acid: str


def translate(sequence: str, table: dict[str, str]) -> str:
    # Walk the sequence in non-overlapping triplets.
    residues: list[str] = []
    for i in range(0, len(sequence) - 2, 3):
        codon = sequence[i : i + 3].upper()
        residues.append(table.get(codon, "X"))
    return "".join(residues)


if __name__ == "__main__":
    standard = {"ATG": "M", "TTT": "F", "TAA": "*"}
    print(f"protein = {translate('ATGTTTTAA', standard)!r}")
