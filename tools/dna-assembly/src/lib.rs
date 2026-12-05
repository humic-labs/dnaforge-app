use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

pub const DEFAULT_MIN_BIND_LENGTH: usize = 18;
pub const SEED_MAX_EDIT: usize = 2;
pub const SEGMENT_COUNT: usize = 3;
pub const SEGMENT_LENGTH: usize = DEFAULT_MIN_BIND_LENGTH / SEGMENT_COUNT;
pub const MAX_HITS_PER_PRIMER: usize = 10;

#[derive(Debug, Clone, Deserialize)]
pub struct Primer {
    pub name: String,
    pub sequence: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Binding {
    pub primer_name: String,
    pub primer_sequence: String,
    pub target_start: i64,
    pub target_end: i64,
    pub strand: i8,
    pub edit_distance: usize,
    pub identity: f64,
    pub binding_length: usize,
    pub tail: String,
    #[serde(skip)]
    pub seed_start: i64,
}

mod iupac_complements;
use iupac_complements::complement;

pub fn reverse_complement(seq: &[u8]) -> Vec<u8> {
    seq.iter().rev().map(|&b| complement(b)).collect()
}

struct PrimerPlan {
    primer_index: usize,
    primer_sequence: Vec<u8>,
    seed: Vec<u8>,
    rc_seed: Vec<u8>,
    seed_len: usize,
    tail_len: usize,
}

#[derive(Clone)]
struct SegmentPlan {
    primer_index: usize,
    strand: i8,
    seed_offset: i64,
}

struct PrimerIndex {
    plans: Vec<PrimerPlan>,
    fallback_indices: Vec<usize>,
    segment_lookup: HashMap<[u8; SEGMENT_LENGTH], Vec<SegmentPlan>>,
}

fn seed_segments(seed: &[u8]) -> impl Iterator<Item = (usize, [u8; SEGMENT_LENGTH])> + '_ {
    (0..seed.len())
        .step_by(SEGMENT_LENGTH)
        .filter_map(move |offset| {
            let end = offset + SEGMENT_LENGTH;
            if end <= seed.len() {
                let mut seg = [0u8; SEGMENT_LENGTH];
                seg.copy_from_slice(&seed[offset..end]);
                Some((offset, seg))
            } else {
                None
            }
        })
}

fn build_segment_lookup(plans: &[PrimerPlan]) -> HashMap<[u8; SEGMENT_LENGTH], Vec<SegmentPlan>> {
    let mut lookup: HashMap<[u8; SEGMENT_LENGTH], Vec<SegmentPlan>> = HashMap::new();
    for (plan_pos, plan) in plans.iter().enumerate() {
        for (offset, segment) in seed_segments(&plan.seed) {
            lookup.entry(segment).or_default().push(SegmentPlan {
                primer_index: plan_pos,
                strand: 1,
                seed_offset: offset as i64,
            });
            let rc = reverse_complement(&segment);
            let mut rc_key = [0u8; SEGMENT_LENGTH];
            rc_key.copy_from_slice(&rc);
            lookup.entry(rc_key).or_default().push(SegmentPlan {
                primer_index: plan_pos,
                strand: -1,
                seed_offset: plan.seed_len as i64 - offset as i64 - SEGMENT_LENGTH as i64,
            });
        }
    }
    lookup
}

fn prepare_primer_index(primers: &[Primer]) -> PrimerIndex {
    let mut plans: Vec<PrimerPlan> = Vec::new();
    let mut fallback_indices: Vec<usize> = Vec::new();

    for (primer_index, primer) in primers.iter().enumerate() {
        let primer_seq = primer.sequence.to_ascii_uppercase().into_bytes();
        if primer_seq.len() < 6 {
            continue;
        }
        let seed_len = DEFAULT_MIN_BIND_LENGTH.min(primer_seq.len());
        if seed_len < DEFAULT_MIN_BIND_LENGTH {
            fallback_indices.push(primer_index);
            continue;
        }
        let seed = primer_seq[primer_seq.len() - seed_len..].to_vec();
        let rc_seed = reverse_complement(&seed);
        plans.push(PrimerPlan {
            primer_index,
            tail_len: primer_seq.len() - seed_len,
            primer_sequence: primer_seq,
            seed,
            rc_seed,
            seed_len,
        });
    }

    let segment_lookup = build_segment_lookup(&plans);
    PrimerIndex {
        plans,
        fallback_indices,
        segment_lookup,
    }
}

fn hamming_at_most(left: &[u8], right: &[u8], max_distance: usize) -> Option<usize> {
    if left.len() != right.len() {
        return None;
    }
    let mut distance = 0usize;
    for (l, r) in left.iter().zip(right.iter()) {
        if l != r {
            distance += 1;
            if distance > max_distance {
                return None;
            }
        }
    }
    Some(distance)
}

