import { describe, expect, it } from 'vitest';
import { alignedTraceColumns } from './shared-sequence-read-model';
import { buildSharedAlignmentProjection } from './shared-alignment-projection';

describe('shared alignment projection', () => {
  it('distinguishes a known-length N from a gap/base tie at a reference or insertion column', () => {
    const view = buildSharedAlignmentProjection(
      'ACGTA',
      ['ANNTTA', 'AN---A'].map((alignedQuery, i) => ({
        id: String(i),
        label: String(i),
        sample: { id: 'pair', label: 'pair' },
        alignedReference: 'AC-GTA',
        alignedQuery,
      }))
    )!;
    expect(view.lanes[0].alignedQuery).toBe('ANNNNA');
    expect([...view.lanes[0].uncertainLengthColumns!]).toEqual([2, 3, 4]);
  });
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

  it('keeps unwrapped peak order when a circular insertion crosses an origin shared with leading overhangs', () => {
    const projection = buildSharedAlignmentProjection('ACGT', [
      {
        id: 'w',
        label: 'Wrap',
        alignedReference: 'T-AC',
        alignedQuery: 'TGAC',
        referenceOffset: 3,
      },
      { id: 'l', label: 'Left', alignedReference: '--ACGT', alignedQuery: 'GAACGT' },
      { id: 'r', label: 'Right', alignedReference: 'ACGT-', alignedQuery: 'ACGTA' },
    ])!;
    const lane = projection.lanes[0];
    expect(lane.alignedReference).toBe('--ACGT-');
    expect(lane.variantCoveredColumns).toEqual([
      { start: 0, end: 4 },
      { start: 5, end: 7 },
    ]);
    const { baseToColumn, insertionColumns, deletionColumns } = alignedTraceColumns(lane, 'TGAC');
    expect(baseToColumn).toEqual([5, 7, 9, 10]);
    expect(insertionColumns).toEqual([7]);
    expect(deletionColumns).toEqual([]);
    for (const [i, virtual] of baseToColumn.entries()) {
      expect(virtual % lane.alignedQuery.length).toBe(projection.projectTrackColumn('w', i));
    }
  });

  it('keeps an origin indel inside consensus evidence only when a sample read spans that seam', () => {
    const sample = { id: 'sample', label: 'sample' };
    const leading = {
      id: 'l',
      label: 'Left',
      sample,
      alignedReference: '-AC',
      alignedQuery: 'GAC',
      referenceOffset: 0,
    };
    const tail = {
      id: 't',
      label: 'Right',
      sample,
      alignedReference: 'GT',
      alignedQuery: 'GT',
      referenceOffset: 2,
    };
    const wrap = {
      id: 'w',
      label: 'Wrap',
      sample,
      alignedReference: 'T-A',
      alignedQuery: 'TGA',
      referenceOffset: 3,
    };
    const split = buildSharedAlignmentProjection('ACGT', [leading, tail])!;
    expect(split.lanes[0].coveredColumns).toEqual([{ start: 0, end: 5 }]);
    expect(split.lanes[0].variantCoveredColumns).toEqual([{ start: 1, end: 5 }]);
    const connected = buildSharedAlignmentProjection('ACGT', [leading, tail, wrap])!;
    expect(connected.lanes[0].variantCoveredColumns).toEqual([{ start: 0, end: 5 }]);
  });

  it('rejects rows that do not belong to the open reference', () => {
    expect(
      buildSharedAlignmentProjection('AC', [
        { id: 'wrong', label: 'wrong', alignedReference: 'AG', alignedQuery: 'AG' },
      ])
    ).toBeNull();
  });
});
