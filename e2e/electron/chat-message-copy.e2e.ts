// @electron-lane linux
import { test, expect } from './electron-fixtures';
import { assertMessageCopy, COPY_MESSAGES } from '../helpers/chat-message-copy';

test('persisted prompts and answers copy exact Markdown to the native clipboard', async ({
  page,
  electronApp,
  workspace,
}) => {
  await page.evaluate(
    async ({ messages, workspacePath }) => {
      const id = 'e2e2700-native-copy';
      const db = window.electronAPI!.db;
      await db.execute(
        'INSERT INTO conversations (id, title, workspace_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        [id, 'Message copy acceptance', workspacePath, 1, 6]
      );
      for (const message of messages) {
        await db.execute(
          'INSERT INTO messages (id, conversation_id, role, content, tool_name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          [
            message.id,
            id,
            message.role,
            message.content,
            'toolName' in message ? message.toolName : null,
            message.createdAt,
          ]
        );
      }
      window.__test!.getCanvasStore().openChatTab(id);
    },
    { messages: COPY_MESSAGES, workspacePath: workspace.dir }
  );

  await expect(page.getByTestId('user-message')).toHaveCount(2);
  const originalClipboard = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
  try {
    await assertMessageCopy(page, () =>
      electronApp.evaluate(({ clipboard }) => clipboard.readText())
    );
  } finally {
    await electronApp.evaluate(
      ({ clipboard }, text) => clipboard.writeText(text),
      originalClipboard
    );
  }
});
