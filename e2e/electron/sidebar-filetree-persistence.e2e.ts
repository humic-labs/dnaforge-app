// @electron-lane linux
import { ELECTRON_MAIN, BUILD_ENV_LOCAL } from './helpers/electron-application-paths';
import { test, expect, _electron, type ElectronApplication, type Page } from '@playwright/test';
import { join, basename } from 'path';
import { mkdirSync, writeFileSync, rmSync, existsSync, unlinkSync, cpSync } from 'fs';
import { homedir } from 'os';

const TEST_API_PORT = '8099';

const TEST_ROOT = join(homedir(), '.waypoint-test');
const FIXTURE_GB = join(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb');

function launchEnv(): NodeJS.ProcessEnv {
  const { DESKTOP_DEV_PORT: _unused, ...rest } = process.env;
  return rest;
}

function createNestedWorkspace(name: string): string {
  mkdirSync(TEST_ROOT, { recursive: true });
  const dir = join(TEST_ROOT, `e2e1690-${name}-${process.pid}-${Date.now()}`);
  mkdirSync(join(dir, 'level-1', 'level-2'), { recursive: true });
  cpSync(FIXTURE_GB, join(dir, basename(FIXTURE_GB)));
  writeFileSync(join(dir, 'level-1', 'one.txt'), 'one\n');
  writeFileSync(join(dir, 'level-1', 'level-2', 'two.txt'), 'two\n');
  return dir;
}

async function launchElectron(userDataDir: string, workspaceDir: string) {
  return _electron.launch({
    args: [
      '--password-store=basic',
      ...(process.env.CI ? ['--no-sandbox'] : []),
      ELECTRON_MAIN,
      `--workspace=${workspaceDir}`,
      `--user-data-dir=${userDataDir}`,
      '--e2e',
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

async function openWorkspace(app: ElectronApplication, workspaceDir: string): Promise<Page> {
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });

  await page.waitForFunction(
    () =>
      typeof (window as unknown as { __test?: { mountFolderInPlace?: unknown } }).__test
        ?.mountFolderInPlace === 'function',
    null,
    { timeout: 30_000 }
  );
  await page.evaluate(async (wsPath) => {
    const bridge = (
      window as unknown as { __test: { mountFolderInPlace: (path: string) => Promise<void> } }
    ).__test;
    await bridge.mountFolderInPlace(wsPath);
  }, workspaceDir);
  await page.waitForFunction(
    (wsPath) => {
      const bridge = (window as unknown as { __test?: { getWorkspaceRootPaths?: () => string[] } })
        .__test;
      return bridge?.getWorkspaceRootPaths?.().includes(wsPath) ?? false;
    },
    workspaceDir,
    { timeout: 30_000 }
  );
  return page;
}

function row(page: Page, absPath: string) {
  return page.locator(`[data-testid="file-tree-item"][data-entry-path="${absPath}"]`);
}

async function expandRow(page: Page, absPath: string) {
  const target = row(page, absPath);
  await expect(target).toBeVisible({ timeout: 30_000 });
  await expect(target).toHaveAttribute('aria-expanded', 'false');
  await target.click();
  await expect(target).toHaveAttribute('aria-expanded', 'true', { timeout: 15_000 });
}

function prepareUserData(name: string): string {
  mkdirSync(TEST_ROOT, { recursive: true });
  const dir = join(TEST_ROOT, `e2e1690-ud-${name}-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.welcome-seen'), new Date().toISOString());
  writeFileSync(BUILD_ENV_LOCAL, `API_PORT=${TEST_API_PORT}\n`);
  return dir;
}

test.describe('sidebar + file tree persistence (real Electron)', () => {
  test('session: the tree is NOT torn down by a sidebar tool switch', async () => {
    const workspaceDir = createNestedWorkspace('session');
    const userDataDir = prepareUserData('session');
    let app: ElectronApplication | null = null;
    try {
      app = await launchElectron(userDataDir, workspaceDir);
      const page = await openWorkspace(app, workspaceDir);

      const l1 = join(workspaceDir, 'level-1');
      const l2 = join(workspaceDir, 'level-1', 'level-2');
      await expandRow(page, l1);
      await expandRow(page, l2);
      await expect(row(page, join(l2, 'two.txt'))).toBeVisible({ timeout: 15_000 });

      const scroller = page.locator('[data-testid="file-browser-scroll-container"]');
      await scroller.evaluate((el) => {
        (el as HTMLElement & { __e2e1690?: string }).__e2e1690 = 'scroller';
      });
      await row(page, l2).evaluate((el) => {
        (el as HTMLElement & { __e2e1690?: string }).__e2e1690 = 'deep-row';
      });

      await page.locator('[data-testid="search-button"]').click();
      await page.locator('[data-testid="files-button"]').click();

      await expect(row(page, l1)).toHaveAttribute('aria-expanded', 'true', { timeout: 15_000 });
      await expect(row(page, l2)).toHaveAttribute('aria-expanded', 'true', { timeout: 15_000 });
      await expect(row(page, join(l2, 'two.txt'))).toBeVisible({ timeout: 15_000 });

      expect(
        await scroller.evaluate((el) => (el as HTMLElement & { __e2e1690?: string }).__e2e1690)
      ).toBe('scroller');
      expect(
        await row(page, l2).evaluate((el) => (el as HTMLElement & { __e2e1690?: string }).__e2e1690)
      ).toBe('deep-row');
    } finally {
      if (app) await app.close().catch(() => undefined);
      if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
      rmSync(userDataDir, { recursive: true, force: true });
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  test('relaunch: expansion, sidebar view and width survive quitting the app', async () => {
    const workspaceDir = createNestedWorkspace('relaunch');
    const userDataDir = prepareUserData('relaunch');
    const l1 = join(workspaceDir, 'level-1');
    const l2 = join(workspaceDir, 'level-1', 'level-2');

    let phase1: ElectronApplication | null = null;
    let phase2: ElectronApplication | null = null;
    try {
      phase1 = await launchElectron(userDataDir, workspaceDir);
      const p1 = await openWorkspace(phase1, workspaceDir);

      await expandRow(p1, l1);
      await expandRow(p1, l2);

      const sidebar = p1.locator('[data-testid="files-sidebar"]');
      const startBox = await sidebar.boundingBox();
      expect(startBox).not.toBeNull();
      const startWidth = Math.round(startBox!.width);
      await p1.mouse.move(startBox!.x + startBox!.width, startBox!.y + 200);
      await p1.mouse.down();
      await p1.mouse.move(startBox!.x + startBox!.width + 70, startBox!.y + 200, { steps: 8 });
      await p1.mouse.up();
      await expect
        .poll(async () => Math.round((await sidebar.boundingBox())!.width), { timeout: 10_000 })
        .toBeGreaterThan(startWidth);
      const widenedWidth = Math.round((await sidebar.boundingBox())!.width);

      await phase1.close();
      phase1 = null;

      phase2 = await launchElectron(userDataDir, workspaceDir);
      const p2 = await openWorkspace(phase2, workspaceDir);

      const pageErrors: string[] = [];
      p2.on('pageerror', (err) => pageErrors.push(err.message));
      p2.on('crash', () => pageErrors.push('renderer crashed'));

      await expect(
        p2.locator(`button[role="treeitem"][data-entry-path="${workspaceDir}"]`)
      ).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });

      await expect(row(p2, l1)).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });
      await expect(row(p2, l2)).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });
      await expect(row(p2, join(l2, 'two.txt'))).toBeVisible({ timeout: 30_000 });

      await expect
        .poll(
          async () =>
            Math.round((await p2.locator('[data-testid="files-sidebar"]').boundingBox())!.width),
          { timeout: 15_000 }
        )
        .toBe(widenedWidth);

      expect(pageErrors).toEqual([]);
    } finally {
      if (phase2) await phase2.close().catch(() => undefined);
      if (phase1) await phase1.close().catch(() => undefined);
      if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
      rmSync(userDataDir, { recursive: true, force: true });
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  test('relaunch: a folder deleted while the app was closed is dropped silently', async () => {
    const workspaceDir = createNestedWorkspace('missing');
    const userDataDir = prepareUserData('missing');
    const l1 = join(workspaceDir, 'level-1');
    const l2 = join(workspaceDir, 'level-1', 'level-2');

    let phase1: ElectronApplication | null = null;
    let phase2: ElectronApplication | null = null;
    try {
      phase1 = await launchElectron(userDataDir, workspaceDir);
      const p1 = await openWorkspace(phase1, workspaceDir);
      await expandRow(p1, l1);
      await expandRow(p1, l2);
      await phase1.close();
      phase1 = null;

      rmSync(l2, { recursive: true, force: true });

      phase2 = await launchElectron(userDataDir, workspaceDir);
      const p2 = await openWorkspace(phase2, workspaceDir);

      await expect(row(p2, l1)).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 });
      await expect(row(p2, join(l1, 'one.txt'))).toBeVisible({ timeout: 30_000 });
      await expect(row(p2, l2)).toHaveCount(0);
      await expect(p2.locator('[data-testid="toast-stack-item"]')).toHaveCount(0);
    } finally {
      if (phase2) await phase2.close().catch(() => undefined);
      if (phase1) await phase1.close().catch(() => undefined);
      if (existsSync(BUILD_ENV_LOCAL)) unlinkSync(BUILD_ENV_LOCAL);
      rmSync(userDataDir, { recursive: true, force: true });
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });
});
