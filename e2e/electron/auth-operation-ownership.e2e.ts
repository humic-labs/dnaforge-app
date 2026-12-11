// @electron-lane linux
import { createServer, type Server, type ServerResponse } from 'node:http';
import { test, expect } from './electron-fixtures';

let server: Server;
let pendingVerification: ServerResponse | undefined;
let verificationCount = 0;
const previousOrigin = process.env.WAYPOINT_WEB_BASE_URL;

function completeVerification(response: ServerResponse, sessionId: string): void {
  response.end(
    JSON.stringify({
      access_token: 'fixture-access',
      refresh_token: 'fixture-refresh',
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      account_id: 'ownership-account',
      desktop_session_id: sessionId,
      email: 'scientist@example.com',
      display_name: 'Ownership Scientist',
    })
  );
}

test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    for await (const chunk of request) {
      void chunk;
    }
    response.setHeader('content-type', 'application/json');
    switch (request.url) {
      case '/api/desktop-auth/start':
        response.end(
          JSON.stringify({ ok: true, expires_at: new Date(Date.now() + 600_000).toISOString() })
        );
        return;
      case '/api/desktop-auth/email-start':
        response.end(JSON.stringify({ ok: true, auth_attempt_id: 'ownership-attempt' }));
        return;
      case '/api/desktop-auth/email-verify':
        verificationCount += 1;
        if (verificationCount === 1) pendingVerification = response;
        else completeVerification(response, 'fresh-session');
        return;
      case '/api/desktop-auth/revoke':
        response.end(JSON.stringify({ ok: true }));
        return;
      case '/api/desktop-sync/account/organizations':
        response.end(JSON.stringify({ organizations: [] }));
        return;
      case '/api/desktop-sync/workspaces':
        response.end(JSON.stringify({ workspaces: [] }));
        return;
      default:
        response.statusCode = 404;
        response.end('{}');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing auth fixture address');
  process.env.WAYPOINT_WEB_BASE_URL = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (previousOrigin === undefined) delete process.env.WAYPOINT_WEB_BASE_URL;
  else process.env.WAYPOINT_WEB_BASE_URL = previousOrigin;
});

test('Cancel owns a pending email verification and a fresh sign-in still succeeds', async ({
  isolatedElectronApp,
}, testInfo) => {
  const page = await isolatedElectronApp.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await isolatedElectronApp.evaluate(({ ipcMain, safeStorage }) => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Auth persistence unavailable');
    type Handler = (...args: unknown[]) => Promise<unknown>;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const handler = handlers.get('auth:submitEmailCode');
    if (!handler) throw new Error('Missing production email verification handler');
    const observations = { completed: 0 };
    (
      globalThis as unknown as { authOwnershipObservation: typeof observations }
    ).authOwnershipObservation = observations;
    ipcMain.removeHandler('auth:submitEmailCode');
    ipcMain.handle('auth:submitEmailCode', async (...args) => {
      try {
        return await handler(...args);
      } finally {
        observations.completed += 1;
      }
    });
  });

  const session = () => page.evaluate(() => window.electronAPI.auth.getActiveSession());
  const state = () => page.evaluate(() => window.electronAPI.auth.getState());
  const completed = () =>
    isolatedElectronApp.evaluate(
      () =>
        (globalThis as unknown as { authOwnershipObservation: { completed: number } })
          .authOwnershipObservation.completed
    );
  const submit = async () => {
    await page.getByTestId('account-button').click();
    await page.getByTestId('account-sign-in').click();
    await page.getByTestId('auth-email-input').fill('scientist@example.com');
    await page.getByTestId('auth-email-submit').click();
    await page.getByTestId('auth-code-input').fill('123456');
    await page.getByTestId('auth-code-submit').click();
  };

  await submit();
  await expect.poll(() => verificationCount).toBe(1);
  await expect.poll(state).toMatchObject({ status: 'exchanging' });
  await testInfo.attach('pending-verification', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.getByTestId('auth-cancel').click();
  await expect.poll(state).toMatchObject({ status: 'signed-out' });
  expect(pendingVerification).toBeDefined();
  completeVerification(pendingVerification!, 'cancelled-session');
  await expect.poll(completed).toBe(1);
  expect(await session()).toBeNull();
  expect(await state()).toMatchObject({ status: 'signed-out' });
  await expect(page.getByTestId('auth-flow-host')).toHaveCount(0);
  await testInfo.attach('cancelled-result', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  await submit();
  await expect.poll(completed).toBe(2);
  await expect
    .poll(session)
    .toMatchObject({ accountId: 'ownership-account', desktopSessionId: 'fresh-session' });
  await expect.poll(state).toMatchObject({ status: 'signed-in' });
  expect(errors).toEqual([]);
  await testInfo.attach('auth-ownership-result', {
    body: JSON.stringify({
      verificationCount,
      completed: await completed(),
      session: await session(),
      state: await state(),
      errors,
    }),
    contentType: 'application/json',
  });
  await testInfo.attach('fresh-sign-in', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});
