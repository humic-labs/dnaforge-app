// @electron-lane macos-gpu
import { ELECTRON_MAIN } from './helpers/electron-application-paths';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createDisposableScenarioTestProfile } from '../helpers/disposable-scenario-profile';
import {
  AGENT_AUTH_FAKE_CLI_HOSTS,
  createFakeCliHostSandbox,
  type FakeCliHostSandbox,
} from './helpers/fake-cli-hosts';
import { createCapabilityCodexFixture } from './fixtures/agent-capability-codex';

const CODEX_HOST = AGENT_AUTH_FAKE_CLI_HOSTS.find((host) => host.transport === 'codex-sdk');
const CLAUDE_HOST = AGENT_AUTH_FAKE_CLI_HOSTS.find((host) => host.transport === 'claude-agent-sdk');
if (!CODEX_HOST || !CLAUDE_HOST) {
  throw new Error('E2E-2043 fixture requires the canonical Codex and Claude CLI descriptors');
}

function setAuthenticated(sandbox: FakeCliHostSandbox, hostId: string, authenticated: boolean) {
  writeFileSync(join(sandbox.stateDir, `${hostId}.json`), JSON.stringify({ authenticated }));
}

interface LaunchedApp {
  app: ElectronApplication;
  page: Page;
}

async function launch(
  sandbox: FakeCliHostSandbox,
  userData: string,
  tempHome: string,
  codexPath = join(sandbox.binDir, CODEX_HOST.commandName),
  codexHome?: string
) {
  mkdirSync(join(tempHome, '.codex'), { recursive: true });
  const { DESKTOP_DEV_PORT: _drop, ...inherited } = process.env;
  const app = await _electron.launch({
    args: [
      ELECTRON_MAIN,
      `--user-data-dir=${userData}`,
      '--e2e',
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    env: {
      ...inherited,
      PATH: sandbox.pathEnvValue,
      HOME: tempHome,
      USER: 'e2e2043-fixture-user',
      LOGNAME: 'e2e2043-fixture-user',
      NODE_ENV: 'test',
      WAYPOINT_TEST: '1',
      ELECTRON_DISABLE_GPU: '1',
      DNAFORGE_CODEX_PATH: codexPath,
      ...(codexHome ? { CODEX_HOME: codexHome } : {}),
      DNAFORGE_MCP_SESSION_TOKEN: inherited.DNAFORGE_MCP_SESSION_TOKEN ?? 'e2e-shared-test-token',
    },
    timeout: 30_000,
  });
  try {
    const page = await app.firstWindow();
    await page.getByTestId('ai-tools-button').waitFor({ state: 'visible', timeout: 30_000 });
    return { app, page } satisfies LaunchedApp;
  } catch (error) {
    await app.close().catch(() => undefined);
    throw error;
  }
}

function freshScenarioProfile(parent: string): string {
  const userData = createDisposableScenarioTestProfile(parent, 'userData-');
  writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());
  return userData;
}

const DEFAULT_ROUTE_REPLY = 'E2E2043_COMPUTED_DEFAULT_EXECUTED';
const DEFAULT_TURN_PERMISSIONS = {
  claude: 'manual',
  codex: ':read-only',
  grok: 'default',
};

function createDeterministicCodexTurn(): {
  rootDir: string;
  executablePath: string;
  codexHome: string;
  argsPath: string;
} {
  const fixture = createCapabilityCodexFixture({
    commandAnswer: DEFAULT_ROUTE_REPLY,
    memoryAnswer: DEFAULT_ROUTE_REPLY,
    responses: [{ includes: '', answer: DEFAULT_ROUTE_REPLY }],
  });
  return {
    rootDir: dirname(fixture.executablePath),
    executablePath: fixture.executablePath,
    codexHome: fixture.codexHomeDirectory,
    argsPath: fixture.invocationsPath,
  };
}

async function openRoutePicker(page: Page) {
  await page.getByTestId('ai-tools-button').click();
  await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 20_000 });
  return page.getByTestId('model-selector-button');
}

