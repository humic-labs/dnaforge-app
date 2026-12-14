import { defineConfig } from '@playwright/test';
import { resolve } from 'path';

const skipTier2 = process.env.SKIP_TIER2 === '1';

if (skipTier2) {
  // eslint-disable-next-line no-console
  console.log('[tier2] SKIP_TIER2=1 set — no projects registered. Tests are effectively skipped.');
}

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.e2e.ts',
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: resolve(__dirname, '../../test-results/electron-perf'),
  globalSetup: skipTier2 ? undefined : './globalSetup.ts',

  use: {
    screenshot: 'off',
    trace: 'retain-on-failure',
    actionTimeout: 15000,
  },

  projects: skipTier2
    ? []
    : [
        {
          name: 'electron-perf',
          timeout: 180_000,
        },
      ],
});
