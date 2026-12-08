import json
from pathlib import Path

import pytest
from Bio import SeqIO
from Bio.Seq import Seq

from src.tools.alignment import PairwiseAlignmentRequest, _execute_pairwise_alignment


FIXTURES = Path(__file__).resolve().parents[3] / "test-fixtures/alignments/sanger-frameshifts"
MANIFEST = json.loads((FIXTURES / "manifest.json").read_text())
OBSERVATIONS = json.loads((FIXTURES / "observations.json").read_text())
RECORD = SeqIO.read(FIXTURES / MANIFEST["reference"]["file"], "genbank")
REFERENCE = str(RECORD.seq)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("read", "expected", "stop"),
    [
        pytest.param(read, case["expected"], case["firstStop"], id=read["file"])
        for case in MANIFEST["cases"]
        for read in case["reads"]
    ],
)
async def test_original_instrument_calls_reproduce_the_saved_coding_alignment(read, expected, stop):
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

    cds, = (feature for feature in RECORD.features if feature.type == "CDS")
    assert cds.location.strand == -1
    assert cds.qualifiers["codon_start"] == ["1"]
    assert "*" not in cds.extract(RECORD.seq).translate()
    first = columns[int(cds.location.start)]
    last = columns[int(cds.location.end) - 1]
    sample_columns = [col for col in range(last, first - 1, -1) if query[col] != "-"]
    coding = Seq("".join(query[col] for col in sample_columns)).complement()
    translated = str(coding[:len(coding) // 3 * 3].translate())
    stop_index = translated.index("*")
    assert stop_index + 1 == stop["sampleResidue1"]
    assert translated[:stop_index + 1] == stop["sampleTranslation"]
    assert str(coding[stop_index * 3:stop_index * 3 + 3]) == stop["codon"]
    stop_columns = sample_columns[stop_index * 3:stop_index * 3 + 3]
    assert [columns.index(col) + 1 for col in stop_columns] == list(
        range(stop["referenceEnd1"], stop["referenceStart1"] - 1, -1)
    )
    oriented_indices = [len(query[:col].replace("-", "")) for col in stop_columns]
    assert read["stopRawCallIndices1"] == [
        read["rawCallCount"] - idx if read["strand"] == "reverse" else idx + 1
        for idx in oriented_indices
    ]
