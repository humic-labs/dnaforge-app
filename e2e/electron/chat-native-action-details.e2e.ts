// @electron-lane macos-gpu

import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, test } from './electron-fixtures';
import { createCapabilityCodexFixture } from './fixtures/agent-capability-codex';

const title = 'pUC19 Skill Search';
const query = 'pUC19 primer design';
const answer = 'I found two relevant skills for pUC19 primer design.';
const credential = 'e2e4335-private-test-credential';
const diagnostic = 'platform.trackViews.list is not available in the hosted browser runtime.';
const toolInput = { query, provider: 'codex-sdk' };
const matches = ['Primer design', 'Primer specificity'].map((name) => ({
  name,
  description: `Help with ${name.toLowerCase()}.`,
  source: 'DNAForge',
  availableTo: 'Codex CLI',
  scope: 'project',
  context: 'current project',
  locator: `skill://e2e4335/${name.toLowerCase().replaceAll(' ', '-')}`,
}));
const toolOutput = { ok: true, query, count: matches.length, matches };
let codex: ReturnType<typeof createCapabilityCodexFixture>;
let originalPath: string | undefined;
let originalCodexHome: string | undefined;

test.beforeAll(() => {
  codex = createCapabilityCodexFixture({
    commandAnswer: title,
    responses: [{ includes: 'Find skills for pUC19 primer design', answer }],
    mcpServerNames: ['dnaforge'],
  });
  const source = readFileSync(codex.executablePath, 'utf8');
  const program = ts.createSourceFile(
    'native-codex-fixture.js',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS
  );
  const completions: ts.CallExpression[] = [];
  const notificationArrays: ts.ArrayLiteralExpression[] = [];
  const containsResponse = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === 'response') ||
    Boolean(ts.forEachChild(node, containsResponse));
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'notificationMethods' &&
      node.initializer &&
      ts.isArrayLiteralExpression(node.initializer)
    )
      notificationArrays.push(node.initializer);
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'completeTurn' &&
      ts.isExpressionStatement(node.parent) &&
      node.arguments.some(containsResponse)
    )
      completions.push(node);
    ts.forEachChild(node, visit);
  };
  visit(program);
  expect(completions).toHaveLength(1);
  expect(notificationArrays).toHaveLength(1);
  const completionOffset = completions[0].getStart(program);
  const notificationOffset = notificationArrays[0].getEnd() - 1;
  const notificationDeclaration = notificationArrays[0].elements.some(
    (element) => ts.isStringLiteral(element) && element.text === 'item/started'
  )
    ? ''
    : `${notificationArrays[0].elements.length && !notificationArrays[0].elements.hasTrailingComma ? ',' : ''} 'item/started'`;
  const notifications = [
    {
      method: 'item/started',
      params: {
        item: {
          id: 'e2e4335-search-1',
          type: 'mcpToolCall',
          server: 'dnaforge',
          tool: 'search_skills',
          status: 'inProgress',
          arguments: toolInput,
        },
      },
    },
    {
      method: 'item/completed',
      params: {
        item: {
          id: 'e2e4335-search-1',
          type: 'mcpToolCall',
          server: 'dnaforge',
          tool: 'search_skills',
          status: 'completed',
          result: { ...toolOutput, apiKey: credential, debug: diagnostic },
        },
      },
    },
  ];
  const withEvents = `${source.slice(0, completionOffset)}if (response) { for (const notification of ${JSON.stringify(notifications)}) send(notification); }\n${source.slice(completionOffset)}`;
  writeFileSync(
    codex.executablePath,
    `${withEvents.slice(0, notificationOffset)}${notificationDeclaration}${withEvents.slice(notificationOffset)}`
  );
  originalPath = process.env.DNAFORGE_CODEX_PATH;
  originalCodexHome = process.env.CODEX_HOME;
  process.env.DNAFORGE_CODEX_PATH = codex.executablePath;
  process.env.CODEX_HOME = codex.codexHomeDirectory;
});

test.afterAll(() => {
  if (originalPath === undefined) delete process.env.DNAFORGE_CODEX_PATH;
  else process.env.DNAFORGE_CODEX_PATH = originalPath;
  if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = originalCodexHome;
  codex?.cleanup();
});

