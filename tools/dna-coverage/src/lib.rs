pub mod alignment_tile;

use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use rust_htslib::bam::{self, record::Cigar, IndexedReader, Read};
use serde::Serialize;

static TEMP_FILE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CoverageProvenance {
    pub method: String,
    pub exact: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CoverageTile {
    pub chrom: String,
    pub start: i64,
    pub end: i64,
    pub bins: Vec<f64>,
    pub bin_size: usize,
    pub max_depth: f64,
    pub provenance: CoverageProvenance,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BaseLayerSummary {
    pub aligned_base_count: u64,
    pub mean_depth: f64,
    pub chrom: String,
    pub chrom_length: i64,
    pub base_bins: usize,
    pub base_bin_bp: i64,
    pub max_depth: f64,
    pub out_path: PathBuf,
    pub provenance: CoverageProvenance,
}

#[derive(Debug)]
pub struct MaxPoolBuilder {
    start: i64,
    end: i64,
    bins: usize,
    bin_size: usize,
    intervals: Vec<(i64, i64)>,
}

struct StreamingPeakBins {
    start: i64,
    end: i64,
    base_bin_bp: i64,
    values: Vec<u32>,
    active_ends: BinaryHeap<Reverse<i64>>,
    cursor: i64,
}

impl StreamingPeakBins {
    fn new(chrom_length: i64, base_bins: usize) -> anyhow::Result<Self> {
        anyhow::ensure!(chrom_length > 0, "chromosome length must be positive");
        anyhow::ensure!(base_bins > 0, "base-bins must be positive");
        let base_bin_bp = ceil_div_i64(chrom_length, i64::try_from(base_bins)?)?.max(1);
        Self::new_window(0, chrom_length, base_bins, base_bin_bp)
    }

    fn new_window(start: i64, end: i64, bins: usize, bin_bp: i64) -> anyhow::Result<Self> {
        anyhow::ensure!(end > start, "end must be greater than start");
        anyhow::ensure!(bins > 0, "bins must be positive");
        anyhow::ensure!(bin_bp > 0, "bin-size must be positive");
        Ok(Self {
            start,
            end,
            base_bin_bp: bin_bp,
            values: vec![0_u32; bins],
            active_ends: BinaryHeap::new(),
            cursor: start,
        })
    }

    fn record_segment(&mut self, seg_end: i64) -> anyhow::Result<()> {
        if seg_end <= self.cursor || self.active_ends.is_empty() {
            self.cursor = seg_end.max(self.cursor);
            return Ok(());
        }
        let max_bin = self.values.len().saturating_sub(1);
        let first = usize::try_from((self.cursor - self.start) / self.base_bin_bp)?.min(max_bin);
        let last = usize::try_from((seg_end - 1 - self.start) / self.base_bin_bp)?.min(max_bin);
        let depth = u32::try_from(self.active_ends.len()).unwrap_or(u32::MAX);
        for value in &mut self.values[first..=last] {
            *value = (*value).max(depth);
        }
        self.cursor = seg_end;
        Ok(())
    }

    fn advance_to(&mut self, position: i64) -> anyhow::Result<()> {
        anyhow::ensure!(
            position >= self.cursor,
            "alignment records are not coordinate-sorted: {} followed {}",
            position,
            self.cursor
        );
        let target = position.min(self.end);
        while let Some(&Reverse(next_end)) = self.active_ends.peek() {
            if next_end > target {
                break;
            }
            self.record_segment(next_end)?;
            while self.active_ends.peek() == Some(&Reverse(next_end)) {
                self.active_ends.pop();
            }
        }
        self.record_segment(target)
    }

    fn add_interval(&mut self, raw_start: i64, raw_end: i64) -> anyhow::Result<()> {
        let start = raw_start.max(self.start).min(self.end);
        let end = raw_end.max(self.start).min(self.end);
        anyhow::ensure!(
            start >= self.cursor,
            "alignment records are not coordinate-sorted: {} followed {}",
            start,
            self.cursor
        );
        self.advance_to(start)?;
        if end > start {
            self.active_ends.push(Reverse(end));
        }
        Ok(())
    }

    fn finish(mut self) -> anyhow::Result<Vec<f32>> {
        self.advance_to(self.end)?;
        Ok(self.values.into_iter().map(|v| v as f32).collect())
    }

    fn finish_f64(mut self) -> anyhow::Result<Vec<f64>> {
        self.advance_to(self.end)?;
        Ok(self.values.into_iter().map(f64::from).collect())
    }
}

impl MaxPoolBuilder {
    pub fn new(start: i64, end: i64, bins: usize) -> anyhow::Result<Self> {
        anyhow::ensure!(end > start, "end must be greater than start");
        anyhow::ensure!(bins > 0, "bins must be positive");

        let span = usize::try_from(end - start)?;
        Ok(Self {
            start,
            end,
            bins,
            bin_size: coverage_bin_size(span, bins),
            intervals: Vec::new(),
        })
    }

    pub fn new_with_bin_size(start: i64, end: i64, bin_size: usize) -> anyhow::Result<Self> {
        anyhow::ensure!(end > start, "end must be greater than start");
        anyhow::ensure!(bin_size > 0, "bin-size must be positive");

        let span = usize::try_from(end - start)?;
        Ok(Self {
            start,
            end,
            bins: ceil_div_usize(span, bin_size).max(1),
            bin_size,
            intervals: Vec::new(),
        })
    }

    pub fn add_interval(&mut self, raw_start: i64, raw_end: i64) -> anyhow::Result<()> {
        let clipped_start = raw_start.max(self.start);
        let clipped_end = raw_end.min(self.end);
        if clipped_end <= clipped_start {
            return Ok(());
        }
        self.intervals.push((clipped_start, clipped_end));
        Ok(())
    }

    pub fn finish(mut self) -> Vec<f64> {
        self.intervals.sort_unstable();
        let bin_bp = i64::try_from(self.bin_size).expect("validated bin_size");
        let mut sweep =
            StreamingPeakBins::new_window(self.start, self.end, self.bins, bin_bp)
                .expect("validated window");
        for (start, end) in self.intervals {
            sweep.add_interval(start, end).expect("sorted intervals");
        }
        sweep.finish_f64().expect("validated finish")
    }

    pub fn bin_size(&self) -> usize {
        self.bin_size
    }
}

fn for_each_aligned_block(
    record: &bam::Record,
    mut visit: impl FnMut(i64, i64) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    let mut position = record.pos();
    for operation in record.cigar().iter() {
        match operation {
            Cigar::Match(length) | Cigar::Equal(length) | Cigar::Diff(length) => {
                let end = position + i64::from(*length);
                visit(position, end)?;
                position = end;
            }
            Cigar::Del(length) | Cigar::RefSkip(length) => position += i64::from(*length),
            Cigar::Ins(_) | Cigar::SoftClip(_) | Cigar::HardClip(_) | Cigar::Pad(_) => {}
        }
    }
    Ok(())
}

fn drain_pending_blocks(
    pending: &mut BinaryHeap<Reverse<(i64, i64)>>,
    sweep: &mut StreamingPeakBins,
    through: i64,
) -> anyhow::Result<()> {
    while let Some(&Reverse((start, end))) = pending.peek() {
        if start > through {
            break;
        }
        pending.pop();
        sweep.add_interval(start, end)?;
    }
    Ok(())
}

pub(crate) fn open_indexed_reader(
    bam_path: &Path,
    index_path: Option<&Path>,
    reference_fasta: Option<&Path>,
    threads: usize,
) -> anyhow::Result<IndexedReader> {
    anyhow::ensure!(threads > 0, "threads must be positive");
    let mut reader = match index_path {
        Some(path) => IndexedReader::from_path_and_index(bam_path, path)?,
        None => IndexedReader::from_path(bam_path)?,
    };
    reader.set_threads(threads)?;
    if let Some(path) = reference_fasta {
        reader.set_reference(path)?;
    }
    Ok(reader)
}

pub fn max_pool_intervals(start: i64, end: i64, bins: usize, intervals: &[(i64, i64)]) -> Vec<f64> {
    try_max_pool_intervals(start, end, bins, intervals).expect("valid max-pool request")
}

pub fn try_max_pool_intervals(
    start: i64,
    end: i64,
    bins: usize,
    intervals: &[(i64, i64)],
) -> anyhow::Result<Vec<f64>> {
    let mut builder = MaxPoolBuilder::new(start, end, bins)?;
    for &(raw_start, raw_end) in intervals {
        builder.add_interval(raw_start, raw_end)?;
    }
    Ok(builder.finish())
}

pub fn coverage_bin_size(span: usize, bins: usize) -> usize {
    ceil_div_usize(span, bins).max(1)
}

pub fn coverage_tile_from_bam(
    bam_path: &Path,
    index_path: Option<&Path>,
    reference_fasta: Option<&Path>,
    chrom: &str,
    start: i64,
    end: i64,
    bins: usize,
) -> anyhow::Result<CoverageTile> {
    coverage_tile_from_bam_with_optional_bin_size(
        bam_path,
        index_path,
        reference_fasta,
        chrom,
        start,
        end,
        bins,
        None,
    )
}

pub fn coverage_tile_from_bam_with_bin_size(
    bam_path: &Path,
    index_path: Option<&Path>,
    reference_fasta: Option<&Path>,
    chrom: &str,
    start: i64,
    end: i64,
    bin_size: usize,
) -> anyhow::Result<CoverageTile> {
    coverage_tile_from_bam_with_optional_bin_size(
        bam_path,
        index_path,
        reference_fasta,
        chrom,
        start,
        end,
        1,
        Some(bin_size),
    )
}

pub fn coverage_tile_with_reader(
    reader: &mut IndexedReader,
    chrom: &str,
    start: i64,
    end: i64,
    bins: usize,
    bin_size: Option<usize>,
) -> anyhow::Result<CoverageTile> {
    anyhow::ensure!(end > start, "end must be greater than start");
    let span = usize::try_from(end - start)?;
    let (actual_bins, resolved_bin_size) = match bin_size {
        Some(size) => {
            anyhow::ensure!(size > 0, "bin-size must be positive");
            (ceil_div_usize(span, size).max(1), size)
        }
        None => {
            anyhow::ensure!(bins > 0, "bins must be positive");
            (bins, coverage_bin_size(span, bins))
        }
    };

    reader.fetch((chrom, start, end))?;

    let mut sweep = StreamingPeakBins::new_window(
        start,
        end,
        actual_bins,
        i64::try_from(resolved_bin_size)?,
    )?;
    let mut pending_blocks = BinaryHeap::new();
    let mut record = bam::Record::new();
    while let Some(result) = reader.read(&mut record) {
        result?;
        if record.is_unmapped() || record.is_secondary() || record.is_supplementary() {
            continue;
        }
        drain_pending_blocks(&mut pending_blocks, &mut sweep, record.pos().max(start))?;
        for_each_aligned_block(&record, |blk_start, blk_end| {
            let clipped_start = blk_start.max(start);
            let clipped_end = blk_end.min(end);
            if clipped_end > clipped_start {
                pending_blocks.push(Reverse((clipped_start, clipped_end)));
            }
            Ok(())
        })?;
    }
    drain_pending_blocks(&mut pending_blocks, &mut sweep, i64::MAX)?;

    let values = sweep.finish_f64()?;
    let max_depth = values.iter().copied().fold(0_f64, f64::max);

    Ok(CoverageTile {
        chrom: chrom.to_string(),
        start,
        end,
        bins: values,
        bin_size: resolved_bin_size,
        max_depth,
        provenance: CoverageProvenance {
            method: "rust-htslib-window-peak".to_string(),
            exact: true,
        },
    })
}

fn coverage_tile_from_bam_with_optional_bin_size(
    bam_path: &Path,
    index_path: Option<&Path>,
    reference_fasta: Option<&Path>,
    chrom: &str,
    start: i64,
    end: i64,
    bins: usize,
    bin_size: Option<usize>,
) -> anyhow::Result<CoverageTile> {
    let mut reader = open_indexed_reader(bam_path, index_path, reference_fasta, 1)?;
    coverage_tile_with_reader(&mut reader, chrom, start, end, bins, bin_size)
}

pub fn build_base_layer_from_bam(
    bam_path: &Path,
    index_path: Option<&Path>,
    reference_fasta: Option<&Path>,
    chrom: &str,
    base_bins: usize,
    threads: usize,
    out_path: &Path,
) -> anyhow::Result<BaseLayerSummary> {
    anyhow::ensure!(base_bins > 0, "base-bins must be positive");
    anyhow::ensure!(threads > 0, "threads must be positive");

    let mut reader = open_indexed_reader(bam_path, index_path, reference_fasta, threads)?;
    let tid = reader
        .header()
        .tid(chrom.as_bytes())
        .ok_or_else(|| anyhow::anyhow!("chrom {chrom} not found in BAM header"))?;
    let chrom_length = reader
        .header()
        .target_len(tid)
        .ok_or_else(|| anyhow::anyhow!("chrom {chrom} length missing in BAM header"))?
        as i64;
    anyhow::ensure!(chrom_length > 0, "chrom {chrom} has non-positive length");

    let mut sweep = StreamingPeakBins::new(chrom_length, base_bins)?;
    let base_bin_bp = sweep.base_bin_bp;
    let mut pending_blocks = BinaryHeap::new();
    let mut aligned_base_count = 0_u64;
    let mut record = bam::Record::new();

    reader.fetch((chrom, 0, chrom_length))?;
    while let Some(result) = reader.read(&mut record) {
        result?;
        if record.is_unmapped() || record.is_secondary() || record.is_supplementary() {
            continue;
        }
        drain_pending_blocks(&mut pending_blocks, &mut sweep, record.pos())?;
        for_each_aligned_block(&record, |start, end| {
            let clipped_start = start.max(0);
            let clipped_end = end.min(chrom_length);
            if clipped_end > clipped_start {
                aligned_base_count = aligned_base_count
                    .checked_add(u64::try_from(clipped_end - clipped_start)?)
                    .ok_or_else(|| anyhow::anyhow!("aligned base count overflow"))?;
            }
            pending_blocks.push(Reverse((start, end)));
            Ok(())
        })?;
    }
    drain_pending_blocks(&mut pending_blocks, &mut sweep, i64::MAX)?;
    let base = sweep.finish()?;

    atomic_write_npy_f32(out_path, &base)?;
    let max_depth = base.iter().copied().fold(0_f32, f32::max) as f64;
    Ok(BaseLayerSummary {
        aligned_base_count,
        mean_depth: aligned_base_count as f64 / chrom_length as f64,
        chrom: chrom.to_string(),
        chrom_length,
        base_bins,
        base_bin_bp,
        max_depth,
        out_path: out_path.to_path_buf(),
        provenance: CoverageProvenance {
            method: "rust-htslib-base-layer".to_string(),
            exact: true,
        },
    })
}

pub fn atomic_write_npy_f32(path: &Path, values: &[f32]) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let file_name = path
        .file_name()
        .ok_or_else(|| anyhow::anyhow!("output path has no file name"))?
        .to_string_lossy();
    let seq = TEMP_FILE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let tmp_path = path.with_file_name(format!(".{file_name}.{}.{seq}.tmp", std::process::id()));
    let write_result = write_npy_f32(&tmp_path, values).and_then(|()| {
        fs::rename(&tmp_path, path)?;
        Ok(())
    });
    if write_result.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_result
}

fn write_npy_f32(path: &Path, values: &[f32]) -> anyhow::Result<()> {
    let mut header = format!(
        "{{'descr': '<f4', 'fortran_order': False, 'shape': ({},), }}",
        values.len()
    );
    let preamble_len = 10;
    let header_len_with_newline = preamble_len + header.len() + 1;
    let padding = (16 - (header_len_with_newline % 16)) % 16;
    header.extend(std::iter::repeat_n(' ', padding));
    header.push('\n');
    anyhow::ensure!(
        header.len() <= u16::MAX as usize,
        "npy header too large for v1.0"
    );

    let mut writer = BufWriter::new(File::create(path)?);
    writer.write_all(b"\x93NUMPY")?;
    writer.write_all(&[1, 0])?;
    writer.write_all(&(header.len() as u16).to_le_bytes())?;
    writer.write_all(header.as_bytes())?;
    for value in values {
        writer.write_all(&value.to_le_bytes())?;
    }
    writer.flush()?;
    Ok(())
}

pub fn ceil_div_usize(value: usize, divisor: usize) -> usize {
    value.div_ceil(divisor)
}

fn ceil_div_i64(value: i64, divisor: i64) -> anyhow::Result<i64> {
    anyhow::ensure!(value >= 0, "ceil_div_i64 value must be non-negative");
    anyhow::ensure!(divisor > 0, "ceil_div_i64 divisor must be positive");
    let quotient = u64::try_from(value)?.div_ceil(u64::try_from(divisor)?);
    Ok(i64::try_from(quotient)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn max_pool_clips_intervals_and_reports_peak_depth_per_bin() {
        let bins = max_pool_intervals(
            100,
            140,
            4,
            &[(95, 112), (106, 126), (118, 139), (132, 150)],
        );

        assert_eq!(bins, vec![2.0, 2.0, 2.0, 2.0]);
    }

    #[test]
    fn max_pool_leaves_uncovered_bins_zero() {
        let bins = max_pool_intervals(0, 100, 5, &[(10, 20), (70, 85)]);

        assert_eq!(bins, vec![1.0, 0.0, 0.0, 1.0, 1.0]);
    }

    #[test]
    fn exact_bin_size_preserves_lod_width_for_clipped_segments() {
        let mut builder = MaxPoolBuilder::new_with_bin_size(100, 145, 16).unwrap();
        builder.add_interval(100, 120).unwrap();
        builder.add_interval(132, 145).unwrap();
        let bin_size = builder.bin_size();
        let bins = builder.finish();

        assert_eq!(bin_size, 16);
        assert_eq!(bins.len(), 3);
        assert_eq!(bins, vec![1.0, 1.0, 1.0]);
    }

    #[test]
    fn writes_numpy_v1_f32_vector() {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("dna-coverage-{suffix}.npy"));

        atomic_write_npy_f32(&path, &[1.5, 0.0, 2.25]).unwrap();

        let bytes = fs::read(&path).unwrap();
        fs::remove_file(&path).unwrap();
        assert_eq!(&bytes[0..6], b"\x93NUMPY");
        assert_eq!(&bytes[6..8], &[1, 0]);
        let header_len = u16::from_le_bytes([bytes[8], bytes[9]]) as usize;
        let header = std::str::from_utf8(&bytes[10..10 + header_len]).unwrap();
        assert!(header.contains("'descr': '<f4'"));
        assert!(header.contains("'shape': (3,)"));
        assert_eq!(bytes.len(), 10 + header_len + 3 * 4);
    }

    #[test]
    fn streaming_peak_bins_match_the_per_base_reference() {
        let intervals = vec![(0, 3), (1, 8), (1, 2), (4, 14), (7, 19), (12, 20), (12, 17)];
        let expected = max_pool_intervals(0, 20, 5, &intervals);
        let mut sweep = StreamingPeakBins::new(20, 5).unwrap();
        for &(start, end) in &intervals {
            sweep.add_interval(start, end).unwrap();
        }
        let actual = sweep.finish().unwrap();

        assert_eq!(
            actual,
            expected
                .into_iter()
                .map(|value| value as f32)
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn streaming_peak_bins_reject_unsorted_input() {
        let mut sweep = StreamingPeakBins::new(20, 5).unwrap();
        sweep.add_interval(10, 15).unwrap();

        assert!(sweep.add_interval(9, 12).is_err());
    }

    fn alignment_record(start: i64, operations: Vec<Cigar>, name: &[u8]) -> bam::Record {
        let length = operations
            .iter()
            .map(|operation| match operation {
                Cigar::Match(length)
                | Cigar::Equal(length)
                | Cigar::Diff(length)
                | Cigar::Ins(length)
                | Cigar::SoftClip(length) => *length as usize,
                _ => 0,
            })
            .sum();
        let mut record = bam::Record::new();
        record.set(
            name,
            Some(&bam::record::CigarString(operations)),
            &vec![b'A'; length],
            &vec![30; length],
        );
        record.set_tid(0);
        record.set_pos(start);
        record.set_flags(0);
        record.set_mapq(60);
        record
    }

    #[test]
    fn aligned_blocks_exclude_skips_deletions_and_clips() {
        let record = alignment_record(
            5,
            vec![
                Cigar::SoftClip(2),
                Cigar::Match(3),
                Cigar::Ins(2),
                Cigar::Equal(2),
                Cigar::Del(2),
                Cigar::Diff(1),
                Cigar::RefSkip(4),
                Cigar::Match(2),
                Cigar::HardClip(2),
            ],
            b"spliced",
        );
        let mut blocks = Vec::new();
        for_each_aligned_block(&record, |start, end| {
            blocks.push((start, end));
            Ok(())
        })
        .unwrap();
        assert_eq!(blocks, vec![(5, 8), (8, 10), (12, 13), (17, 19)]);
    }

    #[test]
    fn indexed_spliced_alignments_match_window_and_streaming_base_depths() {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let directory = std::env::temp_dir().join(format!("dna-coverage-spliced-{suffix}"));
        fs::create_dir(&directory).unwrap();
        let path = directory.join("reads.bam");
        let mut header = bam::Header::new();
        header.push_record(
            bam::header::HeaderRecord::new(b"HD")
                .push_tag(b"VN", "1.6")
                .push_tag(b"SO", "coordinate"),
        );
        header.push_record(
            bam::header::HeaderRecord::new(b"SQ")
                .push_tag(b"SN", "chrT")
                .push_tag(b"LN", 32),
        );
        {
            let mut writer = bam::Writer::from_path(&path, &header, bam::Format::Bam).unwrap();
            for record in [
                alignment_record(
                    0,
                    vec![Cigar::Match(3), Cigar::RefSkip(10), Cigar::Match(3)],
                    b"rna",
                ),
                alignment_record(1, vec![Cigar::Match(20)], b"dna"),
                alignment_record(5, vec![Cigar::Match(3)], b"nested"),
                alignment_record(
                    22,
                    vec![Cigar::Match(3), Cigar::Del(2), Cigar::Match(3)],
                    b"deletion",
                ),
            ] {
                writer.write(&record).unwrap();
            }
        }
        bam::index::build(&path, None, bam::index::Type::Bai, 1).unwrap();
        let expected: Vec<f64> = vec![
            1., 2., 2., 1., 1., 2., 2., 2., 1., 1., 1., 1., 1., 2., 2., 2., 1., 1., 1., 1., 1., 0.,
            1., 1., 1., 0., 0., 1., 1., 1., 0., 0.,
        ];
        let tile = coverage_tile_from_bam(&path, None, None, "chrT", 0, 32, 32).unwrap();
        assert_eq!(tile.bins, expected);
        let clipped =
            coverage_tile_from_bam_with_bin_size(&path, None, None, "chrT", 3, 13, 1).unwrap();
        assert_eq!(clipped.bins, expected[3..13]);
        let output = directory.join("base.npy");
        let summary =
            build_base_layer_from_bam(&path, None, None, "chrT", 32, 1, &output).unwrap();
        assert_eq!(summary.aligned_base_count, 35);
        assert_eq!(summary.mean_depth, 35.0 / 32.0);
        let coarse_output = directory.join("coarse.npy");
        let coarse_summary =
            build_base_layer_from_bam(&path, None, None, "chrT", 4, 1, &coarse_output).unwrap();
        assert_eq!(
            coarse_summary.aligned_base_count,
            summary.aligned_base_count
        );
        assert_eq!(coarse_summary.mean_depth, summary.mean_depth);
        let bytes = fs::read(output).unwrap();
        let actual: Vec<f32> = bytes[bytes.len() - 32 * 4..]
            .chunks_exact(4)
            .map(|chunk| f32::from_le_bytes(chunk.try_into().unwrap()))
            .collect();
        assert_eq!(
            actual,
            expected
                .iter()
                .map(|value| *value as f32)
                .collect::<Vec<_>>()
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn max_pool_handles_huge_chromosome_span_without_per_base_allocation() {
        let bins = max_pool_intervals(
            0,
            250_000_000,
            1_000,
            &[
                (125_000_010, 125_000_110),
                (100, 200),
                (125_000_050, 125_000_150),
            ],
        );
        assert_eq!(bins.len(), 1_000);
        assert_eq!(bins[0], 1.0);
        assert_eq!(bins[500], 2.0);
        assert_eq!(bins[999], 0.0);
    }

    #[test]
    fn ceil_div_i64_does_not_overflow_near_i64_max() {
        assert_eq!(ceil_div_i64(i64::MAX, 2).unwrap(), (i64::MAX / 2) + 1);
        assert_eq!(ceil_div_i64(i64::MAX, i64::MAX).unwrap(), 1);
        assert!(ceil_div_i64(-1, 2).is_err());
        assert!(ceil_div_i64(10, 0).is_err());
    }

    #[test]
    fn atomic_write_cleans_up_temp_file_on_rename_failure() {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("dna-coverage-cleanup-{suffix}"));
        let target_is_dir = dir.join("dest.npy");
        fs::create_dir_all(&target_is_dir).unwrap();

        assert!(atomic_write_npy_f32(&target_is_dir, &[1.0, 2.0]).is_err());
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "leftover tmp files: {leftovers:?}");
        fs::remove_dir_all(&dir).unwrap();
    }

    mod proptests {
        use super::*;
        use proptest::prelude::*;

        fn brute_force_base_depths(start: i64, end: i64, intervals: &[(i64, i64)]) -> Vec<u32> {
            let span = (end - start) as usize;
            let mut depths = vec![0u32; span];
            for &(raw_s, raw_e) in intervals {
                let s = raw_s.max(start);
                let e = raw_e.min(end);
                if e <= s {
                    continue;
                }
                for pos in s..e {
                    depths[(pos - start) as usize] += 1;
                }
            }
            depths
        }

        fn brute_force_max_pool(depths: &[u32], bins: usize, bin_size: usize) -> Vec<f64> {
            let mut out = vec![0.0_f64; bins];
            for (offset, &depth) in depths.iter().enumerate() {
                let bin = (offset / bin_size).min(bins - 1);
                out[bin] = out[bin].max(f64::from(depth));
            }
            out
        }

        fn window_and_intervals() -> impl Strategy<Value = (i64, i64, Vec<(i64, i64)>)> {
            (-40i64..200, 1i64..=160).prop_flat_map(|(start, span)| {
                let end = start + span;
                let lo = start - 20;
                let hi = end + 20;
                (
                    Just(start),
                    Just(end),
                    prop::collection::vec((lo..=hi, lo..=hi), 0..=40),
                )
            })
        }

        proptest! {
            #![proptest_config(ProptestConfig::with_cases(256))]

            #[test]
            fn max_pool_and_streaming_sweep_match_brute_force_base_depths(
                (start, end, intervals) in window_and_intervals(),
                bins in 1usize..=180,
            ) {
                let span = (end - start) as usize;
                let bin_size = coverage_bin_size(span, bins);
                let depths = brute_force_base_depths(start, end, &intervals);
                let expected = brute_force_max_pool(&depths, bins, bin_size);

                let actual = max_pool_intervals(start, end, bins, &intervals);
                prop_assert_eq!(&actual, &expected);

                let mut clipped_sorted: Vec<(i64, i64)> = intervals
                    .iter()
                    .filter_map(|&(s, e)| {
                        let cs = s.max(start);
                        let ce = e.min(end);
                        (ce > cs).then_some((cs, ce))
                    })
                    .collect();
                clipped_sorted.sort_unstable();
                let mut sweep =
                    StreamingPeakBins::new_window(start, end, bins, bin_size as i64).unwrap();
                for (s, e) in clipped_sorted {
                    sweep.add_interval(s, e).unwrap();
                }
                let streamed = sweep.finish_f64().unwrap();
                prop_assert_eq!(streamed, expected);
            }

            #[test]
            fn zoom_pyramid_coarsening_is_exact_and_monotone_envelope(
                (start, end, intervals) in window_and_intervals(),
                fine_bin_size in 1usize..=16,
                factor in 1usize..=8,
            ) {
                let coarse_bin_size = fine_bin_size * factor;
                let depths = brute_force_base_depths(start, end, &intervals);

                let mut fine_builder =
                    MaxPoolBuilder::new_with_bin_size(start, end, fine_bin_size).unwrap();
                let mut coarse_builder =
                    MaxPoolBuilder::new_with_bin_size(start, end, coarse_bin_size).unwrap();
                for &(s, e) in &intervals {
                    fine_builder.add_interval(s, e).unwrap();
                    coarse_builder.add_interval(s, e).unwrap();
                }
                let fine = fine_builder.finish();
                let coarse = coarse_builder.finish();

                for (coarse_idx, &coarse_val) in coarse.iter().enumerate() {
                    let lo = coarse_idx * factor;
                    let hi = (lo + factor).min(fine.len());
                    let expected_peak = fine[lo..hi].iter().copied().fold(0.0_f64, f64::max);
                    prop_assert_eq!(coarse_val, expected_peak);
                }

                let global_max = depths.iter().copied().max().unwrap_or(0) as f64;
                let fine_max = fine.iter().copied().fold(0.0_f64, f64::max);
                let coarse_max = coarse.iter().copied().fold(0.0_f64, f64::max);
                prop_assert_eq!(fine_max, global_max);
                prop_assert_eq!(coarse_max, global_max);

                for (offset, &base_depth) in depths.iter().enumerate() {
                    let f_val = fine[offset / fine_bin_size];
                    let c_val = coarse[offset / coarse_bin_size];
                    prop_assert!(f64::from(base_depth) <= f_val);
                    prop_assert!(f_val <= c_val);
                    prop_assert!(c_val <= global_max);
                }
            }

            #[test]
            fn adding_intervals_is_monotone_and_order_invariant(
                (start, end, mut intervals) in window_and_intervals(),
                extra in prop::collection::vec((-60i64..240, -60i64..240), 0..=10),
                bins in 1usize..=64,
            ) {
                let base = max_pool_intervals(start, end, bins, &intervals);
                intervals.reverse();
                let reversed = max_pool_intervals(start, end, bins, &intervals);
                prop_assert_eq!(&base, &reversed);

                let mut combined = intervals;
                combined.extend(extra);
                let augmented = max_pool_intervals(start, end, bins, &combined);
                for (before, after) in base.iter().zip(augmented.iter()) {
                    prop_assert!(after >= before);
                }
            }

            #[test]
            fn ceil_div_i64_satisfies_quotient_bounds(
                value in 0i64..=1_000_000_000,
                divisor in 1i64..=1_000_000,
            ) {
                let q = ceil_div_i64(value, divisor).unwrap();
                prop_assert!(q >= 0);
                prop_assert!(q * divisor >= value);
                if value > 0 {
                    prop_assert!((q - 1) * divisor < value);
                } else {
                    prop_assert_eq!(q, 0);
                }
            }
        }
    }
}
