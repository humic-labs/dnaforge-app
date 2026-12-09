import { vi } from 'vitest';

export function createTemporaryProjectElectronPorts() {
  return {
    app: { getPath: () => '/tmp', getVersion: () => 'test' },
    ipcMain: { handle: vi.fn() },
    dialog: { showErrorBox: vi.fn() },
  };
}
