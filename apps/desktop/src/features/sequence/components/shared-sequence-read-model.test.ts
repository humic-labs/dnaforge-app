import { describe, expect, it } from 'vitest';
import type { Genome } from '@waypoint/genome-renderer';
import type { TraceData } from '@waypoint/sequence-utils';
import { computePairwiseQueryId } from '../../alignment-manager/utils/hash';
import { buildAlignedChromatogramOptions } from '../tracks/aligned-chromatogram';
import { buildSequenceViewProjection } from '../view-state/sequence-view-projection';
import { buildSharedAlignmentProjection } from './shared-alignment-projection';
import { buildSharedSequenceReadScene } from './shared-sequence-read-model';

const trace: TraceData = {
  channels: {
    A: [0, 20, 0, 0, 0, 0],
    C: [0, 0, 0, 20, 0, 0],
    G: [0, 0, 0, 0, 20, 0],
    T: [0, 0, 0, 0, 0, 20],
  },
  peakPositions: [1, 3, 4, 5],
  baseOrder: 'GATC',
  maxValue: 20,
};

function genome(): Genome {
  return {
    name: 'ordinary.gb',
    length: 4,
    circular: false,
    sequence: 'ACGT',
    features: [
      {
        id: 7,
        type: 'gene',
        start: 2,
        end: 4,
        direction: 1,
        displayName: 'tail',
        color: 0x33aa55,
        lane: 0,
      },
    ],
  };
}