async function expectActiveRoute(page: Page, label: string) {
  await expect(page.getByTestId('model-selector-button')).toHaveAttribute(
    'aria-label',
    `Run with: ${label}`,
    { timeout: 20_000 }
  );
}

async function waitForCliToolBridge(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          try {
            return await window.electronAPI.config.getSidecarStatus();
          } catch {
            return 'unavailable';
          }
        }),
      {
        timeout: 60_000,
        intervals: [250, 500, 1_000],
        message: 'E2E-2043 CLI dispatch requires the authenticated sidecar session',
      }
    )
    .toBe('ready');

  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const probe = window.electronAPI.agentSdk.getMcpBridgeLaunchForTest;
          if (!probe) return false;
          try {
            return (await probe()).serverName === 'dnaforge';
          } catch {
            return false;
          }
        }),
      {
        timeout: 30_000,
        intervals: [250, 500, 1_000],
        message: 'Electron main never exposed its production CLI MCP launch descriptor',
      }
    )
    .toBe(true);
}

type PersistedRoute =
  | { kind: 'cli'; transport: 'codex-sdk' | 'claude-agent-sdk'; permissionMode: 'native-cli' }
  | { kind: 'provider'; provider: string; model: string };

type PersistedRouteMemory = {
  version: 1;
  selection: PersistedRoute;
};

async function readPersistedRoute(page: Page): Promise<PersistedRouteMemory | null> {
  return page.evaluate(async () => {
    const rows = await window.electronAPI.db.select<Array<{ value: string }>>(
      'SELECT value FROM settings WHERE key = ?',
      ['ai_assistant_route']
    );
    return rows[0] ? (JSON.parse(rows[0].value) as PersistedRouteMemory) : null;
  });
}

async function selectAndPersistRoute(
  page: Page,
  hostId: string,
  label: string,
  expected: PersistedRoute
): Promise<void> {
  await page.getByTestId('model-selector-button').click();
  await page.getByTestId(`chat-assistant-route-option-${hostId}`).click();
  await expectActiveRoute(page, label);
  await expect
    .poll(() => readPersistedRoute(page), { timeout: 10_000 })
    .toEqual({
      version: 1,
      selection: expected,
    });
}

async function expectNoVisibleChatError(page: Page): Promise<void> {
  await expect(page.getByTestId('ai-error')).toHaveCount(0);
}

