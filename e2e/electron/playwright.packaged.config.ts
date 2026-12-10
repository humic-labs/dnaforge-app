import '../helpers/register-workspace-package-sources.cjs';
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: [
    '*-packaged.e2e.ts',
    'telemetry-ingestion-canary.e2e.ts',
  ],
  timeout: 120000,
  retries: 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    screenshot: 'off',
    trace: 'retain-on-failure',
    actionTimeout: 30000,
  },
  outputDir: '../../test-results/electron-packaged',
});