describe('shared sequence/read scene', () => {
  it('keeps a direct AB1 on its own grid with quality and stable source identity', () => {
    const scene = buildSharedSequenceReadScene({
      genome: genome(),
      documentId: 'ab1-file-17',
      directRead: { trace, sequence: 'ACGT', quality: [10, 20, 30, 40] },
    });

    expect(scene.genome.sourceIdentity).toBe('ab1-file-17');
    expect(scene.genome.sequence).toBe('ACGT');
    expect(scene.lanes).toEqual([
      expect.objectContaining({
        id: 'sanger-direct-ab1-file-17',
        kind: 'sanger',
        trace,
        sequence: 'ACGT',
        quality: [10, 20, 30, 40],
        baseToColumn: [0, 1, 2, 3],
      }),
    ]);
  });

  it('keeps consensus and both individual chromatograms in the same sample on one axis', () => {
    const sample = { id: 'clone', label: 'My sample' };
    const projection = buildSharedAlignmentProjection(
      'ACGT',
      ['f', 'r'].map((id) => ({
        id,
        label: id,
        alignedReference: 'ACGT',
        alignedQuery: 'ACGT',
        sample,
        sanger: { trace, sequence: 'ACGT', totalColumns: 4 },
      }))
    )!;
    const scene = buildSharedSequenceReadScene({
      documentId: 'doc',
      genome: genome(),
      alignmentLanes: projection.lanes,
      coordinateSpace: projection.coordinateSpace,
    });
    expect(scene.lanes.filter((lane) => lane.kind === 'sanger')).toEqual(
      ['f', 'r'].map((label) =>
        expect.objectContaining({ sample, label, trace, baseToColumn: [0, 1, 2, 3] })
      )
    );
    expect(scene.lanes[0]).toMatchObject({ sample, isConsensus: true, alignedQuery: 'ACGT' });
  });

  it('shows a packaged alignment source once and preserves independently attached files', async () => {
    const originals = ['/source/left.ab1', '/source/right.ab1', '/source/other.ab1'];
    const sessionId = 'alignment-1';
    const sample = { id: 'clone', label: 'Clone 10' };
    const laneOptions = { trace, sequence: 'ACGT', totalColumns: 4 };
    const tracks = await Promise.all(
      originals.map(async (path, i) => ({
        id: await computePairwiseQueryId(sessionId, path),
        queryPath: `/package/queries/${i}.ab1`,
        label: `Read ${i}`,
        sample: i < 2 ? sample : undefined,
        sanger: laneOptions,
        alignedReference: 'ACGT',
        alignedQuery: 'ACGT',
      }))
    );
    const projection = buildSharedAlignmentProjection('ACGT', tracks)!;
    const attachedReads = [...originals, '/other/left.ab1'].map((path) => ({
      id: path,
      label: 'Same display name',
      sourcePath: path,
      laneOptions,
    }));
    const scene = buildSharedSequenceReadScene({
      genome: genome(),
      documentId: 'doc',
      alignmentLanes: projection.lanes,
      alignmentSources: { id: sessionId, tracks },
      coordinateSpace: projection.coordinateSpace,
      attachedReads,
    });
    expect(scene.lanes.filter((lane) => lane.kind === 'sanger').map((row) => row.label)).toEqual([
      'Read 0',
      'Read 1',
      'Read 2',
      'Same display name',
    ]);
    expect(scene.lanes.at(-1)?.id).toBe('sanger-attached-/other/left.ab1');
    expect(attachedReads).toHaveLength(4);
  });

  it('retains source case when aligning against a normalized reference', () => {
    const projection = buildSharedAlignmentProjection('aCgT', [
      { id: 'r', label: 'r', alignedReference: 'AC-GT', alignedQuery: 'aTtgT' },
    ])!;
    expect(projection.coordinateSpace.gappedSequence).toBe('aC-gT');
    expect(projection.lanes[0].alignedQuery).toBe('aTtgT');
    const scene = buildSharedSequenceReadScene({
      documentId: 'mixed',
      genome: { ...genome(), sequence: 'aCgT' },
      coordinateSpace: { ...projection.coordinateSpace, gappedSequence: 'AC-GT' },
      alignmentLanes: projection.lanes,
    });
    expect(scene.genome.sequence).toBe('aC-gT');
    expect(scene.lanes[0]).toMatchObject({ alignedQuery: 'aTtgT' });
  });

  it('preserves attached read placement and circular virtual columns', () => {
    const scene = buildSharedSequenceReadScene({
      genome: { ...genome(), circular: true },
      documentId: 'reference-2',
      attachedReads: [
        {
          id: 'read-1',
          label: 'read.ab1',
          laneOptions: {
            trace,
            sequence: 'ACGT',
            quality: [40, 40, 12, 40],
            baseToColumn: [2, 3, 4, 5],
            totalColumns: 4,
            cycleLength: 4,
            mutationColumns: [5],
            deletionColumns: [4],
          },
        },
      ],
    });

    expect(scene.lanes[0]).toMatchObject({
      id: 'sanger-attached-read-1',
      baseToColumn: [2, 3, 4, 5],
      cycleLength: 4,
      mutationColumns: [5],
      deletionColumns: [4],
    });
    expect(scene.genome.length).toBe(4);
  });

  it.each([
    [[10, 20, 30]],
    [[10, 20, 30, 40, 50]],
    [[0, 10, 256, 40]],
    [[0, 10, -1, 40]],
    [[0, 10, 2.5, 40]],
    [[0, 10, Number.NaN, 40]],
    [Array<number>(4)],
  ])('rejects inconsistent quality before admitting either read lane (%j)', (quality) => {
    const input = { genome: genome(), documentId: 'read-quality' };
    expect(() =>
      buildSharedSequenceReadScene({
        ...input,
        directRead: { trace, sequence: 'ACGT', quality },
      })
    ).toThrow('Quality values do not match the called bases.');
    expect(() =>
      buildSharedSequenceReadScene({
        ...input,
        attachedReads: [
          {
            id: 'read-1',
            label: 'read.ab1',
            laneOptions: { trace, sequence: 'ACGT', quality, totalColumns: 4 },
          },
        ],
      })
    ).toThrow('Quality values do not match the called bases.');
  });

  it.each([[undefined], [[]], [[0, 19, 20, 255]]])(
    'preserves missing and valid quality without replacing Q0 (%j)',
    (quality) => {
      const scene = buildSharedSequenceReadScene({
        genome: genome(),
        documentId: 'read-quality',
        directRead: { trace, sequence: 'ACGT', quality },
      });
      expect(scene.lanes[0]).toHaveProperty('quality', quality);
    }
  );

  it('uses gapped columns for the reference, feature, query row, and attached read', () => {
    const scene = buildSharedSequenceReadScene({
      genome: genome(),
      documentId: 'reference-3',
      coordinateSpace: {
        mode: 'gapped',
        gappedSequence: 'AC-GT',
        alignedQuery: 'ACTGT',
      },
      attachedReads: [
        {
          id: 'read-2',
          label: 'read2.ab1',
          laneOptions: {
            trace,
            sequence: 'ACGT',
            baseToColumn: [0, 1, 2, 3],
            totalColumns: 4,
            mutationColumns: [2],
          },
        },
      ],
    });

    expect(scene.genome).toMatchObject({
      sequence: 'AC-GT',
      length: 5,
      circular: false,
      features: [expect.objectContaining({ start: 3, end: 5 })],
    });
    expect(scene.axis.bioToColumn(2)).toBe(3);
    expect(scene.axis.columnToBio(2)).toBeNull();
    expect(scene.lanes).toEqual([
      expect.objectContaining({ kind: 'alignment', alignedQuery: 'ACTGT' }),
      expect.objectContaining({
        kind: 'sanger',
        baseToColumn: [0, 1, 3, 4],
        mutationColumns: [3],
      }),
    ]);
  });

  it('keeps inserted calls, samples, and quality on a shared axis in both orientations', () => {
    const reference = 'AGT';
    const { laneOptions } = buildAlignedChromatogramOptions({
      referenceSequence: reference,
      readSequence: 'ACGT',
      trace,
      readQuality: [10, 20, 30, 40],
      alignedReference: 'A-GT',
      alignedQuery: 'ACGT',
    });
    const attachments = [{ id: 'trace', label: 'trace', laneOptions }];
    const forward = buildSharedSequenceReadScene({
      genome: { ...genome(), sequence: reference, length: 3, features: [] },
      documentId: 'sequence',
      attachedReads: attachments,
    });
    expect(forward.genome.sequence).toBe('A-GT');
    expect(forward.axis.columnToBio(1)).toBeNull();
    expect(forward.lanes[0]).toMatchObject({
      baseToColumn: [0, 1, 2, 3],
      sourcePeakPositions: [1, 3, 4, 5],
    });
    const reverse = buildSharedSequenceReadScene({
      genome: { ...genome(), sequence: 'ACT', length: 3, features: [] },
      documentId: 'sequence',
      attachedReads: attachments,
      viewProjection: buildSequenceViewProjection({
        sequenceLength: 3,
        circular: false,
        orientation: 'reverse-complement',
      }),
    });
    expect(reverse.genome.sequence).toBe('AC-T');
    expect(reverse.lanes[0]).toMatchObject({
      baseToColumn: [0, 1, 2, 3],
      sourceBaseIndices: [3, 2, 1, 0],
      sourcePeakPositions: [5, 4, 3, 1],
      quality: [40, 30, 20, 10],
    });
  });

  it('keeps unequal upstream ends against reference base one across attached and saved rows', () => {
    const reference = { ...genome(), length: 2, sequence: 'GT', features: [] };
    const reads = ['AGT', 'ACGT'].map((sequence) => {
      const alignedReference = '-'.repeat(sequence.length - 2) + 'GT';
      const { laneOptions } = buildAlignedChromatogramOptions({
        referenceSequence: reference.sequence,
        readSequence: sequence,
        trace: { ...trace, peakPositions: trace.peakPositions.slice(0, sequence.length) },
        alignedReference,
        alignedQuery: sequence,
      });
      return {
        id: sequence,
        label: sequence,
        alignedReference,
        alignedQuery: sequence,
        laneOptions,
      };
    });
    const input = { genome: reference, documentId: 'unequal-ends' };
    const scene = buildSharedSequenceReadScene({ ...input, attachedReads: reads });
    expect(
      scene.lanes.filter((lane) => lane.kind === 'sanger').map((lane) => lane.baseToColumn)
    ).toEqual([
      [1, 2, 3],
      [0, 1, 2, 3],
    ]);
    const projection = buildSharedAlignmentProjection(reference.sequence, reads)!;
    expect(projection.lanes.map((lane) => lane.alignedQuery)).toEqual(['-AGT', 'ACGT']);
    expect(projection.projectTrackColumn('AGT', 0)).toBe(1);
    const saved = buildSharedAlignmentProjection(reference.sequence, reads.slice(0, 1))!;
    const combined = buildSharedSequenceReadScene({
      ...input,
      coordinateSpace: saved.coordinateSpace,
      alignmentLanes: saved.lanes,
      attachedReads: reads.slice(1),
    });
    expect(combined.lanes[0]).toMatchObject({ alignedQuery: '-AGT' });
    expect(combined.inputColumnToDisplayColumn?.(0)).toBe(1);
  });

  it('preserves peak order over an origin crossing in a saved circular alignment', () => {
    const reference = 'ACGT';
    const { laneOptions } = buildAlignedChromatogramOptions({
      referenceSequence: reference,
      readSequence: 'TACG',
      trace,
      readQuality: [10, 20, 30, 40],
      referenceOffset: 3,
      alignedReference: 'T-AC',
      alignedQuery: 'TACG',
    });
    const projection = buildSharedAlignmentProjection(reference, [
      {
        id: 'q',
        label: 'q',
        referenceOffset: 3,
        alignedReference: 'T-AC',
        alignedQuery: 'TACG',
        sanger: { ...laneOptions, cycleLength: 4 },
      },
    ])!;
    const scene = buildSharedSequenceReadScene({
      genome: { ...genome(), circular: true },
      documentId: 'r',
      coordinateSpace: projection.coordinateSpace,
      alignmentLanes: projection.lanes,
    });
    expect(scene.genome.sequence).toBe('-ACGT');
    expect(scene.axis.columnToBio(0)).toBeNull();
    expect(projection.projectTrackColumn('q', 1)).toBe(0);
    expect(scene.lanes[1]).toMatchObject({
      kind: 'sanger',
      sequence: 'TACG',
      baseToColumn: [4, 5, 6, 7],
      cycleLength: 5,
      sourceBaseIndices: [0, 1, 2, 3],
    });
  });

  it('keeps an existing alignment insertion selectable after an earlier bridge insertion expands the axis', () => {
    const { laneOptions } = buildAlignedChromatogramOptions({
      referenceSequence: 'ACGT',
      readSequence: 'ACGT',
      alignedReference: '-ACGT',
      alignedQuery: 'ACG-T',
      trace,
    });
    const scene = buildSharedSequenceReadScene({
      genome: genome(),
      documentId: 'r',
      coordinateSpace: { mode: 'gapped', gappedSequence: 'AC-GT', alignedQuery: 'ACTGT' },
      attachedReads: [{ id: 'bridge', label: 'bridge', laneOptions }],
    });
    expect(scene.genome.sequence).toBe('-AC-GT');
    expect(scene.coordinateSpace?.alignedQuery).toBe('-ACTGT');
    expect(scene.inputColumnToDisplayColumn?.(2)).toBe(3);
    expect(scene.lanes[1]).toMatchObject({ baseToColumn: [0, 1, 2, 5], deletionColumns: [4] });
  });

  it('rejects an alignment from another reference instead of painting shifted data', () => {
    expect(() =>
      buildSharedSequenceReadScene({
        genome: genome(),
        documentId: 'reference-4',
        coordinateSpace: {
          mode: 'gapped',
          gappedSequence: 'AT-GT',
          alignedQuery: 'ATCGT',
        },
      })
    ).toThrow(/reference/i);
  });

  it('projects all native exon geometry onto the same existing gapped axis', () => {
    const scene = buildSharedSequenceReadScene({
      genome: {
        ...genome(),
        features: [
          {
            ...genome().features![0],
            start: 0,
            end: 4,
            segments: [
              { start: 1, end: 2 },
              { start: 3, end: 4 },
            ],
            exons: [
              { start: 1, end: 2 },
              { start: 3, end: 4 },
            ],
            cds: [
              { start: 2, end: 2 },
              { start: 3, end: 4 },
            ],
          },
        ],
      },
      documentId: 'spliced-reference',
      coordinateSpace: { mode: 'gapped', gappedSequence: 'AC-GT', alignedQuery: 'ACTGT' },
    });
    expect(scene.genome.features![0]).toMatchObject({
      start: 0,
      end: 5,
      segments: [
        { start: 1, end: 2 },
        { start: 4, end: 5 },
      ],
      exons: [
        { start: 1, end: 2 },
        { start: 4, end: 5 },
      ],
      cds: [
        { start: 2, end: 2 },
        { start: 4, end: 5 },
      ],
    });
  });
});
