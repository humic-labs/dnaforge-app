// @electron-lane linux
import { randomUUID } from 'node:crypto';
import { test, expect } from './electron-fixtures';
import { deriveWorkspaceSyncStatus } from '../../apps/desktop/src/shared/cloud-sync-status';
import {
  installHeldCloudCommands,
  openCloudBackup,
  release,
  rendererReplyBarrier,
  snapshot,
  type Controls,
} from './helpers/held-cloud-commands';

test.use({ sidecarOwnership: 'electron' });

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

  await installHeldCloudCommands(electronApp, controls, [status], {
    foreignDestination: 'Cloud fixture received a foreign destination',
    refusedChannel: 'Synthetic cloud ownership fixture refuses',
    thirdCommand: 'A third cloud command entered while the second was held',
    disposed: 'Owned synthetic reply fixture disposed',
  });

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
            retired: { ...retired, statusReads: retired.statusReads[workspaceUuid] ?? 0 },
            final: { ...final, statusReads: final.statusReads[workspaceUuid] ?? 0 },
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
