import { vi } from 'vitest';
import { createTemporaryProjectElectronPorts } from './temporary-project-electron-ports';

vi.mock('electron', () => {
  const { ipcMain, app, dialog } = createTemporaryProjectElectronPorts();
  return { ipcMain, app, dialog };
});
