import { afterEach, expect, it, vi } from 'vitest';
import { createTestDb } from './test-db';
import { materializeLimsGitExportForWorkspaceIds } from '../lims-export-sync';

const materialize = vi.hoisted(() => vi.fn());
vi.mock('../lims-git-export', () => ({ materializeLimsGitReadableExportInDb: materialize }));
afterEach(() => {
  materialize.mockReset();
  vi.restoreAllMocks();
});

it('keeps ordinary exports best-effort while relocation observes a failed delivery', () => {
  const db = createTestDb();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    materialize.mockImplementationOnce(() => {
      throw new Error('write denied');
    });
    expect(() => materializeLimsGitExportForWorkspaceIds(db, [1])).not.toThrow();
    materialize.mockImplementationOnce(() => {
      throw new Error('write denied');
    });
    expect(() =>
      materializeLimsGitExportForWorkspaceIds(db, [1], { throwOnFailure: true })
    ).toThrow('write denied');
  } finally {
    db.close();
  }
});

it('retries a deduplicated workspace set without inventing a workspace for null input', () => {
  const db = createTestDb();
  try {
    materializeLimsGitExportForWorkspaceIds(db, [1, 1, null, undefined, 2], {
      throwOnFailure: true,
    });
    expect(materialize.mock.calls.map((call) => call[1])).toEqual([
      { workspaceId: 1 },
      { workspaceId: 2 },
    ]);
  } finally {
    db.close();
  }
});
