// @electron-lane macos-gpu
import { basename } from 'node:path';
import type { Page } from '@playwright/test';
import { ELECTRON_E2E_API_PORT, expect, fileTreeItemByName, test } from './electron-fixtures';
import { createCapabilityCodexFixture } from './fixtures/agent-capability-codex';
import { canonicalToolCalls, type ProviderTraceEvent } from './helpers/agent-trace-oracle';
import { assertDevMcpStdioLaunchAvailable } from './helpers/mcp-stdio-launch';

const TEST_API_PORT = Number(ELECTRON_E2E_API_PORT);
const HEALTH_URL = `http://127.0.0.1:${TEST_API_PORT}/health`;
const TURN_TIMEOUT_MS = 6 * 60_000;

interface CliScenario {
  name: string;
  provider: 'codex-sdk' | 'claude-agent-sdk';
  routeOptionTestId: string;
}

const SCENARIOS: CliScenario[] = [
  {
    name: 'Codex',
    provider: 'codex-sdk',
    routeOptionTestId: 'chat-assistant-route-option-codex-cli',
  },
  {
    name: 'Claude Code',
    provider: 'claude-agent-sdk',
    routeOptionTestId: 'chat-assistant-route-option-claude-code',
  },
];

const EXPECTED_DEFAULT_CLI_TOOL_COUNT = 75;
const DETERMINISTIC_CODEX_REPLY = 'DNAFORGE_MCP_PREFLIGHT_READY';
const DETERMINISTIC_CONVERSATION_TITLE = 'DNAForge MCP bridge readiness';
const TITLE_PROMPT_PREFIX = 'Name this conversation for a chat history list.';

interface TraceEnvelope {
  type: 'trace';
  event?: ProviderTraceEvent;
}

async function waitForSidecar(): Promise<void> {
  await expect
    .poll(
      () =>
        fetch(HEALTH_URL)
          .then((response) => response.ok)
          .catch(() => false),
      { timeout: 60_000, message: `sidecar /health never came up at ${HEALTH_URL}` }
    )
    .toBe(true);
}

function providerEvents(trace: TraceEnvelope[]): ProviderTraceEvent[] {
  return trace
    .filter((envelope) => envelope.type === 'trace' && envelope.event)
    .map((envelope) => envelope.event as ProviderTraceEvent);
}

async function startUiTraceCapture(page: Page): Promise<void> {
  await page.evaluate(() => {
    const captured: unknown[] = [];
    const unsubscribe = window.electronAPI.agentSession.onEvent((payload) =>
      captured.push(payload)
    );
    (
      window as unknown as {
        __e2e2076Trace?: { captured: unknown[]; unsubscribe: () => void };
      }
    ).__e2e2076Trace = { captured, unsubscribe };
  });
}

async function finishUiTraceCapture(page: Page): Promise<TraceEnvelope[]> {
  return page.evaluate(() => {
    const target = window as unknown as {
      __e2e2076Trace?: { captured: unknown[]; unsubscribe: () => void };
    };
    const captured = target.__e2e2076Trace?.captured ?? [];
    target.__e2e2076Trace?.unsubscribe();
    delete target.__e2e2076Trace;
    return captured as TraceEnvelope[];
  });
}

async function snapshotUiTraceCapture(page: Page): Promise<TraceEnvelope[]> {
  return page.evaluate(() => {
    const target = window as unknown as {
      __e2e2076Trace?: { captured: unknown[]; unsubscribe: () => void };
    };
    return (target.__e2e2076Trace?.captured ?? []) as TraceEnvelope[];
  });
}

async function assistantSurfaceContains(page: Page, text: string): Promise<boolean> {
  return page.evaluate(
    (expected) =>
      [
        ...document.querySelectorAll('[data-testid="assistant-message"], [class~="group/stream"]'),
      ].some((element) => element.textContent?.includes(expected)),
    text
  );
}

