import { beforeEach, describe, expect, it, vi } from 'vitest';
import { executeCloneCheck, cloneCheckResultSchema } from './check-clone-result';
import { openSessionTrackView } from './session-track-view';
import type { VerificationSession } from './types';

const f = vi.hoisted(() => ({
  sessions: new Map<string, VerificationSession>(),
  saved: new Map<string, { document: { id: string }; workspaceRoot: string; path: string }>(),
  align: vi.fn(),
  resume: vi.fn(),
  save: vi.fn(),
  open: vi.fn(async () => 'tab-result'),
  files: new Map<string, Uint8Array>(),
}));
vi.mock('../sequence/sequence-document-repository', () => ({
  resolveSequenceDocument: async () => ({ name: 'Package display name', sourcePath: '/p/ref.gb' }),
}));
vi.mock('../../db/workspace-catalog', () => ({
  getCurrentSequenceFileForDocumentId: async () => null,
  resolveWorkspaceScope: async () => 'project',
  getCatalogEntityForWorkspaceRoot: async (id: string) => ({ id }),
  getCatalogEntityForFilePath: async (path: string) => ({
    id: path.endsWith('.ab1') ? path : 'reference',
  }),
}));
vi.mock('../../services/workspace-mutation-transaction', () => ({}));
vi.mock('./utils/stage-alignment-query', () => ({
  findSequencePackageRootForReference: async () => null,
}));
vi.mock('./utils/alignment-api', () => ({ readSequenceFile: async () => 'ACGT' }));
vi.mock('../sequence/public/open-track-view', () => ({
  openTrackView: f.open,
  openSavedTrackView: f.open,
}));
vi.mock('../sequence/track-view-library', () => ({ saveTrackView: f.save }));
vi.mock('../../platform', () => ({
  platform: () => ({
    fs: { readFile: async (p: string) => f.files.get(p)! },
    trackViews: { list: async () => ({ views: [...f.saved.values()], errors: [] }) },
  }),
}));
vi.mock('./store/store', () => ({
  useVerificationStore: {
    getState: () => ({
      sessionViewPreferences: {},
      verificationState: { reference: { sessions: [...f.sessions.values()] } },
      registerReferenceSource: vi.fn(),
      getVerificationState: () => ({ sessions: [...f.sessions.values()] }),
      createSession: (_: string, input: VerificationSession) => {
        f.sessions.set(input.id, { ...input, createdAt: new Date().toISOString(), tracks: [] });
      },
      runSessionAlignments: f.align,
      resumeSessionAlignmentOperation: f.resume,
      saveSidecar: vi.fn(),
    }),
  },
}));
const input = {
  folders: [{ name: 'Project', path: '/p', addedAt: 1 }],
  referencePath: '/p/ref.gb',
  reads: [{ path: '/p/one.ab1' }, { path: '/p/two.ab1' }],
};
beforeEach(() => {
  vi.clearAllMocks();
  f.saved.clear();
  f.sessions.clear();
  for (const p of [input.referencePath, ...input.reads.map((r) => r.path)])
    f.files.set(p, Uint8Array.of(1));
  f.save.mockImplementation(async (req, present) => {
    const saved = {
      document: req.document,
      path: req.destination.path,
      workspaceRoot: req.destination.workspaceRoot,
    };
    f.saved.set(req.document.id, saved);
    await present?.(saved);
    return { saved };
  });
  f.align.mockImplementation(async (_, id) => {
    const session = f.sessions.get(id)!;
    Object.assign(session, {
      alignmentOperation: { id: 'job', status: 'succeeded' },
      tracks: [
        {
          id: 'one',
          queryPath: '/p/one.ab1',
          label: 'one',
          status: 'variants',
          alignment: {
            identity: 98,
            coverageStart: 1,
            coverageEnd: 3,
            alignedReference: 'ACGT-',
            alignedQuery: 'TCN-N',
            referenceLength: 5,
          },
          structuralAnalysis: {
            structuralRegions: [{}],
            overallAssessment: { result: 'REVIEW', reason: 'Review the insertion.' },
          },
          mutations: [
            {
              position: 1,
              type: 'substitution',
              referenceBase: 'C',
              alternateBase: 'T',
              length: 1,
            },
          ],
        },
      ],
    });
  });
});
describe('clone-check results', () => {
  it('shares simultaneous runs, opens the native result and reuses it on a later request', async () => {
    const [first, concurrent] = await Promise.all([
      executeCloneCheck(input),
      executeCloneCheck(input),
    ]);
    expect(concurrent.sessionId).toBe(first.sessionId);
    expect(cloneCheckResultSchema.parse(first)).toMatchObject({
      view: { tabId: 'tab-result' },
      reads: [
        {
          differenceCount: 1,
          differences: [{ position: 1 }],
          evidence: { complete: false, unresolved: 2, ambiguousInsertions: 1 },
          structuralReview: { result: 'REVIEW', regionCount: 1 },
        },
      ],
    });
    const repeat = await executeCloneCheck({ ...input, reads: [...input.reads].reverse() });
    expect(repeat).toMatchObject({ reused: true, view: first.view });
    expect(f.align).toHaveBeenCalledTimes(1);
    expect(f.align.mock.calls[0].at(-1)).toMatchObject({ preserveSourceFiles: true });
    expect(f.save).toHaveBeenCalledTimes(1);
    expect(f.save.mock.calls[0][0].document.reference).toMatchObject({
      name: 'Package display name',
      assemblyId: 'reference',
    });
    expect(f.open).toHaveBeenCalledTimes(2);
  });
  it('opens new and existing recorded sessions in the sidebar-selected tab', async () => {
    const checked = await executeCloneCheck(input);
    const session = f.sessions.get(checked.sessionId)!;
    const openView = vi.fn(async () => 'drawer-tab');
    f.saved.clear();
    const request = {
      reference: { kind: 'catalog-sequence' as const, entityId: 'reference' },
      referencePath: input.referencePath,
      workspaceRoot: '/p',
      session,
      openView,
    };
    const created = await openSessionTrackView(request);
    const reopened = await openSessionTrackView(request);
    expect(created.view.tabId).toBe('drawer-tab');
    expect(reopened.view).toEqual(created.view);
    expect(openView.mock.calls).toEqual([
      [created.view.path, created.view.documentId],
      [created.view.path, created.view.documentId],
    ]);
  });
  it('waits for an already admitted alignment to finish before opening its saved view', async () => {
    const complete = f.align.getMockImplementation()!;
    f.align.mockImplementationOnce(async (_, id) => {
      Object.assign(f.sessions.get(id)!, { alignmentOperation: { id: 'job', status: 'active' } });
    });
    const interrupted = await executeCloneCheck(input);
    expect(interrupted.view).toBeNull();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.resume.mockImplementation(async (owner, id) => {
      await pending;
      await complete(owner, id);
    });
    const retry = executeCloneCheck(input);
    await vi.waitFor(() => expect(f.resume).toHaveBeenCalledOnce());
    release();
    const recovered = await retry;
    expect(recovered).toMatchObject({
      reused: true,
      sessionId: interrupted.sessionId,
      operation: { id: 'job', status: 'succeeded' },
      view: { tabId: 'tab-result' },
    });
    expect(f.align).toHaveBeenCalledTimes(1);
  });
  it('recovers from preflight failure in the original session', async () => {
    f.align.mockRejectedValueOnce(new Error('input changed'));
    await expect(executeCloneCheck(input)).rejects.toThrow('input changed');
    expect(await executeCloneCheck(input)).toMatchObject({
      reused: true,
      operation: { status: 'succeeded' },
    });
    expect(f.sessions.size).toBe(1);
  });
  it('makes a new result when a trace changes at the same path', async () => {
    const before = await executeCloneCheck(input);
    f.files.set(input.reads[0].path, Uint8Array.of(2));
    const after = await executeCloneCheck(input);
    expect(after.sessionId).not.toEqual(before.sessionId);
    expect(f.save).toHaveBeenCalledTimes(2);
  });
  it('returns recorded failure without reissuing the failed job or creating an empty view', async () => {
    f.align.mockImplementation(async (_, id) => {
      Object.assign(f.sessions.get(id)!, {
        alignmentOperation: { id: 'failed-job', status: 'failed' },
      });
      throw new Error('alignment failed');
    });
    expect(await executeCloneCheck(input)).toMatchObject({
      operation: { status: 'failed' },
      view: null,
      warnings: ['alignment failed'],
    });
    expect(await executeCloneCheck(input)).toMatchObject({
      operation: { status: 'failed' },
      reused: true,
    });
    expect(f.align).toHaveBeenCalledTimes(1);
    expect(f.save).not.toHaveBeenCalled();
  });
});
