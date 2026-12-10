// @electron-lane linux
import { ELECTRON_MAIN, BUILD_ENV_LOCAL } from './helpers/electron-application-paths';
import { test, expect, _electron, type ElectronApplication } from '@playwright/test';
import { join } from 'path';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'fs';
import { homedir } from 'os';

const TEST_API_PORT = '8099';

const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');
const FILE_COUNT = 6;

function launchEnv(): NodeJS.ProcessEnv {
  const { DESKTOP_DEV_PORT: _unused, ...rest } = process.env;
  return rest;
}

async function launchElectron(userDataDir: string): Promise<ElectronApplication> {
  return _electron.launch({
    args: [
      ELECTRON_MAIN,
      `--user-data-dir=${userDataDir}`,
      '--e2e',
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    env: { ...launchEnv(), ELECTRON_DISABLE_GPU: '1', NODE_ENV: 'test', WAYPOINT_TEST: '1' },
    timeout: 30_000,
  });
}

type ProgressEvent = {
  importId: string;
  status: 'scanning' | 'copying' | 'finalizing';
  filesCopied: number;
  totalFiles: number;
  bytesCopied: number;
  totalBytes: number;
};
type ProgressBridge = {
  __test?: { importFolderWithProgress?: (path: string) => Promise<unknown> };
  __prog?: ProgressEvent[];
  electronAPI: { workspace: { onImportProgress: (cb: (e: ProgressEvent) => void) => () => void } };
};

test('folder import emits determinate progress over IPC and cleans up the ghost row', async () => {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-progress-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);

  const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-progress-src-'));
  for (let i = 0; i < FILE_COUNT; i += 1) {
    writeFileSync(join(sourceDir, `seq-${i}.gb`), `LOCUS seq${i} ${100 + i} bp\nORIGIN\n//\n`);
  }

  let app: ElectronApplication | null = null;
  let realUserData = '';
  try {
    app = await launchElectron(userDataDir);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    await page.waitForFunction(
      () => Boolean((window as unknown as ProgressBridge).__test?.importFolderWithProgress),
      null,
      { timeout: 20_000 }
    );

    await page.evaluate(() => {
      const w = window as unknown as ProgressBridge;
      w.__prog = [];
      w.electronAPI.workspace.onImportProgress((e) => w.__prog!.push(e));
    });
    await page.evaluate(
      (src) => (window as unknown as ProgressBridge).__test!.importFolderWithProgress!(src),
      sourceDir
    );

    const events = (await page.evaluate(
      () => (window as unknown as ProgressBridge).__prog ?? []
    )) as ProgressEvent[];
    expect(events.length).toBeGreaterThan(0);
    const copying = events.filter((e) => e.status === 'copying');
    expect(copying.length).toBeGreaterThan(0);
    expect(copying.every((e) => e.totalFiles === FILE_COUNT)).toBe(true);
    const counts = copying.map((e) => e.filesCopied);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect(Math.max(...counts)).toBe(FILE_COUNT);
    expect(new Set(events.map((e) => e.importId)).size).toBe(1);
    expect(events.at(-1)?.status).toBe('finalizing');

    await expect(page.locator('[data-testid="pending-import-row"]')).toHaveCount(0);
    await expect(
      page.locator('[data-testid="file-tree-item"][data-entry-name="seq-0"]').first()
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      page.locator('[data-testid="file-tree-item"][data-entry-name="seq-0.gb"]')
    ).toHaveCount(0);

    realUserData = (await app.evaluate(({ app }) => app.getPath('userData'))) as string;
  } finally {
    if (app) await app.close();
    if (existsSync(BUILD_ENV_LOCAL)) rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
    if (realUserData && existsSync(realUserData))
      rmSync(realUserData, { recursive: true, force: true });
  }
});
