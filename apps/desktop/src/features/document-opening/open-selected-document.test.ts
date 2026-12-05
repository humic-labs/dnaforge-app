// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentOpenResult } from '../canvas/document-presentation';
import { useCanvasStore } from '../canvas/store';
import {
  finishGenomeViewFileOpen,
  pendingGenomeViewFileOpen,
} from '../sequence/public/genome-view-open-request';
import { openSelectedDocument } from './open-selected-document';

const state = vi.hoisted(() => ({
  browser: false,
  hosted: false,
  session: vi.fn(),
  bind: vi.fn(),
  close: vi.fn(),
  open: vi.fn(),
  sourceKind: vi.fn(),
  checkDocument: vi.fn(),
  stat: vi.fn(),
  toast: vi.fn(),
}));
vi.mock('../../platform', () => ({
  platform: () => ({
    fs: { stat: state.stat },
    workspace: { checkDocument: state.checkDocument },
  }),
}));
vi.mock('../../utils/environment', () => ({
  isBrowserOnly: () => state.browser,
  isHostedBrowserRuntime: () => state.hosted,
}));
vi.mock('../../stores/toast-store', () => ({
  useToastStore: { getState: () => ({ addToast: state.toast }) },
}));
vi.mock('../workspace-session/public/electron-session', () => ({
  openElectronWorkspaceSessionFile: state.session,
  bindElectronWorkspaceSessionTab: state.bind,
  closeElectronWorkspaceSessionFile: state.close,
}));
vi.mock('./open-document', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./open-document')>()),
  openDocument: state.open,
  resolveFileDocumentKindFromSource: state.sourceKind,
}));

const presented = {
  status: 'presented',
  tabId: 'opaque-tab',
  panelId: 'main',
  tabType: 'sequence',
  disposition: 'created',
  content: 'loading',
} satisfies DocumentOpenResult;

beforeEach(() => {
  vi.clearAllMocks();
  state.browser = false;
  state.hosted = false;
  state.session.mockResolvedValue('/PRIVATE_SESSION_PATH');
  state.open.mockResolvedValue(presented);
  state.checkDocument.mockResolvedValue({ state: 'unchecked' });
  state.sourceKind.mockImplementation(async (target) => target.tabType);
  useCanvasStore.setState({
    panels: { main: { id: 'main', tabs: [], activeTabId: null } },
    layout: { type: 'panel', panelId: 'main' },
    focusedPanelId: 'main',
  });
});

afterEach(() => finishGenomeViewFileOpen(null));

