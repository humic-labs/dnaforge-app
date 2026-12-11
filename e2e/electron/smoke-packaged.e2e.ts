// @electron-lane manual: runs against a packaged app build named by WAYPOINT_APP_PATH

import { test, expect, _electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { join } from 'path';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';

const APP_PATH = process.env.WAYPOINT_APP_PATH;

function resolveExecutable(appPath: string): string {
  if (process.platform === 'darwin') {
    return join(appPath, 'Contents', 'MacOS', 'DNAForge');
  }
  return appPath;
}

async function launchApp() {
  if (!APP_PATH) {
    throw new Error(
      'WAYPOINT_APP_PATH not set. Point it at the built .app:\n' +
        '  WAYPOINT_APP_PATH=apps/desktop/dist-electron/mac-arm64/DNAForge.app'
    );
  }

  const executablePath = resolveExecutable(APP_PATH);
  const userData = mkdtempSync(join(tmpdir(), 'waypoint-smoke-'));

  const app = await _electron.launch({
    executablePath,
    args: [`--user-data-dir=${userData}`, ...(process.env.CI ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      ELECTRON_DISABLE_GPU: '1',
      NODE_ENV: 'test',
    },
    timeout: 120000,
  });

  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');

  return { app, page };
}

test.describe('Packaged App Smoke Tests', () => {
  test.skip(
    !APP_PATH || process.platform !== 'darwin',
    'packaged-app smoke tests — needs WAYPOINT_APP_PATH and macOS host'
  );

  let app: ElectronApplication | undefined;
  let page: Page;

  test.beforeAll(async () => {
    if (!APP_PATH || process.platform !== 'darwin') return;
    ({ app, page } = await launchApp());
  });

  test.afterAll(async () => {
    await app?.close();
  });

  async function apiUrl(): Promise<string> {
    return page.evaluate(() => window.electronAPI.config.getApiUrl());
  }

  async function fetchSidecarJson<T>(path: string): Promise<T> {
    const baseUrl = await apiUrl();
    return page.evaluate(
      async ({ baseUrl: base, path: endpoint }) => {
        const response = await fetch(`${base.replace(/\/+$/, '')}${endpoint}`);
        if (!response.ok) {
          throw new Error(`Sidecar request failed: ${response.status} ${response.statusText}`);
        }
        return response.json() as Promise<T>;
      },
      { baseUrl, path }
    );
  }

  test('app launches without crash', async () => {
    await page.waitForSelector('body', { timeout: 30000 });

    const title = await page.title();
    expect(title).toBeTruthy();
  });

  test('sidecar health check passes', async () => {
    await expect(async () => {
      const status = await page.evaluate(async () => {
        try {
          const baseUrl = await window.electronAPI.config.getApiUrl();
          const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`);
          if (response.ok) return 'ready';
          return 'not-ready';
        } catch {
          return 'not-ready';
        }
      });
      expect(status).toBe('ready');
    }).toPass({ timeout: 90000, intervals: [2000] });
  });

  test('bundled binaries are found by sidecar', async () => {
    await expect(async () => {
      const ok = await page.evaluate(async () => {
        try {
          const baseUrl = await window.electronAPI.config.getApiUrl();
          const r = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`);
          return r.ok;
        } catch {
          return false;
        }
      });
      expect(ok).toBe(true);
    }).toPass({ timeout: 90000, intervals: [2000] });

    const status = await fetchSidecarJson<{
      capabilities: Array<{ id: string; status: string }>;
    }>('/toolbox/status');

    expect(status.capabilities).toBeDefined();
    expect(status.capabilities.length).toBeGreaterThan(0);

    const hasNonError = status.capabilities.some((c) => c.status !== 'error');
    expect(hasNonError).toBe(true);
  });

  test('MAFFT binary is available', async () => {
    await expect(async () => {
      const ok = await page.evaluate(async () => {
        try {
          const baseUrl = await window.electronAPI.config.getApiUrl();
          const r = await fetch(`${baseUrl.replace(/\/+$/, '')}/health`);
          return r.ok;
        } catch {
          return false;
        }
      });
      expect(ok).toBe(true);
    }).toPass({ timeout: 90000, intervals: [2000] });

    const status = await fetchSidecarJson<{
      capabilities: Array<{ id: string; status: string }>;
    }>('/toolbox/status');

    const mafft = status.capabilities.find((c) => c.id === 'alignment' || c.id === 'mafft');
    if (mafft) {
      expect(mafft.status).not.toBe('error');
      expect(mafft.status).not.toBe('unavailable');
    }
  });
});
