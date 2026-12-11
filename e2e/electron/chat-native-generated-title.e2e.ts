// @electron-lane macos-gpu

import { expect, test } from './electron-fixtures';
import { createCapabilityCodexFixture } from './fixtures/agent-capability-codex';

const title = 'RNA Sequencing vs qPCR';
const answer = 'RNA sequencing measures many transcripts; qPCR measures selected targets.';
let codex: ReturnType<typeof createCapabilityCodexFixture>;
let originalPath: string | undefined;
let originalHome: string | undefined;

test.beforeAll(() => {
  codex = createCapabilityCodexFixture({
    commandAnswer: title,
    responses: [{ includes: 'Compare RNA sequencing', answer }],
    mcpServerNames: ['dnaforge', 'other-server'],
  });
  originalPath = process.env.DNAFORGE_CODEX_PATH;
  originalHome = process.env.CODEX_HOME;
  process.env.DNAFORGE_CODEX_PATH = codex.executablePath;
  process.env.CODEX_HOME = codex.codexHomeDirectory;
});

test.afterAll(() => {
  if (originalPath === undefined) delete process.env.DNAFORGE_CODEX_PATH;
  else process.env.DNAFORGE_CODEX_PATH = originalPath;
  if (originalHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = originalHome;
  codex.cleanup();
});

test('native Codex names a new conversation with an inherited DNAForge server and persists it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('console', (message) => {
    if (message.text().includes('Automatic conversation title was unavailable'))
      failures.push(message.text());
  });
  await page.getByTestId('ai-tools-button').click();
  await page.getByTestId('model-selector-button').click();
  const option = page.getByTestId('chat-assistant-route-option-codex-cli');
  await expect(option).not.toContainText(/checking|needs login|install cli/i, { timeout: 30_000 });
  await option.click();
  await page.getByTestId('ai-input').fill('Compare RNA sequencing and qPCR for a pilot study.');
  await test
    .info()
    .attach('before-send', { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByTestId('chat-send-button').click();
  await expect(page.getByTestId('assistant-message').last()).toContainText(answer, {
    timeout: 60_000,
  });
  await expect(page.getByTestId('ai-active-conversation-title')).toHaveText(title, {
    timeout: 15_000,
  });
  await page.getByTestId('ai-history-button').click();
  await expect(page.getByTestId('conversation-item').filter({ hasText: title })).toHaveCount(1);

  const saved = await page.evaluate(async () => ({
    conversations: await window.electronAPI.db.select<Array<{ id: string; title: string }>>(
      'SELECT id, title FROM conversations'
    ),
    turns: await window.electronAPI.db.select<Array<{ conversation_id: string; status: string }>>(
      'SELECT conversation_id, status FROM chat_turns'
    ),
    sessions: await window.electronAPI.db.select<
      Array<{
        conversation_id: string | null;
        turn_id: string | null;
        status: string;
        terminal_reason: string | null;
      }>
    >('SELECT conversation_id, turn_id, status, terminal_reason FROM agent_sessions'),
  }));
  expect(saved.conversations).toEqual([expect.objectContaining({ title })]);
  expect(saved.turns).toEqual([expect.objectContaining({ status: 'completed' })]);
  expect(saved.sessions).toHaveLength(2);
  expect(saved.sessions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ conversation_id: null, turn_id: null, status: 'completed' }),
    ])
  );
  expect(saved.sessions.every((session) => session.status === 'completed')).toBe(true);
  const invocations = codex.readInvocations();
  expect(invocations).toHaveLength(2);
  const titleInvocation = invocations.find((invocation) =>
    invocation.prompt.includes('Name this conversation')
  );
  expect(titleInvocation).toMatchObject({
    config: { mcp_servers: { dnaforge: { enabled: false }, 'other-server': { enabled: false } } },
  });
  await test.info().attach('native-naming-state', {
    body: JSON.stringify({ saved, titleInvocation }, null, 2),
    contentType: 'application/json',
  });
  await test
    .info()
    .attach('named-history', { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByTestId('ai-history-button').click();
  await page.getByTestId('ai-input').click();
  await page.reload();
  await expect(page.getByRole('tab', { name: new RegExp(title) })).toBeVisible();
  await page.getByRole('tab', { name: new RegExp(title) }).click();
  await page.getByTestId('ai-input').click();
  await expect(page.getByTestId('ai-active-conversation-title')).toHaveText(title);
  await expect(page.getByTestId('ai-error')).toHaveCount(0);
  expect(failures).toEqual([]);
});
