import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { projectCodingSequence } from './coding-sequence';
import {
  complementBase,
  expandDegenerateSequence,
  IUPAC_COMPLEMENT,
  IUPAC_DEGENERACY,
  IUPAC_EXPANSION,
  reverseComplement,
  toNucleicAcid,
} from './iupac';
import { findORFs } from './orf-detection';
import { detectFormat, parseGenBankFull, parseSequenceFile, parseSnapGene, isSnapGeneFormat } from './parsers';
import { planSplitCDSMerges, type MergeCandidate } from './parsers/split-cds-merge';
import {
  cdsToProtein,
  cdsToProteinSpliced,
  isStartCodon,
  isStopCodon,
  translateSequence,
} from './translation';
import type { AnnotatedSequence, Annotation } from './types';
import { serializeGenBank } from './writers';

const DNA_IUPAC_CHARS = [
  'A', 'C', 'G', 'T', 'R', 'Y', 'S', 'W', 'K', 'M', 'B', 'D', 'H', 'V', 'N',
  'a', 'c', 'g', 't', 'r', 'y', 's', 'w', 'k', 'm', 'b', 'd', 'h', 'v', 'n',
  '-', '.', '*', ' ',
] as const;

const RNA_IUPAC_CHARS = [
  'A', 'C', 'G', 'U', 'R', 'Y', 'S', 'W', 'K', 'M', 'B', 'D', 'H', 'V', 'N',
  'a', 'c', 'g', 'u', 'r', 'y', 's', 'w', 'k', 'm', 'b', 'd', 'h', 'v', 'n',
  '-', '.', '*', ' ',
] as const;

const IUPAC_CODES = Object.keys(IUPAC_EXPANSION).filter((c) => c !== 'U');
const dnaArb = (minLength: number, maxLength: number) =>
  fc.stringOf(fc.constantFrom('A', 'C', 'G', 'T'), { minLength, maxLength });

function encodeSnapGenePacket(type: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(5);
  header.writeUInt8(type, 0);
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildSnapGeneBuffer(input: {
  name: string;
  description: string;
  sequence: string;
  circular: boolean;
  features: Array<{
    name: string;
    type: string;
    direction: 1 | -1;
    segments: Array<{ start: number; end: number }>;
  }>;
}): Buffer {
  const cookie = Buffer.concat([Buffer.from('SnapGene', 'ascii'), Buffer.alloc(6)]);
  const flags = input.circular ? 0x01 : 0x00;
  const dnaPayload = Buffer.concat([Buffer.from([flags]), Buffer.from(input.sequence, 'ascii')]);
  const notesXml = `<Notes><Comments>${escapeXmlAttr(input.name)}</Comments><Description>${escapeXmlAttr(input.description)}</Description></Notes>`;
  const featuresBody = input.features
    .map((f) => {
      const dir = f.direction === -1 ? '2' : '1';
      const segs = f.segments
        .map((s) => `<Segment range="${s.start}-${s.end}" type="standard" />`)
        .join('');
      return `<Feature name="${escapeXmlAttr(f.name)}" type="${escapeXmlAttr(f.type)}" directionality="${dir}">${segs}</Feature>`;
    })
    .join('');
  const featuresXml = `<Features>${featuresBody}</Features>`;
  return Buffer.concat([
    encodeSnapGenePacket(0x09, cookie),
    encodeSnapGenePacket(0x00, dnaPayload),
    encodeSnapGenePacket(0x06, Buffer.from(notesXml, 'utf8')),
    encodeSnapGenePacket(0x0a, Buffer.from(featuresXml, 'utf8')),
  ]);
}

describe('IUPAC and reverseComplement properties', () => {
  it('is an involution on DNA and RNA IUPAC strings and preserves length and case', () => {
    fc.assert(
      fc.property(
        fc.stringOf(fc.constantFrom(...DNA_IUPAC_CHARS), { maxLength: 120 }),
        fc.stringOf(fc.constantFrom(...RNA_IUPAC_CHARS), { maxLength: 120 }),
        (dna, rna) => {
          const rcDna = reverseComplement(dna, 'dna');
          expect(rcDna).toHaveLength(dna.length);
          expect(reverseComplement(rcDna, 'dna')).toBe(dna);

          const rcRna = reverseComplement(rna, 'rna');
          expect(rcRna).toHaveLength(rna.length);
          expect(reverseComplement(rcRna, 'rna')).toBe(rna);

          expect(toNucleicAcid(toNucleicAcid(dna, 'rna'), 'dna')).toBe(dna);
        }
      )
    );
  });

  it('satisfies exact set-level IUPAC complement symmetry and degenerate expansion cardinality', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...IUPAC_CODES),
        fc.stringOf(fc.constantFrom(...IUPAC_CODES), { minLength: 1, maxLength: 5 }),
        (code, motif) => {
          const comp = complementBase(code, 'dna');
          const expandedComp = new Set([...IUPAC_EXPANSION[comp]]);
          const compOfExpanded = new Set(
            [...IUPAC_EXPANSION[code]].map((base) => IUPAC_COMPLEMENT[base])
          );
          expect(expandedComp).toEqual(compOfExpanded);
          expect(complementBase(comp, 'dna')).toBe(code);

          const expectedCount = [...motif].reduce((acc, ch) => acc * IUPAC_DEGENERACY[ch], 1);
          const expanded = expandDegenerateSequence(motif, { maxCombinations: 1024 });
          if (expectedCount > 1024) {
            expect(expanded).toBeNull();
          } else {
            expect(expanded).not.toBeNull();
            expect(expanded!).toHaveLength(expectedCount);
            expect(new Set(expanded!).size).toBe(expectedCount);
            const rcExpanded = new Set(expanded!.map((s) => reverseComplement(s)));
            const expandedRc = new Set(expandDegenerateSequence(reverseComplement(motif))!);
            expect(rcExpanded).toEqual(expandedRc);
          }
        }
      )
    );
  });
});

