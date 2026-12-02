
use anyhow::{anyhow, Result};
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::Path;

use crate::error::IndexerError;

const SOURCE_MAP_STRIDE: u64 = 65536;

pub struct FastaSourceMap {
    sequence_start: u64,
    checkpoints: Vec<u64>,
}

impl FastaSourceMap {
    fn new(sequence_start: u64) -> Self {
        Self {
            sequence_start,
            checkpoints: vec![0; (sequence_start / SOURCE_MAP_STRIDE + 1) as usize],
        }
    }

    fn append_line(&mut self, bases: &mut Vec<u8>, mut line: &[u8], mut source_offset: u64) {
        let end = source_offset + line.len() as u64;
        let mut checkpoint = self.checkpoints.len() as u64 * SOURCE_MAP_STRIDE;
        while checkpoint <= end {
            let (before, after) = line.split_at((checkpoint - source_offset) as usize);
            append_bases(bases, before);
            self.checkpoints.push(bases.len() as u64);
            line = after;
            source_offset = checkpoint;
            checkpoint += SOURCE_MAP_STRIDE;
        }
        append_bases(bases, line);
    }

    pub fn write_to(&self, mut writer: impl Write, sequence_length: u64) -> io::Result<()> {
        writer.write_all(b"DFASM001")?;
        writer.write_all(&self.sequence_start.to_le_bytes())?;
        writer.write_all(&sequence_length.to_le_bytes())?;
        for count in &self.checkpoints {
            writer.write_all(&count.to_le_bytes())?;
        }
        Ok(())
    }
}

fn open_maybe_gzip(path: &Path) -> Result<(Box<dyn BufRead>, bool)> {
    let file = File::open(path)
        .map_err(|e| IndexerError::IoFailed(format!("{}: {}", path.display(), e)))?;
    let mut buf = BufReader::with_capacity(1 << 20, file);
    if buf.fill_buf()?.starts_with(&[0x1f, 0x8b]) {
        Ok((
            Box::new(BufReader::with_capacity(
                1 << 20,
                flate2::read::MultiGzDecoder::new(buf),
            )),
            true,
        ))
    } else {
        Ok((Box::new(buf), false))
    }
}

pub fn looks_like_fasta(path: &Path) -> Result<bool> {
    if !path.exists() {
        return Ok(false);
    }
    let (mut reader, _) = open_maybe_gzip(path)?;
    let mut byte = [0u8; 1];
    loop {
        if reader.read(&mut byte)? == 0 {
            return Ok(false);
        }
        if !byte[0].is_ascii_whitespace() {
            return Ok(byte[0] == b'>');
        }
    }
}

pub fn read_single_fasta(path: &Path) -> Result<(String, Vec<u8>)> {
    let (id, bases, _) = parse_single_fasta(path, false)?;
    Ok((id, bases))
}

pub fn read_single_fasta_with_source_map(path: &Path) -> Result<(Vec<u8>, Option<FastaSourceMap>)> {
    let (_, bases, source_map) = parse_single_fasta(path, true)?;
    Ok((bases, source_map))
}

fn parse_single_fasta(
    path: &Path,
    map_source: bool,
) -> Result<(String, Vec<u8>, Option<FastaSourceMap>)> {
    let (mut reader, compressed) = open_maybe_gzip(path)?;
    let mut bases = Vec::new();
    let mut record_id: Option<String> = None;
    let mut line = Vec::new();
    let mut source_offset = 0;
    let mut source_map = None;
    loop {
        line.clear();
        let line_bytes = reader.read_until(b'\n', &mut line)?;
        if line_bytes == 0 {
            break;
        }
        let line_start = source_offset;
        source_offset += line_bytes as u64;
        if line.first() == Some(&b'>') {
            let id = fasta_header_id(&String::from_utf8_lossy(&line))?;
            if let Some(first) = &record_id {
                return Err(anyhow!(
                    "{}: FASTA contains multiple records ({first}, {id}); multi-record FASTA is not supported, exactly one sequence is required",
                    path.display()
                ));
            }
            record_id = Some(id);
            if map_source && !compressed {
                source_map = Some(FastaSourceMap::new(source_offset));
            }
            continue;
        }
        if record_id.is_none() {
            if line.iter().all(u8::is_ascii_whitespace) {
                continue;
            }
            return Err(anyhow!(
                "{}: FASTA sequence appears before its header",
                path.display()
            ));
        }
        if let Some(source_map) = &mut source_map {
            source_map.append_line(&mut bases, &line, line_start);
        } else {
            append_bases(&mut bases, &line);
        }
    }
    let id = record_id.ok_or_else(|| anyhow!("{}: FASTA contains no record", path.display()))?;
    Ok((id, bases, source_map))
}

fn append_bases(bases: &mut Vec<u8>, bytes: &[u8]) {
    bases.extend(
        bytes
            .iter()
            .filter(|b| !b.is_ascii_whitespace())
            .map(u8::to_ascii_lowercase),
    );
}

pub(crate) fn fasta_header_id(line: &str) -> Result<String> {
    let id = line
        .strip_prefix('>')
        .and_then(|header| header.split_ascii_whitespace().next())
        .filter(|id| !id.is_empty())
        .ok_or_else(|| anyhow!("FASTA header has no sequence ID"))?;
    Ok(id.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn write_temp(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "dna-indexer-fasta-input-{}-{}",
            name,
            std::process::id()
        ));
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn reads_one_record_and_lowercases() {
        let path = write_temp("one", b"\n>NC_1 Homo sapiens\nACgt\r\nNN\n");
        assert!(looks_like_fasta(&path).unwrap());
        let (id, seq) = read_single_fasta(&path).unwrap();
        assert_eq!(id, "NC_1");
        assert_eq!(seq, b"acgtnn");
        std::fs::remove_file(path).ok();
    }

    #[test]
    fn reads_gzip_input() {
        let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        enc.write_all(b">chr1\nACGT\n").unwrap();
        let path = write_temp("gz", &enc.finish().unwrap());
        assert!(looks_like_fasta(&path).unwrap());
        assert_eq!(read_single_fasta(&path).unwrap().1, b"acgt");
        std::fs::remove_file(path).ok();
    }

    #[test]
    fn rejects_second_record() {
        let path = write_temp("two", b">a\nACGT\n>b\nACGT\n");
        let err = read_single_fasta(&path).unwrap_err().to_string();
        assert!(err.contains("FASTA contains multiple records"));
        assert!(err.contains("multi-record"));
        std::fs::remove_file(path).ok();
    }

    #[test]
    fn genbank_is_not_fasta() {
        let path = write_temp("gb", b"LOCUS       X 4 bp DNA linear\n//\n");
        assert!(!looks_like_fasta(&path).unwrap());
        std::fs::remove_file(path).ok();
    }
}
