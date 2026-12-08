import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type Database from 'better-sqlite3';
import type { CommittedOptionalAnalyticsReceipt } from './analytics-outbox';
import type { WorkspaceSyncQueueJob } from './workspace-sync-queue';
import { workspaceSyncErrorCode } from './workspace-sync-observation';
import {
  receiptClock,
  workspaceSyncReceiptLedger,
  type WorkspaceSyncReceiptTimes,
} from './workspace-sync-receipt-ledger';

export const WORKSPACE_SYNC_UPLOAD_RECEIPT_PREFIX = '_cloud_backup_telemetry_receipt_v2:';

export type WorkspaceSyncUploadStageProperties = WorkspaceSyncReceiptTimes & {
  feature_area: 'workspace';
  sync_operation: 'upload';
  sync_stage: 'accepted' | 'uploaded' | 'unchanged' | 'failed';
  error_code?: string;
};

export type WorkspaceSyncUploadTelemetryEvent =
  CommittedOptionalAnalyticsReceipt<WorkspaceSyncUploadStageProperties>;

const terminalSchema = z
  .object({
    eventId: z.string().uuid(),
    outcome: z.enum(['uploaded', 'unchanged', 'failed']),
    occurredAtMs: receiptClock,
    errorCode: z
      .string()
      .max(64)
      .refine((value) => workspaceSyncErrorCode(value) === value)
      .optional(),
  })
  .strict();
const {
  configure: configureWorkspaceSyncUploadTelemetry,
  acceptAttempt,
  settleAttempt,
  readLedger,
  publishReceipts: publishWorkspaceSyncUploadTelemetry,
  purgeReceipts: purgeWorkspaceSyncUploadTelemetry,
} = workspaceSyncReceiptLedger({
  prefix: WORKSPACE_SYNC_UPLOAD_RECEIPT_PREFIX,
  format: 'workspace-sync-upload',
  schemaVersion: 2,
  terminalSchema,
  eventName: 'workspace_sync_stage',
  referenceKind: 'workspace_sync_upload',
  properties: (terminal, times): WorkspaceSyncUploadStageProperties => ({
    feature_area: 'workspace',
    sync_operation: 'upload',
    sync_stage: terminal?.outcome ?? 'accepted',
    ...times,
    ...(terminal?.errorCode ? { error_code: terminal.errorCode } : {}),
  }),
});
export {
  configureWorkspaceSyncUploadTelemetry,
  publishWorkspaceSyncUploadTelemetry,
  purgeWorkspaceSyncUploadTelemetry,
};

export function acceptWorkspaceSyncUploadTelemetry(
  db: Database.Database,
  input: {
    job: WorkspaceSyncQueueJob;
    ownerAccountId: string;
    nowMs: number;
    retry: boolean;
    parentOperationId?: string | null;
  }
): void {
  try {
    acceptAttempt(db, input.job, input.nowMs, {
      ownerAccountId: input.ownerAccountId,
      operationId: input.job.acceptedOperationId,
      parentOperationId: input.parentOperationId ?? null,
      startedAtMs: input.job.acceptedOperationStartedAt,
      allowRetry: input.retry,
    });
  } catch {}
}

export function readWorkspaceSyncUploadTelemetryOperation(
  db: Database.Database,
  job: WorkspaceSyncQueueJob
): string | null {
  try {
    const stored = readLedger(db, WORKSPACE_SYNC_UPLOAD_RECEIPT_PREFIX + job.id);
    if (!stored || stored.value.jobCreatedAtMs !== job.createdAt) return null;
    const attempt = stored.value.attempts.at(-1);
    return attempt &&
      !attempt.terminal &&
      attempt.operationId === job.acceptedOperationId &&
      attempt.startedAtMs === job.acceptedOperationStartedAt
      ? attempt.operationId
      : null;
  } catch {
    return null;
  }
}

export function settleWorkspaceSyncUploadTelemetry(
  db: Database.Database,
  input: {
    job: WorkspaceSyncQueueJob;
    operationId: string | null;
    outcome: 'uploaded' | 'unchanged' | 'failed';
    nowMs: number;
    errorCode?: string;
  }
): void {
  try {
    settleAttempt(db, input.job, (attempt) => {
      if (
        attempt.operationId !== input.operationId ||
        attempt.operationId !== input.job.acceptedOperationId ||
        attempt.startedAtMs !== input.job.acceptedOperationStartedAt
      )
        return null;
      return {
        eventId: randomUUID(),
        outcome: input.outcome,
        occurredAtMs: input.nowMs,
        ...(input.outcome === 'failed'
          ? { errorCode: workspaceSyncErrorCode(input.errorCode) }
          : {}),
      };
    });
  } catch {}
}
