// @electron-lane linux
import { test, expect } from './electron-fixtures';

test.describe('test-bridge-prod-gate (dev)', () => {
  test('window.__test is defined in dev / --mode test build', async ({ page }) => {
    const bridge = await page.evaluate(() => {
      const t = (window as unknown as { __test?: Record<string, unknown> }).__test;
      return {
        type: typeof t,
        keys: t ? Object.keys(t).sort() : [],
      };
    });

    expect(bridge.type).toBe('object');
    expect(bridge.keys).toEqual(expect.arrayContaining(['openFile', 'getCanvasState']));
  });
});
