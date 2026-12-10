// @electron-lane linux
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, test } from './electron-fixtures';
import type { Page } from '@playwright/test';
import { fixturePath } from './fixtures/git-workspace';
import { waitForPackagedSequence } from './helpers/workspace-file-tree-readiness';
import {
  openFixture,
  sequenceTabEntityId,
  stageAskAiChipViaGesture,
} from './helpers/ask-ai-gesture';
import {
  allowToolFailures,
  anyRequestContains,
  CONVERSATION_TITLE_REQUEST_MARKER,
  createTextSSE,
  createToolCallSSE,
  getCapturedToolRequests,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';

async function openChatTab(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = window as unknown as {
      __chatStore: { getState: () => { newConversation: (p: string | null) => Promise<string> } };
      __workspaceStore: { getState: () => { folders: Array<{ path: string; pinned?: boolean }> } };
      __test: { getCanvasStore: () => { openChatTab: (id?: string) => unknown } };
    };
    const bucket = w.__workspaceStore.getState().folders.find((f) => !f.pinned)?.path ?? null;
    const convId = await w.__chatStore.getState().newConversation(bucket);
    w.__test.getCanvasStore().openChatTab(convId);
  });
}

async function sendQuestion(page: Page, text: string): Promise<void> {
  await sendWhenReady(page, text);
}

async function waitForCapturedRequests(page: Page, n: number): Promise<void> {
  await expect
    .poll(
      async () =>
        (await getCapturedToolRequests(page)).filter(
          (body) => !body.includes(CONVERSATION_TITLE_REQUEST_MARKER)
        ).length,
      { timeout: 40_000 }
    )
    .toBeGreaterThanOrEqual(n);
}

