// @vitest-environment node

import { syntheticAb1 } from '../../../test/fixtures/synthetic-ab1';
import { Buffer } from 'node:buffer';
import { afterEach, expect, it, vi } from 'vitest';
import { parseAb1 } from '@waypoint/sequence-utils';
import type { getFileSystem } from '../../../hooks/useMockedFileSystem';
import type { callPairwiseCircularAware } from '../../alignment-manager/utils/circular-alignment';
import { attachReadToReference } from './attach-read-to-reference';
import { useAttachedReadsStore } from './attached-reads-store';

const io = vi.hoisted(() => ({
  readFile: vi.fn<(path: string) => Promise<Uint8Array>>(),
  readTextFile: vi.fn<(path: string) => Promise<string>>(),
  align: vi.fn<typeof callPairwiseCircularAware>(),
}));

vi.mock('../../../hooks/useMockedFileSystem', () => ({
  getFileSystem: async () =>
    ({
      readFile: io.readFile,
      readTextFile: io.readTextFile,
      readDir: async () => [],
      exists: async () => true,
    }) satisfies Awaited<ReturnType<typeof getFileSystem>>,
}));

vi.mock('../../alignment-manager/utils/circular-alignment', () => ({
  callPairwiseCircularAware: io.align,
}));

afterEach(() => useAttachedReadsStore.getState().clear());

it('publishes an RC-winning parsed read with correctly oriented quality and a display-ready lane', async () => {
  const documentId = 'reverse-reference-document';
  const referencePath = '/owned-reverse-read/reference.fasta';
  const readPath = '/owned-reverse-read/read.ab1';
  const referenceText = '>owned-reverse-reference\nGTACGT\n';
  const originalQuality = [0, 7, 19, 20, 40, 255];
  const source = syntheticAb1({ qualityCount: 6 });
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  const qualityEntry = view.getInt32(26, false) + 28;
  expect(Buffer.from(source.subarray(qualityEntry, qualityEntry + 4)).toString('ascii')).toBe(
    'PCON'
  );
  expect(view.getInt32(qualityEntry + 4, false)).toBe(2);
  expect(view.getInt32(qualityEntry + 12, false)).toBe(6);
  const qualityOffset = view.getInt32(qualityEntry + 20, false);
  source.set(originalQuality, qualityOffset);
  const sourceBefore = Uint8Array.from(source);
  const parsed = parseAb1(Buffer.from(source), 'read.ab1');
  expect(parsed.sequence).toBe('ACGTAC');
  expect(parsed.quality).toEqual(originalQuality);
  const borrowed: Array<{ before: Uint8Array; value: Uint8Array }> = [];
  io.readFile.mockReset();
  io.readTextFile.mockReset();
  io.align.mockReset();
  useAttachedReadsStore.getState().clear();
  io.readFile.mockImplementation(async (path) => {
    expect(path).toBe(readPath);
    const value = Uint8Array.from(source);
    borrowed.push({ before: Uint8Array.from(value), value });
    return value;
  });
  io.readTextFile.mockImplementation(async (path) => {
    expect(path).toBe(referencePath);
    return referenceText;
  });
  io.align.mockImplementation(async ({ query, reference, isCircular }) => {
    expect(reference).toBe('GTACGT');
    expect(isCircular).toBe(false);
    expect(['ACGTAC', 'GTACGT']).toContain(query);
    return {
      aligned_query: query,
      aligned_reference: 'GTACGT',
      identity: query === 'GTACGT' ? 1 : 0,
      mutations: [],
      alignment_length: 6,
      wraps: false,
      refStart: 0,
      refEnd: 6,
    };
  });
  const result = await attachReadToReference(documentId, referencePath, readPath);
  expect(io.align.mock.calls.map(([input]) => input.query)).toEqual(['ACGTAC', 'GTACGT']);
  expect(result).toMatchObject({ identity: 1, reverseComplemented: true, wraps: false });
  expect(result.read.id).toBe(readPath);
  expect(result.read.coverageStart).toBe(0);
  expect(result.read.coverageEnd).toBe(6);
  const lane = result.read.laneOptions;
  expect(lane.sequence).toBe('GTACGT');
  expect(lane.quality).toEqual([255, 40, 20, 19, 7, 0]);
  expect(lane.baseToColumn).toEqual([0, 1, 2, 3, 4, 5]);
  expect(lane.totalColumns).toBe(6);
  expect(lane.reverseComplemented).toBe(false);
  expect(lane.trace.peakPositions).toEqual([4, 6, 8, 10, 12, 14]);
  expect(lane.trace.baseOrder).toBe('TGCA');
  expect(lane.trace.channels).toEqual({
    A: [0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30],
    C: [30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0],
    G: [0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0],
    T: [0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0],
  });
  expect(lane.mutationColumns).toEqual([]);
  expect(lane.deletionColumns).toEqual([]);
  const reads = useAttachedReadsStore.getState().attachedBySequenceId[documentId];
  expect(reads).toHaveLength(1);
  expect(reads?.[0]).toBe(result.read);
  expect(source).toEqual(sourceBefore);
  expect(parseAb1(Buffer.from(source), 'read.ab1').sequence).toBe('ACGTAC');
  expect(parseAb1(Buffer.from(source), 'read.ab1').quality).toEqual(originalQuality);
  expect(referenceText).toBe('>owned-reverse-reference\nGTACGT\n');
  for (const item of borrowed) expect(item.value).toEqual(item.before);
  expect(io.readFile).toHaveBeenCalledTimes(1);
  expect(io.readTextFile).toHaveBeenCalledTimes(1);
  expect(io.align).toHaveBeenCalledTimes(2);
});
