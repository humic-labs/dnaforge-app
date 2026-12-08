import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { convertPlasmid } from '@waypoint/plasmid-viewer';
import {
  decodeSequenceDocument,
  reverseComplement,
  type Ab1Metadata,
} from '@waypoint/sequence-utils';
import manifest from '../../../../../../test-fixtures/alignments/sanger-frameshifts/manifest.json';
import observations from '../../../../../../test-fixtures/alignments/sanger-frameshifts/observations.json';
import { annotatedSequenceToParsedPlasmid } from '../adapters';
import { referenceEvidenceLane, savedAlignmentCds } from './saved-alignment-cds';
import { buildSharedAlignmentProjection } from './shared-alignment-projection';
import { alignedTraceColumns, buildSharedSequenceAxis } from './shared-sequence-read-model';

const fixtures = resolve(
  __dirname,
  '../../../../../../test-fixtures/alignments/sanger-frameshifts'
);
const reference = readFileSync(resolve(fixtures, manifest.reference.file));
const document = decodeSequenceDocument(reference.toString('utf8'), {
  filename: manifest.reference.file,
});
const genome = convertPlasmid(annotatedSequenceToParsedPlasmid(document.sequence));
const sequence = document.sequence.sequence.toUpperCase();
const rawDirectory = process.env.SANGER_FRAMESHIFT_AB1_DIR;

function observation(file: string) {
  const read = observations.reads.find((row) => row.file === file);
  if (!read) throw new Error('Missing alignment excerpt for ' + file);
  return read;
}

