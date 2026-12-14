// @electron-lane live-provider: sends a canary event through the real telemetry ingestion service from a packaged app
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { basename, dirname, join } from 'path';
import { pathToFileURL } from 'url';
import { expect, test } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';
import { startPostHogCanaryProxy } from '../../tools/devops/analytics/posthog-canary-proxy.mjs';
import { startPackagedIngestionOutage } from './helpers/packaged-ingestion-outage';
import { verifyPackagedAnnotationRestart } from './helpers/packaged-annotation-restart';

const executablePath = process.env.DNAFORGE_PACKAGED_APP_EXECUTABLE;
const canaryId = process.env.DNAFORGE_TELEMETRY_CANARY_ID;
const canaryAccountId = process.env.DNAFORGE_TELEMETRY_CANARY_ACCOUNT_ID;
const telemetryEnvironment = process.env.DNAFORGE_TELEMETRY_ENVIRONMENT;
const forwardedRequestsPath = process.env.DNAFORGE_TELEMETRY_FORWARDED_REQUESTS;
const CANARY_EMAIL = 'telemetry-canary@example.invalid';
const CANARY_EMAIL_CODE = '176500';

interface CapturedPostHogEvent {
  event?: string;
  distinct_id?: string;
  properties?: Record<string, unknown>;
}

interface ForwardedIngestion {
  search: string;
  headers: Record<string, string>;
  body: Buffer;
}

interface LocalPostHogCollector {
  url: string;
  cursor(): number;
  eventsSince(after?: number): CapturedPostHogEvent[];
  waitForAcceptedEvent(
    eventOrPredicate: string | ((event: CapturedPostHogEvent) => boolean),
    options?: { after?: number; timeoutMs?: number }
  ): Promise<CapturedPostHogEvent>;
  waitForTrafficQuiet(options?: {
    after?: number;
    quietMs?: number;
    timeoutMs?: number;
  }): Promise<number>;
  close(): Promise<void>;
}

type StartPostHogTestCollector = (options: { apiKey: string }) => Promise<LocalPostHogCollector>;

const importEsm = new Function('specifier', 'return import(specifier)') as (
  specifier: string
) => Promise<{ startPostHogTestCollector: StartPostHogTestCollector }>;

function packagedCanaryEnv(
  proxyUrl: string,
  proxyToken: string,
  authUrl: string
): NodeJS.ProcessEnv {
  const allowedAmbientKeys = [
    'CI',
    'GITHUB_ACTIONS',
    'HOME',
    'LANG',
    'LC_ALL',
    'LOGNAME',
    'PATH',
    'RUNNER_TEMP',
    'SHELL',
    'TMPDIR',
    'USER',
  ] as const;
  const env: NodeJS.ProcessEnv = {};
  for (const key of allowedAmbientKeys) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return {
    ...env,
    DNAFORGE_TELEMETRY_CANARY_ID: canaryId,
    DNAFORGE_TELEMETRY_ENVIRONMENT: telemetryEnvironment,
    DNAFORGE_TELEMETRY_CANARY_PROXY_TOKEN: proxyToken,
    DNAFORGE_BACKGROUND_WINDOW: '1',
    ELECTRON_DISABLE_GPU: '1',
    NODE_ENV: 'production',
    POSTHOG_API_KEY: process.env.POSTHOG_API_KEY,
    POSTHOG_HOST: proxyUrl,
    WAYPOINT_WEB_BASE_URL: authUrl,
  };
}

async function packagedAnalyticsOptIn(page: {
  evaluate(pageFunction: () => Promise<boolean>): Promise<boolean>;
}): Promise<boolean> {
  return page.evaluate(async () => {
    const bridge: unknown = window;
    if (typeof bridge !== 'object' || bridge === null || !('electronAPI' in bridge)) {
      throw new Error('packaged analytics bridge is missing');
    }
    const api: unknown = bridge.electronAPI;
    if (typeof api !== 'object' || api === null || !('analytics' in api)) {
      throw new Error('packaged analytics bridge is missing');
    }
    const analytics: unknown = api.analytics;
    if (typeof analytics !== 'object' || analytics === null || !('getOptIn' in analytics)) {
      throw new Error('packaged analytics bridge is missing');
    }
    const readOptIn: unknown = analytics.getOptIn;
    if (typeof readOptIn !== 'function') {
      throw new Error('packaged analytics bridge is missing');
    }
    const optedIn: unknown = await Promise.resolve(Reflect.apply(readOptIn, analytics, []));
    if (typeof optedIn !== 'boolean') {
      throw new Error('packaged analytics opt-in was not a boolean');
    }
    return optedIn;
  });
}