test.describe('chat route default + memory across restart', () => {
  test.skip(
    process.platform === 'win32',
    'the fixture plants POSIX shell CLIs on PATH; the Windows layout is covered by E2E-1609'
  );
  test.skip(
    !existsSync(ELECTRON_MAIN),
    'needs the built main bundle — run `cd apps/desktop && npx electron-vite build --mode test` first'
  );

  let sandbox: FakeCliHostSandbox;
  let tempHome: string;
  let launched: LaunchedApp | null = null;
  let deterministicTurn: ReturnType<typeof createDeterministicCodexTurn> | null = null;

  test.beforeEach(() => {
    sandbox = createFakeCliHostSandbox();
    tempHome = mkdtempSync(join(tmpdir(), 'e2e2043-home-'));
  });

  test.afterEach(async () => {
    await launched?.app.close().catch(() => undefined);
    launched = null;
    if (deterministicTurn) {
      rmSync(deterministicTurn.rootDir, { recursive: true, force: true });
      deterministicTurn = null;
    }
    sandbox.cleanup();
    rmSync(tempHome, { recursive: true, force: true });
  });

  function freshProfile(): string {
    return freshScenarioProfile(tempHome);
  }

  test('a fresh profile sends through its computed CLI default and records that exact route', async () => {
    setAuthenticated(sandbox, CODEX_HOST.id, true);
    setAuthenticated(sandbox, CLAUDE_HOST.id, false);
    deterministicTurn = createDeterministicCodexTurn();

    launched = await launch(
      sandbox,
      freshProfile(),
      tempHome,
      deterministicTurn.executablePath,
      deterministicTurn.codexHome
    );
    await openRoutePicker(launched.page);

    await expectActiveRoute(launched.page, CODEX_HOST.label);
    await waitForCliToolBridge(launched.page);
    await launched.page
      .getByTestId('ai-input')
      .fill('Exercise the first-run computed route without making a picker selection.');
    await launched.page.getByTestId('chat-send-button').click();
    await expect(launched.page.getByTestId('assistant-message').last()).toContainText(
      DEFAULT_ROUTE_REPLY,
      { timeout: 60_000 }
    );

    await expect
      .poll(() => existsSync(deterministicTurn?.argsPath ?? ''), { timeout: 10_000 })
      .toBe(true);
    const invocation = JSON.parse(
      readFileSync(deterministicTurn.argsPath, 'utf8').trim().split('\n')[0]!
    ) as { startupArgs: string[] };
    const args = invocation.startupArgs;
    expect(args).toEqual([
      '-c',
      'features.plugins=false',
      '-c',
      'features.apps=false',
      'app-server',
    ]);

    const [turn] = await launched.page.evaluate(async () =>
      window.electronAPI.db.select<
        Array<{
          route_kind: string;
          host_id: string;
          transport: string | null;
          route_snapshot_json: string;
          status: string;
        }>
      >(
        `SELECT route_kind, host_id, transport, route_snapshot_json, status
           FROM chat_turns
          ORDER BY started_at DESC
          LIMIT 1`,
        []
      )
    );
    expect(turn).toMatchObject({
      route_kind: 'cli',
      host_id: CODEX_HOST.id,
      transport: 'codex-sdk',
      status: 'completed',
    });
    expect(JSON.parse(turn.route_snapshot_json)).toEqual({
      kind: 'cli',
      transport: 'codex-sdk',
      permissionMode: 'native-cli',
      permissions: DEFAULT_TURN_PERMISSIONS,
    });
    await expectNoVisibleChatError(launched.page);
  });

  test('a signed-in CLI outranks one that is merely installed', async () => {
    setAuthenticated(sandbox, CODEX_HOST.id, false);
    setAuthenticated(sandbox, CLAUDE_HOST.id, true);

    launched = await launch(sandbox, freshProfile(), tempHome);
    await openRoutePicker(launched.page);

    await expectActiveRoute(launched.page, CLAUDE_HOST.label);
    await expectNoVisibleChatError(launched.page);
  });

  test('an installed-but-unsigned-in CLI still beats Direct API', async () => {
    test.skip(
      true,
      'known issue: product question — E2E-3209. With Hosted AI registered (every non-production build), a fresh signed-out profile ranks Hosted Auto (also "needs sign-in") ahead of the CLI by registry order, so the picker reads "Auto", not "Codex CLI". Same open question as the quarantined browser twins; ranking unchanged by E2E-3225.'
    );
    setAuthenticated(sandbox, CODEX_HOST.id, false);
    setAuthenticated(sandbox, CLAUDE_HOST.id, false);

    launched = await launch(sandbox, freshProfile(), tempHome);
    await openRoutePicker(launched.page);

    await expectActiveRoute(launched.page, CODEX_HOST.label);
    await expect(launched.page.getByTestId('chat-cli-login-warning')).toBeVisible({
      timeout: 20_000,
    });
    await expectNoVisibleChatError(launched.page);
  });

  test('a Claude route the user picks survives quitting and reopening the app', async () => {
    setAuthenticated(sandbox, CODEX_HOST.id, true);
    setAuthenticated(sandbox, CLAUDE_HOST.id, true);
    const userData = freshProfile();

    launched = await launch(sandbox, userData, tempHome);
    await openRoutePicker(launched.page);
    await expectActiveRoute(launched.page, CODEX_HOST.label);

    const expectedRoute: PersistedRoute = {
      kind: 'cli',
      transport: 'claude-agent-sdk',
      permissionMode: 'native-cli',
    };
    await selectAndPersistRoute(launched.page, CLAUDE_HOST.id, CLAUDE_HOST.label, expectedRoute);

    await launched.app.close();
    launched = await launch(sandbox, userData, tempHome);

    await openRoutePicker(launched.page);
    await expectActiveRoute(launched.page, CLAUDE_HOST.label);
    await expect(readPersistedRoute(launched.page)).resolves.toEqual({
      version: 1,
      selection: expectedRoute,
    });
    await expectNoVisibleChatError(launched.page);
  });

  test('a Codex route the user picks survives quitting and reopening the app', async () => {
    setAuthenticated(sandbox, CODEX_HOST.id, true);
    setAuthenticated(sandbox, CLAUDE_HOST.id, true);
    const userData = freshProfile();

    launched = await launch(sandbox, userData, tempHome);
    await openRoutePicker(launched.page);
    await expectActiveRoute(launched.page, CODEX_HOST.label);

    await selectAndPersistRoute(launched.page, CLAUDE_HOST.id, CLAUDE_HOST.label, {
      kind: 'cli',
      transport: 'claude-agent-sdk',
      permissionMode: 'native-cli',
    });

    const expectedRoute: PersistedRoute = {
      kind: 'cli',
      transport: 'codex-sdk',
      permissionMode: 'native-cli',
    };
    await selectAndPersistRoute(launched.page, CODEX_HOST.id, CODEX_HOST.label, expectedRoute);

    await launched.app.close();
    launched = await launch(sandbox, userData, tempHome);

    await openRoutePicker(launched.page);
    await expectActiveRoute(launched.page, CODEX_HOST.label);
    await expect(readPersistedRoute(launched.page)).resolves.toEqual({
      version: 1,
      selection: expectedRoute,
    });
    await expectNoVisibleChatError(launched.page);
  });

  test('a Direct API provider and model survive quitting and reopening the app', async () => {
    setAuthenticated(sandbox, CODEX_HOST.id, true);
    setAuthenticated(sandbox, CLAUDE_HOST.id, true);
    const userData = freshProfile();

    launched = await launch(sandbox, userData, tempHome);
    await openRoutePicker(launched.page);
    await expectActiveRoute(launched.page, CODEX_HOST.label);

    const expectedRoute: PersistedRoute = {
      kind: 'provider',
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
    };
    await selectAndPersistRoute(launched.page, 'direct-api', 'Direct API', expectedRoute);

    await launched.app.close();
    launched = await launch(sandbox, userData, tempHome);

    await openRoutePicker(launched.page);
    await expectActiveRoute(launched.page, 'Direct API');
    await expect(readPersistedRoute(launched.page)).resolves.toEqual({
      version: 1,
      selection: expectedRoute,
    });
    await expectNoVisibleChatError(launched.page);
  });
});

