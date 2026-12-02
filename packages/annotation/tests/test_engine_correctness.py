from __future__ import annotations

import gzip
import shutil
from pathlib import Path

import pandas as pd
import pytest

from dnaforge_annotation.core import rows_to_features
from dnaforge_annotation.contract import AnnotationResult
from dnaforge_annotation.engine import _safe_db_path, annotate, clean, get_details
from dnaforge_annotation.files import validate_annotation_output
from dnaforge_annotation.infernal import parse_infernal


def test_parse_infernal_partial_hit_uses_model_length_and_passes_validation(
    tmp_path: Path,
) -> None:
    tblout = tmp_path / "partial.tblout"
    tblout.write_text(
        "#idx target name            accession query name           accession clan name mdl mdl from   mdl to seq from   seq to strand trunc pass   gc  bias  score   E-value inc olp anyidx afrct1 afrct2 winidx wfrct1 wfrct2 mdl len seq len description of target\n"
        "#--- ---------------------- --------- -------------------- --------- --------- --- -------- -------- -------- -------- ------ ----- ---- ---- ----- ------ --------- --- --- ------ ------ ------ ------ ------ ------ ------- ------- ---------------------\n"
        "1    partial_ncRNA          RF09999   temp                 -         -          cm       15       80       20       85      +    no    1 0.50   0.0   45.0     1e-10  !   ^       -      -      -      -      -      -     120     200 Partial non-coding RNA\n",
        encoding="utf-8",
    )

    frame = parse_infernal(str(tblout))
    assert len(frame) == 1
    assert int(frame.loc[0, "sstart"]) == 15
    assert int(frame.loc[0, "send"]) == 80
    assert int(frame.loc[0, "slen"]) == 120

    row = {
        "db": "Rfam",
        "Feature": frame.loc[0, "Feature"],
        "sseqid": "RF09999",
        "qstart": 19,
        "qend": 85,
        "sstart": int(frame.loc[0, "sstart"]),
        "send": int(frame.loc[0, "send"]),
        "slen": int(frame.loc[0, "slen"]),
        "sframe": int(frame.loc[0, "sframe"]),
        "pident": float(frame.loc[0, "pident"]),
        "percmatch": 66 / 120 * 100,
        "fragment": True,
        "Type": "ncRNA",
        "Description": str(frame.loc[0, "Description"]),
    }
    features = rows_to_features([row])
    validated = validate_annotation_output(
        AnnotationResult(features=features, sequence_length=200)
    )
    assert validated.features[0].ref_start == 15
    assert validated.features[0].ref_end == 80
    assert validated.features[0].ref_length == 120


