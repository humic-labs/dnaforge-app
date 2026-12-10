// @electron-lane linux
import type { Page } from '@playwright/test';
import { test, expect } from './electron-fixtures';

type AgentBridgeDetection = {
  claudeCode: {
    cli: 'installed' | 'missing';
    path: string | null;
    auth: 'authenticated' | 'unauthenticated' | 'unknown';
    keychainEntryPresent: boolean | null;
    credentialsFilePresent: boolean | null;
  };
  codex: {
    cli: 'installed' | 'missing';
    path: string | null;
    auth: 'authenticated' | 'unauthenticated' | 'unknown';
    authMode: 'chatgpt' | 'apikey' | null;
    authFilePresent: boolean;
  };
};

type AgentBridgeQueryResult = {
  transport: unknown;
  ok: boolean;
  text: string;
  error?: string;
  durationMs: number;
};

type AgentBridgeQueryOptions = {
  purpose?: 'probe' | 'chat';
  cwd?: string | null;
  queryId?: string;
  emitTrace?: boolean;
  permissionMode?: 'app-supervised' | 'native-cli';
};
type AgentBridgeTraceEnvelope = {
  queryId: string;
  event: {
    transport: string;
    providerEventType: string;
    display: {
      kind: string;
      title: string;
      text?: string;
    };
  };
};

async function callAgentDetect(page: Page) {
  return page.evaluate(async () => {
    return (await window.electronAPI.agentSdk.detect()) as AgentBridgeDetection;
  });
}

async function callAgentQuery(
  page: Page,
  transport: string,
  prompt: string,
  options?: AgentBridgeQueryOptions
) {
  return page.evaluate(
    async ({ transport: t, prompt: p, options: o }) => {
      return (await window.electronAPI.agentSdk.query(t, p, o)) as AgentBridgeQueryResult;
    },
    { transport, prompt, options }
  );
}

