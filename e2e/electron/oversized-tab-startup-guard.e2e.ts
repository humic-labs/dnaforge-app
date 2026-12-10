// @electron-lane linux
import { ELECTRON_MAIN, BUILD_ENV_LOCAL } from './helpers/electron-application-paths';
import { test, expect, _electron, type ElectronApplication } from '@playwright/test';
import { join } from 'path';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  openSync,
  ftruncateSync,
  closeSync,
  rmSync,
  existsSync,
  unlinkSync,
} from 'fs';
import { homedir } from 'os';
import { ELECTRON_E2E_API_PORT } from './helpers/e2e-api-port';

const TEST_API_PORT = ELECTRON_E2E_API_PORT;

const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');

const FIXTURE_ROOT = join(homedir(), '.waypoint-test', 'oversized-fixtures');
const HARD_CAP = 256 * 1024 * 1024;
const FIXTURE_SIZE = 300 * 1024 * 1024;

function launchEnv(): NodeJS.ProcessEnv {
  const { DESKTOP_DEV_PORT: _unused, ...rest } = process.env;
  return rest;
}

function createSparseFile(path: string, size: number): void {
  mkdirSync(FIXTURE_ROOT, { recursive: true });
  const fd = openSync(path, 'w');
  try {
    ftruncateSync(fd, size);
  } finally {
    closeSync(fd);
  }
}

async function launchElectron(userDataDir: string): Promise<ElectronApplication> {
  return _electron.launch({
    args: [
      ELECTRON_MAIN,
      `--user-data-dir=${userDataDir}`,
      '--e2e',
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    env: {
      ...launchEnv(),
      ELECTRON_DISABLE_GPU: '1',
      NODE_ENV: 'test',
      WAYPOINT_TEST: '1',
    },
    timeout: 30_000,
  });
}

test('persisted oversized tab is deferred on startup', async () => {
  expect(FIXTURE_SIZE).toBeGreaterThan(HARD_CAP);

  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'oversize-startup-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  const fixturePath = join(FIXTURE_ROOT, `oversize-${process.pid}-${Date.now()}.gb`);
  createSparseFile(fixturePath, FIXTURE_SIZE);

  let phase1: ElectronApplication | null = null;
  let phase2: ElectronApplication | null = null;
  try {
    phase1 = await launchElectron(userDataDir);
    const phase1Page = await phase1.firstWindow();
    await phase1Page.waitForLoadState('domcontentloaded');
    await phase1Page.waitForSelector('body', { timeout: 20_000 });

    await phase1Page.evaluate(
      ({ fixture }) => {
        const state = {
          state: {
            panels: {
              main: {
                id: 'main',
                tabs: [
                  {
                    id: 'phase1-tab',
                    type: 'sequence',
                    entityId: fixture,
                    label: fixture.split('/').pop() ?? 'oversize.gb',
                  },
                ],
                activeTabId: 'phase1-tab',
              },
            },
            layout: { type: 'panel', panelId: 'main' },
            focusedPanelId: 'main',
          },
          version: 1,
        };
        localStorage.setItem('waypoint-desktop-canvas', JSON.stringify(state));
      },
      { fixture: fixturePath }
    );
    await phase1.close();
    phase1 = null;

    phase2 = await launchElectron(userDataDir);
    const phase2Page = await phase2.firstWindow();
    await phase2Page.waitForLoadState('domcontentloaded');

    const pageErrors: string[] = [];
    phase2Page.on('pageerror', (err) => pageErrors.push(err.message));
    phase2Page.on('crash', () => pageErrors.push('renderer crashed'));

    await phase2Page.waitForSelector('[data-testid="files-button"]', {
      timeout: 20_000,
    });

    await phase2Page.waitForFunction(
      () => {
        const ts = (
          window as unknown as {
            __test?: { getCanvasStore?: () => { oversizeScanComplete: boolean } };
          }
        ).__test;
        return ts?.getCanvasStore?.()?.oversizeScanComplete === true;
      },
      { timeout: 10_000 }
    );

    const targetTabLoadStatus = await phase2Page.evaluate((target) => {
      const ts = (
        window as unknown as {
          __test?: {
            getCanvasStore?: () => {
              panels: Record<string, { tabs: Array<{ entityId: string; loadStatus?: string }> }>;
            };
          };
        }
      ).__test;
      const store = ts?.getCanvasStore?.();
      if (!store) return null;
      for (const panel of Object.values(store.panels)) {
        const tab = panel.tabs.find((t) => t.entityId === target);
        if (tab) return tab.loadStatus ?? null;
      }
      return null;
    }, fixturePath);
    expect(targetTabLoadStatus).toBe('deferred-oversized');

    expect(pageErrors).toEqual([]);
  } finally {
    if (phase2) await phase2.close().catch(() => undefined);
    if (phase1) await phase1.close().catch(() => undefined);
    if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
    rmSync(userDataDir, { recursive: true, force: true });
    if (existsSync(fixturePath)) {
      try {
        unlinkSync(fixturePath);
      } catch {}
    }
  }
});
