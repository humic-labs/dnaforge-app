use std::io::{BufRead, BufReader};
use std::path::Path;

use dna_genbank::{decompose_location, read_first_genbank_record};
use gb_io::seq::{Seq, Topology};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct ParsedPart {
    pub start: i64,
    pub end: i64,
    pub strand: i32,
}

#[derive(Debug, Serialize)]
pub struct ParsedFeature {
    #[serde(rename = "type")]
    pub kind: String,
    pub label: Option<String>,
    pub note: Vec<String>,
    pub gene: Option<String>,
    pub product: Option<String>,
    pub locus_tag: Option<String>,
    pub start: i64,
    pub end: i64,
    pub strand: i32,
    pub parts: Vec<ParsedPart>,
    pub extracted: String,
}

#[derive(Debug, Serialize)]
pub struct ParsedRecord {
    pub file_path: String,
    pub name: String,
    pub sequence: String,
    pub length: usize,
    pub circular: bool,
    pub date: Option<String>,
    pub keywords: Option<String>,
    pub features: Vec<ParsedFeature>,
    pub has_more_records: bool,
    pub error: Option<String>,
}

fn join_wrapped(value: &str) -> String {
    value.replace('\n', " ")
}

fn qualifier_first(feature: &gb_io::seq::Feature, key: &str) -> Option<String> {
    feature
        .qualifier_values(key.into())
        .next()
        .map(join_wrapped)
}

fn qualifier_all(feature: &gb_io::seq::Feature, key: &str) -> Vec<String> {
    feature.qualifier_values(key.into()).map(join_wrapped).collect()
}

fn build_feature(feature: &gb_io::seq::Feature, seq: &Seq) -> ParsedFeature {
    let seq_len = seq.seq.len() as u64;
    let decomposed = decompose_location(&feature.location, seq_len).ok();
    let strand = decomposed
        .as_ref()
        .map(|d| d.strand.as_i32())
        .unwrap_or(1);
    let mut parts: Vec<ParsedPart> = decomposed
        .map(|d| {
            d.spans
                .into_iter()
                .map(|span| ParsedPart {
                    start: span.start.saturating_sub(1) as i64,
                    end: span.end as i64,
                    strand: span.strand.as_i32(),
                })
                .collect()
        })
        .unwrap_or_default();
    let (start, end) = match feature.location.find_bounds() {
        Ok((raw_start, raw_end)) => (raw_start, raw_end),
        Err(_) => parts
            .first()
            .zip(parts.last())
            .map(|(first, last)| (first.start, last.end))
            .unwrap_or((0, 0)),
    };
    if parts.is_empty() {
        parts.push(ParsedPart { start, end, strand });
    }
    let extracted = seq
        .extract_location(&feature.location)
        .ok()
        .map(|bytes| String::from_utf8_lossy(&bytes).to_ascii_uppercase())
        .unwrap_or_default();
    ParsedFeature {
        kind: feature.kind.to_string(),
        label: qualifier_first(feature, "label"),
        note: qualifier_all(feature, "note"),
        gene: qualifier_first(feature, "gene"),
        product: qualifier_first(feature, "product"),
        locus_tag: qualifier_first(feature, "locus_tag"),
        start,
        end,
        strand,
        parts,
        extracted,
    }
}

fn build_record(seq: &Seq, path: &Path) -> ParsedRecord {
    let sequence = String::from_utf8_lossy(&seq.seq).to_string();
    ParsedRecord {
        file_path: path.display().to_string(),
        name: seq.name.clone().unwrap_or_default(),
        length: sequence.len(),
        circular: matches!(seq.topology, Topology::Circular),
        date: seq.date.as_ref().map(|date| date.to_string()),
        keywords: seq.keywords.as_ref().map(|kw| join_wrapped(kw)),
        features: seq.features.iter().map(|f| build_feature(f, seq)).collect(),
        has_more_records: false,
        error: None,
        sequence,
    }
}

fn error_record(path: &Path, message: String) -> ParsedRecord {
    ParsedRecord {
        file_path: path.display().to_string(),
        name: String::new(),
        sequence: String::new(),
        length: 0,
        circular: false,
        date: None,
        keywords: None,
        features: Vec::new(),
        has_more_records: false,
        error: Some(message),
    }
}

pub fn parse_genbank_file(path: &Path) -> ParsedRecord {
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(err) => return error_record(path, format!("open failed: {err}")),
    };
    parse_genbank_reader(BufReader::new(file), path)
}

fn parse_genbank_reader<R: BufRead>(input: R, path: &Path) -> ParsedRecord {
    match read_first_genbank_record(input) {
        Ok(Some((seq, has_more_records))) => {
            let mut record = build_record(&seq, path);
            record.has_more_records = has_more_records;
            record
        }
        Ok(None) => error_record(path, "no records in file".to_string()),
        Err(err) => error_record(path, format!("parse failed: {err}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn parse(text: &str) -> ParsedRecord {
        parse_genbank_reader(Cursor::new(text.as_bytes().to_vec()), Path::new("record.gb"))
    }

    const BODY: &str = "FEATURES             Location/Qualifiers\n     misc_feature    1..4\n                     /label=\"part\"\nORIGIN\n        1 acgtacgtac\n//\n";

    #[test]
    fn locus_name_with_colon_keeps_name_and_topology() {
        let record = parse(&format!(
            "LOCUS       pJ02B2Gm:Rm_AF          10 bp    ds-DNA  circular SYN 06-AUG-2018\n{BODY}"
        ));
        assert_eq!(record.error, None);
        assert_eq!(record.name, "pJ02B2Gm:Rm_AF");
        assert!(record.circular);
        assert_eq!(record.date.as_deref(), Some("06-AUG-2018"));
        assert_eq!(record.sequence, "acgtacgtac");
        assert_eq!(record.features.len(), 1);
    }

    #[test]
    fn plain_locus_name_is_unchanged() {
        let record = parse(&format!(
            "LOCUS       pUC19          10 bp    DNA     linear   SYN 06-AUG-2018\n{BODY}"
        ));
        assert_eq!(record.name, "pUC19");
        assert!(!record.circular);
    }

    #[test]
    fn preamble_before_locus_is_kept() {
        let record = parse(&format!(
            "exported by a tool\nLOCUS       a:b:c          10 bp    DNA     circular SYN 06-AUG-2018\n{BODY}"
        ));
        assert_eq!(record.name, "a:b:c");
        assert!(record.circular);
    }

    #[test]
    fn join_of_complements_and_origin_wrap_preserve_strand_and_bounds() {
        let text = "\
LOCUS       plasmid                 20 bp    DNA     circular SYN 01-JAN-2025
FEATURES             Location/Qualifiers
     CDS             join(complement(1..5),complement(10..15))
                     /gene=\"revGene\"
     gene            18..4
                     /gene=\"wrapGene\"
ORIGIN
        1 acgtacgtac gtacgtacgt
//
";
        let record = parse(text);
        assert_eq!(record.error, None);
        assert_eq!(record.features.len(), 2);
        assert_eq!(record.features[0].strand, -1);
        assert_eq!(record.features[0].parts.len(), 2);
        assert!(record.features[0].parts.iter().all(|p| p.strand == -1));
        assert_eq!(record.features[1].start, 17);
        assert_eq!(record.features[1].end, 4);
        assert_eq!(record.features[1].parts.len(), 2);
        assert_eq!((record.features[1].parts[0].start, record.features[1].parts[0].end), (17, 20));
        assert_eq!((record.features[1].parts[1].start, record.features[1].parts[1].end), (0, 4));
    }
}
