// @electron-lane macos-gpu
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, test, expect } from '@playwright/test';

test.skip(process.platform !== 'darwin', 'The Team ID cutover bridge is macOS-only.');

const compiledMainDir = join(ELECTRON_APPLICATION_ROOT, 'apps/desktop/out/main');
const cutoverBuildEnabled =
  existsSync(compiledMainDir) &&
  readdirSync(compiledMainDir, { recursive: true, encoding: 'utf8' }).some(
    (file) =>
      file.endsWith('.js') &&
      readFileSync(join(compiledMainDir, file), 'utf8').includes(
        'const MAC_TEAM_ID_CUTOVER_ENABLED = true;'
      )
  );
test.skip(!cutoverBuildEnabled, 'Requires a build with the Team ID cutover marker enabled.');

test('cutover build hard-blocks the old macOS app', async () => {
  const profileRoot = join(homedir(), '.waypoint-test');
  mkdirSync(profileRoot, { recursive: true });
  const profile = mkdtempSync(join(profileRoot, 'mac-team-id-cutover-'));
  const workspace = join(profile, 'workspace');
  mkdirSync(workspace);
  const { DESKTOP_DEV_PORT: _devPort, ELECTRON_RUN_AS_NODE: _runAsNode, ...childEnv } = process.env;
  try {
    const app = await _electron.launch({
      args: [
        '--password-store=basic',
        ...(process.env.CI ? ['--no-sandbox'] : []),
        resolve(compiledMainDir, 'index.js'),
        `--user-data-dir=${profile}`,
        `--workspace=${workspace}`,
        '--e2e',
      ],
      env: { ...childEnv, NODE_ENV: 'test', WAYPOINT_TEST: '1', ELECTRON_DISABLE_GPU: '1' },
      timeout: 30_000,
    });
    try {
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');

      const blocker = page.getByTestId('mac-team-id-cutover-blocker');
      await expect(blocker).toBeVisible({ timeout: 20_000 });
      await expect(
        blocker.getByRole('heading', { name: 'Reinstall DNAForge to continue' })
      ).toBeVisible();
      await expect(blocker).toContainText(
        'Apple has approved our official Developer Account, so you need to reinstall DNAForge from the official link below.'
      );
      await expect(blocker).toContainText('Your local projects will stay on this Mac.');

      const downloadLink = blocker.getByRole('link', {
        name: 'Download the new macOS installer',
      });
      await expect(downloadLink).toHaveAttribute(
        'href',
        'https://www.dnaforge.com/download?source=mac-team-id-cutover'
      );
      await expect(downloadLink).toHaveAttribute('target', '_blank');

      await expect(page.getByTestId('files-button')).toHaveCount(0);
      expect(existsSync(join(profile, 'dnaforge.db'))).toBe(false);
    } finally {
      await app.close();
    }
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});
