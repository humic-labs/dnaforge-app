from __future__ import annotations

import sys
from pathlib import Path

import pysam


def write_bam(source_path: Path, target_path: Path) -> None:
    try:
        with pysam.AlignmentFile(str(source_path), "r") as source:
            with pysam.AlignmentFile(str(target_path), "wb", template=source) as target:
                for record in source.fetch(until_eof=True):
                    target.write(record)

        quickcheck_output = pysam.quickcheck("-v", str(target_path))
        if quickcheck_output:
            raise RuntimeError(
                f"pysam quickcheck rejected {target_path}: {quickcheck_output}"
            )
    except Exception:
        target_path.unlink(missing_ok=True)
        raise


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print("usage: pysam-bam-fixture.py <source.sam> <target.bam>", file=sys.stderr)
        return 2

    write_bam(Path(argv[1]), Path(argv[2]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
