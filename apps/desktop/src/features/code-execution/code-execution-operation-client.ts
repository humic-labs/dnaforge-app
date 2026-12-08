import {
  startCodeExecutionOperationOperationsCodeExecutionPost,
  type CodeExecutionRequest,
  type OperationCancelResponse,
  type OperationSnapshot,
} from '@waypoint/api-client';
import { managedOperations } from '../../services/managed-operations';
import {
  validateCodeExecutionReceipt,
  type CodeExecutionReceipt,
} from './interactive-artifact';

const OPERATION_KIND = 'code-execution';
const DEFAULT_WAIT_TIMEOUT_MS = 60 * 60_000;

export interface CodeExecutionWaitOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface RunCodeArtifactOptions extends CodeExecutionWaitOptions {
  readonly onStarted?: (snapshot: OperationSnapshot) => void;
}

export async function startCodeExecutionOperation(
  input: CodeExecutionRequest
): Promise<OperationSnapshot> {
  return managedOperations.startRegisteredOperation(
    async ({ apiClient, scopeId, submissionKey }) => {
      const response = await startCodeExecutionOperationOperationsCodeExecutionPost(
        {
          submission_key: submissionKey,
          subject: { scope_id: scopeId },
          input,
        },
        apiClient.options()
      );
      if (response.status !== 202) {
        throw new Error(response.data.detail.message);
      }
      if (response.data.kind !== OPERATION_KIND || response.data.subject.scope_id !== scopeId) {
        throw new Error('The operation owner returned an invalid code execution job.');
      }
      return response.data;
    }
  );
}

export async function waitForCodeExecutionResult(
  operationId: string,
  options: CodeExecutionWaitOptions = {}
): Promise<CodeExecutionReceipt> {
  const terminal = await managedOperations.waitForTerminal(operationId, {
    timeoutMs: options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (terminal.kind !== OPERATION_KIND || terminal.id !== operationId) {
    throw new Error('The operation owner returned an invalid code execution job.');
  }
  if (terminal.state !== 'succeeded') {
    throw new Error(
      terminal.error?.message ??
        (terminal.state === 'canceled'
          ? 'Code execution was canceled.'
          : terminal.state === 'interrupted'
            ? 'Code execution was interrupted.'
            : 'Code execution failed.')
    );
  }

  const envelope = await managedOperations.getResult(operationId);
  if (
    envelope.kind !== OPERATION_KIND ||
    envelope.operation_id !== operationId ||
    envelope.status !== 'available'
  ) {
    throw new Error('The operation owner returned an invalid code execution result.');
  }
  const validated = validateCodeExecutionReceipt(envelope.result);
  if (!validated) {
    throw new Error('The operation owner returned an invalid code execution result.');
  }
  return validated;
}

export async function cancelCodeExecutionOperation(
  operationId: string
): Promise<OperationCancelResponse> {
  return managedOperations.requestCancel(operationId);
}

export async function runCodeArtifact(
  input: CodeExecutionRequest,
  options: RunCodeArtifactOptions = {}
): Promise<CodeExecutionReceipt> {
  const snapshot = await startCodeExecutionOperation(input);
  options.onStarted?.(snapshot);
  return waitForCodeExecutionResult(snapshot.id, options);
}
