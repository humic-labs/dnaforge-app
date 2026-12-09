import { expect, it } from 'vitest';
import type { SharedSangerLane } from './shared-sequence-read-model';
import { buildSharedSequenceAxis } from './shared-sequence-read-model';
import {
  readSelectionForColumns,
  sampleColumnForSharedColumn,
  projectSelectedColumns,
  readGapAt,
  primaryBiologicalSelectionForColumns,
} from './shared-sequence-read-selection';

it('copies aligned query bases including an insertion and excluding deletion columns', () => {
  expect(
    readSelectionForColumns(
      {
        id: 'query',
        label: 'query',
        kind: 'alignment',
        alignedReference: 'AC--GT',
        alignedQuery: 'ACTAG-',
      },
      { start: 5, end: 2 }
    )
  ).toEqual({ bases: 'TAG', first: 3, last: 5, quality: undefined });
});

it('reports the original reverse-read base and quality at a wrapped insertion', () => {
  const lane: SharedSangerLane = {
    kind: 'sanger',
    id: 'reverse',
    label: 'reverse',
    sequence: 'tGc',
    quality: [12, 35, 23],
    baseToColumn: [7, 8, 9],
    sourceBaseIndices: [12, 11, 10],
    sourcePeakPositions: [450, 424, 393],
    cycleLength: 8,
    mutationColumns: [],
    deletionColumns: [],
    trace: {
      channels: { A: [], C: [], G: [], T: [] },
      baseOrder: 'ACGT',
      peakPositions: [],
      maxValue: 1,
    },
  };
  expect(readSelectionForColumns(lane, { start: 0, end: 0 })).toEqual({
    bases: 'G',
    first: 12,
    last: 12,
    quality: 35,
    sample: 424,
  });
  expect(readSelectionForColumns(lane, { start: 7, end: 0 })).toEqual({
    bases: 'Gct',
    first: 12,
    last: 13,
    quality: undefined,
    sample: undefined,
  });
  expect(readSelectionForColumns(lane, { start: 3, end: 3 })).toBeNull();
  expect(readSelectionForColumns(lane, { start: 7, end: 0 }, 8)).toMatchObject({
    bases: 'tG',
    first: 13,
    last: 12,
  });
  const sparse = { ...lane, cycleLength: undefined, baseToColumn: [13, 15, 16] };
  expect(readSelectionForColumns(sparse, { start: 16, end: 14 })).toMatchObject({
    bases: 'Gc',
    first: 12,
    last: 11,
  });
  expect(readSelectionForColumns(sparse, { start: 14, end: 14 })).toBeNull();
});

it('projects a wrapped highlight through both sides of a circular gapped reference', () => {
  const axis = buildSharedSequenceAxis('ACT', {
    mode: 'gapped',
    gappedSequence: '--A-C-T--',
    alignedQuery: 'GGATCCTGG',
  });
  expect(primaryBiologicalSelectionForColumns(axis, { start: 5, end: 3 }, true)).toEqual({
    start: 2,
    end: 0,
    wraps: true,
  });
  expect(primaryBiologicalSelectionForColumns(axis, { start: 8, end: 3 }, true)).toEqual({
    start: 0,
    end: 0,
  });
  expect(primaryBiologicalSelectionForColumns(axis, { start: 6, end: 0 }, true)).toEqual({
    start: 2,
    end: 2,
  });
  expect(primaryBiologicalSelectionForColumns(axis, { start: 8, end: 1 }, true)).toBeNull();
});

it('anchors the same reference base when another sample adds alignment columns', () => {
  const shared = buildSharedSequenceAxis('ACT', {
    mode: 'gapped',
    gappedSequence: 'A--CT',
    alignedQuery: 'AGGCT',
  });
  const local = buildSharedSequenceAxis('ACT');
  expect(sampleColumnForSharedColumn(shared, local, 3.25)).toBe(1);
  expect(sampleColumnForSharedColumn(shared, shared, 2)).toBe(2);
  expect(sampleColumnForSharedColumn(shared, local, 2)).toBe(1);
  expect(projectSelectedColumns(shared, local, { start: 2, end: 2 })).toBeNull();
  expect(projectSelectedColumns(shared, local, { start: 0, end: 3 })).toEqual({ start: 0, end: 1 });
  expect(projectSelectedColumns(shared, shared, { start: 1, end: 2 })).toEqual({ start: 1, end: 2 });
});

it('distinguishes a covered shared gap from a deletion and the uncovered end of a row', () => {
  const row = {
    kind: 'alignment' as const,
    id: 'sample',
    label: 'sample',
    alignedReference: 'AC-GT-',
    alignedQuery: 'A--GT-',
    coveredColumns: [{ start: 0, end: 5 }],
  };
  expect(readGapAt(row, 1)).toBeUndefined();
  expect(readGapAt(row, 2)).toBe('padding');
  expect(readGapAt(row, 5)).toBe('uncovered');
});
