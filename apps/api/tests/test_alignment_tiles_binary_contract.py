from __future__ import annotations

import asyncio
import json
import struct
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pysam
import pytest
from fastapi.middleware.cors import CORSMiddleware
from starlette.requests import Request

from src.aligned_read_file_generation import capture_aligned_read_file_generation
from src.concurrency.pools import PoolConfig, PoolManager
from src.routes import tiles
from src.services import alignment_tiles, coverage_pyramid, dna_coverage_worker
from tests.sidecar_test_client import AuthenticatedSidecarTestClient as TestClient

_DFAT_HEADER = struct.Struct("<16I")
_BASE_DECODE = {0: None, 1: "A", 2: "C", 3: "G", 4: "T", 5: "N"}
_KIND_DECODE = {0: "sub", 1: "ins", 2: "del"}


def _align4(offset: int) -> int:
    rem = offset & 3
    return offset + (4 - rem) if rem else offset


def decode_dfat_v1(raw: bytes) -> dict:
    assert len(raw) >= 64
    assert len(raw) % 4 == 0
    header = _DFAT_HEADER.unpack_from(raw, 0)
    (
        magic,
        version,
        level,
        tile_index,
        start,
        end,
        read_count,
        source_count,
        flags,
        extra_block_count,
        mismatch_count,
        alt_col_count,
        chrom_byte_len,
        read_id_blob_len,
        mm_ext_json_len,
        alt_col_json_len,
    ) = header
    assert magic == 0x54414644
    assert raw[:4] == b"DFAT"
    assert version == 1
    fine = bool(flags & 1)
    truncated = bool(flags & 2)
    has_multi_blocks = bool(flags & 4)
    has_mismatches = bool(flags & 8)
    assert has_multi_blocks == (extra_block_count > 0)
    assert has_mismatches == (mismatch_count > 0)

    off = 64
    starts = np.frombuffer(raw, dtype="<u4", count=read_count, offset=off).tolist()
    off += 4 * read_count
    ends = np.frombuffer(raw, dtype="<u4", count=read_count, offset=off).tolist()
    off += 4 * read_count
    bam_flags = np.frombuffer(raw, dtype="<u2", count=read_count, offset=off).tolist()
    off = _align4(off + 2 * read_count)
    mapqs = np.frombuffer(raw, dtype=np.uint8, count=read_count, offset=off).tolist()
    off = _align4(off + read_count)
    mate_starts = np.frombuffer(raw, dtype="<i4", count=read_count, offset=off).tolist()
    off += 4 * read_count
    template_lengths = np.frombuffer(raw, dtype="<i4", count=read_count, offset=off).tolist()
    off += 4 * read_count

    blocks_per_read = [[{"start": starts[i], "end": ends[i]}] for i in range(read_count)]
    if extra_block_count > 0:
        block_counts = np.frombuffer(raw, dtype="<u2", count=read_count, offset=off).tolist()
        off = _align4(off + 2 * read_count)
        eb_starts = np.frombuffer(raw, dtype="<u4", count=extra_block_count, offset=off).tolist()
        off += 4 * extra_block_count
        eb_ends = np.frombuffer(raw, dtype="<u4", count=extra_block_count, offset=off).tolist()
        off += 4 * extra_block_count
        cursor = 0
        for i, count in enumerate(block_counts):
            if count >= 2:
                blocks_per_read[i] = [
                    {"start": eb_starts[cursor + j], "end": eb_ends[cursor + j]}
                    for j in range(count)
                ]
                cursor += count
        assert cursor == extra_block_count

    mm_per_read: list[list[dict]] = [[] for _ in range(read_count)]
    if mismatch_count > 0:
        mm_offsets = np.frombuffer(raw, dtype="<u4", count=read_count + 1, offset=off).tolist()
        off += 4 * (read_count + 1)
        mm_pos = np.frombuffer(raw, dtype="<u4", count=mismatch_count, offset=off).tolist()
        off += 4 * mismatch_count
        mm_packed = np.frombuffer(raw, dtype="<u4", count=mismatch_count, offset=off).tolist()
        off += 4 * mismatch_count
        ext_map: dict = {}
        if mm_ext_json_len > 0:
            ext_map = json.loads(raw[off : off + mm_ext_json_len].decode("utf-8"))
            off = _align4(off + mm_ext_json_len)
        for i in range(read_count):
            for m in range(mm_offsets[i], mm_offsets[i + 1]):
                p = mm_packed[m]
                kind = _KIND_DECODE[p & 0x3]
                ref_code = (p >> 2) & 0xF
                read_code = (p >> 6) & 0xF
                base_q = (p >> 10) & 0xFF
                packed_len = (p >> 18) & 0x3FFF
                ext = ext_map.get(str(m), {})
                length = ext["l"] if packed_len == 0x3FFF else packed_len
                ref_base = ext.get("r") if ref_code == 6 else _BASE_DECODE[ref_code]
                read_base = ext.get("q") if read_code == 6 else _BASE_DECODE[read_code]
                ev: dict = {"pos": mm_pos[m], "kind": kind, "length": length}
                if ref_base is not None:
                    ev["refBase"] = ref_base
                if read_base is not None:
                    ev["readBase"] = read_base
                if base_q != 255:
                    ev["baseQ"] = base_q
                mm_per_read[i].append(ev)

    read_ids: list[str] = []
    if read_count > 0:
        rid_offsets = np.frombuffer(raw, dtype="<u4", count=read_count + 1, offset=off).tolist()
        off += 4 * (read_count + 1)
        rid_blob = raw[off : off + read_id_blob_len]
        off = _align4(off + read_id_blob_len)
        for i in range(read_count):
            read_ids.append(rid_blob[rid_offsets[i] : rid_offsets[i + 1]].decode("utf-8"))

    chrom = raw[off : off + chrom_byte_len].decode("utf-8")
    off = _align4(off + chrom_byte_len)

    alt_cols: list[dict] = []
    if alt_col_json_len > 0:
        alt_cols = json.loads(raw[off : off + alt_col_json_len].decode("utf-8"))
        off = _align4(off + alt_col_json_len)
    assert len(alt_cols) == alt_col_count
    assert off == len(raw)

    reads: list[dict] = []
    for i in range(read_count):
        flag = bam_flags[i]
        read: dict = {
            "start": starts[i],
            "end": ends[i],
            "strand": "-" if (flag & 0x10) else "+",
            "mapq": mapqs[i],
            "readId": read_ids[i],
            "flag": flag,
            "blocks": blocks_per_read[i],
        }
        if flag & 0x1:
            pair: dict = {
                "paired": True,
                "properPair": bool(flag & 0x2),
                "mateUnmapped": bool(flag & 0x8),
                "mateReverse": bool(flag & 0x20),
                "templateLength": template_lengths[i],
            }
            if flag & 0x40:
                pair["readNumber"] = 1
            elif flag & 0x80:
                pair["readNumber"] = 2
            if mate_starts[i] >= 0:
                pair["mateStart"] = mate_starts[i]
            read["pair"] = pair
        if mm_per_read[i]:
            read["mismatches"] = mm_per_read[i]
        reads.append(read)

    return {
        "chrom": chrom,
        "level": level,
        "tileIndex": tile_index,
        "start": start,
        "end": end,
        "reads": reads,
        "alternateColumns": alt_cols,
        "count": read_count,
        "sourceCount": source_count,
        "fine": fine,
        "truncated": truncated,
    }