describe('ORF, translation, and split-CDS frame conservation properties', () => {
  const codonRichDnaArb = fc
    .array(
      fc.oneof(
        { weight: 2, arbitrary: fc.constant('ATG') },
        { weight: 2, arbitrary: fc.constantFrom('TAA', 'TAG', 'TGA') },
        { weight: 6, arbitrary: dnaArb(3, 3) }
      ),
      { minLength: 4, maxLength: 36 }
    )
    .map((chunks) => chunks.join(''));

  it('conserves reading frame, start/stop boundaries, internal stop absence, and strand symmetry in findORFs', () => {
    fc.assert(
      fc.property(
        codonRichDnaArb,
        fc.integer({ min: 6, max: 30 }),
        (seq, minLength) => {
          const orfs = findORFs(seq, minLength);
          for (const orf of orfs) {
            expect(orf.length).toBeGreaterThanOrEqual(minLength);
            expect(orf.length % 3).toBe(0);
            expect(orf.end - orf.start + 1).toBe(orf.length);
            const raw = seq.slice(orf.start, orf.end + 1);
            const coding = orf.strand === '+' ? raw : reverseComplement(raw);
            expect(isStartCodon(coding.slice(0, 3))).toBe(true);
            expect(isStopCodon(coding.slice(-3))).toBe(true);
            for (let i = 3; i + 3 < coding.length; i += 3) {
              expect(isStopCodon(coding.slice(i, i + 3))).toBe(false);
            }
            const translated = translateSequence(raw, orf.strand === '+' ? 1 : -1);
            expect(translated).toHaveLength(orf.length / 3);
            expect(translated[translated.length - 1].aminoAcid).toBe('*');
            const protein = cdsToProtein(
              orf.start + 1,
              orf.end + 1,
              orf.strand === '+' ? 1 : -1,
              seq
            );
            expect(protein).toBe(
              translated
                .slice(0, -1)
                .map((c) => c.aminoAcid)
                .join('')
            );
          }

          const rc = reverseComplement(seq);
          const rcOrfs = findORFs(rc, minLength);
          const sig = (o: { start: number; end: number; strand: string; length: number }) =>
            `${o.strand}:${o.start}:${o.end}:${o.length}`;
          const mirrored = orfs
            .map((o) => ({
              start: seq.length - 1 - o.end,
              end: seq.length - 1 - o.start,
              strand: o.strand === '+' ? '-' : '+',
              length: o.length,
            }))
            .map(sig)
            .sort();
          expect(rcOrfs.map(sig).sort()).toEqual(mirrored);
        }
      )
    );
  });

  it('conserves spliced coding projection length, coordinate map, and exon concatenation across forward and reverse multi-exon CDS', () => {
    const splicedScenario = fc
      .record({
        seq: dnaArb(36, 90),
        direction: fc.constantFrom(1 as const, -1 as const),
        codonStart: fc.constantFrom('1', '2', '3'),
      })
      .chain(({ seq, direction, codonStart }) =>
        fc
          .uniqueArray(fc.integer({ min: 1, max: seq.length }), { minLength: 4, maxLength: 6 })
          .filter((pts) => pts.length % 2 === 0)
          .map((pts) => pts.sort((a, b) => a - b))
          .map((pts) => {
            const segments: Array<{ start: number; end: number }> = [];
            for (let i = 0; i < pts.length; i += 2) {
              segments.push({ start: pts[i], end: pts[i + 1] });
            }
            return { seq, direction, codonStart, segments };
          })
      );

    fc.assert(
      fc.property(splicedScenario, ({ seq, direction, codonStart, segments }) => {
        const annotation: Annotation = {
          name: 'spliced',
          type: 'CDS',
          start: segments[0].start,
          end: segments[segments.length - 1].end,
          direction,
          segments,
          qualifiers: { codon_start: [codonStart] },
        };
        const projected = projectCodingSequence(annotation, seq);
        const expectedForward = segments.map((s) => seq.slice(s.start - 1, s.end)).join('');
        const expectedCoding = direction === -1 ? reverseComplement(expectedForward) : expectedForward;
        expect(projected.codingSequence).toBe(expectedCoding);
        expect(projected.genomicCoordinateMap).toHaveLength(expectedCoding.length);
        const expectedOffset = Number(codonStart) - 1;
        expect(projected.codonStartOffset).toBe(expectedOffset);
        expect(projected.proteinLength).toBe(
          Math.max(0, Math.floor((expectedCoding.length - expectedOffset) / 3))
        );
        expect(cdsToProteinSpliced(annotation, seq)).toBe(projected.protein || null);
      })
    );
  });

  it('produces permutation-invariant non-overlapping merge plans and rejects frameshifted overlap junctions in planSplitCDSMerges', () => {
    const candidateArb = fc
      .integer({ min: 2, max: 5 })
      .chain((count) =>
        fc.array(
          fc.record({
            width: fc.integer({ min: 3, max: 30 }),
            gap: fc.integer({ min: 0, max: 6 }),
          }),
          { minLength: count, maxLength: count }
        )
      )
      .chain((pieces) => {
        let cursor = 1;
        const base: MergeCandidate[] = pieces.map(({ width, gap }) => {
          const start = cursor;
          const end = start + width - 1;
          cursor = end + gap;
          return {
            start,
            end,
            type: 'CDS',
            name: 'geneA',
            identity: 'id-geneA',
            directionKey: '1',
            hasSegments: false,
          };
        });
        return fc.record({
          base: fc.constant(base),
          perm: fc.shuffledSubarray(
            base.map((c, i) => ({ c, i })),
            { minLength: base.length, maxLength: base.length }
          ),
        });
      });

    fc.assert(
      fc.property(candidateArb, ({ base, perm }) => {
        const directPlans = planSplitCDSMerges(base);
        const shuffledPlans = planSplitCDSMerges(perm.map((p) => p.c));

        const canonicalDirect = directPlans.map((plan) =>
          plan.map((idx) => `${base[idx].start}..${base[idx].end}`)
        );
        const canonicalShuffled = shuffledPlans.map((plan) =>
          plan.map((idx) => `${perm[idx].c.start}..${perm[idx].c.end}`)
        );
        expect(canonicalShuffled).toEqual(canonicalDirect);

        for (const plan of directPlans) {
          let overlapJunctions = 0;
          for (let i = 1; i < plan.length; i += 1) {
            expect(base[plan[i]].start).toBeGreaterThanOrEqual(base[plan[i - 1]].end);
            if (base[plan[i]].start === base[plan[i - 1]].end) overlapJunctions += 1;
          }
          if (overlapJunctions > 0) {
            const first = base[plan[0]];
            const last = base[plan[plan.length - 1]];
            expect((last.end - first.start + 1 + overlapJunctions) % 3).toBe(0);
          }
        }
      })
    );
  });
});

