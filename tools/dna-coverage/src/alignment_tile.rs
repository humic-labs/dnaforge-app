use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read as IoRead, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::UNIX_EPOCH;

use rust_htslib::bam::{self, record::Aux, IndexedReader, Read as BamRead};
use rust_htslib::faidx;
use serde::{Deserialize, Serialize};

use crate::{coverage_tile_with_reader, open_indexed_reader};

pub const DFAT_MAGIC: u32 = 0x5441_4644;
pub const DFAT_VERSION: u32 = 1;
pub const READ_TILE_MAX_RECORDS: usize = 100_000;
pub const ALT_GUIDE_MIN_SUPPORTING_READS: u32 = 3;
pub const ALT_GUIDE_MIN_WEIGHTED_FRACTION: f64 = 0.20;

const FLAG_FINE: u32 = 1 << 0;
const FLAG_TRUNCATED: u32 = 1 << 1;
const FLAG_HAS_MULTI_BLOCKS: u32 = 1 << 2;
const FLAG_HAS_MISMATCHES: u32 = 1 << 3;

const TILE_PX: i128 = 1024;
const FINE_MAX_LEVEL: u32 = 8;
const LRU_CAPACITY: usize = 8;
const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;

const STATUS_OK_BINARY: u8 = 0;
const STATUS_OK_JSON: u8 = 1;
const STATUS_ERR_JSON: u8 = 2;

const BAM_FPAIRED: u16 = 0x1;
const BAM_FMUNMAP: u16 = 0x8;
const BAM_FQCFAIL: u16 = 0x200;
const BAM_FDUP: u16 = 0x400;

#[derive(Debug, Clone)]
pub enum TileError {
    BamNotFound(String),
    IndexNotFound(String),
    ReferenceRequired(String),
    TruncatedAlignment(String),
    InvalidRequest(String),
    Internal(String),
}

impl TileError {
    pub fn code(&self) -> &'static str {
        match self {
            TileError::BamNotFound(_) => "BAM_NOT_FOUND",
            TileError::IndexNotFound(_) => "INDEX_NOT_FOUND",
            TileError::ReferenceRequired(_) => "REFERENCE_REQUIRED",
            TileError::TruncatedAlignment(_) => "TRUNCATED_ALIGNMENT",
            TileError::InvalidRequest(_) => "INVALID_REQUEST",
            TileError::Internal(_) => "INTERNAL_ERROR",
        }
    }

    pub fn message(&self) -> &str {
        match self {
            TileError::BamNotFound(m)
            | TileError::IndexNotFound(m)
            | TileError::ReferenceRequired(m)
            | TileError::TruncatedAlignment(m)
            | TileError::InvalidRequest(m)
            | TileError::Internal(m) => m,
        }
    }
}

impl std::fmt::Display for TileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code(), self.message())
    }
}

impl std::error::Error for TileError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum MismatchKind {
    Sub = 0,
    Ins = 1,
    Del = 2,
}