def _make_read(
    *,
    name: str,
    seq: str,
    start: int,
    cigar: list[tuple[int, int]],
    tags: list[tuple[str, object]],
    flag: int = 0,
    mapq: int = 60,
    qual: list[int] | None = None,
    next_ref_id: int = -1,
    next_ref_start: int = -1,
    tlen: int = 0,
) -> pysam.AlignedSegment:
    r = pysam.AlignedSegment()
    r.query_name = name
    r.query_sequence = seq
    r.flag = flag
    r.reference_id = 0
    r.reference_start = start
    r.mapping_quality = mapq
    r.cigartuples = cigar
    if qual is not None:
        r.query_qualities = pysam.qualitystring_to_array("".join(chr(q + 33) for q in qual))
    elif seq:
        r.query_qualities = pysam.qualitystring_to_array("I" * len(seq))
    r.next_reference_id = next_ref_id
    r.next_reference_start = next_ref_start
    r.template_length = tlen
    r.set_tags(tags)
    return r


@pytest.fixture()
def rich_bam_fixture(tmp_path: Path) -> dict[str, str]:
    fasta = tmp_path / "ref.fa"
    ref_seq = "A" * 200
    fasta.write_text(f">chrT\n{ref_seq}\n>chrU\n{ref_seq}\n", encoding="ascii")
    pysam.faidx(str(fasta))

    bam_md = tmp_path / "rich-md.bam"
    header = {
        "HD": {"VN": "1.6", "SO": "coordinate"},
        "SQ": [{"SN": "chrT", "LN": 200}, {"SN": "chrU", "LN": 200}],
    }
    with pysam.AlignmentFile(str(bam_md), "wb", header=header) as out:
        out.write(
            _make_read(
                name="pair-r1",
                seq="AAAATAAAAA",
                start=10,
                cigar=[(0, 10)],
                flag=99,
                mapq=60,
                tags=[("NM", 1), ("MD", "4A5")],
                next_ref_id=0,
                next_ref_start=20,
                tlen=18,
            )
        )
        for i in range(2):
            out.write(
                _make_read(
                    name=f"sub-{i}",
                    seq="AAAATAAAAA",
                    start=10,
                    cigar=[(0, 10)],
                    tags=[("NM", 1), ("MD", "4A5")],
                )
            )
        out.write(
            _make_read(
                name="ref-nm0",
                seq="AAAAAAAAAA",
                start=10,
                cigar=[(0, 10)],
                tags=[("NM", 0), ("MD", "10")],
            )
        )
        out.write(
            _make_read(
                name="dup-read",
                seq="AAAATAAAAA",
                start=10,
                cigar=[(0, 10)],
                flag=1024,
                tags=[("NM", 1), ("MD", "4A5")],
            )
        )
        out.write(
            _make_read(
                name="cross-chrom-mate",
                seq="AAAAAAAAAA",
                start=10,
                cigar=[(0, 10)],
                flag=65,
                tags=[("NM", 0), ("MD", "10")],
                next_ref_id=1,
                next_ref_start=50,
                tlen=0,
            )
        )
        out.write(
            _make_read(
                name="pair-r2-ins",
                seq="AAAAGGAAAA",
                start=20,
                cigar=[(0, 4), (1, 2), (0, 4)],
                flag=147,
                mapq=45,
                qual=[40, 40, 40, 40, 30, 31, 40, 40, 40, 40],
                tags=[("NM", 2), ("MD", "8")],
                next_ref_id=0,
                next_ref_start=10,
                tlen=-18,
            )
        )
        out.write(
            _make_read(
                name="del-and-ins-same-pos",
                seq="AAAAGGAAAA",
                start=30,
                cigar=[(0, 4), (1, 2), (2, 2), (0, 4)],
                mapq=35,
                tags=[("NM", 4), ("MD", "4^AA4")],
            )
        )
        out.write(
            _make_read(
                name="spliced-del-sub",
                seq="AAATAACA",
                start=50,
                cigar=[(0, 4), (3, 10), (2, 2), (0, 4)],
                mapq=50,
                tags=[("NM", 4), ("MD", "3A0^AA2A1")],
            )
        )
        out.write(
            _make_read(
                name="unmapped-skip",
                seq="AAAA",
                start=50,
                cigar=[(0, 4)],
                flag=4,
                tags=[],
            )
        )
        out.write(
            _make_read(
                name="secondary-skip",
                seq="AAAA",
                start=50,
                cigar=[(0, 4)],
                flag=256,
                tags=[],
            )
        )
        out.write(
            _make_read(
                name="supp-skip",
                seq="AAAA",
                start=50,
                cigar=[(0, 4)],
                flag=2048,
                tags=[],
            )
        )
    pysam.index(str(bam_md))

    bam_nomd = tmp_path / "nomd.bam"
    with pysam.AlignmentFile(str(bam_nomd), "wb", header=header) as out:
        out.write(
            _make_read(
                name="fallback-mixed",
                seq="NN" + "AAAA" + "GG" + "ATA" + "AA" + "AAAC",
                start=100,
                cigar=[
                    (4, 2),
                    (0, 4),
                    (1, 2),
                    (0, 3),
                    (2, 2),
                    (7, 2),
                    (3, 5),
                    (8, 4),
                    (5, 1),
                ],
                tags=[("NM", 6)],
            )
        )
    pysam.index(str(bam_nomd))

    return {
        "bam_md": str(bam_md),
        "bai_md": f"{bam_md}.bai",
        "bam_nomd": str(bam_nomd),
        "bai_nomd": f"{bam_nomd}.bai",
        "fasta": str(fasta),
    }


