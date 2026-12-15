// @electron-lane linux
import { randomUUID } from 'node:crypto';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect } from './electron-fixtures';
import { deriveWorkspaceSyncStatus } from '../../apps/desktop/src/shared/cloud-sync-status';
import type { WorkspaceSyncActionResult } from '../../apps/desktop/src/shared/workspace-sync-ipc';

type Snapshot = {
  forceCalls: string[];
  released: number[];
  pending: number[];
  blocked: string[];
  statusReads: number;
};
type Controls = { read: string; release: string; dispose: string };

test.use({ sidecarOwnership: 'electron' });

async function openCloudBackup(page: Page) {
  await page.getByTestId('account-button').click();
  await expect(page.getByTestId('account-menu')).toBeVisible();
  await page.getByTestId('account-cloud-backup').click();
  await expect(page.getByTestId('account-cloud-backup-modal')).toBeVisible();
}

async function snapshot(app: ElectronApplication, controls: Controls) {
  return app.evaluate(
    ({ ipcMain }, channel) => new Promise<Snapshot>((resolve) => ipcMain.emit(channel, resolve)),
    controls.read
  );
}

async function release(app: ElectronApplication, controls: Controls, ordinal: number) {
  await app.evaluate(
    ({ ipcMain }, { channel, ordinal }) => {
      if (!ipcMain.emit(channel, ordinal)) throw new Error('Owned cloud reply fixture is absent');
    },
    { channel: controls.release, ordinal }
  );
}

async function rendererReplyBarrier(page: Page, workspaceUuid: string) {
  await page.evaluate(async (uuid) => {
    await window.electronAPI.cloudSync.getStatus(uuid);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }, workspaceUuid);
}

