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

  await installHeldCloudCommands(electronApp, controls, statuses, {
    foreignDestination: 'Cloud project fixture received a foreign destination',
    refusedChannel: 'Synthetic cloud project fixture refuses',
    thirdCommand: 'A third command entered while the current project was busy',
    disposed: 'Owned project fixture disposed',
  });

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
