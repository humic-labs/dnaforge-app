// @electron-lane manual: runs against a packaged app build named by WAYPOINT_APP_PATH
import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';
import { getRuntimeSourceFingerprint } from '../../apps/desktop/src/main/build-source-fingerprint';
import { writeTelemetrySuppressionFence } from '@waypoint/analytics-policy/telemetry-suppression-fence';

const APP_PATH = process.env.WAYPOINT_APP_PATH;
const EVIDENCE_PATH = resolve(
  process.env.DNAFORGE_EVIDENCE_SCREENSHOT_PATH ?? '.evidence/E2E-2385/release-a-packaged-auth.png'
);

function executablePath(appPath: string): string {
  return process.platform === 'darwin' ? join(appPath, 'Contents', 'MacOS', 'DNAForge') : appPath;
}

test.skip(
  !APP_PATH || !existsSync(APP_PATH) || !['darwin', 'win32'].includes(process.platform),
  'requires a packaged macOS or Windows DNAForge application'
);

test('Release A package pins auth and advertises no Hosted AI route', async () => {
  if (!APP_PATH) throw new Error('WAYPOINT_APP_PATH is required');
  const root = join(homedir(), '.waypoint-test');
  mkdirSync(root, { recursive: true });
  const userDataDir = mkdtempSync(join(root, 'e2e2385-release-a-'));
  writeTelemetrySuppressionFence({
    userDataPath: userDataDir,
    reason: 'packaged_validation_test',
    expiresAtMs: Date.now() + 60 * 60 * 1_000,
  });
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());

  const session = await launchPackagedElectronOverCdp({
    executablePath: executablePath(APP_PATH),
    args: [`--user-data-dir=${userDataDir}`, ...(process.env.CI ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      WAYPOINT_WEB_BASE_URL: 'https://hostile.invalid',
      DNAFORGE_HOSTED_AI_GATEWAY_URL: 'https://hostile.invalid',
      ELECTRON_DISABLE_GPU: '1',
      WAYPOINT_TEST: '1',
    },
    timeoutMs: 120_000,
  });

  try {
    await session.page.waitForLoadState('domcontentloaded');
    await session.page.getByTestId('appbar-right-controls').waitFor({ timeout: 30_000 });
    await expect
      .poll(() => session.mainOutput(), { timeout: 30_000 })
      .toContain('[Sidecar] Health check passed');

    const provenance = await session.page.evaluate(() =>
      window.electronAPI.runtime.getProvenance()
    );
    expect(provenance.isPackaged).toBe(true);
    expect(provenance.buildSourceFingerprint).toBe(
      getRuntimeSourceFingerprint(ELECTRON_APPLICATION_ROOT, 'production')
    );

    expect(await session.page.locator('html').getAttribute('data-dnaforge-hosted-ai-build')).toBe(
      'DNAFORGE_RELEASE_A_HOSTED_RENDERER:disabled'
    );

    expect(
      await session.evaluateMain<boolean>(`(() => {
        const binding = process._linkedBinding('electron_browser_safe_storage');
        const storage = binding.safeStorage ?? binding;
        storage.isEncryptionAvailable = () => true;
        return storage.isEncryptionAvailable() === true;
      })()`)
    ).toBe(true);

    await session.evaluateMain(`(() => {
      globalThis.__e2e2385CapturedAuthUrls = [];
      globalThis.fetch = async (input) => {
        const url = typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
        console.log('E2E2385_AUTH_FETCH', url);
        globalThis.__e2e2385CapturedAuthUrls.push(url);
        return new Response(JSON.stringify({
          ok: true,
          expires_at: new Date(Date.now() + 600000).toISOString()
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      };
      return true;
    })()`);
    await session.page.getByTestId('account-button').click();
    await session.page.getByTestId('account-sign-in').click();
    await expect(session.page.getByTestId('auth-cancel')).toBeVisible();
    await expect
      .poll(async () => {
        const urls = await session.evaluateMain<string[]>('globalThis.__e2e2385CapturedAuthUrls');
        return urls.length;
      })
      .toBeGreaterThan(0);
    const authUrls = await session.evaluateMain<string[]>('globalThis.__e2e2385CapturedAuthUrls');
    expect(authUrls).toContain('https://www.dnaforge.com/api/desktop-auth/start');
    expect(authUrls).not.toContain('https://dnaforge.com/api/desktop-auth/start');
    expect(authUrls.some((url) => url.includes('hostile.invalid'))).toBe(false);

    await session.page.getByTestId('auth-cancel').click();
    await session.page.getByTestId('settings-button').click();
    await expect(session.page.getByTestId('settings-section-ai')).toBeVisible();
    await expect(session.page.getByTestId('settings-ai-research-contribution')).toHaveCount(0);
    await session.page.getByTestId('settings-button').click();

    await session.page.getByTestId('ai-tools-button').click();
    await expect(session.page.getByTestId('chat-composer')).toBeVisible({ timeout: 20_000 });
    await session.page.getByTestId('model-selector-button').click();
    await expect(
      session.page.getByTestId('chat-assistant-route-option-dnaforge-hosted-auto')
    ).toHaveCount(0);
    await expect(
      session.page.getByTestId('chat-assistant-route-option-dnaforge-hosted-deep')
    ).toHaveCount(0);

    mkdirSync(resolve('.evidence/E2E-2385'), { recursive: true });
    await session.page.screenshot({ path: EVIDENCE_PATH, fullPage: false });
    console.log(`PACKAGED_RELEASE_A_AUTH_SCREENSHOT ${EVIDENCE_PATH}`);
  } finally {
    await session.app.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
});
