import { beforeEach, expect, vi } from 'vitest';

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
vi.mock('../../features/structure-drawer/public/inspection-prediction', () => ({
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

vi.mock('../../features/ai/tools/sidecar-client', () => ({ resolveSidecarApiClient: vi.fn(async () => ({ options: (options: RequestInit = {}) => options })) }));

vi.mock('../../features/compute/public/agent-tools', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../features/compute/public/agent-tools')>(),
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

import { useConfirmDialogStore } from '../../components/confirm-dialog-store';
import {
  useComputeConsentStore,
  useComputeJobsStore,
  useComputeStore,
} from '../../features/compute/public/agent-tools';
import { assertToolOperationResult } from '../../features/agent-bridge/tool-result';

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

export { api, answerConfirm, FakeApiError, run, submitArgs };
