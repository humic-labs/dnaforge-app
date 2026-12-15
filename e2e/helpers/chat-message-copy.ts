import { expect, type Page } from '@playwright/test';

export const COPY_PROMPT = 'Summarize **these results** and keep `report.md` in Markdown.';
export const COPY_TABLE = '| Sample | Result |\n| --- | --- |\n| Control | Pass |';
export const COPY_ANSWER = [
  '## Results',
  'The **control** passed.',
  COPY_TABLE,
  '```js\nconst result = "pass";\n```',
  '[Source](https://example.org/results)',
].join('\n\n');
export const COPY_MESSAGES = [
  { id: 'copy-u1', role: 'user' as const, content: COPY_PROMPT, createdAt: 1 },
  { id: 'copy-process', role: 'assistant' as const, content: 'PROCESS_CANARY', createdAt: 2 },
  {
    id: 'copy-tool',
    role: 'tool' as const,
    toolName: 'read_file',
    content: 'TOOL_CANARY',
    createdAt: 3,
  },
  { id: 'copy-a1', role: 'assistant' as const, content: COPY_ANSWER, createdAt: 4 },
  { id: 'copy-u2', role: 'user' as const, content: 'Give me a short conclusion.', createdAt: 5 },
  { id: 'copy-a2', role: 'assistant' as const, content: 'The result is complete.', createdAt: 6 },
];

export async function assertMessageCopy(page: Page, readClipboard: () => Promise<string>) {
  const promptButtons = page.getByRole('button', { name: 'Copy prompt', exact: true });
  const answerButtons = page.getByRole('button', { name: 'Copy answer', exact: true });
  await expect(promptButtons).toHaveCount(2);
  await expect(answerButtons).toHaveCount(2);
  const messages = page.getByTestId('chat-message');
  const promptRow = messages.filter({ has: promptButtons }).first();
  const answerRow = messages.filter({ has: answerButtons }).first();
  const promptActions = promptRow.getByTestId('message-copy-actions');
  const answerActions = answerRow.getByTestId('message-copy-actions');

  await page.getByTestId('ai-input').focus();
  await page.getByTestId('ai-input').hover();
  await expect(promptActions).toHaveCSS('opacity', '0');
  await expect(answerActions).toHaveCSS('opacity', '0');
  await promptRow.hover();
  await expect(promptActions).toHaveCSS('opacity', '1');
  await expect(answerActions).toHaveCSS('opacity', '0');
  await promptButtons.first().click();
  await expect.poll(readClipboard).toBe(COPY_PROMPT);
  await expect(promptRow.getByRole('status')).toHaveText('Copied!');

  await page.getByTestId('ai-input').hover();
  await answerButtons.first().focus();
  await expect(answerActions).toHaveCSS('opacity', '1');
  await expect(promptActions).toHaveCSS('opacity', '0');
  await answerButtons.first().press('Enter');
  await expect.poll(readClipboard).toBe(COPY_ANSWER);
  await expect(answerRow.getByRole('status')).toHaveText('Copied!');
  await expect(answerButtons.first()).toBeFocused();
  await expect(answerActions).toHaveCSS('opacity', '1');

  const contentBox = await answerRow.getByTestId('assistant-message').boundingBox();
  const actionsBox = await answerActions.boundingBox();
  expect(contentBox).not.toBeNull();
  expect(actionsBox).not.toBeNull();
  expect(actionsBox!.y).toBeGreaterThanOrEqual(contentBox!.y + contentBox!.height - 1);

  await answerRow.getByTestId('markdown-table-actions').getByRole('button').click();
  await expect.poll(readClipboard).toBe(COPY_TABLE);
  await answerButtons.last().click();
  await expect.poll(readClipboard).toBe('The result is complete.');
  await page.getByTestId('agent-trace-group-toggle').click();
  await expect(answerButtons).toHaveCount(2);
  await answerButtons.first().click();
  await expect.poll(readClipboard).toBe(COPY_ANSWER);
}
