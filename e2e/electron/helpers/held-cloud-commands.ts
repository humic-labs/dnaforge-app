import { expect, type ElectronApplication, type Page } from '@playwright/test';
import type { WorkspaceSyncStatus } from '../../../apps/desktop/src/shared/cloud-sync-status';
import type { WorkspaceSyncActionResult } from '../../../apps/desktop/src/shared/workspace-sync-ipc';

type Snapshot = {
  forceCalls: string[];
  released: number[];
  pending: number[];
  blocked: string[];
  statusReads: Record<string, number>;
};
export type Controls = { read: string; release: string; dispose: string };

export async function openCloudBackup(page: Page) {
  await page.getByTestId('account-button').click();
  await expect(page.getByTestId('account-menu')).toBeVisible();
  await page.getByTestId('account-cloud-backup').click();
  await expect(page.getByTestId('account-cloud-backup-modal')).toBeVisible();
}

export async function snapshot(app: ElectronApplication, controls: Controls) {
  return app.evaluate(
    ({ ipcMain }, channel) => new Promise<Snapshot>((resolve) => ipcMain.emit(channel, resolve)),
    controls.read
  );
}

export async function release(app: ElectronApplication, controls: Controls, ordinal: number) {
  await app.evaluate(
    ({ ipcMain }, { channel, ordinal }) => {
      if (!ipcMain.emit(channel, ordinal)) throw new Error('Owned cloud reply fixture is absent');
    },
    { channel: controls.release, ordinal }
  );
}

export async function rendererReplyBarrier(page: Page, workspaceUuid: string) {
  await page.evaluate(async (uuid) => {
    await window.electronAPI.cloudSync.getStatus(uuid);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }, workspaceUuid);
}

export async function installHeldCloudCommands(
  electronApp: ElectronApplication,
  controls: Controls,
  statuses: WorkspaceSyncStatus[],
  messages: {
    foreignDestination: string;
    refusedChannel: string;
    thirdCommand: string;
    disposed: string;
  }
) {
  await electronApp.evaluate(
    ({ ipcMain }, { controls, statuses, messages }) => {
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
      const statusFor = (uuid: unknown) => {
        const status = statuses.find((item) => item.workspaceUuid === uuid);
        if (!status) throw new Error(messages.foreignDestination);
        return status;
      };
      ipcMain.handle('cloudSync:getStatus', (_event, uuid: unknown) => {
        const status = statusFor(uuid);
        const { workspaceUuid } = status;
        statusReads[workspaceUuid] = (statusReads[workspaceUuid] ?? 0) + 1;
        return status;
      });
      ipcMain.handle('cloudSync:previewUpload', (_event, uuid: unknown) => {
        const { workspaceUuid } = statusFor(uuid);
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
          throw new Error(`${messages.refusedChannel} ${channel}`);
        });
      ipcMain.handle('cloudSync:forceSync', (_event, uuid: unknown) => {
        const { workspaceUuid } = statusFor(uuid);
        forceCalls.push(workspaceUuid);
        const ordinal = forceCalls.length;
        if (ordinal > 2) throw new Error(messages.thirdCommand);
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
            message: messages.disposed,
          });
        pending.clear();
        for (const channel of [...passive, ...mutations]) ipcMain.removeHandler(channel);
        ipcMain.removeAllListeners(controls.read);
        ipcMain.removeAllListeners(controls.release);
      });
    },
    { controls, statuses, messages }
  );
}
