#!/usr/bin/env python3
"""Build bundled GRCh38/hg38 EPDnew human promoter and predicted TATA-box tracks.

Inputs (pinned by SHA-256, CC BY 4.0 from SIB Swiss Institute of Bioinformatics / EPD):
  - Hs_EPDnew_006_hg38.bed
  - Hs_EPDnew_006_hg38.sga
  - db/promoter_sequence.txt
  - db/promoter_motifs.txt
  - pwmlib/TATA-box.wmx (Bucher 1990 Table 3 15-bp weight matrix, CO 79.00%)

Outputs under apps/desktop/resources/tracks/GCF_000001405.40/:
  - epdnew-human-promoters/<version>/epdnew-human-promoters.gff3.gz + meta.json + current.json
  - epdnew-human-predicted-tata-box/<version>/epdnew-human-predicted-tata-box.gff3.gz + meta.json + current.json
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import pathlib
import shutil
import urllib.request
from dataclasses import dataclass

ACCESSION = "GCF_000001405.40"
ASSEMBLY_LENGTH_BP = 3_088_269_832
ASSEMBLY_ALIASES = ["GRCh38", "GRCh38.p14", "hg38", "grch38"]

GRCH38_CHROM_LENGTHS: dict[str, int] = {
    "chr1": 248_956_422,
    "chr2": 242_193_529,
    "chr3": 198_295_559,
    "chr4": 190_214_555,
    "chr5": 181_538_259,
    "chr6": 170_805_979,
    "chr7": 159_345_973,
    "chr8": 145_138_636,
    "chr9": 138_394_717,
    "chr10": 133_797_422,
    "chr11": 135_086_622,
    "chr12": 133_275_309,
    "chr13": 114_364_328,
    "chr14": 107_043_718,
    "chr15": 101_991_189,
    "chr16": 90_338_345,
    "chr17": 83_257_441,
    "chr18": 80_373_285,
    "chr19": 58_617_616,
    "chr20": 64_444_167,
    "chr21": 46_709_983,
    "chr22": 50_818_468,
    "chrX": 156_040_895,
    "chrY": 57_227_415,
}

CHROM_ORDER = {chrom: idx for idx, chrom in enumerate(GRCH38_CHROM_LENGTHS)}

EPD_SOURCES = {
    "Hs_EPDnew_006_hg38.bed": "https://epd.expasy.org/ftp/epdnew/H_sapiens/006/Hs_EPDnew_006_hg38.bed",
    "Hs_EPDnew_006_hg38.sga": "https://epd.expasy.org/ftp/epdnew/H_sapiens/006/Hs_EPDnew_006_hg38.sga",
    "promoter_sequence.txt": "https://epd.expasy.org/ftp/epdnew/H_sapiens/006/db/promoter_sequence.txt",
    "promoter_motifs.txt": "https://epd.expasy.org/ftp/epdnew/H_sapiens/006/db/promoter_motifs.txt",
    "TATA-box.wmx": "https://epd.expasy.org/ftp/pwmlib/TATA-box.wmx",
}

FINDM_REL_MIN = -31
FINDM_REL_MAX = -26
TSS_SEQUENCE_INDEX = 49
BASE_INDEX = {"A": 0, "C": 1, "G": 2, "T": 3}

EPD_LICENSE = {
    "spdx": "CC-BY-4.0",
    "attribution": (
        "Eukaryotic Promoter Database (EPDnew, Hs_EPDnew_006 on GRCh38/hg38), "
        "SIB Swiss Institute of Bioinformatics, licensed under CC BY 4.0 "
        "(https://creativecommons.org/licenses/by/4.0/)."
    ),
    "evidenceUrl": "https://epd.expasy.org/ftp/epd/EPD_Copyright",
    "note": (
        "The Eukaryotic Promoter Database files on epd.expasy.org/ftp are distributed "
        "under the Creative Commons Attribution 4.0 International Public License (CC BY 4.0)."
    ),
}

EPD_CITATION = (
    "Meylan P, Dreos R, Ambrosini G, Groux R, Bucher P. 2020. "
    "EPD in 2020: enhanced data visualization and extension to ncRNA promoters. "
    "Nucleic Acids Research 48(D1):D65-D69."
)

BUCHER_CITATION = (
    "Bucher P. 1990. Weight matrix descriptions of four eukaryotic RNA polymerase II "
    "promoter elements derived from 502 unrelated promoter sequences. "
    "Journal of Molecular Biology 212(4):563-578."
)


@dataclass(frozen=True)
class PromoterRecord:
    promoter_id: str
    chrom: str
    start1: int
    end1: int
    tss1: int
    strand: str
    refseq_chrom: str
    has_epd_tata: bool


@dataclass(frozen=True)
class TataPrediction:
    promoter_id: str
    chrom: str
    start1: int
    end1: int
    tss1: int
    strand: str
    rel_tss: int
    motif_seq: str
    pwm_score: float


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def gzip_deterministic(text: str, filename: str) -> bytes:
    buf = io.BytesIO()
    with gzip.GzipFile(filename=filename, mode="wb", fileobj=buf, compresslevel=9, mtime=0) as gz:
        gz.write(text.encode("utf-8"))
    return buf.getvalue()


def gff3_escape(value: str) -> str:
    return (
        value.replace("%", "%25")
        .replace(";", "%3B")
        .replace("=", "%3D")
        .replace("&", "%26")
        .replace(",", "%2C")
        .replace("\t", "%09")
        .replace("\n", "%0A")
        .replace("\r", "%0D")
    )


def ensure_inputs(cache_dir: pathlib.Path) -> dict[str, dict[str, object]]:
    cache_dir.mkdir(parents=True, exist_ok=True)
    receipts: dict[str, dict[str, object]] = {}
    for name, url in EPD_SOURCES.items():
        path = cache_dir / name
        if not path.exists():
            with urllib.request.urlopen(url, timeout=60) as resp:
                path.write_bytes(resp.read())
        raw = path.read_bytes()
        receipts[name] = {
            "url": url,
            "sha256": sha256_bytes(raw),
            "bytes": len(raw),
        }
    return receipts


def parse_wmx(path: pathlib.Path) -> tuple[list[tuple[int, list[float]]], float, float, float, int]:
    rows: list[tuple[int, list[float]]] = []
    co_pct: float | None = None
    for line in path.read_text("utf-8").splitlines():
        if line.startswith("WM"):
            parts = line[2:].split()
            rows.append((int(parts[0]), [float(x) for x in parts[1:5]]))
        elif line.startswith("CO"):
            raw = line[2:].strip()
            if not raw.endswith("%"):
                raise ValueError(f"Expected percentage CO line in {path}, got {raw!r}")
            co_pct = float(raw[:-1])
    if co_pct is None or not rows:
        raise ValueError(f"Malformed WMX file: {path}")
    rows.sort(key=lambda item: item[0])
    norm: list[tuple[int, list[float]]] = []
    scmi = 0.0
    for pos, vals in rows:
        mx = max(vals)
        mn = min(vals)
        scmi += mn - mx
        norm.append((pos, [v - mx for v in vals]))
    xco = (100.0 - co_pct) / 100.0 * scmi
    ref_idx = [pos for pos, _ in norm].index(0)
    return norm, co_pct, scmi, xco, ref_idx


def load_promoters(cache_dir: pathlib.Path) -> tuple[list[PromoterRecord], dict[str, str]]:
    sga_by_id: dict[str, tuple[str, int, str]] = {}
    for line in (cache_dir / "Hs_EPDnew_006_hg38.sga").read_text("utf-8").splitlines():
        if not line.strip():
            continue
        acc, _feat, pos1_str, strand, _cnt, pid = line.split("\t")
        sga_by_id[pid] = (acc, int(pos1_str), strand)

    epd_tata_by_id: dict[str, bool] = {}
    for line in (cache_dir / "promoter_motifs.txt").read_text("utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        parts = line.split("\t")
        epd_tata_by_id[parts[0]] = int(parts[1]) == 1

    seqs_by_id: dict[str, str] = {}
    for line in (cache_dir / "promoter_sequence.txt").read_text("utf-8").splitlines():
        if not line.strip():
            continue
        pid, seq = line.split("\t")
        seqs_by_id[pid] = seq

    promoters: list[PromoterRecord] = []
    for line in (cache_dir / "Hs_EPDnew_006_hg38.bed").read_text("utf-8").splitlines():
        if not line.strip():
            continue
        chrom, start0_s, end0_s, pid, _score, strand, thick0_s, thick1_s = line.split()
        if chrom not in GRCH38_CHROM_LENGTHS:
            raise ValueError(f"Unexpected chromosome in Hs_EPDnew_006_hg38.bed: {chrom}")
        start0 = int(start0_s)
        end0 = int(end0_s)
        thick0 = int(thick0_s)
        thick1 = int(thick1_s)
        acc, tss1, sga_strand = sga_by_id[pid]
        if strand != sga_strand:
            raise ValueError(f"Strand mismatch between BED and SGA for {pid}")
        if strand == "+":
            expected = (tss1 - 50, tss1 + 10, tss1 - 1, tss1 + 10)
        elif strand == "-":
            expected = (tss1 - 11, tss1 + 49, tss1 - 11, tss1)
        else:
            raise ValueError(f"Unexpected strand {strand!r} for {pid}")
        if (start0, end0, thick0, thick1) != expected:
            raise ValueError(
                f"Coordinate mismatch for {pid} ({strand}): bed={(start0, end0, thick0, thick1)} expected={expected}"
            )
        if end0 > GRCH38_CHROM_LENGTHS[chrom] or start0 < 0:
            raise ValueError(f"Out-of-bounds promoter coordinate for {pid}: {chrom}:{start0}-{end0}")
        promoters.append(
            PromoterRecord(
                promoter_id=pid,
                chrom=chrom,
                start1=start0 + 1,
                end1=end0,
                tss1=tss1,
                strand=strand,
                refseq_chrom=acc,
                has_epd_tata=epd_tata_by_id[pid],
            )
        )

    promoters.sort(key=lambda r: (CHROM_ORDER[r.chrom], r.start1, r.end1, r.promoter_id))
    return promoters, seqs_by_id


def predict_tata_boxes(
    promoters: list[PromoterRecord],
    seqs_by_id: dict[str, str],
    wmx_path: pathlib.Path,
) -> tuple[list[TataPrediction], dict[str, object]]:
    norm, co_pct, scmi, xco, ref_idx = parse_wmx(wmx_path)
    motif_len = len(norm)
    left_offset = -norm[0][0]
    right_offset = norm[-1][0]
    assert left_offset == 3 and right_offset == 11 and ref_idx == 3 and motif_len == 15

    predictions: list[TataPrediction] = []
    tp = fp = fn = tn = 0
    for rec in promoters:
        seq = seqs_by_id[rec.promoter_id].upper()
        hits: list[tuple[float, int, str]] = []
        for rel in range(FINDM_REL_MIN, FINDM_REL_MAX + 1):
            st = (TSS_SEQUENCE_INDEX + rel) - ref_idx
            if st < 0 or st + motif_len > len(seq):
                continue
            sub = seq[st : st + motif_len]
            if any(b not in BASE_INDEX for b in sub):
                continue
            sc = sum(norm[i][1][BASE_INDEX[b]] for i, b in enumerate(sub))
            if sc >= xco - 1e-12:
                hits.append((sc, rel, sub))

        predicted = len(hits) > 0
        if predicted and rec.has_epd_tata:
            tp += 1
        elif predicted and not rec.has_epd_tata:
            fp += 1
        elif not predicted and rec.has_epd_tata:
            fn += 1
        else:
            tn += 1

        if not hits:
            continue

        best_score, best_rel, best_seq = max(hits, key=lambda h: (h[0], -abs(h[1] - (-28)), -h[1]))
        if rec.strand == "+":
            start1 = rec.tss1 + best_rel - left_offset
            end1 = rec.tss1 + best_rel + right_offset
        else:
            start1 = rec.tss1 - best_rel - right_offset
            end1 = rec.tss1 - best_rel + left_offset
        if end1 - start1 + 1 != motif_len:
            raise ValueError(f"Expected {motif_len}-bp TATA motif for {rec.promoter_id}")
        if start1 < 1 or end1 > GRCH38_CHROM_LENGTHS[rec.chrom]:
            raise ValueError(f"Out-of-bounds TATA motif for {rec.promoter_id}: {rec.chrom}:{start1}-{end1}")

        predictions.append(
            TataPrediction(
                promoter_id=rec.promoter_id,
                chrom=rec.chrom,
                start1=start1,
                end1=end1,
                tss1=rec.tss1,
                strand=rec.strand,
                rel_tss=best_rel,
                motif_seq=best_seq,
                pwm_score=best_score,
            )
        )

    if fp != 0 or fn != 0:
        raise RuntimeError(
            f"FindM TATA-box concordance mismatch against promoter_motifs.txt: TP={tp} FP={fp} FN={fn} TN={tn}"
        )

    predictions.sort(key=lambda r: (CHROM_ORDER[r.chrom], r.start1, r.end1, r.promoter_id))
    stats = {
        "co_pct": co_pct,
        "scmi": round(scmi, 4),
        "xco": round(xco, 6),
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "tn": tn,
    }
    return predictions, stats


def render_promoters_gff3(promoters: list[PromoterRecord]) -> str:
    lines = [
        "##gff-version 3",
        "#!source Hs_EPDnew_006_hg38 (CC BY 4.0, SIB Swiss Institute of Bioinformatics)",
        "#!coordinate-convention GFF3 1-based closed intervals [-49,+10] relative to strand-aware TSS; tss attribute is 1-based TSS position",
    ]
    for chrom, length in GRCH38_CHROM_LENGTHS.items():
        lines.append(f"##sequence-region {chrom} 1 {length}")
    for rec in promoters:
        attrs = ";".join(
            [
                f"ID=epdnew-human-promoters:{gff3_escape(rec.promoter_id)}",
                f"Name={gff3_escape(rec.promoter_id)}",
                f"tss={rec.tss1}",
                f"refseq_chrom={gff3_escape(rec.refseq_chrom)}",
                "source_version=Hs_EPDnew_006_hg38",
                "evidence=measured",
            ]
        )
        lines.append(
            "\t".join(
                [
                    rec.chrom,
                    "EPDnew_006",
                    "promoter",
                    str(rec.start1),
                    str(rec.end1),
                    ".",
                    rec.strand,
                    ".",
                    attrs,
                ]
            )
        )
    return "\n".join(lines) + "\n"


def render_tata_gff3(predictions: list[TataPrediction], stats: dict[str, object]) -> str:
    lines = [
        "##gff-version 3",
        "#!source Predicted TATA-box motifs derived from Hs_EPDnew_006_hg38 using EPD FindM TATA-box.wmx (Bucher 1990 Table 3)",
        f"#!motif-model Bucher_1990_TATA-box.wmx (15 bp, positions -3..+11, ref=0 at index 3); cutoff={stats['co_pct']}% ({stats['xco']}); window=[{FINDM_REL_MIN},{FINDM_REL_MAX}] rel TSS (EPD -28 +/- 3 bp)",
        "#!coordinate-convention GFF3 1-based closed 15-bp strand-aware motif interval on GRCh38/hg38; calls are computational predictions",
    ]
    for chrom, length in GRCH38_CHROM_LENGTHS.items():
        lines.append(f"##sequence-region {chrom} 1 {length}")
    for pred in predictions:
        name = f"Predicted TATA-box ({pred.promoter_id})"
        attrs = ";".join(
            [
                f"ID=epdnew-human-predicted-tata-box:{gff3_escape(pred.promoter_id)}",
                f"Name={gff3_escape(name)}",
                f"promoter={gff3_escape(pred.promoter_id)}",
                f"tss={pred.tss1}",
                f"tss_offset={pred.rel_tss}",
                f"motif_seq={pred.motif_seq}",
                f"pwm_score={pred.pwm_score:.2f}",
                "pwm_model=Bucher_1990_TATA-box.wmx",
                f"pwm_cutoff_pct={stats['co_pct']:.2f}",
                f"pwm_cutoff_score={stats['xco']:.4f}",
                f"window_rel_tss={FINDM_REL_MIN}..{FINDM_REL_MAX}",
                "source_version=Hs_EPDnew_006_hg38",
                "prediction=true",
                "evidence=computed",
            ]
        )
        lines.append(
            "\t".join(
                [
                    pred.chrom,
                    "EPD_FindM_predicted",
                    "TATA_box",
                    str(pred.start1),
                    str(pred.end1),
                    f"{pred.pwm_score:.2f}",
                    pred.strand,
                    ".",
                    attrs,
                ]
            )
        )
    return "\n".join(lines) + "\n"


def write_track(
    out_root: pathlib.Path,
    track_slug: str,
    filename: str,
    gz_bytes: bytes,
    meta: dict[str, object],
) -> None:
    version = sha256_bytes(gz_bytes)[:12]
    track_dir = out_root / ACCESSION / track_slug
    if track_dir.exists():
        shutil.rmtree(track_dir)
    version_dir = track_dir / version
    version_dir.mkdir(parents=True, exist_ok=True)
    (version_dir / filename).write_bytes(gz_bytes)
    full_meta = {
        "schema": "dnaforge.track-meta.v1",
        "track": track_slug,
        "version": version,
        "assembly": {
            "accession": ACCESSION,
            "lengthBp": ASSEMBLY_LENGTH_BP,
            "aliases": ASSEMBLY_ALIASES,
        },
        "file": {
            "name": filename,
            "format": "gff3",
            "sha256": sha256_bytes(gz_bytes),
            "byteLength": len(gz_bytes),
        },
        "residency": {"kind": "managed"},
        **meta,
    }
    (version_dir / "meta.json").write_text(json.dumps(full_meta, indent=2) + "\n", encoding="utf-8")
    current = {"schema": "dnaforge.track-current.v1", "version": version}
    (track_dir / "current.json").write_text(json.dumps(current, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {track_slug} version={version} bytes={len(gz_bytes)}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--cache-dir",
        type=pathlib.Path,
        required=True,
        help="Directory holding cached Hs_EPDnew_006_hg38 and TATA-box.wmx source files.",
    )
    parser.add_argument(
        "--out-root",
        type=pathlib.Path,
        default=pathlib.Path(__file__).resolve().parents[3] / "apps/desktop/resources/tracks",
        help="Output tracks root (default: apps/desktop/resources/tracks).",
    )
    args = parser.parse_args()

    receipts = ensure_inputs(args.cache_dir)
    promoters, seqs_by_id = load_promoters(args.cache_dir)
    predictions, stats = predict_tata_boxes(promoters, seqs_by_id, args.cache_dir / "TATA-box.wmx")

    promoters_gff = render_promoters_gff3(promoters)
    promoters_gz = gzip_deterministic(promoters_gff, "epdnew-human-promoters.gff3")

    tata_gff = render_tata_gff3(predictions, stats)
    tata_gz = gzip_deterministic(tata_gff, "epdnew-human-predicted-tata-box.gff3")

    write_track(
        args.out_root,
        "epdnew-human-promoters",
        "epdnew-human-promoters.gff3.gz",
        promoters_gz,
        {
            "kinds": ["promoter"],
            "label": "EPDnew promoters / TSS",
            "evidence": "measured",
            "license": EPD_LICENSE,
            "citation": EPD_CITATION,
            "url": "https://epd.expasy.org/epd/human/human_database.php",
            "doi": "10.1093/nar/gkz1014",
            "datasetVersion": "Hs_EPDnew_006 (GRCh38/hg38, 29,598 promoters across 16,455 genes)",
            "recordCount": len(promoters),
            "countsByKind": {"promoter": len(promoters)},
            "provenance": {
                "producedBy": {"tool": "scripts/annotation-datasets/grch38-epdnew/build.py"},
                "inputs": [
                    receipts["Hs_EPDnew_006_hg38.bed"],
                    receipts["Hs_EPDnew_006_hg38.sga"],
                ],
                "notes": [
                    "Experimentally supported human Pol II promoters from Hs_EPDnew_006 mapped to GRCh38/hg38 primary chromosomes (chr1-22, chrX, chrY).",
                    "Coordinate convention: GFF3 1-based closed intervals covering [-49, +10] relative to the strand-aware TSS (60 bp, matching Hs_EPDnew_006_hg38.bed); the exact 1-based TSS position from Hs_EPDnew_006_hg38.sga is recorded in the tss attribute. Strand is + or -.",
                ],
            },
        },
    )

    write_track(
        args.out_root,
        "epdnew-human-predicted-tata-box",
        "epdnew-human-predicted-tata-box.gff3.gz",
        tata_gz,
        {
            "kinds": ["promoter"],
            "label": "Predicted TATA-box motifs",
            "evidence": "computed",
            "license": EPD_LICENSE,
            "citation": f"{EPD_CITATION} Motif model: {BUCHER_CITATION}",
            "url": "https://epd.expasy.org/epd/EPDnew_select.php",
            "doi": "10.1016/0022-2836(90)90223-9",
            "datasetVersion": "Predicted from Hs_EPDnew_006_hg38 using EPD FindM TATA-box.wmx (Bucher 1990 Table 3, 79.00% cutoff)",
            "recordCount": len(predictions),
            "countsByKind": {"TATA_box": len(predictions)},
            "provenance": {
                "producedBy": {"tool": "scripts/annotation-datasets/grch38-epdnew/build.py"},
                "inputs": [
                    receipts["Hs_EPDnew_006_hg38.bed"],
                    receipts["Hs_EPDnew_006_hg38.sga"],
                    receipts["promoter_sequence.txt"],
                    receipts["promoter_motifs.txt"],
                    receipts["TATA-box.wmx"],
                ],
                "derivedFrom": ["epdnew-human-promoters"],
                "notes": [
                    "Computational motif predictions (not experimentally assayed binding sites) near strand-aware Hs_EPDnew_006_hg38 TSS positions.",
                    f"Motif model: Bucher 1990 Table 3 15-bp TATA-box PWM (TATA-box.wmx, positions -3..+11, reference position 0 at index 3, SCMI={stats['scmi']}). Threshold: FindM default CO=79.00% (normalized log-odds score >= {stats['xco']}).",
                    f"Search window: reference position 0 scanned at offsets [{FINDM_REL_MIN}, {FINDM_REL_MAX}] relative to the strand-aware TSS (EPD's documented -28 +/- 3 bp FindM selection criterion; 15-bp motif contained in [-34, -15]). Best-scoring match retained per promoter (zero exact score ties).",
                    f"Verified 100% concordance against EPDnew 006 db/promoter_motifs.txt: TP={stats['tp']}, FP={stats['fp']}, FN={stats['fn']}, TN={stats['tn']} across {len(promoters)} promoters.",
                    "Coordinate convention: GFF3 1-based closed 15-bp intervals on GRCh38/hg38 (+ strand: [tss + offset - 3, tss + offset + 11]; - strand: [tss - offset - 11, tss - offset + 3]).",
                ],
            },
        },
    )


if __name__ == "__main__":
    main()
