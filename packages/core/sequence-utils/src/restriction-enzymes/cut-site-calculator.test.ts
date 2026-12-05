import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  recognitionToRegex,
  reverseComplement,
  findCutSites,
  findAllCutSites,
  countCutSites,
} from './cut-site-calculator';
import type { RestrictionEnzyme } from './types';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..', '..');
const HOMING_FIXTURE_PATH = resolve(
  REPO_ROOT,
  'test-fixtures/sequences/circular/homing-endo-targets-synthetic.gb'
);

function loadSequenceFromGenBank(text: string): string {
  const originIdx = text.indexOf('ORIGIN');
  if (originIdx < 0) throw new Error('no ORIGIN block in fixture');
  const lines = text.slice(originIdx).split('\n').slice(1);
  const out: string[] = [];
  for (const line of lines) {
    if (line.startsWith('//')) break;
    out.push(line.replace(/[^acgtACGT]/g, ''));
  }
  return out.join('').toUpperCase();
}

function enzyme(
  partial: Partial<RestrictionEnzyme> & { name: string; recognition_sequence: string }
): RestrictionEnzyme {
  const base: RestrictionEnzyme = {
    name: partial.name,
    recognition_sequence: partial.recognition_sequence,
    recognition_sequence_length:
      partial.recognition_sequence_length ?? partial.recognition_sequence.length,
    cut_position_top: 0,
    cut_position_bottom: partial.recognition_sequence.length,
    overhang_type: null,
    overhang_length: null,
    enzyme_type: partial.enzyme_type ?? 'Type_II',
    prototype: null,
    source_organism: null,
    methylation_site: null,
    methylation_sensitivity: null,
    optimal_temperature: null,
    heat_inactivation: null,
    suppliers: [],
    rebase_id: null,
    isoschizomers: [],
    neoschizomers: [],
  };
  return { ...base, ...partial };
}

const BsaI = enzyme({
  name: 'BsaI',
  recognition_sequence: 'GGTCTC',
  cut_position_top: 7,
  cut_position_bottom: 11,
  overhang_type: '5_prime',
  overhang_length: 4,
  enzyme_type: 'Type_IIS',
});

const ISceI = enzyme({
  name: 'I-SceI',
  recognition_sequence: 'TAGGGATAACAGGGTAAT',
  cut_position_top: 13,
  cut_position_bottom: 9,
  overhang_type: '3_prime',
  overhang_length: 4,
  enzyme_type: 'homing',
});

describe('recognitionToRegex', () => {
  it('compiles plain ACGT to literal', () => {
    expect('AAGAATTCAA'.match(recognitionToRegex('GAATTC'))?.[0]).toBe('GAATTC');
  });
  it('expands N to any base', () => {
    expect('GGGCC'.match(recognitionToRegex('GGNCC'))?.[0]).toBe('GGGCC');
    expect('GGTCC'.match(recognitionToRegex('GGNCC'))?.[0]).toBe('GGTCC');
  });
  it('expands two-letter IUPAC codes', () => {
    expect('GACGT'.match(recognitionToRegex('GRCGT'))?.[0]).toBe('GACGT');
    expect('GGCGT'.match(recognitionToRegex('GRCGT'))?.[0]).toBe('GGCGT');
    expect('GTCGT'.match(recognitionToRegex('GRCGT'))).toBeNull();
  });
});

describe('findCutSites edge cases', () => {
  it('returns no hits when cut_position is null', () => {
    const broken = enzyme({
      name: 'broken',
      recognition_sequence: 'GAATTC',
      cut_position_top: null as unknown as number,
      cut_position_bottom: null as unknown as number,
    });
    expect(findCutSites('GAATTCGAATTC', broken)).toEqual([]);
    expect(countCutSites('GAATTCGAATTC', broken)).toBe(0);
  });

  it('filters out-of-bounds Type IIS cut positions on linear DNA while allowing circular wraps', () => {
    expect(findCutSites('AAAGGTCTCAA', BsaI)).toEqual([]);
    expect(countCutSites('AAAGGTCTCAA', BsaI)).toBe(0);
    expect(findCutSites('AAGAGACCAAA', BsaI)).toEqual([]);
    expect(countCutSites('AAGAGACCAAA', BsaI)).toBe(0);
    expect(findCutSites('AAAGGTCTCAA', BsaI, { circular: true })).toHaveLength(1);
    expect(countCutSites('AAAGGTCTCAA', BsaI, { circular: true })).toBe(1);
  });
});