describe('published zebrafish amer1 Sanger frameshifts', () => {
  it('projects every measured peak and indel into the same cell as its aligned base', () => {
    const reads = observations.reads;
    const projection = buildSharedAlignmentProjection(
      sequence,
      reads.map((read) => ({
        ...read,
        id: read.file,
        label: read.file,
        referenceOffset: observations.referenceStart1 - 1,
      }))
    )!;
    for (const read of reads) {
      const lane = projection.lanes.find((l) => l.id === 'alignment-query-' + read.file)!;
      const positions = alignedTraceColumns(lane, read.alignedQuery.replaceAll('-', ''));
      const peaks: number[] = [],
        insertions: number[] = [],
        deletions: number[] = [];
      const firstAnchor = Array.from(read.alignedQuery).findIndex(
        (q, i) => q !== '-' && read.alignedReference[i] !== '-'
      );
      let lastAnchor = read.alignedQuery.length - 1;
      while (read.alignedQuery[lastAnchor] === '-' || read.alignedReference[lastAnchor] === '-')
        lastAnchor--;
      for (let local = 0; local < read.alignedQuery.length; local++) {
        const col = projection.projectTrackColumn(read.file, local)!;
        const ref = read.alignedReference[local],
          call = read.alignedQuery[local];
        expect(lane.alignedQuery[col]).toBe(call);
        expect(lane.alignedReference[col]).toBe(ref);
        if (call !== '-') peaks.push(col);
        if (local <= firstAnchor || local >= lastAnchor) continue;
        if (ref === '-' && call !== '-') insertions.push(col);
        if (ref !== '-' && call === '-') deletions.push(col);
      }
      expect(positions.baseToColumn).toEqual(peaks);
      expect(positions.insertionColumns).toEqual(insertions);
      expect(positions.deletionColumns).toEqual(deletions);
      const junction = lane.alignedReference.indexOf('TGACGATGGACCCCTCATTGCACCAACCTCAC-');
      expect(junction).toBeGreaterThanOrEqual(0);
      const sharedInsertion = junction + 'TGACGATGGACCCCTCATTGCACCAACCTCAC'.length;
      const deletesSeven = read.file === 'AB1041.ab1' || read.file === 'AB1046.ab1';
      expect(positions.paddingColumns.includes(sharedInsertion)).toBe(deletesSeven);
      expect(positions.deletionColumns.includes(sharedInsertion)).toBe(false);
      expect(lane.alignedQuery[sharedInsertion]).toBe(deletesSeven ? '-' : 'A');
    }
  });
  it('uses the original reverse-strand GenBank coding feature and every measured trace', () => {
    expect(createHash('sha256').update(reference).digest('hex')).toBe(manifest.reference.sha256);
    expect(sequence).toHaveLength(manifest.reference.end1 - manifest.reference.start1 + 1);
    expect(genome.features).toContainEqual(
      expect.objectContaining({ displayName: 'amer1', direction: 'reverse' })
    );
    expect(observations.reads.map((r) => r.file).sort()).toEqual(
      manifest.cases.flatMap((c) => c.reads.map((r) => r.file)).sort()
    );
  });

  for (const { id, reads, expected, firstStop } of manifest.cases) {
    it('marks the covered reverse CDS for the ' + id, () => {
      expect(reads).toHaveLength(2);
      const tracks = reads.map(({ file }) => {
        const { alignedReference, alignedQuery } = observation(file);
        expect(alignedReference.replaceAll('-', '')).toBe(
          sequence.slice(observations.referenceStart1 - 1, observations.referenceEnd1)
        );
        const junction = [...alignedReference].flatMap((base, i) => (base === '-' ? [] : [i]));
        const start = junction[expected.referenceStart1 - observations.referenceStart1];
        const end = junction[expected.referenceEnd1 - observations.referenceStart1] + 1;
        const inserted = [...alignedQuery.slice(start, end)]
          .filter((_, i) => alignedReference[start + i] === '-')
          .join('');
        const deleted = [...alignedReference.slice(start, end)]
          .filter((_, i) => alignedQuery[start + i] === '-')
          .join('');
        expect(inserted).toBe(expected.insertedBases);
        expect(deleted).toBe(expected.deletedBases);
        return {
          id: file,
          label: file,
          sample: { id, label: id },
          alignedReference,
          alignedQuery,
          referenceOffset: observations.referenceStart1 - 1,
        };
      });
      const projection = buildSharedAlignmentProjection(sequence, tracks)!;
      const readLanes = projection.lanes.filter((lane) => !lane.isConsensus);
      expect(readLanes.map((lane) => lane.label).sort()).toEqual(reads.map((r) => r.file).sort());
      const consensus = referenceEvidenceLane(projection.lanes, readLanes[1].id);
      expect(consensus?.isConsensus).toBe(true);
      expect(projection.lanes).toHaveLength(3);
      const axis = buildSharedSequenceAxis(sequence, projection.coordinateSpace);
      for (const lane of projection.lanes) {
        const coding = savedAlignmentCds(genome, axis, lane);
        const codons = [...coding.values()].flatMap((feature) => feature.codons);
        const marked = codons.filter((codon) => codon.mutation?.kind === 'frameshifted');
        const residues = [...new Set(marked.map((codon) => codon.residueIndex))].sort(
          (a, b) => a! - b!
        );
        expect(
          residues.filter((i) => i! <= 68),
          lane.id
        ).toEqual(Array.from({ length: 62 }, (_, i) => i + 7));
        if (lane.isConsensus) {
          expect(codons.find((c) => c.residueIndex === 69)?.mutation).toMatchObject({
            kind: 'unknown',
            frameUncertainFromResidue: 69,
            frameUncertaintyReason: 'base-or-gap',
          });
        }
        const junction = marked.find((codon) => codon.residueIndex === 7)!.mutation!;
        expect(junction.codingIndels).toEqual([
          {
            delta: expected.lengthDelta,
            referenceStart: expected.referenceStart1,
            referenceEnd: expected.referenceEnd1,
          },
        ]);
        expect(junction.referenceCodons).toEqual([{ residueIndex: 7, codon: 'TGT', aa: 'C' }]);
      }
    });

    for (const read of reads) {
      it.runIf(rawDirectory)(
        'recovers the aligned calls and peak evidence from ' + read.file,
        () => {
          const bytes = readFileSync(resolve(rawDirectory!, read.file));
          expect(createHash('sha256').update(bytes).digest('hex')).toBe(read.sha256);
          const parsed = decodeSequenceDocument(Uint8Array.from(bytes), {
            filename: read.file,
          }).sequence;
          expect(parsed.sequence).toHaveLength(read.rawCallCount);
          expect(parsed.sequence.toUpperCase()).toBe(observation(read.file).instrumentBaseCalls);
          const oriented =
            read.strand === 'reverse' ? reverseComplement(parsed.sequence) : parsed.sequence;
          const { alignedQuery, orientedCallStart1 } = observation(read.file);
          const calls = alignedQuery.replaceAll('-', '');
          expect(
            oriented
              .toUpperCase()
              .slice(orientedCallStart1 - 1, orientedCallStart1 - 1 + calls.length)
          ).toBe(calls);
          const { trace } = parsed.metadata as Ab1Metadata;
          expect(trace!.peakPositions).toHaveLength(read.rawCallCount);
          const start = read.rawQualityWindowStart1 - 1;
          const end = read.rawQualityWindowEnd1;
          expect(Math.min(...parsed.quality!.slice(start, end))).toBe(read.minimumFlankQuality);
          const stopIndices = read.stopRawCallIndices1.map((index) => index - 1);
          const rawStop = stopIndices.map((index) => parsed.sequence[index]).join('');
          const codingStop =
            read.strand === 'reverse'
              ? rawStop
              : reverseComplement([...rawStop].reverse().join(''));
          expect(codingStop.toUpperCase()).toBe(firstStop.codon);
          expect(
            Math.min(...stopIndices.map((index) => parsed.quality![index]))
          ).toBeGreaterThanOrEqual(30);
          const junctionIndices = Array.from(
            { length: end - start },
            (_, offset) => start + offset
          );
          for (const i of new Set([...junctionIndices, ...stopIndices])) {
            const peak = trace!.peakPositions[i];
            const strongest = Object.entries(trace!.channels).sort(
              ([, a], [, b]) => b[peak] - a[peak]
            )[0][0];
            expect(strongest).toBe(parsed.sequence[i].toUpperCase());
          }
        }
      );
    }
  }
});
