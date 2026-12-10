// @electron-lane linux
import { createServer, type Server } from 'node:http';
import type { Locator } from '@playwright/test';
import { test, expect } from './electron-fixtures';
import { mountRendererWorkspace } from './helpers/renderer-workspace-mount';
import { setWorkspaceIdentityFixture } from './helpers/workspace-identity-fixture';

let server: Server;
let emailStartHits = 0;
const startedFlowNonces: string[] = [];
const startedSsoFlows: Array<{ flowNonce: string; redirectUri: string }> = [];
const startedOAuthFlows: Array<{ flowNonce: string; redirectUri: string; provider: string }> = [];
let revokeHits = 0;
const organizationUpdates: Array<{ displayName: string; slug: string }> = [];
const profileUpdates: Array<Record<string, unknown>> = [];
let rejectOrganizationUpdate = false;
const FIXTURE_ORG_ID = '00000000-0000-4000-8000-00000000a926';

const fixtureOrganization = {
  orgId: FIXTURE_ORG_ID,
  slug: 'fixture-lab',
  displayName: 'Fixture Lab',
  role: 'owner',
  canCreateManagedProjects: true,
  isAdministrator: true,
};

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
  });
}

test.beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server = createServer(async (req, res) => {
      const url = req.url ?? '';
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && url.startsWith('/api/desktop-auth/start')) {
        const body = JSON.parse((await readBody(req)) || '{}');
        if (body.flow_nonce) startedFlowNonces.push(body.flow_nonce);
        res.end(
          JSON.stringify({ ok: true, expires_at: new Date(Date.now() + 600000).toISOString() })
        );
        return;
      }
      if (req.method === 'POST' && url.startsWith('/api/desktop-auth/exchange')) {
        res.end(
          JSON.stringify({
            access_token: 'fake.jwt.token',
            refresh_token: 'fake-refresh',
            token_type: 'Bearer',
            expires_at: new Date(Date.now() + 3600000).toISOString(),
            account_id: 'acct-e2e-1',
            desktop_session_id: 'sess-e2e-1',
            email: 'scientist@example.com',
            display_name: 'Test Scientist',
          })
        );
        return;
      }
      if (req.method === 'POST' && url.startsWith('/api/desktop-auth/sso-url')) {
        const body = JSON.parse((await readBody(req)) || '{}') as {
          flow_nonce?: string;
          redirect_uri?: string;
        };
        if (body.flow_nonce && body.redirect_uri) {
          startedSsoFlows.push({ flowNonce: body.flow_nonce, redirectUri: body.redirect_uri });
        }
        res.end(JSON.stringify({ url: 'https://api.workos.com/sso/authorize?state=fake' }));
        return;
      }
      if (req.method === 'POST' && url.startsWith('/api/desktop-auth/oauth-url')) {
        const body = JSON.parse((await readBody(req)) || '{}') as {
          flow_nonce: string;
          redirect_uri: string;
          provider: string;
        };
        startedOAuthFlows.push({
          flowNonce: body.flow_nonce,
          redirectUri: body.redirect_uri,
          provider: body.provider,
        });
        res.end(JSON.stringify({ url: 'https://accounts.google.com/o/oauth2/v2/auth' }));
        return;
      }
      if (req.method === 'POST' && url.startsWith('/api/desktop-auth/email-start')) {
        emailStartHits += 1;
        res.statusCode = 429;
        res.end(JSON.stringify({ error: 'PROVIDER_RATE_LIMITED', retry_after_seconds: 60 }));
        return;
      }
      if (req.method === 'POST' && url.startsWith('/api/desktop-auth/revoke')) {
        revokeHits += 1;
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'PATCH' && url === '/api/desktop-auth/profile') {
        const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
        profileUpdates.push(body);
        res.end(JSON.stringify({ display_name: 'Test Scientist', avatar_url: null }));
        return;
      }
      if (req.method === 'GET' && url === '/api/desktop-sync/account/organizations') {
        res.end(JSON.stringify({ organizations: [fixtureOrganization] }));
        return;
      }
      if (req.method === 'PATCH' && url === `/api/desktop-sync/organizations/${FIXTURE_ORG_ID}`) {
        const body = JSON.parse(await readBody(req)) as { displayName: string; slug: string };
        organizationUpdates.push(body);
        if (rejectOrganizationUpdate) {
          res.statusCode = 409;
          res.end(JSON.stringify({ error: 'This organization name is unavailable.' }));
          return;
        }
        fixtureOrganization.displayName = body.displayName;
        fixtureOrganization.slug = body.slug;
        res.end(JSON.stringify({ orgId: FIXTURE_ORG_ID, ...body }));
        return;
      }
      if (
        req.method === 'GET' &&
        url.startsWith(`/api/desktop-sync/organizations/${FIXTURE_ORG_ID}/registry/events?`)
      ) {
        res.end(JSON.stringify({ events: [], nextCursor: 0, currentCursor: 0, hasMore: false }));
        return;
      }
      if (
        req.method === 'GET' &&
        url === `/api/desktop-sync/organizations/${FIXTURE_ORG_ID}/registry/sync-health`
      ) {
        res.end(
          JSON.stringify({
            orgId: FIXTURE_ORG_ID,
            cursor: 0,
            entityCount: 0,
            conflictCount: 0,
            replicas: [],
          })
        );
        return;
      }
      if (
        req.method === 'GET' &&
        url.startsWith(`/api/desktop-sync/organizations/${FIXTURE_ORG_ID}/registry?`)
      ) {
        res.end(
          JSON.stringify({
            orgId: FIXTURE_ORG_ID,
            cursor: 0,
            idSchemes: [],
            schemas: [],
            schemaRevisions: [],
            entities: [],
            entityRevisions: [],
            relationships: [],
            placements: [],
          })
        );
        return;
      }
      if (
        req.method === 'GET' &&
        url === `/api/desktop-sync/organizations/${FIXTURE_ORG_ID}/deletion-impact`
      ) {
        res.end(
          JSON.stringify({
            orgId: FIXTURE_ORG_ID,
            projectCount: 0,
            archivedProjectCount: 0,
            registryEntityCount: 0,
            archivedRegistryEntityCount: 0,
            registrySchemaCount: 0,
            registryReplicaCount: 0,
            syncStorageObjectCount: 0,
            syncStorageReservationCount: 0,
            canDelete: true,
          })
        );
        return;
      }
      if (
        req.method === 'GET' &&
        url === `/api/desktop-sync/organizations/${FIXTURE_ORG_ID}/provisioning`
      ) {
        res.end(
          JSON.stringify({
            orgId: FIXTURE_ORG_ID,
            configured: false,
            seatCount: 1,
            seatLimit: null,
          })
        );
        return;
      }
      if (
        req.method === 'GET' &&
        url.startsWith(`/api/desktop-sync/organizations/${FIXTURE_ORG_ID}/audit`)
      ) {
        res.end(JSON.stringify({ events: [], eventTypes: [] }));
        return;
      }
      if (req.method === 'GET' && url === `/api/desktop-sync/organizations/${FIXTURE_ORG_ID}`) {
        res.end(
          JSON.stringify({
            orgId: FIXTURE_ORG_ID,
            slug: fixtureOrganization.slug,
            displayName: fixtureOrganization.displayName,
            viewer: {
              accountId: 'acct-e2e-1',
              role: 'owner',
              canInvite: true,
              canChangeRole: true,
              canRemove: true,
              canEditSettings: true,
              canDelete: true,
              canViewAudit: true,
              canConfigureProvisioning: true,
              isOwner: true,
            },
            members: [
              {
                accountId: 'acct-e2e-1',
                role: 'owner',
                displayName: 'Test Scientist',
                email: 'scientist@example.com',
                joinedAt: '2026-09-24T00:00:00.000Z',
              },
            ],
            invites: [],
          })
        );
        return;
      }
      if (req.method === 'GET' && url === '/api/desktop-sync/workspaces') {
        res.end(JSON.stringify({ workspaces: [] }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      process.env.WAYPOINT_WEB_BASE_URL = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
  delete process.env.WAYPOINT_WEB_BASE_URL;
});

test.afterEach(() => {
  fixtureOrganization.displayName = 'Fixture Lab';
  fixtureOrganization.slug = 'fixture-lab';
  rejectOrganizationUpdate = false;
  organizationUpdates.length = 0;
  profileUpdates.length = 0;
});

test('shared settings profile removes a saved crop through native IPC without restoring its preview', async ({
  isolatedElectronApp,
}) => {
  const page = await isolatedElectronApp.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const previous = startedFlowNonces.length;
  await startSignIn(page);
  const nonce = await waitForNewFlowNonce(previous);
  await isolatedElectronApp.evaluate(({ app }, url) => {
    app.emit('open-url', { preventDefault() {} }, url);
  }, `dnaforge-dev://auth-callback?code=fake-code&flow_nonce=${nonce}`);
  await expect.poll(() => activeAccountId(page)).toBe('acct-e2e-1');
  await page.getByTestId('settings-button').click();
  await page.getByTestId('settings-nav-account').click();
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#338866';
    context.fillRect(0, 0, 64, 64);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByTestId('account-settings-avatar-file').setInputFiles({
    name: 'settings-profile-fixture.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  });
  await expect(page.getByTestId('avatar-crop-accept')).toBeEnabled();
  await page.getByTestId('avatar-crop-accept').click();
  await expect(page.getByTestId('avatar-crop-dialog')).toHaveCount(0);
  const avatar = page.getByTestId('account-settings-avatar').locator('img');
  await expect(avatar).toHaveAttribute('src', /^blob:/);
  expect(profileUpdates).toHaveLength(1);
  expect(profileUpdates[0].avatar_base64).toEqual(expect.any(String));

  await page.getByTestId('account-settings-avatar-clear').click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(avatar).toBeVisible();
  expect(profileUpdates).toHaveLength(1);
  await page.getByTestId('account-settings-avatar-clear').click();
  await page.getByTestId('account-settings-save').click();
  await expect.poll(() => profileUpdates.length).toBe(2);
  expect(profileUpdates[1].clear_avatar).toBe(true);
  await expect(avatar).toHaveCount(0);
  await expect(page.getByTestId('account-settings-save')).toBeDisabled();
  await page.getByTestId('account-settings-display-name').fill('Unsaved name');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(avatar).toHaveCount(0);
  expect(profileUpdates).toHaveLength(2);
  expect(errors).toEqual([]);
});

test('shared settings form saves through native IPC, retains failed drafts, and cancels without a request', async ({
  isolatedElectronApp,
}) => {
  fixtureOrganization.displayName = 'Fixture Lab';
  fixtureOrganization.slug = 'fixture-lab';
  organizationUpdates.length = 0;
  rejectOrganizationUpdate = false;
  const page = await isolatedElectronApp.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const previous = startedFlowNonces.length;
  await startSignIn(page);
  const nonce = await waitForNewFlowNonce(previous);
  await isolatedElectronApp.evaluate(({ app }, url) => {
    app.emit('open-url', { preventDefault() {} }, url);
  }, `dnaforge-dev://auth-callback?code=fake-code&flow_nonce=${nonce}`);
  await expect.poll(() => activeAccountId(page)).toBe('acct-e2e-1');
  await page.getByTestId('account-button').click();
  await page.getByTestId('account-manage-orgs').click();
  const section = page.getByTestId('organization-settings-general');
  await expect(section.getByRole('heading', { name: 'General', exact: true })).toBeVisible();
  const name = page.getByTestId('organization-admin-title');
  await expect(name).toHaveValue('Fixture Lab');
  await expect(page.getByTestId('organization-settings-save')).toBeDisabled();
  await name.fill('Canceled lab');
  await section.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(name).toHaveValue('Fixture Lab');
  expect(organizationUpdates).toEqual([]);

  await name.fill('Shared controls lab');
  await page.getByTestId('organization-settings-save').click();
  await expect
    .poll(() => organizationUpdates)
    .toEqual([{ displayName: 'Shared controls lab', slug: 'fixture-lab' }]);
  await expect(section.getByRole('status')).toHaveText('All changes saved');
  await page.getByTestId('settings-nav-organization-members').click();
  await page.getByTestId('settings-nav-organization-general').click();
  await expect(name).toHaveValue('Shared controls lab');

  rejectOrganizationUpdate = true;
  await name.fill('Rejected lab');
  await page.getByTestId('organization-settings-save').click();
  await expect(page.getByTestId('organization-admin-error')).toBeVisible();
  await expect(name).toHaveValue('Rejected lab');
  expect(fixtureOrganization.displayName).toBe('Shared controls lab');
  await section.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(name).toHaveValue('Shared controls lab');
  await expect(page.getByTestId('organization-admin-error')).toHaveCount(0);
  expect(organizationUpdates).toHaveLength(2);
  expect(errors).toEqual([]);
  rejectOrganizationUpdate = false;
  fixtureOrganization.displayName = 'Fixture Lab';
});

async function sharedFieldStyle(field: Locator) {
  return field.evaluate(async (node) => {
    getComputedStyle(node).backgroundColor;
    await Promise.all(
      node.getAnimations().map((animation) => animation.finished.catch(() => undefined))
    );
    const style = getComputedStyle(node);
    return {
      height: style.height,
      radius: style.borderRadius,
      background: style.backgroundColor,
      border: style.borderColor,
      font: style.fontSize,
      padding: `${style.paddingLeft} ${style.paddingRight}`,
    };
  });
}

test('shared settings styles and compact navigation work in the native desktop in both themes', async ({
  isolatedElectronApp,
}, testInfo) => {
  test.setTimeout(120_000);
  const page = await isolatedElectronApp.firstWindow();
  await expect(page.getByTestId('settings-button')).toBeVisible();
  const nativeWindow = await isolatedElectronApp.browserWindow(page);
  const captureSettings = async () => {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    });
    const png = await nativeWindow.evaluate(async (win) => {
      const snapshot = await win.webContents.capturePage(undefined, { stayHidden: true });
      if (snapshot.isEmpty()) throw new Error('Native settings screenshot is empty');
      return snapshot.toPNG().toString('base64');
    });
    return Buffer.from(png, 'base64');
  };
  const previous = startedFlowNonces.length;
  await startSignIn(page);
  const nonce = await waitForNewFlowNonce(previous);
  await isolatedElectronApp.evaluate(({ app }, url) => {
    app.emit('open-url', { preventDefault() {} }, url);
  }, `dnaforge-dev://auth-callback?code=fake-code&flow_nonce=${nonce}`);
  await expect.poll(() => activeAccountId(page)).toBe('acct-e2e-1');
  await page.getByTestId('account-button').click();
  await page.getByTestId('account-manage-orgs').click();
  const styles = [];
  for (const theme of ['light', 'dark']) {
    await page.getByTestId('settings-nav-appearance').click();
    await page.getByTestId(`theme-toggle-${theme}`).click();
    await expect(page.getByTestId(`theme-toggle-${theme}`)).toHaveAttribute('aria-pressed', 'true');
    const baseline = await sharedFieldStyle(page.getByTestId('display-scale-select'));
    expect(baseline.height).toBe('36px');
    expect(baseline.border).toBe('rgba(0, 0, 0, 0)');
    await page.getByTestId('settings-nav-organization-general').click();
    const name = page.getByTestId('organization-admin-title');
    await expect(name).toHaveValue('Fixture Lab');
    expect(await sharedFieldStyle(name)).toEqual(baseline);
    await testInfo.attach(`organization-general-${theme}`, {
      body: await captureSettings(),
      contentType: 'image/png',
    });
    await page.getByTestId('settings-nav-registry').click();
    await expect(page.getByTestId('settings-nav-organization-registry')).toHaveCount(0);
    await page
      .getByRole('region', { name: 'Registry schemas', exact: true })
      .getByRole('button', { name: 'New schema', exact: true })
      .click();
    const schemaName = page.getByRole('textbox', { name: 'Schema name', exact: true });
    await expect(schemaName).toBeVisible();
    expect(await sharedFieldStyle(schemaName)).toEqual(baseline);
    await testInfo.attach(`organization-registry-${theme}`, {
      body: await captureSettings(),
      contentType: 'image/png',
    });
    await page
      .getByRole('region', { name: 'Registry schemas', exact: true })
      .getByRole('button', { name: 'Cancel', exact: true })
      .click();
    await page.getByTestId('settings-nav-account').click();
    expect(await sharedFieldStyle(page.getByTestId('account-settings-display-name'))).toEqual(
      baseline
    );
    styles.push({ theme, baseline });
  }
  expect(styles[0].baseline.background).not.toBe(styles[1].baseline.background);
  await testInfo.attach('shared-field-styles', {
    body: JSON.stringify(styles, null, 2),
    contentType: 'application/json',
  });

  await page.getByTestId('settings-nav-appearance').click();
  await page.getByTestId('display-scale-select').click();
  await page.getByRole('option', { name: '200%', exact: true }).click();
  const compact = page.getByTestId('settings-section-picker');
  await expect(compact).toBeVisible();
  await expect(page.getByTestId('settings-nav')).not.toBeVisible();
  await compact.focus();
  await page.keyboard.press('Space');
  const sectionMenu = page.getByTestId('settings-section-picker-menu');
  await expect(sectionMenu).toBeVisible();
  await expect(compact).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Home');
  await expect(compact).toHaveAttribute(
    'aria-activedescendant',
    (await sectionMenu
      .getByRole('option', { name: 'Account · Profile', exact: true })
      .getAttribute('id'))!
  );
  await page.keyboard.press('ArrowDown');
  await expect(compact).toHaveAttribute(
    'aria-activedescendant',
    (await sectionMenu
      .getByRole('option', { name: 'Account · Privacy', exact: true })
      .getAttribute('id'))!
  );
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('settings-section-account-privacy')).toBeVisible();
  await expect(compact).toBeFocused();
  await compact.click();
  await page.getByRole('option', { name: 'Organization · General', exact: true }).click();
  await expect(page.getByTestId('settings-org-current-compact')).toHaveText('Fixture Lab');
  await expect(page.getByTestId('organization-admin-title')).toHaveValue('Fixture Lab');
  const panel = page.getByTestId('settings-panel');
  expect(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await testInfo.attach('compact-layout', {
    body: JSON.stringify(
      await page.evaluate(() => {
        const content = document.querySelector('[data-testid="settings-content"]')!;
        const picker = document.querySelector('[data-testid="settings-section-picker"]')!;
        return {
          viewport: { width: innerWidth, height: innerHeight },
          content: content.getBoundingClientRect().toJSON(),
          picker: picker.getBoundingClientRect().toJSON(),
        };
      }),
      null,
      2
    ),
    contentType: 'application/json',
  });
  await testInfo.attach('compact-organization-general', {
    body: await captureSettings(),
    contentType: 'image/png',
  });
  await compact.click();
  await page.getByRole('option', { name: 'App · Appearance', exact: true }).click();
  await page.getByTestId('display-scale-select').click();
  await page.getByRole('option', { name: '100%', exact: true }).click();
  await expect(page.getByTestId('settings-nav')).toBeVisible();
});

async function startSignIn(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate(() => {
    const api = (
      window as unknown as { electronAPI: { auth: { startSignIn(): Promise<unknown> } } }
    ).electronAPI;
    return api.auth.startSignIn();
  });
}
async function activeAccountId(page: import('@playwright/test').Page): Promise<string | null> {
  return page.evaluate(() => {
    const api = (
      window as unknown as {
        electronAPI: { auth: { getActiveSession(): Promise<{ accountId?: string } | null> } };
      }
    ).electronAPI;
    return api.auth.getActiveSession().then((s) => s?.accountId ?? null);
  });
}
async function waitForNewFlowNonce(prevCount: number): Promise<string> {
  await expect.poll(() => startedFlowNonces.length, { timeout: 15000 }).toBeGreaterThan(prevCount);
  return startedFlowNonces[startedFlowNonces.length - 1];
}

async function authState(page: import('@playwright/test').Page): Promise<{
  status: string;
  reason?: string;
  message?: string;
}> {
  return page.evaluate(() => {
    const api = (
      window as unknown as {
        electronAPI: {
          auth: { getState(): Promise<{ status: string; reason?: string; message?: string }> };
        };
      }
    ).electronAPI;
    return api.auth.getState();
  });
}

test('signs in via the macOS open-url callback and persists the session', async ({
  isolatedElectronApp,
}) => {
  const page = await isolatedElectronApp.firstWindow();
  const enc = await isolatedElectronApp.evaluate(({ safeStorage }) =>
    safeStorage.isEncryptionAvailable()
  );
  test.skip(
    !enc,
    'safeStorage encryption unavailable on this runner — sign-in requires it (Linux limitation)'
  );
  const prev = startedFlowNonces.length;
  await startSignIn(page);
  const flowNonce = await waitForNewFlowNonce(prev);

  await isolatedElectronApp.evaluate(({ app }, url) => {
    app.emit('open-url', { preventDefault() {} }, url);
  }, `dnaforge-dev://auth-callback?code=fake-code&flow_nonce=${flowNonce}`);

  await expect.poll(() => activeAccountId(page), { timeout: 15000 }).toBe('acct-e2e-1');
});

test('development OAuth returns to the initiating app through its own loopback listener', async ({
  isolatedElectronApp,
}) => {
  const page = await isolatedElectronApp.firstWindow();
  const enc = await isolatedElectronApp.evaluate(({ safeStorage }) =>
    safeStorage.isEncryptionAvailable()
  );
  test.skip(!enc, 'Sign-in persistence requires native encryption.');
  await isolatedElectronApp.evaluate(({ shell }) => {
    (shell as unknown as { openExternal: () => Promise<void> }).openExternal = async () => {};
  });

  await page.getByTestId('account-button').click();
  await page.getByTestId('account-sign-in').click();
  await expect(page.getByTestId('auth-flow-host')).toBeVisible();
  const previousFlows = startedOAuthFlows.length;
  await page.getByTestId('auth-google').click();
  await expect.poll(() => startedOAuthFlows.length).toBe(previousFlows + 1);
  const flow = startedOAuthFlows.at(-1)!;
  expect(flow.provider).toBe('google');
  expect(new URL(flow.redirectUri).hostname).toBe('127.0.0.1');

  const callback = new URL(flow.redirectUri);
  callback.searchParams.set('code', 'fixture-oauth-code');
  callback.searchParams.set('flow_nonce', flow.flowNonce);
  const response = await fetch(callback);
  expect(response.ok).toBe(true);
  await expect.poll(() => activeAccountId(page)).toBe('acct-e2e-1');
  await expect.poll(() => authState(page)).toMatchObject({ status: 'signed-in' });
  await expect(page.getByTestId('auth-flow-host')).toHaveCount(0);
  await page.reload();
  await expect.poll(() => activeAccountId(page)).toBe('acct-e2e-1');
  await expect.poll(() => authState(page)).toMatchObject({ status: 'signed-in' });
});

test('separates account and organization settings and preserves private project ownership', async ({
  isolatedElectronApp,
  workspace,
}) => {
  const page = await isolatedElectronApp.firstWindow();
  const enc = await isolatedElectronApp.evaluate(({ safeStorage }) =>
    safeStorage.isEncryptionAvailable()
  );
  test.skip(
    !enc,
    'safeStorage encryption unavailable on this runner — sign-in requires it (Linux limitation)'
  );
  const prev = startedFlowNonces.length;
  await startSignIn(page);
  const flowNonce = await waitForNewFlowNonce(prev);

  await isolatedElectronApp.evaluate(({ app }, url) => {
    app.emit('open-url', { preventDefault() {} }, url);
  }, `dnaforge-dev://auth-callback?code=fake-code&flow_nonce=${flowNonce}`);

  await expect.poll(() => activeAccountId(page), { timeout: 15000 }).toBe('acct-e2e-1');
  await expect(
    page.evaluate(
      (orgId) => window.electronAPI.cloudSync.listOrganizationDirectory(orgId),
      FIXTURE_ORG_ID
    )
  ).resolves.toMatchObject({ ok: true });
  await mountRendererWorkspace(page, workspace.dir);
  const [owner] = await page.evaluate(
    (workspacePath) =>
      window.electronAPI.db.select<Array<{ id: number }>>(
        'SELECT id FROM workspaces WHERE path = ?',
        [workspacePath]
      ),
    workspace.dir
  );
  await setWorkspaceIdentityFixture(isolatedElectronApp, {
    workspaceId: owner.id,
    workspaceRoot: workspace.dir,
    workspaceUuid: '00000000-0000-4000-8000-000000002926',
  });
  await page.getByTestId('account-button').click();
  await expect(page.getByTestId('account-settings')).toHaveText('Account settings');
  await expect(page.getByTestId('account-manage-orgs')).toHaveText('Organizations');
  await page.getByTestId('account-cloud-backup').click();
  const ownerPicker = page.getByTestId('shared-project-owner-picker');
  await expect(ownerPicker).toBeVisible();
  await expect(ownerPicker.locator('option')).toHaveText(['Just me', 'Fixture Lab']);
  await page.getByTestId('account-cloud-backup-modal-close').click();

  await page.getByTestId('account-button').click();
  await page.getByTestId('account-manage-orgs').click();
  await expect(page.getByTestId('settings-nav-group-account')).toContainText('Account');
  await expect(page.getByTestId('settings-nav-group-organization')).toContainText('Fixture Lab');
  await expect(page.getByTestId('settings-nav-organization-general')).toHaveText('General');
  await expect(page.getByTestId('settings-nav-organization-members')).toHaveText('People');
  await expect(page.getByTestId('settings-nav-organization-audit')).toHaveText('Audit log');
  await expect(page.getByTestId('settings-nav-organization-provisioning')).toHaveText(
    'Directory sync'
  );
  await expect(page.getByTestId('organization-admin-title')).toHaveValue('Fixture Lab');
  await expect(page.getByTestId('settings-panel')).not.toContainText('New projects');
  await expect(page.getByTestId('settings-panel')).not.toContainText('Members choose');
  await expect(page.getByTestId('settings-panel')).not.toContainText('Always managed by the lab');

  await page.getByTestId('settings-nav-account').click();

  await expect(page.getByTestId('settings-panel')).toBeVisible();
  await expect(page.getByTestId('settings-nav-account')).toBeVisible();
  await expect(page.getByTestId('account-settings-display-name')).toHaveValue('Test Scientist');
  await expect(page.getByTestId('account-settings-email')).toHaveValue('scientist@example.com');
  await expect(page.getByTestId('account-settings-email')).toHaveAttribute('readonly', '');
});

test('signs in via the Win/Linux second-instance argv path', async ({ isolatedElectronApp }) => {
  const page = await isolatedElectronApp.firstWindow();
  const enc = await isolatedElectronApp.evaluate(({ safeStorage }) =>
    safeStorage.isEncryptionAvailable()
  );
  test.skip(
    !enc,
    'safeStorage encryption unavailable on this runner — sign-in requires it (Linux limitation)'
  );
  const prev = startedFlowNonces.length;
  await startSignIn(page);
  const flowNonce = await waitForNewFlowNonce(prev);

  await isolatedElectronApp.evaluate(
    ({ app }, argv) => {
      app.emit('second-instance', {}, argv, '/cwd');
    },
    ['/path/to/electron', `dnaforge-dev://auth-callback?code=fake-code&flow_nonce=${flowNonce}`]
  );

  await expect.poll(() => activeAccountId(page), { timeout: 15000 }).toBe('acct-e2e-1');
});

test('cold-link drop: a callback with an unknown flow_nonce does NOT sign in', async ({
  isolatedElectronApp,
}) => {
  const page = await isolatedElectronApp.firstWindow();
  await isolatedElectronApp.evaluate(({ app }, url) => {
    app.emit('open-url', { preventDefault() {} }, url);
  }, 'dnaforge-dev://auth-callback?code=phish&flow_nonce=cold-link-nonce-not-in-memory');

  // window: must stay signed-out. Polling for null would pass
  await page.waitForTimeout(1000);
  expect(await activeAccountId(page)).toBeNull();
});

test('WorkOS loopback collision returns immediately with rescue sign-in methods', async ({
  isolatedElectronApp,
}) => {
  const page = await isolatedElectronApp.firstWindow();
  const enc = await isolatedElectronApp.evaluate(({ safeStorage }) =>
    safeStorage.isEncryptionAvailable()
  );
  test.skip(
    !enc,
    'safeStorage encryption unavailable on this runner — sign-in requires it (Linux limitation)'
  );
  await isolatedElectronApp.evaluate(({ shell }) => {
    (shell as unknown as { openExternal: () => Promise<void> }).openExternal = async () => {};
  });

  const previousSsoFlows = startedSsoFlows.length;
  await page.getByTestId('account-button').click();
  await page.getByTestId('account-sign-in').click();
  await expect(page.getByTestId('auth-flow-host')).toBeVisible();
  await page.getByTestId('auth-sso').click();
  await page.getByTestId('auth-sso-email').fill('scientist@example.com');
  await page.getByTestId('auth-sso-submit').click();

  await expect
    .poll(() => startedSsoFlows.length, { timeout: 15000 })
    .toBeGreaterThan(previousSsoFlows);
  const flow = startedSsoFlows.at(-1);
  expect(flow).toBeTruthy();
  await fetch(
    `${flow?.redirectUri}?error=sso_collision&flow_nonce=${encodeURIComponent(flow?.flowNonce ?? '')}`
  );

  await expect
    .poll(() => authState(page), { timeout: 15000 })
    .toMatchObject({
      status: 'error',
      reason: 'oauth_failed',
      message: expect.stringMatching(/Google, GitHub, or email/i),
    });
  expect(await activeAccountId(page)).toBeNull();
});

test('a refused code request explains the wait and keeps every sign-in option open', async ({
  isolatedElectronApp,
}) => {
  const page = await isolatedElectronApp.firstWindow();
  const hitsBefore = emailStartHits;
  await page.getByTestId('account-button').click();
  await page.getByTestId('account-sign-in').click();
  await expect(page.getByTestId('auth-flow-host')).toBeVisible();
  await page.getByTestId('auth-email-input').fill('scientist@example.com');
  await page.getByTestId('auth-email-submit').click();

  await expect.poll(() => emailStartHits, { timeout: 15000 }).toBeGreaterThan(hitsBefore);
  await expect(page.getByTestId('auth-email-start-error')).toHaveText(
    'Please wait about a minute before requesting another code, or continue with Google or GitHub.'
  );
  await expect(page.getByTestId('auth-google')).toBeVisible();
  await expect(page.getByTestId('auth-github')).toBeVisible();
  await expect(page.getByTestId('auth-email-input')).toBeVisible();
  await expect(page.getByTestId('auth-email-submit')).toBeEnabled();
  expect(await authState(page)).toMatchObject({ status: 'choosing' });
  expect(await activeAccountId(page)).toBeNull();
});

test('sign-out revokes server-side and drops the local session', async ({
  isolatedElectronApp,
}) => {
  const page = await isolatedElectronApp.firstWindow();
  const enc = await isolatedElectronApp.evaluate(({ safeStorage }) =>
    safeStorage.isEncryptionAvailable()
  );
  test.skip(
    !enc,
    'safeStorage encryption unavailable on this runner — sign-in requires it (Linux limitation)'
  );
  const prev = startedFlowNonces.length;
  await startSignIn(page);
  const flowNonce = await waitForNewFlowNonce(prev);
  await isolatedElectronApp.evaluate(({ app }, url) => {
    app.emit('open-url', { preventDefault() {} }, url);
  }, `dnaforge-dev://auth-callback?code=fake-code&flow_nonce=${flowNonce}`);
  await expect.poll(() => activeAccountId(page), { timeout: 15000 }).toBe('acct-e2e-1');

  const revokesBefore = revokeHits;
  await page.evaluate(() => {
    const api = (window as unknown as { electronAPI: { auth: { signOut(): Promise<void> } } })
      .electronAPI;
    return api.auth.signOut();
  });

  await expect.poll(() => activeAccountId(page), { timeout: 10000 }).toBeNull();
  expect(revokeHits).toBeGreaterThan(revokesBefore);
});
