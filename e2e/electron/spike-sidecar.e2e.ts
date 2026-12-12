// @electron-lane linux
import { ELECTRON_E2E_API_PORT, test, expect } from './electron-fixtures';

test('sidecar starts and becomes healthy', async ({ electronApp, page }) => {
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
      timeout: 45_000,
      intervals: [250, 500, 1_000],
    })
    .toBe('ready');

  const status = await electronApp.evaluate(async (_electron, apiPort) => {
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    for (let i = 0; i < 90; i++) {
      try {
        const res = await fetch(`${apiUrl}/health`, {
          signal: AbortSignal.timeout(2000),
        });
        if (res.ok) return 'ready';
      } catch {}
      await new Promise((r) => setTimeout(r, 500));
    }
    return 'timeout';
  }, ELECTRON_E2E_API_PORT);
  expect(status).toBe('ready');
});