impl MismatchKind {
    fn as_str(self) -> &'static str {
        match self {
            MismatchKind::Sub => "sub",
            MismatchKind::Ins => "ins",
            MismatchKind::Del => "del",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MismatchEvent {
    pub pos: u32,
    pub kind: MismatchKind,
    pub length: u32,
    pub ref_base: String,
    pub read_base: String,
    pub base_q: Option<u8>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AlignmentAlternateColumn {
    pub pos: u32,
    pub kind: &'static str,
    pub length: u32,
    pub covering_read_count: u32,
    pub supporting_read_count: u32,
    pub weighted_depth: f64,
    pub weighted_support: f64,
    pub weighted_fraction: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ref_base: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_base: Option<String>,
}

#[derive(Debug, Clone)]
struct ParsedRead {
    start: u32,
    end: u32,
    flag: u16,
    mapq: u8,
    mate_start: i32,
    template_length: i32,
    qname_start: usize,
    qname_end: usize,
    block_start: usize,
    block_end: usize,
    mm_start: usize,
    mm_end: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FileStamp {
    path: PathBuf,
    size: u64,
    mtime_ns: i128,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct BamCacheKey {
    bam: FileStamp,
    index: Option<FileStamp>,
    reference: Option<FileStamp>,
}

struct CachedBam {
    key: BamCacheKey,
    reader: IndexedReader,
    is_cram: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct FastaCacheKey {
    fasta: FileStamp,
    fai: FileStamp,
}

struct CachedFasta {
    key: FastaCacheKey,
    reader: faidx::Reader,
}

pub struct WorkerReaderCache {
    bams: Vec<CachedBam>,
    fastas: Vec<CachedFasta>,
}

impl Default for WorkerReaderCache {
    fn default() -> Self {
        Self::new()
    }
}

impl WorkerReaderCache {
    pub fn new() -> Self {
        Self {
            bams: Vec::with_capacity(LRU_CAPACITY),
            fastas: Vec::with_capacity(LRU_CAPACITY),
        }
    }

    fn get_bam(
        &mut self,
        bam_path: &Path,
        index_path: Option<&Path>,
        reference_fasta: Option<&Path>,
    ) -> Result<(&mut IndexedReader, bool), TileError> {
        let bam_stamp = file_stamp(bam_path).map_err(|_| {
            TileError::BamNotFound(format!("BAM not found: {}", bam_path.display()))
        })?;
        let index_stamp = match index_path {
            Some(path) => Some(file_stamp(path).map_err(|_| {
                TileError::IndexNotFound(format!("index not found: {}", path.display()))
            })?),
            None => None,
        };
        let reference_stamp = match reference_fasta {
            Some(path) => {
                let ref_s = file_stamp(path).map_err(|_| {
                    TileError::ReferenceRequired(format!(
                        "reference FASTA not found: {}",
                        path.display()
                    ))
                })?;
                let fai_path = fai_path_for(path);
                let _ = file_stamp(&fai_path).map_err(|_| {
                    TileError::ReferenceRequired(format!(
                        "reference FASTA index (.fai) missing for {}",
                        path.display()
                    ))
                })?;
                Some(ref_s)
            }
            None => None,
        };

        let key = BamCacheKey {
            bam: bam_stamp,
            index: index_stamp,
            reference: reference_stamp,
        };

        if let Some(pos) = self.bams.iter().position(|entry| entry.key == key) {
            let entry = self.bams.remove(pos);
            self.bams.push(entry);
            let last = self.bams.last_mut().expect("non-empty cache");
            return Ok((&mut last.reader, last.is_cram));
        }

        let is_cram = is_cram_file(bam_path);
        if is_cram && reference_fasta.is_none() {
            return Err(TileError::ReferenceRequired(format!(
                "CRAM {} needs a reference FASTA to decode any slice",
                bam_path.display()
            )));
        }

        let reader = open_indexed_reader(
            bam_path,
            index_path,
            if is_cram { reference_fasta } else { None },
            1,
        )
        .map_err(classify_hts_error)?;

        if self.bams.len() >= LRU_CAPACITY {
            self.bams.remove(0);
        }
        self.bams.push(CachedBam {
            key,
            reader,
            is_cram,
        });
        let last = self.bams.last_mut().expect("non-empty cache");
        Ok((&mut last.reader, last.is_cram))
    }

    fn get_fasta(&mut self, reference_fasta: &Path) -> Result<&faidx::Reader, TileError> {
        let fasta_stamp = file_stamp(reference_fasta).map_err(|_| {
            TileError::ReferenceRequired(format!(
                "reference FASTA not found: {}",
                reference_fasta.display()
            ))
        })?;
        let fai_path = fai_path_for(reference_fasta);
        let fai_stamp = file_stamp(&fai_path).map_err(|_| {
            TileError::ReferenceRequired(format!(
                "reference FASTA index (.fai) missing for {}",
                reference_fasta.display()
            ))
        })?;
        let key = FastaCacheKey {
            fasta: fasta_stamp,
            fai: fai_stamp,
        };

        if let Some(pos) = self.fastas.iter().position(|entry| entry.key == key) {
            let entry = self.fastas.remove(pos);
            self.fastas.push(entry);
            return Ok(&self.fastas.last().expect("non-empty cache").reader);
        }

        let reader = faidx::Reader::from_path(reference_fasta).map_err(|err| {
            TileError::ReferenceRequired(format!(
                "failed to open reference FASTA {}: {err}",
                reference_fasta.display()
            ))
        })?;
        if self.fastas.len() >= LRU_CAPACITY {
            self.fastas.remove(0);
        }
        self.fastas.push(CachedFasta { key, reader });
        Ok(&self.fastas.last().expect("non-empty cache").reader)
    }
}

fn fai_path_for(reference_fasta: &Path) -> PathBuf {
    let mut os = OsString::from(reference_fasta.as_os_str());
    os.push(".fai");
    PathBuf::from(os)
}

fn file_stamp(path: &Path) -> io::Result<FileStamp> {
    let meta = fs::metadata(path)?;
    if !meta.is_file() {
        return Err(io::Error::new(io::ErrorKind::NotFound, "not a file"));
    }
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as i128)
        .unwrap_or(0);
    Ok(FileStamp {
        path: path.to_path_buf(),
        size: meta.len(),
        mtime_ns,
    })
}

fn is_cram_file(path: &Path) -> bool {
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let mut magic = [0u8; 4];
    file.read_exact(&mut magic).is_ok() && &magic == b"CRAM"
}

fn classify_hts_error(err: impl std::fmt::Display) -> TileError {
    let msg = err.to_string();
    let lower = msg.to_ascii_lowercase();
    if lower.contains("truncated") {
        TileError::TruncatedAlignment(msg)
    } else {
        TileError::Internal(msg)
    }
}

fn is_fine_level(level: u32) -> bool {
    level <= FINE_MAX_LEVEL
}

fn tile_bp_span(
    level: u32,
    tile_index: u32,
    chrom_len: i64,
    chrom_global_start: i64,
) -> (i64, i64) {
    if level >= 50 {
        let start = if tile_index == 0 {
            (-i128::from(chrom_global_start)).max(0)
        } else {
            i128::from(chrom_len)
        };
        let end = i128::from(chrom_len).max(start);
        return (start as i64, end as i64);
    }
    let tile_span = TILE_PX << level;
    let g_start = i128::from(tile_index) * tile_span;
    let g_end = (i128::from(tile_index) + 1) * tile_span;
    let offset = i128::from(chrom_global_start);
    let start = (g_start - offset).max(0);
    let end = (g_end - offset).min(i128::from(chrom_len)).max(start);
    (start as i64, end as i64)
}

fn phred_table() -> [f64; 256] {
    let mut table = [0.0_f64; 256];
    let mut q = 1usize;
    while q < 255 {
        let clamped = if q > 93 { 93 } else { q };
        table[q] = 1.0 - 10.0_f64.powf(-(clamped as f64) / 10.0);
        q += 1;
    }
    table
}

fn round6(value: f64) -> f64 {
    let rounded = (value * 1_000_000.0).round_ties_even() / 1_000_000.0;
    if rounded == 0.0 {
        0.0
    } else {
        rounded
    }
}

fn edit_distance(record: &bam::Record) -> Option<i64> {
    match record.aux(b"NM") {
        Ok(Aux::I8(v)) => Some(i64::from(v)),
        Ok(Aux::U8(v)) => Some(i64::from(v)),
        Ok(Aux::I16(v)) => Some(i64::from(v)),
        Ok(Aux::U16(v)) => Some(i64::from(v)),
        Ok(Aux::I32(v)) => Some(i64::from(v)),
        Ok(Aux::U32(v)) => Some(i64::from(v)),
        Ok(Aux::Float(v)) => Some(v as i64),
        Ok(Aux::Double(v)) => Some(v as i64),
        _ => None,
    }
}

fn md_tag(record: &bam::Record) -> Option<&[u8]> {
    match record.aux(b"MD") {
        Ok(Aux::String(s)) => Some(s.as_bytes()),
        _ => None,
    }
}

fn has_qualities(qual: &[u8]) -> bool {
    !qual.is_empty() && qual[0] != 255
}

fn mean_base_quality(qual: &[u8], has_qual: bool, query_start: usize, length: usize) -> Option<u8> {
    if !has_qual || length == 0 {
        return None;
    }
    let end = query_start.checked_add(length)?;
    if end > qual.len() {
        return None;
    }
    let sum: u64 = qual[query_start..end].iter().map(|&q| u64::from(q)).sum();
    let mean = (sum as f64) / (length as f64);
    Some(mean.round_ties_even() as u8)
}

fn decode_query_slice(seq: &bam::record::Seq<'_>, start: usize, len: usize) -> String {
    let end = start.saturating_add(len).min(seq.len());
    if start >= end {
        return String::new();
    }
    let mut out = String::with_capacity(end - start);
    for idx in start..end {
        out.push(seq[idx] as char);
    }
    out
}

fn reference_end_and_blocks(record: &bam::Record, blocks_out: &mut Vec<(u32, u32)>) -> Option<i64> {
    let start = record.pos();
    let raw_cigar = record.raw_cigar();
    if start < 0 || raw_cigar.is_empty() {
        return None;
    }
    let initial_len = blocks_out.len();
    let mut ref_pos = start;
    let mut block_start: Option<i64> = None;
    let mut rlen: i64 = 0;

    for &entry in raw_cigar {
        let op = entry & 0xF;
        let len = i64::from(entry >> 4);
        match op {
            0 | 2 | 7 | 8 => {
                if block_start.is_none() {
                    block_start = Some(ref_pos);
                }
                ref_pos += len;
                rlen += len;
            }
            3 => {
                if let Some(bs) = block_start {
                    if ref_pos > bs {
                        blocks_out.push((bs as u32, ref_pos as u32));
                    }
                }
                ref_pos += len;
                rlen += len;
                block_start = None;
            }
            _ => {}
        }
    }
    if let Some(bs) = block_start {
        if ref_pos > bs {
            blocks_out.push((bs as u32, ref_pos as u32));
        }
    }
    let ref_end = start + if rlen > 0 { rlen } else { 1 };
    if blocks_out.len() == initial_len {
        blocks_out.push((start as u32, ref_end as u32));
    }
    Some(ref_end)
}

fn events_from_md(record: &bam::Record, md: &[u8], out: &mut Vec<MismatchEvent>) {
    let start_len = out.len();
    let seq = record.seq();
    let seq_len = seq.len();
    let qual = record.qual();
    let has_qual = has_qualities(qual);
    let raw_cigar = record.raw_cigar();

    let mut ref_pos = record.pos();
    let mut query_pos: usize = 0;
    let mut md_i: usize = 0;
    let mut md_match_rem: usize = 0;
    let mut md_del_active = false;

    let mut pending_del_start: Option<i64> = None;
    let mut pending_del_end: i64 = 0;
    let mut pending_del_bases = String::new();

    let flush_del =
        |out: &mut Vec<MismatchEvent>, del_start: &mut Option<i64>, del_bases: &mut String| {
            if let Some(ds) = del_start.take() {
                if !del_bases.is_empty() {
                    out.push(MismatchEvent {
                        pos: ds as u32,
                        kind: MismatchKind::Del,
                        length: del_bases.len() as u32,
                        ref_base: std::mem::take(del_bases),
                        read_base: String::new(),
                        base_q: None,
                    });
                }
            }
        };

    for &entry in raw_cigar {
        let op = entry & 0xF;
        let len = (entry >> 4) as usize;
        match op {
            0 | 7 | 8 => {
                flush_del(out, &mut pending_del_start, &mut pending_del_bases);
                md_del_active = false;
                let mut rem = len;
                while rem > 0 {
                    if md_match_rem > 0 {
                        let take = rem.min(md_match_rem);
                        ref_pos += take as i64;
                        query_pos += take;
                        rem -= take;
                        md_match_rem -= take;
                        continue;
                    }
                    if md_i >= md.len() {
                        ref_pos += rem as i64;
                        query_pos += rem;
                        break;
                    }
                    let b = md[md_i];
                    if b.is_ascii_digit() {
                        let mut num: usize = 0;
                        while md_i < md.len() && md[md_i].is_ascii_digit() {
                            num = num * 10 + usize::from(md[md_i] - b'0');
                            md_i += 1;
                        }
                        md_match_rem = num;
                    } else if b == b'^' {
                        md_i += 1;
                        while md_i < md.len() && md[md_i].is_ascii_alphabetic() {
                            md_i += 1;
                        }
                    } else if b.is_ascii_alphabetic() {
                        md_i += 1;
                        if query_pos < seq_len {
                            let ref_ch = (b.to_ascii_uppercase()) as char;
                            let read_ch = seq[query_pos] as char;
                            let base_q = if has_qual && query_pos < qual.len() {
                                Some(qual[query_pos])
                            } else {
                                None
                            };
                            out.push(MismatchEvent {
                                pos: ref_pos as u32,
                                kind: MismatchKind::Sub,
                                length: 1,
                                ref_base: ref_ch.to_string(),
                                read_base: read_ch.to_string(),
                                base_q,
                            });
                        }
                        ref_pos += 1;
                        query_pos += 1;
                        rem -= 1;
                    } else {
                        md_i += 1;
                    }
                }
            }
            1 => {
                flush_del(out, &mut pending_del_start, &mut pending_del_bases);
                let inserted = decode_query_slice(&seq, query_pos, len);
                if !inserted.is_empty() {
                    let base_q = mean_base_quality(qual, has_qual, query_pos, len);
                    out.push(MismatchEvent {
                        pos: ref_pos as u32,
                        kind: MismatchKind::Ins,
                        length: len as u32,
                        ref_base: String::new(),
                        read_base: inserted,
                        base_q,
                    });
                }
                query_pos += len;
            }
            2 => {
                let mut del_rem = len;
                let mut cur_pos = ref_pos;
                while del_rem > 0 {
                    if md_del_active && (md_i >= md.len() || !md[md_i].is_ascii_alphabetic()) {
                        md_del_active = false;
                    }
                    if !md_del_active {
                        while md_i < md.len() && md[md_i].is_ascii_digit() {
                            let mut num: usize = 0;
                            while md_i < md.len() && md[md_i].is_ascii_digit() {
                                num = num * 10 + usize::from(md[md_i] - b'0');
                                md_i += 1;
                            }
                            if num > 0 {
                                md_match_rem = num;
                                break;
                            }
                        }
                        if md_i < md.len() && md[md_i] == b'^' {
                            md_i += 1;
                            md_del_active = true;
                        } else {
                            break;
                        }
                    }
                    let mut consumed_any = false;
                    while del_rem > 0 && md_i < md.len() && md[md_i].is_ascii_alphabetic() {
                        let ch = (md[md_i].to_ascii_uppercase()) as char;
                        md_i += 1;
                        if pending_del_start.is_none() || cur_pos != pending_del_end {
                            flush_del(out, &mut pending_del_start, &mut pending_del_bases);
                            pending_del_start = Some(cur_pos);
                        }
                        pending_del_bases.push(ch);
                        cur_pos += 1;
                        pending_del_end = cur_pos;
                        del_rem -= 1;
                        consumed_any = true;
                    }
                    if del_rem > 0 {
                        md_del_active = false;
                        if !consumed_any {
                            break;
                        }
                    }
                }
                ref_pos += len as i64;
            }
            3 => {
                flush_del(out, &mut pending_del_start, &mut pending_del_bases);
                md_del_active = false;
                ref_pos += len as i64;
            }
            4 => {
                flush_del(out, &mut pending_del_start, &mut pending_del_bases);
                query_pos += len;
            }
            _ => {}
        }
    }
    flush_del(out, &mut pending_del_start, &mut pending_del_bases);

    out[start_len..].sort_by(|a, b| {
        a.pos
            .cmp(&b.pos)
            .then_with(|| a.kind.as_str().cmp(b.kind.as_str()))
            .then_with(|| a.read_base.cmp(&b.read_base))
    });
}

fn events_from_reference(
    record: &bam::Record,
    reference_start: i64,
    reference_seq: &[u8],
    out: &mut Vec<MismatchEvent>,
) {
    let seq = record.seq();
    let seq_len = seq.len();
    let qual = record.qual();
    let has_qual = has_qualities(qual);
    let raw_cigar = record.raw_cigar();

    let mut ref_pos = record.pos();
    let mut query_pos: usize = 0;

    for &entry in raw_cigar {
        let op = entry & 0xF;
        let len = (entry >> 4) as usize;
        match op {
            0 | 7 | 8 => {
                for offset in 0..len {
                    let ref_index = ref_pos + (offset as i64) - reference_start;
                    let read_index = query_pos + offset;
                    if ref_index < 0
                        || (ref_index as usize) >= reference_seq.len()
                        || read_index >= seq_len
                    {
                        continue;
                    }
                    let ref_base = reference_seq[ref_index as usize];
                    let read_base = seq[read_index];
                    if ref_base == read_base {
                        continue;
                    }
                    let base_q = if has_qual && read_index < qual.len() {
                        Some(qual[read_index])
                    } else {
                        None
                    };
                    out.push(MismatchEvent {
                        pos: (ref_pos + offset as i64) as u32,
                        kind: MismatchKind::Sub,
                        length: 1,
                        ref_base: (ref_base as char).to_string(),
                        read_base: (read_base as char).to_string(),
                        base_q,
                    });
                }
                ref_pos += len as i64;
                query_pos += len;
            }
            1 => {
                let inserted = decode_query_slice(&seq, query_pos, len);
                if !inserted.is_empty() {
                    let base_q = mean_base_quality(qual, has_qual, query_pos, len);
                    out.push(MismatchEvent {
                        pos: ref_pos as u32,
                        kind: MismatchKind::Ins,
                        length: len as u32,
                        ref_base: String::new(),
                        read_base: inserted,
                        base_q,
                    });
                }
                query_pos += len;
            }
            2 => {
                let ref_index = ref_pos - reference_start;
                let ref_base = if ref_index >= 0
                    && (ref_index as usize).saturating_add(len) <= reference_seq.len()
                {
                    let slice = &reference_seq[ref_index as usize..ref_index as usize + len];
                    String::from_utf8_lossy(slice).into_owned()
                } else {
                    String::new()
                };
                out.push(MismatchEvent {
                    pos: ref_pos as u32,
                    kind: MismatchKind::Del,
                    length: len as u32,
                    ref_base,
                    read_base: String::new(),
                    base_q: None,
                });
                ref_pos += len as i64;
            }
            3 => {
                ref_pos += len as i64;
            }
            4 => {
                query_pos += len;
            }
            _ => {}
        }
    }
}

fn compute_alternate_columns(
    reads: &[ParsedRead],
    all_blocks: &[(u32, u32)],
    all_mismatches: &[MismatchEvent],
    start: i64,
    end: i64,
) -> Vec<AlignmentAlternateColumn> {
    if end <= start || all_mismatches.is_empty() {
        return Vec::new();
    }
    let span = (end - start) as usize;
    let start_u32 = start as u32;
    let end_u32 = end as u32;
    let phred = phred_table();

    let mut depth_diff = vec![0.0_f64; span + 1];
    let mut count_diff = vec![0_i32; span + 1];
    type EventSupportKey<'a> = (u32, MismatchKind, u32, &'a str, &'a str);
    let mut support: HashMap<EventSupportKey<'_>, (u32, f64)> = HashMap::new();

    for read in reads {
        if (read.flag & (BAM_FQCFAIL | BAM_FDUP)) != 0 {
            continue;
        }
        let map_weight = phred[usize::from(read.mapq)];
        if map_weight <= 0.0 {
            continue;
        }
        for &(blk_start, blk_end) in &all_blocks[read.block_start..read.block_end] {
            let rs = blk_start.max(start_u32);
            let re = blk_end.min(end_u32);
            if re > rs {
                let lo = (rs - start_u32) as usize;
                let hi = (re - start_u32) as usize;
                depth_diff[lo] += map_weight;
                depth_diff[hi] -= map_weight;
                count_diff[lo] += 1;
                count_diff[hi] -= 1;
            }
        }
        for ev in &all_mismatches[read.mm_start..read.mm_end] {
            if ev.pos < start_u32 || ev.pos >= end_u32 {
                continue;
            }
            let base_weight = match ev.base_q {
                Some(q) => phred[usize::from(q)],
                None => 1.0,
            };
            let event_weight = map_weight * base_weight;
            let key = (
                ev.pos,
                ev.kind,
                ev.length,
                ev.ref_base.as_str(),
                ev.read_base.as_str(),
            );
            let entry = support.entry(key).or_insert((0, 0.0));
            entry.0 += 1;
            entry.1 += event_weight;
        }
    }

    let mut weighted_depths = vec![0.0_f64; span];
    let mut covering_counts = vec![0_u32; span];
    let mut depth = 0.0_f64;
    let mut count = 0_i32;
    for idx in 0..span {
        depth += depth_diff[idx];
        count += count_diff[idx];
        weighted_depths[idx] = depth;
        covering_counts[idx] = count.max(0) as u32;
    }

    let mut accepted = Vec::new();
    for ((pos, kind, length, ref_base, read_base), (supporting_read_count, weighted_support)) in
        support
    {
        let offset = (pos - start_u32) as usize;
        let weighted_depth = weighted_depths[offset];
        let weighted_fraction = if weighted_depth > 0.0 {
            weighted_support / weighted_depth
        } else {
            0.0
        };
        if supporting_read_count < ALT_GUIDE_MIN_SUPPORTING_READS
            || weighted_fraction < ALT_GUIDE_MIN_WEIGHTED_FRACTION
        {
            continue;
        }
        accepted.push(AlignmentAlternateColumn {
            pos,
            kind: kind.as_str(),
            length,
            covering_read_count: covering_counts[offset],
            supporting_read_count,
            weighted_depth: round6(weighted_depth),
            weighted_support: round6(weighted_support),
            weighted_fraction: round6(weighted_fraction),
            ref_base: if ref_base.is_empty() {
                None
            } else {
                Some(ref_base.to_string())
            },
            read_base: if read_base.is_empty() {
                None
            } else {
                Some(read_base.to_string())
            },
        });
    }

    accepted.sort_by(|a, b| {
        a.pos
            .cmp(&b.pos)
            .then_with(|| a.kind.cmp(b.kind))
            .then_with(|| {
                a.read_base
                    .as_deref()
                    .unwrap_or("")
                    .cmp(b.read_base.as_deref().unwrap_or(""))
            })
            .then_with(|| {
                a.ref_base
                    .as_deref()
                    .unwrap_or("")
                    .cmp(b.ref_base.as_deref().unwrap_or(""))
            })
    });
    accepted
}

fn base_code(s: &str) -> u32 {
    match s.as_bytes() {
        b"" => 0,
        b"A" => 1,
        b"C" => 2,
        b"G" => 3,
        b"T" => 4,
        b"N" => 5,
        _ => 6,
    }
}

fn pad4(buf: &mut Vec<u8>) {
    let rem = buf.len() & 3;
    if rem != 0 {
        buf.resize(buf.len() + (4 - rem), 0);
    }
}

#[derive(Serialize)]
struct MismatchExtEntry<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    l: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    r: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    q: Option<&'a str>,
}

#[allow(clippy::too_many_arguments)]
fn encode_dfat_v1(
    chrom: &str,
    level: u32,
    tile_index: u32,
    start: u32,
    end: u32,
    fine: bool,
    truncated: bool,
    source_count: u32,
    displayed_indices: &[usize],
    reads: &[ParsedRead],
    qname_blob: &[u8],
    all_blocks: &[(u32, u32)],
    all_mismatches: &[MismatchEvent],
    alternate_columns: &[AlignmentAlternateColumn],
) -> Vec<u8> {
    let read_count = displayed_indices.len();
    let mut extra_block_count: usize = 0;
    let mut mismatch_count: usize = 0;
    let mut read_id_blob_len: usize = 0;

    for &idx in displayed_indices {
        let r = &reads[idx];
        let bcount = r.block_end - r.block_start;
        if bcount >= 2 {
            extra_block_count += bcount;
        }
        mismatch_count += r.mm_end - r.mm_start;
        read_id_blob_len += r.qname_end - r.qname_start;
    }

    let mut mm_ext_json = Vec::new();
    let mut mm_pos = Vec::with_capacity(mismatch_count);
    let mut mm_packed = Vec::with_capacity(mismatch_count);
    let mut mm_offsets = if mismatch_count > 0 {
        Vec::with_capacity(read_count + 1)
    } else {
        Vec::new()
    };

    if mismatch_count > 0 {
        let mut ext_entries: Vec<(usize, MismatchExtEntry<'_>)> = Vec::new();
        let mut running: u32 = 0;
        mm_offsets.push(0);
        for &idx in displayed_indices {
            let r = &reads[idx];
            for ev in &all_mismatches[r.mm_start..r.mm_end] {
                let mm_idx = mm_pos.len();
                mm_pos.push(ev.pos);
                let kind_code = ev.kind as u32;
                let ref_code = base_code(&ev.ref_base);
                let read_code = base_code(&ev.read_base);
                let base_q = match ev.base_q {
                    Some(q) => u32::from(q.min(254)),
                    None => 255,
                };
                let (packed_len, ext_len) = if ev.length >= 16_383 {
                    (0x3FFF_u32, Some(ev.length))
                } else {
                    (ev.length, None)
                };
                let packed = (kind_code & 0x3)
                    | ((ref_code & 0xF) << 2)
                    | ((read_code & 0xF) << 6)
                    | ((base_q & 0xFF) << 10)
                    | ((packed_len & 0x3FFF) << 18);
                mm_packed.push(packed);
                if ext_len.is_some() || ref_code == 6 || read_code == 6 {
                    ext_entries.push((
                        mm_idx,
                        MismatchExtEntry {
                            l: ext_len,
                            r: if ref_code == 6 {
                                Some(ev.ref_base.as_str())
                            } else {
                                None
                            },
                            q: if read_code == 6 {
                                Some(ev.read_base.as_str())
                            } else {
                                None
                            },
                        },
                    ));
                }
                running += 1;
            }
            mm_offsets.push(running);
        }
        if !ext_entries.is_empty() {
            mm_ext_json.push(b'{');
            for (i, (mm_idx, entry)) in ext_entries.iter().enumerate() {
                if i > 0 {
                    mm_ext_json.push(b',');
                }
                let _ = write!(&mut mm_ext_json, "\"{}\":", mm_idx);
                let _ = serde_json::to_writer(&mut mm_ext_json, entry);
            }
            mm_ext_json.push(b'}');
        }
    }

    let chrom_bytes = chrom.as_bytes();
    let alt_col_json = if alternate_columns.is_empty() {
        Vec::new()
    } else {
        serde_json::to_vec(alternate_columns).expect("serialize alternate columns")
    };

    let mut flags = 0_u32;
    if fine {
        flags |= FLAG_FINE;
    }
    if truncated {
        flags |= FLAG_TRUNCATED;
    }
    if extra_block_count > 0 {
        flags |= FLAG_HAS_MULTI_BLOCKS;
    }
    if mismatch_count > 0 {
        flags |= FLAG_HAS_MISMATCHES;
    }

    let approx_size = 64
        + read_count * 24
        + extra_block_count * 8
        + mismatch_count * 8
        + read_id_blob_len
        + chrom_bytes.len()
        + mm_ext_json.len()
        + alt_col_json.len()
        + 64;
    let mut out = Vec::with_capacity(approx_size);

    let header: [u32; 16] = [
        DFAT_MAGIC,
        DFAT_VERSION,
        level,
        tile_index,
        start,
        end,
        read_count as u32,
        source_count,
        flags,
        extra_block_count as u32,
        mismatch_count as u32,
        alternate_columns.len() as u32,
        chrom_bytes.len() as u32,
        read_id_blob_len as u32,
        mm_ext_json.len() as u32,
        alt_col_json.len() as u32,
    ];
    for word in header {
        out.extend_from_slice(&word.to_le_bytes());
    }

    for &idx in displayed_indices {
        out.extend_from_slice(&reads[idx].start.to_le_bytes());
    }
    for &idx in displayed_indices {
        out.extend_from_slice(&reads[idx].end.to_le_bytes());
    }
    for &idx in displayed_indices {
        out.extend_from_slice(&reads[idx].flag.to_le_bytes());
    }
    pad4(&mut out);

    for &idx in displayed_indices {
        out.push(reads[idx].mapq);
    }
    pad4(&mut out);

    for &idx in displayed_indices {
        out.extend_from_slice(&reads[idx].mate_start.to_le_bytes());
    }
    for &idx in displayed_indices {
        out.extend_from_slice(&reads[idx].template_length.to_le_bytes());
    }

    if extra_block_count > 0 {
        for &idx in displayed_indices {
            let r = &reads[idx];
            let bcount = r.block_end - r.block_start;
            let encoded_count = if bcount >= 2 { bcount as u16 } else { 1_u16 };
            out.extend_from_slice(&encoded_count.to_le_bytes());
        }
        pad4(&mut out);
        for &idx in displayed_indices {
            let r = &reads[idx];
            if r.block_end - r.block_start >= 2 {
                for &(bs, _) in &all_blocks[r.block_start..r.block_end] {
                    out.extend_from_slice(&bs.to_le_bytes());
                }
            }
        }
        for &idx in displayed_indices {
            let r = &reads[idx];
            if r.block_end - r.block_start >= 2 {
                for &(_, be) in &all_blocks[r.block_start..r.block_end] {
                    out.extend_from_slice(&be.to_le_bytes());
                }
            }
        }
    }

    if mismatch_count > 0 {
        for &off in &mm_offsets {
            out.extend_from_slice(&off.to_le_bytes());
        }
        for &pos in &mm_pos {
            out.extend_from_slice(&pos.to_le_bytes());
        }
        for &packed in &mm_packed {
            out.extend_from_slice(&packed.to_le_bytes());
        }
        if !mm_ext_json.is_empty() {
            out.extend_from_slice(&mm_ext_json);
            pad4(&mut out);
        }
    }

    if read_count > 0 {
        let mut qoff: u32 = 0;
        out.extend_from_slice(&qoff.to_le_bytes());
        for &idx in displayed_indices {
            let r = &reads[idx];
            qoff += (r.qname_end - r.qname_start) as u32;
            out.extend_from_slice(&qoff.to_le_bytes());
        }
        for &idx in displayed_indices {
            let r = &reads[idx];
            out.extend_from_slice(&qname_blob[r.qname_start..r.qname_end]);
        }
        pad4(&mut out);
    }

    if !chrom_bytes.is_empty() {
        out.extend_from_slice(chrom_bytes);
        pad4(&mut out);
    }

    if !alt_col_json.is_empty() {
        out.extend_from_slice(&alt_col_json);
        pad4(&mut out);
    }

    out
}

pub struct AlignmentTileParams<'a> {
    pub bam_path: &'a Path,
    pub index_path: Option<&'a Path>,
    pub reference_fasta: Option<&'a Path>,
    pub chrom: &'a str,
    pub start: Option<i64>,
    pub end: Option<i64>,
    pub level: u32,
    pub tile_index: u32,
    pub chrom_global_start: i64,
    pub guides_only: bool,
}

pub fn alignment_tile_binary_with_cache(
    cache: &mut WorkerReaderCache,
    params: &AlignmentTileParams<'_>,
) -> Result<Vec<u8>, TileError> {
    let (reader, _is_cram) =
        cache.get_bam(params.bam_path, params.index_path, params.reference_fasta)?;

    let tid = reader
        .header()
        .tid(params.chrom.as_bytes())
        .ok_or_else(|| {
            TileError::BamNotFound(format!(
                "chrom {} not in {}",
                params.chrom,
                params.bam_path.display()
            ))
        })?;
    let chrom_len = reader.header().target_len(tid).ok_or_else(|| {
        TileError::BamNotFound(format!(
            "chrom {} length missing in {}",
            params.chrom,
            params.bam_path.display()
        ))
    })? as i64;

    let (start, end) = match (params.start, params.end) {
        (Some(s), Some(e)) => (s, e),
        _ => tile_bp_span(
            params.level,
            params.tile_index,
            chrom_len,
            params.chrom_global_start,
        ),
    };

    let fine = is_fine_level(params.level);
    if !fine || end <= start {
        return Ok(encode_dfat_v1(
            params.chrom,
            params.level,
            params.tile_index,
            start.max(0) as u32,
            end.max(0) as u32,
            fine,
            false,
            0,
            &[],
            &[],
            &[],
            &[],
            &[],
            &[],
        ));
    }

    reader
        .fetch((tid, start, end))
        .map_err(classify_hts_error)?;

    let mut reads: Vec<ParsedRead> = Vec::new();
    let mut qname_blob: Vec<u8> = Vec::new();
    let mut all_blocks: Vec<(u32, u32)> = Vec::new();
    let mut all_mismatches: Vec<MismatchEvent> = Vec::new();
    let mut fallback_records: Vec<(usize, bam::Record)> = Vec::new();
    let mut fallback_min_start: i64 = i64::MAX;
    let mut fallback_max_end: i64 = 0;

    let mut record = bam::Record::new();
    while let Some(result) = reader.read(&mut record) {
        result.map_err(classify_hts_error)?;
        if record.is_unmapped() || record.is_secondary() || record.is_supplementary() {
            continue;
        }
        let block_start = all_blocks.len();
        let Some(ref_end) = reference_end_and_blocks(&record, &mut all_blocks) else {
            continue;
        };
        let block_end = all_blocks.len();
        let read_start = record.pos();
        let flag = record.flags();
        let mapq = record.mapq();
        let is_paired = (flag & BAM_FPAIRED) != 0;
        let mate_unmapped = (flag & BAM_FMUNMAP) != 0;
        let mate_start =
            if is_paired && !mate_unmapped && record.mpos() >= 0 && record.mtid() == record.tid() {
                record.mpos() as i32
            } else {
                -1
            };
        let template_length = if is_paired {
            record
                .insert_size()
                .clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
        } else {
            0
        };

        let qname_start = qname_blob.len();
        qname_blob.extend_from_slice(record.qname());
        let qname_end = qname_blob.len();

        let mm_start = all_mismatches.len();
        let nm = edit_distance(&record);
        if nm == Some(0) {
        } else if let Some(md) = md_tag(&record) {
            events_from_md(&record, md, &mut all_mismatches);
        } else {
            if params.reference_fasta.is_none() {
                return Err(TileError::ReferenceRequired(
                    "alignment differences require a matching reference FASTA when BAM records do not carry MD tags"
                        .to_string(),
                ));
            }
            fallback_min_start = fallback_min_start.min(read_start);
            fallback_max_end = fallback_max_end.max(ref_end);
            fallback_records.push((reads.len(), record.clone()));
        }
        let mm_end = all_mismatches.len();

        reads.push(ParsedRead {
            start: read_start as u32,
            end: ref_end as u32,
            flag,
            mapq,
            mate_start,
            template_length,
            qname_start,
            qname_end,
            block_start,
            block_end,
            mm_start,
            mm_end,
        });
    }

    if !fallback_records.is_empty() {
        let ref_path = params.reference_fasta.ok_or_else(|| {
            TileError::ReferenceRequired(
                "alignment differences require a matching reference FASTA when BAM records do not carry MD tags"
                    .to_string(),
            )
        })?;
        let fasta = cache.get_fasta(ref_path)?;
        let seq_len = fasta.fetch_seq_len(params.chrom) as i64;
        let mut ref_seq = if seq_len > 0 && fallback_min_start < seq_len {
            let clamped_end = fallback_max_end.min(seq_len);
            if clamped_end > fallback_min_start {
                fasta
                    .fetch_seq(
                        params.chrom,
                        fallback_min_start as usize,
                        (clamped_end - 1) as usize,
                    )
                    .map_err(|err| {
                        TileError::ReferenceRequired(format!(
                            "failed to fetch reference sequence {}:{}-{}: {err}",
                            params.chrom, fallback_min_start, clamped_end
                        ))
                    })?
            } else {
                Vec::new()
            }
        } else {
            Vec::new()
        };
        ref_seq.make_ascii_uppercase();

        let mut fb_map: HashMap<usize, Vec<MismatchEvent>> =
            HashMap::with_capacity(fallback_records.len());
        for (read_idx, fb_record) in &fallback_records {
            let mut evs = Vec::new();
            events_from_reference(fb_record, fallback_min_start, &ref_seq, &mut evs);
            fb_map.insert(*read_idx, evs);
        }

        let old_mismatches = std::mem::take(&mut all_mismatches);
        let mut old_opt: Vec<Option<MismatchEvent>> =
            old_mismatches.into_iter().map(Some).collect();
        for (read_idx, read) in reads.iter_mut().enumerate() {
            let new_start = all_mismatches.len();
            if let Some(evs) = fb_map.remove(&read_idx) {
                all_mismatches.extend(evs);
            } else {
                for slot in &mut old_opt[read.mm_start..read.mm_end] {
                    if let Some(ev) = slot.take() {
                        all_mismatches.push(ev);
                    }
                }
            }
            read.mm_start = new_start;
            read.mm_end = all_mismatches.len();
        }
    }

    let alternate_columns =
        compute_alternate_columns(&reads, &all_blocks, &all_mismatches, start, end);

    let source_count = reads.len();
    let (truncated, displayed_indices): (bool, Vec<usize>) = if params.guides_only {
        (false, Vec::new())
    } else if source_count > READ_TILE_MAX_RECORDS {
        let stride = source_count.div_ceil(READ_TILE_MAX_RECORDS);
        (true, (0..source_count).step_by(stride).collect())
    } else {
        (false, (0..source_count).collect())
    };

    Ok(encode_dfat_v1(
        params.chrom,
        params.level,
        params.tile_index,
        start as u32,
        end as u32,
        true,
        truncated,
        source_count as u32,
        &displayed_indices,
        &reads,
        &qname_blob,
        &all_blocks,
        &all_mismatches,
        &alternate_columns,
    ))
}

pub fn alignment_tile_binary(params: &AlignmentTileParams<'_>) -> Result<Vec<u8>, TileError> {
    let mut cache = WorkerReaderCache::new();
    alignment_tile_binary_with_cache(&mut cache, params)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerRequestEnvelope {
    id: u64,
    op: String,
    #[serde(default)]
    bam: Option<PathBuf>,
    #[serde(default)]
    index: Option<PathBuf>,
    #[serde(default, alias = "reference_fasta")]
    reference_fasta: Option<PathBuf>,
    #[serde(default)]
    chrom: Option<String>,
    #[serde(default)]
    start: Option<i64>,
    #[serde(default)]
    end: Option<i64>,
    #[serde(default)]
    level: Option<u32>,
    #[serde(default, alias = "tile_index")]
    tile_index: Option<u32>,
    #[serde(default, alias = "chrom_global_start")]
    chrom_global_start: i64,
    #[serde(default, alias = "guides_only")]
    guides_only: bool,
    #[serde(default)]
    bins: Option<usize>,
    #[serde(default, alias = "bin_size")]
    bin_size: Option<usize>,
}

#[derive(Serialize)]
struct ErrorPayload<'a> {
    code: &'a str,
    message: &'a str,
}

#[derive(Serialize)]
struct PingPayload<'a> {
    ok: bool,
    version: &'a str,
    schema: u32,
}

struct JobQueue {
    items: VecDeque<Vec<u8>>,
    closed: bool,
}

fn execute_server_request(cache: &mut WorkerReaderCache, raw: &[u8]) -> (u64, u8, Vec<u8>) {
    let req: ServerRequestEnvelope = match serde_json::from_slice(raw) {
        Ok(parsed) => parsed,
        Err(err) => {
            let msg = format!("invalid request JSON: {err}");
            let payload = serde_json::to_vec(&ErrorPayload {
                code: "INVALID_REQUEST",
                message: &msg,
            })
            .unwrap_or_default();
            return (0, STATUS_ERR_JSON, payload);
        }
    };
    let id = req.id;
    match req.op.as_str() {
        "ping" => {
            let payload = serde_json::to_vec(&PingPayload {
                ok: true,
                version: env!("CARGO_PKG_VERSION"),
                schema: 2,
            })
            .unwrap_or_default();
            (id, STATUS_OK_JSON, payload)
        }
        "alignment-tile" => {
            let result = (|| -> Result<Vec<u8>, TileError> {
                let bam = req
                    .bam
                    .as_deref()
                    .ok_or_else(|| TileError::InvalidRequest("missing bam".into()))?;
                let chrom = req
                    .chrom
                    .as_deref()
                    .ok_or_else(|| TileError::InvalidRequest("missing chrom".into()))?;
                let level = req
                    .level
                    .ok_or_else(|| TileError::InvalidRequest("missing level".into()))?;
                let tile_index = req
                    .tile_index
                    .ok_or_else(|| TileError::InvalidRequest("missing tileIndex".into()))?;
                let params = AlignmentTileParams {
                    bam_path: bam,
                    index_path: req.index.as_deref(),
                    reference_fasta: req.reference_fasta.as_deref(),
                    chrom,
                    start: req.start,
                    end: req.end,
                    level,
                    tile_index,
                    chrom_global_start: req.chrom_global_start,
                    guides_only: req.guides_only,
                };
                alignment_tile_binary_with_cache(cache, &params)
            })();
            match result {
                Ok(bytes) => (id, STATUS_OK_BINARY, bytes),
                Err(err) => {
                    let payload = serde_json::to_vec(&ErrorPayload {
                        code: err.code(),
                        message: err.message(),
                    })
                    .unwrap_or_default();
                    (id, STATUS_ERR_JSON, payload)
                }
            }
        }
        "coverage-tile" => {
            let result = (|| -> Result<Vec<u8>, TileError> {
                let bam = req
                    .bam
                    .as_deref()
                    .ok_or_else(|| TileError::InvalidRequest("missing bam".into()))?;
                let chrom = req
                    .chrom
                    .as_deref()
                    .ok_or_else(|| TileError::InvalidRequest("missing chrom".into()))?;
                let start = req
                    .start
                    .ok_or_else(|| TileError::InvalidRequest("missing start".into()))?;
                let end = req
                    .end
                    .ok_or_else(|| TileError::InvalidRequest("missing end".into()))?;
                let bins = req.bins.unwrap_or(1);
                let (reader, _is_cram) =
                    cache.get_bam(bam, req.index.as_deref(), req.reference_fasta.as_deref())?;
                if reader.header().tid(chrom.as_bytes()).is_none() {
                    return Err(TileError::BamNotFound(format!(
                        "chrom {chrom} not in {}",
                        bam.display()
                    )));
                }
                let tile = coverage_tile_with_reader(reader, chrom, start, end, bins, req.bin_size)
                    .map_err(classify_hts_error)?;
                serde_json::to_vec(&tile).map_err(|e| TileError::Internal(e.to_string()))
            })();
            match result {
                Ok(bytes) => (id, STATUS_OK_JSON, bytes),
                Err(err) => {
                    let payload = serde_json::to_vec(&ErrorPayload {
                        code: err.code(),
                        message: err.message(),
                    })
                    .unwrap_or_default();
                    (id, STATUS_ERR_JSON, payload)
                }
            }
        }
        other => {
            let msg = format!("unsupported op: {other}");
            let payload = serde_json::to_vec(&ErrorPayload {
                code: "INVALID_REQUEST",
                message: &msg,
            })
            .unwrap_or_default();
            (id, STATUS_ERR_JSON, payload)
        }
    }
}

fn write_response_frame<W: Write>(
    writer: &mut W,
    id: u64,
    status: u8,
    payload: &[u8],
) -> io::Result<()> {
    let mut header = [0u8; 13];
    header[0..4].copy_from_slice(&(id as u32).to_le_bytes());
    header[4..8].copy_from_slice(&((id >> 32) as u32).to_le_bytes());
    header[8] = status;
    header[9..13].copy_from_slice(&(payload.len() as u32).to_le_bytes());
    writer.write_all(&header)?;
    writer.write_all(payload)?;
    writer.flush()
}

fn read_request_frame<R: IoRead>(reader: &mut R) -> io::Result<Option<Vec<u8>>> {
    let mut len_buf = [0u8; 4];
    let mut filled = 0usize;
    while filled < 4 {
        let n = reader.read(&mut len_buf[filled..])?;
        if n == 0 {
            if filled == 0 {
                return Ok(None);
            }
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "truncated request frame length",
            ));
        }
        filled += n;
    }
    let frame_len = u32::from_le_bytes(len_buf) as usize;
    if frame_len > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("request frame too large: {frame_len}"),
        ));
    }
    let mut payload = vec![0u8; frame_len];
    reader.read_exact(&mut payload)?;
    Ok(Some(payload))
}

