import { sequenceDisplayName } from '@waypoint/sequence-utils/sequence-file-types';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { referenceFrame, bindTrackSource } from '@waypoint/genome-data';
import type { ReferenceVerificationState } from '../../alignment-manager/types';
import type { SavedTrackView } from '../../../shared/track-view';
import { useCanvasStore } from '../../canvas/store';
import { SequenceSavedTrackViews } from './SequenceSavedTrackViews';

const f = vi.hoisted(() => ({
  history: {} as Record<string, ReferenceVerificationState>,
  list: vi.fn(),
  open: vi.fn(),
  navigate: vi.fn(),
  edit: vi.fn(),
  loadHistory: vi.fn(async () => true),
  register: vi.fn(),
}));
vi.mock('../../../db/workspace-catalog', () => ({
  resolveWorkspaceScope: async () => 'project-id',
}));
vi.mock('../track-view-library', () => ({
  listSidebarTrackViews: f.list,
  TRACK_VIEW_LIBRARY_CHANGED: 'views-changed',
}));
vi.mock('../open-track-view', () => ({ beginTrackViewNavigation: f.navigate }));
vi.mock('../saved-track-view-actions', () => ({ editSavedTrackView: f.edit }));
vi.mock('../sequence-track-view', () => ({ saveCurrentSequenceTrackView: vi.fn() }));
vi.mock('../../alignment-manager/public/recorded-alignment-details', () => ({
  RecordedAlignmentDetails: () => null,
}));
vi.mock('../../alignment-manager/store', () => ({
  useVerificationStore: Object.assign(
    (selector: Function) => selector({ verificationState: f.history }),
    {
      getState: () => ({
        verificationState: f.history,
        registerReferenceSource: f.register,
        loadSidecar: f.loadHistory,
      }),
    }
  ),
}));
vi.mock('../../alignment-manager/public/check-sanger-clones', () => ({
  executeCloneCheck: vi.fn(),
}));
vi.mock('../../alignment-manager/public/session-track-view', () => ({
  openSessionTrackView: vi.fn(),
}));
vi.mock('../../alignment-manager/public/select-alignment-query-files', () => ({
  selectAlignmentQueryFiles: vi.fn(),
}));
vi.mock('../track-view-control', () => ({ getTrackViewControl: vi.fn() }));
beforeEach(() => {
  vi.clearAllMocks();
  f.history = {};
  f.navigate.mockReturnValue(f.open);
});
afterEach(cleanup);

function view(
  name: string,
  sequenceId: string,
  role: 'reference' | 'input' | 'explicit',
  archived = false
) {
  return {
    path: '/p/' + name,
    workspaceRoot: '/p',
    document: {
      id: name,
      name,
      createdAt: '2024-02-15T12:00:00.000Z',
      updatedAt: '2026-11-08T03:42:00.000Z',
      reference: { assemblyId: 'ref' },
      state: {
        stack: [
          {
            id: 'anchor',
            kind: 'reference',
            label: 'Reference',
            sourceId: 'ref',
            visible: true,
            binding: bindTrackSource('reference-sequence', referenceFrame('ref')),
          },
        ],
        associations: [{ sequenceId, role }],
        archived,
      },
    },
  };
}

it('opens associated views by path, keeps unrelated views out of the list and makes archived views discoverable', async () => {
  const active = view('A shared alignment', 'read', 'input');
  f.list.mockResolvedValue({
    views: [
      active,
      view('Unrelated', 'another', 'reference'),
      view('Archived comparison', 'read', 'explicit', true),
    ],
    errors: [],
  });
  render(
    <SequenceSavedTrackViews
      reference={{ kind: 'catalog-sequence', entityId: 'read' }}
      referenceName={sequenceDisplayName('My read')}
      referencePath="/p/read.ab1"
      readOnly
      length={80}
      workspaceRoot="/p"
      tabId="tab"
    />
  );
  const open = await screen.findByRole('button', { name: /^A shared alignment/ });
  const savedAt = new Date(active.document.updatedAt);
  const date = within(open).getByTitle(/^Last saved /);
  expect(date).toHaveAttribute('datetime', active.document.updatedAt);
  expect(date).toHaveTextContent(
    savedAt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  );
  const label =
    'Last saved ' + savedAt.toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'long' });
  expect(date).toHaveAttribute('title', label);
  expect(open).toHaveAccessibleName(expect.stringContaining(label));
  await act(async () => {
    fireEvent.click(open);
  });
  expect(f.navigate).toHaveBeenCalledWith('tab');
  expect(f.open).toHaveBeenCalledWith(active.path, active.document.id);
  expect(f.list).toHaveBeenCalledExactlyOnceWith('/p');
  expect(screen.queryByRole('button', { name: /check.*(reference|sanger)/i })).toBeNull();
  expect(screen.queryByRole('button', { name: /actions for/i })).toBeNull();
  expect(screen.queryByText('Unrelated')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
  expect(await screen.findByText('Archived comparison')).toBeVisible();
});

