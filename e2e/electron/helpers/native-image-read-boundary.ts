import type { ElectronApplication } from '@playwright/test';

export async function holdImageRead(app: ElectronApplication, path: string) {
  await app.evaluate(({ ipcMain }, target) => {
    type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const original = handlers.get('fs:readFileBounded');
    if (!original) throw new Error('Native bounded image read handler is unavailable');
    let seen = false;
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    ipcMain.removeHandler('fs:readFileBounded');
    ipcMain.handle('fs:readFileBounded', async (event, ...args: unknown[]) => {
      const result = await original(event, ...args);
      if (args[0] === target && !seen) {
        seen = true;
        await pending;
      }
      return result;
    });
    (globalThis as unknown as { imageReadGate: unknown }).imageReadGate = {
      seen: () => seen,
      release,
      restore: () => {
        ipcMain.removeHandler('fs:readFileBounded');
        ipcMain.handle('fs:readFileBounded', original);
        release();
      },
    };
  }, path);
}
export function imageReadControl(app: ElectronApplication, action: 'seen' | 'release' | 'restore') {
  return app.evaluate((_electron, command) => {
    const gate = (
      globalThis as unknown as {
        imageReadGate: { seen(): boolean; release(): void; restore(): void };
      }
    ).imageReadGate;
    if (command !== 'seen') gate[command]();
    return gate.seen();
  }, action);
}
