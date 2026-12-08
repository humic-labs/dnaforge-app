import { describe, it, expect } from 'vitest';
import { sequenceDisplayName } from '@waypoint/sequence-utils/sequence-file-types';
import {
  alignmentFrame,
  bindTrackSource,
  referenceFrame,
  type TrackStack,
} from '@waypoint/genome-data';
import observations from '../../../../../test-fixtures/alignments/sanger-frameshifts/observations.json';
import manifest from '../../../../../test-fixtures/alignments/sanger-frameshifts/manifest.json';
import type { VerificationSession } from '../alignment-manager/types';
import { sequenceAlignmentRevision } from './sequence-track-membership';
import { createSampleComparison } from './sample-comparison';

describe('sample comparison against original pairwise alignments', () => {
  it('removes the insertion exclusive to the other sample and preserves saved membership', () => {
    const session: VerificationSession = {
      id: 'amer1',
      name: 'amer1',
      mode: 'multi-per-clone',
      createdAt: '2026-01-01',
      tracks: manifest.cases.flatMap((group) =>
        group.reads.map(({ file }) => {
          const observation = observations.reads.find((r) => r.file === file)!;
          return {
            id: file,
            label: file,
            queryPath: file,
            mutations: [],
            status: 'pass' as const,
            alignedAt: '2026-01-01',
            alignment: {
              alignedReference: observation.alignedReference,
              alignedQuery: observation.alignedQuery,
              referenceOffset: 0,
              identity: 1,
              algorithm: 'pairwise',
              coverageStart: 0,
              coverageEnd: observation.alignedReference.length,
            },
            sample: { id: group.id, label: group.id },
          };
        })
      ),
    };
    const reference = observations.reads[0].alignedReference.replaceAll('-', '');
    const original = alignmentFrame('ref', sequenceAlignmentRevision('ref', session));
    const stack: TrackStack = [
      {
        kind: 'reference',
        id: 'ref',
        sourceId: 'ref',
        label: sequenceDisplayName('amer1'),
        visible: true,
        binding: bindTrackSource('reference-sequence', referenceFrame('ref')),
      },
      ...manifest.cases.flatMap(
        (group): TrackStack => [
          {
            kind: 'group',
            groupType: 'sample',
            id: group.id,
            label: group.id,
            visible: true,
            consensusTrackId: group.id + '-consensus',
          },
          {
            kind: 'consensus',
            sourceId: group.id,
            id: group.id + '-consensus',
            groupId: group.id,
            label: group.id,
            visible: true,
            binding: bindTrackSource('sample-consensus', original),
          },
          ...group.reads.slice(0, 1).map((r) => ({
            kind: 'sanger' as const,
            projection: 'alignment-columns' as const,
            sourceId: r.file,
            id: r.file,
            groupId: group.id,
            label: r.file,
            visible: false,
            binding: bindTrackSource('sanger-trace', original),
          })),
        ]
      ),
      {
        kind: 'annotation',
        featureType: 'CDS',
        id: 'external',
        sourceId: 'external',
        label: 'External',
        visible: true,
        binding: bindTrackSource('features', referenceFrame('ref')),
      },
    ];
    const before = structuredClone(stack);
    const inputs = session.tracks.map((track) => ({ ...track, ...track.alignment }));
    const comparison = createSampleComparison(reference, stack, original, inputs)!;
    const motif = 'TGACGATGGACCCCTCATTGCACCA';
    const deletion = comparison.getPreview('deletion')!;
    const insertion = comparison.getPreview('insertion')!;
    function afterMotif(sample: typeof deletion, length: number) {
      const start = sample.reference.indexOf(motif);
      expect(start).toBeGreaterThanOrEqual(0);
      const end = start + motif.length;
      return [sample.reference.slice(end, end + length), sample.consensus.slice(end, end + length)];
    }
    expect(afterMotif(deletion, 8)).toEqual(['ACCTCACA', '-------A']);
    expect(afterMotif(insertion, 9)).toEqual(['ACCTCAC-A', 'ACCTCACAA']);
    const firstDeletedColumn = deletion.reference.indexOf(motif) + motif.length;
    expect(
      deletion.coveredColumns.some(
        ({ start, end }) => start <= firstDeletedColumn && end >= firstDeletedColumn + 7
      )
    ).toBe(true);
    expect(deletion.label).toBe('deletion');
    expect(comparison.getPreview('deletion')).toBe(deletion);
    expect(comparison.getPreview('external')).toBeUndefined();
    expect(comparison.getPreview('AB1041.ab1')).toBeUndefined();
    expect(
      createSampleComparison(reference, stack, alignmentFrame('ref', 'obsolete'), inputs)
    ).toBeUndefined();
    expect(stack).toEqual(before);
  });
});