describe('homing endonuclease scan acceptance', () => {
  const NATURAL_FRAGMENT = (
    'TCGCGCGTTTCGGTGATGACGGTGAAAACCTCTGACACATGCAGCTCCCGGAGACGGTCACAGCTTGTCTGTAAGCGGAT' +
    'GCCGGGAGCAGACAAGCCCGTCAGGGCGCGTCAGCGGGTGTTGGCGGGTGTCGGGGCTGGCTTAACTATGCGGCATCAGAGC' +
    'AGATTGTACTGAGAGTGCACCATATGCGGTGTGAAATACCGCACAGATGCGTAAGGAGAAAATACCGCATCAGGCGCCATTC' +
    'GCCATTCAGGCTGCGCAACTGTTGGGAAGGGCGATCGGTGCGGGCCTCTTCGCTATTACGCCAGCTGGCGAAAGGGGGATGT'
  ).repeat(4);

  it('finds 0 hits on a sequence without the canonical site', () => {
    expect(findCutSites(NATURAL_FRAGMENT, ISceI)).toHaveLength(0);
  });

  it('finds exactly 1 hit when the canonical I-SceI site is engineered into the sequence', () => {
    const targeted =
      NATURAL_FRAGMENT.slice(0, 500) + 'TAGGGATAACAGGGTAAT' + NATURAL_FRAGMENT.slice(500);
    const hits = findCutSites(targeted, ISceI);
    expect(hits).toHaveLength(1);
    expect(hits[0].recognitionStart).toBe(500);
    expect(hits[0].cutPositionTop).toBe(500 + 13);
    expect(hits[0].cutPositionBottom).toBe(500 + 9);
  });

  it('finds the reverse-complement of an asymmetric homing endo site', () => {
    const rcSite = reverseComplement('TAGGGATAACAGGGTAAT');
    const targeted = NATURAL_FRAGMENT.slice(0, 800) + rcSite + NATURAL_FRAGMENT.slice(800);
    const hits = findCutSites(targeted, ISceI);
    expect(hits).toHaveLength(1);
    expect(hits[0].strand).toBe('reverse');
    expect(hits[0].recognitionStart).toBe(800);
  });
});

describe('homing-endo target fixture', () => {
  const homingEnzymes = {
    'I-CeuI': enzyme({
      name: 'I-CeuI',
      recognition_sequence: 'TAACTATAACGGTCCTAAGGTAGCGAA',
      cut_position_top: 18,
      cut_position_bottom: 14,
      overhang_type: '3_prime',
      overhang_length: 4,
      enzyme_type: 'homing',
    }),
    'I-SceI': ISceI,
    'PI-PspI': enzyme({
      name: 'PI-PspI',
      recognition_sequence: 'TGGCAAACAGCTATTATGGGTATTATGGGT',
      cut_position_top: 17,
      cut_position_bottom: 13,
      overhang_type: '3_prime',
      overhang_length: 4,
      enzyme_type: 'homing',
    }),
    'PI-SceI': enzyme({
      name: 'PI-SceI',
      recognition_sequence: 'ATCTATGTCGGGTGCGGAGAAAGAGGTAATGAAATGG',
      cut_position_top: 17,
      cut_position_bottom: 13,
      overhang_type: '3_prime',
      overhang_length: 4,
      enzyme_type: 'homing',
    }),
  };

  const EXPECTED_STARTS: Record<string, number> = {
    'I-CeuI': 200,
    'I-SceI': 800,
    'PI-PspI': 1500,
    'PI-SceI': 2200,
  };

  const fixtureText = readFileSync(HOMING_FIXTURE_PATH, 'utf-8');
  const fixtureSeq = loadSequenceFromGenBank(fixtureText);

  it('fixture is the expected length (pUC19 + sum of 4 sites)', () => {
    expect(fixtureSeq.length).toBe(2686 + 27 + 18 + 30 + 37);
  });

  for (const [name, expectedStart] of Object.entries(EXPECTED_STARTS)) {
    it(`${name} finds exactly 1 hit at recognitionStart=${expectedStart}`, () => {
      const enzymeRec = homingEnzymes[name as keyof typeof homingEnzymes];
      const hits = findCutSites(fixtureSeq, enzymeRec);
      expect(hits).toHaveLength(1);
      expect(hits[0].recognitionStart).toBe(expectedStart);
      expect(hits[0].strand).toBe('forward');
    });
  }

  it('all 4 homing endos together find exactly 4 hits', () => {
    const hits = findAllCutSites(fixtureSeq, Object.values(homingEnzymes));
    expect(hits).toHaveLength(4);
    const byName = new Map<string, number>();
    for (const h of hits) byName.set(h.enzyme.name, h.recognitionStart);
    expect(Object.fromEntries(byName)).toEqual(EXPECTED_STARTS);
  });
});
