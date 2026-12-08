import { expect, it, vi } from 'vitest';
import { trackViewFixture } from '../../shared/track-view-fixture';
import {
  getSavedTrackViewState,
  isResolvedTrackView,
  validateTrackViewDocument,
  withSavedTrackViewState,
  type SavedTrackView,
  type SaveTrackViewRequest,
} from '../../shared/track-view';
import { savedSequenceViewTabId } from '../../shared/sequence-track-view-identity';
import { useCanvasStore } from '../canvas/store';
import { editSequenceTrackView } from './sequence-track-view';

const save = vi.hoisted(() => vi.fn());
vi.mock('./track-view-library', () => ({ saveTrackView: save }));

function fixtureTab() {
  const fixture = trackViewFixture();
  const reference = { kind: 'catalog-sequence' as const, entityId: fixture.reference.assemblyId };
  const legacy = validateTrackViewDocument({
    ...fixture,
    sequenceView: {
      reference,
      presentation: {},
      attachments: [{ id: 'read', path: '/read.ab1' }],
      layout: { version: 1, rows: [], tracks: {} },
    },
  });
  const state = getSavedTrackViewState(legacy);
  const saved: SavedTrackView = {
    document: withSavedTrackViewState(legacy, state),
    path: '/work/view.json',
    revision: 'a'.repeat(64),
    resolvedReference: {
      kind: 'project-file',
      sourcePath: '/retained/ref.gb',
      binding: {
        kind: 'project-file',
        scope: 'project',
        sourceId: reference.entityId,
        sha256: 'a'.repeat(64),
        extension: '.gb',
      },
    },
  };
  useCanvasStore.setState({
    panels: { main: { id: 'main', tabs: [], activeTabId: null } },
    focusedPanelId: 'main',
  });
  const tabId = useCanvasStore.getState().openTab('main', {
    type: 'sequence',
    entityId: savedSequenceViewTabId(saved),
    label: 'ref.gb',
    sequenceDocument: reference,
    trackView: saved,
  });
  save.mockImplementation(async (request: SaveTrackViewRequest) => ({
    saved: { ...saved, revision: 'b'.repeat(64), document: request.document },
  }));
  return { saved, tabId, state };
}

it('keeps the verified reference mounted when a saved row edit is published', async () => {
  const { saved, tabId, state } = fixtureTab();
  const committed = await editSequenceTrackView(tabId, saved, state.stack, {
    type: 'visibility',
    id: 'sanger-attached-read',
    visible: false,
  });
  expect(isResolvedTrackView(committed)).toBe(true);
  expect(useCanvasStore.getState().panels.main.tabs.find((t) => t.id === tabId)?.trackView).toBe(
    committed
  );
  expect(
    committed.document.state?.stack.find((t) => t.id === 'sanger-attached-read')?.visible
  ).toBe(false);
});

it('accepts a still-painted menu after a local save and applies its command to the current stack', async () => {
  const { saved, tabId, state } = fixtureTab();
  const id = 'sanger-attached-read';
  const before = await editSequenceTrackView(tabId, saved, state.stack, {
    type: 'resize',
    id,
    heightPx: 160,
  });
  const after = await editSequenceTrackView(tabId, saved, state.stack, {
    type: 'visibility',
    id,
    visible: false,
  });
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ expectedRevision: before.revision })
  );
  expect(after.document.state?.stack.find((t) => t.id === id)).toMatchObject({
    visible: false,
    heightPx: 160,
  });
});

it('rejects pending UI input when the open snapshot was replaced outside the local edit lineage', async () => {
  const { saved, tabId, state } = fixtureTab();
  const id = 'sanger-attached-read';
  const committed = await editSequenceTrackView(tabId, saved, state.stack, {
    type: 'visibility',
    id,
    visible: false,
  });
  useCanvasStore
    .getState()
    .updateTab('main', tabId, { trackView: { ...committed, revision: 'c'.repeat(64) } });
  await expect(
    editSequenceTrackView(tabId, saved, state.stack, { type: 'visibility', id, visible: true })
  ).rejects.toThrow('view changed');
});
