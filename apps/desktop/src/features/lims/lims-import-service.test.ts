import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LimsImportPlan } from '@waypoint/scientific-artifacts/shared/lims';
import type { WorkbookReviewState } from './components/workbook-review';

const h = vi.hoisted(() => ({
  recordImportedProteins: vi.fn(),
  persistImportSet: vi.fn(),
  applyLimsImportReview: vi.fn(),
  emitLimsRegistrationChanged: vi.fn(),
  trackImportStarted: vi.fn(),
  trackImportCompleted: vi.fn(),
  trackImportFailed: vi.fn(),
  createTrackedEmptyWorkspace: vi.fn(async () => ({
    rootPath: '/workspace/project',
    displayName: 'Project',
    createdAt: 1,
  })),
}));

vi.mock('../../platform', () => ({
  platform: () => ({
    runtime: {
      getProfile: () => ({ isElectron: true, scenarioMutationAllowed: false }),
    },
    importReview: {
      onChanged: vi.fn(() => () => {}),
    },
    workspace: {
      getPathForFile: () => '',
    },
  }),
}));

vi.mock('./import-protein-bridge', () => ({
  recordImportedProteins: h.recordImportedProteins,
}));

vi.mock('./import-set', () => ({
  persistImportSet: h.persistImportSet,
}));

vi.mock('./import-review-client', () => ({
  prepareLimsImportReview: vi.fn(),
  mapLimsImportReview: vi.fn(),
  acceptLimsImportReviewRecords: vi.fn(),
  inspectLimsImportReview: vi.fn(),
  applyLimsImportReview: h.applyLimsImportReview,
  executeLimsImportReview: vi.fn(),
  cancelLimsImportReview: vi.fn(async () => undefined),
}));

vi.mock('./register-open-sequence', () => ({
  emitLimsRegistrationChanged: h.emitLimsRegistrationChanged,
  isRegisterableOpenSequenceKind: () => false,
}));

vi.mock('../workspace-loader/workspace-created-telemetry', () => ({
  createTrackedEmptyWorkspace: h.createTrackedEmptyWorkspace,
}));

vi.mock('../import-wizard/import-telemetry', () => ({
  createImportAttemptId: () => 'op-1',
  importElapsedMs: () => 5,
  importStartMark: () => 0,
  trackImportStarted: h.trackImportStarted,
  trackImportCompleted: h.trackImportCompleted,
  trackImportFailed: h.trackImportFailed,
}));

import { useWorkspaceStore } from '../../stores/workspaceStore';
import {
  applyActiveLimsImport,
  enqueueLimsImportPlanUpdate,
  importAllLimsWorkbookReviewTabs,
  resetLimsImportServiceForTests,
} from './lims-import-service';
import { useLimsImportSessionStore } from './lims-import-session-store';

function minimalPlan(sourceName: string): LimsImportPlan {
  return {
    sourceName,
    sourceKind: 'xlsx',
    records: [],
    columns: [],
    warnings: [],
    sheetDispositions: [],
  } as unknown as LimsImportPlan;
}

describe('lims-import-service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetLimsImportServiceForTests();
    useWorkspaceStore.setState({
      folders: [{ path: '/workspace/project', name: 'Project', addedAt: 1 }],
    });
  });

  afterEach(() => {
    resetLimsImportServiceForTests();
    useWorkspaceStore.setState({ folders: [] });
  });

  it.each([
    { id: 'review-1', revision: 'base', accepts: true },
    { id: 'review-1', revision: 'newer', accepts: false },
    { id: 'replacement', revision: 'base', accepts: false },
  ])('settles a queued update against $id at $revision', async ({ id, revision, accepts }) => {
    const initial = { ...minimalPlan('records.csv'), review: { id: 'review-1', revision: 'base' } };
    const updated = { ...initial, review: { id: 'review-1', revision: 'updated' } };
    const refreshed = { ...initial, review: { id, revision } };
    useLimsImportSessionStore.setState({ preview: initial });

    enqueueLimsImportPlanUpdate(async () => {
      useLimsImportSessionStore.setState({ preview: refreshed });
      return updated;
    });
    const observed = Promise.withResolvers<LimsImportPlan>();
    enqueueLimsImportPlanUpdate(async (plan) => {
      observed.resolve(plan);
      return plan;
    });

    expect(await observed.promise).toBe(accepts ? updated : refreshed);
  });

  it('persists protein workbook provenance for saved sheets even when another sheet fails', async () => {
    const planA = minimalPlan('proteins.xlsx');
    const planB = minimalPlan('proteins.xlsx');
    const partitionA = { plan: planA, members: [{ entityId: 'prot-1' }] };

    h.recordImportedProteins
      .mockResolvedValueOnce({
        added: 1,
        skipped: 0,
        failed: 0,
        failures: [],
        reconciliationRequired: [],
        artifactRelativePaths: ['proteins/GFP.entity.json'],
        artifactAbsolutePaths: ['/workspace/project/proteins/GFP.entity.json'],
        gitCommitted: true,
        importSet: null,
        members: [{ entityId: 'prot-1' }],
        partition: partitionA,
      })
      .mockRejectedValueOnce(new Error('Sheet B parse error'));
    h.persistImportSet.mockResolvedValueOnce(undefined);

    const review: WorkbookReviewState = {
      fileName: 'proteins.xlsx',
      arrayBuffer: new ArrayBuffer(8),
      sourcePath: '/tmp/proteins.xlsx',
      kind: 'protein',
      schemas: [],
      tabs: [
        { sheetName: 'SheetA', verdict: 'importable', rowCount: 1, selected: true, plan: planA },
        { sheetName: 'SheetB', verdict: 'importable', rowCount: 1, selected: true, plan: planB },
      ],
      activeSheet: 'SheetA',
      gridPreviews: {},
      phase: 'review',
    };

    useLimsImportSessionStore.setState({
      workbookReview: review,
      destinationRoot: '/workspace/project',
      wizardStep: 'review',
    });

    await importAllLimsWorkbookReviewTabs();

    expect(h.persistImportSet).toHaveBeenCalledTimes(1);
    expect(h.persistImportSet).toHaveBeenCalledWith(
      expect.objectContaining({
        partitions: [partitionA],
        workspaceRoot: '/workspace/project',
        destinationDir: '/workspace/project',
      })
    );
    expect(useLimsImportSessionStore.getState().workbookReview?.phase).toBe('done');
  });

  it('completes an active review import and preserves receipt state without a mounted LimsPanel', async () => {
    const reviewPlan = {
      ...minimalPlan('strains.csv'),
      review: { id: 'review-1', revision: 1, phase: 'ready' },
    } as unknown as LimsImportPlan;

    h.applyLimsImportReview.mockResolvedValueOnce({
      id: 'review-1',
      phase: 'applied',
      workspaceRoot: '/workspace/project',
      receipt: {
        imported: 3,
        skipped: 0,
        failed: 0,
        changed: true,
        batchId: 'batch-99',
        artifactPaths: ['strains/s1.entity.json'],
      },
    });

    useLimsImportSessionStore.setState({
      preview: reviewPlan,
      destinationRoot: '/workspace/project',
      wizardStep: 'review',
    });

    await applyActiveLimsImport();

    const state = useLimsImportSessionStore.getState();
    expect(state.wizardStep).toBeNull();
    expect(state.preview).toBeNull();
    expect(state.lastImportBatch).toEqual({ batchId: 'batch-99', sourceName: 'strains.csv' });
    expect(state.messageTone).toBe('success');
    expect(h.emitLimsRegistrationChanged).toHaveBeenCalledTimes(1);
  });
});