def test_rust_and_python_dfat_v1_equivalence_across_all_features(
    rich_bam_fixture: dict[str, str],
) -> None:
    assert dna_coverage_worker.is_worker_available()
    ping = dna_coverage_worker.ping()
    assert ping["ok"] is True
    assert ping["schema"] == 2

    for guides_only in (False, True):
        py_tile = alignment_tiles.alignment_tile(
            rich_bam_fixture["bam_md"],
            "chrT",
            0,
            200,
            level=0,
            tile_index=0,
            index_path=rich_bam_fixture["bai_md"],
            guides_only=guides_only,
        )
        py_bin = alignment_tiles.encode_alignment_tile_binary(py_tile)
        rust_bin = dna_coverage_worker.fetch_alignment_tile_binary(
            bam_path=rich_bam_fixture["bam_md"],
            index_path=rich_bam_fixture["bai_md"],
            chrom="chrT",
            start=0,
            end=200,
            level=0,
            tile_index=0,
            guides_only=guides_only,
        )
        assert decode_dfat_v1(py_bin) == py_tile
        assert decode_dfat_v1(rust_bin) == py_tile
        assert rust_bin == py_bin

    py_fb = alignment_tiles.alignment_tile(
        rich_bam_fixture["bam_nomd"],
        "chrT",
        0,
        200,
        level=0,
        tile_index=0,
        index_path=rich_bam_fixture["bai_nomd"],
        reference_fasta=rich_bam_fixture["fasta"],
    )
    py_fb_bin = alignment_tiles.encode_alignment_tile_binary(py_fb)
    rust_fb_bin = dna_coverage_worker.fetch_alignment_tile_binary(
        bam_path=rich_bam_fixture["bam_nomd"],
        index_path=rich_bam_fixture["bai_nomd"],
        reference_fasta=rich_bam_fixture["fasta"],
        chrom="chrT",
        start=0,
        end=200,
        level=0,
        tile_index=0,
    )
    assert decode_dfat_v1(rust_fb_bin) == py_fb
    assert rust_fb_bin == py_fb_bin

    with pytest.raises(dna_coverage_worker.DnaCoverageWorkerError) as err_info:
        dna_coverage_worker.fetch_alignment_tile_binary(
            bam_path=rich_bam_fixture["bam_nomd"],
            index_path=rich_bam_fixture["bai_nomd"],
            chrom="chrT",
            start=0,
            end=200,
            level=0,
            tile_index=0,
        )
    assert err_info.value.code == "REFERENCE_REQUIRED"

    py_coarse = alignment_tiles.alignment_tile(
        rich_bam_fixture["bam_md"],
        "chrT",
        0,
        200,
        level=9,
        tile_index=0,
        index_path=rich_bam_fixture["bai_md"],
    )
    py_coarse_bin = alignment_tiles.encode_alignment_tile_binary(py_coarse)
    rust_coarse_bin = dna_coverage_worker.fetch_alignment_tile_binary(
        bam_path=rich_bam_fixture["bam_md"],
        index_path=rich_bam_fixture["bai_md"],
        chrom="chrT",
        level=9,
        tile_index=0,
    )
    assert decode_dfat_v1(rust_coarse_bin) == py_coarse
    assert rust_coarse_bin == py_coarse_bin

    py_empty_span = alignment_tiles.alignment_tile(
        rich_bam_fixture["bam_md"],
        "chrT",
        180,
        195,
        level=0,
        tile_index=0,
        index_path=rich_bam_fixture["bai_md"],
    )
    py_empty_bin = alignment_tiles.encode_alignment_tile_binary(py_empty_span)
    rust_empty_bin = dna_coverage_worker.fetch_alignment_tile_binary(
        bam_path=rich_bam_fixture["bam_md"],
        index_path=rich_bam_fixture["bai_md"],
        chrom="chrT",
        start=180,
        end=195,
        level=0,
        tile_index=0,
    )
    assert decode_dfat_v1(rust_empty_bin) == py_empty_span
    assert rust_empty_bin == py_empty_bin


