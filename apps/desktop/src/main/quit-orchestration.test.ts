import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { isPackaged: false, relaunch: vi.fn(), quit: vi.fn(), getPath: () => '/tmp' },
  dialog: { showMessageBox: vi.fn() },
}));
vi.mock('./boot-log', () => ({ appendBootLog: vi.fn() }));
vi.mock('./dirty-state-cache', () => ({
  readCurrentDirtyState: vi.fn(async () => ({ hasDirtyWork: false, details: '' })),
}));
vi.mock('./auto-updater', () => ({
  readUpdateInstallCandidate: vi.fn(() => null),
  hasStartedMacUpdatePreparation: vi.fn(() => false),
  quitAndInstall: vi.fn(() => ({ status: 'started' })),
  prepareUpdateInstallIntent: vi.fn(() => ({ status: 'prepared' })),
  recordUpdateInstallOutcome: vi.fn(),
  refuseUpdateRestartAfterShutdownFailure: vi.fn(),
  restoreDownloadedUpdateAfterQuitCancellation: vi.fn(),
}));

import { createQuitPromptBinding } from './quit-prompt-binding';
import { handleBeforeQuit } from './quit-orchestration';

async function settle() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

describe('handleBeforeQuit + createQuitPromptBinding error recovery', () => {
  it('authorizes quit before calling quitApp when an error occurs prior to concealRenderer', async () => {
    const queued: Array<() => void> = [];
    const window = { isDestroyed: () => false, hide: vi.fn(), show: vi.fn() };
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let reenteredPrevented = false;
    let quitAppCalls = 0;

    try {
      const binding = createQuitPromptBinding({
        isSuppressed: () => false,
        isCutoverBuild: () => false,
        getDirty: () => ({ hasDirtyWork: false, details: '' }),
        isUpdateStaged: () => false,
        hasConsent: () => false,
        grantConsent: vi.fn(),
        showDialog: async () => 'proceed',
        getWindow: () => window,
        schedule: (run) => queued.push(run),
        runQuit: (controls) =>
          handleBeforeQuit({
            mainWindow: null,
            freezeRenderer: () => {
              throw new Error('pre-conceal failure');
            },
            restoreRenderer: controls.restoreRenderer,
            concealRenderer: controls.concealRenderer,
            authorizeQuit: controls.authorizeQuit,
            killSidecar: vi.fn(),
            closeDatabase: vi.fn(),
            trackAppClosed: vi.fn(),
            shutdownAnalytics: async () => {},
            quitApp: () => {
              quitAppCalls += 1;
              binding.onBeforeQuit({
                preventDefault: () => {
                  reenteredPrevented = true;
                },
              });
            },
            requestSaveAll: async () => {},
          }),
      });

      binding.onBeforeQuit({ preventDefault: vi.fn() });
      queued.shift()!();
      await settle();

      expect(quitAppCalls).toBe(1);
      expect(reenteredPrevented).toBe(false);
      const closePrevented = vi.fn();
      binding.onWindowClose({ preventDefault: closePrevented }, window);
      expect(closePrevented).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});
