// @electron-lane macos-gpu
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createCapabilityCodexFixture,
  type CapabilityCodexInvocation,
} from './fixtures/agent-capability-codex';

import { ELECTRON_E2E_API_PORT, expect, test } from './electron-fixtures';

const TEST_API_PORT = Number(ELECTRON_E2E_API_PORT);
const HEALTH_URL = `http://127.0.0.1:${TEST_API_PORT}/health`;
const FIRST_MARKER = 'E2E2228_CONTINUITY_FIRST';
const SECOND_MARKER = 'E2E2228_CONTINUITY_SECOND';
const FIRST_ANSWER = 'E2E2228_CONTINUITY_FIRST_DONE';
const SECOND_ANSWER = 'E2E2228_CONTINUITY_SECOND_DONE';
const FIRST_RESPONSE = `${FIRST_ANSWER} ${'alpha '.repeat(240)}`.trim();
const SECOND_RESPONSE = `${SECOND_ANSWER} ${'beta '.repeat(240)}`.trim();
const FAILED_RESUME_MARKER = 'E2E2228_CONTINUITY_FAIL_RESUME';
const RECOVERY_MARKER = 'E2E2228_CONTINUITY_EXPLICIT_RECOVERY';
const RECOVERY_ANSWER = 'E2E2228_CONTINUITY_RECOVERY_DONE';

interface InvocationRecord extends CapabilityCodexInvocation {
  mcpToken: string;
  mcpTurnId: string;
}

function createContinuationCodexCli() {
  return createCapabilityCodexFixture({
    responses: [
      { includes: RECOVERY_MARKER, answer: RECOVERY_ANSWER },
      { includes: FAILED_RESUME_MARKER, error: 'DETERMINISTIC_RESUME_FAILURE' },
      { includes: SECOND_MARKER, answer: SECOND_RESPONSE },
      { includes: FIRST_MARKER, answer: FIRST_RESPONSE },
    ],
  });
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

function readInvocations(path: string): InvocationRecord[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CapabilityCodexInvocation)
    .flatMap((invocation) => {
      const config = invocation.config as {
        mcp_servers?: { dnaforge?: { env?: Record<string, string> } };
      };
      const env = config?.mcp_servers?.dnaforge?.env;
      return env
        ? [
            {
              ...invocation,
              mcpToken: env.DNAFORGE_MCP_SESSION_TOKEN,
              mcpTurnId: env.DNAFORGE_MCP_TURN_ID,
            },
          ]
        : [];
    });
}