def test_encode_dfat_v1_handles_large_length_and_non_acgtn_ext_json() -> None:
    tile: alignment_tiles.AlignmentTile = {
        "chrom": "chrX",
        "level": 0,
        "tileIndex": 2,
        "start": 0,
        "end": 1000,
        "reads": [
            {
                "start": 10,
                "end": 200,
                "strand": "+",
                "mapq": 60,
                "readId": "ext-read",
                "flag": 0,
                "blocks": [{"start": 10, "end": 200}],
                "mismatches": [
                    {
                        "pos": 15,
                        "kind": "del",
                        "length": 20_000,
                        "refBase": "R",
                    },
                    {
                        "pos": 25,
                        "kind": "sub",
                        "length": 1,
                        "refBase": "A",
                        "readBase": "C",
                        "baseQ": 37,
                    },
                ],
            }
        ],
        "alternateColumns": [],
        "count": 1,
        "sourceCount": 1,
        "fine": True,
        "truncated": False,
    }
    raw = alignment_tiles.encode_alignment_tile_binary(tile)
    assert decode_dfat_v1(raw) == tile


def test_worker_multiplexes_concurrent_alignment_and_coverage_requests(
    rich_bam_fixture: dict[str, str],
) -> None:
    def fetch_one(i: int) -> tuple[int, int]:
        raw = dna_coverage_worker.fetch_alignment_tile_binary(
            bam_path=rich_bam_fixture["bam_md"],
            index_path=rich_bam_fixture["bai_md"],
            chrom="chrT",
            start=0,
            end=200,
            level=0,
            tile_index=i,
        )
        decoded = decode_dfat_v1(raw)
        cov = dna_coverage_worker.fetch_coverage_tile(
            bam_path=rich_bam_fixture["bam_md"],
            index_path=rich_bam_fixture["bai_md"],
            chrom="chrT",
            start=0,
            end=200,
            bins=20,
        )
        return decoded["tileIndex"], int(cov["maxDepth"])

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(fetch_one, range(16)))
    assert [idx for idx, _ in results] == list(range(16))
    assert all(depth >= 6 for _, depth in results)


