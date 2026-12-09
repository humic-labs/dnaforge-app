import '../../../test/fixtures/database-electron';
import { createSchemaTestDb } from '../../../main/__tests__/schema-test-db';
import { ComputeJobRegistry } from '../../../main/compute/jobs';
import { createComputeIpcHandlers } from '../../../main/compute/ipc';
import { afterEach, beforeEach, expect, vi } from 'vitest';

const api = vi.hoisted(() => ({
  listTools: vi.fn(),
  getSchema: vi.fn(),
  validate: vi.fn(),
  estimate: vi.fn(),
  submit: vi.fn(),
  status: vi.fn(),
  result: vi.fn(),
  cancel: vi.fn(),
}));
const inspectionPrediction = vi.hoisted(() => ({
  prepare: vi.fn(async () => ({
    kind: 'protein-inspection',
    documentId: 'sequence-document:ref',
    proteinKey: 'protein-revision',
    proteinSequenceSha256: 'a'.repeat(64),
  })),
  workspace: vi.fn(() => '/ws'),
}));
vi.mock('../../structure-drawer/public/inspection-prediction', () => ({
  prepareInspectionPrediction: inspectionPrediction.prepare,
  inspectionPredictionWorkspaceRoot: inspectionPrediction.workspace,
}));

class FakeApiError extends Error {
  status: number;
  body: unknown;
  bodyPreview?: string;
  constructor(status: number, body: unknown) {
    super(`HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

vi.mock('@waypoint/api-client', () => ({
  ApiResponseParseError: class ApiResponseParseError extends Error {
    responseStatus = 200;
  },
  isApiError: (e: unknown) => e instanceof FakeApiError,
  listToolsComputeProviderIdToolsPost: api.listTools,
  getSchemaComputeProviderIdSchemaPost: api.getSchema,
  validateSettingsComputeProviderIdValidatePost: api.validate,
  estimateCostComputeProviderIdEstimatePost: api.estimate,
  submitJobComputeProviderIdSubmitPost: api.submit,
  jobStatusComputeProviderIdStatusPost: api.status,
  jobResultComputeProviderIdResultPost: api.result,
  cancelJobComputeProviderIdCancelPost: api.cancel,
}));

vi.mock('./sidecar-client', () => ({ resolveSidecarApiClient: vi.fn(async () => ({ options: (options: RequestInit = {}) => options })) }));

const platformBridge = vi.hoisted(() => ({
  listProviders: vi.fn(async () => [
    {
      id: 'tamarind',
      displayName: 'Tamarind Bio',
      summary: '',
      transport: 'mcp',
      authScheme: 'header',
      catalog: 'dynamic',
      jobModel: 'queue',
      cost: 'estimate',
      disclosure: 'x',
      retentionNote: 'x',
      cancellationMode: 'provider',
      cancellationNote: 'Queued or running work can be canceled.',
      docsUrl: 'https://d',
      keyPageUrl: null,
      termsUrl: 'https://t',
      privacyUrl: 'https://p',
      hasBinding: true,
      connected: true,
      lastVerifiedAt: null,
    },
  ]),
}));
function openJobRegistry() {
  const db = createSchemaTestDb();
  const deps = {
    db: () => db,
    sidecarFetch: async (): Promise<Response> => { throw new Error('Unexpected polling request'); },
    readCredential: async () => null,
    grantedCapabilities: () => [],
  };
  const registry = new ComputeJobRegistry(deps);
  const handlers = createComputeIpcHandlers({ ...deps, jobs: registry });
  return {
    ...handlers,
    recordJobIntent: vi.fn(handlers.recordJobIntent),
    markJobSubmitted: vi.fn(handlers.markJobSubmitted),
    markJobSubmissionUnknown: vi.fn(handlers.markJobSubmissionUnknown),
    markJobFailed: vi.fn(handlers.markJobFailed),
    markJobImported: vi.fn(handlers.markJobImported),
    close() {
      registry.stop();
      db.close();
    },
  };
}
let jobsBridge: ReturnType<typeof openJobRegistry>;
vi.mock('../../../platform', () => ({
  platform: () => ({ compute: { ...jobsBridge, ...platformBridge } }),
}));
vi.mock('../../compute/import-result', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../compute/import-result')>(),
  importComputeResult: vi.fn(async () => ({
    ok: true,
    workspaceRoot: '/ws',
    writtenPaths: ['/ws/My fold.dnaforge-molecular.json'],
    urlOnly: [],
    opened: ['/ws/My fold.dnaforge-molecular.json'],
    metrics: { plddt: 88 },
    provenance: { provider: 'tamarind' },
    predictionResultIds: [],
    catalogObservationIds: [],
    predictionLibraryWarnings: [],
    importDetails: { receipt: { schemaVersion: 2 }, outputs: [] },
  })),
}));

import { useConfirmDialogStore } from '../../../components/confirm-dialog-store';
import {
  useComputeConsentStore,
  useComputeJobsStore,
  useComputeStore,
} from '../../compute/public/agent-tools';
import { assertToolOperationResult } from '../../agent-bridge/tool-result';

type Exec<T> = (args: T, ctx: Record<string, unknown>) => Promise<unknown>;
const run = async <T>(t: { execute?: unknown }, args: T, ctx: Record<string, unknown> = {}) => {
  const result = await (t.execute as Exec<T>)(args, {
    grantedCapabilities: ['external-compute:discover', 'external-compute:submit'],
    toolCallId: 'act-1',
    workspaceRoot: '/ws',
    ...ctx,
  });
  assertToolOperationResult(result);
  return result;
};

const submitArgs = {
  provider: 'tamarind',
  tool_id: 'alphafold',
  settings: { sequence: 'MKTAYIAKQR' },
  label: 'job-1',
  estimated_cost: { amount: 0.4, unit: 'weighted_hours' },
};

beforeEach(() => {
  jobsBridge = openJobRegistry();
  inspectionPrediction.workspace.mockReset().mockReturnValue('/ws');
  for (const fn of Object.values(api)) fn.mockReset();
  useComputeConsentStore.getState().resetForTests();
  useComputeJobsStore.getState().resetForTests();
  useComputeStore.setState({
    providers: [],
    pendingConnectProviderId: null,
    connectDialog: { open: false, providerId: null },
  });
  useConfirmDialogStore.setState({ request: null });
  api.submit.mockResolvedValue({
    status: 200,
    data: { provider: 'tamarind', remote_id: 'job-1', tool_id: 'alphafold', artifact_refs: [] },
  });
});

async function answerConfirm(confirmed: boolean) {
  await vi.waitFor(() => {
    expect(useConfirmDialogStore.getState().request).not.toBeNull();
  });
  useConfirmDialogStore.getState().resolveCurrent(confirmed);
}

afterEach(() => jobsBridge.close());

export { api, answerConfirm, FakeApiError, jobsBridge, platformBridge, run, submitArgs };
