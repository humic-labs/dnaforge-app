import '../helpers/register-workspace-package-sources.cjs';
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'integrated-terminal-windows.e2e.ts',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  retries: 0,
  workers: 1,
  forbidOnly: true,
  reporter: [
    ['list'],
    ['json', { outputFile: '../../test-results/terminal-windows/results.json' }],
  ],
  use: { trace: 'retain-on-failure', actionTimeout: 15_000 },
  outputDir: '../../test-results/terminal-windows',
});
