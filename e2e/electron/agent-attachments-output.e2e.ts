// @electron-lane macos-gpu
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';

import { expect, test } from './electron-fixtures';
import { createCapabilityCodexFixture } from './fixtures/agent-capability-codex';

async function openChat(page: Page): Promise<void> {
  const fullChat = page.getByTestId('full-chat-view');
  const composer = page.getByTestId('chat-composer');
  const modelSelector = page.getByTestId('model-selector-button');

  await expect(async () => {
    if (!(await fullChat.isVisible().catch(() => false))) {
      await page.getByTestId('ai-tools-button').click({ timeout: 5_000 });
    }
    await expect(fullChat).toBeVisible({ timeout: 5_000 });
    await expect(composer).toBeVisible({ timeout: 5_000 });
    await expect(modelSelector).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId('settings-panel')).toBeHidden({ timeout: 5_000 });
    await expect(page.getByTestId('home-panel')).toBeHidden({ timeout: 5_000 });
  }).toPass({ timeout: 20_000 });
}

async function selectCodex(page: Page): Promise<void> {
  await page.getByTestId('model-selector-button').click();
  const option = page.getByTestId('chat-assistant-route-option-codex-cli');
  await expect(option).not.toContainText(/checking|needs login|install cli/i, { timeout: 30_000 });
  await option.click();
  await expect(page.getByTestId('chat-cli-secondary-options')).toBeVisible({ timeout: 20_000 });
}

async function dropFile(page: Page, path: string, name: string): Promise<void> {
  await page.evaluate(
    ({ sourcePath, fileName }) => {
      const target = document.querySelector('[data-testid="chat-composer"]');
      if (!target) throw new Error('Chat composer is not mounted.');
      const transfer = new DataTransfer();
      const file = new File(['drop-authority-only'], fileName, { type: 'text/plain' });
      Object.defineProperty(file, 'path', { value: sourcePath });
      transfer.items.add(file);
      target.dispatchEvent(
        new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer })
      );
    },
    { sourcePath: path, fileName: name }
  );
}

async function interceptNextOpenDialog(
  electronApp: ElectronApplication,
  filePath: string
): Promise<void> {
  await electronApp.evaluate(({ dialog }, selectedPath) => {
    const scope = globalThis as typeof globalThis & {
      __e2e2565AttachmentDialogOptions?: Electron.OpenDialogOptions;
    };
    const original = dialog.showOpenDialog.bind(dialog);
    dialog.showOpenDialog = (async (...args: Parameters<typeof dialog.showOpenDialog>) => {
      const options = args.at(-1) as Electron.OpenDialogOptions;
      scope.__e2e2565AttachmentDialogOptions = options;
      dialog.showOpenDialog = original;
      return { canceled: false, filePaths: [selectedPath] };
    }) as typeof dialog.showOpenDialog;
  }, filePath);
}

