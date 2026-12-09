import { vi } from 'vitest';
import { createTemporaryProjectElectronPorts } from './temporary-project-electron-ports';

vi.mock('electron', () => {
  const { app, dialog } = createTemporaryProjectElectronPorts();
  return { app, dialog };
});
