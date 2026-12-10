import type { ElectronApplication } from '@playwright/test';

export const updateIPC = {
  async clearDownloaded(electronApp: ElectronApplication) {
    await electronApp.evaluate(() => {
      const bridge = (
        globalThis as unknown as {
          __waypointTest?: { setUpdateDownloaded(value: boolean): void };
        }
      ).__waypointTest;
      if (!bridge) throw new Error('Main-process update test bridge is unavailable');
      bridge.setUpdateDownloaded(false);
    });
  },

  async sendAvailable(electronApp: ElectronApplication, version = '2.0.0') {
    await electronApp.evaluate(({ BrowserWindow }, v) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('update:available', {
        version: v,
      });
    }, version);
  },

  async sendDownloaded(electronApp: ElectronApplication, version = '2.0.0') {
    await electronApp.evaluate(({ BrowserWindow }, v) => {
      const testBridge = (
        globalThis as unknown as {
          __waypointTest?: { setUpdateDownloaded: (value: boolean, version: string) => void };
        }
      ).__waypointTest;
      if (!testBridge) {
        throw new Error('Main-process update test bridge is unavailable');
      }

      testBridge.setUpdateDownloaded(true, v);
      BrowserWindow.getAllWindows()[0]?.webContents.send('update:downloaded', {
        version: v,
      });
    }, version);
  },

  async sendProgress(electronApp: ElectronApplication, percent: number) {
    await electronApp.evaluate(({ BrowserWindow }, p) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('update:progress', {
        percent: p,
        bytesPerSecond: 1024,
      });
    }, percent);
  },

  async sendError(
    electronApp: ElectronApplication,
    message: string,
    stage: 'check' | 'download',
    reason?: 'no-manifest' | 'network' | 'unknown'
  ) {
    await electronApp.evaluate(
      ({ BrowserWindow }, payload) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('update:error', payload);
      },
      { message, stage, isManual: true, ...(reason ? { reason } : {}) }
    );
  },
};
