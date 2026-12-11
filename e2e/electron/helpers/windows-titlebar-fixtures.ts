import { jsonAttachment } from '../../helpers/test-attachments';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { writeTelemetrySuppressionFence } from '@waypoint/analytics-policy/telemetry-suppression-fence';
import { test as base, expect } from '../electron-fixtures';
import { createTestWorkspace } from '../fixtures/git-workspace';
import { launchPackagedElectronOverCdp } from './packaged-electron-cdp';
import {
  titlebarNativeEvaluation,
  type TitlebarNativeEvaluation,
} from './titlebar-native-evaluation';

interface TitlebarApplication {
  page: Page;
  evaluate: TitlebarNativeEvaluation;
}

interface TitlebarFixtures {
  titlebarApp: TitlebarApplication;
  titlebarPage: Page;
}

const windows = base.extend<TitlebarFixtures>({
  // eslint-disable-next-line no-empty-pattern
  titlebarApp: async ({}, use, testInfo) => {
    const executablePath = process.env.DNAFORGE_TERMINAL_ELECTRON;
    if (!executablePath || process.platform !== 'win32')
      throw new Error('Titlebar proof requires the exact native Windows Electron path.');
    const workspace = createTestWorkspace({ name: 'titlebar Windows spaces' });
    const parent = join(homedir(), '.waypoint-test');
    mkdirSync(parent, { recursive: true });
    const userData = mkdtempSync(join(parent, 'titlebar-windows-profile-'));
    writeTelemetrySuppressionFence({
      userDataPath: userData,
      reason: 'packaged_validation_test',
      expiresAtMs: Date.now() + 3_600_000,
    });
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'test',
      WAYPOINT_TEST: '1',
      DNAFORGE_BACKGROUND_WINDOW: '1',
      DNAFORGE_OFFLINE_ANNOTATION: '1',
      POSTHOG_API_KEY: '',
      POSTHOG_HOST: 'http://127.0.0.1:1',
      VITE_POSTHOG_API_KEY: '',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
    let completed = false;
    try {
      session = await launchPackagedElectronOverCdp({
        executablePath,
        args: [
          resolve('apps/desktop/out/main/index.js'),
          `--user-data-dir=${userData}`,
          `--workspace=${workspace.dir}`,
          '--e2e',
        ],
        env,
        timeoutMs: 60_000,
      });
      expect(await session.evaluateMain('process.platform')).toBe('win32');
      expect(
        await session.evaluateMain(
          "process.getBuiltinModule('module').createRequire(process.execPath)('electron').app.getPath('userData')"
        )
      ).toBe(userData);
      await expect(session.page.getByTestId('application-top-bar')).toBeVisible();
      await use({ page: session.page, evaluate: titlebarNativeEvaluation(session.evaluateMain) });
      completed = true;
    } finally {
      if (session) {
        await testInfo.attach('titlebar-main-output', {
          body: session.mainOutput(),
          contentType: 'text/plain',
        });
        const child = session.app.process();
        await session.app.close();
        expect(child.signalCode).toBeNull();
        expect(child.exitCode).toBe(0);
        await expect.poll(() => Boolean(child.stdout?.closed && child.stderr?.closed)).toBe(true);
        await testInfo.attach(
          'titlebar-native-lifecycle',
          jsonAttachment({
            platform: process.platform,
            source: process.env.GITHUB_SHA,
            pid: child.pid,
            exitCode: child.exitCode,
            signalCode: child.signalCode,
            stdoutClosed: child.stdout?.closed,
            stderrClosed: child.stderr?.closed,
          })
        );
        if (completed && testInfo.status === testInfo.expectedStatus) {
          workspace.cleanup();
          rmSync(userData, { recursive: true, force: true });
        }
      }
    }
  },
  titlebarPage: async ({ titlebarApp }, use) => use(titlebarApp.page),
});

const posix = base.extend<TitlebarFixtures>({
  titlebarApp: async ({ electronApp, page }, use) =>
    use({ page, evaluate: electronApp.evaluate.bind(electronApp) }),
  titlebarPage: async ({ titlebarApp }, use) => use(titlebarApp.page),
});

export const test = process.platform === 'win32' ? windows : posix;
export { expect };
