// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useVerificationStore } from '../alignment-manager/public/store';
import { useSequenceTrackView } from './hooks/useSequenceTrackView';
import { classifyTabSession } from '../canvas/public/tab-document-session';
import { useCanvasStore } from '../canvas/public/store';
import {
  parseTrackViewDocument,
  serializeTrackViewDocument,
  type SavedTrackView,
} from '../../shared/track-view';
import { trackViewTrackCount } from '../../shared/track-view-projection';
import { trackViewFixture } from '../../shared/track-view-fixture';
import { sequenceTrackViewSnapshot } from './sequence-track-view';
import { openSavedTrackView, openTrackView } from './open-track-view';

const mocks = vi.hoisted(() => ({ read: vi.fn(), listHosted: vi.fn(), recover: vi.fn() }));
vi.mock('../../platform', () => ({
  platform: () => ({
    trackViews: { read: mocks.read },
    referenceAssets: { listHosted: mocks.listHosted },
  }),
}));
vi.mock('./openAssembly', () => ({ openAssembly: vi.fn() }));
vi.mock('./recover-scenario-track-view', () => ({ recoverScenarioTrackView: mocks.recover }));
vi.mock('./track-view-library', () => ({ projectSavedTrackView: async () => undefined }));

const reference = {
  kind: 'import-source-sequence',
  documentId: 'plasmid',
  sourcePath: '/project/reference.gb',
} as const;
function saved(id: string): SavedTrackView {
  const snapshot = sequenceTrackViewSnapshot(
    {
      reference,
      referenceHasTrace: true,
      attachments: [{ id: 'read1', path: '/project/trace.ab1' }],
      alignment: {
        sessionId: 'align1',
        viewMode: 'stacked',
        hiddenTrackIds: [],
        selectedTrackId: 'read1',
        trackIds: ['read1', 'second-aligned-read'],
      },
      layout: {
        version: 1,
        rows: [{ kind: 'group', id: 'grp1', label: 'Clone', trackIds: ['read1'] }],
        tracks: { read1: { settings: { gain: 2.5 } } },
      },
    },
    'Plasmid',
    381
  );
  return {
    document: parseTrackViewDocument(
      serializeTrackViewDocument({ ...trackViewFixture(id), ...snapshot })
    ),
    path: '/project/' + id + '.dnaforge-track-view.json',
    revision: 'b'.repeat(64),
  };
}
beforeEach(() => {
  useCanvasStore.getState().reset();
  vi.clearAllMocks();
});
describe('sequence-backed Track View files', () => {
  it('clears the restore error when another tab finishes loading the saved alignment', async () => {
    const view = saved('track-view-reopened');
    const state = view.document.sequenceView!;
    const tabId = await openSavedTrackView(
      {
        ...view,
        document: { ...view.document, sequenceView: { ...state, attachments: [] } },
      },
      {}
    );
    const previous = useVerificationStore.getState();
    useVerificationStore.setState({ loadSidecar: async () => false, verificationState: {} });
    const hook = renderHook(() =>
      useSequenceTrackView(tabId, reference, reference.sourcePath, 'Plasmid', 381, false)
    );
    try {
      await waitFor(() => expect(hook.result.current.error).toContain('could not be loaded'));
      act(() =>
        useVerificationStore.setState({
          verificationState: {
            plasmid: {
              documentId: 'plasmid',
              activeSessionId: 'align1',
              sessions: [
                {
                  id: 'align1',
                  name: 'Two reads',
                  mode: 'multi-per-clone',
                  createdAt: view.document.createdAt,
                  tracks: [],
                },
              ],
            },
          },
        })
      );
      expect(hook.result.current.restoredAlignment).toBe(true);
      expect(hook.result.current.error).toBe('');
    } finally {
      hook.unmount();
      useVerificationStore.setState(previous, true);
    }
  });
  it('restores two independent views alongside the original reference and refocuses a view opened again', async () => {
    const store = useCanvasStore.getState();
    const rawId = store.openTab('main', {
      type: 'sequence',
      entityId: reference.documentId,
      label: 'Plasmid',
      sequenceDocument: reference,
    });
    const first = saved('track-view-first-1234');
    const second = saved('track-view-second-1234');
    expect(trackViewTrackCount(first.document)).toBe(3);
    mocks.read.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const firstId = await openTrackView(first.path);
    const secondId = await openTrackView(second.document.id);
    expect(await openTrackView(first.document.id)).toBe(firstId);
    expect(new Set([rawId, firstId, secondId]).size).toBe(3);
    const panel = useCanvasStore.getState().panels.main;
    expect(panel.activeTabId).toBe(firstId);
    const view = panel.tabs.find((tab) => tab.id === firstId)!;
    expect(classifyTabSession(view)).toMatchObject({
      kind: 'sequence',
      editor: 'sequence',
      document: reference,
    });
    expect(view.trackView?.document.sequenceView?.attachments).toEqual([
      { id: 'read1', path: '/project/trace.ab1' },
    ]);
    expect(view.trackView?.document.sequenceView?.alignment?.sessionId).toBe('align1');
    expect(view.viewState?.sequenceReadTrackLayout).toEqual(first.document.sequenceView!.layout);
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(mocks.listHosted).not.toHaveBeenCalled();
    expect(mocks.recover).not.toHaveBeenCalled();
  });

  it('replaces the file-opening placeholder and rekeys first-save without changing the tab instance', async () => {
    const view = saved('track-view-pending-1234');
    const store = useCanvasStore.getState();
    const placeholder = store.openTab('main', {
      type: 'sequence',
      entityId: 'opening',
      label: 'Loading',
      loadStatus: 'pending',
      openingTrackViewPath: view.path,
      sequenceDocument: { kind: 'indexed-sequence', documentId: 'opening' },
    });
    expect(await openSavedTrackView(view, { intoTabId: placeholder })).toBe(placeholder);
    expect(useCanvasStore.getState().panels.main.tabs[0]).toMatchObject({
      id: placeholder,
      entityId: view.document.id,
      sequenceDocument: reference,
      loadStatus: 'loaded',
      openingTrackViewPath: undefined,
    });
    const raw = store.openTab('main', {
      type: 'sequence',
      entityId: reference.documentId,
      label: 'Plasmid',
      sequenceDocument: reference,
    });
    const other = saved('track-view-another-1234');
    store.retargetTab(
      'main',
      raw,
      { type: 'sequence', sequenceDocument: reference },
      { trackView: other }
    );
    expect(store.findTab('sequence', other.document.id)?.tabId).toBe(raw);
  });
});