it('distinguishes Sanger traces from other aligned reads in current and legacy layouts', async () => {
  const base = view('Mixed', 'ref', 'reference');
  const kinds = ['sanger', 'alignment-row', 'sanger'];
  const sources = kinds.map((kind, i) => ({ id: String(i), kind }));
  f.list.mockResolvedValue({
    views: [
      {
        ...base,
        document: {
          ...base.document,
          sequenceView: { alignment: { sources } },
          state: { ...base.document.state, stack: sources },
        },
      },
      {
        ...base,
        path: '/p/older',
        document: {
          ...base.document,
          name: 'Older subset',
          state: undefined,
          sequenceView: { alignment: { sources, trackIds: ['0', '1', 'unknown'] } },
        },
      },
    ],
    errors: [],
  });
  render(
    <SequenceSavedTrackViews
      reference={{ kind: 'catalog-sequence', entityId: 'ref' }}
      referenceName={sequenceDisplayName('Reference')}
      referencePath="/p/ref.gb"
      readOnly
      length={80}
      workspaceRoot="/p"
      tabId="tab"
    />
  );
  expect(await screen.findByRole('button', { name: /^Mixed/ })).toHaveTextContent(
    '2 Sanger traces · 1 aligned read'
  );
  expect(screen.getByRole('button', { name: /^Older subset/ })).toHaveTextContent(
    '1 Sanger trace · 1 aligned read · 1 read'
  );
});

it('shows the empty sequence library without a link picker', async () => {
  const existing = view('Other view', 'other', 'reference');
  f.list.mockResolvedValue({ views: [existing], errors: [] });
  render(
    <SequenceSavedTrackViews
      reference={{ kind: 'catalog-sequence', entityId: 'current' }}
      referenceName={sequenceDisplayName('Reference')}
      referencePath="/p/ref.gb"
      readOnly={false}
      length={90}
      workspaceRoot="/p"
      tabId="tab"
    />
  );
  await screen.findByText('No saved views for this sequence.');
  expect(screen.queryByRole('button', { name: /Check Sanger reads/i })).toBeNull();
  expect(f.register).toHaveBeenCalledWith('current', '/p/ref.gb');
  expect(f.loadHistory).toHaveBeenCalledWith('current');
  expect(screen.queryByRole('button', { name: 'Link existing view' })).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.getByRole('button', { name: 'Save current view' })).toBeEnabled();
});

it('opens associations for a directly indexed project file using its catalog identity', async () => {
  const existing = view('Coverage', 'catalog-file', 'explicit');
  f.list.mockResolvedValue({ views: [existing], errors: [] });
  render(
    <SequenceSavedTrackViews
      indexedViewer="project-file"
      reference={{ kind: 'catalog-sequence', entityId: 'catalog-file' }}
      referenceName={sequenceDisplayName('Chromosome')}
      referencePath="/p/chromosome.fa"
      readOnly={false}
      length={2000000}
      workspaceRoot="/p"
      tabId="viewer-tab"
    />
  );
  const associated = await screen.findByRole('button', { name: /^Coverage/ });
  expect(screen.queryByRole('button', { name: 'Link existing view' })).toBeNull();
  await act(async () => {
    fireEvent.click(associated);
  });
  expect(f.open).toHaveBeenCalledWith(existing.path, existing.document.id);
  expect(f.loadHistory).not.toHaveBeenCalled();
});

