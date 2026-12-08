// @vitest-environment node
import type {
  CodeExecutionRequest,
  CodeExecutionResult,
  OperationCancelResponse,
  OperationSnapshot,
} from '@waypoint/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startCodeExecutionOperationOperationsCodeExecutionPost } from '@waypoint/api-client';
import { managedOperations } from '../../services/managed-operations';
import {
  cancelCodeExecutionOperation,
  runCodeArtifact,
  startCodeExecutionOperation,
  waitForCodeExecutionResult,
} from './code-execution-operation-client';

vi.mock('@waypoint/api-client', () => ({
  startCodeExecutionOperationOperationsCodeExecutionPost: vi.fn(),
}));

vi.mock('../../services/managed-operations', () => ({
  managedOperations: {
    startRegisteredOperation: vi.fn(),
    waitForTerminal: vi.fn(),
    getResult: vi.fn(),
    requestCancel: vi.fn(),
  },
}));

const SHA = 'a'.repeat(64);

const SNAPSHOT: OperationSnapshot = {
  actor_id: 'local-human',
  actor_kind: 'human',
  cancellation_availability: 'available',
  cancellation_mode: 'cooperative',
  channel: 'desktop_ui',
  created_at: 1,
  id: 'code-execution-op-1',
  kind: 'code-execution',
  kind_contract_version: 1,
  owner_instance_id: 'owner-1',
  state: 'queued',
  subject: {
    scope_id: 'workspace-a',
    subject_id: `code-artifact-v1:sha256:${SHA}`,
    input_revision: `code-execution-v1:sha256:${SHA}`,
  },
  updated_at: 1,
  version: 1,
};

const REQUEST: CodeExecutionRequest = {
  workspaceRoot: '/ws',
  scriptPath: '/ws/scripts/dms_plot.py',
  runtime: 'auto',
  lockMode: 'lock_if_missing',
};

const RESULT: CodeExecutionResult = {
  runId: 'run-1',
  workspaceRoot: '/ws',
  scriptPath: '/ws/scripts/dms_plot.py',
  scriptSha256: SHA,
  workingDir: '/ws/scripts',
  outputDir: '/ws/scripts/.dnaforge-outputs/dms_plot',
  receiptPath: '/ws/scripts/.dnaforge-outputs/dms_plot/.dnaforge-run.json',
  runtime: {
    runtime: 'uv',
    executable: '/usr/local/bin/uv',
    command: ['uv', 'run', '--frozen', '--script', '/ws/scripts/dms_plot.py'],
    manifestPath: '/ws/scripts/dms_plot.py',
    manifestSha256: SHA,
    lockfilePath: '/ws/scripts/dms_plot.py.lock',
    lockfileSha256: SHA,
    lockStatus: 'locked',
    lockCreated: false,
  },
  inputs: [],
  outputs: [
    {
      relativePath: 'dms_heatmap.html',
      absolutePath: '/ws/scripts/.dnaforge-outputs/dms_plot/dms_heatmap.html',
      sha256: SHA,
      sizeBytes: 1024,
      kind: 'interactive_view',
      interactiveOfflineSafe: true,
    },
  ],
  interactiveViews: [
    {
      relativePath: 'dms_heatmap.html',
      absolutePath: '/ws/scripts/.dnaforge-outputs/dms_plot/dms_heatmap.html',
      sha256: SHA,
      sizeBytes: 1024,
      kind: 'interactive_view',
      interactiveOfflineSafe: true,
    },
  ],
  verificationStatus: 'verified_identical',
  verificationDiff: null,
  exitCode: 0,
  durationMs: 310,
  stdoutTail: 'ok\n',
  stderrTail: '',
  provenanceFingerprint: `code-run-v1:sha256:${SHA}`,
};

describe('code execution operation client', () => {
  beforeEach(() => {
    vi.mocked(managedOperations.startRegisteredOperation)
      .mockReset()
      .mockImplementation((start, submissionKey) =>
        start({
          apiClient: { options: (options: RequestInit = {}) => options } as never,
          scopeId: 'workspace-a',
          submissionKey: submissionKey ?? 'submission-1',
        })
      );
    vi.mocked(managedOperations.waitForTerminal)
      .mockReset()
      .mockResolvedValue({
        ...SNAPSHOT,
        state: 'succeeded',
        result_status: 'available',
        cancellation_availability: 'already_settled',
        version: 2,
      });
    vi.mocked(managedOperations.getResult).mockReset().mockResolvedValue({
      operation_id: SNAPSHOT.id,
      kind: 'code-execution',
      result_schema_version: 1,
      status: 'available',
      result: RESULT,
    });
    vi.mocked(managedOperations.requestCancel).mockReset().mockResolvedValue({
      accepted: true,
      outcome: 'requested',
      snapshot: { ...SNAPSHOT, state: 'stopping', version: 2 },
    } as OperationCancelResponse);
    vi.mocked(startCodeExecutionOperationOperationsCodeExecutionPost)
      .mockReset()
      .mockResolvedValue({ data: SNAPSHOT, status: 202, headers: new Headers() });
  });

  it('submits the code execution request through the managed operations owner', async () => {
    await expect(startCodeExecutionOperation(REQUEST)).resolves.toEqual(SNAPSHOT);
    expect(startCodeExecutionOperationOperationsCodeExecutionPost).toHaveBeenCalledWith(
      {
        submission_key: 'submission-1',
        subject: { scope_id: 'workspace-a' },
        input: REQUEST,
      },
      {}
    );
  });

  it('waits for terminal completion with signal and validates the returned receipt payload', async () => {
    const controller = new AbortController();

    const result = await waitForCodeExecutionResult(SNAPSHOT.id, {
      signal: controller.signal,
      timeoutMs: 120_000,
    });

    expect(result).toEqual(RESULT);
    expect(managedOperations.waitForTerminal).toHaveBeenCalledWith(SNAPSHOT.id, {
      timeoutMs: 120_000,
      signal: controller.signal,
    });
    expect(managedOperations.getResult).toHaveBeenCalledExactlyOnceWith(SNAPSHOT.id);
  });

  it('surfaces terminal errors and rejects malformed results', async () => {
    vi.mocked(managedOperations.waitForTerminal).mockResolvedValueOnce({
      ...SNAPSHOT,
      state: 'failed',
      error: { code: 'CODE_EXECUTION_NONZERO_EXIT', message: 'Script exited with code 1' },
      version: 2,
    });

    await expect(waitForCodeExecutionResult(SNAPSHOT.id)).rejects.toThrow(
      'Script exited with code 1'
    );

    vi.mocked(managedOperations.getResult).mockResolvedValueOnce({
      operation_id: SNAPSHOT.id,
      kind: 'code-execution',
      result_schema_version: 1,
      status: 'available',
      result: { runId: 'broken' },
    } as never);

    await expect(waitForCodeExecutionResult(SNAPSHOT.id)).rejects.toThrow(
      'invalid code execution result'
    );
  });

  it('requests cancellation and supports the runCodeArtifact convenience wrapper with onStarted', async () => {
    const onStarted = vi.fn();

    const result = await runCodeArtifact(REQUEST, { onStarted });
    expect(onStarted).toHaveBeenCalledWith(SNAPSHOT);
    expect(result.runId).toBe('run-1');

    const cancelResponse = await cancelCodeExecutionOperation(SNAPSHOT.id);
    expect(managedOperations.requestCancel).toHaveBeenCalledWith(SNAPSHOT.id);
    expect(cancelResponse.accepted).toBe(true);
  });
});
