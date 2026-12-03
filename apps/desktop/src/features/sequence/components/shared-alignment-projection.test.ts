import { describe, expect, it } from 'vitest';
import { buildSharedAlignmentProjection } from './shared-alignment-projection';

describe('shared alignment projection', () => {
  it('aligns rows with different insertions on one reference and preserves column navigation', () => {
    const projection = buildSharedAlignmentProjection(
      'ACGT',
      [
        { id: 'one', label: 'first', alignedReference: 'AC-GT', alignedQuery: 'ACTGT' },
        { id: 'two', label: 'second', alignedReference: 'A--CGT', alignedQuery: 'ATT-GT' },
      ],
      'two'
    );
    expect(projection?.coordinateSpace).toEqual({
      mode: 'gapped',
      gappedSequence: 'A--C-GT',
      alignedQuery: 'ATT--GT',
    });
    expect(projection?.lanes.map((lane) => [lane.label, lane.alignedQuery])).toEqual([
      ['first', 'A--CTGT'],
      ['second', 'ATT--GT'],
    ]);
    expect(projection?.projectTrackColumn('one', 2)).toBe(4);
    expect(projection?.projectTrackColumn('two', 2)).toBe(2);
    expect(projection?.projectTrackColumn('two', 3)).toBe(3);
    expect(
      buildSharedAlignmentProjection(
        'ACGT',
        [{ id: 'one', label: 'first', alignedReference: 'AC-GT', alignedQuery: 'ACTGT' }],
        'hidden'
      )?.selectedTrackId
    ).toBe('one');
  });

  it('supports leading and trailing insertions without changing biological bases', () => {
    const projection = buildSharedAlignmentProjection('AC', [
      { id: 'a', label: 'a', alignedReference: '-AC', alignedQuery: 'TAC' },
      { id: 'b', label: 'b', alignedReference: 'AC--', alignedQuery: 'ACGG' },
    ]);
    expect(projection?.coordinateSpace.gappedSequence).toBe('-AC--');
    expect(projection?.lanes.map((lane) => lane.alignedQuery)).toEqual(['TAC--', '-ACGG']);
    expect(projection?.projectTrackColumn('a', 0)).toBe(0);
    expect(projection?.projectTrackColumn('b', 2)).toBe(3);
  });

  it('rejects rows that do not belong to the open reference', () => {
    expect(
      buildSharedAlignmentProjection('AC', [
        { id: 'wrong', label: 'wrong', alignedReference: 'AG', alignedQuery: 'AG' },
      ])
    ).toBeNull();
  });
});

describe('sample consensus', () => {
  const sample = { id: '10', label: 'Clone 10' };
  const reads = [
    { id: 'forward', label: 'forward', alignedReference: 'AC-GT', alignedQuery: 'AcTgT', sample },
    { id: 'other', label: 'other', alignedReference: 'ACGT', alignedQuery: 'CCCC' },
    { id: 'reverse', label: 'reverse', alignedReference: 'AC-GT', alignedQuery: '-T-GT', sample },
  ];

  it('groups by sample, preserving the member sequences and insertion columns', () => {
    const projection = buildSharedAlignmentProjection('ACGT', reads, 'other')!;
    expect(projection.lanes.map((row) => [row.label, row.alignedQuery])).toEqual([
      ['Consensus', 'AYNGT'],
      ['forward', 'AcTgT'],
      ['reverse', '-T-GT'],
      ['other', 'CC-CC'],
    ]);
    expect(projection.lanes[0]).toMatchObject({ sample, isConsensus: true });
    expect(projection.coordinateSpace.alignedQuery).toBe('CC-CC');
    expect(projection.projectTrackColumn('other', 2)).toBe(3);
  });

  it('keeps hidden reads in the consensus and omits wholly hidden samples', () => {
    const projection = buildSharedAlignmentProjection(
      'ACGT',
      reads,
      'reverse',
      new Set(['forward'])
    )!;
    expect(projection.lanes.map((row) => row.alignedQuery)).toEqual(['AYNGT', 'AcTgT']);
    expect(projection.selectedTrackId).toBe('forward');
    expect(
      buildSharedAlignmentProjection('ACGT', reads, null, new Set(['other']))?.lanes.map(
        (row) => row.label
      )
    ).toEqual(['other']);
    expect(buildSharedAlignmentProjection('ACGT', reads, null, new Set())).toBeNull();
  });

  it('retains disjoint coverage rather than calling the unsequenced interval a deletion', () => {
    const projection = buildSharedAlignmentProjection('AACCGG', [
      {
        id: 'left',
        label: 'left',
        alignedReference: 'AA',
        alignedQuery: 'AA',
        referenceOffset: 0,
        sample,
      },
      {
        id: 'right',
        label: 'right',
        alignedReference: 'GG',
        alignedQuery: 'GG',
        referenceOffset: 4,
        sample,
      },
    ])!;
    expect(projection.lanes[0]).toMatchObject({
      alignedQuery: 'AA--GG',
      coveredColumns: [
        { start: 0, end: 2 },
        { start: 4, end: 6 },
      ],
    });
  });

  it('counts a covered deletion and ignores coverage outside a read, including across the origin', () => {
    const projection = buildSharedAlignmentProjection('ACGTC', [
      { id: 'all', label: 'all', alignedReference: 'ACGTC', alignedQuery: 'ACGTC', sample },
      {
        id: 'wrap1',
        label: 'wrap',
        alignedReference: 'TCA',
        alignedQuery: 'T-A',
        referenceOffset: 3,
        sample,
      },
      {
        id: 'wrap2',
        label: 'wrap',
        alignedReference: 'TCA',
        alignedQuery: 'T-A',
        referenceOffset: 3,
        sample,
      },
    ])!;
    expect(projection.lanes[0].alignedQuery).toBe('ACGT-');
    expect(projection.lanes[2].coveredColumns).toEqual([
      { start: 0, end: 1 },
      { start: 3, end: 5 },
    ]);
  });
});