def test_annotate_preserves_minus_strand_diamond_protein_qseq(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from dnaforge_annotation import engine

    protein_qseq = "MKTAYIAKQRQISFVKSHFSRQLEERLGLIEVQAPILSRVGDGTQDNLSGAEKAVQVKVKALPDAQFEVVHSLAKWKRQTLGQHDFSAGEGLYTHMKALRPDEDRLSPLHSVYVDQWDWERVMGDGERQFSTLKSTVEAIWAGIKATEAAVSEEFGLAPFLPDQIHFVHSQELLSRYPDLDAKGRERAIAKDLGAVFLVGIGGKLSDGHRHDVRAPDYDDWSTPSELGHAGLNGDILVWNPVLEDAFELSSMGIRVDADTLKHQLALTGDEDRLELEWHQALLRGEMPQTIGGGIGQSRLTMLLLQLPHIGQVQAGVWPAAVRESVPSLL"
    mock_hits = pd.DataFrame(
        [
            {
                "sseqid": "P00001",
                "qstart": 10,
                "qend": 100,
                "sstart": 1,
                "send": 30,
                "sframe": -1,
                "score": 500.0,
                "evalue": 1e-20,
                "qseq": protein_qseq,
                "length": 91,
                "slen": 90,
                "pident": 100.0,
                "qlen": 200,
                "db": "swissprot",
                "Feature": "test_prot",
                "Description": "test protein",
                "Type": "CDS",
                "priority": 3,
                "percmatch": 100.0,
                "abs percmatch": 100.0,
                "pi_permatch": 100.0,
                "wiggle": 13,
                "wstart": 23,
                "wend": 87,
            },
            {
                "sseqid": "SG001",
                "qstart": 110,
                "qend": 150,
                "sstart": 1,
                "send": 41,
                "sframe": -1,
                "score": 400.0,
                "evalue": 1e-20,
                "qseq": "ATGCGT",
                "length": 41,
                "slen": 41,
                "pident": 100.0,
                "qlen": 200,
                "db": "snapgene",
                "Feature": "test_dna",
                "Description": "test dna",
                "Type": "promoter",
                "priority": 1,
                "percmatch": 100.0,
                "abs percmatch": 100.0,
                "pi_permatch": 100.0,
                "wiggle": 6,
                "wstart": 116,
                "wend": 144,
            },
        ]
    )
    monkeypatch.setattr(engine, "get_raw_hits", lambda *args, **kwargs: mock_hits.copy())

    result = annotate("A" * 200, linear=True)
    by_id = {row["sseqid"]: row["qseq"] for _, row in result.iterrows()}
    assert by_id["P00001"] == protein_qseq
    assert by_id["SG001"] == "ACGCAT"


def test_clean_handles_single_bp_hit_qstart_inclusive_and_large_qlen() -> None:
    df = pd.DataFrame(
        [
            {
                "sseqid": "HIT_SINGLE_BP",
                "qstart": 10,
                "qend": 10,
                "wstart": 10,
                "wend": 10,
                "evalue": 0.0,
                "pi_permatch": 100.0,
                "qlen": 10_000_000,
                "kind": 1,
            },
            {
                "sseqid": "HIT_DISTANT",
                "qstart": 5_000_000,
                "qend": 5_000_100,
                "wstart": 5_000_015,
                "wend": 5_000_085,
                "evalue": 0.0,
                "pi_permatch": 100.0,
                "qlen": 10_000_000,
                "kind": 1,
            },
            {
                "sseqid": "HIT_OVERLAP_AT_QSTART",
                "qstart": 5,
                "qend": 10,
                "wstart": 5,
                "wend": 10,
                "evalue": 0.0,
                "pi_permatch": 90.0,
                "qlen": 10_000_000,
                "kind": 1,
            },
            {
                "sseqid": "HIT_OTHER_KIND_AT_QSTART",
                "qstart": 5,
                "qend": 10,
                "wstart": 5,
                "wend": 10,
                "evalue": 0.0,
                "pi_permatch": 90.0,
                "qlen": 10_000_000,
                "kind": 2,
            },
        ]
    )

    cleaned = clean(df)
    assert cleaned["sseqid"].tolist() == [
        "HIT_SINGLE_BP",
        "HIT_DISTANT",
        "HIT_OTHER_KIND_AT_QSTART",
    ]


def test_clean_handles_circular_origin_wrap_deduplication() -> None:
    df = pd.DataFrame(
        [
            {
                "sseqid": "WRAP_PRIMARY",
                "qstart": 90,
                "qend": 110,
                "wstart": 93,
                "wend": 107,
                "evalue": 0.0,
                "pi_permatch": 100.0,
                "qlen": 100,
                "kind": 1,
            },
            {
                "sseqid": "OVERLAPS_WRAPPED_HEAD",
                "qstart": 0,
                "qend": 20,
                "wstart": 3,
                "wend": 17,
                "evalue": 0.0,
                "pi_permatch": 95.0,
                "qlen": 100,
                "kind": 1,
            },
            {
                "sseqid": "DISJOINT_MIDDLE",
                "qstart": 40,
                "qend": 60,
                "wstart": 43,
                "wend": 57,
                "evalue": 0.0,
                "pi_permatch": 95.0,
                "qlen": 100,
                "kind": 1,
            },
        ]
    )

    cleaned = clean(df)
    assert cleaned["sseqid"].tolist() == ["WRAP_PRIMARY", "DISJOINT_MIDDLE"]


def test_safe_db_path_handles_tabs_and_glob_metacharacters(tmp_path: Path) -> None:
    weird_dir = tmp_path / "dir [1]\twith_tab"
    weird_dir.mkdir(parents=True)
    prefix = weird_dir / "snapgene"
    (weird_dir / "snapgene.nin").write_bytes(b"index")
    (weird_dir / "snapgene.nsq").write_bytes(b"seq")

    alias_parent = tmp_path / "clean_tmp"
    alias_parent.mkdir()
    safe_prefix, cleanup = _safe_db_path(str(prefix), temp_dir=alias_parent)
    try:
        assert cleanup is not None
        assert not any(ch.isspace() for ch in safe_prefix)
        assert Path(safe_prefix + ".nin").read_bytes() == b"index"
        assert Path(safe_prefix + ".nsq").read_bytes() == b"seq"
    finally:
        if cleanup:
            shutil.rmtree(cleanup)


def test_get_details_strips_pdb_prefix_before_lookup(tmp_path: Path) -> None:
    gz_path = tmp_path / "swissprot.csv.gz"
    with gzip.open(gz_path, "wt", encoding="utf-8") as handle:
        handle.write("1ABC,TestProtein,Example description existence level 2\n")

    yaml_path = tmp_path / "databases.yml"
    yaml_path.write_text(
        f"swissprot:\n"
        f"  method: diamond\n"
        f"  location: Default\n"
        f"  parameters: ''\n"
        f"  priority: 3\n"
        f"  details:\n"
        f"    location: '{gz_path.with_suffix('')}'\n"
        f"    compressed: true\n"
        f"    default_type: CDS\n",
        encoding="utf-8",
    )
    frame = pd.DataFrame([{"db": "swissprot", "sseqid": "pdb|1ABC|"}])
    details = get_details(frame, str(yaml_path))
    assert frame.loc[0, "sseqid"] == "1ABC"
    assert len(details) == 1
    assert details.loc[0, "sseqid"] == "1ABC"
    assert details.loc[0, "Feature"] == "TestProtein"