test.describe('agent attachments and structured output', () => {
  let codex: ReturnType<typeof createCapabilityCodexFixture>;
  let originalCodexPath: string | undefined;
  let originalCodexHome: string | undefined;
  const TITLE_PROMPT_PREFIX = 'Name this conversation for a chat history list.';

  function chatTurnInvocations() {
    return codex
      .readInvocations()
      .filter((invocation) => !invocation.prompt.startsWith(TITLE_PROMPT_PREFIX));
  }

  test.beforeAll(() => {
    codex = createCapabilityCodexFixture();
    originalCodexPath = process.env.DNAFORGE_CODEX_PATH;
    originalCodexHome = process.env.CODEX_HOME;
    process.env.DNAFORGE_CODEX_PATH = codex.executablePath;
    process.env.CODEX_HOME = codex.codexHomeDirectory;
  });

  test.afterAll(() => {
    if (originalCodexPath === undefined) delete process.env.DNAFORGE_CODEX_PATH;
    else process.env.DNAFORGE_CODEX_PATH = originalCodexPath;
    if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalCodexHome;
    codex.cleanup();
  });

  test('retains exact attachment bytes and reloads validated structured results', async ({
    electronApp,
    page,
    workspace,
    relaunchElectron,
  }) => {
    test.setTimeout(150_000);
    await openChat(page);
    await selectCodex(page);
    const composer = page.getByTestId('chat-composer');

    const pickerPath = join(workspace.dir, 'picker-notes.md');
    writeFileSync(pickerPath, '# Primer notes\nUse the exact annealing temperature.');
    await interceptNextOpenDialog(electronApp, pickerPath);
    await page.getByTestId('chat-attach-button').click();
    await expect(composer.getByText('picker-notes.md', { exact: true })).toBeVisible();
    expect(
      await electronApp.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              __e2e2565AttachmentDialogOptions?: Electron.OpenDialogOptions;
            }
          ).__e2e2565AttachmentDialogOptions?.filters?.[0]?.extensions
      )
    ).toContain('md');
    await page.getByRole('button', { name: 'Remove picker-notes.md' }).click();
    await expect(composer.getByText('picker-notes.md', { exact: true })).toHaveCount(0);

    const oversizedPath = join(workspace.dir, 'oversized.txt');
    writeFileSync(oversizedPath, 'X'.repeat(1024 * 1024 + 1));
    await dropFile(page, oversizedPath, 'oversized.txt');
    await expect(page.getByTestId('ai-error')).toContainText('1,048,576 bytes or smaller', {
      timeout: 10_000,
    });

    const aggregatePaths = Array.from({ length: 5 }, (_, index) => {
      const path = join(workspace.dir, `aggregate-${index + 1}.txt`);
      const content = index < 4 ? `${index}`.repeat(1024 * 1024) : 'aggregate-overflow';
      writeFileSync(path, content);
      return path;
    });
    for (const [index, path] of aggregatePaths.entries()) {
      await dropFile(page, path, `aggregate-${index + 1}.txt`);
    }
    await expect(page.getByTestId('ai-error')).toContainText('4 MiB or smaller in total', {
      timeout: 20_000,
    });
    await expect(composer.getByText(/^aggregate-[1-4]\.txt$/)).toHaveCount(4);
    await expect(composer.getByText('aggregate-5.txt', { exact: true })).toHaveCount(0);
    for (let index = 1; index <= 4; index += 1) {
      await page.getByRole('button', { name: `Remove aggregate-${index}.txt` }).click();
    }

    const countPaths = Array.from({ length: 9 }, (_, index) => {
      const path = join(workspace.dir, `count-${index + 1}.txt`);
      writeFileSync(path, `count-${index + 1}`);
      return path;
    });
    for (const [index, path] of countPaths.entries()) {
      await dropFile(page, path, `count-${index + 1}.txt`);
    }
    await expect(page.getByTestId('ai-error')).toContainText('at most 8 files', {
      timeout: 20_000,
    });
    await expect(composer.getByText(/^count-[1-8]\.txt$/)).toHaveCount(8);
    await expect(composer.getByText('count-9.txt', { exact: true })).toHaveCount(0);
    for (let index = 1; index <= 8; index += 1) {
      await page.getByRole('button', { name: `Remove count-${index}.txt` }).click();
    }

    const sourcePath = join(workspace.dir, 'long-context.txt');
    const originalTail = 'E2E2565_ORIGINAL_ATTACHMENT_TAIL';
    const changedTail = 'E2E2565_CHANGED_SOURCE_TAIL';
    writeFileSync(sourcePath, `${'A'.repeat(12_000)}${originalTail}`);
    await dropFile(page, sourcePath, 'long-context.txt');
    await expect(composer.getByText('long-context.txt', { exact: true })).toBeVisible({
      timeout: 10_000,
    });

    writeFileSync(sourcePath, changedTail);
    const input = page.getByTestId('ai-input');
    await input.fill('Analyze the immutable attachment.');
    await input.press('Enter');
    await expect(page.getByTestId('assistant-message').last()).toContainText(
      'E2E2565_CUSTOM_COMMAND_APPLIED',
      { timeout: 60_000 }
    );
    await expect(page.getByTestId('message-attachments')).toContainText('long-context.txt');
    await expect.poll(() => chatTurnInvocations(), { timeout: 10_000 }).toHaveLength(1);
    expect(chatTurnInvocations()[0].prompt).toContain(originalTail);
    expect(chatTurnInvocations()[0].prompt).not.toContain(changedTail);
    expect(chatTurnInvocations()[0].prompt).not.toContain('...(truncated)');

    const attachmentRows = await page.evaluate(async () =>
      window.electronAPI.db.select<
        Array<{
          attachment_id: string;
          sha256: string;
          name: string;
          media_type: string;
          size: number;
          kind: 'text';
        }>
      >(
        `SELECT attachment_id, sha256, name, media_type, size, kind
         FROM message_attachments ORDER BY position ASC`
      )
    );
    expect(attachmentRows).toHaveLength(1);
    const exactSnapshot = await page.evaluate(async (row) => {
      return window.electronAPI.agentAttachments.read({
        attachment: {
          id: row.attachment_id,
          sha256: row.sha256,
          name: row.name,
          mediaType: row.media_type,
          size: row.size,
          kind: row.kind,
        },
      });
    }, attachmentRows[0]);
    expect(exactSnapshot).toEqual({ ok: true, text: `${'A'.repeat(12_000)}${originalTail}` });

    await page.getByTestId('chat-cli-secondary-options').click();
    await page.getByTestId('agent-actions-button').click();
    await expect(page.getByTestId('agent-actions-structured-output')).toContainText(
      'Structured JSON object',
      { timeout: 30_000 }
    );
    await page.getByTestId('agent-action-codex-sdk:structured-output:json-object').click();
    await expect(page.getByTestId('staged-agent-capability')).toContainText(
      'Structured JSON object'
    );
    await input.fill('Return the measured length.');
    await input.press('Enter');

    const card = page.getByTestId('structured-output-card');
    await expect(card).toHaveAttribute('data-validation-status', 'valid', { timeout: 60_000 });
    await expect(card).toContainText('"answer": 42');
    const structuredRows = await page.evaluate(async () =>
      window.electronAPI.db.select<
        Array<{
          raw_result: string;
          validation_status: string;
          artifact_id: string;
        }>
      >(
        `SELECT raw_result, validation_status, artifact_id
         FROM agent_structured_outputs`
      )
    );
    expect(structuredRows).toEqual([
      {
        raw_result: '{"answer":42,"units":"bp"}',
        validation_status: 'valid',
        artifact_id: expect.stringMatching(/^structured-sha256-[a-f0-9]{64}$/),
      },
    ]);

    await page.getByTestId('chat-cli-secondary-options').click();
    await page.getByTestId('agent-actions-button').click();
    await page.getByTestId('agent-action-codex-sdk:structured-output:json-object').click();
    await expect(page.getByTestId('staged-agent-capability')).toContainText(
      'Structured JSON object'
    );
    await input.fill('Return a deliberately invalid structured result.');
    await input.press('Enter');
    const invalidCard = page.getByTestId('structured-output-card').last();
    await expect(invalidCard).toHaveAttribute('data-validation-status', 'invalid', {
      timeout: 60_000,
    });
    await expect(invalidCard).toContainText('Invalid structured result');
    expect(
      await page.evaluate(async () =>
        window.electronAPI.db.select<Array<{ validation_status: string }>>(
          `SELECT validation_status FROM agent_structured_outputs ORDER BY created_at ASC`
        )
      )
    ).toEqual([{ validation_status: 'valid' }, { validation_status: 'invalid' }]);

    const parentConversationId = await page.evaluate(
      () =>
        (
          window as unknown as {
            __chatStore: { getState(): { currentConversationId: string } };
          }
        ).__chatStore.getState().currentConversationId
    );
    await page.getByTestId('ai-history-button').click();
    const parentRow = page.locator(
      `[data-testid="conversation-item"][data-conversation-id="${parentConversationId}"]`
    );
    await parentRow.getByTestId('ai-fork-conversation-button').click({ force: true });
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (
                window as unknown as {
                  __chatStore: { getState(): { currentConversationId: string } };
                }
              ).__chatStore.getState().currentConversationId
          ),
        { timeout: 20_000 }
      )
      .not.toBe(parentConversationId);
    const forkConversationId = await page.evaluate(
      () =>
        (
          window as unknown as {
            __chatStore: { getState(): { currentConversationId: string } };
          }
        ).__chatStore.getState().currentConversationId
    );
    expect(forkConversationId).not.toBe(parentConversationId);
    await expect(page.getByTestId('message-attachments')).toContainText('long-context.txt');
    await expect(page.getByTestId('structured-output-card')).toHaveCount(2);
    expect(
      await page.evaluate(
        async (conversationId) =>
          window.electronAPI.db.select<Array<{ validation_status: string; artifact_id: string }>>(
            `SELECT output.validation_status, output.artifact_id
             FROM agent_structured_outputs output
             JOIN chat_turns turn ON turn.id = output.turn_id
            WHERE turn.conversation_id = ?
            ORDER BY output.created_at ASC`,
            [conversationId]
          ),
        forkConversationId
      )
    ).toEqual([
      {
        validation_status: 'valid',
        artifact_id: expect.stringMatching(/^structured-sha256-[a-f0-9]{64}$/),
      },
      {
        validation_status: 'invalid',
        artifact_id: expect.stringMatching(/^structured-sha256-[a-f0-9]{64}$/),
      },
    ]);

    const restarted = await relaunchElectron();
    await openChat(restarted);
    await expect(restarted.getByTestId('message-attachments')).toContainText('long-context.txt', {
      timeout: 20_000,
    });
    await expect(restarted.getByTestId('structured-output-card').first()).toHaveAttribute(
      'data-validation-status',
      'valid'
    );
    await expect(restarted.getByTestId('structured-output-card').first()).toContainText(
      '"answer": 42'
    );
    await expect(restarted.getByTestId('structured-output-card').last()).toHaveAttribute(
      'data-validation-status',
      'invalid'
    );
  });
});
