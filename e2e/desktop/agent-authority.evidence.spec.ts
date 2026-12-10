import { join } from 'node:path';
import { expect, test } from './evidence-fixtures';

test('@evidence local tool policy uses an explicit caller and preserves grant refusal', async ({
  desktopPage,
  evidenceScreenshotDir,
}) => {
  let revoked = false;
  let callerRequests = 0;
  await desktopPage.route('**/mcp/caller', async (route) => {
    callerRequests += 1;
    await route.fulfill({
      status: revoked ? 401 : 200,
      json: revoked
        ? {
            ok: false,
            error: { code: 'GRANT_REVOKED', message: 'Grant revoked.', retriable: false },
          }
        : {
            ok: true,
            caller: {
              agentIdentityId: 'browser-fixture',
              effectiveCapabilities: ['read-workspace'],
            },
          },
    });
  });
  const readWorkspace = () =>
    desktopPage.evaluate(async () => {
      const modulePath = '/src/features/ai/orchestration/hosted-policy-tools.ts';
      const { dispatchLocally } = await import(/* @vite-ignore */ modulePath);
      try {
        return { ok: true, result: await dispatchLocally('get_workspace', {}, {}) };
      } catch (error) {
        return { ok: false, code: (error as { code?: string }).code };
      }
    });
  expect(await readWorkspace()).toMatchObject({
    ok: true,
    result: { folders: expect.any(Array), panels: expect.any(Array) },
  });
  revoked = true;
  expect(await readWorkspace()).toEqual({ ok: false, code: 'GRANT_REVOKED' });
  expect(callerRequests).toBe(2);
  await desktopPage.screenshot({
    path: join(evidenceScreenshotDir, 'agent-authority-browser.png'),
  });
});
