from __future__ import annotations

import atexit
import json
import math
import os
import re
import struct
import threading
from collections import OrderedDict
from contextlib import contextmanager, nullcontext
from pathlib import Path
from typing import Callable, Iterator, Literal, NotRequired, Optional, TypedDict

import numpy as np
import pysam

from .pileup import (
    BamNotFoundError,
    ReferenceNotFoundError,
    _is_remote_bam,
    _open_alignment,
    _resolve_bam_path,
    _resolve_index_path,
    _resolve_reference_path,
)
from .tile_geometry import is_fine_level

READ_TILE_MAX_RECORDS = 100_000
ALT_GUIDE_MIN_WEIGHTED_FRACTION = 0.20
ALT_GUIDE_MIN_SUPPORTING_READS = 3
_DETAIL_TAGS = ("NM", "AS", "MD", "RG")
_UNKNOWN_MAPPING_QUALITY = 255

ALIGNMENT_TILE_BINARY_MIME = "application/x-dnaforge-alignment-tile-v1"
_DFAT_MAGIC = 0x54414644
_DFAT_VERSION = 1
_DFAT_HEADER_STRUCT = struct.Struct("<16I")
_FLAG_FINE = 1 << 0
_FLAG_TRUNCATED = 1 << 1
_FLAG_HAS_MULTI_BLOCKS = 1 << 2
_FLAG_HAS_MISMATCHES = 1 << 3
_KIND_CODE = {"sub": 0, "ins": 1, "del": 2}
_BASE_CODE = {"": 0, "A": 1, "C": 2, "G": 3, "T": 4, "N": 5}

_MD_TOKEN_RE = re.compile(r"\d+|\^[A-Za-z]+|[A-Za-z]")
_PHRED_TABLE = tuple(
    0.0
    if q == 0 or q == _UNKNOWN_MAPPING_QUALITY
    else 1.0 - math.pow(10.0, -min(q, 93) / 10.0)
    for q in range(256)
)

_DEFAULT_OPEN_ALIGNMENT = _open_alignment
_HANDLE_POOL_LOCK = threading.Lock()
_BAM_POOL_MAX_IDLE = 16
_FASTA_POOL_MAX_IDLE = 8
_BAM_POOL: OrderedDict[tuple, list[pysam.AlignmentFile]] = OrderedDict()
_FASTA_POOL: OrderedDict[tuple, list[pysam.FastaFile]] = OrderedDict()
_BAM_POOL_IDLE_COUNT = 0
_FASTA_POOL_IDLE_COUNT = 0


class AlignmentMismatch(TypedDict):
    pos: int
    kind: Literal["sub", "ins", "del"]
    length: int
    refBase: NotRequired[str]
    readBase: NotRequired[str]
    baseQ: NotRequired[int]


class AlignmentAlternateColumn(TypedDict):
    pos: int
    kind: Literal["sub", "ins", "del"]
    length: int
    refBase: NotRequired[str]
    readBase: NotRequired[str]
    coveringReadCount: int
    supportingReadCount: int
    weightedDepth: float
    weightedSupport: float
    weightedFraction: float


class AlignmentReadPair(TypedDict):
    paired: Literal[True]
    properPair: bool
    readNumber: NotRequired[Literal[1, 2]]
    mateUnmapped: bool
    mateReverse: bool
    mateStart: NotRequired[int]
    templateLength: int


class AlignmentReadBlock(TypedDict):
    start: int
    end: int


class AlignmentRead(TypedDict):
    start: int
    end: int
    strand: str
    mapq: int
    readId: str
    flag: int
    pair: NotRequired[AlignmentReadPair]
    mismatches: NotRequired[list[AlignmentMismatch]]
    blocks: list[AlignmentReadBlock]


class AlignmentTile(TypedDict):
    chrom: str
    level: int
    tileIndex: int
    start: int
    end: int
    reads: list[AlignmentRead]
    alternateColumns: list[AlignmentAlternateColumn]
    count: int
    sourceCount: int
    fine: bool
    truncated: bool


class AlignmentReadMetadata(TypedDict):
    readId: str
    chrom: str
    start: int
    end: int
    strand: str
    mapq: int
    flag: int
    cigar: str
    seq: str
    baseQualities: NotRequired[list[int]]
    pair: NotRequired[AlignmentReadPair]
    tags: dict[str, object]


class ReadNotFoundError(Exception):
    pass


class _AlternateAccumulator(TypedDict):
    supportingReadCount: int
    weightedSupport: float


def _path_stamp(path: Optional[str]) -> Optional[tuple[str, int, int, int]]:
    if path is None:
        return None
    st = os.stat(path)
    return (path, int(st.st_size), int(st.st_mtime_ns), int(st.st_ctime_ns))


def _close_handle_quietly(handle: object) -> None:
    try:
        close = getattr(handle, "close", None)
        if callable(close):
            close()
    except Exception:
        pass


def _evict_stale_bam_entries(
    resolved_bam: str,
    resolved_index: Optional[str],
    resolved_reference: Optional[str],
    active_key: tuple,
) -> list[pysam.AlignmentFile]:
    global _BAM_POOL_IDLE_COUNT
    to_close: list[pysam.AlignmentFile] = []
    stale_keys = [
        k
        for k in _BAM_POOL
        if k != active_key
        and k[0] == resolved_bam
        and k[1] == resolved_index
        and k[2] == resolved_reference
    ]
    for k in stale_keys:
        handles = _BAM_POOL.pop(k, [])
        _BAM_POOL_IDLE_COUNT -= len(handles)
        to_close.extend(handles)
    return to_close


