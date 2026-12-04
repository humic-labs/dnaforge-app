import { normalizePathForBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import {
  userMessage,
  userMessagePayloadFromError,
  type UserMessage,
} from '@waypoint/user-messages';
import type {
  RelocateEntityFileInput,
  RelocateEntityFileResult,
  RetryRelocationDeliveryInput,
} from '../../shared/workspace-relocate-types';
import type { WorkflowOperation, WorkflowResultMetadata } from '../../lib/workflow-telemetry';

export interface FileRelocationInput {
  workspaceRoot: string | null;
  oldPath: string;
  newPath: string;
  action: 'move' | 'rename';
  fileTypeCategory?: WorkflowResultMetadata['fileTypeCategory'];
}
export interface PendingFileRelocation extends FileRelocationInput {
  id: string;
  stage: 'native' | 'memory' | 'refresh';
  status: 'working' | 'pending';
  nativeResult: RelocateEntityFileResult;
}
export type RelocationRefresh = (root: string | null, newPath?: string) => void | Promise<void>;
export type FileRelocationOutcome =
  | { status: 'complete' | 'pending'; newPath: string }
  | { status: 'refused' | 'failed'; message: UserMessage };
export interface FileRelocationDependencies {
  begin(input: {
    workflow: 'file';
    action: 'move' | 'rename' | 'restore';
    operationId?: string;
    fileTypeCategory?: WorkflowResultMetadata['fileTypeCategory'];
  }): WorkflowOperation;
  mutate<T>(root: string | null, run: (token?: string) => Promise<T>): Promise<T>;
  relocate(input: RelocateEntityFileInput): Promise<RelocateEntityFileResult>;
  retryNative(input: RetryRelocationDeliveryInput): Promise<RelocateEntityFileResult>;
  memory(input: {
    oldPath: string;
    newPath: string;
    workspaceRoot: string | null;
    mutationToken?: string;
    operationId: string;
  }): Promise<boolean>;
  refresh(input: FileRelocationInput, callback?: RelocationRefresh): Promise<void>;
}

function relocationFailureCode(error: unknown): string {
  if (!(error instanceof Error)) return '';
  const key = userMessagePayloadFromError(error)?.key;
  return key === 'file.moveDestinationExists' ? `MOVE_EXISTS ${error.message}` : error.message;
}

export function relocationRefusalMessage(error: unknown): UserMessage {
  const code = relocationFailureCode(error);
  if (/MOVE_EXISTS|RELOCATE_CATALOG_CONFLICT|already owned/u.test(code))
    return userMessage('file.relocation.destinationOccupied');
  if (/RELOCATE_CROSS_WORKSPACE|WORKSPACE_MUTATION_DECLARED_ROOT_MISMATCH/u.test(code))
    return userMessage('file.relocation.crossProject');
  if (/WORKSPACE_SYNC_MUTATION_BUSY/u.test(code)) return userMessage('file.relocation.projectBusy');
  if (/RELOCATE_SOURCE_MISSING/u.test(code)) return userMessage('file.relocation.sourceMissing');
  if (/ALIAS|AMBIGUOUS|UNKNOWN_WORKSPACE|BINDING_CHANGED/u.test(code))
    return userMessage('file.relocation.projectChanged');
  if (/RECOVERY|SPLIT_STATE|DELIVERY_CAPACITY/u.test(code))
    return userMessage('file.relocation.recoveryRequired');
  if (/EACCES|EPERM|EROFS/u.test(code)) return userMessage('file.relocation.writeDenied');
  return userMessage('file.relocation.failed');
}

function failureFacts(error: unknown): { suffix: string; refused: boolean } {
  const code = relocationFailureCode(error);
  if (/RELOCATE_CROSS_WORKSPACE|WORKSPACE_MUTATION_DECLARED_ROOT_MISMATCH/u.test(code))
    return { suffix: 'outside_workspace', refused: true };
  if (/MOVE_EXISTS|RELOCATE_CATALOG_CONFLICT|already owned/u.test(code))
    return { suffix: 'destination_conflict', refused: true };
  if (/WORKSPACE_SYNC_MUTATION_BUSY/u.test(code))
    return { suffix: 'workspace_busy', refused: true };
  if (/RELOCATE_SOURCE_MISSING/u.test(code)) return { suffix: 'source_missing', refused: true };
  if (/ALIAS|AMBIGUOUS|UNKNOWN_WORKSPACE|BINDING_CHANGED/u.test(code))
    return { suffix: 'workspace_changed', refused: true };
  if (/RECOVERY|SPLIT_STATE|DELIVERY_CAPACITY/u.test(code))
    return { suffix: 'recovery_required', refused: false };
  if (/EACCES|EPERM|EROFS/u.test(code)) return { suffix: 'write_denied', refused: false };
  return { suffix: 'failed', refused: false };
}

export function createFileRelocationOwner(deps: FileRelocationDependencies) {
  const pending = new Map<string, PendingFileRelocation>();
  const inFlight = new Map<string, Promise<FileRelocationOutcome>>();
  const listeners = new Set<() => void>();
  let snapshot: readonly PendingFileRelocation[] = [];
  const publish = () => {
    snapshot = [...pending.values()].map((entry) => ({ ...entry }));
    for (const listener of listeners) listener();
  };
  const keyFor = (input: FileRelocationInput) =>
    JSON.stringify([
      input.workspaceRoot === null ? null : normalizePathForBoundary(input.workspaceRoot),
      normalizePathForBoundary(input.oldPath),
      normalizePathForBoundary(input.newPath),
      input.action,
    ]);
  const facts = (
    entry: PendingFileRelocation,
    status: 'updated' | 'needs_action' | 'recovered'
  ): WorkflowResultMetadata => ({
    status,
    operationId: entry.id,
    nativeActionId: entry.nativeResult.nativeActionId,
    ...(status === 'needs_action'
      ? { outcomeKind: 'display_pending' as const, valueDelivered: false }
      : {}),
  });

  async function finishMemory(entry: PendingFileRelocation, token?: string): Promise<void> {
    await deps.memory({
      oldPath: entry.oldPath,
      newPath: entry.nativeResult.newPath,
      workspaceRoot: entry.workspaceRoot,
      mutationToken: token,
      operationId: entry.id,
    });
    entry.stage = 'refresh';
    publish();
  }
  async function finishRefresh(entry: PendingFileRelocation, callback?: RelocationRefresh) {
    await deps.refresh({ ...entry, newPath: entry.nativeResult.newPath }, callback);
    pending.delete(keyFor(entry));
    publish();
    return { status: 'complete' as const, newPath: entry.nativeResult.newPath };
  }
  function retain(entry: PendingFileRelocation, operation: WorkflowOperation) {
    entry.status = 'pending';
    publish();
    if (entry.stage === 'refresh') operation.fail(`${entry.action}_failed`);
    else operation.complete(facts(entry, 'needs_action'));
    return { status: 'pending' as const, newPath: entry.nativeResult.newPath };
  }
  function join(key: string, run: () => Promise<FileRelocationOutcome>) {
    const existing = inFlight.get(key);
    if (existing) return existing;
    const result = run().finally(() => {
      inFlight.delete(key);
    });
    inFlight.set(key, result);
    return result;
  }

  function retry(id: string, callback?: RelocationRefresh): Promise<FileRelocationOutcome> {
    const entry = [...pending.values()].find((candidate) => candidate.id === id);
    if (!entry)
      return Promise.resolve({
        status: 'refused',
        message: userMessage('file.relocation.retryExpired'),
      });
    return join(keyFor(entry), async () => {
      const operation = deps.begin({ workflow: 'file', action: 'restore', operationId: entry.id });
      entry.status = 'working';
      publish();
      try {
        if (entry.stage !== 'refresh') {
          await deps.mutate(entry.workspaceRoot, async (token) => {
            if (entry.stage === 'native') {
              const delivery = entry.nativeResult.delivery;
              if (delivery?.status !== 'pending') throw new Error('Pending native receipt missing');
              entry.nativeResult = await deps.retryNative({
                receiptId: delivery.receiptId,
                mutationToken: token,
              });
              if (entry.nativeResult.delivery?.status === 'pending') return;
              entry.stage = 'memory';
            }
            await finishMemory(entry, token);
          });
        }
        if (entry.stage === 'native') return retain(entry, operation);
        const result = await finishRefresh(entry, callback);
        operation.complete(facts(entry, 'recovered'));
        return result;
      } catch {
        return retain(entry, operation);
      }
    });
  }

  function start(
    input: FileRelocationInput,
    callback?: RelocationRefresh
  ): Promise<FileRelocationOutcome> {
    const key = keyFor(input);
    const existing = inFlight.get(key);
    if (existing) return existing;
    const saved = pending.get(key);
    if (saved) return retry(saved.id, callback);
    return join(key, async () => {
      const operation = deps.begin({
        workflow: 'file',
        action: input.action,
        fileTypeCategory: input.fileTypeCategory,
      });
      let entry: PendingFileRelocation | undefined;
      try {
        await deps.mutate(input.workspaceRoot, async (token) => {
          const nativeResult = await deps.relocate({
            workspaceRoot: input.workspaceRoot,
            oldPath: input.oldPath,
            newPath: input.newPath,
            mutationToken: token,
          });
          entry = {
            ...input,
            id: operation.actionId ?? crypto.randomUUID(),
            nativeResult,
            stage: nativeResult.delivery?.status === 'pending' ? 'native' : 'memory',
            status: 'working',
          };
          pending.set(key, entry);
          publish();
          if (entry.stage === 'memory') await finishMemory(entry, token);
        });
        if (!entry) throw new Error('Native move acknowledgement missing');
        if (entry.stage === 'native') return retain(entry, operation);
        const result = await finishRefresh(entry, callback);
        operation.complete({ status: 'updated' });
        return result;
      } catch (error) {
        if (entry) return retain(entry, operation);
        const failure = failureFacts(error);
        if (failure.refused) {
          operation.fail(`${input.action}_${failure.suffix}`, {
            status: 'blocked',
            outcomeKind: 'validation_refused',
          });
        } else {
          operation.fail(`${input.action}_${failure.suffix}`);
        }
        return {
          status: failure.refused ? 'refused' : 'failed',
          message: relocationRefusalMessage(error),
        };
      }
    });
  }
  return {
    start,
    retry,
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
