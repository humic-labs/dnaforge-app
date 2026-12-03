/** @vitest-environment jsdom */

import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { contentFingerprint } from '../../../db/entity-substrate/adapter';
import type { NotebookDocumentSnapshot } from '../../../shared/notebook-document';
import { __resetReferenceGenerationForTests } from '../entity-ref/reference-generation';
import {
  usePageNotebookFileWatcher,
  type NotebookWatcherNativeClient,
} from './usePageNotebookFileWatcher';

const markdownPath = '/workspace/Notebook/Notebook.md';
let markdown = 'original markdown';
let listeners: Array<(...args: unknown[]) => void> = [];
const notebookContent = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const {
  getCurrentCatalogFileForEntity,
  upsertPageFromArtifact,
  setDirty,
  withWorkspaceArtifactOpen,
  watchFile,
  unwatchFile,
  readTextFile,
  addToast,
} = vi.hoisted(() => ({
  getCurrentCatalogFileForEntity: vi.fn(),
  upsertPageFromArtifact: vi.fn().mockResolvedValue(undefined),
  setDirty: vi.fn(),
  withWorkspaceArtifactOpen: vi.fn(),
  watchFile: vi.fn().mockResolvedValue(undefined),
  unwatchFile: vi.fn().mockResolvedValue(undefined),
  readTextFile: vi.fn(),
  addToast: vi.fn(),
}));

