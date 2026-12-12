import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { defineConfig, devices } from '@playwright/test';

// quarantine.json lists specs the CI suite skips, each with an owner, a reason and a
// date. Outside the suite (DNAFORGE_E2E_SUITE unset) a quarantined spec still runs.
function quarantinedSpecs(): string[] {
  if (process.env.DNAFORGE_E2E_SUITE !== '1') return [];
  const file = join(__dirname, 'quarantine.json');
  const { version, specs } = JSON.parse(readFileSync(file, 'utf8'));
  if (version !== 1 || typeof specs !== 'object' || specs === null)
    throw new Error('e2e/desktop/quarantine.json must be { "version": 1, "specs": { ... } }');
  for (const [spec, entry] of Object.entries<Record<string, unknown>>(specs)) {
    if (!existsSync(join(__dirname, '../..', spec)))
      throw new Error(`e2e/desktop/quarantine.json: ${spec} does not exist`);
    for (const field of ['owner', 'reason', 'since'])
      if (typeof entry?.[field] !== 'string' || !(entry[field] as string).trim())
        throw new Error(`e2e/desktop/quarantine.json: ${spec} needs a ${field}`);
  }
  return Object.keys(specs).map((spec) => `**/${spec}`);
}

const desktopUrl = process.env.PLAYWRIGHT_DESKTOP_URL;
const webServerHealthUrl =
  desktopUrl && process.env.E2E_HOSTED_WORKSPACE_HARNESS === '1'
    ? new URL('/hosted.html', desktopUrl).toString()
    : desktopUrl;
if (!desktopUrl && !process.env.CI) {
  console.warn(
    '\n⚠️  PLAYWRIGHT_DESKTOP_URL not set.\n' +
      '   Set it to your worktree dev server URL.\n' +
      '   Example: PLAYWRIGHT_DESKTOP_URL=http://localhost:3102 npx playwright test --config e2e/desktop/playwright.config.ts\n'
  );
}

export default defineConfig({
  testDir: '.',
  globalSetup: './global-setup.ts',

  testIgnore: ['**/perf-*.spec.ts', ...quarantinedSpecs()],

  workers: 2,

  forbidOnly: !!process.env.CI,
  retries: 0,

  reporter: [['list'], ['html', { open: 'never' }]],

  use: {
    baseURL: desktopUrl || 'http://localhost:1420',

    screenshot: 'only-on-failure',

    trace: 'on-first-retry',

    actionTimeout: 10000,
    navigationTimeout: 15000,
  },

  projects: [
    {
      name: 'desktop',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            '--enable-webgl',
            '--use-gl=angle',
            '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader',
          ],
        },
      },
      grepInvert: /@real-api|@live-provider|@ai-eval|@evidence|@live-smoke|@snapshot/,
      timeout: process.env.CI ? 60000 : 30000,
    },
    {
      name: 'real-api',
      use: {
        ...devices['Desktop Chrome'],
        actionTimeout: 30000,
        navigationTimeout: 30000,
      },
      grep: /@real-api/,
      retries: 0,
      timeout: 120000,
    },
    {
      name: 'live-provider',
      use: {
        ...devices['Desktop Chrome'],
        actionTimeout: 30000,
        navigationTimeout: 30000,
        trace: 'off',
        video: 'off',
        screenshot: 'off',
      },
      grep: /@live-provider/,
      retries: 0,
      timeout: 180000,
    },
    {
      name: 'ai-eval',
      use: {
        ...devices['Desktop Chrome'],
        actionTimeout: 30000,
        navigationTimeout: 60000,
      },
      grep: /@ai-eval/,
      retries: 0,
      timeout: 120000,
    },
    {
      name: 'evidence',
      use: {
        ...devices['Desktop Chrome'],
        screenshot: 'on',
        trace: 'retain-on-failure',
        video: 'retain-on-failure',
      },
      grep: /@evidence/,
      retries: 0,
      timeout: 60000,
    },
    {
      name: 'scenario',
      use: {
        ...devices['Desktop Chrome'],
        screenshot: 'only-on-failure',
      },
      grep: /@scenario/,
      timeout: 30000,
    },
    {
      name: 'live-smoke',
      use: {
        ...devices['Desktop Chrome'],
        screenshot: 'on',
      },
      grep: /@live-smoke/,
      retries: 0,
      timeout: 120000,
    },
    {
      name: 'snapshot',
      use: {
        ...devices['Desktop Chrome'],
      },
      grep: /@snapshot/,
      retries: 0,
      timeout: 30000,
    },
  ],

  webServer: desktopUrl
    ? {
        command: 'npm run dev --prefix apps/desktop',
        url: webServerHealthUrl ?? desktopUrl,
        reuseExistingServer: true,
        timeout: 60000,
      }
    : undefined,
});