test.describe('deterministic first-use MCP preflight', () => {
  let fakeCli: ReturnType<typeof createCapabilityCodexFixture>;
  let originalCodexPath: string | undefined;
  let originalCodexHome: string | undefined;

  test.beforeAll(() => {
    fakeCli = createCapabilityCodexFixture({
      commandAnswer: DETERMINISTIC_CONVERSATION_TITLE,
      responses: [
        {
          includes: 'Confirm that the DNAForge MCP bridge is ready.',
          answer: DETERMINISTIC_CODEX_REPLY,
        },
        { includes: 'Answer without calling a DNAForge tool.', answer: DETERMINISTIC_CODEX_REPLY },
      ],
      mcpServerNames: ['dnaforge'],
    });
    originalCodexPath = process.env.DNAFORGE_CODEX_PATH;
    originalCodexHome = process.env.CODEX_HOME;
    process.env.DNAFORGE_CODEX_PATH = fakeCli.executablePath;
    process.env.CODEX_HOME = fakeCli.codexHomeDirectory;
  });

  test.afterAll(() => {
    if (originalCodexPath === undefined) delete process.env.DNAFORGE_CODEX_PATH;
    else process.env.DNAFORGE_CODEX_PATH = originalCodexPath;
    if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalCodexHome;
    fakeCli.cleanup();
  });

  test('first-use composer attaches the MCP bridge without waiting for a separate diagnostic', async ({
    noWorkspacePage: page,
  }) => {
    await waitForSidecar();
    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('model-selector-button').click();
    const codexOption = page.getByTestId('chat-assistant-route-option-codex-cli');
    await expect(codexOption).not.toContainText(/checking|needs login|install cli/i, {
      timeout: 20_000,
    });
    await codexOption.click();

    await page.getByTestId('ai-input').fill('Confirm that the DNAForge MCP bridge is ready.');
    await page.getByTestId('chat-send-button').click();
    await expect(page.getByTestId('assistant-message').last()).toContainText(
      DETERMINISTIC_CODEX_REPLY,
      { timeout: 60_000 }
    );
    await expect(page.getByTestId('ai-error')).toHaveCount(0);

    const chatInvocations = () =>
      fakeCli
        .readInvocations()
        .filter((invocation) => !invocation.prompt.startsWith(TITLE_PROMPT_PREFIX));
    const titleInvocations = () =>
      fakeCli
        .readInvocations()
        .filter((invocation) => invocation.prompt.startsWith(TITLE_PROMPT_PREFIX));
    await expect.poll(chatInvocations, { timeout: 10_000 }).toHaveLength(1);
    expect(chatInvocations()[0].config).toMatchObject({
      mcp_servers: {
        dnaforge: {
          command: expect.any(String),
          args: expect.any(Array),
          env: expect.any(Object),
        },
      },
    });
    await expect.poll(titleInvocations, { timeout: 10_000 }).toHaveLength(1);
    expect(titleInvocations()[0].config).toMatchObject({
      mcp_servers: { dnaforge: { enabled: false } },
    });
    expect(fakeCli.readInvocations()).toHaveLength(2);
    await expect(page.getByRole('tab', { name: DETERMINISTIC_CONVERSATION_TITLE })).toBeVisible();
    await expect(
      page.getByTestId('ai-conversation-row').filter({ hasText: DETERMINISTIC_CONVERSATION_TITLE })
    ).toHaveCount(1);
  });

  test('mounted-workspace composer exposes and persists ordinary zero-tool provider prose', async ({
    page,
    workspace,
  }) => {
    await waitForSidecar();
    const expectedFile = basename(workspace.gbFile);
    await expect(fileTreeItemByName(page, expectedFile)).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('model-selector-button').click();
    const codexOption = page.getByTestId('chat-assistant-route-option-codex-cli');
    await expect(codexOption).not.toContainText(/checking|needs login|install cli/i, {
      timeout: 20_000,
    });
    await codexOption.click();

    await page.getByTestId('ai-input').fill('Answer without calling a DNAForge tool.');
    await page.getByTestId('chat-send-button').click();
    await expect(page.getByTestId('assistant-message').last()).toContainText(
      DETERMINISTIC_CODEX_REPLY,
      { timeout: 60_000 }
    );
    await expect(page.getByTestId('ai-error')).toHaveCount(0);
    expect(await assistantSurfaceContains(page, DETERMINISTIC_CODEX_REPLY)).toBe(true);

    await page.reload();
    await expect(page.getByTestId('ai-tools-button')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('assistant-message').last()).toContainText(
      DETERMINISTIC_CODEX_REPLY,
      { timeout: 20_000 }
    );
  });
});