fn extend_5prime(
    primer: &[u8],
    target: &[u8],
    seed_start: i64,
    seed_len: usize,
    circular: bool,
) -> usize {
    let target_len = target.len();
    let primer_len = primer.len();
    let tail_len = (primer_len - seed_len).min(target_len.saturating_sub(seed_len));
    let mut ext: usize = 0;
    while ext < tail_len {
        let raw_t = seed_start - 1 - ext as i64;
        let t_idx = if raw_t >= 0 {
            raw_t as usize
        } else if circular {
            raw_t.rem_euclid(target_len as i64) as usize
        } else {
            break;
        };
        let p_idx = primer_len - seed_len - 1 - ext;
        if primer[p_idx] != target[t_idx] {
            break;
        }
        ext += 1;
    }
    ext
}

fn extend_reverse_5prime(
    plan: &PrimerPlan,
    target: &[u8],
    seed_start: i64,
    circular: bool,
) -> usize {
    let target_len = target.len();
    let max_ext = plan.tail_len.min(target_len.saturating_sub(plan.seed_len));
    let mut ext: usize = 0;
    while ext < max_ext {
        let primer_idx = plan.primer_sequence.len() - plan.seed_len - 1 - ext;
        let raw_t = seed_start as usize + plan.seed_len + ext;
        let t_idx = if raw_t < target_len {
            raw_t
        } else if circular {
            raw_t % target_len
        } else {
            break;
        };
        if plan.primer_sequence[primer_idx] != complement(target[t_idx]) {
            break;
        }
        ext += 1;
    }
    ext
}

#[inline]
fn normalize_end(raw_end: i64, target_len: i64) -> i64 {
    if raw_end % target_len == 0 && raw_end > 0 {
        target_len
    } else {
        raw_end % target_len
    }
}

fn make_binding(
    plan: &PrimerPlan,
    primer_name: &str,
    target_start: i64,
    target_end: i64,
    strand: i8,
    seed_ed: usize,
    binding_length: usize,
    seed_start: i64,
) -> Binding {
    let tail_end = plan.primer_sequence.len() - binding_length;
    let tail = if tail_end > 0 {
        String::from_utf8_lossy(&plan.primer_sequence[..tail_end]).into_owned()
    } else {
        String::new()
    };
    let identity = if binding_length > 0 {
        1.0 - (seed_ed as f64 / binding_length as f64)
    } else {
        0.0
    };
    Binding {
        primer_name: primer_name.to_string(),
        primer_sequence: String::from_utf8_lossy(&plan.primer_sequence).into_owned(),
        target_start,
        target_end,
        strand,
        edit_distance: seed_ed,
        identity,
        binding_length,
        tail,
        seed_start,
    }
}

#[allow(clippy::too_many_arguments)]
fn forward_hit(
    plan: &PrimerPlan,
    primer_name: &str,
    target: &[u8],
    search: &[u8],
    seed_start: i64,
    circular: bool,
) -> Option<Binding> {
    let target_len = target.len() as i64;
    let observed = &search[seed_start as usize..seed_start as usize + plan.seed_len];
    let seed_ed = hamming_at_most(&plan.seed, observed, SEED_MAX_EDIT)?;
    let ext = extend_5prime(
        &plan.primer_sequence,
        target,
        seed_start,
        plan.seed_len,
        circular,
    );
    let binding_length = plan.seed_len + ext;
    let match_start = seed_start - ext as i64;
    let match_end = seed_start + plan.seed_len as i64;
    let target_start = match_start.rem_euclid(target_len);
    let target_end = normalize_end(match_end, target_len);
    Some(make_binding(
        plan,
        primer_name,
        target_start,
        target_end,
        1,
        seed_ed,
        binding_length,
        seed_start,
    ))
}

fn reverse_hit(
    plan: &PrimerPlan,
    primer_name: &str,
    target: &[u8],
    search: &[u8],
    seed_start: i64,
    circular: bool,
) -> Option<Binding> {
    let target_len = target.len() as i64;
    let observed = &search[seed_start as usize..seed_start as usize + plan.seed_len];
    let seed_ed = hamming_at_most(&plan.rc_seed, observed, SEED_MAX_EDIT)?;
    let ext = extend_reverse_5prime(plan, target, seed_start, circular);
    let binding_length = plan.seed_len + ext;
    let match_start = seed_start;
    let match_end = seed_start + plan.seed_len as i64 + ext as i64;
    let target_start = match_start;
    let target_end = normalize_end(match_end, target_len);
    Some(make_binding(
        plan,
        primer_name,
        target_start,
        target_end,
        -1,
        seed_ed,
        binding_length,
        seed_start,
    ))
}

