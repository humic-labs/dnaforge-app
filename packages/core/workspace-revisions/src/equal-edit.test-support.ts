import { expect } from 'vitest';

import { exportCanonicalClosure, importCanonicalRecords } from './codec-public';
import { applyWorkspaceMutation, type ApplyMutationInput } from './index';

export function expectDurableEqualEdit(input: ApplyMutationInput) {
  const result = applyWorkspaceMutation(input);
  if (result.kind !== 'no-op') throw new Error('Expected no-op for equal material.');
  expect(result.reason).toBe('state-unchanged');
  expect(result.head).toBe(input.expectedHead);
  expect(result.recordWrites.map((write) => write.kind)).toEqual(['operation-receipt']);
  const records = exportCanonicalClosure(result.graph);
  const imported = importCanonicalRecords(records);
  if (!imported.ok) throw new Error('Expected to import the no-op receipt.');
  const replay = applyWorkspaceMutation({ ...input, graph: imported.value });
  expect(replay).toEqual({
    kind: 'replay',
    graph: imported.value,
    original: {
      operationId: input.operationId,
      outcome: 'no-op',
      head: input.expectedHead,
      reason: 'state-unchanged',
      recordWrites: result.recordWrites,
    },
  });
  expect(exportCanonicalClosure(replay.graph)).toEqual(records);
  return result;
}
