import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  requireResolvedTrackView,
  validateTrackViewDocument,
  type SavedTrackView,
} from '../../shared/track-view';
import { trackViewFixture } from '../../shared/track-view-fixture';
import { savedSequenceViewTabId } from '../../shared/sequence-track-view-identity';
import { useCanvasStore } from '../canvas/store';
import { recordCommittedTrackEdit } from './pending-track-edits';
import { useRestoredTrackView } from './use-restored-track-view';

const ports = vi.hoisted(() => ({ read: vi.fn(), open: vi.fn(), toast: vi.fn() }));
vi.mock('../../platform', () => ({ platform: () => ({ trackViews: { read: ports.read } }) }));
vi.mock('./open-track-view', () => ({ openSavedTrackView: ports.open }));
vi.mock('../../stores/toast-store', () => ({
  useToastStore: { getState: () => ({ addToast: ports.toast }) },
}));

beforeEach(() => {
  vi.clearAllMocks();
  useCanvasStore.setState({
    panels: { main: { id: 'main', tabs: [], activeTabId: null } },
    focusedPanelId: 'main',
  });
});

function restore(family: 'sequence' | 'indexed') {
  const seed = trackViewFixture();
  const template = validateTrackViewDocument({
    ...seed,
    reference: {
      ...(seed.reference as object),
      sequenceIdentity: 'b'.repeat(64),
      annotationIdentity: 'c'.repeat(64),
    },
  });
  const reference = { kind: 'catalog-sequence' as const, entityId: template.reference.assemblyId };
  const document =
    family === 'sequence'
      ? validateTrackViewDocument({
          ...template,
          sequenceView: {
            reference,
            presentation: {},
            attachments: [],
            layout: { version: 1, rows: [], tracks: {} },
          },
        })
      : template;
  const saved: SavedTrackView = {
    document,
    path: '/project/view.json',
    workspaceRoot: '/project',
    revision: 'a'.repeat(64),
  };
  const id = useCanvasStore.getState().openTab('main', {
    type: 'sequence',
    entityId: savedSequenceViewTabId(saved),
    label: document.name,
    trackView: saved,
    sequenceDocument:
      family === 'sequence'
        ? reference
        : { kind: 'indexed-sequence', documentId: document.reference.assemblyId },
  });
  const tab = useCanvasStore.getState().panels.main.tabs.find((t) => t.id === id)!;
  return { tab, saved };
}

describe('reopening the active tab after restart', () => {
  it.each(['sequence', 'indexed'] as const)(
    'applies the latest %s layout to its original tab',
    async (family) => {
      const { tab, saved } = restore(family);
      const sourceId = saved.document.reference.assemblyId;
      const resolvedReference =
        family === 'sequence'
          ? {
              kind: 'project-file' as const,
              sourcePath: '/retained/reference.gb',
              binding: {
                kind: 'project-file' as const,
                sourceId,
                scope: 'project',
                sha256: 'a'.repeat(64),
                extension: '.gb',
              },
            }
          : {
              kind: 'prepared-assembly' as const,
              entry: {
                id: sourceId,
                name: 'Test',
                description: 'Test',
                organism: 'test',
                assetCacheKey: 'test',
                members: [],
                referenceIdentity: {
                  sequenceIdentity: 'b'.repeat(64),
                  annotationIdentity: 'c'.repeat(64),
                },
              },
            };
      const fresh = { ...saved, resolvedReference, revision: 'b'.repeat(64) };
      ports.read.mockResolvedValue(fresh);
      const hook = renderHook(() => useRestoredTrackView(tab, true));
      await waitFor(() =>
        expect(ports.open).toHaveBeenCalledWith(
          fresh,
          expect.objectContaining({ intoTabId: tab.id })
        )
      );
      const { commitGuard } = ports.open.mock.calls[0][1];
      expect(commitGuard()).toBe(true);
      hook.unmount();
      expect(commitGuard()).toBe(false);
    }
  );

  it('keeps a verified live reference visible during a saved layout switch', async () => {
    const { tab, saved } = restore('sequence');
    const live: SavedTrackView = {
      ...saved,
      resolvedReference: {
        kind: 'project-file',
        sourcePath: '/retained/reference.gb',
        binding: {
          kind: 'project-file',
          sourceId: saved.document.reference.assemblyId,
          scope: 'project',
          sha256: 'a'.repeat(64),
          extension: '.gb',
        },
      },
    };
    let reject!: (error: Error) => void;
    ports.read.mockImplementation(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        })
    );
    const hook = renderHook(({ trackView }) => useRestoredTrackView({ ...tab, trackView }, true), {
      initialProps: { trackView: saved },
    });
    expect(hook.result.current).toBeUndefined();
    hook.rerender({ trackView: requireResolvedTrackView(live) });
    expect(hook.result.current).toBe('ready');
    await waitFor(() => expect(ports.read).toHaveBeenCalled());
    await act(async () => reject(new Error('Missing reference')));
    expect(hook.result.current).toBe('Missing reference');
  });

  it('uses the verified save reply on a live edit and rechecks when the pane is revisited', async () => {
    const { tab, saved } = restore('sequence');
    ports.read.mockImplementation(() => new Promise(() => {}));
    const hook = renderHook(
      ({ view, active }) => useRestoredTrackView({ ...tab, trackView: view }, active),
      { initialProps: { view: saved, active: true } }
    );
    await waitFor(() => expect(ports.read).toHaveBeenCalledTimes(1));
    const committed = recordCommittedTrackEdit(
      requireResolvedTrackView({
        ...saved,
        revision: 'b'.repeat(64),
        resolvedReference: {
          kind: 'project-file',
          sourcePath: '/retained/ref.gb',
          binding: {
            kind: 'project-file',
            scope: 'project',
            sourceId: saved.document.reference.assemblyId,
            sha256: 'a'.repeat(64),
            extension: '.gb',
          },
        },
      })
    );
    hook.rerender({ view: committed, active: true });
    expect(hook.result.current).toBe('ready');
    await act(async () => {});
    expect(ports.read).toHaveBeenCalledTimes(1);
    hook.rerender({ view: committed, active: false });
    hook.rerender({ view: committed, active: true });
    await waitFor(() => expect(ports.read).toHaveBeenCalledTimes(2));
  });

  it('preserves changes made while the saved file is being read', async () => {
    const { tab, saved } = restore('sequence');
    let resolve!: (saved: SavedTrackView) => void;
    ports.read.mockReturnValue(
      new Promise<SavedTrackView>((r) => {
        resolve = r;
      })
    );
    const hook = renderHook(() => useRestoredTrackView(tab, true));
    await waitFor(() => expect(ports.read).toHaveBeenCalledWith(saved.path));
    useCanvasStore.getState().updateTab('main', tab.id, { isDirty: true });
    await act(async () => resolve({ ...saved, revision: 'b'.repeat(64) }));
    expect(ports.open).not.toHaveBeenCalled();
    hook.unmount();
  });
});
