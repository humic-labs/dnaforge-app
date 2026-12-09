import { describe, it, expect } from 'vitest';
import { sequenceDisplayName } from '@waypoint/sequence-utils/sequence-file-types';
import {
  alignmentFrame,
  bindTrackSource,
  parseTrackStack,
  referenceFrame,
  type TrackStack,
} from '@waypoint/genome-data';
import observations from '../../../../../test-fixtures/alignments/sanger-frameshifts/observations.json';
import manifest from '../../../../../test-fixtures/alignments/sanger-frameshifts/manifest.json';
import type { VerificationSession } from '../alignment-manager/types';
import { sequenceAlignmentRevision } from './sequence-track-membership';
import { comparisonSamples, comparisonStack } from './sample-comparison';
import { buildSharedAlignmentProjection } from './components/shared-alignment-projection';
import {
  bindSequenceReadScene,
  buildSharedSequenceReadScene,
  type SharedAlignmentLane,
} from './components/shared-sequence-read-model';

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
const inputs = session.tracks.map((track) => ({ ...track, ...track.alignment }));
const motif = 'TGACGATGGACCCCTCATTGCACCA';

function atJunction(lane: SharedAlignmentLane, length: number) {
  const anchor = lane.alignedReference.indexOf(motif);
  expect(anchor).toBeGreaterThanOrEqual(0);
  const column = anchor + motif.length;
  return [
    lane.alignedReference.slice(column, column + length),
    lane.alignedQuery.slice(column, column + length),
  ];
}

