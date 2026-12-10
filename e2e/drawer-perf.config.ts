import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '**/drawer-perf.spec.ts',
  workers: 1,
  timeout: 60000,
  use: {
    baseURL: process.env.PLAYWRIGHT_DESKTOP_URL || 'http://localhost:1426',
    ...devices['Desktop Chrome'],
  },
  reporter: [['list']],
});