fn best_seed_hits_by_strand(hits: Vec<Binding>) -> Vec<Binding> {
    let mut selected: Vec<Binding> = Vec::new();
    for strand in [1i8, -1] {
        let min_edit = hits
            .iter()
            .filter(|h| h.strand == strand)
            .map(|h| h.edit_distance)
            .min();
        if let Some(min_edit) = min_edit {
            selected.extend(
                hits.iter()
                    .filter(|h| h.strand == strand && h.edit_distance == min_edit)
                    .cloned(),
            );
        }
    }
    selected.sort_by_key(|h| (if h.strand == 1 { 0 } else { 1 }, h.seed_start));
    selected
}

pub fn bind_one_target(
    target: &str,
    primers: &[Primer],
    max_edit: u32,
) -> (Vec<Binding>, Vec<usize>) {
    bind_one_target_with_topology(target, primers, max_edit, true)
}

pub fn bind_one_target_with_topology(
    target: &str,
    primers: &[Primer],
    max_edit: u32,
    circular: bool,
) -> (Vec<Binding>, Vec<usize>) {
    let target_upper = target.to_ascii_uppercase().into_bytes();
    let target_len = target_upper.len();
    if target_len == 0 {
        return (Vec::new(), Vec::new());
    }
    let index = prepare_primer_index(primers);
    if index.plans.is_empty() || target_len < DEFAULT_MIN_BIND_LENGTH {
        return (Vec::new(), index.fallback_indices);
    }

    let mut search = target_upper.clone();
    if circular {
        let overlap = DEFAULT_MIN_BIND_LENGTH - 1;
        search.extend_from_slice(&target_upper[..overlap]);
    }
    let target_len_i = target_len as i64;

    let mut best_by_seed: Vec<HashMap<(i64, i8), Binding>> =
        vec![HashMap::new(); index.plans.len()];
    let mut checked: HashSet<(usize, i8, i64)> = HashSet::new();

    if search.len() >= SEGMENT_LENGTH {
        for pos in 0..=(search.len() - SEGMENT_LENGTH) {
            let mut seg = [0u8; SEGMENT_LENGTH];
            seg.copy_from_slice(&search[pos..pos + SEGMENT_LENGTH]);
            let Some(segment_plans) = index.segment_lookup.get(&seg) else {
                continue;
            };
            for sp in segment_plans {
                let plan = &index.plans[sp.primer_index];
                let seed_start = pos as i64 - sp.seed_offset;
                if seed_start < 0
                    || seed_start >= target_len_i
                    || seed_start + plan.seed_len as i64 > search.len() as i64
                {
                    continue;
                }
                let checked_key = (sp.primer_index, sp.strand, seed_start);
                if !checked.insert(checked_key) {
                    continue;
                }
                let primer_name = &primers[plan.primer_index].name;
                let maybe = if sp.strand == 1 {
                    forward_hit(
                        plan,
                        primer_name,
                        &target_upper,
                        &search,
                        seed_start,
                        circular,
                    )
                } else {
                    reverse_hit(
                        plan,
                        primer_name,
                        &target_upper,
                        &search,
                        seed_start,
                        circular,
                    )
                };
                let Some(hit) = maybe else { continue };
                if hit.edit_distance > max_edit as usize {
                    continue;
                }
                let seed_key = (hit.seed_start, hit.strand);
                let replace = match best_by_seed[sp.primer_index].get(&seed_key) {
                    None => true,
                    Some(existing) => {
                        hit.edit_distance < existing.edit_distance
                            || (hit.edit_distance == existing.edit_distance
                                && hit.binding_length > existing.binding_length)
                    }
                };
                if replace {
                    best_by_seed[sp.primer_index].insert(seed_key, hit);
                }
            }
        }
    }

    let mut results: Vec<Binding> = Vec::new();
    for primer_hits in best_by_seed {
        let best = best_seed_hits_by_strand(primer_hits.into_values().collect());
        results.extend(best.into_iter().take(MAX_HITS_PER_PRIMER));
    }
    (results, index.fallback_indices)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn primer(name: &str, seq: &str) -> Primer {
        Primer {
            name: name.into(),
            sequence: seq.into(),
        }
    }

    #[test]
    fn revcomp_basic() {
        assert_eq!(reverse_complement(b"AATTGC"), b"GCAATT");
        assert_eq!(reverse_complement(b"NNAC"), b"GTNN");
    }

    fn independent_base_set(base: u8) -> u8 {
        match base {
            b'A' => 1,
            b'C' => 2,
            b'G' => 4,
            b'T' => 8,
            b'R' => 1 | 4,
            b'Y' => 2 | 8,
            b'S' => 2 | 4,
            b'W' => 1 | 8,
            b'K' => 4 | 8,
            b'M' => 1 | 2,
            b'B' => 2 | 4 | 8,
            b'D' => 1 | 4 | 8,
            b'H' => 1 | 2 | 8,
            b'V' => 1 | 2 | 4,
            b'N' => 1 | 2 | 4 | 8,
            _ => panic!("Unsupported independent DNA code"),
        }
    }

    fn independent_reverse_complement(sequence: &[u8]) -> Vec<u8> {
        let alphabet = b"ACGTRYSWKMBDHVN";
        sequence
            .iter()
            .rev()
            .map(|base| {
                let set = independent_base_set(*base);
                let complementary =
                    ((set & 1) << 3) | ((set & 2) << 1) | ((set & 4) >> 1) | ((set & 8) >> 3);
                *alphabet
                    .iter()
                    .find(|code| independent_base_set(**code) == complementary)
                    .unwrap()
            })
            .collect()
    }

    #[test]
    fn iupac_triplets_preserve_base_sets_and_dna_involution() {
        let alphabet = b"ACGTRYSWKMBDHVN";
        for a in alphabet {
            for b in alphabet {
                for c in alphabet {
                    let source = [*a, *b, *c];
                    let actual = reverse_complement(&source);
                    assert_eq!(actual, independent_reverse_complement(&source));
                    assert_eq!(reverse_complement(&actual), source);
                }
            }
        }
        assert_eq!(reverse_complement(b"acgturyswkmbdhvn"), b"NBDHVKMWSRYAACGT");
        assert_eq!(reverse_complement(b"-. *?X"), b"NNNNNN");
    }

    #[test]
    fn restricted_seed_and_reverse_tail_keep_independent_binding_coordinates() {
        for sequence in ["ACGTRYSWKMBDHVNACG", "RYSWKMACGTCAGTCAGATCGTAC"] {
            let reverse =
                String::from_utf8(independent_reverse_complement(sequence.as_bytes())).unwrap();
            let target = format!("TTTTGGGG{reverse}CCCCAAAA");
            let (hits, deferred) = bind_one_target(&target, &[primer("iupac", sequence)], 2);
            assert!(deferred.is_empty());
            assert!(hits.iter().any(|hit| hit.strand == -1
                && hit.edit_distance == 0
                && hit.target_start == 8
                && hit.target_end == 8 + sequence.len() as i64
                && hit.binding_length == sequence.len()
                && hit.tail.is_empty()));
        }
    }

    #[test]
    fn iupac_reverse_origin_crossing_retains_ordered_coordinates() {
        let sequence = "ACGTRYSWKMBDHVNACG";
        let reverse =
            String::from_utf8(independent_reverse_complement(sequence.as_bytes())).unwrap();
        let split = 7;
        let target = format!("{}TTTTGGGGCCCCAAAA{}", &reverse[split..], &reverse[..split]);
        let (hits, deferred) = bind_one_target(&target, &[primer("origin", sequence)], 2);
        assert!(deferred.is_empty());
        assert!(hits.iter().any(|hit| hit.strand == -1
            && hit.edit_distance == 0
            && hit.target_start == (target.len() - split) as i64
            && hit.target_end == (sequence.len() - split) as i64
            && hit.binding_length == sequence.len()));
    }

    #[test]
    fn reverse_seed_cannot_claim_exact_from_coerced_unknown_symbols() {
        let (hits, deferred) = bind_one_target(
            "TTTTGGGGCGTNNNNNNNNNNNACGTCCCCAAAA",
            &[primer("restricted", "ACGTRYSWKMBDHVNACG")],
            2,
        );
        assert!(deferred.is_empty());
        assert!(!hits
            .iter()
            .any(|hit| hit.strand == -1 && hit.edit_distance == 0));
    }

    #[test]
    fn iupac_short_primers_stay_explicitly_deferred() {
        let (hits, deferred) = bind_one_target(
            "ACGTRYSWKMBDHVNACG",
            &[
                primer("six", "ACGTRY"),
                primer("eleven", "ACGTRYSWKMB"),
                primer("seventeen", "ACGTRYSWKMBDHVNAC"),
            ],
            2,
        );
        assert!(hits.is_empty());
        assert_eq!(deferred, vec![0, 1, 2]);
    }

    #[test]
    fn requested_bound_precedes_cap_and_preserves_reverse_exact_hit() {
        let seed = "ACGTCAGTCAGATCGTAC";
        let target = format!(
            "{}GTACGATCTGACTGACGT",
            "ACGTCAGTCAGATCGTATGGGGGGGGGG".repeat(11)
        );
        let (hits, deferred) = bind_one_target(&target, &[primer("p", seed)], 0);
        assert!(deferred.is_empty());
        assert_eq!(hits.len(), 1);
        let h = &hits[0];
        assert_eq!(
            (h.target_start, h.target_end, h.strand, h.edit_distance),
            (308, 326, -1, 0)
        );
    }

    #[test]
    fn requested_bound_preserves_fixed_substitution_ceiling() {
        let seed = "ACGTCAGTCAGATCGTAC";
        for (observed, distance) in [
            (seed, 0),
            ("ACGTCAGTCAGATCGTAT", 1),
            ("ACGTCAGTCAGATCGTCT", 2),
            ("ACGTCAGTCAGATCGACT", 3),
        ] {
            for bound in [0, 1, 2, 3, 5, 40] {
                let target = format!("GGGGGG{observed}CCCCCC");
                let (hits, _) = bind_one_target(&target, &[primer("p", seed)], bound);
                assert!(hits.iter().all(|h| h.edit_distance <= bound as usize));
                let forward: Vec<_> = hits.iter().filter(|h| h.strand == 1).collect();
                if distance <= bound.min(2) as usize {
                    assert!(forward.iter().any(|h| h.target_start == 6
                        && h.target_end == 24
                        && h.edit_distance == distance));
                } else {
                    assert!(forward.is_empty());
                }
            }
        }
    }

    #[test]
    fn forward_exact_18mer_binds_at_offset() {
        let seed = "ACGTACGTACGTACGTAC";
        let target = format!("CCCC{seed}GGGG");
        let (hits, deferred) = bind_one_target(&target, &[primer("p", seed)], 2);
        assert!(deferred.is_empty());
        let fwd: Vec<_> = hits.iter().filter(|h| h.strand == 1).collect();
        assert_eq!(fwd.len(), 1, "one forward hit, got {hits:?}");
        let h = fwd[0];
        assert_eq!(h.target_start, 4);
        assert_eq!(h.target_end, 22);
        assert_eq!(h.binding_length, 18);
        assert_eq!(h.edit_distance, 0);
        assert_eq!(h.tail, "");
        assert!((h.identity - 1.0).abs() < 1e-9);
    }

    #[test]
    fn tail_terminates_extension_and_is_reported() {
        let seed = "ACGTACGTACGTACGTAC";
        let primer_seq = format!("TTTT{seed}");
        let target = format!("GGGG{seed}CCCC");
        let (hits, _) = bind_one_target(&target, &[primer("p", &primer_seq)], 2);
        let fwd: Vec<_> = hits.iter().filter(|h| h.strand == 1).collect();
        assert_eq!(fwd.len(), 1);
        let h = fwd[0];
        assert_eq!(h.binding_length, 18, "no extension into GGGG");
        assert_eq!(h.tail, "TTTT");
        assert_eq!(h.target_start, 4);
    }

    #[test]
    fn tail_extends_when_template_matches() {
        let seed = "ACGTACGTACGTACGTAC";
        let primer_seq = format!("TTTT{seed}");
        let target = format!("GGGGTTTT{seed}CCCC");
        let (hits, _) = bind_one_target(&target, &[primer("p", &primer_seq)], 2);
        let fwd: Vec<_> = hits.iter().filter(|h| h.strand == 1).collect();
        assert_eq!(fwd.len(), 1);
        let h = fwd[0];
        assert_eq!(h.binding_length, 22, "extended through TTTT");
        assert_eq!(h.tail, "");
        assert_eq!(h.target_start, 4);
    }

    #[test]
    fn reverse_strand_binds() {
        let seed = "ACGTACGTACGTACGTAC";
        let rc = String::from_utf8(reverse_complement(seed.as_bytes())).unwrap();
        let target = format!("CCCC{rc}GGGG");
        let (hits, _) = bind_one_target(&target, &[primer("p", seed)], 2);
        let rev: Vec<_> = hits.iter().filter(|h| h.strand == -1).collect();
        assert_eq!(rev.len(), 1, "one reverse hit, got {hits:?}");
        assert_eq!(rev[0].binding_length, 18);
    }

    #[test]
    fn short_primer_deferred_not_silently_dropped() {
        let (hits, deferred) = bind_one_target("ACGTACGTACGT", &[primer("short", "ACGTAC")], 2);
        assert!(hits.is_empty());
        assert_eq!(
            deferred,
            vec![0],
            "short primers are surfaced for the reference path"
        );
    }

    #[test]
    fn one_substitution_in_seed_is_tolerated() {
        let seed = "ACGTACGTACGTACGTAC";
        let mut t = seed.as_bytes().to_vec();
        t[0] = b'G';
        let target = format!("CCCC{}GGGG", String::from_utf8(t).unwrap());
        let (hits, _) = bind_one_target(&target, &[primer("p", seed)], 2);
        let fwd: Vec<_> = hits.iter().filter(|h| h.strand == 1).collect();
        assert_eq!(fwd.len(), 1);
        assert_eq!(fwd[0].edit_distance, 1);
    }

    mod proptests {
        use super::*;
        use proptest::prelude::*;

        const ACGT: &[u8] = b"ACGT";
        const IUPAC: &[u8] = b"ACGTRYSWKMBDHVN";

        fn independent_complement_byte(base: u8) -> u8 {
            let set = independent_base_set(base);
            let complementary =
                ((set & 1) << 3) | ((set & 2) << 1) | ((set & 4) >> 1) | ((set & 8) >> 3);
            *IUPAC
                .iter()
                .find(|code| independent_base_set(**code) == complementary)
                .unwrap()
        }

        fn brute_force_bind_one_target(
            target: &str,
            primers: &[Primer],
            max_edit: u32,
            circular: bool,
        ) -> (Vec<Binding>, Vec<usize>) {
            let target_upper = target.to_ascii_uppercase().into_bytes();
            let target_len = target_upper.len();
            if target_len == 0 {
                return (Vec::new(), Vec::new());
            }

            let mut deferred = Vec::new();
            let mut results = Vec::new();
            let effective_max_edit = (max_edit as usize).min(SEED_MAX_EDIT);

            for (primer_index, primer) in primers.iter().enumerate() {
                let primer_seq = primer.sequence.to_ascii_uppercase().into_bytes();
                if primer_seq.len() < 6 {
                    continue;
                }
                if primer_seq.len() < DEFAULT_MIN_BIND_LENGTH {
                    deferred.push(primer_index);
                    continue;
                }
                if target_len < DEFAULT_MIN_BIND_LENGTH {
                    continue;
                }

                let seed_len = DEFAULT_MIN_BIND_LENGTH;
                let seed = &primer_seq[primer_seq.len() - seed_len..];
                let rc_seed = independent_reverse_complement(seed);
                let tail_len = primer_seq.len() - seed_len;
                let max_ext = tail_len.min(target_len - seed_len);
                let target_len_i = target_len as i64;
                let mut hits = Vec::new();

                for seed_start in 0..target_len {
                    if !circular && seed_start + seed_len > target_len {
                        continue;
                    }
                    let observed: Vec<u8> = (0..seed_len)
                        .map(|k| target_upper[(seed_start + k) % target_len])
                        .collect();

                    let fwd_ed = seed
                        .iter()
                        .zip(&observed)
                        .filter(|(left, right)| left != right)
                        .count();
                    if fwd_ed <= effective_max_edit {
                        let mut ext = 0usize;
                        while ext < max_ext {
                            let raw_t = seed_start as i64 - 1 - ext as i64;
                            if !circular && raw_t < 0 {
                                break;
                            }
                            let t_idx = raw_t.rem_euclid(target_len_i) as usize;
                            let p_idx = primer_seq.len() - seed_len - 1 - ext;
                            if primer_seq[p_idx] != target_upper[t_idx] {
                                break;
                            }
                            ext += 1;
                        }
                        let binding_length = seed_len + ext;
                        let target_start = (seed_start as i64 - ext as i64).rem_euclid(target_len_i);
                        let raw_end = (seed_start + seed_len) as i64;
                        let target_end = if raw_end % target_len_i == 0 {
                            target_len_i
                        } else {
                            raw_end % target_len_i
                        };
                        let tail = String::from_utf8(
                            primer_seq[..primer_seq.len() - binding_length].to_vec(),
                        )
                        .unwrap();
                        hits.push(Binding {
                            primer_name: primer.name.clone(),
                            primer_sequence: String::from_utf8(primer_seq.clone()).unwrap(),
                            target_start,
                            target_end,
                            strand: 1,
                            edit_distance: fwd_ed,
                            identity: 1.0 - (fwd_ed as f64 / binding_length as f64),
                            binding_length,
                            tail,
                            seed_start: seed_start as i64,
                        });
                    }

                    let rev_ed = rc_seed
                        .iter()
                        .zip(&observed)
                        .filter(|(left, right)| left != right)
                        .count();
                    if rev_ed <= effective_max_edit {
                        let mut ext = 0usize;
                        while ext < max_ext {
                            let raw_t = seed_start + seed_len + ext;
                            if !circular && raw_t >= target_len {
                                break;
                            }
                            let t_idx = raw_t % target_len;
                            let p_idx = primer_seq.len() - seed_len - 1 - ext;
                            if primer_seq[p_idx] != independent_complement_byte(target_upper[t_idx])
                            {
                                break;
                            }
                            ext += 1;
                        }
                        let binding_length = seed_len + ext;
                        let target_start = seed_start as i64;
                        let raw_end = (seed_start + binding_length) as i64;
                        let target_end = if raw_end % target_len_i == 0 {
                            target_len_i
                        } else {
                            raw_end % target_len_i
                        };
                        let tail = String::from_utf8(
                            primer_seq[..primer_seq.len() - binding_length].to_vec(),
                        )
                        .unwrap();
                        hits.push(Binding {
                            primer_name: primer.name.clone(),
                            primer_sequence: String::from_utf8(primer_seq.clone()).unwrap(),
                            target_start,
                            target_end,
                            strand: -1,
                            edit_distance: rev_ed,
                            identity: 1.0 - (rev_ed as f64 / binding_length as f64),
                            binding_length,
                            tail,
                            seed_start: seed_start as i64,
                        });
                    }
                }

                let best = best_seed_hits_by_strand(hits);
                results.extend(best.into_iter().take(MAX_HITS_PER_PRIMER));
            }

            (results, deferred)
        }

        fn seq_from_alphabet(
            alphabet: &'static [u8],
            len: std::ops::RangeInclusive<usize>,
        ) -> impl Strategy<Value = Vec<u8>> {
            prop::collection::vec(prop::sample::select(alphabet), len)
        }

        fn planted_case() -> impl Strategy<Value = (String, String, u32, bool)> {
            (
                any::<bool>(),
                18usize..=64,
                0usize..=18,
                any::<bool>(),
                any::<bool>(),
                0u32..=4,
            )
                .prop_flat_map(
                    |(use_iupac, target_len, tail_len, circular, plant_forward, max_edit)| {
                        let alphabet = if use_iupac { IUPAC } else { ACGT };
                        let primer_len = DEFAULT_MIN_BIND_LENGTH + tail_len;
                        let max_seed_start = if circular {
                            target_len - 1
                        } else {
                            target_len - DEFAULT_MIN_BIND_LENGTH
                        };
                        let seed_start_strat = prop_oneof![
                            Just(0usize),
                            Just(1usize.min(max_seed_start)),
                            Just(max_seed_start),
                            0usize..=max_seed_start,
                        ];
                        (
                            seq_from_alphabet(alphabet, target_len..=target_len),
                            seq_from_alphabet(alphabet, primer_len..=primer_len),
                            seed_start_strat,
                            0usize..=tail_len,
                            prop::collection::vec(
                                (0usize..DEFAULT_MIN_BIND_LENGTH, prop::sample::select(alphabet)),
                                0..=3,
                            ),
                            Just(circular),
                            Just(plant_forward),
                            Just(max_edit),
                        )
                    },
                )
                .prop_map(
                    |(
                        mut target,
                        primer_bytes,
                        seed_start,
                        tail_match_len,
                        mutations,
                        circular,
                        plant_forward,
                        max_edit,
                    )| {
                        let target_len = target.len();
                        let seed_len = DEFAULT_MIN_BIND_LENGTH;
                        let seed = &primer_bytes[primer_bytes.len() - seed_len..];
                        let tail = &primer_bytes[..primer_bytes.len() - seed_len];

                        if plant_forward {
                            for (k, &b) in seed.iter().enumerate() {
                                target[(seed_start + k) % target_len] = b;
                            }
                            let eff_tail = tail_match_len.min(target_len - seed_len);
                            for ext in 0..eff_tail {
                                let raw_t = seed_start as i64 - 1 - ext as i64;
                                if !circular && raw_t < 0 {
                                    break;
                                }
                                let t_idx = raw_t.rem_euclid(target_len as i64) as usize;
                                target[t_idx] = tail[tail.len() - 1 - ext];
                            }
                        } else {
                            let rc_seed = independent_reverse_complement(seed);
                            for (k, &b) in rc_seed.iter().enumerate() {
                                target[(seed_start + k) % target_len] = b;
                            }
                            let eff_tail = tail_match_len.min(target_len - seed_len);
                            for ext in 0..eff_tail {
                                let raw_t = seed_start + seed_len + ext;
                                if !circular && raw_t >= target_len {
                                    break;
                                }
                                let t_idx = raw_t % target_len;
                                target[t_idx] =
                                    independent_complement_byte(tail[tail.len() - 1 - ext]);
                            }
                        }

                        for (offset, base) in mutations {
                            target[(seed_start + offset) % target_len] = base;
                        }

                        (
                            String::from_utf8(target).unwrap(),
                            String::from_utf8(primer_bytes).unwrap(),
                            max_edit,
                            circular,
                        )
                    },
                )
        }

        fn hit_signature(h: &Binding) -> (i64, i64, i8, usize, usize, String) {
            (
                h.target_start,
                h.target_end,
                h.strand,
                h.edit_distance,
                h.binding_length,
                h.tail.clone(),
            )
        }

        proptest! {
            #![proptest_config(ProptestConfig::with_cases(256))]

            #[test]
            fn planted_binding_matches_brute_force_oracle(
                (target, primer_seq, max_edit, circular) in planted_case()
            ) {
                let primers = [primer("p", &primer_seq)];
                let actual = bind_one_target_with_topology(&target, &primers, max_edit, circular);
                let expected = brute_force_bind_one_target(&target, &primers, max_edit, circular);
                prop_assert_eq!(actual, expected);
            }

            #[test]
            fn short_and_arbitrary_targets_match_brute_force_oracle(
                target_bytes in seq_from_alphabet(ACGT, 0..=26),
                primer_bytes in seq_from_alphabet(ACGT, 1..=28),
                max_edit in 0u32..=4,
                circular in any::<bool>(),
            ) {
                let target = String::from_utf8(target_bytes).unwrap();
                let primer_seq = String::from_utf8(primer_bytes).unwrap();
                let primers = [primer("p", &primer_seq)];
                let actual = bind_one_target_with_topology(&target, &primers, max_edit, circular);
                let expected = brute_force_bind_one_target(&target, &primers, max_edit, circular);
                prop_assert_eq!(actual, expected);
            }

            #[test]
            fn circular_target_shorter_than_seed_matches_oracle_for_tiled_primers(
                target_bytes in seq_from_alphabet(ACGT, 1..=(DEFAULT_MIN_BIND_LENGTH - 1)),
                primer_len in DEFAULT_MIN_BIND_LENGTH..=30,
                use_rc in any::<bool>(),
                max_edit in 0u32..=4,
            ) {
                let tiled: Vec<u8> = target_bytes
                    .iter()
                    .copied()
                    .cycle()
                    .take(primer_len)
                    .collect();
                let primer_bytes = if use_rc {
                    independent_reverse_complement(&tiled)
                } else {
                    tiled
                };
                let target = String::from_utf8(target_bytes).unwrap();
                let primer_seq = String::from_utf8(primer_bytes).unwrap();
                let primers = [primer("p", &primer_seq)];
                let actual = bind_one_target_with_topology(&target, &primers, max_edit, true);
                let expected = brute_force_bind_one_target(&target, &primers, max_edit, true);
                prop_assert_eq!(&actual, &expected);
                prop_assert!(actual.0.is_empty());
            }

            #[test]
            fn strand_duality_mirrors_hits_on_reverse_complement_target(
                (target, primer_seq, max_edit, circular) in planted_case()
            ) {
                let primers = [primer("p", &primer_seq)];
                let (hits, _) = bind_one_target_with_topology(&target, &primers, max_edit, circular);
                let rc_target = String::from_utf8(independent_reverse_complement(target.as_bytes())).unwrap();
                let (rc_hits, _) = bind_one_target_with_topology(&rc_target, &primers, max_edit, circular);

                if hits.len() < MAX_HITS_PER_PRIMER && rc_hits.len() < MAX_HITS_PER_PRIMER {
                    let len = target.len() as i64;
                    let mut mirrored: Vec<_> = hits
                        .iter()
                        .map(|h| {
                            let new_start = (len - h.target_end).rem_euclid(len);
                            let raw_end = len - h.target_start;
                            let new_end = if raw_end % len == 0 { len } else { raw_end % len };
                            (new_start, new_end, -h.strand, h.edit_distance, h.binding_length, h.tail.clone())
                        })
                        .collect();
                    let mut observed: Vec<_> = rc_hits.iter().map(hit_signature).collect();
                    mirrored.sort();
                    observed.sort();
                    prop_assert_eq!(observed, mirrored);
                }
            }

            #[test]
            fn circular_rotation_shifts_hit_coordinates_equivariantly(
                (target, primer_seq, max_edit, _) in planted_case(),
                shift_raw in 1usize..=64,
            ) {
                let len = target.len();
                let shift = shift_raw % len;
                let rotated = format!("{}{}", &target[shift..], &target[..shift]);
                let primers = [primer("p", &primer_seq)];
                let (orig_hits, _) = bind_one_target_with_topology(&target, &primers, max_edit, true);
                let (rot_hits, _) = bind_one_target_with_topology(&rotated, &primers, max_edit, true);

                if orig_hits.len() < MAX_HITS_PER_PRIMER && rot_hits.len() < MAX_HITS_PER_PRIMER {
                    let len_i = len as i64;
                    let shift_i = shift as i64;
                    let mut expected: Vec<_> = orig_hits
                        .iter()
                        .map(|h| {
                            let new_start = (h.target_start - shift_i).rem_euclid(len_i);
                            let new_end = ((h.target_end - 1 - shift_i).rem_euclid(len_i)) + 1;
                            (new_start, new_end, h.strand, h.edit_distance, h.binding_length, h.tail.clone())
                        })
                        .collect();
                    let mut observed: Vec<_> = rot_hits.iter().map(hit_signature).collect();
                    expected.sort();
                    observed.sort();
                    prop_assert_eq!(observed, expected);
                }
            }
        }
    }
}
