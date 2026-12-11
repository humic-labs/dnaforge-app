import os
from pathlib import Path

import pysam


def prepare():
    if os.environ.get("CI") != "true":
        raise RuntimeError("The generated boundary fixture is restricted to headless CI")

    kind = "test-fixtures/genome-rendering/generated/dense-boundary-annotations"
    directory = Path(kind)
    if not (directory / "fixture.json").is_file():
        raise FileNotFoundError("Run from the public source checkout with its fixture recipe")

    fasta = directory / "boundary.fa"
    region_length = 12_000
    with fasta.open("x") as stream:
        stream.write(">boundary\n")
        for _ in range(region_length // 80):
            stream.write("N" * 80 + "\n")
    pysam.faidx(str(fasta))

    gene = "gene-boundary-0"
    transcript = "tx-boundary-0"
    features = [
        ("gene", 801, 5_100, f"ID={gene}"),
        ("mRNA", 801, 5_100, f"ID={transcript};Parent={gene}"),
        ("exon", 801, 1_100, f"ID={transcript}-exon1;Parent={transcript}"),
        ("exon", 2_801, 3_300, f"ID={transcript}-exon2;Parent={transcript}"),
        ("CDS", 2_825, 3_182, f"ID={transcript}-cds;Parent={transcript}"),
        ("three_prime_UTR", 3_183, 3_300, f"ID={transcript}-utr;Parent={transcript}"),
    ]
    gff = directory / "boundary.gff3"
    with gff.open("x") as stream:
        stream.write("##gff-version 3\n")
        for feature, start, end, attributes in features:
            phase = "0" if feature == "CDS" else "."
            row = ["boundary", "fixture", feature, str(start), str(end), ".", "+", phase, attributes]
            stream.write("\t".join(row) + "\n")
    pysam.tabix_index(str(gff), preset="gff")


if __name__ == "__main__":
    prepare()
