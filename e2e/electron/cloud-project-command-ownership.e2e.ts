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
  statusReads: Record<string, number>;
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

test('changing the active project retires its cloud command without releasing the new project command', async ({
  page,
  electronApp,
}, info) => {
  test.setTimeout(120_000);
  const controls: Controls = {
    read: `dnaforge-test:cloud-project-read:${randomUUID()}`,
    release: `dnaforge-test:cloud-project-release:${randomUUID()}`,
    dispose: `dnaforge-test:cloud-project-dispose:${randomUUID()}`,
  };
  const projects = await page.evaluate(async () => {
    const projects: Array<{ rootPath: string; uuid: string }> = [];
    for (const name of ['Synthetic first cloud project', 'Synthetic second cloud project']) {
      const project = await window.electronAPI.workspace.createEmptyWorkspace({ name });
      const rows = await window.electronAPI.db.select<Array<{ repo_uuid: string | null }>>(
        `SELECT repo_uuid
           FROM workspaces
           WHERE path = ?
             AND repo_uuid IS NOT NULL
           LIMIT 1`,
        [project.rootPath]
      );
      const uuid = rows[0]?.repo_uuid;
      if (!uuid) throw new Error('The isolated managed project has no workspace UUID');
      projects.push({ rootPath: project.rootPath, uuid });
    }
    const first = projects[0];
    if (!first) throw new Error('The first managed project was not created');
    await window.__test.mountFolderInPlace(first.rootPath);
    await window.__test.waitForWorkspaceReconcileIdle(first.rootPath);
    return projects;
  });
  const [first, second] = projects;
  if (!first || !second) throw new Error('The native workflow requires two managed projects');
  expect(first.uuid).not.toBe(second.uuid);
  expect(first.rootPath).not.toBe(second.rootPath);
  const statuses = projects.map(({ uuid }, index) =>
    deriveWorkspaceSyncStatus({
      workspaceUuid: uuid,
      isManagedWorkspace: true,
      syncEnabled: true,
      remoteWorkspaceId: `synthetic-cloud-project-${index}`,
      currentLocalHeadSha: 'a'.repeat(40),
      latestAckedLocalHeadSha: 'a'.repeat(40),
    })
  );

  await electronApp.evaluate(
    ({ ipcMain }, { controls, projects, statuses }) => {
      const forceCalls: string[] = [];
      const released: number[] = [];
      const blocked: string[] = [];
      const pending = new Map<number, (result: WorkspaceSyncActionResult) => void>();
      const statusReads: Record<string, number> = {};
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
      const assertWorkspace = (value: unknown): string => {
        if (typeof value !== 'string' || !projects.some((project) => project.uuid === value))
          throw new Error('Cloud project fixture received a foreign destination');
        return value;
      };
      ipcMain.handle('cloudSync:getStatus', (_event, uuid: unknown) => {
        const workspaceUuid = assertWorkspace(uuid);
        statusReads[workspaceUuid] = (statusReads[workspaceUuid] ?? 0) + 1;
        const status = statuses.find((value) => value.workspaceUuid === workspaceUuid);
        if (!status) throw new Error('The declared project has no synthetic status');
        return status;
      });
      ipcMain.handle('cloudSync:previewUpload', (_event, uuid: unknown) => {
        const workspaceUuid = assertWorkspace(uuid);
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
          throw new Error(`Synthetic cloud project fixture refuses ${channel}`);
        });
      ipcMain.handle('cloudSync:forceSync', (_event, uuid: unknown) => {
        const workspaceUuid = assertWorkspace(uuid);
        forceCalls.push(workspaceUuid);
        const ordinal = forceCalls.length;
        if (ordinal > 2)
          throw new Error('A third command entered while the current project was busy');
        return new Promise<WorkspaceSyncActionResult>((resolve) => pending.set(ordinal, resolve));
      });
      ipcMain.on(controls.read, (respond: (value: Snapshot) => void) =>
        respond({
          forceCalls: [...forceCalls],
          released: [...released],
          pending: [...pending.keys()],
          blocked: [...blocked],
          statusReads: { ...statusReads },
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
            message: 'Owned project fixture disposed',
          });
        pending.clear();
        for (const channel of [...passive, ...mutations]) ipcMain.removeHandler(channel);
        ipcMain.removeAllListeners(controls.read);
        ipcMain.removeAllListeners(controls.release);
      });
    },
    { controls, projects, statuses }
  );

  try {
    await page.evaluate(() =>
      window.__test.setAuthState({
        status: 'signed-in',
        session: {
          accountId: '33650000-0000-4000-8000-000000000003',
          email: 'cloud-project-ownership@example.invalid',
          displayName: 'Synthetic cloud project ownership',
        },
      })
    );
    await openCloudBackup(page);
    const modal = page.getByTestId('account-cloud-backup-modal');
    const backup = modal.getByTestId('account-sync-now');
    await expect(backup).toBeEnabled();
    await backup.click();
    await expect
      .poll(() => snapshot(electronApp, controls).then((value) => value.forceCalls))
      .toEqual([first.uuid]);
    await expect(backup).toHaveText('Backing up');
    await expect(backup).toBeDisabled();

    await page.evaluate(async (path) => {
      await window.__test.mountFolderInPlace(path);
      await window.__test.waitForWorkspaceReconcileIdle(path);
    }, second.rootPath);
    await expect(modal).toBeVisible();
    await expect
      .poll(() =>
        snapshot(electronApp, controls).then((value) => value.statusReads[second.uuid] ?? 0)
      )
      .toBeGreaterThan(0);
    await expect(backup).toHaveText('Backup');
    await expect(backup).toBeEnabled();
    await backup.click();
    await expect
      .poll(() => snapshot(electronApp, controls).then((value) => value.forceCalls))
      .toEqual([first.uuid, second.uuid]);
    await expect(backup).toHaveText('Backing up');
    await expect(backup).toBeDisabled();

    await release(electronApp, controls, 1);
    await rendererReplyBarrier(page, second.uuid);
    const retired = await snapshot(electronApp, controls);
    expect(retired.released).toEqual([1]);
    expect(retired.pending).toEqual([2]);
    expect(retired.forceCalls).toEqual([first.uuid, second.uuid]);
    await expect(backup).toHaveText('Backing up');
    await expect(backup).toBeDisabled();
    await backup.evaluate((button: HTMLButtonElement) => button.click());
    await rendererReplyBarrier(page, second.uuid);
    expect((await snapshot(electronApp, controls)).forceCalls).toEqual([first.uuid, second.uuid]);
    await expect(modal.getByTestId('account-copy-sync-link')).toBeDisabled();
    await expect(modal.getByTestId('account-delete-cloud-copy')).toBeDisabled();

    await release(electronApp, controls, 2);
    await expect(backup).toHaveText('Backup');
    await expect(backup).toBeEnabled();
    const final = await snapshot(electronApp, controls);
    expect(final.pending).toEqual([]);
    expect(final.released).toEqual([1, 2]);
    expect(final.forceCalls).toEqual([first.uuid, second.uuid]);
    expect(final.blocked).toEqual([]);
    const runtime = await electronApp.evaluate(({ app }) => ({
      version: app.getVersion(),
      appPath: app.getAppPath(),
      executable: process.execPath,
    }));
    await info.attach('cloud-active-project-native-command-ownership', {
      body: Buffer.from(
        JSON.stringify(
          {
            runtime,
            fromWorkspaceUuid: first.uuid,
            toWorkspaceUuid: second.uuid,
            retired,
            final,
            scope:
              'Two real synthetic managed projects and actual mounted-root selection; synthetic renderer identity and task-owned cloud IPC replies; UI ownership only',
          },
          null,
          2
        )
      ),
      contentType: 'application/json',
    });
  } finally {
    await page.evaluate(() => window.__test.setAuthState({ status: 'signed-out' }));
    await electronApp.evaluate(({ ipcMain }, channel) => ipcMain.emit(channel), controls.dispose);
  }
});