test.describe('MCP tool findability — both live CLIs', () => {
  test.beforeEach(() => {
    test.skip(process.env.LIVE_CLI_E2E !== '1', 'gated live-CLI turn — E2E-2076');
  });

  for (const scenario of SCENARIOS) {
    test(`${scenario.name}: grounds a general answer, then completes list_files`, async ({
      electronApp,
      page,
      workspace,
    }) => {
      test.setTimeout(TURN_TIMEOUT_MS);
      assertDevMcpStdioLaunchAvailable();
      await waitForSidecar();
      const mainOutput: string[] = [];
      const capture = (chunk: Buffer | string): void => {
        mainOutput.push(String(chunk));
        while (mainOutput.join('').length > 32 * 1024) mainOutput.shift();
      };
      electronApp.process().stdout?.on('data', capture);
      electronApp.process().stderr?.on('data', capture);

      const expectedFile = basename(workspace.gbFile);
      await expect(fileTreeItemByName(page, expectedFile)).toBeVisible({ timeout: 20_000 });
      await page.getByTestId('ai-tools-button').click();
      await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('model-selector-button').click();
      const initialRouteOption = page.getByTestId(scenario.routeOptionTestId);
      await expect(initialRouteOption).not.toContainText(/checking|needs login|install cli/i, {
        timeout: 20_000,
      });
      await initialRouteOption.click();
      await expect(page.getByTestId('model-selector-button')).toContainText(scenario.name, {
        timeout: 10_000,
      });

      await startUiTraceCapture(page);
      await page.getByTestId('ai-input').fill('In one short sentence, what is two plus two?');
      await page.getByTestId('chat-send-button').click();
      await expect(page.getByTestId('ai-stop-button')).toHaveCount(0, { timeout: 60_000 });
      const generalTrace = await finishUiTraceCapture(page);
      expect(canonicalToolCalls(providerEvents(generalTrace))).toEqual([]);
      await expect(page.getByTestId('assistant-message').last()).toContainText(/4|four/i);
      await expect(page.getByTestId('ai-error')).toHaveCount(0);

      await startUiTraceCapture(page);
      await page
        .getByTestId('ai-input')
        .fill(`List the files in this workspace and tell me whether ${expectedFile} is present.`);
      await page.getByTestId('chat-send-button').click();
      await expect
        .poll(
          async () => {
            const calls = canonicalToolCalls(providerEvents(await snapshotUiTraceCapture(page)));
            return calls.find((call) => call.name === 'list_files')?.status ?? 'missing';
          },
          {
            timeout: 90_000,
            message: 'the visible composer never completed list_files',
          }
        )
        .toBe('completed');
      await expect(page.getByTestId('ai-stop-button')).toHaveCount(0, { timeout: 60_000 });
      const uiTrace = await finishUiTraceCapture(page);
      const events = providerEvents(uiTrace);
      console.log(
        `[E2E-2076:${scenario.provider}:result-text] ${events
          .filter((event) => event.display?.kind === 'result')
          .map((event) => event.display?.text ?? '')
          .join(' | ')}`
      );
      await expect(page.getByTestId('assistant-message').last()).toContainText(expectedFile, {
        timeout: 10_000,
      });
      const calls = canonicalToolCalls(events);
      console.log(
        `[E2E-2076:${scenario.provider}:composer] calls=${calls
          .map((call) => `${call.name}:${call.status}`)
          .join(',')}`
      );

      const listFilesCall = calls.find((call) => call.name === 'list_files');
      expect(
        listFilesCall?.status,
        `list_files must complete, not merely appear. Calls: ${calls
          .map((call) => `${call.name}:${call.status}`)
          .join(', ')}`
      ).toBe('completed');
      expect(calls.filter((call) => call.status === 'failed')).toEqual([]);
      expect(events.filter((event) => event.display?.kind === 'command')).toEqual([]);
      const parityMatch = mainOutput
        .join('')
        .match(
          new RegExp(
            `\\[agent-sdk\\] DNAForge MCP catalog parity PASS for ${scenario.provider}: tools=(\\d+)`
          )
        );
      expect(
        parityMatch,
        'the real provider turn must pass complete MCP catalog parity'
      ).not.toBeNull();
      expect(
        Number(parityMatch?.[1]),
        'the default in-app grant must expose the complete 70-renderer + 5-sidecar catalog'
      ).toBe(EXPECTED_DEFAULT_CLI_TOOL_COUNT);
      console.log(
        `[E2E-2076:${scenario.provider}:catalog] exact-authorized-tools=${parityMatch?.[1]}`
      );
    });
  }
});