test('closing cloud backup retires an old reply without releasing the reopened command', async ({
  page,
  electronApp,
}, info) => {
  test.setTimeout(120_000);
  const controls: Controls = {
    read: `dnaforge-test:cloud-command-read:${randomUUID()}`,
    release: `dnaforge-test:cloud-command-release:${randomUUID()}`,
    dispose: `dnaforge-test:cloud-command-dispose:${randomUUID()}`,
  };
  const workspaceUuid = await page.evaluate(async () => {
    const project = await window.electronAPI.workspace.createEmptyWorkspace({
      name: 'Synthetic cloud command ownership',
    });
    await window.__test.mountFolderInPlace(project.rootPath);
    await window.__test.waitForWorkspaceReconcileIdle(project.rootPath);
    const rows = await window.electronAPI.db.select<Array<{ repo_uuid: string | null }>>(
      `SELECT repo_uuid
         FROM workspaces
         WHERE path = ?
           AND repo_uuid IS NOT NULL
         LIMIT 1`,
      [project.rootPath]
    );
    const uuid = rows[0]?.repo_uuid;
    if (!uuid) throw new Error('The isolated managed fixture has no workspace UUID');
    return uuid;
  });
  const status = deriveWorkspaceSyncStatus({
    workspaceUuid,
    isManagedWorkspace: true,
    syncEnabled: true,
    remoteWorkspaceId: 'synthetic-cloud-command-owner',
    currentLocalHeadSha: 'a'.repeat(40),
    latestAckedLocalHeadSha: 'a'.repeat(40),
  });

  await electronApp.evaluate(
    ({ ipcMain }, { controls, workspaceUuid, status }) => {
      const forceCalls: string[] = [];
      const released: number[] = [];
      const blocked: string[] = [];
      const pending = new Map<number, (result: WorkspaceSyncActionResult) => void>();
      let statusReads = 0;
      const passive = [
        'cloudSync:getStatus',
        'cloudSync:previewUpload',
        'cloudSync:listSyncedProjects',
        'cloudSync:listOrganizations',
        'cloudSync:listAccess',
        'cloudSync:getMergeConflict',
        'cloudSync:subscribeStatus',
        'cloudSync:unsubscribeStatus',
        'cloudSync:forceSync',
      ];
      const mutations = [
        'cloudSync:setEnabled',
        'cloudSync:copyShareLink',
        'cloudSync:deleteCloudCopy',
        'cloudSync:openSyncedProject',
        'cloudSync:resolveConflict',
        'cloudSync:reconcile',
        'cloudSync:resolveMergeConflict',
        'cloudSync:inviteCollaborator',
        'cloudSync:setAccess',
        'cloudSync:revokeInvite',
        'cloudSync:resendInvite',
      ];
      for (const channel of [...passive, ...mutations]) ipcMain.removeHandler(channel);
      const assertWorkspace = (value: unknown) => {
        if (value !== workspaceUuid)
          throw new Error('Cloud fixture received a foreign destination');
      };
      ipcMain.handle('cloudSync:getStatus', (_event, uuid: unknown) => {
        assertWorkspace(uuid);
        statusReads++;
        return status;
      });
      ipcMain.handle('cloudSync:previewUpload', (_event, uuid: unknown) => {
        assertWorkspace(uuid);
        return {
          ok: true,
          workspaceUuid,
          includedFiles: [],
          includedFileCount: 0,
          includedBytes: 0,
          excludedSummary: {},
          limits: { maxFileBytes: 1, maxBundleBytes: 1, maxFiles: 1 },
        };
      });
      ipcMain.handle('cloudSync:listSyncedProjects', () => []);
      ipcMain.handle('cloudSync:listOrganizations', () => ({ ok: true, organizations: [] }));
      ipcMain.handle('cloudSync:listAccess', () => ({
        ok: false,
        code: 'NOT_IMPLEMENTED',
        message: 'Synthetic fixture has no collaborators',
      }));
      ipcMain.handle('cloudSync:getMergeConflict', () => ({ ok: true, conflict: null }));
      ipcMain.handle('cloudSync:subscribeStatus', () => undefined);
      ipcMain.handle('cloudSync:unsubscribeStatus', () => undefined);
      for (const channel of mutations)
        ipcMain.handle(channel, () => {
          blocked.push(channel);
          throw new Error(`Synthetic cloud ownership fixture refuses ${channel}`);
        });
      ipcMain.handle('cloudSync:forceSync', (_event, uuid: unknown) => {
        assertWorkspace(uuid);
        forceCalls.push(workspaceUuid);
        const ordinal = forceCalls.length;
        if (ordinal > 2) throw new Error('A third cloud command entered while the second was held');
        return new Promise<WorkspaceSyncActionResult>((resolve) => pending.set(ordinal, resolve));
      });
      ipcMain.on(controls.read, (respond: (value: Snapshot) => void) =>
        respond({
          forceCalls: [...forceCalls],
          released: [...released],
          pending: [...pending.keys()],
          blocked: [...blocked],
          statusReads,
        })
      );
      ipcMain.on(controls.release, (ordinal: number) => {
        const resolve = pending.get(ordinal);
        if (!resolve) throw new Error(`No held cloud reply ${ordinal}`);
        pending.delete(ordinal);
        released.push(ordinal);
        resolve({ ok: true });
      });
      ipcMain.once(controls.dispose, () => {
        for (const resolve of pending.values())
          resolve({
            ok: false,
            code: 'INVALID_REQUEST',
            message: 'Owned synthetic reply fixture disposed',
          });
        pending.clear();
        for (const channel of [...passive, ...mutations]) ipcMain.removeHandler(channel);
        ipcMain.removeAllListeners(controls.read);
        ipcMain.removeAllListeners(controls.release);
      });
    },
    { controls, workspaceUuid, status }
  );

  try {
    await page.evaluate(() =>
      window.__test.setAuthState({
        status: 'signed-in',
        session: {
          accountId: '33650000-0000-4000-8000-000000000002',
          email: 'cloud-ownership@example.invalid',
          displayName: 'Synthetic cloud ownership',
        },
      })
    );
    await openCloudBackup(page);
    const modal = page.getByTestId('account-cloud-backup-modal');
    const backup = modal.getByTestId('account-sync-now');
    await expect(backup).toBeEnabled();
    await backup.click();
    await expect
      .poll(() => snapshot(electronApp, controls).then((s) => s.forceCalls.length))
      .toBe(1);
    await expect(backup).toHaveText('Backing up');
    await expect(backup).toBeDisabled();

    await modal.getByTestId('account-cloud-backup-modal-close').click();
    await expect(modal).toHaveCount(0);
    await openCloudBackup(page);
    await expect(backup).toHaveText('Backing up');
    await expect(backup).toBeDisabled();
    await backup.evaluate((button: HTMLButtonElement) => button.click());
    await rendererReplyBarrier(page, workspaceUuid);
    expect((await snapshot(electronApp, controls)).forceCalls).toEqual([workspaceUuid]);
    await expect(modal.getByTestId('account-copy-sync-link')).toBeDisabled();
    await expect(modal.getByTestId('account-delete-cloud-copy')).toBeDisabled();

    await release(electronApp, controls, 1);
    await expect(backup).toHaveText('Backup');
    await expect(backup).toBeEnabled();
    const retired = await snapshot(electronApp, controls);
    expect(retired.released).toEqual([1]);
    expect(retired.pending).toEqual([]);
    expect(retired.forceCalls).toEqual([workspaceUuid]);

    await backup.click();
    await expect
      .poll(() => snapshot(electronApp, controls).then((s) => s.forceCalls.length))
      .toBe(2);
    await expect(backup).toHaveText('Backing up');
    await expect(backup).toBeDisabled();
    await release(electronApp, controls, 2);
    await expect(backup).toHaveText('Backup');
    await expect(backup).toBeEnabled();
    const final = await snapshot(electronApp, controls);
    expect(final.pending).toEqual([]);
    expect(final.released).toEqual([1, 2]);
    expect(final.forceCalls).toEqual([workspaceUuid, workspaceUuid]);
    expect(final.blocked).toEqual([]);
    const runtime = await electronApp.evaluate(({ app }) => ({
      version: app.getVersion(),
      appPath: app.getAppPath(),
      executable: process.execPath,
    }));
    await info.attach('cloud-command-native-ui-ownership', {
      body: Buffer.from(
        JSON.stringify(
          {
            runtime,
            retired,
            final,
            scope:
              'Synthetic renderer identity and task-owned local IPC replies; UI command ownership only',
          },
          null,
          2
        )
      ),
      contentType: 'application/json',
    });
  } finally {
    await page.evaluate(() => window.__test.setAuthState({ status: 'signed-out' }));
    await electronApp.evaluate(({ ipcMain }, channel) => {
      ipcMain.emit(channel);
    }, controls.dispose);
  }
});
