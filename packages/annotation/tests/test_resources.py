from __future__ import annotations

from pathlib import Path

from dnaforge_annotation.resources import databases_exist


def test_databases_exist_requires_infernal_diamond_and_blastn_files(tmp_path: Path) -> None:
    blast_dir = tmp_path / "BLAST_dbs"
    blast_dir.mkdir(parents=True)

    assert databases_exist(tmp_path) is False

    (blast_dir / "Rfam.cm").write_bytes(b"cm")
    (blast_dir / "Rfam.clanin").write_bytes(b"clanin")
    assert databases_exist(tmp_path) is False

    (blast_dir / "fpbase.dmnd").write_bytes(b"dmnd")
    (blast_dir / "swissprot.dmnd").write_bytes(b"dmnd")
    assert databases_exist(tmp_path) is False

    (blast_dir / "snapgene.nsq").write_bytes(b"nsq")
    assert databases_exist(tmp_path) is True