def _evict_stale_fasta_entries(
    resolved_reference: str, active_key: tuple
) -> list[pysam.FastaFile]:
    global _FASTA_POOL_IDLE_COUNT
    to_close: list[pysam.FastaFile] = []
    stale_keys = [
        k for k in _FASTA_POOL if k != active_key and k[0] == resolved_reference
    ]
    for k in stale_keys:
        handles = _FASTA_POOL.pop(k, [])
        _FASTA_POOL_IDLE_COUNT -= len(handles)
        to_close.extend(handles)
    return to_close


@contextmanager
def borrow_local_alignment(
    resolved_bam: str,
    resolved_index: Optional[str],
    resolved_reference: Optional[str] = None,
) -> Iterator[pysam.AlignmentFile]:
    global _BAM_POOL_IDLE_COUNT
    if (
        _open_alignment is not _DEFAULT_OPEN_ALIGNMENT
        or _is_remote_bam(resolved_bam)
        or (resolved_index is not None and _is_remote_bam(resolved_index))
    ):
        with _open_alignment(resolved_bam, resolved_index, resolved_reference) as bam:
            yield bam
        return

    try:
        key = (
            resolved_bam,
            resolved_index,
            resolved_reference,
            _path_stamp(resolved_bam),
            _path_stamp(resolved_index),
            _path_stamp(resolved_reference),
        )
    except OSError:
        with _open_alignment(resolved_bam, resolved_index, resolved_reference) as bam:
            yield bam
        return

    handle: Optional[pysam.AlignmentFile] = None
    stale: list[pysam.AlignmentFile] = []
    with _HANDLE_POOL_LOCK:
        stale = _evict_stale_bam_entries(
            resolved_bam, resolved_index, resolved_reference, key
        )
        bucket = _BAM_POOL.get(key)
        if bucket:
            handle = bucket.pop()
            _BAM_POOL_IDLE_COUNT -= 1
            if bucket:
                _BAM_POOL.move_to_end(key)
            else:
                _BAM_POOL.pop(key, None)

    for old in stale:
        _close_handle_quietly(old)

    if handle is None:
        handle = _open_alignment(resolved_bam, resolved_index, resolved_reference)

    healthy = True
    try:
        yield handle
    except BaseException:
        healthy = False
        raise
    finally:
        if not healthy or getattr(handle, "closed", False):
            _close_handle_quietly(handle)
        else:
            evicted: list[pysam.AlignmentFile] = []
            with _HANDLE_POOL_LOCK:
                bucket = _BAM_POOL.get(key)
                if bucket is None:
                    bucket = []
                    _BAM_POOL[key] = bucket
                bucket.append(handle)
                _BAM_POOL.move_to_end(key)
                _BAM_POOL_IDLE_COUNT += 1
                while _BAM_POOL_IDLE_COUNT > _BAM_POOL_MAX_IDLE and _BAM_POOL:
                    oldest_key, oldest_bucket = next(iter(_BAM_POOL.items()))
                    evicted.append(oldest_bucket.pop(0))
                    _BAM_POOL_IDLE_COUNT -= 1
                    if not oldest_bucket:
                        _BAM_POOL.pop(oldest_key, None)
            for old in evicted:
                _close_handle_quietly(old)


@contextmanager
def _borrow_local_fasta(resolved_reference: str) -> Iterator[pysam.FastaFile]:
    global _FASTA_POOL_IDLE_COUNT
    try:
        key = (
            resolved_reference,
            _path_stamp(resolved_reference),
            _path_stamp(f"{resolved_reference}.fai"),
        )
    except OSError:
        with pysam.FastaFile(resolved_reference) as fasta:
            yield fasta
        return

    handle: Optional[pysam.FastaFile] = None
    stale: list[pysam.FastaFile] = []
    with _HANDLE_POOL_LOCK:
        stale = _evict_stale_fasta_entries(resolved_reference, key)
        bucket = _FASTA_POOL.get(key)
        if bucket:
            handle = bucket.pop()
            _FASTA_POOL_IDLE_COUNT -= 1
            if bucket:
                _FASTA_POOL.move_to_end(key)
            else:
                _FASTA_POOL.pop(key, None)

    for old in stale:
        _close_handle_quietly(old)

    if handle is None:
        handle = pysam.FastaFile(resolved_reference)

    healthy = True
    try:
        yield handle
    except BaseException:
        healthy = False
        raise
    finally:
        if not healthy or getattr(handle, "closed", False):
            _close_handle_quietly(handle)
        else:
            evicted: list[pysam.FastaFile] = []
            with _HANDLE_POOL_LOCK:
                bucket = _FASTA_POOL.get(key)
                if bucket is None:
                    bucket = []
                    _FASTA_POOL[key] = bucket
                bucket.append(handle)
                _FASTA_POOL.move_to_end(key)
                _FASTA_POOL_IDLE_COUNT += 1
                while _FASTA_POOL_IDLE_COUNT > _FASTA_POOL_MAX_IDLE and _FASTA_POOL:
                    oldest_key, oldest_bucket = next(iter(_FASTA_POOL.items()))
                    evicted.append(oldest_bucket.pop(0))
                    _FASTA_POOL_IDLE_COUNT -= 1
                    if not oldest_bucket:
                        _FASTA_POOL.pop(oldest_key, None)
            for old in evicted:
                _close_handle_quietly(old)


