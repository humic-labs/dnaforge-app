import json
from pathlib import Path

import pytest
from Bio import SeqIO

from src.tools.alignment import PairwiseAlignmentRequest, _execute_pairwise_alignment


FIXTURES = Path(__file__).resolve().parents[3] / "test-fixtures/alignments/sanger-frameshifts"
MANIFEST = json.loads((FIXTURES / "manifest.json").read_text())
OBSERVATIONS = json.loads((FIXTURES / "observations.json").read_text())
REFERENCE = str(SeqIO.read(FIXTURES / MANIFEST["reference"]["file"], "genbank").seq)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("read", "expected"),
    [
        pytest.param(read, case["expected"], id=read["file"])
        for case in MANIFEST["cases"]
        for read in case["reads"]
    ],
)
async def test_original_instrument_calls_reproduce_the_saved_coding_alignment(read, expected):
    observation = next(row for row in OBSERVATIONS["reads"] if row["file"] == read["file"])
    result = await _execute_pairwise_alignment(
        PairwiseAlignmentRequest(
            reference=REFERENCE,
            query=observation["instrumentBaseCalls"],
            is_circular=False,
            use_cache=False,
            threads=1,
        ),
        timeout_seconds=30,
    )
    reference = result.aligned_reference.upper()
    query = result.aligned_query.upper()
    assert reference.replace("-", "") == REFERENCE.upper()
    columns = [i for i, base in enumerate(reference) if base != "-"]
    start = columns[OBSERVATIONS["referenceStart1"] - 1]
    end = columns[OBSERVATIONS["referenceEnd1"] - 1] + 1
    assert reference[start:end] == observation["alignedReference"]
    assert query[start:end] == observation["alignedQuery"]
    assert len(query[:start].replace("-", "")) + 1 == observation["orientedCallStart1"]

    junctions = [
        call for call in result.mutations
        if call.type in ("insertion", "deletion")
        and expected["referenceStart1"] <= call.position <= expected["referenceEnd1"]
    ]
    assert len(junctions) == 1
    call = junctions[0]
    assert call.type == expected["kind"]
    assert call.position == (
        expected["referenceEnd1"] if call.type == "insertion" else expected["referenceStart1"]
    )
    assert (call.query_base or "").upper() == expected["insertedBases"]
    assert (call.ref_base or "").upper() == expected["deletedBases"]
    assert call.length == abs(expected["lengthDelta"])