pub fn run_server() -> anyhow::Result<()> {
    let worker_count = thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 8);

    let queue = Arc::new((
        Mutex::new(JobQueue {
            items: VecDeque::new(),
            closed: false,
        }),
        Condvar::new(),
    ));
    let stdout = Arc::new(Mutex::new(BufWriter::new(io::stdout())));

    let mut handles = Vec::with_capacity(worker_count);
    for _ in 0..worker_count {
        let queue_ref = Arc::clone(&queue);
        let stdout_ref = Arc::clone(&stdout);
        handles.push(thread::spawn(move || {
            let mut cache = WorkerReaderCache::new();
            loop {
                let frame = {
                    let (lock, cvar) = &*queue_ref;
                    let mut guard = lock.lock().expect("job queue poisoned");
                    while guard.items.is_empty() && !guard.closed {
                        guard = cvar.wait(guard).expect("job queue poisoned");
                    }
                    match guard.items.pop_front() {
                        Some(item) => item,
                        None => break,
                    }
                };
                let (id, status, payload) = execute_server_request(&mut cache, &frame);
                let mut out = stdout_ref.lock().expect("stdout mutex poisoned");
                if write_response_frame(&mut *out, id, status, &payload).is_err() {
                    break;
                }
            }
        }));
    }

    let mut stdin = BufReader::new(io::stdin());
    loop {
        match read_request_frame(&mut stdin) {
            Ok(Some(frame)) => {
                let (lock, cvar) = &*queue;
                let mut guard = lock.lock().expect("job queue poisoned");
                guard.items.push_back(frame);
                cvar.notify_one();
            }
            Ok(None) => break,
            Err(_) => break,
        }
    }

    {
        let (lock, cvar) = &*queue;
        let mut guard = lock.lock().expect("job queue poisoned");
        guard.closed = true;
        cvar.notify_all();
    }

    for handle in handles {
        let _ = handle.join();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rust_htslib::bam::record::Cigar;
    use std::time::SystemTime;

    #[derive(Debug)]
    struct DecodedMismatch {
        pos: u32,
        kind: String,
        length: u32,
        ref_base: Option<String>,
        read_base: Option<String>,
        base_q: Option<u8>,
    }

    #[derive(Debug)]
    struct DecodedRead {
        start: u32,
        end: u32,
        flag: u16,
        mapq: u8,
        mate_start: i32,
        template_length: i32,
        read_id: String,
        blocks: Vec<(u32, u32)>,
        mismatches: Vec<DecodedMismatch>,
    }

    #[derive(Debug)]
    struct DecodedTile {
        chrom: String,
        level: u32,
        tile_index: u32,
        start: u32,
        end: u32,
        source_count: u32,
        fine: bool,
        truncated: bool,
        reads: Vec<DecodedRead>,
        alt_cols: Vec<serde_json::Value>,
    }

    fn read_u32(bytes: &[u8], off: &mut usize) -> u32 {
        let v = u32::from_le_bytes(bytes[*off..*off + 4].try_into().unwrap());
        *off += 4;
        v
    }

    fn read_i32(bytes: &[u8], off: &mut usize) -> i32 {
        let v = i32::from_le_bytes(bytes[*off..*off + 4].try_into().unwrap());
        *off += 4;
        v
    }

    fn read_u16(bytes: &[u8], off: &mut usize) -> u16 {
        let v = u16::from_le_bytes(bytes[*off..*off + 2].try_into().unwrap());
        *off += 2;
        v
    }

    fn align4(off: &mut usize) {
        let rem = *off & 3;
        if rem != 0 {
            *off += 4 - rem;
        }
    }

    fn decode_base(code: u32, ext: Option<&str>) -> Option<String> {
        match code {
            0 => None,
            1 => Some("A".into()),
            2 => Some("C".into()),
            3 => Some("G".into()),
            4 => Some("T".into()),
            5 => Some("N".into()),
            6 => ext.map(|s| s.to_string()),
            other => panic!("unexpected base code {other}"),
        }
    }

    fn decode_dfat(bytes: &[u8]) -> DecodedTile {
        assert!(bytes.len() >= 64);
        assert_eq!(bytes.len() % 4, 0);
        let mut off = 0usize;
        let magic = read_u32(bytes, &mut off);
        assert_eq!(magic, DFAT_MAGIC);
        let version = read_u32(bytes, &mut off);
        assert_eq!(version, DFAT_VERSION);
        let level = read_u32(bytes, &mut off);
        let tile_index = read_u32(bytes, &mut off);
        let start = read_u32(bytes, &mut off);
        let end = read_u32(bytes, &mut off);
        let read_count = read_u32(bytes, &mut off) as usize;
        let source_count = read_u32(bytes, &mut off);
        let flags = read_u32(bytes, &mut off);
        let extra_block_count = read_u32(bytes, &mut off) as usize;
        let mismatch_count = read_u32(bytes, &mut off) as usize;
        let alt_col_count = read_u32(bytes, &mut off) as usize;
        let chrom_byte_len = read_u32(bytes, &mut off) as usize;
        let read_id_blob_len = read_u32(bytes, &mut off) as usize;
        let mismatch_ext_json_len = read_u32(bytes, &mut off) as usize;
        let alt_col_json_len = read_u32(bytes, &mut off) as usize;
        assert_eq!(off, 64);

        let starts: Vec<u32> = (0..read_count).map(|_| read_u32(bytes, &mut off)).collect();
        let ends: Vec<u32> = (0..read_count).map(|_| read_u32(bytes, &mut off)).collect();
        let bam_flags: Vec<u16> = (0..read_count).map(|_| read_u16(bytes, &mut off)).collect();
        align4(&mut off);
        let mapqs: Vec<u8> = bytes[off..off + read_count].to_vec();
        off += read_count;
        align4(&mut off);
        let mate_starts: Vec<i32> = (0..read_count).map(|_| read_i32(bytes, &mut off)).collect();
        let template_lengths: Vec<i32> =
            (0..read_count).map(|_| read_i32(bytes, &mut off)).collect();

        let mut blocks_per_read: Vec<Vec<(u32, u32)>> = (0..read_count)
            .map(|i| vec![(starts[i], ends[i])])
            .collect();
        if extra_block_count > 0 {
            assert_ne!(flags & FLAG_HAS_MULTI_BLOCKS, 0);
            let block_counts: Vec<u16> =
                (0..read_count).map(|_| read_u16(bytes, &mut off)).collect();
            align4(&mut off);
            let eb_starts: Vec<u32> = (0..extra_block_count)
                .map(|_| read_u32(bytes, &mut off))
                .collect();
            let eb_ends: Vec<u32> = (0..extra_block_count)
                .map(|_| read_u32(bytes, &mut off))
                .collect();
            let mut cursor = 0usize;
            for (i, &bc) in block_counts.iter().enumerate() {
                if bc >= 2 {
                    let count = usize::from(bc);
                    blocks_per_read[i] = (0..count)
                        .map(|j| (eb_starts[cursor + j], eb_ends[cursor + j]))
                        .collect();
                    cursor += count;
                }
            }
            assert_eq!(cursor, extra_block_count);
        } else {
            assert_eq!(flags & FLAG_HAS_MULTI_BLOCKS, 0);
        }

        let mut mm_per_read: Vec<Vec<DecodedMismatch>> =
            (0..read_count).map(|_| Vec::new()).collect();
        if mismatch_count > 0 {
            assert_ne!(flags & FLAG_HAS_MISMATCHES, 0);
            let mm_offsets: Vec<u32> = (0..=read_count)
                .map(|_| read_u32(bytes, &mut off))
                .collect();
            let mm_pos: Vec<u32> = (0..mismatch_count)
                .map(|_| read_u32(bytes, &mut off))
                .collect();
            let mm_packed: Vec<u32> = (0..mismatch_count)
                .map(|_| read_u32(bytes, &mut off))
                .collect();
            let ext_map: serde_json::Map<String, serde_json::Value> = if mismatch_ext_json_len > 0 {
                let slice = &bytes[off..off + mismatch_ext_json_len];
                off += mismatch_ext_json_len;
                align4(&mut off);
                serde_json::from_slice(slice).unwrap()
            } else {
                serde_json::Map::new()
            };
            for i in 0..read_count {
                let lo = mm_offsets[i] as usize;
                let hi = mm_offsets[i + 1] as usize;
                for m in lo..hi {
                    let p = mm_packed[m];
                    let kind = match p & 0x3 {
                        0 => "sub",
                        1 => "ins",
                        2 => "del",
                        other => panic!("bad kind {other}"),
                    }
                    .to_string();
                    let ref_code = (p >> 2) & 0xF;
                    let read_code = (p >> 6) & 0xF;
                    let base_q_raw = ((p >> 10) & 0xFF) as u8;
                    let len_raw = (p >> 18) & 0x3FFF;
                    let ext_obj = ext_map.get(&m.to_string()).and_then(|v| v.as_object());
                    let length = if len_raw == 0x3FFF {
                        ext_obj.unwrap().get("l").unwrap().as_u64().unwrap() as u32
                    } else {
                        len_raw
                    };
                    let ref_base = decode_base(
                        ref_code,
                        ext_obj.and_then(|o| o.get("r")).and_then(|v| v.as_str()),
                    );
                    let read_base = decode_base(
                        read_code,
                        ext_obj.and_then(|o| o.get("q")).and_then(|v| v.as_str()),
                    );
                    mm_per_read[i].push(DecodedMismatch {
                        pos: mm_pos[m],
                        kind,
                        length,
                        ref_base,
                        read_base,
                        base_q: if base_q_raw == 255 {
                            None
                        } else {
                            Some(base_q_raw)
                        },
                    });
                }
            }
        } else {
            assert_eq!(flags & FLAG_HAS_MISMATCHES, 0);
        }

        let mut read_ids = Vec::with_capacity(read_count);
        if read_count > 0 {
            let offsets: Vec<u32> = (0..=read_count)
                .map(|_| read_u32(bytes, &mut off))
                .collect();
            let blob = &bytes[off..off + read_id_blob_len];
            off += read_id_blob_len;
            align4(&mut off);
            for i in 0..read_count {
                let s = std::str::from_utf8(&blob[offsets[i] as usize..offsets[i + 1] as usize])
                    .unwrap()
                    .to_string();
                read_ids.push(s);
            }
        }

        let chrom = std::str::from_utf8(&bytes[off..off + chrom_byte_len])
            .unwrap()
            .to_string();
        off += chrom_byte_len;
        align4(&mut off);

        let alt_cols: Vec<serde_json::Value> = if alt_col_json_len > 0 {
            let slice = &bytes[off..off + alt_col_json_len];
            off += alt_col_json_len;
            align4(&mut off);
            serde_json::from_slice(slice).unwrap()
        } else {
            Vec::new()
        };
        assert_eq!(alt_cols.len(), alt_col_count);
        assert_eq!(off, bytes.len());

        let reads = (0..read_count)
            .map(|i| DecodedRead {
                start: starts[i],
                end: ends[i],
                flag: bam_flags[i],
                mapq: mapqs[i],
                mate_start: mate_starts[i],
                template_length: template_lengths[i],
                read_id: read_ids[i].clone(),
                blocks: blocks_per_read[i].clone(),
                mismatches: std::mem::take(&mut mm_per_read[i]),
            })
            .collect();

        DecodedTile {
            chrom,
            level,
            tile_index,
            start,
            end,
            source_count,
            fine: (flags & FLAG_FINE) != 0,
            truncated: (flags & FLAG_TRUNCATED) != 0,
            reads,
            alt_cols,
        }
    }

    fn temp_dir(label: &str) -> PathBuf {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "dna-coverage-{label}-{}-{suffix}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[allow(clippy::too_many_arguments)]
    fn make_record(
        name: &[u8],
        start: i64,
        cigar: Vec<Cigar>,
        seq: &[u8],
        qual: &[u8],
        flag: u16,
        mapq: u8,
        nm: Option<i32>,
        md: Option<&str>,
    ) -> bam::Record {
        let mut rec = bam::Record::new();
        rec.set(name, Some(&bam::record::CigarString(cigar)), seq, qual);
        rec.set_tid(0);
        rec.set_pos(start);
        rec.set_flags(flag);
        rec.set_mapq(mapq);
        rec.set_mtid(-1);
        rec.set_mpos(-1);
        rec.set_insert_size(0);
        if let Some(v) = nm {
            rec.push_aux(b"NM", Aux::I32(v)).unwrap();
        }
        if let Some(s) = md {
            rec.push_aux(b"MD", Aux::String(s)).unwrap();
        }
        rec
    }

    fn write_indexed_bam(dir: &Path, chrom_len: u32, records: &[bam::Record]) -> PathBuf {
        let path = dir.join("reads.bam");
        let mut header = bam::Header::new();
        header.push_record(
            bam::header::HeaderRecord::new(b"HD")
                .push_tag(b"VN", "1.6")
                .push_tag(b"SO", "coordinate"),
        );
        header.push_record(
            bam::header::HeaderRecord::new(b"SQ")
                .push_tag(b"SN", "chrT")
                .push_tag(b"LN", chrom_len),
        );
        {
            let mut writer = bam::Writer::from_path(&path, &header, bam::Format::Bam).unwrap();
            for rec in records {
                writer.write(rec).unwrap();
            }
        }
        bam::index::build(&path, None, bam::index::Type::Bai, 1).unwrap();
        path
    }

    #[test]
    fn alignment_tile_handles_md_indels_pairs_spliced_and_alt_columns() {
        let dir = temp_dir("md-full");
        let mut r1 = make_record(
            b"pair-1",
            10,
            vec![Cigar::Match(10)],
            b"AAAATAAAAA",
            &[40; 10],
            99,
            60,
            Some(1),
            Some("4A5"),
        );
        r1.set_mtid(0);
        r1.set_mpos(20);
        r1.set_insert_size(18);

        let r2 = make_record(
            b"sub-2",
            10,
            vec![Cigar::Match(10)],
            b"AAAATAAAAA",
            &[40; 10],
            0,
            60,
            Some(1),
            Some("4A5"),
        );
        let r3 = make_record(
            b"sub-3",
            10,
            vec![Cigar::Match(10)],
            b"AAAATAAAAA",
            &[40; 10],
            0,
            60,
            Some(1),
            Some("4A5"),
        );
        let r4 = make_record(
            b"ref-1",
            10,
            vec![Cigar::Match(10)],
            b"AAAAAAAAAA",
            &[40; 10],
            0,
            60,
            Some(0),
            Some("10"),
        );
        let r5 = make_record(
            b"ref-2",
            10,
            vec![Cigar::Match(10)],
            b"AAAAAAAAAA",
            &[40; 10],
            0,
            60,
            Some(0),
            Some("10"),
        );
        let dup = make_record(
            b"dup-excluded",
            10,
            vec![Cigar::Match(10)],
            b"AAAATAAAAA",
            &[40; 10],
            1024,
            60,
            Some(1),
            Some("4A5"),
        );
        let mut ins = make_record(
            b"pair-1",
            20,
            vec![Cigar::Match(4), Cigar::Ins(2), Cigar::Match(4)],
            b"AAAAGGAAAA",
            &[41; 10],
            147,
            45,
            Some(2),
            Some("8"),
        );
        ins.set_mtid(0);
        ins.set_mpos(10);
        ins.set_insert_size(-18);

        let del = make_record(
            b"del-read",
            30,
            vec![Cigar::Match(4), Cigar::Del(2), Cigar::Match(4)],
            b"AAAAAAAA",
            &[39; 8],
            0,
            30,
            Some(2),
            Some("4^AA4"),
        );
        let spliced = make_record(
            b"spliced-read",
            40,
            vec![Cigar::Match(5), Cigar::RefSkip(10), Cigar::Match(5)],
            b"AAAAAAAAAA",
            &[40; 10],
            0,
            60,
            Some(0),
            Some("10"),
        );

        let bam = write_indexed_bam(&dir, 100, &[r1, r2, r3, r4, r5, dup, ins, del, spliced]);
        let bytes = alignment_tile_binary(&AlignmentTileParams {
            bam_path: &bam,
            index_path: None,
            reference_fasta: None,
            chrom: "chrT",
            start: Some(0),
            end: Some(80),
            level: 0,
            tile_index: 0,
            chrom_global_start: 0,
            guides_only: false,
        })
        .unwrap();

        let decoded = decode_dfat(&bytes);
        assert_eq!(decoded.chrom, "chrT");
        assert_eq!(decoded.level, 0);
        assert_eq!(decoded.tile_index, 0);
        assert_eq!(decoded.start, 0);
        assert_eq!(decoded.end, 80);
        assert!(decoded.fine);
        assert!(!decoded.truncated);
        assert_eq!(decoded.source_count, 9);
        assert_eq!(decoded.reads.len(), 9);

        assert_eq!(decoded.reads[0].read_id, "pair-1");
        assert_eq!(decoded.reads[0].start, 10);
        assert_eq!(decoded.reads[0].end, 20);
        assert_eq!(decoded.reads[0].flag, 99);
        assert_eq!(decoded.reads[0].mapq, 60);
        assert_eq!(decoded.reads[0].mate_start, 20);
        assert_eq!(decoded.reads[0].template_length, 18);
        assert_eq!(decoded.reads[0].mismatches.len(), 1);
        assert_eq!(decoded.reads[0].mismatches[0].pos, 14);
        assert_eq!(decoded.reads[0].mismatches[0].kind, "sub");
        assert_eq!(
            decoded.reads[0].mismatches[0].ref_base.as_deref(),
            Some("A")
        );
        assert_eq!(
            decoded.reads[0].mismatches[0].read_base.as_deref(),
            Some("T")
        );
        assert_eq!(decoded.reads[0].mismatches[0].base_q, Some(40));

        assert_eq!(decoded.reads[6].read_id, "pair-1");
        assert_eq!(decoded.reads[6].mate_start, 10);
        assert_eq!(decoded.reads[6].template_length, -18);
        assert_eq!(decoded.reads[6].mismatches[0].kind, "ins");
        assert_eq!(decoded.reads[6].mismatches[0].pos, 24);
        assert_eq!(decoded.reads[6].mismatches[0].length, 2);
        assert_eq!(
            decoded.reads[6].mismatches[0].read_base.as_deref(),
            Some("GG")
        );
        assert_eq!(decoded.reads[6].mismatches[0].base_q, Some(41));

        assert_eq!(decoded.reads[7].mismatches[0].kind, "del");
        assert_eq!(decoded.reads[7].mismatches[0].pos, 34);
        assert_eq!(decoded.reads[7].mismatches[0].length, 2);
        assert_eq!(
            decoded.reads[7].mismatches[0].ref_base.as_deref(),
            Some("AA")
        );
        assert_eq!(decoded.reads[7].mismatches[0].base_q, None);

        assert_eq!(decoded.reads[8].blocks, vec![(40, 45), (55, 60)]);

        assert_eq!(decoded.alt_cols.len(), 1);
        assert_eq!(decoded.alt_cols[0]["pos"], 14);
        assert_eq!(decoded.alt_cols[0]["coveringReadCount"], 5);
        assert_eq!(decoded.alt_cols[0]["supportingReadCount"], 3);

        let guides_bytes = alignment_tile_binary(&AlignmentTileParams {
            bam_path: &bam,
            index_path: None,
            reference_fasta: None,
            chrom: "chrT",
            start: Some(0),
            end: Some(80),
            level: 0,
            tile_index: 0,
            chrom_global_start: 0,
            guides_only: true,
        })
        .unwrap();
        let guides_decoded = decode_dfat(&guides_bytes);
        assert_eq!(guides_decoded.reads.len(), 0);
        assert_eq!(guides_decoded.source_count, 9);
        assert_eq!(guides_decoded.alt_cols, decoded.alt_cols);

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn alignment_tile_fasta_fallback_and_missing_reference_error() {
        let dir = temp_dir("fasta-fallback");
        let fasta_path = dir.join("ref.fa");
        fs::write(&fasta_path, format!(">chrT\n{}\n", "A".repeat(100))).unwrap();
        faidx::build(&fasta_path).unwrap();

        let rec = make_record(
            b"no-md",
            10,
            vec![Cigar::Match(10)],
            b"AAAATAAAAA",
            &[40; 10],
            0,
            60,
            Some(1),
            None,
        );
        let bam = write_indexed_bam(&dir, 100, &[rec]);

        let err = alignment_tile_binary(&AlignmentTileParams {
            bam_path: &bam,
            index_path: None,
            reference_fasta: None,
            chrom: "chrT",
            start: Some(0),
            end: Some(80),
            level: 0,
            tile_index: 0,
            chrom_global_start: 0,
            guides_only: false,
        })
        .unwrap_err();
        assert_eq!(err.code(), "REFERENCE_REQUIRED");

        let bytes = alignment_tile_binary(&AlignmentTileParams {
            bam_path: &bam,
            index_path: None,
            reference_fasta: Some(&fasta_path),
            chrom: "chrT",
            start: Some(0),
            end: Some(80),
            level: 0,
            tile_index: 0,
            chrom_global_start: 0,
            guides_only: false,
        })
        .unwrap();
        let decoded = decode_dfat(&bytes);
        assert_eq!(decoded.reads.len(), 1);
        assert_eq!(decoded.reads[0].mismatches.len(), 1);
        assert_eq!(decoded.reads[0].mismatches[0].pos, 14);
        assert_eq!(
            decoded.reads[0].mismatches[0].ref_base.as_deref(),
            Some("A")
        );
        assert_eq!(
            decoded.reads[0].mismatches[0].read_base.as_deref(),
            Some("T")
        );
        assert_eq!(decoded.reads[0].mismatches[0].base_q, Some(40));

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn alignment_tile_truncation_stride_and_server_dispatch() {
        let dir = temp_dir("server-dispatch");
        let rec = make_record(
            b"r0",
            10,
            vec![Cigar::Match(10)],
            b"AAAAAAAAAA",
            &[40; 10],
            0,
            60,
            Some(0),
            Some("10"),
        );
        let bam = write_indexed_bam(&dir, 2000, &[rec]);
        let mut cache = WorkerReaderCache::new();

        let ping_req = br#"{"id":7,"op":"ping"}"#;
        let (id, status, payload) = execute_server_request(&mut cache, ping_req);
        assert_eq!(id, 7);
        assert_eq!(status, STATUS_OK_JSON);
        let ping_val: serde_json::Value = serde_json::from_slice(&payload).unwrap();
        assert_eq!(ping_val["ok"], true);
        assert_eq!(ping_val["schema"], 2);

        let cov_req = serde_json::json!({
            "id": 9,
            "op": "coverage-tile",
            "bam": bam.to_string_lossy(),
            "chrom": "chrT",
            "start": 0,
            "end": 100,
            "bins": 10
        });
        let (cid, cstatus, cpayload) =
            execute_server_request(&mut cache, &serde_json::to_vec(&cov_req).unwrap());
        assert_eq!(cid, 9);
        assert_eq!(cstatus, STATUS_OK_JSON);
        let cov_val: serde_json::Value = serde_json::from_slice(&cpayload).unwrap();
        assert_eq!(cov_val["maxDepth"], 1.0);

        let coarse_req = serde_json::json!({
            "id": 11,
            "op": "alignment-tile",
            "bam": bam.to_string_lossy(),
            "chrom": "chrT",
            "level": 9,
            "tileIndex": 0
        });
        let (aid, astatus, apayload) =
            execute_server_request(&mut cache, &serde_json::to_vec(&coarse_req).unwrap());
        assert_eq!(aid, 11);
        assert_eq!(astatus, STATUS_OK_BINARY);
        let coarse_decoded = decode_dfat(&apayload);
        assert!(!coarse_decoded.fine);
        assert_eq!(coarse_decoded.reads.len(), 0);
        assert_eq!(coarse_decoded.source_count, 0);

        let mut synthetic_reads = Vec::with_capacity(READ_TILE_MAX_RECORDS + 5);
        let mut synthetic_blocks = Vec::with_capacity(READ_TILE_MAX_RECORDS + 5);
        let qname_blob = b"r".to_vec();
        for i in 0..(READ_TILE_MAX_RECORDS + 5) {
            synthetic_blocks.push((i as u32, (i + 10) as u32));
            synthetic_reads.push(ParsedRead {
                start: i as u32,
                end: (i + 10) as u32,
                flag: 0,
                mapq: 60,
                mate_start: -1,
                template_length: 0,
                qname_start: 0,
                qname_end: 1,
                block_start: i,
                block_end: i + 1,
                mm_start: 0,
                mm_end: 0,
            });
        }
        let stride = synthetic_reads.len().div_ceil(READ_TILE_MAX_RECORDS);
        assert_eq!(stride, 2);
        let displayed: Vec<usize> = (0..synthetic_reads.len()).step_by(stride).collect();
        let trunc_bytes = encode_dfat_v1(
            "chrT",
            0,
            0,
            0,
            200_000,
            true,
            true,
            synthetic_reads.len() as u32,
            &displayed,
            &synthetic_reads,
            &qname_blob,
            &synthetic_blocks,
            &[],
            &[],
        );
        let trunc_decoded = decode_dfat(&trunc_bytes);
        assert!(trunc_decoded.truncated);
        assert_eq!(
            trunc_decoded.source_count as usize,
            READ_TILE_MAX_RECORDS + 5
        );
        assert_eq!(trunc_decoded.reads.len(), displayed.len());

        fs::remove_dir_all(&dir).unwrap();
    }
}