def test_static_alignment_and_coverage_assembly_routes_json_and_binary(
    rich_bam_fixture: dict[str, str],
) -> None:
    from src.main import app

    client = TestClient(app)
    binary_headers = {"Accept": alignment_tiles.ALIGNMENT_TILE_BINARY_MIME}

    json_resp = client.post(
        "/tiles/alignment",
        json={
            "bamPath": rich_bam_fixture["bam_md"],
            "indexPath": rich_bam_fixture["bai_md"],
            "chrom": "chrT",
            "level": 0,
            "tileIndex": 0,
        },
    )
    assert json_resp.status_code == 200, json_resp.text
    assert json_resp.headers["content-type"].startswith("application/json")
    assert json_resp.headers["content-encoding"] == "identity"
    expected_json = json_resp.json()

    bin_static_resp = client.post(
        "/tiles/alignment",
        headers=binary_headers,
        json={
            "bamPath": rich_bam_fixture["bam_md"],
            "indexPath": rich_bam_fixture["bai_md"],
            "chrom": "chrT",
            "level": 0,
            "tileIndex": 0,
        },
    )
    assert bin_static_resp.status_code == 200, bin_static_resp.text
    assert bin_static_resp.headers["content-type"] == alignment_tiles.ALIGNMENT_TILE_BINARY_MIME
    assert bin_static_resp.headers["content-encoding"] == "identity"
    assert decode_dfat_v1(bin_static_resp.content) == expected_json

    bin_legacy_resp = client.post(
        "/tiles/alignment/0/0",
        headers=binary_headers,
        json={
            "bamPath": rich_bam_fixture["bam_md"],
            "indexPath": rich_bam_fixture["bai_md"],
            "chrom": "chrT",
        },
    )
    assert bin_legacy_resp.status_code == 200, bin_legacy_resp.text
    assert bin_legacy_resp.content == bin_static_resp.content

    missing_ref_resp = client.post(
        "/tiles/alignment",
        headers=binary_headers,
        json={
            "bamPath": rich_bam_fixture["bam_nomd"],
            "indexPath": rich_bam_fixture["bai_nomd"],
            "chrom": "chrT",
            "level": 0,
            "tileIndex": 0,
        },
    )
    assert missing_ref_resp.status_code == 404

    cov_resp = client.post(
        "/tiles/coverage-assembly",
        json={
            "bamPath": rich_bam_fixture["bam_md"],
            "indexPath": rich_bam_fixture["bai_md"],
            "level": 0,
            "tileIndex": 0,
            "segments": [
                {
                    "chrom": "chrT",
                    "start": 0,
                    "end": 200,
                    "chromGlobalStart": 0,
                }
            ],
        },
    )
    assert cov_resp.status_code == 200, cov_resp.text
    cov_body = cov_resp.json()
    assert cov_body["level"] == 0
    assert cov_body["tileIndex"] == 0
    assert len(cov_body["segments"]) == 1
    assert cov_body["segments"][0]["maxDepth"] >= 6.0


