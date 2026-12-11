import desktopConfig from './playwright.config';
import { defineConfig } from '@playwright/test';

export default defineConfig(desktopConfig, {
  testIgnore: [],
  testDir: '.',
  testMatch: [
    'integrated-terminal-windows.e2e.ts',
    'windows-titlebar.e2e.ts',
    'updater-operation-recovery.e2e.ts',
    'updater-dirty-notebook.e2e.ts',
    'updater-install-intent-lineage.e2e.ts',
    'translation-native-clipboard.e2e.ts',
  ],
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