test.describe('Ask-AI sequence edge paths (Electron)', () => {
  test('STALE_SELECTION: editing after capture makes selection_translate return STALE, not a shifted protein', async ({
    page,
    workspace,
  }) => {
    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);

    const { refId } = await stageAskAiChipViaGesture(page, entityId, { start: 20, end: 160 });

    type EditableStore = {
      getSequence: (p: string) => { sequence: string } | null;
      getVersion: (p: string) => number;
      dispatchEdit: (p: string, action: { type: string; position?: number; text?: string }) => void;
      dirtyPaths: Record<string, boolean>;
    };
    const edit = await page.evaluate((id) => {
      const store = (
        window as unknown as { __test: { getSequenceStore: () => EditableStore } }
      ).__test.getSequenceStore();
      const seq = store.getSequence(id);
      if (!seq) return { ok: false as const };
      const before = store.getVersion(id);
      store.dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
      store.dispatchEdit(id, { type: 'INSERT', text: 'GATTACA' });
      return { ok: true as const, before, after: store.getVersion(id) };
    }, entityId);
    expect(edit.ok, 'sequence was resident and editable').toBe(true);
    if (edit.ok) {
      expect(edit.after, 'the edit bumped the store version').toBeGreaterThan(edit.before);
    }
    await expect
      .poll(
        () =>
          page.evaluate((id) => {
            const store = (
              window as unknown as { __test: { getSequenceStore: () => EditableStore } }
            ).__test.getSequenceStore();
            return {
              head: store.getSequence(id)?.sequence.slice(0, 7),
              dirty: Boolean(store.dirtyPaths[id]),
            };
          }, entityId),
        { message: 'the native sequence owner kept the edit that shifts the selection' }
      )
      .toEqual({ head: 'GATTACA', dirty: true });

    allowToolFailures('selection_translate');
    await setupCapturingToolLLM(page, [
      createToolCallSSE(
        [{ name: 'selection_translate', input: { refId } }],
        'Translating the selection.'
      ),
      createTextSSE('Here is the result.'),
    ]);
    await sendQuestion(page, 'Translate the selected region to protein.');
    await waitForCapturedRequests(page, 2);

    const bodies = await getCapturedToolRequests(page);
    expect(
      anyRequestContains(bodies, 'STALE_SELECTION'),
      'selection_translate returned STALE_SELECTION after the edit'
    ).toBe(true);
    expect(
      anyRequestContains(bodies, 'proteinLengthAa'),
      'no silently-shifted protein was produced'
    ).toBe(false);
  });

  test('SEAM-1: get_sequence + find_features read a file opened OUTSIDE every mounted workspace', async ({
    page,
  }) => {
    const outsideDir = mkdtempSync(join(homedir(), '.waypoint-test', 'seam1-outside-'));
    const outsidePath = join(outsideDir, 'seam-outside.gb');
    cpSync(fixturePath('smallCircular'), outsidePath);
    try {
      const opened = await page.evaluate(
        (p) => window.__test!.openFileAndGetDocument(p),
        outsidePath
      );
      expect(opened?.documentId, 'the out-of-workspace file has logical identity').toEqual(
        expect.any(String)
      );
      await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 20_000 });

      await openChatTab(page);
      await setupCapturingToolLLM(page, [
        createToolCallSSE(
          [{ name: 'get_sequence', input: { documentId: opened!.documentId } }],
          'Reading the file.'
        ),
        createTextSSE('Read the file.'),
        createToolCallSSE(
          [
            {
              name: 'find_features',
              input: { documentId: opened!.documentId, type: 'CDS' },
            },
          ],
          'Listing CDS features.'
        ),
        createTextSSE('Listed CDS features.'),
      ]);
      await sendQuestion(page, 'What is this file?');
      await waitForCapturedRequests(page, 2);
      await sendQuestion(page, 'What CDS features does it have?');
      await waitForCapturedRequests(page, 4);

      const bodies = await getCapturedToolRequests(page);

      expect(anyRequestContains(bodies, opened!.documentId)).toBe(true);
      expect(anyRequestContains(bodies, outsidePath)).toBe(false);
      expect(
        anyRequestContains(bodies, 'lacZ'),
        'find_features/get_sequence returned real pUC19 features'
      ).toBe(true);
      expect(anyRequestContains(bodies, 'No workspace is open')).toBe(false);
      expect(anyRequestContains(bodies, 'outside the open workspace')).toBe(false);
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  test('SEAM-1: selection_translate resolves a refId whose parent is an out-of-workspace open tab', async ({
    page,
  }) => {
    const outsideDir = mkdtempSync(join(homedir(), '.waypoint-test', 'seam1-compute-'));
    const outsidePath = join(outsideDir, 'seam-compute.gb');
    cpSync(fixturePath('smallCircular'), outsidePath);
    try {
      const opened = await page.evaluate(
        (p) =>
          (
            window as unknown as { __test: { openFile: (p: string) => Promise<string | null> } }
          ).__test.openFile(p),
        outsidePath
      );
      expect(opened, 'the out-of-workspace file opened as a tab').not.toBeNull();
      await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 20_000 });

      const entityId = await sequenceTabEntityId(page);
      const { refId } = await stageAskAiChipViaGesture(page, entityId, { start: 615, end: 938 });

      await setupCapturingToolLLM(page, [
        createToolCallSSE([{ name: 'selection_translate', input: { refId } }], 'Translating.'),
        createTextSSE('Done.'),
      ]);
      await sendQuestion(page, 'Translate this selection.');
      await waitForCapturedRequests(page, 2);

      const bodies = await getCapturedToolRequests(page);

      expect(anyRequestContains(bodies, 'proteinLengthAa'), 'a real protein was returned').toBe(
        true
      );
      expect(anyRequestContains(bodies, 'REFERENCE_NOT_FOUND')).toBe(false);
      expect(anyRequestContains(bodies, 'SEQUENCE_UNAVAILABLE')).toBe(false);
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  test('whole-file magnitude: asking about a large file via get_sequence never serializes the full sequence', async ({
    page,
    workspace,
  }) => {
    const bigPath = join(workspace.dir, basename(fixturePath('linearReference')));
    cpSync(fixturePath('linearReference'), bigPath);
    const { product } = await waitForPackagedSequence(workspace.dir, bigPath);
    const opened = await page.evaluate((p) => window.__test!.openFileAndGetDocument(p), product);
    expect(opened?.tabId, 'the large file opened as a tab').toEqual(expect.any(String));
    expect(opened?.documentId, 'the large file has logical identity').toEqual(expect.any(String));
    await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 20_000 });

    const midSlice = await page.evaluate((documentId) => {
      const store = (
        window as unknown as {
          __test: {
            getSequenceStore: () => { getSequence: (p: string) => { sequence: string } | null };
          };
        }
      ).__test.getSequenceStore();
      const seq = store.getSequence(documentId);
      return seq ? seq.sequence.slice(30_000, 32_000) : '';
    }, opened!.documentId);
    expect(midSlice.length, 'sampled a real 2 kb base run from the large file').toBe(2000);

    await openChatTab(page);
    await setupCapturingToolLLM(page, [
      createToolCallSSE([{ name: 'get_sequence', input: { documentId: opened!.documentId } }]),
      createTextSSE('Summarized the large file.'),
    ]);
    await sendQuestion(page, 'Tell me about this whole file.');
    await waitForCapturedRequests(page, 2);

    const bodies = await getCapturedToolRequests(page);

    expect(
      anyRequestContains(bodies, 'sequenceIncluded'),
      'get_sequence reported inclusion state'
    ).toBe(true);
    expect(
      anyRequestContains(bodies, midSlice),
      'the full 78 kb sequence must never be serialized into the model request'
    ).toBe(false);
  });
});
