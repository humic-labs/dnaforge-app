// @electron-lane linux
import { join } from 'path';
import { test, expect } from './electron-fixtures';
import {
  AGENT_AUTH_FAKE_CLI_HOSTS,
  createFakeCliHostSandbox,
  type FakeCliHostSandbox,
} from './helpers/fake-cli-hosts';

type AgentBridgeDetection = {
  claudeCode: {
    cli: 'installed' | 'missing';
    path: string | null;
    auth: 'authenticated' | 'unauthenticated' | 'unknown';
  };
  codex: {
    cli: 'installed' | 'missing';
    path: string | null;
    auth: 'authenticated' | 'unauthenticated' | 'unknown';
  };
  grok: {
    cli: 'installed' | 'missing';
    path: string | null;
    auth: 'authenticated' | 'unauthenticated' | 'unknown';
  };
};

const DETECTION_AUTH_KEY_BY_TRANSPORT = {
  'codex-sdk': 'codex',
  'claude-agent-sdk': 'claudeCode',
  'grok-acp': 'grok',
} as const;

const CLAUDE_ENV_STRIP_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_NEWVAR',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_SESSION_ACCESS_TOKEN',
  'CLAUDE_CODE_WEBSOCKET_AUTH_FILE_DESCRIPTOR',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_REMOTE',
  'CLAUDE_SESSION_INGRESS_TOKEN_FILE',
] as const;

const CODEX_ENV_STRIP_KEYS = [
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_NEWVAR',
  'CODEX_API_KEY',
] as const;

