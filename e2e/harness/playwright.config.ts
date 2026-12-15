import { defineConfig, devices } from '@playwright/test';
import { resolve } from 'path';

// Browser-mode specs for the renderer's ?harness= pages. They need a running renderer dev server
// (Vite serves the workspace sources some specs import), for example:
//   pnpm --dir apps/desktop exec vite --config vite.renderer.config.ts --mode test \
//     --host 127.0.0.1 --port 4310 --strictPort
//   PLAYWRIGHT_DESKTOP_URL=http://127.0.0.1:4310 npx playwright test --config e2e/harness/playwright.config.ts
const desktopUrl = process.env.PLAYWRIGHT_DESKTOP_URL;
if (!desktopUrl) {
  throw new Error(
    'PLAYWRIGHT_DESKTOP_URL must point at a running renderer dev server. Start one with\n' +
      '  pnpm --dir apps/desktop exec vite --config vite.renderer.config.ts --mode test --host 127.0.0.1 --port 4310 --strictPort\n' +
      'then run\n' +
      '  PLAYWRIGHT_DESKTOP_URL=http://127.0.0.1:4310 npx playwright test --config e2e/harness/playwright.config.ts'
  );
}

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.e2e.ts',
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  outputDir: resolve(__dirname, '../../test-results/harness'),

  use: {
    baseURL: desktopUrl,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    actionTimeout: 10000,
    navigationTimeout: 15000,
  },

  projects: [
    {
      name: 'harness-logic',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          args: [
            '--enable-webgl',
            '--use-gl=angle',
            ...(process.env.PLAYWRIGHT_GPU_AVAILABLE === '1'
              ? ['--use-angle=metal']
              : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
          ],
        },
      },
      timeout: 60000,
    },
  ],
});