describe('selected-document guarded result authority', () => {
  it('returns the original admitted saved-view receipt without presenting it twice', async () => {
    const path = '/PRIVATE_GENOME_VIEW.dnaforge-track-view.json';
    const opening = openSelectedDocument(path, 'sequence');
    await vi.waitFor(() => expect(state.session).toHaveBeenCalledWith(path));
    const original = pendingGenomeViewFileOpen()!;
    expect(original.path).toBe(path);
    expect(state.checkDocument).toHaveBeenCalledWith(expect.objectContaining({ path }));
    await state.session.mock.results[0].value;
    finishGenomeViewFileOpen(original.tabId, original.id);
    await expect(opening).resolves.toEqual({ ...presented, tabId: original.tabId });
    expect(state.session).toHaveBeenCalledWith(path);
    expect(state.open).not.toHaveBeenCalled();
    expect(state.bind).toHaveBeenCalledExactlyOnceWith(
      original.tabId,
      '/PRIVATE_SESSION_PATH',
      path
    );
    expect(state.close).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().panels.main.tabs.map((tab) => tab.id)).toEqual([
      original.tabId,
    ]);
    expect(useCanvasStore.getState().panels.main.activeTabId).toBe(original.tabId);
    expect(pendingGenomeViewFileOpen()).toBeNull();
  });

  it('paints the saved-view tab before its file check and closes it when the check refuses', async () => {
    const path = '/PRIVATE_GENOME_VIEW.dnaforge-track-view.json';
    const check = Promise.withResolvers<unknown>();
    state.checkDocument.mockReturnValueOnce(check.promise);
    const opening = openSelectedDocument(path, 'sequence');
    const pending = pendingGenomeViewFileOpen()!;
    expect(pending.path).toBe(path);
    expect(useCanvasStore.getState().panels.main.tabs.map((tab) => tab.id)).toEqual([
      pending.tabId,
    ]);
    const reason = 'This file is damaged or incomplete. Try another copy.';
    check.resolve({ state: 'blocked', code: 'malformed', recognized: true, reason });
    await expect(opening).resolves.toEqual({ status: 'blocked', message: reason });
    expect(useCanvasStore.getState().panels.main.tabs).toEqual([]);
    expect(pendingGenomeViewFileOpen()).toBeNull();
    expect(state.session).not.toHaveBeenCalled();
  });

  it('marks only the latest open in the same place as current when two opens overlap', async () => {
    const older = Promise.withResolvers<string>();
    state.session.mockReturnValueOnce(older.promise);
    const first = openSelectedDocument('/PRIVATE_SLOW.gb', 'sequence');
    await openSelectedDocument('/PRIVATE_FAST.gb', 'sequence');
    older.resolve('/PRIVATE_SESSION_PATH');
    await first;
    const request = (path: string) =>
      state.open.mock.calls.map(([call]) => call).find((call) => call.target.path === path);
    const slow = request('/PRIVATE_SLOW.gb');
    const fast = request('/PRIVATE_FAST.gb');
    expect(slow.superseded()).toBe(true);
    expect(fast.superseded()).toBe(false);
    await openSelectedDocument('/PRIVATE_OTHER.gb', 'sequence', undefined, undefined, {
      kind: 'panel',
      panelId: 'side',
    });
    expect(fast.superseded()).toBe(false);
  });

  it('returns the actual accepted result and binds the opened workspace session', async () => {
    await expect(
      openSelectedDocument('/PRIVATE_FILE.gb', 'sequence', 'PRIVATE_LABEL')
    ).resolves.toBe(presented);
    expect(state.open).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { kind: 'file', path: '/PRIVATE_FILE.gb', tabType: 'sequence' },
      })
    );
    expect(state.bind).toHaveBeenCalledWith(
      'opaque-tab',
      '/PRIVATE_SESSION_PATH',
      '/PRIVATE_FILE.gb'
    );
    expect(state.close).not.toHaveBeenCalled();
  });

  it('returns verification refusal rather than a tab-type-shaped success', async () => {
    state.session.mockRejectedValue(new Error('PRIVATE_VERIFY_FAILURE'));
    await expect(openSelectedDocument('/PRIVATE_FILE.gb', 'sequence')).resolves.toEqual({
      status: 'blocked',
      message: 'PRIVATE_VERIFY_FAILURE',
    });
    expect(state.open).not.toHaveBeenCalled();
    expect(state.toast).toHaveBeenCalledOnce();
    expect(state.toast).toHaveBeenCalledWith(
      '“PRIVATE_FILE.gb” could not be opened because its project record could not be verified. Reopen the project, then try again. Your file is preserved.',
      { definition: 'app-the-project-file-could-not-be-verified' }
    );
  });

  it('closes the acquired session when the actual destination refuses', async () => {
    const refused = {
      status: 'failed',
      message: 'PRIVATE_OPEN_FAILURE',
    } satisfies DocumentOpenResult;
    state.open.mockResolvedValue(refused);
    await expect(openSelectedDocument('/PRIVATE_FILE.gb', 'sequence')).resolves.toBe(refused);
    expect(state.close).toHaveBeenCalledWith('/PRIVATE_SESSION_PATH', '/PRIVATE_FILE.gb');
    expect(state.bind).not.toHaveBeenCalled();
    expect(state.toast).toHaveBeenCalledOnce();
    expect(state.toast).toHaveBeenCalledWith(
      '“PRIVATE_FILE.gb” could not be opened. Your file is preserved.',
      { definition: 'project-verification-failed' }
    );
  });

  it('does not acquire or open after prior cancellation', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      openSelectedDocument('/PRIVATE_FILE.gb', 'sequence', undefined, controller.signal)
    ).resolves.toMatchObject({ status: 'cancelled' });
    expect(state.session).not.toHaveBeenCalled();
    expect(state.open).not.toHaveBeenCalled();
  });

  it('does not acquire a session or present after cancellation during native kind resolution', async () => {
    let finish!: (kind: 'protein') => void;
    state.sourceKind.mockReturnValueOnce(
      new Promise<'protein'>((resolve) => {
        finish = resolve;
      })
    );
    const controller = new AbortController();
    const opening = openSelectedDocument(
      '/PRIVATE_PROTEIN.fasta',
      'sequence',
      undefined,
      controller.signal
    );
    controller.abort();
    finish('protein');
    await expect(opening).resolves.toMatchObject({ status: 'cancelled' });
    expect(state.session).not.toHaveBeenCalled();
    expect(state.open).not.toHaveBeenCalled();
  });

  it('releases a late acquired session after cancellation without presenting', async () => {
    let finish!: (path: string) => void;
    state.session.mockReturnValueOnce(
      new Promise<string>((resolve) => {
        finish = resolve;
      })
    );
    const controller = new AbortController();
    const opening = openSelectedDocument(
      '/PRIVATE_FILE.gb',
      'sequence',
      undefined,
      controller.signal
    );
    controller.abort();
    finish('/PRIVATE_SESSION_PATH');
    await expect(opening).resolves.toMatchObject({ status: 'cancelled' });
    expect(state.close).toHaveBeenCalledWith('/PRIVATE_SESSION_PATH', '/PRIVATE_FILE.gb');
    expect(state.open).not.toHaveBeenCalled();
  });

  it('opens large FASTQ as text without acquiring a sequence workspace session', async () => {
    const path = '/PRIVATE_READS.fq';
    const text = { ...presented, tabType: 'text' } satisfies DocumentOpenResult;
    state.stat.mockResolvedValue({ isFile: true, size: 3 * 1024 * 1024 });
    state.open.mockResolvedValue(text);
    await expect(openSelectedDocument(path, 'sequence')).resolves.toBe(text);
    expect(state.session).not.toHaveBeenCalled();
    expect(state.open).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ target: { kind: 'file', path, tabType: 'text' } })
    );
  });

  it('keeps the sequence workspace session for small FASTQ', async () => {
    const path = '/PRIVATE_READS.fastq';
    state.stat.mockResolvedValue({ isFile: true, size: 64 });
    await expect(openSelectedDocument(path, 'sequence')).resolves.toBe(presented);
    expect(state.session).toHaveBeenCalledExactlyOnceWith(path);
    expect(state.open).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ target: { kind: 'file', path, tabType: 'sequence' } })
    );
  });

  it('preserves the ordinary desktop nonsequence route without a sequence session gate', async () => {
    const image = { ...presented, tabType: 'image' } satisfies DocumentOpenResult;
    state.open.mockResolvedValue(image);
    await expect(openSelectedDocument('/PRIVATE_FILE.png', 'image')).resolves.toBe(image);
    expect(state.session).not.toHaveBeenCalled();
    expect(state.open).toHaveBeenCalledOnce();
  });

  it('keeps the hosted all-file verification gate on nonsequence targets', async () => {
    state.hosted = true;
    state.open.mockResolvedValue({ ...presented, tabType: 'image' });
    await openSelectedDocument('/PRIVATE_FILE.png', 'image');
    expect(state.session).toHaveBeenCalledWith('/PRIVATE_FILE.png');
    expect(state.bind).toHaveBeenCalledOnce();
  });

  it('keeps a browser-only route independent from native session authority', async () => {
    state.browser = true;
    await openSelectedDocument('/PRIVATE_FILE.gb', 'sequence');
    expect(state.session).not.toHaveBeenCalled();
    expect(state.open).toHaveBeenCalledOnce();
  });
});