test.describe('agentSdk bridge', () => {
  test('preload exposes agentSdk and detect crosses the real bridge', async ({ page }) => {
    const detection = await callAgentDetect(page);

    expect(detection).toEqual(
      expect.objectContaining({
        claudeCode: expect.objectContaining({
          cli: expect.stringMatching(/^(installed|missing)$/),
          auth: expect.stringMatching(/^(authenticated|unauthenticated|unknown)$/),
        }),
        codex: expect.objectContaining({
          cli: expect.stringMatching(/^(installed|missing)$/),
          auth: expect.stringMatching(/^(authenticated|unauthenticated|unknown)$/),
          authFilePresent: expect.any(Boolean),
        }),
      })
    );

    if (detection.codex.cli === 'missing') {
      expect(detection.codex.path).toBeNull();
      expect(detection.codex.auth).toBe('unauthenticated');
    } else {
      expect(typeof detection.codex.path).toBe('string');
    }
  });

  test('preload exposes the scoped trace event subscription', async ({ page }) => {
    await expect(
      page.evaluate(() => typeof window.electronAPI.agentSdk.onTraceEvent)
    ).resolves.toBe('function');
  });

  test('preload exposes CLI auth flow methods without launching an unknown transport', async ({
    page,
  }) => {
    await expect(page.evaluate(() => typeof window.electronAPI.agentSdk.onAuthEvent)).resolves.toBe(
      'function'
    );
    await expect(
      page.evaluate(() => typeof window.electronAPI.agentSdk.authenticate)
    ).resolves.toBe('function');
    await expect(
      page.evaluate(async () => window.electronAPI.agentSdk.authenticate('unknown-sdk', {}))
    ).resolves.toEqual(
      expect.objectContaining({
        ok: false,
        error: 'Unknown agent transport: unknown-sdk',
      })
    );
  });

  test('query validation errors return through preload and main IPC', async ({ page }) => {
    await expect(callAgentQuery(page, 'codex-sdk', '')).resolves.toEqual(
      expect.objectContaining({
        transport: 'codex-sdk',
        ok: false,
        text: '',
        error: 'agentSdk:query requires a non-empty prompt.',
        durationMs: 0,
      })
    );

    await expect(callAgentQuery(page, 'unknown-sdk', 'hello')).resolves.toEqual(
      expect.objectContaining({
        transport: 'unknown-sdk',
        ok: false,
        text: '',
        error: 'Unknown agent transport: unknown-sdk',
        durationMs: 0,
      })
    );
  });

  test('codex live query reaches the actual SDK when explicitly enabled', async ({ page }) => {
    test.skip(
      process.env.WAYPOINT_RUN_LIVE_AGENT_SDK !== '1',
      'Set WAYPOINT_RUN_LIVE_AGENT_SDK=1 to spend a real local Codex CLI query.'
    );

    const detection = await callAgentDetect(page);
    test.skip(
      detection.codex.cli !== 'installed' || detection.codex.auth !== 'authenticated',
      'Codex CLI is not installed and authenticated on this machine.'
    );

    const result = await callAgentQuery(page, 'codex-sdk', 'Reply with exactly: waypoint-ok', {
      purpose: 'chat',
      cwd: process.cwd(),
    });

    expect(result).toEqual(
      expect.objectContaining({
        transport: 'codex-sdk',
        ok: true,
      })
    );
    expect(result.text.toLowerCase()).toContain('waypoint-ok');
    expect(result.durationMs).toBeGreaterThan(0);
  });

  test('codex live traced query emits provider-native events when explicitly enabled', async ({
    page,
  }) => {
    test.skip(
      process.env.WAYPOINT_RUN_LIVE_AGENT_SDK !== '1',
      'Set WAYPOINT_RUN_LIVE_AGENT_SDK=1 to spend a real local Codex CLI traced query.'
    );

    const detection = await callAgentDetect(page);
    test.skip(
      detection.codex.cli !== 'installed' || detection.codex.auth !== 'authenticated',
      'Codex CLI is not installed and authenticated on this machine.'
    );

    const result = await page.evaluate(async (cwd) => {
      const queryId = `trace-${Date.now()}`;
      const events: AgentBridgeTraceEnvelope[] = [];
      const unsubscribe = window.electronAPI.agentSdk.onTraceEvent((payload: unknown) => {
        const envelope = payload as AgentBridgeTraceEnvelope;
        if (envelope.queryId === queryId) events.push(envelope);
      });
      try {
        const query = (await window.electronAPI.agentSdk.query(
          'codex-sdk',
          'Reply with exactly: waypoint-trace-ok',
          {
            purpose: 'chat',
            cwd,
            queryId,
            emitTrace: true,
            permissionMode: 'app-supervised',
          }
        )) as AgentBridgeQueryResult;
        return { query, events };
      } finally {
        unsubscribe();
      }
    }, process.cwd());

    expect(result.query).toEqual(
      expect.objectContaining({
        transport: 'codex-sdk',
        ok: true,
      })
    );
    expect(result.query.text.toLowerCase()).toContain('waypoint-trace-ok');
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events).toContainEqual(
      expect.objectContaining({
        queryId: expect.any(String),
        event: expect.objectContaining({
          transport: 'codex-sdk',
          providerEventType: expect.any(String),
          display: expect.objectContaining({
            kind: expect.any(String),
            title: expect.any(String),
          }),
        }),
      })
    );
  });

  test('claude live query reaches the actual SDK when explicitly enabled', async ({ page }) => {
    test.skip(
      process.env.WAYPOINT_RUN_LIVE_AGENT_SDK !== '1',
      'Set WAYPOINT_RUN_LIVE_AGENT_SDK=1 to spend a real local Claude Code query.'
    );

    const detection = await callAgentDetect(page);
    test.skip(
      detection.claudeCode.cli !== 'installed' || detection.claudeCode.auth !== 'authenticated',
      'Claude Code CLI is not installed and authenticated on this machine.'
    );

    const result = await callAgentQuery(
      page,
      'claude-agent-sdk',
      'Reply with exactly: waypoint-ok',
      {
        purpose: 'chat',
        cwd: process.cwd(),
      }
    );

    expect(result).toEqual(
      expect.objectContaining({
        transport: 'claude-agent-sdk',
        ok: true,
      })
    );
    expect(result.text.toLowerCase()).toContain('waypoint-ok');
    expect(result.durationMs).toBeGreaterThan(0);
  });
});
