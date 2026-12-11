import { describe, expect, it, vi } from 'vitest';

import { WORKSPACE_SYNC_DATABASE_BUSY_MESSAGE } from '../../shared/workspace-sync-errors';
import { createTestDb } from '../__tests__/test-db';
import { acquireWorkspaceSyncDatabaseFence } from '../workspace-sync-database-fence';
import {
  assertWorkspaceContentPublicationWritable,
  waitForWorkspaceContentPublicationWritable,
} from './workspace-content-publication';

const { assertKnownWorkspaceContentWritable } = vi.hoisted(() => ({
  assertKnownWorkspaceContentWritable: vi.fn(),
}));
vi.mock('../workspace-content-write-access', () => ({ assertKnownWorkspaceContentWritable }));

const event = {
  sender: { id: 7, once: () => undefined, on: () => undefined, removeListener: () => undefined },
} as unknown as Electron.IpcMainInvokeEvent;

describe('workspace content publication check', () => {
  it('waits for another task to release the workspace database before checking', async () => {
    const db = createTestDb();
    const release = await acquireWorkspaceSyncDatabaseFence(db);
    expect(() => assertWorkspaceContentPublicationWritable(db, event, '/workspace')).toThrow(
      WORKSPACE_SYNC_DATABASE_BUSY_MESSAGE
    );
    const checked = waitForWorkspaceContentPublicationWritable(db, event, '/workspace');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(assertKnownWorkspaceContentWritable).not.toHaveBeenCalled();

    release();
    await expect(checked).resolves.toBeUndefined();
    expect(assertKnownWorkspaceContentWritable).toHaveBeenCalledWith(db, '/workspace');
    db.close();
  });
});
