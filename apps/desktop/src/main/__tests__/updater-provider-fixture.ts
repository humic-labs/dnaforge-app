import { vi } from 'vitest';

export const updaterEvents = new Map<string, (...args: unknown[]) => void>();
export const mockAutoUpdater = {
  checkForUpdates: vi.fn().mockResolvedValue(null),
  downloadUpdate: vi.fn().mockResolvedValue([]),
  quitAndInstall: vi.fn(),
  setFeedURL: vi.fn(),
  on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
    updaterEvents.set(event, listener);
  }),
  removeListener: vi.fn(),
  isUserWithinRollout: vi.fn().mockResolvedValue(true),
  autoDownload: true,
  autoInstallOnAppQuit: true,
  allowPrerelease: false,
  allowDowngrade: false,
  disableWebInstaller: false,
};

vi.mock('electron-updater', () => ({
  default: { autoUpdater: mockAutoUpdater },
  autoUpdater: mockAutoUpdater,
}));
