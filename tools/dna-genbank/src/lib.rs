use gb_io::reader::SeqReader;
use gb_io::seq::{Location, Seq};
use std::cell::RefCell;
use std::io::{BufRead, Read};
use std::rc::Rc;
use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Strand {
    Plus,
    Minus,
}

impl Strand {
    pub fn flip(self) -> Self {
        match self {
            Strand::Plus => Strand::Minus,
            Strand::Minus => Strand::Plus,
        }
    }

    pub fn as_i32(self) -> i32 {
        match self {
            Strand::Plus => 1,
            Strand::Minus => -1,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Span1Based {
    pub start: u64,
    pub end: u64,
    pub strand: Strand,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecomposedLocation {
    pub strand: Strand,
    pub spans: Vec<Span1Based>,
    pub origin_wrapping: bool,
}

#[derive(Debug, Clone, Error)]
pub enum GenbankLocationError {
    #[error("external accession location cannot be resolved locally: {0}")]
    ExternalLocation(String),
    #[error("negative coordinate in GenBank location: {0}..{1}")]
    NegativeCoordinate(i64, i64),
    #[error("empty or zero-length range in GenBank location: {0}..{1}")]
    EmptyRange(i64, i64),
    #[error("bare-range origin wrap requires non-zero record length")]
    OriginWrapMissingLength,
    #[error("wrap-range start ({start}) > record length ({record_length})")]
    WrapStartExceedsLength { start: u64, record_length: u64 },
    #[error("wrap-range end ({end}) > record length ({record_length})")]
    WrapEndExceedsLength { end: u64, record_length: u64 },
}

pub fn locus_name_bounds(line: &[u8]) -> Option<(usize, usize)> {
    let rest = line.strip_prefix(b"LOCUS")?;
    if rest.first().is_none_or(|b| *b != b' ' && *b != b'\t') {
        return None;
    }
    let offset = line.len() - rest.len();
    let start = offset
        + rest
            .iter()
            .position(|byte| *byte != b' ' && *byte != b'\t')?;
    let end = line[start..]
        .iter()
        .position(|byte| matches!(byte, b' ' | b'\t' | b'\r' | b'\n'))
        .map_or(line.len(), |length| start + length);
    if start >= end {
        return None;
    }
    Some((start, end))
}

fn is_record_terminator_line(line: &[u8]) -> bool {
    let trimmed = line
        .strip_suffix(b"\n")
        .unwrap_or(line)
        .strip_suffix(b"\r")
        .unwrap_or(line.strip_suffix(b"\n").unwrap_or(line));
    let Some(rest) = trimmed.strip_prefix(b"//") else {
        return false;
    };
    rest.iter().all(|byte| *byte == b' ' || *byte == b'\t')
}

pub struct ColonSafeLocusReader<R> {
    inner: R,
    line: Vec<u8>,
    position: usize,
    in_record: bool,
    names: Rc<RefCell<Vec<Option<String>>>>,
}

impl<R: BufRead> ColonSafeLocusReader<R> {
    pub fn new(inner: R, names: Rc<RefCell<Vec<Option<String>>>>) -> Self {
        Self {
            inner,
            line: Vec::new(),
            position: 0,
            in_record: false,
            names,
        }
    }

    fn next_line(&mut self) -> std::io::Result<bool> {
        self.line.clear();
        self.position = 0;
        if self.inner.read_until(b'\n', &mut self.line)? == 0 {
            return Ok(false);
        }
        if !self.in_record {
            if let Some((start, end)) = locus_name_bounds(&self.line) {
                let name = &mut self.line[start..end];
                let original = name
                    .contains(&b':')
                    .then(|| String::from_utf8_lossy(name).into_owned());
                if original.is_some() {
                    for byte in name.iter_mut().filter(|byte| **byte == b':') {
                        *byte = b'_';
                    }
                }
                self.names.borrow_mut().push(original);
                self.in_record = true;
            }
        } else if is_record_terminator_line(&self.line) {
            self.in_record = false;
        }
        Ok(true)
    }
}

impl<R: BufRead> Read for ColonSafeLocusReader<R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let mut filled = 0;
        while filled < buffer.len() {
            if self.position == self.line.len() && !self.next_line()? {
                break;
            }
            let count = (buffer.len() - filled).min(self.line.len() - self.position);
            buffer[filled..filled + count]
                .copy_from_slice(&self.line[self.position..self.position + count]);
            self.position += count;
            filled += count;
        }
        Ok(filled)
    }
}

pub fn read_genbank_records<R: BufRead>(
    reader: R,
) -> std::result::Result<Vec<Seq>, gb_io::reader::GbParserError> {
    let names = Rc::new(RefCell::new(Vec::new()));
    let input = ColonSafeLocusReader::new(reader, Rc::clone(&names));
    let mut records = SeqReader::new(input).collect::<std::result::Result<Vec<Seq>, _>>()?;
    for (record, original) in records.iter_mut().zip(names.borrow_mut().drain(..)) {
        if original.is_some() {
            record.name = original;
        }
    }
    Ok(records)
}

pub fn read_first_genbank_record<R: BufRead>(
    reader: R,
) -> std::result::Result<Option<(Seq, bool)>, gb_io::reader::GbParserError> {
    let names = Rc::new(RefCell::new(Vec::new()));
    let input = ColonSafeLocusReader::new(reader, Rc::clone(&names));
    let mut seq_reader = SeqReader::new(input);
    match seq_reader.next() {
        Some(Ok(mut seq)) => {
            if let Some(Some(original)) = names.borrow_mut().first().cloned() {
                seq.name = Some(original);
            }
            let has_more = seq_reader.next().is_some();
            Ok(Some((seq, has_more)))
        }
        Some(Err(err)) => Err(err),
        None => Ok(None),
    }
}

pub fn location_uses_external(loc: &Location) -> bool {
    match loc {
        Location::External(_, _) => true,
        Location::Complement(inner) => location_uses_external(inner),
        Location::Join(parts)
        | Location::Order(parts)
        | Location::Bond(parts)
        | Location::OneOf(parts) => parts.iter().any(location_uses_external),
        Location::Range(_, _) | Location::Between(_, _) | Location::Gap(_) => false,
    }
}

pub fn decompose_location(
    loc: &Location,
    record_length: u64,
) -> Result<DecomposedLocation, GenbankLocationError> {
    match loc {
        Location::Range((start, _), (end, _)) => {
            if *start < 0 || *end < 0 {
                return Err(GenbankLocationError::NegativeCoordinate(*start, *end));
            }
            if *start == *end {
                return Err(GenbankLocationError::EmptyRange(*start, *end));
            }
            let s_gb = *start as u64;
            let e_gb = *end as u64;
            let s = s_gb.saturating_add(1);
            if *end > *start {
                Ok(DecomposedLocation {
                    strand: Strand::Plus,
                    spans: vec![Span1Based {
                        start: s,
                        end: e_gb,
                        strand: Strand::Plus,
                    }],
                    origin_wrapping: false,
                })
            } else {
                if record_length == 0 {
                    return Err(GenbankLocationError::OriginWrapMissingLength);
                }
                if s > record_length {
                    return Err(GenbankLocationError::WrapStartExceedsLength {
                        start: s,
                        record_length,
                    });
                }
                if e_gb == 0 || e_gb > record_length {
                    return Err(GenbankLocationError::WrapEndExceedsLength {
                        end: e_gb,
                        record_length,
                    });
                }
                Ok(DecomposedLocation {
                    strand: Strand::Plus,
                    spans: vec![
                        Span1Based {
                            start: s,
                            end: record_length,
                            strand: Strand::Plus,
                        },
                        Span1Based {
                            start: 1,
                            end: e_gb,
                            strand: Strand::Plus,
                        },
                    ],
                    origin_wrapping: true,
                })
            }
        }
        Location::Between(a, b) => {
            if *a < 0 || *b < 0 {
                return Err(GenbankLocationError::NegativeCoordinate(*a, *b));
            }
            let a_u = *a as u64;
            let b_u = *b as u64;
            let start = a_u.max(1);
            let end = b_u.max(1);
            if end >= start {
                let clamped_end = if record_length > 0 {
                    end.min(record_length)
                } else {
                    end
                };
                let clamped_start = start.min(clamped_end);
                Ok(DecomposedLocation {
                    strand: Strand::Plus,
                    spans: vec![Span1Based {
                        start: clamped_start,
                        end: clamped_end,
                        strand: Strand::Plus,
                    }],
                    origin_wrapping: false,
                })
            } else if record_length > 0 {
                let clamped_start = start.min(record_length);
                let clamped_end = end.min(record_length);
                Ok(DecomposedLocation {
                    strand: Strand::Plus,
                    spans: vec![
                        Span1Based {
                            start: clamped_start,
                            end: record_length,
                            strand: Strand::Plus,
                        },
                        Span1Based {
                            start: 1,
                            end: clamped_end,
                            strand: Strand::Plus,
                        },
                    ],
                    origin_wrapping: true,
                })
            } else {
                Err(GenbankLocationError::OriginWrapMissingLength)
            }
        }
        Location::Gap(_) => Ok(DecomposedLocation {
            strand: Strand::Plus,
            spans: Vec::new(),
            origin_wrapping: false,
        }),
        Location::OneOf(parts) => {
            for part in parts {
                if location_uses_external(part) {
                    continue;
                }
                let decomposed = decompose_location(part, record_length)?;
                if !decomposed.spans.is_empty() {
                    return Ok(decomposed);
                }
            }
            Ok(DecomposedLocation {
                strand: Strand::Plus,
                spans: Vec::new(),
                origin_wrapping: false,
            })
        }
        Location::Complement(inner) => {
            let mut inner_decomposed = decompose_location(inner, record_length)?;
            inner_decomposed.spans.reverse();
            for span in &mut inner_decomposed.spans {
                span.strand = span.strand.flip();
            }
            inner_decomposed.strand = inner_decomposed.strand.flip();
            Ok(inner_decomposed)
        }
        Location::Join(parts) | Location::Order(parts) | Location::Bond(parts) => {
            let mut spans = Vec::with_capacity(parts.len());
            let mut any_minus = false;
            let mut origin_wrapping = false;
            for part in parts {
                let decomposed = decompose_location(part, record_length)?;
                if !decomposed.spans.is_empty() && decomposed.strand == Strand::Minus {
                    any_minus = true;
                }
                origin_wrapping |= decomposed.origin_wrapping;
                spans.extend(decomposed.spans);
            }
            let strand = if any_minus {
                Strand::Minus
            } else {
                Strand::Plus
            };
            Ok(DecomposedLocation {
                strand,
                spans,
                origin_wrapping,
            })
        }
        Location::External(acc, _) => Err(GenbankLocationError::ExternalLocation(acc.clone())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gb_io::seq::{After, Before};
    use std::io::Cursor;

    fn range(start: i64, end: i64) -> Location {
        Location::Range((start, Before(false)), (end, After(false)))
    }

    #[test]
    fn colon_safe_reader_ignores_locus_text_inside_open_record() {
        let raw_with_col0 = "\
LOCUS       rec:one                 10 bp    DNA     circular SYN 01-JAN-2025
LOCUS fake:should_be_ignored
//
LOCUS       rec:two                 10 bp    DNA     linear   SYN 01-JAN-2025
//
";
        let names = Rc::new(RefCell::new(Vec::new()));
        let mut reader = ColonSafeLocusReader::new(Cursor::new(raw_with_col0.as_bytes()), Rc::clone(&names));
        let mut rewritten = String::new();
        reader.read_to_string(&mut rewritten).unwrap();
        assert_eq!(
            *names.borrow(),
            vec![Some("rec:one".to_string()), Some("rec:two".to_string())]
        );
        assert!(rewritten.contains("LOCUS fake:should_be_ignored"));

        let text = "\
LOCUS       rec:one                 10 bp    DNA     circular SYN 01-JAN-2025
FEATURES             Location/Qualifiers
     misc_feature    1..5
                     /note=\"LOCUS fake:inside_note\"
ORIGIN
        1 acgtacgtac
//
LOCUS       rec:two                 10 bp    DNA     linear   SYN 01-JAN-2025
FEATURES             Location/Qualifiers
     misc_feature    1..5
ORIGIN
        1 tttttttttt
//
";
        let records = read_genbank_records(Cursor::new(text.as_bytes())).unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(records[0].name.as_deref(), Some("rec:one"));
        assert_eq!(records[1].name.as_deref(), Some("rec:two"));
    }

    #[test]
    fn double_complement_toggles_strand_back_to_plus() {
        let loc = Location::Complement(Box::new(Location::Complement(Box::new(range(0, 50)))));
        let decomposed = decompose_location(&loc, 500).unwrap();
        assert_eq!(decomposed.strand, Strand::Plus);
        assert_eq!(
            decomposed.spans,
            vec![Span1Based {
                start: 1,
                end: 50,
                strand: Strand::Plus,
            }]
        );
    }

    #[test]
    fn join_of_complements_reports_minus_strand() {
        let loc = Location::Join(vec![
            Location::Complement(Box::new(range(0, 10))),
            Location::Complement(Box::new(range(20, 30))),
        ]);
        let decomposed = decompose_location(&loc, 500).unwrap();
        assert_eq!(decomposed.strand, Strand::Minus);
        assert_eq!(decomposed.spans.len(), 2);
        assert!(decomposed.spans.iter().all(|s| s.strand == Strand::Minus));
    }

    #[test]
    fn between_gap_and_one_of_locations_do_not_crash() {
        let between = decompose_location(&Location::Between(10, 11), 500).unwrap();
        assert_eq!(between.spans.len(), 1);
        assert_eq!(between.spans[0].start, 10);
        assert_eq!(between.spans[0].end, 11);

        let with_gap = Location::Join(vec![
            range(0, 10),
            Location::Gap(gb_io::seq::GapLength::Unknown),
            range(20, 30),
        ]);
        let decomposed = decompose_location(&with_gap, 500).unwrap();
        assert_eq!(decomposed.spans.len(), 2);

        let one_of = Location::OneOf(vec![range(5, 15), range(6, 15)]);
        let decomposed_one_of = decompose_location(&one_of, 500).unwrap();
        assert_eq!(decomposed_one_of.spans.len(), 1);
        assert_eq!(decomposed_one_of.spans[0].start, 6);
        assert_eq!(decomposed_one_of.spans[0].end, 15);
    }

    #[test]
    fn negative_and_empty_ranges_are_rejected() {
        assert!(decompose_location(&range(-1, 10), 500).is_err());
        assert!(decompose_location(&range(0, 0), 500).is_err());
        assert!(decompose_location(&range(10, 10), 500).is_err());
    }

    mod proptests {
        use super::*;
        use proptest::prelude::*;

        fn locus_name_strategy() -> impl Strategy<Value = String> {
            prop::collection::vec("[A-Za-z0-9_.-]{1,6}", 1..=3)
                .prop_flat_map(|parts| {
                    let sep = prop_oneof![Just(":"), Just("_"), Just("-")];
                    (Just(parts), sep)
                })
                .prop_map(|(parts, sep)| parts.join(sep))
        }

        fn dna_seq_strategy(len: std::ops::RangeInclusive<usize>) -> impl Strategy<Value = String> {
            prop::collection::vec(prop::sample::select(&b"acgt"[..]), len)
                .prop_map(|bytes| String::from_utf8(bytes).unwrap())
        }

        fn format_genbank_record(
            name: &str,
            seq: &str,
            circular: bool,
            features: &[(u64, u64, bool, bool)],
        ) -> String {
            let topo = if circular { "circular" } else { "linear  " };
            let mut out = format!(
                "LOCUS       {name:<16} {:>7} bp    DNA     {topo} SYN 01-JAN-2025\n\
                 FEATURES             Location/Qualifiers\n",
                seq.len()
            );
            for (idx, &(start, end, is_comp, has_fake_locus)) in features.iter().enumerate() {
                let loc = if is_comp {
                    format!("complement({start}..{end})")
                } else {
                    format!("{start}..{end}")
                };
                out.push_str(&format!("     misc_feature    {loc}\n"));
                out.push_str(&format!("                     /label=\"f{idx}\"\n"));
                if has_fake_locus {
                    out.push_str("                     /note=\"LOCUS fake:in_note\"\n");
                }
            }
            out.push_str("ORIGIN\n");
            for (chunk_idx, chunk) in seq.as_bytes().chunks(60).enumerate() {
                out.push_str(&format!("{:>9}", chunk_idx * 60 + 1));
                for group in chunk.chunks(10) {
                    out.push(' ');
                    out.push_str(std::str::from_utf8(group).unwrap());
                }
                out.push('\n');
            }
            out.push_str("//\n");
            out
        }

        fn valid_record_strategy() -> impl Strategy<Value = (String, String, bool, Vec<(u64, u64, bool, bool)>)>
        {
            (locus_name_strategy(), dna_seq_strategy(10..=120), any::<bool>()).prop_flat_map(
                |(name, seq, circular)| {
                    let len = seq.len() as u64;
                    let feat_strat = (1u64..=len, 1u64..=len, any::<bool>(), any::<bool>())
                        .prop_map(|(a, b, comp, fake)| (a.min(b), a.max(b), comp, fake));
                    (
                        Just(name),
                        Just(seq),
                        Just(circular),
                        prop::collection::vec(feat_strat, 0..=4),
                    )
                },
            )
        }

        fn location_strategy() -> impl Strategy<Value = Location> {
            let leaf = prop_oneof![
                (-5i64..=80, -5i64..=80).prop_map(|(s, e)| range(s, e)),
                (-5i64..=80, -5i64..=80).prop_map(|(a, b)| Location::Between(a, b)),
                Just(Location::Gap(gb_io::seq::GapLength::Unknown)),
                Just(Location::External("EXT1".to_string(), None)),
            ];
            leaf.prop_recursive(3, 16, 4, |inner| {
                prop_oneof![
                    inner.clone().prop_map(|loc| Location::Complement(Box::new(loc))),
                    prop::collection::vec(inner.clone(), 0..=3).prop_map(Location::Join),
                    prop::collection::vec(inner.clone(), 0..=3).prop_map(Location::Order),
                    prop::collection::vec(inner, 0..=3).prop_map(Location::OneOf),
                ]
            })
        }

        proptest! {
            #![proptest_config(ProptestConfig::with_cases(128))]

            #[test]
            fn genbank_records_round_trip_names_sequences_and_features(
                records_spec in prop::collection::vec(valid_record_strategy(), 1..=3)
            ) {
                let mut payload = String::new();
                for (name, seq, circular, features) in &records_spec {
                    payload.push_str(&format_genbank_record(name, seq, *circular, features));
                }

                let parsed = read_genbank_records(Cursor::new(payload.as_bytes())).unwrap();
                prop_assert_eq!(parsed.len(), records_spec.len());

                for (record, (name, seq, _circular, features)) in parsed.iter().zip(&records_spec) {
                    prop_assert_eq!(record.name.as_deref(), Some(name.as_str()));
                    prop_assert_eq!(
                        String::from_utf8_lossy(&record.seq).to_ascii_lowercase(),
                        seq.as_str()
                    );
                    prop_assert_eq!(record.features.len(), features.len());
                    for (feat, &(start, end, is_comp, _)) in record.features.iter().zip(features) {
                        let decomposed = decompose_location(&feat.location, seq.len() as u64).unwrap();
                        let expected_strand = if is_comp { Strand::Minus } else { Strand::Plus };
                        prop_assert_eq!(decomposed.strand, expected_strand);
                        prop_assert_eq!(
                            decomposed.spans,
                            vec![Span1Based {
                                start,
                                end,
                                strand: expected_strand,
                            }]
                        );
                    }
                }

                let first = read_first_genbank_record(Cursor::new(payload.as_bytes()))
                    .unwrap()
                    .unwrap();
                prop_assert_eq!(first.0.name.as_deref(), Some(records_spec[0].0.as_str()));
                prop_assert_eq!(first.1, records_spec.len() > 1);
            }

            #[test]
            fn decompose_location_obeys_complement_involution_and_bounds(
                loc in location_strategy(),
                record_length in 0u64..=100,
            ) {
                if let Ok(decomposed) = decompose_location(&loc, record_length) {
                    for span in &decomposed.spans {
                        prop_assert!(span.start >= 1);
                        prop_assert!(span.start <= span.end);
                    }

                    let comp = Location::Complement(Box::new(loc.clone()));
                    let comp_decomposed = decompose_location(&comp, record_length).unwrap();
                    prop_assert_eq!(comp_decomposed.strand, decomposed.strand.flip());
                    prop_assert_eq!(comp_decomposed.origin_wrapping, decomposed.origin_wrapping);
                    let expected_spans: Vec<Span1Based> = decomposed
                        .spans
                        .iter()
                        .rev()
                        .map(|s| Span1Based {
                            start: s.start,
                            end: s.end,
                            strand: s.strand.flip(),
                        })
                        .collect();
                    prop_assert_eq!(comp_decomposed.spans, expected_spans);

                    let double_comp = Location::Complement(Box::new(comp));
                    let round_trip = decompose_location(&double_comp, record_length).unwrap();
                    prop_assert_eq!(round_trip, decomposed);
                }
            }

            #[test]
            fn malformed_genbank_bytes_never_panic(
                raw in prop::collection::vec(any::<u8>(), 0..=512)
            ) {
                if let Some((s, e)) = locus_name_bounds(&raw) {
                    prop_assert!(s < e && e <= raw.len());
                    prop_assert!(raw[s..e].iter().all(|b| !matches!(b, b' ' | b'\t' | b'\r' | b'\n')));
                }
                let _ = read_genbank_records(Cursor::new(&raw));
                let _ = read_first_genbank_record(Cursor::new(&raw));
            }
        }
    }
}