test.describe('provider conversation continuity', () => {
  let fakeCli: ReturnType<typeof createContinuationCodexCli>;
  let originalCodexPath: string | undefined;
  let originalCodexHome: string | undefined;

  test.beforeAll(() => {
    fakeCli = createContinuationCodexCli();
    originalCodexPath = process.env.DNAFORGE_CODEX_PATH;
    originalCodexHome = process.env.CODEX_HOME;
    process.env.DNAFORGE_CODEX_PATH = fakeCli.executablePath;
    process.env.CODEX_HOME = fakeCli.codexHomeDirectory;
  });

  test.beforeEach(() => {
    fakeCli.resetRecords();
  });

  test.afterAll(() => {
    if (originalCodexPath === undefined) delete process.env.DNAFORGE_CODEX_PATH;
    else process.env.DNAFORGE_CODEX_PATH = originalCodexPath;
    if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalCodexHome;
    fakeCli.cleanup();
  });

  test('repeated provider IDs stay durable while the second Codex turn resumes', async ({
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

    const input = page.getByTestId('ai-input');
    await input.fill(`[${FIRST_MARKER}] Answer the first turn.`);
    await input.press('Enter');
    await expect(page.getByTestId('assistant-message')).toContainText(FIRST_ANSWER, {
      timeout: 60_000,
    });
    await expect(page.getByTestId('ai-stop-button')).toHaveCount(0, { timeout: 60_000 });

    await input.fill(`[${SECOND_MARKER}] Answer the follow-up.`);
    await input.press('Enter');
    const assistantMessages = page.getByTestId('assistant-message');
    await expect(assistantMessages).toHaveCount(2, { timeout: 60_000 });
    await expect(assistantMessages.nth(1)).toContainText(SECOND_ANSWER);
    await expect(page.getByTestId('ai-error')).toHaveCount(0);
    await expect(page.getByTestId('ai-stop-button')).toHaveCount(0, { timeout: 60_000 });

    await expect
      .poll(
        () =>
          page.evaluate(
            async ({ firstResponse, secondResponse }) =>
              window.electronAPI.db.select<
                Array<{ id: string; turn_id: string | null; content: string }>
              >(
                `SELECT id, turn_id, content
                   FROM messages
                  WHERE role = 'assistant' AND content IN (?, ?)
                  ORDER BY created_at`,
                [firstResponse, secondResponse]
              ),
            { firstResponse: FIRST_RESPONSE, secondResponse: SECOND_RESPONSE }
          ),
        { timeout: 10_000, message: 'both reused-provider-ID answers must commit to SQLite' }
      )
      .toHaveLength(2);
    const persistedRows = await page.evaluate(
      async ({ firstResponse, secondResponse }) =>
        window.electronAPI.db.select<
          Array<{ id: string; turn_id: string | null; content: string }>
        >(
          `SELECT id, turn_id, content
             FROM messages
            WHERE role = 'assistant' AND content IN (?, ?)
            ORDER BY created_at`,
          [firstResponse, secondResponse]
        ),
      { firstResponse: FIRST_RESPONSE, secondResponse: SECOND_RESPONSE }
    );
    expect(new Set(persistedRows.map((row) => row.id))).toHaveProperty('size', 2);
    expect(new Set(persistedRows.map((row) => row.turn_id))).toHaveProperty('size', 2);
    expect(persistedRows.every((row) => row.id !== 'assistant-text:codex-sdk:item_2')).toBe(true);

    const scrollArea = page.getByTestId('chat-messages-scroll');
    await input.fill('Draft line one\nDraft line two\nDraft line three');
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    await scrollArea.evaluate((element) => {
      element.scrollTop = Math.floor((element.scrollHeight - element.clientHeight) / 2);
    });
    const readTranscriptGeometry = () =>
      scrollArea.evaluate((element) => ({
        assistantRows: element.querySelectorAll('[data-testid="assistant-message"]').length,
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        scrollTop: element.scrollTop,
      }));
    const beforeClear = await readTranscriptGeometry();
    expect(beforeClear.scrollHeight).toBeGreaterThan(beforeClear.clientHeight);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    expect(await readTranscriptGeometry()).toEqual(beforeClear);

    await input.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await input.press('Backspace');
    await expect(input).toHaveValue('');
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    const afterClear = await readTranscriptGeometry();
    expect(afterClear.assistantRows).toBe(beforeClear.assistantRows);
    expect(afterClear.scrollHeight).toBe(beforeClear.scrollHeight);
    expect(afterClear.scrollTop).toBe(beforeClear.scrollTop);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('ai-tools-button')).toBeVisible({ timeout: 20_000 });
    if (!(await page.getByTestId('chat-composer').isVisible())) {
      await page.getByTestId('ai-tools-button').click();
    }
    await expect(page.getByTestId('assistant-message')).toHaveCount(2, { timeout: 20_000 });
    await expect(page.getByTestId('assistant-message').nth(0)).toContainText(FIRST_ANSWER);
    await expect(page.getByTestId('assistant-message').nth(1)).toContainText(SECOND_ANSWER);

    await expect.poll(() => readInvocations(fakeCli.invocationsPath).length).toBe(2);
    const [first, second] = readInvocations(fakeCli.invocationsPath);

    expect(first.threadMethod).toBe('thread/start');
    expect(second.threadMethod).toBe('thread/resume');
    expect(first.threadId).not.toBe('');
    expect(second.threadId).toBe(first.threadId);

    expect(first.prompt).toContain(FIRST_MARKER);
    expect(first.prompt).not.toContain(SECOND_MARKER);
    expect(second.prompt).toContain(SECOND_MARKER);
    expect(second.prompt).not.toContain(FIRST_MARKER);
    expect(second.prompt).toMatch(
      /<wp-current-user-request-[a-z0-9]+ role="user">[^<]*E2E2228_CONTINUITY_SECOND/
    );
    expect(second.prompt).not.toContain('**Conversation:**');
    expect(first.prompt).toContain('**Conversation:**');

    for (const invocation of [first, second]) {
      expect(invocation.prompt.match(/Before marking a cited item as a hole/g)).toHaveLength(1);
      expect(invocation.prompt.includes('**Paper Protocol candidate selection:**')).toBe(false);
      expect(invocation.prompt.includes('**Paper reference traces:**')).toBe(false);
      expect(invocation.prompt).toContain('preview_finalize_paper_protocol');
      expect(invocation.prompt).toContain('record_paper_reference_trace');
    }

    expect(first.developerInstructions).toContain('DNAForge desktop app');
    expect(second.developerInstructions).toContain('DNAForge desktop app');
    expect(first.mcpToken).not.toBe('');
    expect(second.mcpToken).not.toBe('');
    expect(second.mcpToken).toBe(first.mcpToken);
    expect(first.mcpTurnId).not.toBe('');
    expect(second.mcpTurnId).not.toBe('');
    expect(second.mcpTurnId).not.toBe(first.mcpTurnId);
  });

  test('a failed resume is never replayed automatically and the next explicit turn reseeds', async ({
    noWorkspacePage: page,
    noWorkspaceElectronApp: electronApp,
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

    const input = page.getByTestId('ai-input');
    await input.fill(`[${FIRST_MARKER}] Establish the provider thread.`);
    await input.press('Enter');
    await expect(page.getByTestId('assistant-message')).toContainText(FIRST_ANSWER, {
      timeout: 60_000,
    });

    await input.fill(`[${FAILED_RESUME_MARKER}] Fail this resumed turn exactly once.`);
    await input.press('Enter');
    await expect(page.getByTestId('ai-error')).toContainText(
      'The assistant could not complete that action. Try again.',
      { timeout: 60_000 }
    );
    await expect(page.getByTestId('ai-error')).not.toContainText('DETERMINISTIC_RESUME_FAILURE');
    const failureLog = join(
      await electronApp.evaluate(({ app }) => app.getPath('userData')),
      'logs',
      'agent-session-failures.jsonl'
    );
    await expect
      .poll(() => (existsSync(failureLog) ? readFileSync(failureLog, 'utf8') : ''), {
        timeout: 15_000,
      })
      .toMatch(/"traceDetail":"[^"]*DETERMINISTIC_RESUME_FAILURE/);
    await expect(page.getByTestId('ai-stop-button')).toHaveCount(0, { timeout: 60_000 });
    let invocations = readInvocations(fakeCli.invocationsPath);
    expect(invocations).toHaveLength(2);
    expect(
      invocations.filter((invocation) => invocation.prompt.includes(FAILED_RESUME_MARKER))
    ).toHaveLength(1);
    const failedResume = invocations[1];
    expect(failedResume.threadMethod).toBe('thread/resume');
    expect(failedResume.threadId).toBe(invocations[0].threadId);

    await input.fill(`[${RECOVERY_MARKER}] Start the explicit recovery turn.`);
    await input.press('Enter');
    await expect(page.getByTestId('assistant-message').last()).toContainText(RECOVERY_ANSWER, {
      timeout: 60_000,
    });
    await expect(page.getByTestId('ai-error')).toHaveCount(0);

    await expect.poll(() => readInvocations(fakeCli.invocationsPath).length).toBe(3);
    invocations = readInvocations(fakeCli.invocationsPath);
    const recovery = invocations[2];
    expect(recovery.threadMethod).toBe('thread/start');
    expect(recovery.prompt).toContain(FIRST_MARKER);
    expect(recovery.prompt).toContain(FAILED_RESUME_MARKER);
    expect(recovery.prompt).toContain(RECOVERY_MARKER);
    expect(recovery.prompt).not.toContain('wp-conversation-delta');
  });
});
