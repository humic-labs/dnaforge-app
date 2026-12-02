use crate::error::{self, IndexerError};
use crate::model::{Feature, Interval, ParsedRecord, Strand, Topology};
use anyhow::Result;
use dna_genbank::{
    decompose_location as decompose_shared_location, location_uses_external, read_genbank_records,
    Strand as SharedStrand,
};
use gb_io::seq::{Feature as GbFeature, Location, Seq, Topology as GbTopology};
use std::collections::BTreeMap;
use std::io::BufReader;
use std::path::Path;

pub fn parse_genbank(path: &Path) -> Result<Vec<ParsedRecord>> {
    let failed =
        |e: &dyn std::fmt::Display| IndexerError::GenbankParseFailed(format!("{}: {}", path.display(), e));
    let file = std::fs::File::open(path).map_err(|e| failed(&e))?;
    let records = read_genbank_records(BufReader::new(file)).map_err(|e| failed(&e))?;
    if records.is_empty() {
        return Err(IndexerError::GenbankParseFailed(format!(
            "no records parsed from {}",
            path.display()
        ))
        .into());
    }
    records.into_iter().map(convert_seq).collect()
}

fn convert_seq(seq: Seq) -> Result<ParsedRecord> {
    let name = seq.name.clone().unwrap_or_else(|| "unnamed".to_string());
    let length = seq.len.unwrap_or(seq.seq.len()) as u64;
    let topology = match seq.topology {
        GbTopology::Linear => Topology::Linear,
        GbTopology::Circular => Topology::Circular,
    };
    let features: Vec<Feature> = seq
        .features
        .into_iter()
        .map(|f| convert_feature(f, length))
        .collect::<Result<Vec<_>>>()?
        .into_iter()
        .flatten()
        .collect();
    Ok(ParsedRecord {
        name,
        length,
        topology,
        features,
        sequence: seq.seq,
    })
}

fn convert_feature(f: GbFeature, record_length: u64) -> Result<Option<Feature>> {
    let location_string = format!("{}", f.location);

    if location_uses_external(&f.location) {
        let mut ctx = BTreeMap::new();
        ctx.insert(
            "feature_type".to_string(),
            serde_json::Value::String(f.kind.to_string()),
        );
        ctx.insert(
            "location".to_string(),
            serde_json::Value::String(location_string.clone()),
        );
        error::warning_json_stderr(
            "FEATURE_SKIPPED_EXTERNAL_LOCATION",
            "feature references an external accession; skipping (cannot resolve cross-record coords)",
            &ctx,
        );
        return Ok(None);
    }

    let (strand, intervals) = decompose_location(&f.location, record_length)?;
    if intervals.is_empty() {
        return Ok(None);
    }
    let qualifiers = f
        .qualifiers
        .into_iter()
        .map(|(k, v)| (k.to_string(), v))
        .collect();
    Ok(Some(Feature {
        feature_type: f.kind.to_string(),
        strand,
        intervals,
        qualifiers,
        location_string,
    }))
}

pub fn decompose_location(loc: &Location, record_length: u64) -> Result<(Strand, Vec<Interval>)> {
    let decomposed = decompose_shared_location(loc, record_length)
        .map_err(|err| IndexerError::GenbankParseFailed(err.to_string()))?;
    let strand = match decomposed.strand {
        SharedStrand::Plus => Strand::Plus,
        SharedStrand::Minus => Strand::Minus,
    };
    let intervals = decomposed
        .spans
        .into_iter()
        .map(|span| Interval {
            start: span.start,
            end: span.end,
        })
        .collect();
    Ok((strand, intervals))
}

#[cfg(test)]
mod tests {
    use super::*;
    use gb_io::seq::{After, Before};

    fn range(start: i64, end: i64) -> Location {
        Location::Range((start, Before(false)), (end, After(false)))
    }

    const LEN: u64 = 500;

    #[test]
    fn decompose_simple_range() {
        let (strand, iv) = decompose_location(&range(0, 50), LEN).unwrap();
        assert_eq!(strand, Strand::Plus);
        assert_eq!(iv, vec![Interval { start: 1, end: 50 }]);
    }

    #[test]
    fn decompose_complement_range() {
        let (strand, iv) =
            decompose_location(&Location::Complement(Box::new(range(0, 50))), LEN).unwrap();
        assert_eq!(strand, Strand::Minus);
        assert_eq!(iv, vec![Interval { start: 1, end: 50 }]);
    }

    #[test]
    fn decompose_join_two_parts() {
        let loc = Location::Join(vec![range(0, 50), range(450, 500)]);
        let (strand, iv) = decompose_location(&loc, LEN).unwrap();
        assert_eq!(strand, Strand::Plus);
        assert_eq!(
            iv,
            vec![
                Interval { start: 1, end: 50 },
                Interval {
                    start: 451,
                    end: 500
                }
            ]
        );
    }

    #[test]
    fn decompose_complement_join_reverses_intervals() {
        let inner = Location::Join(vec![range(0, 50), range(450, 500)]);
        let loc = Location::Complement(Box::new(inner));
        let (strand, iv) = decompose_location(&loc, LEN).unwrap();
        assert_eq!(strand, Strand::Minus);
        assert_eq!(
            iv,
            vec![
                Interval {
                    start: 451,
                    end: 500
                },
                Interval { start: 1, end: 50 }
            ]
        );
    }

    #[test]
    fn decompose_bare_range_origin_wrap() {
        let wrap = Location::Range((3298, Before(false)), (678, After(false)));
        let (strand, iv) = decompose_location(&wrap, 3412).unwrap();
        assert_eq!(strand, Strand::Plus);
        assert_eq!(
            iv,
            vec![
                Interval {
                    start: 3299,
                    end: 3412
                },
                Interval { start: 1, end: 678 }
            ]
        );
    }

    #[test]
    fn decompose_complement_bare_range_origin_wrap() {
        let wrap = Location::Range((3298, Before(false)), (678, After(false)));
        let loc = Location::Complement(Box::new(wrap));
        let (strand, iv) = decompose_location(&loc, 3412).unwrap();
        assert_eq!(strand, Strand::Minus);
        assert_eq!(
            iv,
            vec![
                Interval { start: 1, end: 678 },
                Interval {
                    start: 3299,
                    end: 3412
                }
            ]
        );
    }

    #[test]
    fn decompose_bare_range_wrap_requires_length() {
        let wrap = Location::Range((3298, Before(false)), (678, After(false)));
        let err = decompose_location(&wrap, 0).unwrap_err();
        assert!(err.to_string().contains("origin wrap"), "got: {}", err);
    }
}
