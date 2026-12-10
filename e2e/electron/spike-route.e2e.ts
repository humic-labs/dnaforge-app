// @electron-lane linux
import { test, expect } from './electron-fixtures';

test.describe('page.route() in Electron', () => {
  test('intercepts static fetch', async ({ page }) => {
    let intercepted = false;
    await page.route('**/test-intercept', async (route) => {
      intercepted = true;
      await route.fulfill({ status: 200, body: 'intercepted' });
    });
    const result = await page.evaluate(async () => {
      const res = await fetch('https://api.example.com/test-intercept');
      return res.text();
    });
    expect(result).toBe('intercepted');
    expect(intercepted).toBe(true);
  });

  test('intercepts streaming SSE response', async ({ page }) => {
    await page.route('**/test-stream', async (route) => {
      const sseBody = [
        'event: content_block_delta',
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello"}}',
        '',
        'event: message_stop',
        'data: {"type":"message_stop"}',
        '',
      ].join('\n');
      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
        body: sseBody,
      });
    });
    const chunks = await page.evaluate(async () => {
      const res = await fetch('https://api.example.com/test-stream');
      return res.text();
    });
    expect(chunks).toContain('Hello');
  });
});