const DEFAULT_MODEL_FALLBACK_NOTICE = 'Claude Code is signed out — sent with Codex CLI (OpenAI)';

async function openHostDefaultButton(page: Page, hostLabel: string, transport: string) {
  const host = page.getByTestId('settings-ai-host');
  if (!(await host.isVisible())) await page.getByTestId('settings-button').click();
  await host.getByRole('tab', { name: new RegExp(hostLabel) }).click();
  const button = host.getByTestId(`agent-cli-use-${transport}`);
  await expect(button).toHaveText(/^(Set as default|Default)$/, { timeout: 20_000 });
  return button;
}

async function recheckHostInSettings(
  page: Page,
  hostLabel: string,
  transport: string,
  authenticated: boolean
) {
  const host = page.getByTestId('settings-ai-host');
  if (!(await host.isVisible())) await page.getByTestId('settings-button').click();
  await host.getByRole('tab', { name: new RegExp(hostLabel) }).click();
  const find = host.getByTestId(`agent-cli-executable-find-${transport}`);
  await expect(find).toBeEnabled({ timeout: 20_000 });
  await find.click();
  await expect(find).toHaveText('Find automatically', { timeout: 30_000 });
  await expect(find).toBeEnabled();
  const signIn = host.getByTestId(`agent-cli-auth-${transport}`);
  if (authenticated) await expect(signIn).toHaveCount(0, { timeout: 30_000 });
  else await expect(signIn).toBeVisible({ timeout: 30_000 });
}

async function setDefaultInSettings(page: Page, hostLabel: string, transport: string) {
  const button = await openHostDefaultButton(page, hostLabel, transport);
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(button).toBeDisabled();
}

