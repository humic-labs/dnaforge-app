import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sheetSyncWorkspace } from '../../main/__tests__/sheet-sync-workspace';
import { describe, expect, it, vi } from 'vitest';
import {
  parseSheetSyncSnapshot,
  readSheetSyncSnapshot,
  writeSheetSyncSnapshot,
  type SheetSyncConnection,
  type SheetSyncSnapshot,
} from './sheet-sync-connection';
const disk = sheetSyncWorkspace();
vi.mock('../../platform', () => ({ platform: () => ({ fs: disk.fs }) }));
const snapshot: SheetSyncSnapshot = {
  schema: 'dnaforge.sheet-sync-snapshot',
  schemaVersion: 1,
  sourceRevision: `sha256:${'a'.repeat(64)}`,
  rows: [
    {
      key: '001',
      record: { kind: 'strain', name: 'K12', fields: { notes: 'Chosen row' } },
      values: { ID: '001', Name: 'K12' },
      sourceRow: 2,
    },
  ],
};
describe('immutable pending spreadsheet payload', () => {
  it('writes only selected row payloads once and recovers the exact source-bound snapshot', async () => {
    const saved = await writeSheetSyncSnapshot({
      workspaceRoot: disk.root,
      snapshot,
      mutationToken: 'lease',
    });
    await writeSheetSyncSnapshot({ workspaceRoot: disk.root, snapshot, mutationToken: 'lease' });
    expect(disk.fs.writeWorkspaceTextFileAtomic).toHaveBeenCalledTimes(1);
    const pending: NonNullable<SheetSyncConnection['pending']> = {
      revision: snapshot.sourceRevision,
      snapshotHash: saved.hash,
      snapshotRelativePath: saved.relativePath,
      operation: { kind: 'create', rows: [{ owner: 'record', key: '001', entityId: 'strain-id' }] },
    };
    expect(await readSheetSyncSnapshot({ workspaceRoot: disk.root, pending })).toEqual(snapshot);
    await expect(
      readSheetSyncSnapshot({
        workspaceRoot: disk.root,
        pending: { ...pending, revision: `sha256:${'b'.repeat(64)}` },
      })
    ).rejects.toThrow('different source revision');
    writeFileSync(join(disk.root, saved.relativePath), '{}');
    await expect(readSheetSyncSnapshot({ workspaceRoot: disk.root, pending })).rejects.toThrow(
      'modified'
    );
    await expect(
      writeSheetSyncSnapshot({ workspaceRoot: disk.root, snapshot, mutationToken: 'lease' })
    ).rejects.toThrow('modified');
  });
  it('rejects duplicate row identities and unrelated workbook payloads', () => {
    expect(() =>
      parseSheetSyncSnapshot(
        JSON.stringify({ ...snapshot, rows: [snapshot.rows[0], snapshot.rows[0]] })
      )
    ).toThrow('duplicated');
    expect(() =>
      parseSheetSyncSnapshot(JSON.stringify({ ...snapshot, wholeWorkbook: 'unselected tabs' }))
    ).toThrow();
  });
});