describe('GenBank, FASTA, and SnapGene parse-serialize round-trip properties', () => {
  const safeToken = (minLength: number, maxLength: number) =>
    fc.stringOf(
      fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_'.split('')),
      { minLength, maxLength }
    );

  const safeNote = fc.stringOf(
    fc.constantFrom(...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-":.,'.split('')),
    { minLength: 1, maxLength: 40 }
  );

  it('round-trips generated sequences, topology, annotations, joins, and quoted qualifiers through GenBank', () => {
    const genbankScenario = fc
      .record({
        name: safeToken(3, 14),
        sequence: dnaArb(12, 160),
        circular: fc.boolean(),
      })
      .chain(({ name, sequence, circular }) =>
        fc.record({
          name: fc.constant(name),
          sequence: fc.constant(sequence),
          circular: fc.constant(circular),
          annotations: fc.array(
            fc
              .record({
                annName: safeToken(3, 12),
                type: fc.constantFrom('CDS', 'gene', 'misc_feature', 'promoter'),
                direction: fc.constantFrom(1 as const, -1 as const),
                a: fc.integer({ min: 1, max: sequence.length }),
                b: fc.integer({ min: 1, max: sequence.length }),
                note: safeNote,
                spliced: fc.boolean(),
              })
              .map(({ annName, type, direction, a, b, note, spliced }): Annotation => {
                const lo = Math.min(a, b);
                const hi = Math.max(a, b);
                const touchesBothOriginEnds = circular && lo === 1 && hi === sequence.length;
                const useJoin = spliced && !touchesBothOriginEnds && hi - lo >= 4;
                const mid1 = lo + Math.floor((hi - lo) / 3);
                const mid2 = mid1 + 2;
                return {
                  name: annName,
                  type,
                  start: lo,
                  end: hi,
                  direction,
                  ...(useJoin
                    ? {
                        segments: [
                          { start: lo, end: mid1 },
                          { start: mid2, end: hi },
                        ],
                      }
                    : {}),
                  qualifiers: { note: [note.trim() || 'n'] },
                };
              }),
            { maxLength: 4 }
          ),
        })
      );

    fc.assert(
      fc.property(genbankScenario, ({ name, sequence, circular, annotations }) => {
        const record: AnnotatedSequence = {
          id: name.toLowerCase(),
          name,
          sequence,
          length: sequence.length,
          circular,
          annotations,
        };
        const text = serializeGenBank(record);
        expect(detectFormat(text)).toBe('genbank');
        const reparsed = parseGenBankFull(text);

        expect(reparsed.sequence.toUpperCase()).toBe(sequence.toUpperCase());
        expect(reparsed.length).toBe(sequence.length);
        expect(reparsed.circular).toBe(circular);
        expect(reparsed.annotations).toHaveLength(annotations.length);

        for (let i = 0; i < annotations.length; i += 1) {
          const orig = annotations[i];
          const got = reparsed.annotations[i];
          expect(got.name).toBe(orig.name);
          expect(got.start).toBe(orig.start);
          expect(got.end).toBe(orig.end);
          expect(got.direction).toBe(orig.direction);
          if (orig.segments) {
            expect(got.segments).toEqual(orig.segments);
          }
          expect(got.qualifiers?.note?.[0]).toBe(orig.qualifiers!.note[0]);
        }
      })
    );
  });

  it('round-trips multi-record FASTA across arbitrary line widths and comment lines', () => {
    const fastaRecordsArb = fc.array(
      fc.record({
        name: safeToken(2, 16),
        desc: safeToken(0, 12),
        sequence: dnaArb(1, 120),
        wrapWidth: fc.integer({ min: 5, max: 80 }),
      }),
      { minLength: 1, maxLength: 5 }
    );

    fc.assert(
      fc.property(fastaRecordsArb, (records) => {
        const text = records
          .map(({ name, desc, sequence, wrapWidth }) => {
            const chunks: string[] = [];
            for (let i = 0; i < sequence.length; i += wrapWidth) {
              chunks.push(sequence.slice(i, i + wrapWidth));
            }
            const header = desc ? `>${name} ${desc}` : `>${name}`;
            return `${header}\n;comment\n${chunks.join('\n')}`;
          })
          .join('\n\n');

        expect(detectFormat(text)).toBe('fasta');
        const parsed = parseSequenceFile(text, { format: 'fasta' });
        expect(parsed).toHaveLength(records.length);
        for (let i = 0; i < records.length; i += 1) {
          expect(parsed[i].name).toBe(records[i].name);
          expect(parsed[i].sequence).toBe(records[i].sequence);
          expect(parsed[i].length).toBe(records[i].sequence.length);
        }
      })
    );
  });

  it('round-trips generated SnapGene binary packets preserving topology, features, and canonical segment order', () => {
    const snapScenario = fc
      .record({
        name: safeToken(3, 14),
        description: safeToken(3, 20),
        sequence: dnaArb(24, 96),
        circular: fc.boolean(),
        direction: fc.constantFrom(1 as const, -1 as const),
      })
      .chain(({ name, description, sequence, circular, direction }) =>
        fc
          .uniqueArray(fc.integer({ min: 1, max: sequence.length }), { minLength: 4, maxLength: 4 })
          .map((pts) => pts.sort((a, b) => a - b))
          .map(([s1, e1, s2, e2]) => ({
            name,
            description,
            sequence,
            circular,
            direction,
            segments: [
              { start: s1, end: e1 },
              { start: s2, end: e2 },
            ],
          }))
      );

    fc.assert(
      fc.property(snapScenario, ({ name, description, sequence, circular, direction, segments }) => {
        const bytes = buildSnapGeneBuffer({
          name,
          description,
          sequence,
          circular,
          features: [{ name: 'SplitCDS', type: 'CDS', direction, segments }],
        });

        expect(isSnapGeneFormat(bytes)).toBe(true);
        expect(detectFormat(bytes)).toBe('snapgene');

        const parsed = parseSnapGene(bytes, `${name}.dna`);
        expect(parsed.name).toBe(name);
        expect(parsed.description).toBe(description);
        expect(parsed.sequence).toBe(sequence);
        expect(parsed.length).toBe(sequence.length);
        expect(parsed.circular).toBe(circular);
        expect(parsed.annotations).toHaveLength(1);

        const [ann] = parsed.annotations;
        expect(ann.direction).toBe(direction);
        expect(ann.segments).toEqual(segments);
        expect(ann.start).toBe(segments[0].start);
        expect(ann.end).toBe(segments[segments.length - 1].end);

        const directAnn: Annotation = {
          name: 'SplitCDS',
          type: 'CDS',
          start: segments[0].start,
          end: segments[segments.length - 1].end,
          direction,
          segments,
        };
        expect(cdsToProteinSpliced(ann, parsed.sequence)).toBe(
          cdsToProteinSpliced(directAnn, sequence)
        );
      })
    );
  });
});