type LatestTurn = {
  transport: string | null;
  host_id: string;
  route_snapshot_json: string;
  conversation_provider: string | null;
  conversation_model: string | null;
  turn_count: number;
};

async function readLatestTurn(page: Page): Promise<LatestTurn | null> {
  return page.evaluate(async () => {
    const rows = await window.electronAPI.db.select<
      Array<{
        transport: string | null;
        host_id: string;
        route_snapshot_json: string;
        conversation_provider: string | null;
        conversation_model: string | null;
        turn_count: number;
      }>
    >(
      `SELECT t.transport, t.host_id, t.route_snapshot_json,
              c.provider AS conversation_provider, c.model AS conversation_model,
              (SELECT COUNT(*) FROM chat_turns) AS turn_count
         FROM chat_turns t JOIN conversations c ON c.id = t.conversation_id
        ORDER BY t.started_at DESC
        LIMIT 1`,
      []
    );
    return rows[0] ?? null;
  });
}

function fallbackNotice(page: Page) {
  return page
    .getByTestId('toast-container')
    .locator('[data-toast-definition="assistant-route-fallback"]')
    .filter({ hasText: DEFAULT_MODEL_FALLBACK_NOTICE });
}

test.describe('Settings host Default button + send-time fallback', () => {
  test.skip(
    process.platform === 'win32',
    'the fixture plants POSIX shell CLIs on PATH; the Windows layout is covered by E2E-1609'
  );
  test.skip(
    !existsSync(ELECTRON_MAIN),
    'needs the built main bundle — run `pnpm --dir apps/desktop run build:e2e` first'
  );

  let sandbox: FakeCliHostSandbox;
  let tempHome: string;
  let launched: LaunchedApp | null = null;
  let deterministicTurn: ReturnType<typeof createDeterministicCodexTurn> | null = null;

  test.beforeEach(() => {
    sandbox = createFakeCliHostSandbox();
    tempHome = mkdtempSync(join(tmpdir(), 'e2e3225-home-'));
  });

  test.afterEach(async () => {
    await launched?.app.close().catch(() => undefined);
    launched = null;
    if (deterministicTurn) {
      rmSync(deterministicTurn.rootDir, { recursive: true, force: true });
      deterministicTurn = null;
    }
    sandbox.cleanup();
    rmSync(tempHome, { recursive: true, force: true });
  });

  function freshProfile(): string {
    return freshScenarioProfile(tempHome);
  }

  test('a default set with the host\'s Settings "Default" button survives a restart', async () => {
    test.setTimeout(180_000);
    setAuthenticated(sandbox, CODEX_HOST.id, true);
    setAuthenticated(sandbox, CLAUDE_HOST.id, true);
    const userData = freshProfile();

    launched = await launch(sandbox, userData, tempHome);
    const codexButton = await openHostDefaultButton(launched.page, CODEX_HOST.label, 'codex-sdk');
    await expect(codexButton).toHaveAttribute('aria-pressed', 'true');
    await expect(readPersistedRoute(launched.page)).resolves.toBeNull();

    await setDefaultInSettings(launched.page, CLAUDE_HOST.label, 'claude-agent-sdk');
    const claudeRoute = {
      version: 1,
      selection: { kind: 'cli', transport: 'claude-agent-sdk', permissionMode: 'native-cli' },
    };
    await expect.poll(() => readPersistedRoute(launched!.page)).toEqual(claudeRoute);

    await launched.app.close();
    launched = await launch(sandbox, userData, tempHome);
    const restored = await openHostDefaultButton(
      launched.page,
      CLAUDE_HOST.label,
      'claude-agent-sdk'
    );
    await expect(restored).toHaveAttribute('aria-pressed', 'true');
    await expect(
      await openHostDefaultButton(launched.page, CODEX_HOST.label, 'codex-sdk')
    ).toHaveAttribute('aria-pressed', 'false');
    await openRoutePicker(launched.page);
    await expectActiveRoute(launched.page, CLAUDE_HOST.label);
    await expect(readPersistedRoute(launched.page)).resolves.toEqual(claudeRoute);
    await expectNoVisibleChatError(launched.page);
  });

  test('a signed-out default sends through the ready route with a notice, then recovers', async () => {
    test.setTimeout(240_000);
    setAuthenticated(sandbox, CODEX_HOST.id, true);
    setAuthenticated(sandbox, CLAUDE_HOST.id, true);
    deterministicTurn = createDeterministicCodexTurn();
    const userData = freshProfile();

    launched = await launch(
      sandbox,
      userData,
      tempHome,
      deterministicTurn.executablePath,
      deterministicTurn.codexHome
    );
    const page = launched.page;
    await setDefaultInSettings(page, CLAUDE_HOST.label, 'claude-agent-sdk');
    const storedClaude = {
      version: 1,
      selection: { kind: 'cli', transport: 'claude-agent-sdk', permissionMode: 'native-cli' },
    };
    await expect.poll(() => readPersistedRoute(page)).toEqual(storedClaude);

    setAuthenticated(sandbox, CLAUDE_HOST.id, false);
    await recheckHostInSettings(page, CLAUDE_HOST.label, 'claude-agent-sdk', false);
    await openRoutePicker(page);
    await expect(page.getByTestId('chat-cli-login-warning')).toBeVisible({ timeout: 30_000 });
    await expectActiveRoute(page, CLAUDE_HOST.label);
    await waitForCliToolBridge(page);
    await page.evaluate(() =>
      (window as unknown as { __waypoint_clearToasts?: () => void }).__waypoint_clearToasts?.()
    );
    await page.getByTestId('ai-input').fill('E2E-3225: send while the default is signed out.');
    await expect(page.getByTestId('chat-send-button')).toBeEnabled();
    await page.getByTestId('chat-send-button').click();

    await expect(fallbackNotice(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('assistant-message').last()).toContainText(DEFAULT_ROUTE_REPLY, {
      timeout: 60_000,
    });
    const fallbackTurn = await readLatestTurn(page);
    expect(fallbackTurn).toMatchObject({
      transport: 'codex-sdk',
      host_id: CODEX_HOST.id,
      conversation_provider: 'codex-sdk',
      conversation_model: 'codex-sdk',
      turn_count: 1,
    });
    expect(JSON.parse(fallbackTurn!.route_snapshot_json)).toEqual({
      kind: 'cli',
      transport: 'codex-sdk',
      permissionMode: 'native-cli',
      permissions: DEFAULT_TURN_PERMISSIONS,
    });
    await expect(readPersistedRoute(page)).resolves.toEqual(storedClaude);
    await expectActiveRoute(page, CLAUDE_HOST.label);

    setAuthenticated(sandbox, CLAUDE_HOST.id, true);
    await recheckHostInSettings(page, CLAUDE_HOST.label, 'claude-agent-sdk', true);
    await openRoutePicker(page);
    await expect(page.getByTestId('chat-cli-login-warning')).toBeHidden({ timeout: 30_000 });
    await page.evaluate(() =>
      (window as unknown as { __waypoint_clearToasts?: () => void }).__waypoint_clearToasts?.()
    );
    await page.getByTestId('ai-input').fill('E2E-3225: send after the default recovers.');
    await page.getByTestId('chat-send-button').click();

    await expect
      .poll(async () => (await readLatestTurn(page))?.turn_count, { timeout: 30_000 })
      .toBe(2);
    const recoveredTurn = await readLatestTurn(page);
    expect(recoveredTurn).toMatchObject({
      transport: 'claude-agent-sdk',
      host_id: CLAUDE_HOST.id,
      conversation_provider: 'claude-agent-sdk',
    });
    expect(JSON.parse(recoveredTurn!.route_snapshot_json)).toEqual({
      kind: 'cli',
      transport: 'claude-agent-sdk',
      permissionMode: 'native-cli',
      permissions: DEFAULT_TURN_PERMISSIONS,
    });
    await expect(fallbackNotice(page)).toHaveCount(0);
    await expect(readPersistedRoute(page)).resolves.toEqual(storedClaude);
  });
});
