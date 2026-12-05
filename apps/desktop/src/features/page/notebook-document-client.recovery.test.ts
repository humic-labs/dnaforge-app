// @vitest-environment jsdom
import { Editor, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  evictNativeNotebookDocumentClient,
  getNativeNotebookDocumentClient,
  NativeNotebookDocumentClient,
  ownsNativeNotebookPage,
} from './notebook-document-client';
import type { NativeNotebookRequest, NotebookDocumentSnapshot } from '../../shared/notebook-document';

const port = vi.hoisted(() => ({
  execute: vi.fn(),
  onChanged: vi.fn(() => () => {}),
}));
vi.mock('../../platform', () => ({
  platform: () => ({ notebook: { execute: port.execute, onChanged: port.onChanged } }),
}));
vi.mock('../workspace/file-document-client', () => ({
  registerNativeDocumentClientFlush() {},
  waitForNativeFileDocumentReadiness: async () => {},
}));
vi.mock('../../lib/unsaved-draft-recovery', () => ({
  readAllUnsavedDrafts: async () => [],
  deleteUnsavedDraft: async () => {},
}));
vi.mock('../../stores/toast-store', () => ({
  useToastStore: { getState: () => ({ addRichToast() {} }) },
}));

function makeSnapshot(
  pageId: string,
  content: JSONContent,
  overrides: Partial<NotebookDocumentSnapshot> = {}
): NotebookDocumentSnapshot {
  return {
    documentId: pageId,
    pageId,
    path: `/project/${pageId}`,
    workspaceRoot: '/project',
    title: 'Notebook',
    revision: 'owner:1:doc',
    persistedRevision: 'owner:1:doc',
    canonicalFingerprint: 'fp-1',
    version: 1,
    ready: true,
    readOnly: false,
    dirty: false,
    saving: false,
    canUndo: false,
    canRedo: false,
    blockCount: 1,
    blocks: [],
    nextOffset: null,
    copy: { title: 'Notebook', content },
    ...overrides,
  };
}

afterEach(() => {
  port.execute.mockReset();
  evictNativeNotebookDocumentClient('page-transient-init');
  evictNativeNotebookDocumentClient('page-detach-evict');
  evictNativeNotebookDocumentClient('page-capture-recover');
  evictNativeNotebookDocumentClient('page-save-superseded');
});

describe('NativeNotebookDocumentClient recovery and lifecycle', () => {
  it('clears loading on transient initialize failure so retry succeeds', async () => {
    const content: JSONContent = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Recovered' }] }],
    };
    const snapshot = makeSnapshot('page-transient-init', content);
    port.execute
      .mockRejectedValueOnce(new Error('IPC timeout'))
      .mockResolvedValueOnce(snapshot);

    const client = new NativeNotebookDocumentClient('page-transient-init');
    await expect(client.initialize()).rejects.toThrow('IPC timeout');
    expect(client.error).toBe('IPC timeout');

    await client.initialize();
    expect(client.error).toBeNull();
    expect(client.ready).toBe(true);
    expect(client.snapshot).toEqual(snapshot);
    expect(port.execute).toHaveBeenCalledTimes(2);
  });

  it('recovers tail and commands via discard after a failed capture step', async () => {
    const initial: JSONContent = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }],
    };
    const baseSnapshot = makeSnapshot('page-capture-recover', initial);
    const editor = new Editor({
      extensions: [StarterKit],
      content: initial,
    });
    const client = new NativeNotebookDocumentClient('page-capture-recover');
    client.observe(baseSnapshot);
    const detach = client.attach(editor);

    try {
      port.execute.mockRejectedValueOnce(new Error('apply-steps transient failure'));
      editor.on('update', ({ transaction }) => client.capture(transaction, editor.getJSON()));
      editor.commands.insertContent(' world');

      await expect(client.flush()).rejects.toThrow('apply-steps transient failure');
      expect(client.error).toBe('apply-steps transient failure');

      const discarded = makeSnapshot('page-capture-recover', initial, {
        revision: 'owner:2:doc',
        version: 2,
      });
      port.execute
        .mockResolvedValueOnce(baseSnapshot)
        .mockResolvedValueOnce(discarded)
        .mockResolvedValueOnce(discarded);

      await client.discard();
      expect(client.error).toBeNull();
      await expect(client.flush()).resolves.toBeUndefined();
      await expect(client.command({ kind: 'inspect-copy' })).resolves.toEqual(discarded);
    } finally {
      detach();
      editor.destroy();
    }
  });

  it('evicts poisoned singleton on detach so reopening gets a fresh client', async () => {
    const initial: JSONContent = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Tab body' }] }],
    };
    const baseSnapshot = makeSnapshot('page-detach-evict', initial);
    const editor = new Editor({
      extensions: [StarterKit],
      content: initial,
    });
    const first = getNativeNotebookDocumentClient('page-detach-evict');
    first.observe(baseSnapshot);
    const detach = first.attach(editor);

    try {
      port.execute.mockRejectedValueOnce(new Error('transient error'));
      editor.on('update', ({ transaction }) => first.capture(transaction, editor.getJSON()));
      editor.commands.insertContent('!');
      await expect(first.flush()).rejects.toThrow('transient error');
      expect(first.error).toBe('transient error');
    } finally {
      detach();
      editor.destroy();
    }

    expect(ownsNativeNotebookPage('page-detach-evict')).toBe(false);
    const second = getNativeNotebookDocumentClient('page-detach-evict');
    expect(second).not.toBe(first);
    expect(second.error).toBeNull();
  });

  it('marks save as superseded rather than failed when edits arrive during in-flight save', async () => {
    const initial: JSONContent = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Draft' }] }],
    };
    const baseSnapshot = makeSnapshot('page-save-superseded', initial, { dirty: true });
    const capturedSnapshot = makeSnapshot('page-save-superseded', initial, {
      dirty: true,
      saveCaptureId: 'cap-1',
    });
    const dirtyAfterTyping = makeSnapshot('page-save-superseded', initial, {
      revision: 'owner:2:doc',
      version: 2,
      dirty: true,
    });

    const awaitSaveGate = Promise.withResolvers<NotebookDocumentSnapshot>();
    const client = new NativeNotebookDocumentClient('page-save-superseded');
    client.observe(baseSnapshot);
    const editor = new Editor({
      extensions: [StarterKit],
      content: initial,
    });
    const detach = client.attach(editor);

    port.execute.mockImplementation(async (request: NativeNotebookRequest) => {
      if (request.operation.kind === 'capture-save') return capturedSnapshot;
      if (request.operation.kind === 'await-save') return awaitSaveGate.promise;
      if (request.operation.kind === 'apply-steps') return dirtyAfterTyping;
      return dirtyAfterTyping;
    });

    try {
      const savePromise = client.save();
      await Promise.resolve();
      await Promise.resolve();

      editor.on('update', ({ transaction }) => client.capture(transaction, editor.getJSON()));
      editor.commands.insertContent(' more');

      awaitSaveGate.resolve(
        makeSnapshot('page-save-superseded', initial, {
          dirty: false,
          saving: false,
          saveCaptureId: undefined,
        })
      );
      const saved = await savePromise;
      expect(saved).toBe(false);
      expect(client.lastCommandError).toBeNull();
      expect(client.lastSaveSuperseded).toBe(true);
    } finally {
      detach();
      editor.destroy();
    }
  });
});
