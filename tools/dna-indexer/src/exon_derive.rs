
use crate::model::Feature;

fn is_mrna_like(f: &Feature) -> bool {
    f.feature_type.eq_ignore_ascii_case("mRNA") || f.feature_type.eq_ignore_ascii_case("transcript")
}

pub fn derive_exon_feature(mrna: &Feature) -> Option<Feature> {
    if mrna.intervals.len() <= 1 {
        return None;
    }
    Some(Feature {
        feature_type: "exon".to_string(),
        strand: mrna.strand,
        intervals: mrna.intervals.clone(),
        qualifiers: mrna.qualifiers.clone(),
        location_string: format!("derived from mRNA: {}", mrna.location_string),
    })
}

pub fn derive_all_exons(features: &[Feature]) -> Vec<(usize, Feature)> {
    let mut out = Vec::new();
    for (idx, f) in features.iter().enumerate() {
        if is_mrna_like(f) {
            if let Some(exon) = derive_exon_feature(f) {
                out.push((idx, exon));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Feature, Interval, Strand};

    fn mrna_feat(ftype: &str, intervals: Vec<(u64, u64)>, strand: Strand) -> Feature {
        Feature {
            feature_type: ftype.to_string(),
            strand,
            intervals: intervals
                .into_iter()
                .map(|(s, e)| Interval { start: s, end: e })
                .collect(),
            qualifiers: vec![("gene".to_string(), Some("HBB".to_string()))],
            location_string: "test".to_string(),
        }
    }

    #[test]
    fn derivation_from_three_part_mrna() {
        let mrna = mrna_feat(
            "mRNA",
            vec![(100, 200), (300, 400), (500, 600)],
            Strand::Plus,
        );
        let exon = derive_exon_feature(&mrna).expect("multipart mRNA → exon");
        assert_eq!(exon.feature_type, "exon");
        assert_eq!(exon.intervals.len(), 3);
        assert_eq!(exon.intervals[0].start, 100);
        assert_eq!(exon.intervals[2].end, 600);
    }

    #[test]
    fn derivation_strand_preserved_on_minus() {
        let mrna = mrna_feat(
            "mRNA",
            vec![(500, 600), (300, 400), (100, 200)],
            Strand::Minus,
        );
        let exon = derive_exon_feature(&mrna).unwrap();
        assert_eq!(exon.strand, Strand::Minus);
        assert_eq!(exon.intervals[0].start, 500);
        assert_eq!(exon.intervals[2].start, 100);
    }

    #[test]
    fn single_segment_mrna_does_not_spawn_exon() {
        let mrna = mrna_feat("mRNA", vec![(100, 1000)], Strand::Plus);
        assert!(derive_exon_feature(&mrna).is_none());
    }

    #[test]
    fn qualifiers_copied_to_derived_exon() {
        let mrna = mrna_feat("mRNA", vec![(100, 200), (300, 400)], Strand::Plus);
        let exon = derive_exon_feature(&mrna).unwrap();
        assert_eq!(exon.qualifier("gene"), Some("HBB"));
    }

    #[test]
    fn derive_all_skips_non_mrna_features() {
        let features = vec![
            mrna_feat("gene", vec![(100, 1000)], Strand::Plus),
            mrna_feat("CDS", vec![(100, 200), (300, 400)], Strand::Plus),
            mrna_feat("source", vec![(1, 5000)], Strand::Plus),
        ];
        let derived = derive_all_exons(&features);
        assert!(
            derived.is_empty(),
            "non-mRNA features should not spawn exons; got {:?}",
            derived
        );
    }

    #[test]
    fn transcript_synonym_triggers_derivation() {
        let features = vec![mrna_feat(
            "transcript",
            vec![(100, 200), (300, 400)],
            Strand::Plus,
        )];
        let derived = derive_all_exons(&features);
        assert_eq!(derived.len(), 1);
        assert_eq!(derived[0].1.feature_type, "exon");
    }

    #[test]
    fn derive_all_preserves_parent_index() {
        let features = vec![
            mrna_feat("gene", vec![(100, 1000)], Strand::Plus),
            mrna_feat("mRNA", vec![(100, 200), (300, 400)], Strand::Plus),
            mrna_feat("CDS", vec![(150, 350)], Strand::Plus),
            mrna_feat("mRNA", vec![(500, 600), (700, 800)], Strand::Plus),
        ];
        let derived = derive_all_exons(&features);
        assert_eq!(derived.len(), 2, "two multipart mRNAs → two derived exons");
        assert_eq!(
            derived[0].0, 1,
            "first derived exon's parent is features[1]"
        );
        assert_eq!(
            derived[1].0, 3,
            "second derived exon's parent is features[3]"
        );
    }

    #[test]
    fn case_insensitive_mrna_matching() {
        for variant in &["mRNA", "mrna", "MRNA", "Mrna"] {
            let f = mrna_feat(variant, vec![(100, 200), (300, 400)], Strand::Plus);
            assert!(
                is_mrna_like(&f),
                "{} should be recognized as mRNA-like",
                variant
            );
        }
    }

    mod proptests {
        use super::*;
        use proptest::prelude::*;

        fn feature_type_strategy() -> impl Strategy<Value = String> {
            prop_oneof![
                Just("mRNA".to_string()),
                Just("mrna".to_string()),
                Just("MRNA".to_string()),
                Just("transcript".to_string()),
                Just("TRANSCRIPT".to_string()),
                Just("gene".to_string()),
                Just("CDS".to_string()),
                Just("exon".to_string()),
                Just("ncRNA".to_string()),
            ]
        }

        fn sorted_intervals_strategy() -> impl Strategy<Value = Vec<(u64, u64)>> {
            prop::collection::vec((1u64..=50, 0u64..=40), 0..=6).prop_map(|gaps_and_lens| {
                let mut cur = 1u64;
                let mut out = Vec::with_capacity(gaps_and_lens.len());
                for (gap, len) in gaps_and_lens {
                    cur += gap;
                    out.push((cur, cur + len));
                    cur += len + 1;
                }
                out
            })
        }

        fn strand_strategy() -> impl Strategy<Value = Strand> {
            prop_oneof![Just(Strand::Plus), Just(Strand::Minus), Just(Strand::Unknown)]
        }

        fn arbitrary_feature_strategy() -> impl Strategy<Value = Feature> {
            (
                feature_type_strategy(),
                sorted_intervals_strategy(),
                strand_strategy(),
            )
                .prop_map(|(ftype, intervals, strand)| mrna_feat(&ftype, intervals, strand))
        }

        proptest! {
            #![proptest_config(ProptestConfig::with_cases(256))]

            #[test]
            fn derive_all_exons_preserves_bounds_monotonicity_and_parent_indices(
                features in prop::collection::vec(arbitrary_feature_strategy(), 0..=30)
            ) {
                let derived = derive_all_exons(&features);

                let expected_indices: Vec<usize> = features
                    .iter()
                    .enumerate()
                    .filter(|(_, f)| {
                        (f.feature_type.eq_ignore_ascii_case("mRNA")
                            || f.feature_type.eq_ignore_ascii_case("transcript"))
                            && f.intervals.len() > 1
                    })
                    .map(|(i, _)| i)
                    .collect();
                let actual_indices: Vec<usize> = derived.iter().map(|(idx, _)| *idx).collect();
                prop_assert_eq!(actual_indices, expected_indices);

                for (parent_idx, exon) in derived {
                    let parent = &features[parent_idx];
                    prop_assert_eq!(exon.feature_type.as_str(), "exon");
                    prop_assert_eq!(exon.strand, parent.strand);
                    prop_assert_eq!(&exon.intervals, &parent.intervals);
                    prop_assert_eq!(exon.start(), parent.start());
                    prop_assert_eq!(exon.end(), parent.end());
                    prop_assert_eq!(&exon.qualifiers, &parent.qualifiers);
                    for pair in exon.intervals.windows(2) {
                        prop_assert!(pair[0].start <= pair[0].end);
                        prop_assert!(pair[0].end < pair[1].start);
                        prop_assert!(pair[1].start <= pair[1].end);
                    }
                }
            }
        }
    }
}