def test_static_binary_alignment_route_enforces_source_generation_409(
    rich_bam_fixture: dict[str, str],
) -> None:
    from src.main import app

    bam_path = Path(rich_bam_fixture["bam_md"])
    index_path = Path(rich_bam_fixture["bai_md"])
    bam_gen = capture_aligned_read_file_generation(bam_path).model_dump(
        mode="json", by_alias=True, exclude_none=True
    )
    idx_gen = capture_aligned_read_file_generation(index_path).model_dump(
        mode="json", by_alias=True, exclude_none=True
    )
    bam_gen["size"] = int(bam_gen["size"]) + 1

    resp = TestClient(app).post(
        "/tiles/alignment",
        headers={"Accept": alignment_tiles.ALIGNMENT_TILE_BINARY_MIME},
        json={
            "bamPath": str(bam_path),
            "indexPath": str(index_path),
            "chrom": "chrT",
            "level": 0,
            "tileIndex": 0,
            "sourceGeneration": {
                "contract": "aligned-read-source-generation.v1",
                "alignment": bam_gen,
                "index": idx_gen,
            },
        },
    )
    assert resp.status_code == 409, resp.text


@pytest.mark.asyncio
async def test_static_binary_alignment_route_honors_disconnect_cancellation(
    monkeypatch, rich_bam_fixture: dict[str, str]
) -> None:
    manager = PoolManager([PoolConfig("tile_io", 1, 8, "asyncio")])
    monkeypatch.setattr(tiles, "get_pool_manager", lambda: manager)
    started = threading.Event()
    release = threading.Event()

    def slow_rust(*args):
        check_cancelled = args[8]
        started.set()
        while not release.wait(0.002):
            check_cancelled()
        return b""

    monkeypatch.setattr(tiles, "_compute_alignment_tile_binary_rust", slow_rust)

    messages: asyncio.Queue = asyncio.Queue()
    request = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/tiles/alignment",
            "headers": [(b"accept", alignment_tiles.ALIGNMENT_TILE_BINARY_MIME.encode("ascii"))],
            "query_string": b"",
        },
        receive=messages.get,
    )
    body = tiles._StaticAlignmentTileBody(
        bamPath=rich_bam_fixture["bam_md"],
        indexPath=rich_bam_fixture["bai_md"],
        chrom="chrT",
        level=0,
        tileIndex=0,
    )

    task = asyncio.create_task(tiles.alignment_tile_static_route(body, request))
    try:
        assert await asyncio.to_thread(started.wait, 1.0)
        messages.put_nowait({"type": "http.disconnect"})
        resp = await asyncio.wait_for(task, 1.0)
        assert resp.status_code == 499
    finally:
        release.set()
        if not task.done():
            await asyncio.gather(task, return_exceptions=True)


def test_cors_middleware_caches_preflight_and_exposes_binary_headers() -> None:
    from src.main import app

    cors = next(entry for entry in app.user_middleware if entry.cls is CORSMiddleware)
    assert cors.kwargs["max_age"] == 86400
    exposed = set(cors.kwargs["expose_headers"])
    assert {"Content-Length", "Content-Encoding", "Content-Type"}.issubset(exposed)


def test_coverage_pyramid_memory_cache_default_is_512_mib() -> None:
    assert coverage_pyramid._BASE_LAYER_MEMORY_CACHE_DEFAULT_BYTES == 512 * 1024 * 1024
