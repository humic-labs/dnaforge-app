import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type Database from 'better-sqlite3';
import type { CommittedOptionalAnalyticsReceipt } from './analytics-outbox';
import type { WorkspaceSyncQueueJob } from './workspace-sync-queue';
import { workspaceSyncErrorCode } from './workspace-sync-observation';
import {
  receiptClock,
  receiptOriginSchema,
  workspaceSyncReceiptLedger,
  type WorkspaceSyncReceiptTelemetry,
} from './workspace-sync-receipt-ledger';

export const WORKSPACE_SYNC_UPLOAD_RECEIPT_PREFIX = '_cloud_backup_telemetry_receipt_v2:';

export type WorkspaceSyncUploadStageProperties = {
  feature_area: 'workspace';
  sync_operation: 'upload';
  sync_stage: 'accepted' | 'uploaded' | 'unchanged' | 'failed';
  operation_id: string;
  parent_action_id?: string;
  origin_started_at_ms: number;
  occurred_at_ms: number;
  error_code?: string;
};

export type WorkspaceSyncUploadTelemetryEvent =
  CommittedOptionalAnalyticsReceipt<WorkspaceSyncUploadStageProperties>;

type WorkspaceSyncUploadTelemetry =
  WorkspaceSyncReceiptTelemetry<WorkspaceSyncUploadTelemetryEvent>;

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
const { ledgerSchema, readLedger, writeLedger, publishReceipts } = workspaceSyncReceiptLedger(
  WORKSPACE_SYNC_UPLOAD_RECEIPT_PREFIX,
  'workspace-sync-upload',
  2,
  terminalSchema
);
type Ledger = z.infer<typeof ledgerSchema>;
let telemetry: WorkspaceSyncUploadTelemetry | null = null;

export function configureWorkspaceSyncUploadTelemetry(
  next: WorkspaceSyncUploadTelemetry | null
): void {
  telemetry = next;
}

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
    if (!db.inTransaction || input.job.operation !== 'upload') return;
    const identity = z.object({ id: z.string().uuid(), startedAt: receiptClock }).safeParse({
      id: input.job.acceptedOperationId,
      startedAt: input.job.acceptedOperationStartedAt,
    });
    if (!identity.success || identity.data.startedAt !== input.nowMs) return;
    db.transaction(() => {
      const key = WORKSPACE_SYNC_UPLOAD_RECEIPT_PREFIX + input.job.id;
      const stored = readLedger(db, key);
      if (
        stored &&
        (stored.value.jobCreatedAtMs !== input.job.createdAt ||
          stored.value.ownerAccountId !== input.ownerAccountId)
      )
        return;
      if (
        stored &&
        (!input.retry ||
          stored.value.attempts.some((attempt) => attempt.operationId === identity.data.id))
      )
        return;
      if (telemetry?.currentAccountId() !== input.ownerAccountId) return;
      const origin = receiptOriginSchema.safeParse(telemetry?.captureOrigin());
      if (!origin.success) return;
      const value: Ledger = {
        format: 'workspace-sync-upload',
        schemaVersion: 2,
        jobId: input.job.id,
        jobCreatedAtMs: input.job.createdAt,
        ownerAccountId: input.ownerAccountId,
        attempts: [
          ...(stored?.value.attempts ?? []),
          {
            operationId: identity.data.id,
            parentOperationId: input.parentOperationId ?? null,
            acceptedEventId: randomUUID(),
            origin: origin.data,
            startedAtMs: identity.data.startedAt,
            terminal: null,
          },
        ],
      };
      writeLedger(db, key, value, stored?.encoded ?? null, input.nowMs);
    })();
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
    if (!db.inTransaction) return;
    db.transaction(() => {
      const key = WORKSPACE_SYNC_UPLOAD_RECEIPT_PREFIX + input.job.id;
      const stored = readLedger(db, key);
      if (!stored || stored.value.jobCreatedAtMs !== input.job.createdAt) return;
      const attempt = stored.value.attempts.at(-1);
      if (
        !attempt ||
        attempt.terminal ||
        attempt.operationId !== input.operationId ||
        attempt.operationId !== input.job.acceptedOperationId ||
        attempt.startedAtMs !== input.job.acceptedOperationStartedAt
      )
        return;
      attempt.terminal = {
        eventId: randomUUID(),
        outcome: input.outcome,
        occurredAtMs: input.nowMs,
        ...(input.outcome === 'failed'
          ? { errorCode: workspaceSyncErrorCode(input.errorCode) }
          : {}),
      };
      writeLedger(db, key, stored.value, stored.encoded, input.nowMs);
    })();
  } catch {}
}

export function publishWorkspaceSyncUploadTelemetry(db: Database.Database, jobId?: string): void {
  publishReceipts<WorkspaceSyncUploadTelemetryEvent>(
    db,
    jobId,
    () => telemetry,
    (attempt, terminal) => {
      const eventId = terminal?.eventId ?? attempt.acceptedEventId;
      const occurredAtMs = terminal?.occurredAtMs ?? attempt.startedAtMs;
      return {
        origin: attempt.origin,
        event: {
          eventId,
          eventName: 'workspace_sync_stage',
          payloadSchemaVersion: 1,
          referenceKind: 'workspace_sync_upload',
          referenceId: attempt.operationId,
          createdAtMs: occurredAtMs,
          properties: {
            feature_area: 'workspace',
            sync_operation: 'upload',
            sync_stage: terminal?.outcome ?? 'accepted',
            operation_id: attempt.operationId,
            ...(attempt.parentOperationId ? { parent_action_id: attempt.parentOperationId } : {}),
            origin_started_at_ms: attempt.startedAtMs,
            occurred_at_ms: occurredAtMs,
            ...(terminal?.errorCode ? { error_code: terminal.errorCode } : {}),
          },
        },
      };
    }
  );
}

export function purgeWorkspaceSyncUploadTelemetry(db: Database.Database): void {
  db.prepare('DELETE FROM settings WHERE substr(key,1,?) = ?').run(
    WORKSPACE_SYNC_UPLOAD_RECEIPT_PREFIX.length,
    WORKSPACE_SYNC_UPLOAD_RECEIPT_PREFIX
  );
}