test.describe('agent CLI auth flow with fake host CLIs', () => {
  let sandbox: FakeCliHostSandbox;
  let originalPath: string | undefined;
  let originalPoisonedEnv: Record<(typeof CLAUDE_ENV_STRIP_KEYS)[number], string | undefined>;
  let originalClaudeConfigDir: string | undefined;
  let originalClaudeSecureStorageConfigDir: string | undefined;
  let expectedClaudeConfigDir: string;
  let expectedClaudeSecureStorageConfigDir: string;
  let originalPoisonedCodexEnv: Record<(typeof CODEX_ENV_STRIP_KEYS)[number], string | undefined>;
  let originalCodexHome: string | undefined;
  let expectedCodexHome: string;

  test.beforeAll(() => {
    sandbox = createFakeCliHostSandbox();
    originalPath = process.env.PATH;
    process.env.PATH = sandbox.pathEnvValue;
    originalPoisonedEnv = Object.fromEntries(
      CLAUDE_ENV_STRIP_KEYS.map((key) => [key, process.env[key]])
    ) as Record<(typeof CLAUDE_ENV_STRIP_KEYS)[number], string | undefined>;
    originalClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
    originalClaudeSecureStorageConfigDir = process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
    expectedClaudeConfigDir = join(sandbox.rootDir, 'claude-config');
    expectedClaudeSecureStorageConfigDir = join(sandbox.rootDir, 'claude-securestorage');
    process.env.ANTHROPIC_API_KEY = 'sk-ant-invalid';
    process.env.ANTHROPIC_NEWVAR = 'future-sdk-auth-var';
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'ambient-oauth';
    process.env.CLAUDE_CODE_SESSION_ACCESS_TOKEN = 'ambient-session';
    process.env.CLAUDE_CODE_WEBSOCKET_AUTH_FILE_DESCRIPTOR = '9';
    process.env.CLAUDE_CODE_USE_BEDROCK = '1';
    process.env.CLAUDE_CODE_REMOTE = '1';
    process.env.CLAUDE_SESSION_INGRESS_TOKEN_FILE = '/tmp/ingress-token';
    process.env.CLAUDE_CONFIG_DIR = expectedClaudeConfigDir;
    process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR = expectedClaudeSecureStorageConfigDir;

    originalPoisonedCodexEnv = Object.fromEntries(
      CODEX_ENV_STRIP_KEYS.map((key) => [key, process.env[key]])
    ) as Record<(typeof CODEX_ENV_STRIP_KEYS)[number], string | undefined>;
    originalCodexHome = process.env.CODEX_HOME;
    expectedCodexHome = join(sandbox.rootDir, 'codex-home');
    process.env.OPENAI_API_KEY = 'sk-openai-invalid';
    process.env.OPENAI_BASE_URL = 'https://ambient.example/v1';
    process.env.OPENAI_NEWVAR = 'future-openai-auth-var';
    process.env.CODEX_API_KEY = 'codex-ambient-key';
    process.env.CODEX_HOME = expectedCodexHome;
  });

  test.beforeEach(() => {
    sandbox.reset();
  });

  test.afterAll(() => {
    if (originalPath === undefined) {
      delete process.env.PATH;
    } else {
      process.env.PATH = originalPath;
    }
    for (const key of CLAUDE_ENV_STRIP_KEYS) {
      const original = originalPoisonedEnv[key];
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    }
    if (originalClaudeConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = originalClaudeConfigDir;
    if (originalClaudeSecureStorageConfigDir === undefined) {
      delete process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
    } else {
      process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR = originalClaudeSecureStorageConfigDir;
    }
    for (const key of CODEX_ENV_STRIP_KEYS) {
      const original = originalPoisonedCodexEnv[key];
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    }
    if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalCodexHome;
    sandbox.cleanup();
  });

  function expectScrubbedClaudeEnv(env: Record<string, string>): void {
    expect(env.PATH).toContain(sandbox.binDir);
    expect(env.CLAUDE_CONFIG_DIR).toBe(expectedClaudeConfigDir);
    expect(env.CLAUDE_SECURESTORAGE_CONFIG_DIR).toBe(expectedClaudeSecureStorageConfigDir);
    for (const key of CLAUDE_ENV_STRIP_KEYS) {
      expect(env).not.toHaveProperty(key);
    }
  }

  function expectScrubbedCodexEnv(env: Record<string, string>): void {
    expect(env.PATH).toContain(sandbox.binDir);
    expect(env.CODEX_HOME).toBe(expectedCodexHome);
    for (const key of CODEX_ENV_STRIP_KEYS) {
      expect(env).not.toHaveProperty(key);
    }
  }

  function envForInvocation(hostId: string, argv: readonly string[]): Record<string, string> {
    const entry = sandbox
      .readHostEnvHistory(hostId)
      .find((candidate) => candidate.argv.join('\0') === argv.join('\0'));
    expect(entry, `fake CLI invocation not captured: ${argv.join(' ')}`).toBeDefined();
    return entry?.env ?? {};
  }

  test('scrubs poisoned Claude auth env before spawning Claude CLI status and login', async ({
    page,
  }) => {
    const claudeHost = AGENT_AUTH_FAKE_CLI_HOSTS.find(
      (host) => host.transport === 'claude-agent-sdk'
    );
    if (!claudeHost) throw new Error('Claude fake CLI host is not configured.');

    await page.evaluate(async () => window.electronAPI.agentSdk.detect());
    expectScrubbedClaudeEnv(envForInvocation(claudeHost.id, ['auth', 'status', '--json']));

    const authResult = await page.evaluate(async () =>
      window.electronAPI.agentSdk.authenticate('claude-agent-sdk', { authId: 'env-scrub' })
    );
    expect(authResult).toEqual(
      expect.objectContaining({
        ok: true,
        transport: 'claude-agent-sdk',
      })
    );
    expectScrubbedClaudeEnv(envForInvocation(claudeHost.id, ['auth', 'login', '--claudeai']));
    expectScrubbedClaudeEnv(envForInvocation(claudeHost.id, ['auth', 'status', '--json']));
  });

  test('scrubs ambient OpenAI/Codex auth env so a ChatGPT session is never misdetected as apikey', async ({
    page,
  }) => {
    const codexHost = AGENT_AUTH_FAKE_CLI_HOSTS.find((host) => host.transport === 'codex-sdk');
    if (!codexHost) throw new Error('Codex fake CLI host is not configured.');

    const authResult = await page.evaluate(async () =>
      window.electronAPI.agentSdk.authenticate('codex-sdk', { authId: 'codex-env-scrub' })
    );
    expect(authResult).toEqual(expect.objectContaining({ ok: true, transport: 'codex-sdk' }));

    const detection = (await page.evaluate(async () =>
      window.electronAPI.agentSdk.detect()
    )) as AgentBridgeDetection & {
      codex: { auth: string; authMode: 'chatgpt' | 'apikey' | null };
    };

    expect(detection.codex.auth).toBe('authenticated');
    expect(detection.codex.authMode).toBe('chatgpt');

    expectScrubbedCodexEnv(envForInvocation(codexHost.id, ['login']));
    expectScrubbedCodexEnv(envForInvocation(codexHost.id, ['login', 'status']));
  });

  test('authenticates CLI hosts through Settings and refreshes detection', async ({ page }) => {
    await page.getByTestId('settings-button').click();
    await expect(page.getByTestId('settings-ai-host')).toBeVisible({ timeout: 10_000 });

    for (const host of AGENT_AUTH_FAKE_CLI_HOSTS) {
      const tab = page.getByTestId(`assistant-host-tab-${host.transport}`);
      const tabStatus = page.getByTestId(`assistant-host-tab-status-${host.transport}`);
      await expect(tab).toContainText(host.label, { timeout: 10_000 });
      await expect(tabStatus).toHaveText('Not signed in', { timeout: 10_000 });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      const row = page.getByTestId(`assistant-host-row-${host.transport}`);
      await expect(row).toContainText(host.label, { timeout: 10_000 });

      await row.getByTestId(`agent-cli-auth-${host.transport}`).click();

      await expect(row.getByTestId(`agent-cli-auth-log-${host.transport}`)).toContainText(
        host.expectedAuthLogText,
        { timeout: 10_000 }
      );
      await expect(row.getByTestId(`agent-cli-auth-result-${host.transport}`)).toContainText(
        'Sign-in complete',
        { timeout: 10_000 }
      );
      await expect(tabStatus).toHaveText('Ready', { timeout: 10_000 });
      await expect(row.getByTestId(`agent-cli-auth-${host.transport}`)).toHaveCount(0);
      const useButton = row.getByTestId(`agent-cli-use-${host.transport}`);
      await expect(useButton).toHaveText(/^(Set as default|Default)$/);
      if ((await useButton.getAttribute('aria-pressed')) === 'true') {
        await expect(row).toHaveAttribute('aria-current', 'true');
        await expect(useButton).toBeDisabled();
      } else {
        await expect(useButton).toBeEnabled();
      }
      expect(sandbox.readHostState(host.id).authenticated).toBe(true);
    }

    const detection = await page.evaluate(async () => {
      return (await window.electronAPI.agentSdk.detect()) as AgentBridgeDetection;
    });

    for (const host of AGENT_AUTH_FAKE_CLI_HOSTS) {
      const detectionKey =
        DETECTION_AUTH_KEY_BY_TRANSPORT[
          host.transport as keyof typeof DETECTION_AUTH_KEY_BY_TRANSPORT
        ];
      if (!detectionKey) {
        throw new Error(`No detection key mapped for fake CLI host transport ${host.transport}`);
      }
      expect(detection[detectionKey].cli).toBe('installed');
      expect(detection[detectionKey].path).toContain(`${sandbox.binDir}/`);
      expect(detection[detectionKey].auth).toBe('authenticated');
    }
  });

  test('authenticates the active CLI host directly from the chat composer', async ({ page }) => {
    for (const host of AGENT_AUTH_FAKE_CLI_HOSTS) {
      await page.getByTestId('settings-button').click();
      await expect(page.getByTestId('settings-ai-host')).toBeVisible({ timeout: 10_000 });

      const tab = page.getByTestId(`assistant-host-tab-${host.transport}`);
      await expect(tab).toContainText(host.label, { timeout: 10_000 });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      const row = page.getByTestId(`assistant-host-row-${host.transport}`);
      await expect(row).toContainText(host.label, { timeout: 10_000 });

      await row.getByTestId(`agent-cli-auth-${host.transport}`).click();
      await expect(row.getByTestId(`agent-cli-auth-result-${host.transport}`)).toContainText(
        'Sign-in complete',
        { timeout: 10_000 }
      );
      await expect(page.getByTestId(`assistant-host-tab-status-${host.transport}`)).toHaveText(
        'Ready',
        { timeout: 10_000 }
      );
      const useButton = row.getByTestId(`agent-cli-use-${host.transport}`);
      await expect(useButton).toHaveText(/^(Set as default|Default)$/);
      if ((await useButton.getAttribute('aria-pressed')) === 'false') {
        await expect(useButton).toBeEnabled();
        await useButton.click();
      }
      await expect(useButton).toHaveAttribute('aria-pressed', 'true');
      await expect(useButton).toBeDisabled();

      await page.getByTestId('ai-tools-button').click();
      await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 });
      const selector = page.getByTestId('model-selector-button');
      await selector.click();
      await page.getByTestId(`chat-assistant-route-option-${host.id}`).click();
      await expect(selector).toHaveAttribute('aria-label', `Run with: ${host.label}`, {
        timeout: 10_000,
      });

      sandbox.reset();

      const sidebar = page.getByTestId('ai-conversations-sidebar');
      await expect(sidebar).toBeVisible();
      await page.getByTestId('ai-tools-button').click();
      await expect(sidebar).toBeHidden();
      await page.getByTestId('ai-tools-button').click();
      await expect(sidebar).toBeVisible();
      await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 });
      await expect(selector).toHaveAttribute('aria-label', `Run with: ${host.label}`, {
        timeout: 10_000,
      });

      const authButton = page.getByTestId('chat-cli-login-warning');
      await expect(authButton).toHaveText('Authenticate', { timeout: 10_000 });
      await page.getByTestId('ai-input').fill(`Auth smoke through ${host.label}`);
      await expect(page.getByTestId('chat-send-button')).toBeDisabled();

      await authButton.click();
      await expect(authButton).toBeHidden({ timeout: 10_000 });
      await expect(page.getByTestId('chat-send-button')).toBeEnabled();
      await expect(page.getByTestId('settings-ai-host')).toBeHidden();
      expect(sandbox.readHostState(host.id).authenticated).toBe(true);

      const detection = await page.evaluate(async () => {
        return (await window.electronAPI.agentSdk.detect()) as AgentBridgeDetection;
      });
      const detectionKey =
        DETECTION_AUTH_KEY_BY_TRANSPORT[
          host.transport as keyof typeof DETECTION_AUTH_KEY_BY_TRANSPORT
        ];
      if (!detectionKey) {
        throw new Error(`No detection key mapped for fake CLI host transport ${host.transport}`);
      }
      expect(detection[detectionKey].auth).toBe('authenticated');
    }
  });
});
