import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { convertPlasmid } from '@waypoint/plasmid-viewer';
import {
  decodeSequenceDocument,
  reverseComplement,
  type Ab1Metadata,
} from '@waypoint/sequence-utils';
import manifest from '../../../../../../test-fixtures/alignments/sanger-coi-substitutions/manifest.json';
import { annotatedSequenceToParsedPlasmid } from '../adapters';
import { projectSampleAnnotations } from './sample-annotation-projection';
import { savedAlignmentCds } from './saved-alignment-cds';
import { buildSharedAlignmentProjection } from './shared-alignment-projection';
import { buildSharedSequenceAxis } from './shared-sequence-read-model';

const directory = resolve(
  __dirname,
  '../../../../../../test-fixtures/alignments/sanger-coi-substitutions'
);
const rawDirectory = process.env.SANGER_COI_AB1_DIR;
const { reference, reads, window } = manifest;
const source = readFileSync(join(directory, reference.file));
const dna = decodeSequenceDocument(source.toString('utf8'), { filename: reference.file }).sequence;
const genome = convertPlasmid(annotatedSequenceToParsedPlasmid(dna));
const alignedReference = dna.sequence
  .slice(window.referenceStart1 - 1, window.referenceEnd1)
  .toUpperCase();
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('Drosophila COI paired Sanger observations', () => {
  it('distinguishes adjacent synonymous and missense differences on both reads and their consensus', () => {
    expect(sha256(source)).toBe(reference.sha256);
    const feature = genome.features!.find((item) => item.type === 'CDS')!;
    expect(feature.qualifiers?.transl_table).toBe('5');
    const tracks = reads.map((read) => ({
      id: read.file,
      label: read.file,
      sample: { id: manifest.sample, label: manifest.sample },
      referenceOffset: window.referenceStart1 - 1,
      alignedReference,
      alignedQuery: window.orientedCalls,
    }));
    const projection = buildSharedAlignmentProjection(dna.sequence, tracks)!;
    expect(projection.lanes).toHaveLength(3);
    expect(projection.lanes.filter((lane) => lane.isConsensus)).toHaveLength(1);
    const axis = buildSharedSequenceAxis(dna.sequence, projection.coordinateSpace);
    for (const lane of projection.lanes) {
      const codons = savedAlignmentCds(genome, axis, lane).get(feature.id)!.codons;
      expect(
        codons.find((c) => c.residueIndex === 110),
        lane.id
      ).toMatchObject({
        startBp: 327,
        endBp: 330,
        codon: 'TCT',
        aa: 'S',
        mutation: { kind: 'synonymous', queryCodon: 'TCC', queryAa: 'S', frameShifted: false },
      });
      expect(
        codons.find((c) => c.residueIndex === 111),
        lane.id
      ).toMatchObject({
        startBp: 330,
        endBp: 333,
        codon: 'TCA',
        aa: 'S',
        mutation: { kind: 'substitution', queryCodon: 'GCT', queryAa: 'A', frameShifted: false },
      });
    }
  });
  const feature = genome.features!.find((item) => item.type === 'CDS')!;
  const tracks = reads.map((read) => ({
    id: read.file,
    label: read.file,
    sample: { id: manifest.sample, label: manifest.sample },
    referenceOffset: 0,
    alignedReference: dna.sequence.slice(0, read.alignedQuery.length),
    alignedQuery: read.alignedQuery,
  }));

  it('translates the reverse trace alone through both substitutions from the annotated CDS start', () => {
    const reverse = reads.findIndex((read) => read.strand === 'reverse');
    const projection = buildSharedAlignmentProjection(dna.sequence, [tracks[reverse]])!;
    const axis = buildSharedSequenceAxis(dna.sequence, projection.coordinateSpace);
    expect(projection.lanes).toHaveLength(1);
    const result = projectSampleAnnotations(genome, axis, projection.lanes[0]).find(
      (row) => row.feature.id === feature.id
    )!;
    expect(result.codons.find((c) => c.residueIndex === 110)).toMatchObject({
      startBp: 327,
      endBp: 330,
      codon: 'TCC',
      aa: 'S',
      renderLetter: true,
      mutation: {
        kind: 'synonymous',
        referenceCodons: [{ codon: 'TCT', aa: 'S', residueIndex: 110 }],
        frameShifted: false,
      },
    });
    expect(result.codons.find((c) => c.residueIndex === 111)).toMatchObject({
      startBp: 330,
      endBp: 333,
      codon: 'GCT',
      aa: 'A',
      renderLetter: true,
      mutation: {
        kind: 'substitution',
        referenceCodons: [{ codon: 'TCA', aa: 'S', residueIndex: 111 }],
        frameShifted: false,
      },
    });
  });

  it('ends the paired sample translation at the upstream base-or-gap disagreement', () => {
    const projection = buildSharedAlignmentProjection(dna.sequence, tracks)!;
    const axis = buildSharedSequenceAxis(dna.sequence, projection.coordinateSpace);
    const consensus = projection.lanes.find((lane) => lane.isConsensus)!;
    expect(consensus.uncertainLengthColumns?.has(axis.bioToColumn(9)!)).toBe(true);
    const result = projectSampleAnnotations(genome, axis, consensus).find(
      (row) => row.feature.id === feature.id
    )!;
    expect(result.codons.map((c) => c.residueIndex)).toEqual([1, 2, 3]);
  });
  for (const read of reads) {
    it.runIf(rawDirectory)('recovers calls, quality and signal from ' + read.file, () => {
      const bytes = readFileSync(join(rawDirectory!, read.file));
      expect(sha256(bytes)).toBe(read.sha256);
      const parsed = decodeSequenceDocument(Uint8Array.from(bytes), {
        filename: read.file,
      }).sequence;
      const oriented =
        read.strand === 'forward'
          ? parsed.sequence.toUpperCase()
          : reverseComplement(parsed.sequence).toUpperCase();
      const actualCalls = read.alignedQuery.replaceAll('-', '');
      const alignedStart = read.orientedAlignmentStart1 - 1;
      expect(oriented.slice(alignedStart, alignedStart + actualCalls.length)).toBe(actualCalls);
      const offset = read.orientedWindowStart1 - 1;
      expect(oriented.slice(offset, offset + alignedReference.length)).toBe(window.orientedCalls);
      const trace = (parsed.metadata as Ab1Metadata).trace!;
      const codonOffset = offset + manifest.codonEvidenceStart1 - window.referenceStart1;
      expect(oriented.slice(codonOffset, codonOffset + 6)).toBe('TCCGCT');
      for (const [i, phred] of read.codonEvidencePhred.entries()) {
        const rawIndex =
          read.strand === 'forward'
            ? codonOffset + i
            : parsed.sequence.length - 1 - codonOffset - i;
        expect(parsed.quality![rawIndex]).toBe(phred);
        const peak = trace.peakPositions[rawIndex];
        const strongest = Object.entries(trace.channels).sort(
          ([, a], [, b]) => b[peak] - a[peak]
        )[0][0];
        expect(strongest).toBe(parsed.sequence[rawIndex].toUpperCase());
      }
    });
  }
});