vi.mock('../../../platform', () => ({
  platform: () => ({
    fs: { watchFile, unwatchFile, readTextFile },
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      if (channel === 'file-changed') listeners.push(listener);
      return () => {
        listeners = listeners.filter((candidate) => candidate !== listener);
      };
    }),
  }),
}));
vi.mock('../../../db/notebook-package-migration', () => ({
  readCanonicalNotebookPackage: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../db/workspace-catalog', () => ({ getCurrentCatalogFileForEntity }));
vi.mock('../../../services/workspace-artifact-open', () => ({ withWorkspaceArtifactOpen }));
vi.mock('../../../lib/analytics', () => ({ trackRendererEvent: vi.fn() }));
vi.mock('../../../stores/toast-store', () => ({
  useToastStore: { getState: () => ({ addToast }) },
}));
vi.mock('../store', () => ({
  usePageStore: { getState: () => ({ upsertPageFromArtifact, setDirty }) },
}));

const snapshot: NotebookDocumentSnapshot = {
  documentId: 'page-1',
  pageId: 'page-1',
  path: '/workspace/Notebook',
  workspaceRoot: '/workspace',
  title: 'Notebook',
  revision: 'revision-1',
  persistedRevision: 'revision-1',
  canonicalFingerprint: contentFingerprint('original markdown'),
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
  copy: { content: notebookContent('original markdown'), title: 'Notebook' },
};

function nativeNotebook(dirty: boolean) {
  const command = vi.fn<NotebookWatcherNativeClient['command']>(async () => snapshot);
  const discard = vi.fn<NotebookWatcherNativeClient['discard']>(async () => {});
  const client: NotebookWatcherNativeClient = { dirty, command, discard };
  return { client, command, discard };
}

function writeOutside(text: string) {
  markdown = text;
  act(() => listeners.forEach((listener) => listener(markdownPath)));
}

describe('usePageNotebookFileWatcher with a native notebook owner', () => {
  beforeEach(() => {
    __resetReferenceGenerationForTests();
    markdown = 'original markdown';
    listeners = [];
    vi.clearAllMocks();
    readTextFile.mockImplementation(async () => markdown);
    getCurrentCatalogFileForEntity.mockResolvedValue({
      path: '/workspace/Notebook',
      file_kind: 'waypoint-notebook',
    });
    withWorkspaceArtifactOpen.mockImplementation(
      async (input: { consume: (resolved: unknown, mutationToken?: string) => Promise<unknown> }) =>
        input.consume(
          {
            entity: { id: 'page-1' },
            artifact: { title: 'Notebook', content: notebookContent(markdown) },
            authorityFingerprint: contentFingerprint(markdown),
          },
          'mutation-token-1'
        )
    );
  });

  it('watches the open notebook once and reloads a clean copy after an outside write', async () => {
    const { client, command, discard } = nativeNotebook(false);
    const onReload = vi.fn();
    const { unmount } = renderHook(() =>
      usePageNotebookFileWatcher({
        pageId: 'page-1',
        workspaceRoot: '/workspace',
        isDirty: false,
        nativeNotebook: client,
        onReload,
      })
    );
    await waitFor(() => expect(readTextFile).toHaveBeenCalledExactlyOnceWith(markdownPath));
    expect(watchFile).toHaveBeenCalledExactlyOnceWith(markdownPath);
    expect(command).not.toHaveBeenCalled();
    expect(withWorkspaceArtifactOpen).not.toHaveBeenCalled();
    expect(upsertPageFromArtifact).not.toHaveBeenCalled();

    writeOutside('outside edit');

    await waitFor(() => expect(command).toHaveBeenCalledExactlyOnceWith({ kind: 'inspect-copy' }));
    expect(upsertPageFromArtifact).toHaveBeenLastCalledWith(
      expect.objectContaining({ authorityFingerprint: contentFingerprint('outside edit') })
    );
    expect(discard).not.toHaveBeenCalled();
    expect(onReload).not.toHaveBeenCalled();
    expect(addToast).not.toHaveBeenCalled();
    expect(watchFile).toHaveBeenCalledOnce();

    unmount();
    await waitFor(() => expect(unwatchFile).toHaveBeenCalledExactlyOnceWith(markdownPath));
  });

  it('asks a dirty notebook to review an outside write and keeps local edits through the owner', async () => {
    const { client, command, discard } = nativeNotebook(true);
    const { result } = renderHook(() =>
      usePageNotebookFileWatcher({
        pageId: 'page-1',
        workspaceRoot: '/workspace',
        isDirty: true,
        nativeNotebook: client,
        onReload: vi.fn(),
      })
    );
    await waitFor(() => expect(watchFile).toHaveBeenCalledExactlyOnceWith(markdownPath));

    writeOutside('outside edit');

    await waitFor(() => expect(result.current.state).toBe('conflict'));
    expect(command).not.toHaveBeenCalled();
    expect(discard).not.toHaveBeenCalled();

    act(() => result.current.dismissExternalChange());

    await waitFor(() => expect(result.current.state).toBe('current'));
    expect(command).toHaveBeenCalledExactlyOnceWith({
      kind: 'keep-local',
      expectedCanonicalFingerprint: contentFingerprint('outside edit'),
    });
    expect(discard).not.toHaveBeenCalled();
  });

  it('discards dirty owner edits when the outside write is chosen', async () => {
    const { client, command, discard } = nativeNotebook(true);
    const { result } = renderHook(() =>
      usePageNotebookFileWatcher({
        pageId: 'page-1',
        workspaceRoot: '/workspace',
        isDirty: true,
        nativeNotebook: client,
        onReload: vi.fn(),
      })
    );
    await waitFor(() => expect(watchFile).toHaveBeenCalledOnce());
    writeOutside('outside edit');
    await waitFor(() => expect(result.current.state).toBe('conflict'));

    act(() => result.current.acceptExternalChange());

    await waitFor(() => expect(discard).toHaveBeenCalledOnce());
    expect(withWorkspaceArtifactOpen).toHaveBeenLastCalledWith(
      expect.objectContaining({ notebookConflictResolution: 'use-file' })
    );
    expect(command).not.toHaveBeenCalled();
    expect(result.current.state).toBe('current');
  });

  it('reloads through the owner when Retry recovers a failed watch', async () => {
    const { client, command } = nativeNotebook(false);
    watchFile.mockRejectedValueOnce(new Error('watch unavailable'));
    const { result } = renderHook(() =>
      usePageNotebookFileWatcher({
        pageId: 'page-1',
        workspaceRoot: '/workspace',
        isDirty: false,
        nativeNotebook: client,
        onReload: vi.fn(),
      })
    );
    await waitFor(() => expect(result.current.state).toBe('reload-unavailable'));
    expect(command).not.toHaveBeenCalled();

    act(() => result.current.retryExternalReload());

    await waitFor(() => expect(result.current.state).toBe('current'));
    expect(command).toHaveBeenCalledExactlyOnceWith({ kind: 'inspect-copy' });
    expect(watchFile).toHaveBeenCalledTimes(2);
  });

  it('reports a failed owner reload instead of leaving the outside write unexplained', async () => {
    const { client, command } = nativeNotebook(false);
    command.mockRejectedValue(new Error('owner unavailable'));
    renderHook(() =>
      usePageNotebookFileWatcher({
        pageId: 'page-1',
        workspaceRoot: '/workspace',
        isDirty: false,
        nativeNotebook: client,
        onReload: vi.fn(),
      })
    );
    await waitFor(() => expect(readTextFile).toHaveBeenCalledOnce());

    writeOutside('outside edit');

    await waitFor(() => expect(addToast).toHaveBeenCalledOnce());
    expect(addToast).toHaveBeenCalledWith(expect.anything(), {
      definition: 'native-notebook-reload-failed',
    });
  });
});