it('offers saved-view actions on the invoked row by pointer and keyboard', async () => {
  const linked = view('Linked layout', 'ref', 'explicit');
  const other = {
    ...view('Reference layout', 'ref', 'reference'),
    document: {
      ...view('Reference layout', 'ref', 'reference').document,
      sequenceView: { alignment: { sessionId: 'alignment' } },
    },
  };
  const panels = useCanvasStore.getState().panels;
  const panel = Object.values(panels)[0];
  useCanvasStore.setState({
    panels: {
      ...panels,
      [panel.id]: {
        ...panel,
        activeTabId: 'tab',
        tabs: [
          {
            id: 'tab',
            type: 'sequence',
            entityId: 'ref',
            label: 'Reference',
            trackView: other as unknown as SavedTrackView,
          },
        ],
      },
    },
  });
  onTestFinished(() => useCanvasStore.setState({ panels }));
  const old = view('Old layout', 'ref', 'explicit', true);
  f.list.mockResolvedValue({ views: [linked, other, old], errors: [] });
  f.edit.mockResolvedValue({ saved: linked });
  render(
    <SequenceSavedTrackViews
      reference={{ kind: 'catalog-sequence', entityId: 'ref' }}
      referenceName={sequenceDisplayName('Reference')}
      referencePath="/p/ref.gb"
      readOnly={false}
      length={90}
      workspaceRoot="/p"
      tabId="tab"
    />
  );
  const row = await screen.findByRole('button', { name: /^Linked layout/ });
  expect(screen.getByRole('button', { name: /^Reference layout/ })).toHaveAttribute(
    'aria-current',
    'true'
  );
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.queryByText(/manage current view|alignment details|attach bigwig/i)).toBeNull();
  fireEvent.keyDown(row, { key: 'F10', shiftKey: true });
  const menu = await screen.findByRole('menu', { name: linked.document.name });
  expect(
    within(menu)
      .getAllByRole('menuitem')
      .map((el) => el.textContent)
  ).toEqual(['Rename', 'Archive', 'Unlink from sequence']);
  await act(async () => {
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Unlink from sequence' }));
  });
  expect(f.edit).toHaveBeenCalledWith(linked, { type: 'unlink', sequenceId: 'ref' });
  fireEvent.contextMenu(screen.getByRole('button', { name: /^Reference layout/ }), {
    clientX: 10,
    clientY: 10,
  });
  const actions = await screen.findByRole('menu', { name: other.document.name });
  expect(within(actions).queryByRole('menuitem', { name: /unlink/i })).toBeNull();
  fireEvent.click(within(actions).getByRole('menuitem', { name: 'Rename' }));
  expect(screen.getByRole('textbox', { name: 'View name' })).toHaveValue(other.document.name);
  fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
  fireEvent.contextMenu(await screen.findByRole('button', { name: /^Old layout/ }));
  expect(screen.getByRole('menuitem', { name: 'Restore' })).toBeVisible();
  expect(f.open).not.toHaveBeenCalled();
});

it('identifies the recorded alignment behind each layout and separates runs without layouts', async () => {
  const run = (id: string, name: string, archived = false) => ({
    id,
    name,
    archived,
    mode: 'multi-per-clone' as const,
    createdAt: '2026-11-08T03:42:00Z',
    tracks: [],
  });
  f.history.ref = {
    documentId: 'ref',
    activeSessionId: null,
    sessions: [
      run('source', 'Manual alignment review'),
      run('other', 'Unreviewed run'),
      run('old', 'Archived run', true),
    ],
  };
  f.history.foreign = {
    documentId: 'foreign',
    activeSessionId: null,
    sessions: [run('source', 'Other reference run')],
  };
  const from = (name: string, referenceId = 'ref', sessionId = 'source') => {
    const saved = view(name, 'ref', referenceId === 'ref' ? 'reference' : 'input');
    return {
      ...saved,
      document: {
        ...saved.document,
        reference: { assemblyId: referenceId },
        sequenceView: { alignment: { sessionId } },
      },
    };
  };
  f.list.mockResolvedValue({
    views: [
      from('All reads'),
      from('Manual alignment review'),
      from('Paired reads'),
      from('From another reference', 'foreign'),
      from('Missing source', 'missing'),
    ],
    errors: [],
  });
  render(
    <SequenceSavedTrackViews
      reference={{ kind: 'catalog-sequence', entityId: 'ref' }}
      referenceName={sequenceDisplayName('Reference')}
      referencePath="/p/ref.gb"
      readOnly={false}
      length={90}
      workspaceRoot="/p"
      tabId="tab"
    />
  );
  for (const label of ['All reads', 'Paired reads']) {
    const row = await screen.findByRole('button', { name: new RegExp('^' + label) });
    expect(row).toHaveTextContent('From Manual alignment review');
  }
  const original = screen.getByRole('button', { name: /^Manual alignment review/ });
  expect(original).not.toHaveTextContent('From Manual alignment review');
  expect(original).not.toHaveTextContent('Sanger alignment');
  expect(screen.getByRole('button', { name: /^From another reference/ })).toHaveTextContent(
    'From Other reference run'
  );
  expect(screen.getByRole('button', { name: /^Missing source/ })).not.toHaveTextContent(
    'Manual alignment review'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Alignments without a saved view 1' }));
  expect(
    within(screen.getByRole('list', { name: 'Alignments without a saved view' })).getAllByRole(
      'button'
    )
  ).toHaveLength(1);
  expect(screen.getByRole('button', { name: /^Unreviewed run/ })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
  fireEvent.click(screen.getByRole('button', { name: 'Alignments without a saved view 1' }));
  expect(screen.getByRole('button', { name: /^Archived run/ })).toBeVisible();
});
