// @electron-lane manual: runs against a packaged app build named by WAYPOINT_APP_PATH
import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeTelemetrySuppressionFence } from '@waypoint/analytics-policy/telemetry-suppression-fence';
import { createTestWorkspace } from './fixtures/git-workspace';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

const root = resolve(__dirname, '../..');
const appPath =
  process.env.WAYPOINT_APP_PATH ?? join(root, 'apps/desktop/dist-electron/mac-arm64/DNAForge.app');

test('packaged startup exposes native Files and a new readiness identity after reload', async () => {
  expect(process.platform, 'This packaged proof requires macOS').toBe('darwin');
  expect(existsSync(appPath), `Build the current package at ${appPath}`).toBe(true);
  const workspace = createTestWorkspace();
  writeFileSync(join(workspace.dir, 'readiness.txt'), 'Packaged native file contents E2E-2692');
  const userData = mkdtempSync(join(homedir(), '.waypoint-test/e2e2692-packaged-'));
  writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());
  writeTelemetrySuppressionFence({
    userDataPath: userData,
    reason: 'packaged_validation_test',
    expiresAtMs: Date.now() + 60 * 60 * 1_000,
  });
  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  try {
    session = await launchPackagedElectronOverCdp({
      executablePath: join(appPath, 'Contents/MacOS/DNAForge'),
      args: [`--user-data-dir=${userData}`, `--workspace=${workspace.dir}`],
      env: {
        DNAFORGE_BACKGROUND_WINDOW: '1',
        HOME: homedir(),
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        TMPDIR: process.env.TMPDIR ?? '/tmp',
      },
      timeoutMs: 90_000,
    });
    const { page } = session;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('crash', () => errors.push('Renderer crashed'));
    await expect
      .poll(() => page.evaluate(() => window.electronAPI.startup.getState()))
      .toMatchObject({
        pageLoaded: true,
        shellReady: true,
      });
    expect(await page.evaluate(() => typeof window.__test)).toBe('undefined');
    const initial = await page.evaluate(() => window.electronAPI.startup.getState());
    await page.getByTestId('files-button').click();
    if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
      await page.getByTestId('files-button').click();
    }
    const file = page.locator('[data-testid="file-tree-item"][data-entry-name="readiness.txt"]');
    await file.dblclick();
    await expect(page.getByText('Packaged native file contents E2E-2692')).toBeVisible();
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => window.electronAPI.startup.getState()))
      .toMatchObject({
        pageLoaded: true,
        shellReady: true,
      });
    const current = await page.evaluate(() => window.electronAPI.startup.getState());
    expect(current.loadId).not.toBe(initial.loadId);
    await expect(page.getByTestId('files-button')).toBeEnabled();
    await expect(page.getByText('Packaged native file contents E2E-2692')).toBeVisible();
    const evidenceDir = join(root, '.evidence/E2E-2692');
    mkdirSync(evidenceDir, { recursive: true });
    await page.screenshot({ path: join(evidenceDir, 'desktop-startup-packaged.png') });
    const bootLog = readFileSync(join(userData, 'logs/main-boot.log'), 'utf8');
    const readyLoads = [...bootLog.matchAll(/renderer_shell_ready load=(\S+)/g)].map(
      (match) => match[1]
    );
    expect(readyLoads).toEqual([initial.loadId, current.loadId]);
    expect(errors).toEqual([]);
  } catch (error) {
    if (session) console.error(session.mainOutput());
    throw error;
  } finally {
    if (session) await session.app.close();
    rmSync(userData, { recursive: true, force: true });
    workspace.cleanup();
  }
});
