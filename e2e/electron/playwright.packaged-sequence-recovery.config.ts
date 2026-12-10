import { defineConfig } from '@playwright/test';
import packagedConfig from './playwright.packaged.config';

export default defineConfig({
  ...packagedConfig,
  testMatch: 'damaged-sequence-recovery-packaged.qualification.ts',
  timeout: 240_000,
  expect: { ...packagedConfig.expect, timeout: 30_000 },
  outputDir: '../../test-results/packaged-sequence-recovery',
});