describe('sample comparison against original pairwise alignments', () => {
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
  it('derives every layout from the same saved group membership without changing it', () => {
    const before = structuredClone(stack);
    const groups = comparisonSamples(stack, original, inputs);
    expect(comparisonSamples(stack, alignmentFrame('ref', 'obsolete'), inputs).size).toBe(0);
    const focus = alignmentFrame('ref', 'deletion-only');
    const sourceIds = new Set(inputs.filter((t) => t.sample?.id === 'deletion').map((t) => t.id));
    const presented = (variant: 'names' | 'solo' | 'consensus') => {
      const result = comparisonStack(
        stack,
        groups,
        original,
        focus,
        'deletion',
        sourceIds,
        variant
      );
      expect(() => parseTrackStack(result.stack)).not.toThrow();
      expect(result.stack.find((t) => t.id === 'AB1041.ab1')).toMatchObject({
        visible: false,
        binding: { frame: focus },
      });
      expect(result.stack.some((t) => t.id === 'AB1065.ab1' || t.id === 'external')).toBe(false);
      return result;
    };
    expect(presented('solo').stack.map((t) => t.id)).toEqual([
      'ref',
      'deletion',
      'deletion-consensus',
      'AB1041.ab1',
    ]);
    expect(presented('names').stack.find((t) => t.id === 'insertion-consensus')).toMatchObject({
      visible: false,
    });
    expect(presented('consensus').contextConsensusIds).toEqual(new Set(['insertion-consensus']));
    expect(presented('consensus').stack.find((t) => t.id === 'insertion-consensus')).toMatchObject({
      visible: true,
      binding: { frame: focus },
    });
    expect(stack).toEqual(before);
  });
  it('keeps the same rendered reference and biological center when other consensus rows appear', () => {
    const focused = inputs.filter((input) => input.sample?.id === 'deletion');
    const groups = comparisonSamples(stack, original, inputs);
    const sourceIds = new Set(focused.map((row) => row.id));
    const frame = alignmentFrame('ref', 'deletion-only');
    const genome = {
      name: 'amer1',
      sequence: reference,
      length: reference.length,
      circular: false,
      features: [],
    };
    const sceneFor = (variant: 'names' | 'consensus') => {
      const model = buildSharedAlignmentProjection(
        reference,
        variant === 'names' ? focused : inputs,
        undefined,
        undefined,
        'deletion'
      )!;
      const scene = buildSharedSequenceReadScene({
        genome,
        documentId: 'ref',
        coordinateSpace: model.coordinateSpace,
        alignmentLanes: model.lanes,
      });
      const rows = comparisonStack(stack, groups, original, frame, 'deletion', sourceIds, variant);
      return bindSequenceReadScene(scene, 'ref')(rows.stack);
    };
    const names = sceneFor('names');
    const consensus = sceneFor('consensus');
    expect(consensus.genome.sequence).toBe(reference);
    expect(consensus.axis.length).toBe(names.axis.length);
    expect(consensus.genome.sequence).toBe(names.genome.sequence);
    const bio = reference.indexOf(motif) + motif.length + 7;
    expect(consensus.axis.bioToColumn(bio)).toBe(names.axis.bioToColumn(bio));
    expect(names.lanes.some((lane) => lane.id === 'insertion-consensus')).toBe(false);
    const rendered = consensus.lanes.filter(
      (lane): lane is SharedAlignmentLane => lane.kind === 'alignment' && !!lane.isConsensus
    );
    expect(rendered.map((lane) => lane.id)).toEqual(['insertion-consensus', 'deletion-consensus']);
    for (const lane of rendered) expect(lane.alignedReference).toBe(reference);
    expect(atJunction(rendered[0], 8)).toEqual(['ACCTCACA', 'ACCTCACA']);
    expect(atJunction(rendered[1], 8)).toEqual(['ACCTCACA', '-------A']);
  });
  it('clips only foreign insertions, keeping aligned bases and coverage on the focused reference', () => {
    const view = buildSharedAlignmentProjection(
      reference,
      inputs,
      'AB1065.ab1',
      undefined,
      'deletion'
    )!;
    const focus = view.lanes.find((l) => l.isConsensus && l.sample?.id === 'deletion')!;
    const context = view.lanes.find((l) => l.isConsensus && l.sample?.id === 'insertion')!;
    expect(view.selectedTrackId).toBe('AB1041.ab1');
    expect(view.projectTrackColumn('AB1065.ab1', 0)).toBeNull();
    expect(view.lanes.filter((l) => l.sample?.id === 'insertion')).toEqual([context]);
    expect(atJunction(focus, 8)).toEqual(['ACCTCACA', '-------A']);
    expect(atJunction(context, 8)).toEqual(['ACCTCACA', 'ACCTCACA']);
    const firstDeletedColumn = focus.alignedReference.indexOf(motif) + motif.length;
    expect(
      focus.coveredColumns?.some(
        ({ start, end }) => start <= firstDeletedColumn && end >= firstDeletedColumn + 7
      )
    ).toBe(true);
    const insertionView = buildSharedAlignmentProjection(
      reference,
      inputs,
      undefined,
      undefined,
      'insertion'
    )!;
    const inserted = insertionView.lanes.find(
      (l) => l.isConsensus && l.sample?.id === 'insertion'
    )!;
    expect(atJunction(inserted, 9)).toEqual(['ACCTCAC-A', 'ACCTCACAA']);
    const uncovered = buildSharedAlignmentProjection(
      reference,
      inputs.map((t) => ({
        ...t,
        referenceOffset: 5,
        alignedReference: t.alignedReference.slice(5),
        alignedQuery: t.alignedQuery.slice(5),
      })),
      undefined,
      undefined,
      'deletion'
    )!;
    const other = uncovered.lanes.find((l) => l.isConsensus && l.sample?.id === 'insertion')!;
    expect(other.coveredColumns?.every(({ start }) => start >= 5)).toBe(true);
  });
  it('retains an insertion supported by a hidden read when measured clone members disagree', () => {
    const discordant = inputs.map((t) => ({
      ...t,
      sample: {
        id: ['AB1041.ab1', 'AB1065.ab1'].includes(t.id) ? 'discordant' : 'other',
        label: 'Comparison',
      },
    }));
    const view = buildSharedAlignmentProjection(
      reference,
      discordant,
      undefined,
      new Set(['AB1041.ab1']),
      'discordant'
    )!;
    const focus = view.lanes.find((l) => l.isConsensus && l.sample?.id === 'discordant')!;
    const other = view.lanes.find((l) => l.isConsensus && l.sample?.id === 'other')!;
    const slot = focus.alignedReference.indexOf(motif) + motif.length + 7;
    expect(focus.alignedReference[slot]).toBe('-');
    expect(focus.alignedQuery[slot]).toBe('N');
    expect(focus.uncertainLengthColumns?.has(slot)).toBe(true);
    expect(other.uncertainLengthColumns?.has(slot)).toBe(true);
    expect(view.lanes.some((l) => l.id === 'alignment-query-AB1065.ab1')).toBe(false);
  });
});
