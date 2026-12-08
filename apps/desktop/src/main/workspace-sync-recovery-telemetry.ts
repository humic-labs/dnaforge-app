import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type Database from 'better-sqlite3';
import type { CommittedOptionalAnalyticsReceipt } from './analytics-outbox';
import type { WorkspaceSyncQueueJob } from './workspace-sync-queue';
import type { WorkspaceSyncRecoveryCandidateIntent } from './workspace-sync-recovery-candidate';
import {
  receiptClock,
  workspaceSyncReceiptLedger,
  type WorkspaceSyncReceiptTimes,
} from './workspace-sync-receipt-ledger';

export const WORKSPACE_SYNC_RECOVERY_RECEIPT_PREFIX =
  '_cloud_backup_recovery_telemetry_receipt_v1:';

export type WorkspaceSyncRecoveryStageProperties = WorkspaceSyncReceiptTimes & {
  feature_area: 'workspace';
  recovery_stage: 'accepted' | 'retained';
};

export type WorkspaceSyncRecoveryTelemetryEvent =
  CommittedOptionalAnalyticsReceipt<WorkspaceSyncRecoveryStageProperties>;

const terminalSchema = z
  .object({
    eventId: z.string().uuid(),
    outcome: z.literal('retained'),
    occurredAtMs: receiptClock,
  })
  .strict();
const {
  configure: configureWorkspaceSyncRecoveryTelemetry,
  acceptAttempt,
  settleAttempt,
  publishReceipts: publishWorkspaceSyncRecoveryTelemetry,
  purgeReceipts: purgeWorkspaceSyncRecoveryTelemetry,
} = workspaceSyncReceiptLedger({
  prefix: WORKSPACE_SYNC_RECOVERY_RECEIPT_PREFIX,
  format: 'workspace-sync-recovery',
  schemaVersion: 1,
  terminalSchema,
  eventName: 'workspace_recovery_stage',
  referenceKind: 'workspace_sync_recovery',
  properties: (terminal, times): WorkspaceSyncRecoveryStageProperties => ({
    feature_area: 'workspace',
    recovery_stage: terminal?.outcome ?? 'accepted',
    ...times,
  }),
});
export {
  configureWorkspaceSyncRecoveryTelemetry,
  publishWorkspaceSyncRecoveryTelemetry,
  purgeWorkspaceSyncRecoveryTelemetry,
};

export function acceptWorkspaceSyncRecoveryTelemetry(
  db: Database.Database,
  input: {
    job: WorkspaceSyncQueueJob;
    intent: WorkspaceSyncRecoveryCandidateIntent;
    previousOperationId: string | null;
    nowMs: number;
  }
): void {
  try {
    if (
      input.intent.acceptedOperationId === input.previousOperationId ||
      input.intent.parentAcceptedOperationId !== input.previousOperationId
    )
      return;
    acceptAttempt(db, input.job, input.nowMs, {
      ownerAccountId: input.intent.ownerAccountId,
      operationId: input.intent.acceptedOperationId,
      parentOperationId: input.intent.parentAcceptedOperationId,
      startedAtMs: input.intent.createdAtMs,
      allowRetry: true,
    });
  } catch {}
}

export function settleWorkspaceSyncRecoveryTelemetry(
  db: Database.Database,
  input: { job: WorkspaceSyncQueueJob; intent: WorkspaceSyncRecoveryCandidateIntent }
): void {
  try {
    if (!db.inTransaction || !input.intent.receipt) return;
    const { acceptedOperationId, createdAtMs, retainedAtMs } = input.intent;
    const retainedAt = receiptClock.safeParse(retainedAtMs);
    if (!retainedAt.success) return;
    settleAttempt(db, input.job, (attempt, ownerAccountId) => {
      if (
        ownerAccountId !== input.intent.ownerAccountId ||
        attempt.operationId !== acceptedOperationId ||
        attempt.parentOperationId !== input.intent.parentAcceptedOperationId ||
        attempt.startedAtMs !== createdAtMs
      )
        return null;
      return {
        eventId: randomUUID(),
        outcome: 'retained',
        occurredAtMs: retainedAt.data,
      };
    });
  } catch {}
}
