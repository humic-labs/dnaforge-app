// @electron-lane linux
import { test as base, expect } from './electron-fixtures';
import type { Page } from '@playwright/test';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { waitForSidecar } from './helpers/accepted-assembly-mcp';
import { ELECTRON_E2E_API_PORT } from './helpers/e2e-api-port';
import {
  anyRequestContains,
  createTextSSE,
  createToolCallSSE,
  getCapturedToolRequests,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';

const RNA_SELECTION_REVERSE_COMPLEMENT = 'UUGGGACAACGCCAGUGAACAGUUCCUCGCCCUUGCUCAU';
const DNA_SELECTION_REVERSE_COMPLEMENT = 'TTGGGACAACGCCAGTGAACAGTTCCTCGCCCTTGCTCAT';

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use: (ws: TestWorkspace) => Promise<void>) => {
    const ws = createTestWorkspace({ name: 'ask-ai-rna-reverse-complement', fixture: 'sfgfpMrna' });
    await use(ws);
    ws.cleanup();
  },
});

async function openResidentDocument(page: Page, sourcePath: string): Promise<string> {
  const opened = await page.evaluate(
    (path) =>
      (
        window as unknown as {
          __test: {
            openFileAndGetDocument: (
              path: string
            ) => Promise<{ tabId: string; documentId: string } | null>;
          };
        }
      ).__test.openFileAndGetDocument(path),
    sourcePath
  );
  if (!opened) throw new Error(`Could not open sequence source: ${sourcePath}`);
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            (
              window as unknown as {
                __test: {
                  getLoadedSequences: () => { sequences: Array<{ documentId: string }> };
                };
              }
            ).__test
              .getLoadedSequences()
              .sequences.some((sequence) => sequence.documentId === id),
          opened.documentId
        ),
      { timeout: 15_000 }
    )
    .toBe(true);
  return opened.documentId;
}

async function stageSelectionReference(page: Page, documentId: string): Promise<string> {
  const staged = await page.evaluate(
    (locator) =>
      (
        window as unknown as {
          __test: {
            stageAskAiEvalTurn: (args: {
              locator: string;
              range: { start: number; end: number };
              question: string;
            }) => Promise<{ refId: string }>;
          };
        }
      ).__test.stageAskAiEvalTurn({
        locator,
        range: { start: 1, end: 40 },
        question: 'Reverse complement this.',
      }),
    documentId
  );
  return staged.refId;
}

async function openChatTab(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = window as unknown as {
      __chatStore: { getState: () => { newConversation: (p: string | null) => Promise<string> } };
      __workspaceStore: { getState: () => { folders: Array<{ path: string; pinned?: boolean }> } };
      __test: { getCanvasStore: () => { openChatTab: (id?: string) => unknown } };
    };
    const bucket = w.__workspaceStore.getState().folders.find((f) => !f.pinned)?.path ?? null;
    const conversationId = await w.__chatStore.getState().newConversation(bucket);
    w.__test.getCanvasStore().openChatTab(conversationId);
  });
}

test('selection_reverse_complement answers an mRNA selection with U', async ({
  page,
  workspace,
}) => {
  await waitForSidecar(`http://127.0.0.1:${ELECTRON_E2E_API_PORT}`);
  const documentId = await openResidentDocument(page, workspace.gbFile);
  const refId = await stageSelectionReference(page, documentId);

  await openChatTab(page);
  await setupCapturingToolLLM(page, [
    createToolCallSSE(
      [{ name: 'selection_reverse_complement', input: { refId } }],
      'Reverse complementing the selection.'
    ),
    createTextSSE('Done.'),
  ]);
  await sendWhenReady(page, 'Reverse complement this.');

  await expect
    .poll(async () => anyRequestContains(await getCapturedToolRequests(page), 'tool_result'), {
      timeout: 30_000,
    })
    .toBe(true);
  const requests = await getCapturedToolRequests(page);
  const toolResults = requests
    .filter((body) => body.includes('tool_result'))
    .map((body) => body.slice(body.indexOf('tool_result'), body.indexOf('tool_result') + 600));
  const upper = requests.map((body) => body.toUpperCase());
  expect(
    upper.some((body) => body.includes(RNA_SELECTION_REVERSE_COMPLEMENT)),
    toolResults.join('\n')
  ).toBe(true);
  expect(upper.some((body) => body.includes(DNA_SELECTION_REVERSE_COMPLEMENT))).toBe(false);
});