function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      body += chunk;
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}') as Record<string, unknown>);
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
  });
}

async function startCanaryAuthServer(accountId: string): Promise<{
  url: string;
  close(): Promise<void>;
}> {
  let activeFlowNonce = '';
  const server: Server = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    const path = new URL(request.url ?? '/', 'http://canary.invalid').pathname;
    if (request.method !== 'POST') {
      response.writeHead(405).end(JSON.stringify({ error: 'method_not_allowed' }));
      return;
    }
    const body = await readJsonBody(request);
    if (path === '/api/desktop-auth/start') {
      activeFlowNonce = typeof body.flow_nonce === 'string' ? body.flow_nonce : '';
      if (!activeFlowNonce) {
        response.writeHead(400).end(JSON.stringify({ error: 'flow_nonce_required' }));
        return;
      }
      response.end(
        JSON.stringify({ ok: true, expires_at: new Date(Date.now() + 600_000).toISOString() })
      );
      return;
    }
    if (path === '/api/desktop-auth/email-start') {
      if (body.flow_nonce !== activeFlowNonce || body.email !== CANARY_EMAIL) {
        response.writeHead(400).end(JSON.stringify({ error: 'canary_email_start_mismatch' }));
        return;
      }
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    if (path === '/api/desktop-auth/email-verify') {
      if (
        body.flow_nonce !== activeFlowNonce ||
        body.email !== CANARY_EMAIL ||
        body.code !== CANARY_EMAIL_CODE
      ) {
        response.writeHead(401).end(JSON.stringify({ error: 'canary_email_verify_mismatch' }));
        return;
      }
      response.end(
        JSON.stringify({
          access_token: 'telemetry-canary-access-token',
          refresh_token: 'telemetry-canary-refresh-token',
          token_type: 'Bearer',
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          account_id: accountId,
          desktop_session_id: `telemetry-canary-${accountId}`,
          email: CANARY_EMAIL,
          display_name: 'Telemetry Canary',
        })
      );
      return;
    }
    response.writeHead(404).end(JSON.stringify({ error: 'not_found' }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('telemetry canary auth server failed to bind');
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

test.skip(
  !executablePath || !canaryId || !canaryAccountId || !telemetryEnvironment,
  'packaged telemetry canary requires executable, canary id, account id, and environment'
);

test('packaged candidate emits identified synthetic workflows without meaningful activity', async () => {
  const offlineProbe = process.env.DNAFORGE_TELEMETRY_OFFLINE_RESTART_PROBE === '1';
  test.setTimeout(offlineProbe ? 1_080_000 : 120_000);
  if (!executablePath || !canaryId || !canaryAccountId || !telemetryEnvironment) {
    throw new Error('packaged telemetry canary environment is incomplete');
  }
  expect(existsSync(executablePath)).toBe(true);
  const loopbackUpstreamRequested =
    process.env.DNAFORGE_TELEMETRY_CANARY_ALLOW_LOOPBACK_UPSTREAM_FOR_TEST === '1';
  const automatedRunner = process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true';
  if (loopbackUpstreamRequested && automatedRunner) {
    throw new Error('loopback upstream test mode is forbidden in automated CI');
  }

  const testRoot = join(homedir(), '.waypoint-test');
  mkdirSync(testRoot, { recursive: true });
  const userDataDir = mkdtempSync(join(testRoot, 'telemetry-canary-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
  const workspace = createTestWorkspace({ name: 'telemetry-canary', fixture: 'smallCircular' });
  const rateLimitMessages: string[] = [];
  if (!process.env.POSTHOG_API_KEY) {
    throw new Error('packaged telemetry canary requires target ingest key');
  }
  let localCollector: LocalPostHogCollector | undefined;
  let proxy: Awaited<ReturnType<typeof startPostHogCanaryProxy>> | undefined;
  let auth: Awaited<ReturnType<typeof startCanaryAuthServer>> | undefined;
  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  let outage: Awaited<ReturnType<typeof startPackagedIngestionOutage>> | undefined;
  const forwarded: Array<Omit<ForwardedIngestion, 'body'> & { body: string }> = [];

  try {
    if (loopbackUpstreamRequested) {
      const { startPostHogTestCollector } = await importEsm(
        pathToFileURL(join(__dirname, '../../tools/devops/analytics/posthog-test-collector.mjs'))
          .href
      );
      localCollector = await startPostHogTestCollector({
        apiKey: process.env.POSTHOG_API_KEY,
      });
    }
    const upstreamHost = localCollector?.url || process.env.POSTHOG_UPSTREAM_HOST;
    if (!upstreamHost) {
      throw new Error('packaged telemetry canary requires target upstream host');
    }
    const localEventCursor = localCollector?.cursor() ?? 0;
    proxy = await startPostHogCanaryProxy({
      upstreamHost,
      allowLoopbackUpstreamForTest: loopbackUpstreamRequested,
      onForward: ({ search, headers, body }: ForwardedIngestion) =>
        forwarded.push({ search, headers, body: body.toString('base64') }),
    });
    if (offlineProbe) {
      if (loopbackUpstreamRequested)
        throw new Error('Offline packaged proof requires real PostHog upstream');
      const originalProxy = proxy;
      outage = await startPackagedIngestionOutage(
        proxy.url,
        process.env.POSTHOG_API_KEY,
        test.info().outputPath('packaged-ingestion-outage.jsonl')
      );
      proxy = { url: outage.url, token: originalProxy.token, close: () => originalProxy.close() };
    }
    auth = await startCanaryAuthServer(canaryAccountId);
    session = await launchPackagedElectronOverCdp({
      executablePath,
      args: [
        ...(loopbackUpstreamRequested ? ['--use-mock-keychain'] : []),
        `--workspace=${workspace.dir}`,
        `--user-data-dir=${userDataDir}`,
      ],
      env: packagedCanaryEnv(proxy.url, proxy.token, auth.url),
      timeoutMs: 60_000,
    });
    session.page.on('console', (message) => {
      if (/rate.?limit/i.test(message.text())) rateLimitMessages.push(message.text());
    });
    await session.page.waitForLoadState('domcontentloaded');
    await session.page.waitForSelector('[data-testid="ai-tools-button"]', {
      timeout: 30_000,
    });
    const consentToast = session.page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: 'DNAForge shares optional usage analytics' });
    if (await consentToast.isVisible().catch(() => false)) {
      await consentToast.getByTestId('toast-dismiss').click();
      await expect(consentToast).toBeHidden({ timeout: 5_000 });
    }
    expect(await packagedAnalyticsOptIn(session.page)).toBe(true);

    await session.page.getByTestId('settings-button').click();
    await session.page.getByTestId('settings-nav-about').click();
    const privacySection = session.page.getByTestId('settings-section-privacy');
    await privacySection.scrollIntoViewIfNeeded();
    await expect(
      privacySection.getByRole('link', { name: 'Read our Privacy Policy' })
    ).toHaveAttribute('href', 'https://dnaforge.com/privacy');
    const usageAnalyticsSwitch = privacySection.getByRole('switch', {
      name: 'Share usage analytics and crash reports',
    });
    await expect(usageAnalyticsSwitch).toBeEnabled();
    await expect(usageAnalyticsSwitch).toBeChecked();
    const screenshotPath =
      process.env.DNAFORGE_TELEMETRY_SCREENSHOT_PATH ||
      test.info().outputPath('packaged-settings-privacy.png');
    try {
      await session.page.screenshot({ path: screenshotPath, fullPage: false });
      await test.info().attach('packaged Settings privacy disclosure', {
        path: screenshotPath,
        contentType: 'image/png',
      });
    } catch (error) {
      console.warn(`Packaged privacy screenshot supplement failed: ${String(error)}`);
    }
    await session.page.getByTestId('files-button').click();
    await expect(privacySection).toBeHidden({ timeout: 5_000 });

    await session.page.getByTestId('account-button').click();
    const signInButton = session.page.getByTestId('account-sign-in');
    await expect(signInButton).toBeVisible();
    await expect(signInButton).toBeEnabled();
    await signInButton.click({ trial: true });
    await signInButton.dispatchEvent('click');
    await expect(session.page.getByTestId('auth-flow-host')).toBeVisible({ timeout: 15_000 });
    try {
      await expect(session.page.getByTestId('auth-starting')).toHaveCount(0, { timeout: 20_000 });
      await session.page.getByTestId('auth-email-input').scrollIntoViewIfNeeded();
      await expect(session.page.getByTestId('auth-email-input')).toBeVisible({ timeout: 15_000 });
    } catch (error) {
      const screenshotPath = test.info().outputPath('packaged-auth-chooser.png');
      await session.page
        .screenshot({ path: screenshotPath, fullPage: false })
        .catch(() => undefined);
      await test
        .info()
        .attach('packaged auth chooser', {
          path: screenshotPath,
          contentType: 'image/png',
        })
        .catch(() => undefined);
      const startingCount = await session.page.getByTestId('auth-starting').count();
      let canaryWebBase = 'unreadable';
      try {
        canaryWebBase = await session.evaluateMain<string>(
          "process.env.WAYPOINT_WEB_BASE_URL || ''"
        );
      } catch {
        canaryWebBase = 'evaluate-failed';
      }
      throw new Error(
        `Packaged auth chooser never exposed auth-email-input ` +
          `(auth-starting=${startingCount}, WAYPOINT_WEB_BASE_URL=${canaryWebBase || '<empty>'}). ` +
          'Signed production builds before the loopback auth exception (v0.8.3 and earlier) ' +
          'seal getWebBaseUrl() to dnaforge.com and ignore the canary mock, so production ' +
          '/api/desktop-auth/start stays on a spinner. Dispatch a signed tag that contains ' +
          'DNAFORGE_PACKAGED_CANARY_AUTH=loopback::TELEMETRY_CANARY_AUTH_V1::END. ' +
          `Original: ${String(error)}`
      );
    }
    await session.page.getByTestId('auth-email-input').fill(CANARY_EMAIL);
    await session.page.getByTestId('auth-email-submit').click();
    await expect(session.page.getByTestId('auth-code-input')).toBeVisible({ timeout: 15_000 });
    await session.page.getByTestId('auth-code-input').fill(CANARY_EMAIL_CODE);
    await session.page.getByTestId('auth-code-submit').click();
    await expect(session.page.getByTestId('auth-flow-host')).toBeHidden({ timeout: 15_000 });
    await expect(session.page.getByTestId('account-button')).toHaveAttribute(
      'data-account-state',
      'signed-in'
    );

    const page = session.page;
    const treeItems = page.locator('[data-testid="file-tree-item"]');
    const workspaceFile = page
      .locator(
        [workspace.gbFile, join(dirname(workspace.gbFile), basename(workspace.gbFile, '.gb'))]
          .map((path) => `[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(path)}]`)
          .join(', ')
      )
      .first();
    const workspaceRoot = page
      .locator(`[data-testid="file-tree-item"][data-entry-path$="${basename(workspace.dir)}"]`)
      .first();
    const listed = await workspaceFile.waitFor({ state: 'visible', timeout: 10_000 }).then(
      () => true,
      () => false
    );
    if (!listed) {
      if ((await treeItems.count()) === 0) await page.getByTestId('files-button').click();
      const rootExpanded = await workspaceRoot
        .getAttribute('aria-expanded', { timeout: 2_000 })
        .catch(() => null);
      if (rootExpanded === 'false') await workspaceRoot.click();
    }
    try {
      await expect(workspaceFile).toBeVisible({ timeout: 15_000 });
    } catch (error) {
      const tree = await page
        .evaluate(() => ({
          items: Array.from(document.querySelectorAll('[data-testid="file-tree-item"]'))
            .slice(0, 40)
            .map((item) => ({
              path: item.getAttribute('data-entry-path'),
              expanded: item.getAttribute('aria-expanded'),
            })),
          testIds: [
            ...new Set(
              Array.from(document.querySelectorAll('[data-testid]')).map((node) =>
                node.getAttribute('data-testid')
              )
            ),
          ].slice(0, 120),
          text: document.body.innerText.slice(0, 1_500),
        }))
        .catch((readError: unknown) => ({ readError: String(readError) }));
      console.log(
        `[telemetry-canary] file tree after sign-in (workspace ${workspace.dir}): ${JSON.stringify(tree)}`
      );
      throw error;
    }
    await workspaceFile.dblclick();
    await expect(session.page.getByTestId('sequence-viewer-container')).toBeVisible({
      timeout: 15_000,
    });

    if (offlineProbe) {
      if (!outage) throw new Error('Owned outage proxy is missing');
      await verifyPackagedAnnotationRestart({
        session,
        outage,
        gbPath: workspace.gbFile,
        canaryId,
        relaunch: async () => {
          await session!.app.close();
          session = await launchPackagedElectronOverCdp({
            executablePath,
            args: [`--workspace=${workspace.dir}`, `--user-data-dir=${userDataDir}`],
            env: packagedCanaryEnv(proxy!.url, proxy!.token, auth!.url),
            timeoutMs: 60_000,
          });
          return session;
        },
        report: async (value) => {
          const path = test.info().outputPath('packaged-scientific-offline.json');
          writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
          await test
            .info()
            .attach('packaged-scientific-offline', { path, contentType: 'application/json' });
        },
      });
      return;
    }

    const semanticFlush = session.page.waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return (
          url.origin === proxy.url &&
          response.request().method() === 'POST' &&
          ['/e/', '/i/v0/e/', '/batch/'].includes(url.pathname)
        );
      },
      { timeout: 20_000 }
    );

    await session.page.getByTestId('toolbar-auto-annotate').click();
    await expect(session.page.getByTestId('add-annotation-button')).toBeVisible({
      timeout: 10_000,
    });
    await session.page.getByTestId('add-annotation-button').click();
    await session.page.getByTestId('add-name-input').fill('Telemetry canary annotation');
    await session.page.getByTestId('add-start-input').fill('2');
    await session.page.getByTestId('add-end-input').fill('10');
    await session.page.getByTestId('add-save-button').click();
    await expect(session.page.getByTestId('annotation-add-form')).toBeHidden({ timeout: 5_000 });

    await session.page.getByTestId('ai-tools-button').click();
    await expect(session.page.getByTestId('ai-input')).toBeVisible({ timeout: 15_000 });
    if (localCollector) {
      await session.page.getByTestId('search-button').click();
      const searchInput = session.page.getByPlaceholder('Search pages, sequences, primers...');
      await expect(searchInput).toBeVisible({ timeout: 15_000 });
      await searchInput.fill('e2e2001-no-match-8053c3fa');
    }
    const flushResponse = await semanticFlush;
    expect(flushResponse.ok()).toBe(true);
    if (localCollector) {
      await localCollector.waitForAcceptedEvent(
        (event) =>
          event.event === 'workflow_action_observed' &&
          (event.distinct_id ?? event.properties?.distinct_id) === canaryAccountId &&
          event.properties?.workflow === 'annotation' &&
          event.properties?.workflow_action === 'create' &&
          event.properties?.workflow_status === 'created',
        { after: localEventCursor, timeoutMs: 15_000 }
      );
      await localCollector.waitForAcceptedEvent(
        (event) =>
          event.event === 'workflow_action_observed' &&
          (event.distinct_id ?? event.properties?.distinct_id) === canaryAccountId &&
          event.properties?.workflow === 'search' &&
          event.properties?.workflow_action === 'search' &&
          event.properties?.workflow_status === 'no_match',
        { after: localEventCursor, timeoutMs: 15_000 }
      );
      await localCollector.waitForAcceptedEvent('tool_opened', {
        after: localEventCursor,
        timeoutMs: 15_000,
      });
      await localCollector.waitForAcceptedEvent('app_session_started', {
        after: localEventCursor,
        timeoutMs: 15_000,
      });
      await localCollector.waitForTrafficQuiet({ quietMs: 500, timeoutMs: 10_000 });
      const localEvents = localCollector.eventsSince(localEventCursor);
      const requiredEvents = [
        'app_session_started',
        'screen_viewed',
        'tool_opened',
        'workflow_action_observed',
      ];
      const missingEvents = requiredEvents.filter(
        (requiredEvent) => !localEvents.some((event) => event.event === requiredEvent)
      );
      expect(
        missingEvents,
        `local packaged canary emitted ${localEvents.map((event) => event.event).join(',')}`
      ).toEqual([]);
      for (const exactlyOnceEvent of ['app_session_started']) {
        expect(localEvents.filter((event) => event.event === exactlyOnceEvent)).toHaveLength(1);
      }
      expect(
        localEvents.filter(
          (event) =>
            event.event === 'tool_opened' &&
            event.properties?.tool_id === 'agent_chat' &&
            event.properties?.surface === 'command_palette' &&
            event.properties?.action === 'opened'
        )
      ).toHaveLength(1);
      expect(
        localEvents.some((event) =>
          ['telemetry_payload_rejected', 'meaningful_activity_completed'].includes(
            event.event ?? ''
          )
        ),
        JSON.stringify(
          localEvents
            .filter((event) => event.event === 'telemetry_payload_rejected')
            .map((event) => event.properties),
          null,
          2
        )
      ).toBe(false);
    }
    expect(rateLimitMessages).toEqual([]);
    expect(session.mainOutput()).not.toMatch(/client.*rate.?limit|rate.?limit.*posthog/i);
  } finally {
    await session?.app.close().catch(() => undefined);
    if (forwardedRequestsPath)
      writeFileSync(
        forwardedRequestsPath,
        forwarded.map((request) => `${JSON.stringify(request)}\n`).join('')
      );
    await auth?.close().catch(() => undefined);
    await outage?.close().catch(() => undefined);
    await proxy?.close().catch(() => undefined);
    await localCollector?.close().catch(() => undefined);
    workspace.cleanup();
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