def close_pooled_handles() -> None:
    global _BAM_POOL_IDLE_COUNT, _FASTA_POOL_IDLE_COUNT
    to_close: list[object] = []
    with _HANDLE_POOL_LOCK:
        for bucket in _BAM_POOL.values():
            to_close.extend(bucket)
        _BAM_POOL.clear()
        _BAM_POOL_IDLE_COUNT = 0
        for bucket in _FASTA_POOL.values():
            to_close.extend(bucket)
        _FASTA_POOL.clear()
        _FASTA_POOL_IDLE_COUNT = 0
    for handle in to_close:
        _close_handle_quietly(handle)


atexit.register(close_pooled_handles)


def _pad4(buf: bytearray) -> None:
    rem = len(buf) & 3
    if rem:
        buf.extend(b"\x00" * (4 - rem))


def encode_alignment_tile_binary(tile: AlignmentTile) -> bytes:
    reads = tile["reads"]
    read_count = len(reads)
    alt_cols = tile["alternateColumns"]
    alt_col_count = len(alt_cols)

    chrom_bytes = tile["chrom"].encode("utf-8")
    alt_col_json = (
        json.dumps(alt_cols, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        if alt_col_count > 0
        else b""
    )

    starts = np.empty(read_count, dtype="<u4")
    ends = np.empty(read_count, dtype="<u4")
    bam_flags = np.empty(read_count, dtype="<u2")
    mapqs = np.empty(read_count, dtype=np.uint8)
    mate_starts = np.empty(read_count, dtype="<i4")
    template_lengths = np.empty(read_count, dtype="<i4")

    extra_block_count = 0
    mismatch_count = 0
    read_id_parts: list[bytes] = []
    read_id_offsets = np.empty(read_count + 1, dtype="<u4") if read_count > 0 else None
    read_id_cursor = 0
    if read_id_offsets is not None:
        read_id_offsets[0] = 0

    for i, read in enumerate(reads):
        starts[i] = read["start"]
        ends[i] = read["end"]
        bam_flags[i] = read["flag"]
        mapqs[i] = read["mapq"]
        pair = read.get("pair")
        if pair is not None:
            mate_starts[i] = pair["mateStart"] if "mateStart" in pair else -1
            tlen = int(pair["templateLength"])
            if tlen < -2147483648:
                tlen = -2147483648
            elif tlen > 2147483647:
                tlen = 2147483647
            template_lengths[i] = tlen
        else:
            mate_starts[i] = -1
            template_lengths[i] = 0

        blocks = read.get("blocks")
        if blocks is not None and len(blocks) >= 2:
            extra_block_count += len(blocks)

        mismatches = read.get("mismatches")
        if mismatches:
            mismatch_count += len(mismatches)

        rid_bytes = read["readId"].encode("utf-8")
        read_id_parts.append(rid_bytes)
        read_id_cursor += len(rid_bytes)
        read_id_offsets[i + 1] = read_id_cursor  # type: ignore[index]

    read_id_blob = b"".join(read_id_parts) if read_count > 0 else b""

    block_counts: Optional[np.ndarray] = None
    extra_block_starts: Optional[np.ndarray] = None
    extra_block_ends: Optional[np.ndarray] = None
    if extra_block_count > 0:
        block_counts = np.ones(read_count, dtype="<u2")
        extra_block_starts = np.empty(extra_block_count, dtype="<u4")
        extra_block_ends = np.empty(extra_block_count, dtype="<u4")
        eb_cursor = 0
        for i, read in enumerate(reads):
            blocks = read.get("blocks")
            if blocks is not None and len(blocks) >= 2:
                block_counts[i] = len(blocks)
                for blk in blocks:
                    extra_block_starts[eb_cursor] = blk["start"]
                    extra_block_ends[eb_cursor] = blk["end"]
                    eb_cursor += 1

    mm_offsets: Optional[np.ndarray] = None
    mm_pos: Optional[np.ndarray] = None
    mm_packed: Optional[np.ndarray] = None
    mm_ext_json = b""
    if mismatch_count > 0:
        mm_offsets = np.empty(read_count + 1, dtype="<u4")
        mm_pos = np.empty(mismatch_count, dtype="<u4")
        mm_packed = np.empty(mismatch_count, dtype="<u4")
        mm_ext: dict[str, dict[str, object]] = {}
        mm_offsets[0] = 0
        mm_idx = 0
        for i, read in enumerate(reads):
            mismatches = read.get("mismatches")
            if mismatches:
                for ev in mismatches:
                    mm_pos[mm_idx] = ev["pos"]
                    kind_code = _KIND_CODE[ev["kind"]]
                    ref_base = ev.get("refBase", "")
                    read_base = ev.get("readBase", "")
                    ref_code = _BASE_CODE.get(ref_base, 6)
                    read_code = _BASE_CODE.get(read_base, 6)
                    raw_q = ev.get("baseQ")
                    base_q = 255 if raw_q is None else min(max(int(raw_q), 0), 254)
                    length = int(ev["length"])
                    ext_len = length >= 16383
                    packed_len = 0x3FFF if ext_len else length
                    mm_packed[mm_idx] = (
                        (kind_code & 0x3)
                        | ((ref_code & 0xF) << 2)
                        | ((read_code & 0xF) << 6)
                        | ((base_q & 0xFF) << 10)
                        | ((packed_len & 0x3FFF) << 18)
                    )
                    if ext_len or ref_code == 6 or read_code == 6:
                        ext_entry: dict[str, object] = {}
                        if ext_len:
                            ext_entry["l"] = length
                        if ref_code == 6:
                            ext_entry["r"] = ref_base
                        if read_code == 6:
                            ext_entry["q"] = read_base
                        mm_ext[str(mm_idx)] = ext_entry
                    mm_idx += 1
            mm_offsets[i + 1] = mm_idx
        if mm_ext:
            mm_ext_json = json.dumps(
                mm_ext, separators=(",", ":"), ensure_ascii=False
            ).encode("utf-8")

    flags = 0
    if tile["fine"]:
        flags |= _FLAG_FINE
    if tile["truncated"]:
        flags |= _FLAG_TRUNCATED
    if extra_block_count > 0:
        flags |= _FLAG_HAS_MULTI_BLOCKS
    if mismatch_count > 0:
        flags |= _FLAG_HAS_MISMATCHES

    out = bytearray()
    out.extend(
        _DFAT_HEADER_STRUCT.pack(
            _DFAT_MAGIC,
            _DFAT_VERSION,
            int(tile["level"]),
            int(tile["tileIndex"]),
            max(0, int(tile["start"])),
            max(0, int(tile["end"])),
            read_count,
            int(tile["sourceCount"]),
            flags,
            extra_block_count,
            mismatch_count,
            alt_col_count,
            len(chrom_bytes),
            len(read_id_blob),
            len(mm_ext_json),
            len(alt_col_json),
        )
    )

    if read_count > 0:
        out.extend(starts.tobytes())
        out.extend(ends.tobytes())
        out.extend(bam_flags.tobytes())
        _pad4(out)
        out.extend(mapqs.tobytes())
        _pad4(out)
        out.extend(mate_starts.tobytes())
        out.extend(template_lengths.tobytes())

    if extra_block_count > 0:
        out.extend(block_counts.tobytes())  # type: ignore[union-attr]
        _pad4(out)
        out.extend(extra_block_starts.tobytes())  # type: ignore[union-attr]
        out.extend(extra_block_ends.tobytes())  # type: ignore[union-attr]

    if mismatch_count > 0:
        out.extend(mm_offsets.tobytes())  # type: ignore[union-attr]
        out.extend(mm_pos.tobytes())  # type: ignore[union-attr]
        out.extend(mm_packed.tobytes())  # type: ignore[union-attr]
        if mm_ext_json:
            out.extend(mm_ext_json)
            _pad4(out)

    if read_count > 0:
        out.extend(read_id_offsets.tobytes())  # type: ignore[union-attr]
        if read_id_blob:
            out.extend(read_id_blob)
            _pad4(out)

    if chrom_bytes:
        out.extend(chrom_bytes)
        _pad4(out)

    if alt_col_json:
        out.extend(alt_col_json)
        _pad4(out)

    return bytes(out)


def _read_number(read: pysam.AlignedSegment) -> Literal[1, 2] | None:
    if read.is_read1:
        return 1
    if read.is_read2:
        return 2
    return None


def _pair_metadata(read: pysam.AlignedSegment) -> AlignmentReadPair | None:
    if not read.is_paired:
        return None
    pair: AlignmentReadPair = {
        "paired": True,
        "properPair": bool(read.is_proper_pair),
        "mateUnmapped": bool(read.mate_is_unmapped),
        "mateReverse": bool(read.mate_is_reverse),
        "templateLength": int(read.template_length),
    }
    read_number = _read_number(read)
    if read_number is not None:
        pair["readNumber"] = read_number
    if (
        not read.mate_is_unmapped
        and read.next_reference_start >= 0
        and read.next_reference_id == read.reference_id
    ):
        pair["mateStart"] = int(read.next_reference_start)
    return pair


def _edit_distance(read: pysam.AlignedSegment) -> int | None:
    if not read.has_tag("NM"):
        return None
    value = read.get_tag("NM")
    return int(value) if isinstance(value, (int, float)) else None


def _base_quality(read: pysam.AlignedSegment, query_pos: int) -> int | None:
    qualities = read.query_qualities
    if qualities is None or query_pos < 0 or query_pos >= len(qualities):
        return None
    return int(qualities[query_pos])


def _mean_base_quality(
    read: pysam.AlignedSegment, query_start: int, length: int
) -> int | None:
    qualities = read.query_qualities
    if qualities is None or length <= 0:
        return None
    selected = qualities[query_start : query_start + length]
    if len(selected) != length:
        return None
    return int(round(sum(selected) / length))


def _insertion_events(read: pysam.AlignedSegment) -> list[AlignmentMismatch]:
    query = (read.query_sequence or "").upper()
    ref_pos = int(read.reference_start)
    query_pos = 0
    events: list[AlignmentMismatch] = []
    for operation, length in read.cigartuples or ():
        if operation in (0, 7, 8):
            ref_pos += length
            query_pos += length
        elif operation == 1:
            inserted = query[query_pos : query_pos + length]
            if inserted:
                event: AlignmentMismatch = {
                    "pos": ref_pos,
                    "kind": "ins",
                    "length": length,
                    "readBase": inserted,
                }
                quality = _mean_base_quality(read, query_pos, length)
                if quality is not None:
                    event["baseQ"] = quality
                events.append(event)
            query_pos += length
        elif operation in (2, 3):
            ref_pos += length
        elif operation == 4:
            query_pos += length
        elif operation in (5, 6):
            continue
    return events


def _events_from_md(
    read: pysam.AlignedSegment,
    *,
    edit_distance: int | None = None,
) -> list[AlignmentMismatch]:
    if (edit_distance if edit_distance is not None else _edit_distance(read)) == 0:
        return []
    if not read.has_tag("MD"):
        return []
    md_raw = read.get_tag("MD")
    if not isinstance(md_raw, str):
        return []
    tuples = read.cigartuples
    if not tuples:
        return []

    query = (read.query_sequence or "").upper()
    qlen = len(query)
    qualities = read.query_qualities
    qual_len = len(qualities) if qualities is not None else 0

    tokens = _MD_TOKEN_RE.findall(md_raw)
    tok_i = 0
    tok_n = len(tokens)
    md_match_rem = 0
    md_del_str = ""
    md_del_pos = 0

    ref_pos = int(read.reference_start)
    query_pos = 0
    events: list[AlignmentMismatch] = []

    del_start: int | None = None
    del_end = 0
    del_chunks: list[str] = []

    def flush_del() -> None:
        nonlocal del_start, del_end, del_chunks
        if del_start is not None and del_chunks:
            ref_bases = "".join(del_chunks)
            events.append(
                {
                    "pos": del_start,
                    "kind": "del",
                    "length": len(ref_bases),
                    "refBase": ref_bases,
                }
            )
        del_start = None
        del_end = 0
        del_chunks = []

    for operation, length in tuples:
        if operation in (0, 7, 8):
            if del_start is not None:
                flush_del()
            md_del_str = ""
            md_del_pos = 0
            rem = length
            while rem > 0:
                if md_match_rem > 0:
                    take = rem if rem < md_match_rem else md_match_rem
                    ref_pos += take
                    query_pos += take
                    rem -= take
                    md_match_rem -= take
                    continue
                if tok_i >= tok_n:
                    ref_pos += rem
                    query_pos += rem
                    break
                tok = tokens[tok_i]
                tok_i += 1
                first = tok[0]
                if "0" <= first <= "9":
                    md_match_rem = int(tok)
                elif first == "^":
                    continue
                else:
                    if query_pos < qlen:
                        event: AlignmentMismatch = {
                            "pos": ref_pos,
                            "kind": "sub",
                            "length": 1,
                            "refBase": first.upper(),
                            "readBase": query[query_pos],
                        }
                        if qualities is not None and query_pos < qual_len:
                            event["baseQ"] = int(qualities[query_pos])
                        events.append(event)
                    ref_pos += 1
                    query_pos += 1
                    rem -= 1
        elif operation == 1:
            if del_start is not None:
                flush_del()
            inserted = query[query_pos : query_pos + length]
            if inserted:
                event = {
                    "pos": ref_pos,
                    "kind": "ins",
                    "length": length,
                    "readBase": inserted,
                }
                if (
                    qualities is not None
                    and length > 0
                    and query_pos + length <= qual_len
                ):
                    event["baseQ"] = int(
                        round(sum(qualities[query_pos : query_pos + length]) / length)
                    )
                events.append(event)
            query_pos += length
        elif operation == 2:
            del_rem = length
            cur_pos = ref_pos
            while del_rem > 0:
                if md_del_pos >= len(md_del_str):
                    md_del_str = ""
                    md_del_pos = 0
                    while tok_i < tok_n:
                        tok = tokens[tok_i]
                        first = tok[0]
                        if "0" <= first <= "9":
                            val = int(tok)
                            tok_i += 1
                            if val > 0:
                                md_match_rem = val
                                break
                        elif first == "^":
                            tok_i += 1
                            md_del_str = tok[1:].upper()
                            md_del_pos = 0
                            break
                        else:
                            break
                    if not md_del_str:
                        break
                avail = len(md_del_str) - md_del_pos
                take = del_rem if del_rem < avail else avail
                chunk = md_del_str[md_del_pos : md_del_pos + take]
                md_del_pos += take
                if del_start is None or cur_pos != del_end:
                    if del_start is not None:
                        flush_del()
                    del_start = cur_pos
                del_chunks.append(chunk)
                cur_pos += take
                del_end = cur_pos
                del_rem -= take
            ref_pos += length
        elif operation == 3:
            if del_start is not None:
                flush_del()
            md_del_str = ""
            md_del_pos = 0
            ref_pos += length
        elif operation == 4:
            if del_start is not None:
                flush_del()
            query_pos += length
        elif operation in (5, 6):
            continue

    if del_start is not None:
        flush_del()
    events.sort(
        key=lambda event: (event["pos"], event["kind"], event.get("readBase", ""))
    )
    return events


def _events_from_reference(
    read: pysam.AlignedSegment,
    *,
    reference_start: int,
    reference_sequence: str,
) -> list[AlignmentMismatch]:
    if _edit_distance(read) == 0:
        return []

    query = (read.query_sequence or "").upper()
    qlen = len(query)
    qualities = read.query_qualities
    qual_len = len(qualities) if qualities is not None else 0
    ref_len = len(reference_sequence)
    ref_pos = int(read.reference_start)
    query_pos = 0
    events: list[AlignmentMismatch] = []
    for operation, length in read.cigartuples or ():
        if operation in (0, 7, 8):
            block_ref_index = ref_pos - reference_start
            if (
                block_ref_index >= 0
                and block_ref_index + length <= ref_len
                and query_pos + length <= qlen
                and reference_sequence[block_ref_index : block_ref_index + length]
                == query[query_pos : query_pos + length]
            ):
                ref_pos += length
                query_pos += length
                continue
            for offset in range(length):
                ref_index = ref_pos + offset - reference_start
                read_index = query_pos + offset
                if ref_index < 0 or ref_index >= ref_len or read_index >= qlen:
                    continue
                ref_base = reference_sequence[ref_index]
                read_base = query[read_index]
                if ref_base == read_base:
                    continue
                event: AlignmentMismatch = {
                    "pos": ref_pos + offset,
                    "kind": "sub",
                    "length": 1,
                    "refBase": ref_base,
                    "readBase": read_base,
                }
                if qualities is not None and read_index < qual_len:
                    event["baseQ"] = int(qualities[read_index])
                events.append(event)
            ref_pos += length
            query_pos += length
        elif operation == 1:
            inserted = query[query_pos : query_pos + length]
            if inserted:
                event = {
                    "pos": ref_pos,
                    "kind": "ins",
                    "length": length,
                    "readBase": inserted,
                }
                if (
                    qualities is not None
                    and length > 0
                    and query_pos + length <= qual_len
                ):
                    event["baseQ"] = int(
                        round(sum(qualities[query_pos : query_pos + length]) / length)
                    )
                events.append(event)
            query_pos += length
        elif operation == 2:
            ref_index = ref_pos - reference_start
            deleted = reference_sequence[ref_index : ref_index + length]
            event = {
                "pos": ref_pos,
                "kind": "del",
                "length": length,
            }
            if len(deleted) == length:
                event["refBase"] = deleted
            events.append(event)
            ref_pos += length
        elif operation == 3:
            ref_pos += length
        elif operation == 4:
            query_pos += length
        elif operation in (5, 6):
            continue
    return events


def _needs_reference_fallback(read: pysam.AlignedSegment) -> bool:
    return _edit_distance(read) != 0 and not read.has_tag("MD")


def _reference_blocks(read: pysam.AlignedSegment) -> list[AlignmentReadBlock]:
    start = int(read.reference_start)
    end = int(read.reference_end) if read.reference_end is not None else start
    tuples = read.cigartuples
    if not tuples:
        return [{"start": start, "end": end}]
    ref = start
    block_start: int | None = None
    blocks: list[AlignmentReadBlock] = []
    for operation, length in tuples:
        if operation in (0, 2, 7, 8):
            if block_start is None:
                block_start = ref
            ref += length
        elif operation == 3:
            if block_start is not None and ref > block_start:
                blocks.append({"start": block_start, "end": ref})
            ref += length
            block_start = None
        elif operation == 1:
            continue
    if block_start is not None and ref > block_start:
        blocks.append({"start": block_start, "end": ref})
    return blocks or [{"start": start, "end": end}]


def _read_payload(
    read: pysam.AlignedSegment,
    events: list[AlignmentMismatch],
    *,
    blocks: list[AlignmentReadBlock] | None = None,
) -> AlignmentRead:
    payload: AlignmentRead = {
        "start": int(read.reference_start),
        "end": int(read.reference_end),
        "strand": "-" if read.is_reverse else "+",
        "mapq": int(read.mapping_quality),
        "readId": read.query_name,
        "flag": int(read.flag),
        "blocks": blocks if blocks is not None else _reference_blocks(read),
    }
    pair = _pair_metadata(read)
    if pair is not None:
        payload["pair"] = pair
    if events:
        payload["mismatches"] = events
    return payload


def _phred_probability(quality: int) -> float:
    if 0 <= quality < 256:
        return _PHRED_TABLE[quality]
    if quality <= 0 or quality == _UNKNOWN_MAPPING_QUALITY:
        return 0.0
    return 1.0 - math.pow(10.0, -min(quality, 93) / 10.0)


def _usable_for_aggregate(read: pysam.AlignedSegment) -> bool:
    return (
        not read.is_unmapped
        and not read.is_secondary
        and not read.is_supplementary
        and not read.is_duplicate
        and not read.is_qcfail
        and read.reference_end is not None
        and _phred_probability(int(read.mapping_quality)) > 0
    )


def _alternate_columns(
    reads_with_events: list[tuple[pysam.AlignedSegment, list[AlignmentMismatch]]],
    *,
    start: int,
    end: int,
    check_cancelled: Callable[[], None] | None = None,
    blocks_cache: list[list[AlignmentReadBlock] | None] | None = None,
) -> list[AlignmentAlternateColumn]:
    span = max(0, end - start)
    if span == 0:
        return []

    for _, events in reads_with_events:
        if check_cancelled is not None:
            check_cancelled()
        if events:
            break
    else:
        return []

    depth_diff = np.zeros(span + 1, dtype=np.float64)
    count_diff = np.zeros(span + 1, dtype=np.int32)
    support: dict[
        tuple[int, str, int, str, str],
        _AlternateAccumulator,
    ] = {}

    for read_idx, (read, events) in enumerate(reads_with_events):
        if check_cancelled is not None:
            check_cancelled()
        if not _usable_for_aggregate(read):
            continue
        map_weight = _phred_probability(int(read.mapping_quality))
        if blocks_cache is not None:
            blocks = blocks_cache[read_idx]
            if blocks is None:
                blocks = _reference_blocks(read)
                blocks_cache[read_idx] = blocks
        else:
            blocks = _reference_blocks(read)
        for block in blocks:
            read_start = max(start, block["start"])
            read_end = min(end, block["end"])
            if read_end > read_start:
                lo = read_start - start
                hi = read_end - start
                depth_diff[lo] += map_weight
                depth_diff[hi] -= map_weight
                count_diff[lo] += 1
                count_diff[hi] -= 1

        for event in events:
            pos = event["pos"]
            if pos < start or pos >= end:
                continue
            base_weight = (
                _phred_probability(event["baseQ"]) if "baseQ" in event else 1.0
            )
            event_weight = map_weight * base_weight
            key = (
                pos,
                event["kind"],
                event["length"],
                event.get("refBase", ""),
                event.get("readBase", ""),
            )
            accumulator = support.get(key)
            if accumulator is None:
                support[key] = {
                    "supportingReadCount": 1,
                    "weightedSupport": event_weight,
                }
            else:
                accumulator["supportingReadCount"] += 1
                accumulator["weightedSupport"] += event_weight

    if check_cancelled is not None:
        check_cancelled()
    weighted_depths = np.cumsum(depth_diff[:span])
    covering_counts = np.cumsum(count_diff[:span])
    if check_cancelled is not None:
        check_cancelled()

    accepted: list[AlignmentAlternateColumn] = []
    for key, accumulator in support.items():
        if check_cancelled is not None:
            check_cancelled()
        pos, kind, length, ref_base, read_base = key
        offset = pos - start
        weighted_depth = float(weighted_depths[offset])
        weighted_support = accumulator["weightedSupport"]
        weighted_fraction = (
            weighted_support / weighted_depth if weighted_depth > 0 else 0.0
        )
        if (
            accumulator["supportingReadCount"] < ALT_GUIDE_MIN_SUPPORTING_READS
            or weighted_fraction < ALT_GUIDE_MIN_WEIGHTED_FRACTION
        ):
            continue
        column: AlignmentAlternateColumn = {
            "pos": pos,
            "kind": kind,  # type: ignore[typeddict-item]
            "length": length,
            "coveringReadCount": int(covering_counts[offset]),
            "supportingReadCount": accumulator["supportingReadCount"],
            "weightedDepth": round(weighted_depth, 6),
            "weightedSupport": round(weighted_support, 6),
            "weightedFraction": round(weighted_fraction, 6),
        }
        if ref_base:
            column["refBase"] = ref_base
        if read_base:
            column["readBase"] = read_base
        accepted.append(column)

    accepted.sort(
        key=lambda column: (
            column["pos"],
            column["kind"],
            column.get("readBase", ""),
            column.get("refBase", ""),
        )
    )
    return accepted


def _detail_tags(read: pysam.AlignedSegment) -> dict[str, object]:
    tags: dict[str, object] = {}
    for tag in _DETAIL_TAGS:
        if not read.has_tag(tag):
            continue
        value = read.get_tag(tag)
        if isinstance(value, (str, int, float, bool)) or value is None:
            tags[tag] = value
        elif hasattr(value, "tolist"):
            tags[tag] = value.tolist()
        else:
            tags[tag] = str(value)
    return tags


def alignment_tile(
    bam_path: str,
    chrom: str,
    start: int,
    end: int,
    *,
    level: int,
    tile_index: int,
    index_path: Optional[str] = None,
    reference_fasta: Optional[str] = None,
    guides_only: bool = False,
    opened_alignment: pysam.AlignmentFile | None = None,
    check_cancelled: Callable[[], None] | None = None,
) -> AlignmentTile:
    if check_cancelled is not None:
        check_cancelled()
    empty: AlignmentTile = {
        "chrom": chrom,
        "level": level,
        "tileIndex": tile_index,
        "start": start,
        "end": end,
        "reads": [],
        "alternateColumns": [],
        "count": 0,
        "sourceCount": 0,
        "fine": is_fine_level(level),
        "truncated": False,
    }
    if not is_fine_level(level) or end <= start:
        return empty

    if opened_alignment is None:
        resolved = _resolve_bam_path(bam_path)
        if not _is_remote_bam(resolved) and not Path(resolved).is_file():
            raise BamNotFoundError(f"BAM not found: {bam_path}")
        resolved_index = _resolve_index_path(index_path)
    else:
        resolved = bam_path
        resolved_index = index_path
    resolved_reference = _resolve_reference_path(reference_fasta)

    aligned_reads: list[tuple[pysam.AlignedSegment, int | None, bool]] = []
    fallback_reads: list[pysam.AlignedSegment] = []
    reader = (
        nullcontext(opened_alignment)
        if opened_alignment is not None
        else borrow_local_alignment(resolved, resolved_index, resolved_reference)
    )
    with reader as bam:
        for read in bam.fetch(chrom, start, end):
            if check_cancelled is not None:
                check_cancelled()
            if (
                read.is_unmapped
                or read.is_secondary
                or read.is_supplementary
                or read.reference_end is None
            ):
                continue
            nm = _edit_distance(read)
            has_md = False if nm == 0 else read.has_tag("MD")
            aligned_reads.append((read, nm, has_md))
            if nm != 0 and not has_md:
                fallback_reads.append(read)

    reference_start = 0
    reference_sequence = ""
    if fallback_reads:
        if resolved_reference is None:
            raise ReferenceNotFoundError(
                "alignment differences require a matching reference FASTA "
                "when BAM records do not carry MD tags"
            )
        reference_start = min(int(read.reference_start) for read in fallback_reads)
        reference_end = max(
            int(read.reference_end or read.reference_start) for read in fallback_reads
        )
        with _borrow_local_fasta(resolved_reference) as reference:
            reference_sequence = reference.fetch(
                chrom, reference_start, reference_end
            ).upper()
        if check_cancelled is not None:
            check_cancelled()

    reads_with_events: list[tuple[pysam.AlignedSegment, list[AlignmentMismatch]]] = []
    for read, nm, has_md in aligned_reads:
        if check_cancelled is not None:
            check_cancelled()
        if nm == 0:
            events: list[AlignmentMismatch] = []
        elif has_md:
            events = _events_from_md(read, edit_distance=nm)
        else:
            events = _events_from_reference(
                read,
                reference_start=reference_start,
                reference_sequence=reference_sequence,
            )
        reads_with_events.append((read, events))

    blocks_cache: list[list[AlignmentReadBlock] | None] = [None] * len(
        reads_with_events
    )
    alternate_columns = _alternate_columns(
        reads_with_events,
        start=start,
        end=end,
        check_cancelled=check_cancelled,
        blocks_cache=blocks_cache,
    )
    if guides_only:
        truncated = False
        reads: list[AlignmentRead] = []
    else:
        total = len(reads_with_events)
        truncated = total > READ_TILE_MAX_RECORDS
        stride = math.ceil(total / READ_TILE_MAX_RECORDS) if truncated else 1
        reads = []
        for idx in range(0, total, stride):
            if check_cancelled is not None:
                check_cancelled()
            read, events = reads_with_events[idx]
            reads.append(_read_payload(read, events, blocks=blocks_cache[idx]))

    if check_cancelled is not None:
        check_cancelled()

    return {
        "chrom": chrom,
        "level": level,
        "tileIndex": tile_index,
        "start": start,
        "end": end,
        "reads": reads,
        "alternateColumns": alternate_columns,
        "count": len(reads),
        "sourceCount": len(reads_with_events),
        "fine": True,
        "truncated": truncated,
    }


_DEFAULT_ALIGNMENT_TILE = alignment_tile


def read_single_read_metadata(
    bam_path: str,
    chrom: str,
    *,
    read_id: str,
    reference_start: int,
    flag: int,
    read_number: Literal[1, 2] | None = None,
    index_path: Optional[str] = None,
    reference_fasta: Optional[str] = None,
) -> AlignmentReadMetadata:
    resolved = _resolve_bam_path(bam_path)
    if not _is_remote_bam(resolved) and not Path(resolved).is_file():
        raise BamNotFoundError(f"BAM not found: {bam_path}")
    resolved_index = _resolve_index_path(index_path)
    resolved_reference = _resolve_reference_path(reference_fasta)

    with borrow_local_alignment(resolved, resolved_index, resolved_reference) as bam:
        for read in bam.fetch(chrom, reference_start, reference_start + 1):
            if (
                read.is_unmapped
                or read.is_secondary
                or read.is_supplementary
                or read.reference_end is None
                or read.query_name != read_id
                or int(read.reference_start) != reference_start
                or int(read.flag) != flag
                or (read_number is not None and _read_number(read) != read_number)
            ):
                continue
            metadata: AlignmentReadMetadata = {
                "readId": read.query_name,
                "chrom": chrom,
                "start": int(read.reference_start),
                "end": int(read.reference_end),
                "strand": "-" if read.is_reverse else "+",
                "mapq": int(read.mapping_quality),
                "flag": int(read.flag),
                "cigar": read.cigarstring or "",
                "seq": (read.query_sequence or "").upper(),
                "tags": _detail_tags(read),
            }
            if read.query_qualities is not None:
                metadata["baseQualities"] = [
                    int(score) for score in read.query_qualities
                ]
            pair = _pair_metadata(read)
            if pair is not None:
                metadata["pair"] = pair
            return metadata

    raise ReadNotFoundError(
        f"read alignment not found for {read_id!r} at {chrom}:{reference_start} flag={flag}"
    )