test('native action details identify the task and survive conversation reload', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 400 && /\/api\/|\/mcp\//u.test(response.url())) {
      failures.push(`${response.status()} ${new URL(response.url()).pathname}`);
    }
  });
  await page.getByTestId('ai-tools-button').click();
  await page.getByTestId('model-selector-button').click();
  const option = page.getByTestId('chat-assistant-route-option-codex-cli');
  await expect(option).not.toContainText(/checking|needs login|install cli/i, { timeout: 30_000 });
  await option.click();
  await page.getByTestId('ai-input').fill('Find skills for pUC19 primer design.');
  await test.info().attach('before-question', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.getByTestId('chat-send-button').click();
  await expect(page.getByTestId('assistant-message').last()).toContainText(answer, {
    timeout: 60_000,
  });
  const processToggle = page.getByTestId('agent-trace-group-toggle');
  await expect(processToggle).toHaveAttribute('aria-expanded', 'false');
  await processToggle.click();
  await expect(processToggle).toHaveAttribute('aria-expanded', 'true');
  await test.info().attach('native-action-result', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  const action = page.locator('[data-agent-trace-tool-call-id="e2e4335-search-1"]');
  await expect(action).toHaveCount(1);
  await expect(action).toContainText('Search skills');
  await expect(action).toContainText(query);
  await expect(action).toContainText(/completed/i);
  await expect(action).not.toContainText('Assistant action');
  await action.getByRole('button', { name: /show action details/i }).click();
  await expect(
    action
      .getByTestId('agent-trace-details')
      .locator('dt')
      .filter({ hasText: /^Results:\s*$/ })
      .locator('..')
      .locator('dd')
  ).toHaveText('2');
  await expect(action).not.toContainText(credential);
  await expect(action).not.toContainText(diagnostic);
  await test.info().attach('expanded-action-details', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  const saved = await page.evaluate(async () => ({
    activities: await window.electronAPI.db.select<Array<{ id: string; content: string }>>(
      "SELECT id, content FROM messages WHERE role = 'activity'"
    ),
    turns: await window.electronAPI.db.select<Array<{ status: string }>>(
      'SELECT status FROM chat_turns'
    ),
  }));
  expect(saved.activities.some((message) => message.content.includes('search_skills'))).toBe(true);
  expect(saved.activities.some((message) => message.content.includes(query))).toBe(true);
  expect(saved.activities.some((message) => message.content.includes('"count":2'))).toBe(true);
  expect(saved.turns).toEqual([expect.objectContaining({ status: 'completed' })]);
  await test.info().attach('saved-action-state', {
    body: JSON.stringify({
      activityIds: saved.activities.map((message) => message.id),
      action: 'Search skills',
      query,
      count: toolOutput.count,
      turns: saved.turns,
    }),
    contentType: 'application/json',
  });

  await expect(page.getByTestId('ai-active-conversation-title')).toHaveText(title);
  await page.reload();
  await expect(page.getByRole('tab', { name: new RegExp(title) })).toBeVisible();
  await page.getByRole('tab', { name: new RegExp(title) }).click();
  await page.getByTestId('ai-input').click();
  await expect(processToggle).toHaveAttribute('aria-expanded', 'false');
  await processToggle.click();
  await expect(processToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(action).toHaveCount(1);
  await expect(action).toContainText('Search skills');
  await expect(action).toContainText(query);
  await expect(action).toContainText(/completed/i);
  await action.getByRole('button', { name: /show action details/i }).click();
  await expect(
    action
      .getByTestId('agent-trace-details')
      .locator('dt')
      .filter({ hasText: /^Results:\s*$/ })
      .locator('..')
      .locator('dd')
  ).toHaveText('2');
  await expect(action).not.toContainText('Assistant action');
  await expect(action).not.toContainText(credential);
  await expect(action).not.toContainText(diagnostic);
  await expect(page.getByTestId('ai-error')).toHaveCount(0);
  expect(failures).toEqual([]);
  await test.info().attach('reloaded-action-details', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const savedTitle = 'Saved pUC19 skill search';
  const savedConversationId = `e2e4335-saved-${crypto.randomUUID()}`;
  const savedResultContent = JSON.stringify({
    input: toolInput,
    output: { ...toolOutput, apiKey: credential, debug: diagnostic },
    isError: false,
  });
  await page.evaluate(
    async ({ id, title, content }) => {
      const app = window as unknown as {
        __chatStore: { getState: () => { loadConversations: () => Promise<void> } };
        __workspaceStore: {
          getState: () => { folders: Array<{ path: string; pinned?: boolean }> };
        };
        electronAPI: { db: { execute: (sql: string, params: unknown[]) => Promise<unknown> } };
      };
      const workspacePath = app.__workspaceStore
        .getState()
        .folders.find((folder) => !folder.pinned)?.path;
      if (!workspacePath) throw new Error('Expected the disposable fixture workspace');
      const now = Date.now();
      await app.electronAPI.db.execute(
        'INSERT INTO conversations (id, title, workspace_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        [id, title, workspacePath, now, now + 3]
      );
      const messages = [
        [`${id}-question`, 'user', 'Find skills for pUC19 primer design.', null, null, now],
        [`${id}-result`, 'tool', content, 'search_skills', 'e2e4335-saved-search-1', now + 1],
        [
          `${id}-answer`,
          'assistant',
          'I found two relevant skills for pUC19 primer design.',
          null,
          null,
          now + 2,
        ],
      ];
      for (const [messageId, role, message, toolName, toolCallId, createdAt] of messages) {
        await app.electronAPI.db.execute(
          'INSERT INTO messages (id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)',
          [messageId, id, role, message, toolName, toolCallId, createdAt]
        );
      }
      await app.__chatStore.getState().loadConversations();
    },
    { id: savedConversationId, title: savedTitle, content: savedResultContent }
  );
  await page.getByTestId('ai-history-button').click();
  const savedHistory = page.getByTestId('ai-history-panel');
  await expect(savedHistory).toBeVisible();
  await savedHistory.getByRole('searchbox', { name: 'Search chats' }).fill(savedTitle);
  await page.getByRole('button', { name: `Open conversation: ${savedTitle}` }).click();
  await expect(page.getByTestId('assistant-message').last()).toContainText(answer);
  const savedProcessToggle = page.getByTestId('agent-trace-group-toggle');
  await expect(savedProcessToggle).toHaveAttribute('aria-expanded', 'false');
  await savedProcessToggle.click();
  await expect(savedProcessToggle).toHaveAttribute('aria-expanded', 'true');
  const savedResult = page.locator('[data-testid="tool-result"][data-tool-name="search_skills"]');
  await expect(savedResult).toHaveCount(1);
  await expect(savedResult).toHaveAttribute('data-tool-status', 'completed');
  await expect(savedResult).toContainText('Search skills');
  await expect(savedResult).toContainText(query);
  await expect(savedResult).not.toContainText('Assistant action');
  await test.info().attach('saved-result-before-expand', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await savedResult.getByRole('button').click();
  await expect(savedResult.getByTestId('tool-result-details')).toBeVisible();
  await expect(
    savedResult
      .getByTestId('tool-result-details')
      .locator('dt')
      .filter({ hasText: /^Results:\s*$/ })
      .locator('..')
      .locator('dd')
  ).toHaveText('2');
  await expect(savedResult).not.toContainText(credential);
  await expect(savedResult).not.toContainText(diagnostic);
  await expect(page.getByTestId('ai-error')).toHaveCount(0);
  expect(failures).toEqual([]);
  const savedContent = await page.evaluate(
    async (id) =>
      window.electronAPI.db.select<Array<{ content: string }>>(
        "SELECT content FROM messages WHERE conversation_id = ? AND role = 'tool'",
        [id]
      ),
    savedConversationId
  );
  expect(savedContent).toEqual([{ content: savedResultContent }]);
  await test
    .info()
    .attach('saved-result-expanded', { body: await page.screenshot(), contentType: 'image/png' });
});
