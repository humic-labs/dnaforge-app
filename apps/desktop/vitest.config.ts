import { desktopSourceAliases } from './scripts/lib/desktop-source-aliases.mjs';
import { defineConfig } from 'vitest/config';
import { assemblyCatalogExclusions } from './scripts/assembly-catalog-tests.mjs';
import {
  createRendererDefines,
  testRendererDefineValues,
} from './src/shared/renderer-build-defines';

export default defineConfig({
  define: createRendererDefines(testRendererDefineValues({ appVersion: '1.0.0' })),
  resolve: {
    alias: desktopSourceAliases(__dirname, 'unit'),
    dedupe: ['react', 'react-dom'],
  },
  test: {
    runner: './scripts/assembly-corpus-test-runner.mjs',
    globals: true,
    environment: 'node',

    environmentMatchGlobs: [
      ['**/*.test.tsx', 'jsdom'],
      ['src/features/page/hooks/useNotebookFileWatcher.test.ts', 'jsdom'],
      ['src/features/sequence/hooks/useFileWatcher.test.ts', 'jsdom'],
    ],
    include: ['src/**/*.test.{ts,tsx}', '../../e2e/helpers/**/*.test.ts'],
    exclude: ['src/features/ai/__tests__/integration/**/*.test.ts', ...assemblyCatalogExclusions()],

    globalSetup: ['./vitest.globalSetup.mjs'],
    setupFiles: ['./src/test/setup.ts'],

    testTimeout: process.env.CI ? 20000 : 5000,
    retry: 0,
    pool: 'forks',
    maxWorkers: 2,
    minWorkers: 1,
    poolOptions: { forks: { maxForks: 2, minForks: 1 } },
  },
});
