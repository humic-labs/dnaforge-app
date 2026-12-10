import '../helpers/register-workspace-package-sources.cjs';
import { defineConfig } from '@playwright/test';
import { testIgnore } from '../../scripts/ci/electron-e2e-roster.cjs';

process.env.DNAFORGE_ANALYTICS_CONSENT_REGIME ??= 'opt_out';

export default defineConfig({
  globalSetup: './check-build.cjs',
  testDir: '.',
  testMatch: '**/*.e2e.ts',
  testIgnore: testIgnore(),
  timeout: 60_000,
  forbidOnly: true,
  retries: 0,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: process.env.CI ? [['blob'], ['line']] : [['list'], ['html', { open: 'never' }]],
  use: {
    screenshot: 'off',
    trace: 'retain-on-failure',
    actionTimeout: 15_000,
  },
  outputDir: '../../test-results/electron',
});
