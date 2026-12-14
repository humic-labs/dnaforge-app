// @electron-lane linux
import { test, expect } from './electron-fixtures';

test('signed-out desktop included allowance is unavailable through the real preload', async ({
  page,
}) => {
  expect(await page.evaluate(() => window.electronAPI.auth.getActiveSession())).toBeNull();
  const result = await page.evaluate(() => window.electronAPI.hostedAi.readIncludedAllowance());
  expect(result).toEqual({
    status: 'unavailable',
    code: expect.stringMatching(/^(not_configured|signed_out)$/),
  });
  expect(result).not.toHaveProperty('remainingIncludedMicros');
});
