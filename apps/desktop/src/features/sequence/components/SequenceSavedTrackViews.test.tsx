import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { referenceFrame, bindTrackSource } from '@waypoint/genome-data';
import type { SavedTrackView } from '../../../shared/track-view';
import { SequenceSavedTrackViews } from './SequenceSavedTrackViews';

const f = vi.hoisted(() => ({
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
  useVerificationStore: Object.assign((selector: Function) => selector({ verificationState: {} }), {
    getState: () => ({
      verificationState: {},
      registerReferenceSource: f.register,
      loadSidecar: f.loadHistory,
    }),
  }),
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
      referenceName="My read"
      referencePath="/p/read.ab1"
      readOnly
      length={80}
      workspaceRoot="/p"
      tabId="tab"
    />
  );
  const open = await screen.findByRole('button', { name: /^A shared alignment/ });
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

it('links an existing view to the active sequence without changing its reference', async () => {
  const existing = view('Other view', 'other', 'reference');
  f.list.mockResolvedValue({ views: [existing], errors: [] });
  f.edit.mockResolvedValue({ saved: existing as unknown as SavedTrackView });
  render(
    <SequenceSavedTrackViews
      reference={{ kind: 'catalog-sequence', entityId: 'current' }}
      referenceName="Reference"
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
  fireEvent.click(screen.getByRole('button', { name: 'Link existing view' }));
  const chooser = screen.getByRole('combobox', { name: 'Choose a saved view' });
  expect(within(chooser).getByRole('option', { name: 'Other view' })).toBeVisible();
  await act(async () => {
    fireEvent.change(chooser, { target: { value: existing.path } });
  });
  expect(f.edit).toHaveBeenCalledWith(existing, { type: 'link', sequenceId: 'current' });
});

it('opens associations for a directly indexed project file using its catalog identity', async () => {
  const existing = view('Coverage', 'catalog-file', 'explicit');
  f.list.mockResolvedValue({ views: [existing], errors: [] });
  render(
    <SequenceSavedTrackViews
      indexedViewer="project-file"
      reference={{ kind: 'catalog-sequence', entityId: 'catalog-file' }}
      referenceName="Chromosome"
      referencePath="/p/chromosome.fa"
      readOnly={false}
      length={2000000}
      workspaceRoot="/p"
      tabId="viewer-tab"
    />
  );
  const associated = await screen.findByRole('button', { name: /^Coverage/ });
  expect(screen.getByRole('button', { name: 'Link existing view' })).toBeEnabled();
  await act(async () => {
    fireEvent.click(associated);
  });
  expect(f.open).toHaveBeenCalledWith(existing.path, existing.document.id);
  expect(f.loadHistory).not.toHaveBeenCalled();
});
