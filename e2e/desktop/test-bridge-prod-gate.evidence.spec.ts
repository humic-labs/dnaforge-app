import { test, expect } from './base-fixtures';

test('@evidence window.__test is mounted in Vite dev (DEV=true)', async ({ desktopPage }) => {
  const bridge = await desktopPage.evaluate(() => {
    const t = (window as unknown as { __test?: Record<string, unknown> }).__test;
    return {
      type: typeof t,
      keys: t ? Object.keys(t).sort() : [],
    };
  });

  expect(bridge.type).toBe('object');
  expect(bridge.keys).toEqual(expect.arrayContaining(['openFile', 'getCanvasState']));
});
