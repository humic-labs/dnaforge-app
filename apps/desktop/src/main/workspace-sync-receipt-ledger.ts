import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { OptionalTelemetryOrigin } from '../shared/analytics-types';
import type { WorkspaceSyncQueueJob } from './workspace-sync-queue';
import type { AnalyticsOutboxEvent, CommittedOptionalAnalyticsReceipt } from './analytics-outbox';
import { openSqliteConnection } from './sqlite-connection';
import { assertCommittedDatabaseReadAllowed } from './workspace-sync-database-fence';

export interface WorkspaceSyncReceiptTelemetry<Event> {
  captureOrigin(): OptionalTelemetryOrigin | null;
  currentAccountId(): string | null;
  openCommittedDatabase?(db: Database.Database): Database.Database;
  publish(readCommitted: () => Event | null): boolean;
}

export const receiptClock = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const receiptOriginSchema = z
  .object({
    consentScope: z.string().uuid(),
    contextId: z.string().uuid(),
    processId: z.string().uuid(),
    classification: z.enum(['synthetic', 'private', 'unknown', 'eligible_release']),
  })
  .strict();

export function receiptKeys(db: Database.Database, prefix: string) {
  return z
    .array(z.object({ key: z.string() }))
    .parse(
      db
        .prepare('SELECT key FROM settings WHERE substr(key,1,?) = ? ORDER BY key')
        .all(prefix.length, prefix)
    );
}

export function purgeReceiptKeys(db: Database.Database, prefix: string): void {
  db.prepare('DELETE FROM settings WHERE substr(key,1,?) = ?').run(prefix.length, prefix);
}

export function encodedReceipt(db: Database.Database, key: string): string | null {
  const row = z
    .object({ value: z.string() })
    .safeParse(db.prepare('SELECT value FROM settings WHERE key = ?').get(key));
  return row.success ? row.data.value : null;
}

function openReceiptReader(
  db: Database.Database,
  adapter: Pick<WorkspaceSyncReceiptTelemetry<unknown>, 'openCommittedDatabase'>
): Database.Database {
  return db.name === ':memory:'
    ? db
    : (adapter.openCommittedDatabase?.(db) ??
        openSqliteConnection(db.name, { readonly: true, fileMustExist: true }));
}

export function readCommittedReceipt<T>(
  db: Database.Database,
  adapter: Pick<WorkspaceSyncReceiptTelemetry<unknown>, 'openCommittedDatabase'>,
  read: (reader: Database.Database) => T
): T {
  const reader = openReceiptReader(db, adapter);
  try {
    assertCommittedDatabaseReadAllowed(reader);
    return read(reader);
  } finally {
    if (reader !== db) reader.close();
  }
}

export type WorkspaceSyncReceiptTimes = {
  operation_id: string;
  parent_action_id?: string;
  origin_started_at_ms: number;
  occurred_at_ms: number;
};

export function workspaceSyncReceiptLedger<
  Terminal extends z.ZodType<{ eventId: string; occurredAtMs: number }>,
  Properties extends WorkspaceSyncReceiptTimes,
>(options: {
  prefix: string;
  format: string;
  schemaVersion: number;
  terminalSchema: Terminal;
  eventName: AnalyticsOutboxEvent['eventName'];
  referenceKind: AnalyticsOutboxEvent['referenceKind'];
  properties: (terminal: z.output<Terminal> | null, times: WorkspaceSyncReceiptTimes) => Properties;
}) {
  const { prefix, format, schemaVersion, terminalSchema } = options;
  type Adapter = WorkspaceSyncReceiptTelemetry<CommittedOptionalAnalyticsReceipt<Properties>>;
  let telemetry: Adapter | null = null;

  function configure(adapter: Adapter | null): void {
    telemetry = adapter;
  }

  const attemptSchema = z
    .object({
      operationId: z.string().uuid(),
      parentOperationId: z.string().uuid().nullable(),
      acceptedEventId: z.string().uuid(),
      origin: receiptOriginSchema,
      startedAtMs: receiptClock,
      terminal: terminalSchema.nullable(),
    })
    .strict();
  const ledgerSchema = z
    .object({
      format: z.literal(format),
      schemaVersion: z.literal(schemaVersion),
      jobId: z.string().min(1).max(128),
      jobCreatedAtMs: receiptClock,
      ownerAccountId: z.string().min(1).max(128),
      attempts: z.array(attemptSchema).min(1).max(256),
    })
    .strict()
    .superRefine((value, context) => {
      const ids = new Set<string>();
      for (const [index, attempt] of value.attempts.entries()) {
        const previous = value.attempts[index - 1];
        const invalid =
          attempt.startedAtMs < value.jobCreatedAtMs ||
          (attempt.terminal && attempt.terminal.occurredAtMs < attempt.startedAtMs) ||
          attempt.parentOperationId === attempt.operationId ||
          (previous !== undefined &&
            attempt.startedAtMs < (previous.terminal?.occurredAtMs ?? previous.startedAtMs));
        const ownIds = [
          attempt.operationId,
          attempt.acceptedEventId,
          ...(attempt.terminal ? [attempt.terminal.eventId] : []),
        ];
        if (invalid || ownIds.some((id) => ids.has(id)) || new Set(ownIds).size !== ownIds.length)
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Invalid native upload receipt lineage.',
          });
        for (const id of ownIds) ids.add(id);
      }
    });
  type Ledger = z.infer<typeof ledgerSchema>;
  type Attempt = Ledger['attempts'][number];

  function readLedger(
    db: Database.Database,
    key: string
  ): { value: Ledger; encoded: string } | null {
    const encoded = encodedReceipt(db, key);
    if (encoded === null) return null;
    try {
      const parsed = ledgerSchema.safeParse(JSON.parse(encoded));
      return parsed.success && key === prefix + parsed.data.jobId
        ? { value: parsed.data, encoded }
        : null;
    } catch {
      return null;
    }
  }

  function writeLedger(
    db: Database.Database,
    key: string,
    value: Ledger,
    previous: string | null,
    nowMs: number
  ): void {
    const encoded = JSON.stringify(ledgerSchema.parse(value));
    if (previous === null) {
      db.prepare(
        'INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO NOTHING'
      ).run(key, encoded, nowMs);
    } else {
      db.prepare('UPDATE settings SET value = ?, updated_at = ? WHERE key = ? AND value = ?').run(
        encoded,
        nowMs,
        key,
        previous
      );
    }
  }

  function acceptAttempt(
    db: Database.Database,
    job: WorkspaceSyncQueueJob,
    nowMs: number,
    input: {
      ownerAccountId: string;
      operationId: string | null;
      parentOperationId: string | null;
      startedAtMs: number | null;
      allowRetry: boolean;
    }
  ): void {
    if (!db.inTransaction || job.operation !== 'upload' || input.startedAtMs !== nowMs) return;
    const operation = z.string().uuid().safeParse(input.operationId);
    if (!operation.success || !receiptClock.safeParse(nowMs).success) return;
    db.transaction(() => {
      const key = prefix + job.id;
      const stored = readLedger(db, key);
      if (
        stored &&
        (stored.value.jobCreatedAtMs !== job.createdAt ||
          stored.value.ownerAccountId !== input.ownerAccountId ||
          !input.allowRetry ||
          stored.value.attempts.some((attempt) => attempt.operationId === input.operationId))
      )
        return;
      if (telemetry?.currentAccountId() !== input.ownerAccountId) return;
      const origin = receiptOriginSchema.safeParse(telemetry?.captureOrigin());
      if (!origin.success) return;
      const value: Ledger = {
        format,
        schemaVersion,
        jobId: job.id,
        jobCreatedAtMs: job.createdAt,
        ownerAccountId: input.ownerAccountId,
        attempts: [
          ...(stored?.value.attempts ?? []),
          {
            operationId: operation.data,
            parentOperationId: input.parentOperationId,
            acceptedEventId: randomUUID(),
            origin: origin.data,
            startedAtMs: nowMs,
            terminal: null,
          },
        ],
      };
      writeLedger(db, key, value, stored?.encoded ?? null, nowMs);
    })();
  }

  function settleAttempt(
    db: Database.Database,
    job: WorkspaceSyncQueueJob,
    finish: (attempt: Attempt, ownerAccountId: string) => z.output<Terminal> | null
  ): void {
    if (!db.inTransaction) return;
    db.transaction(() => {
      const key = prefix + job.id;
      const stored = readLedger(db, key);
      if (!stored || stored.value.jobCreatedAtMs !== job.createdAt) return;
      const attempt = stored.value.attempts.at(-1);
      if (!attempt || attempt.terminal) return;
      const terminal = finish(attempt, stored.value.ownerAccountId);
      if (!terminal) return;
      attempt.terminal = terminal;
      writeLedger(db, key, stored.value, stored.encoded, terminal.occurredAtMs);
    })();
  }

  function purgeReceipts(db: Database.Database): void {
    purgeReceiptKeys(db, prefix);
  }

  function buildEvent(
    attempt: Attempt,
    terminal: z.output<Terminal> | null
  ): CommittedOptionalAnalyticsReceipt<Properties> {
    const occurredAtMs = terminal?.occurredAtMs ?? attempt.startedAtMs;
    return {
      origin: attempt.origin,
      event: {
        eventId: terminal?.eventId ?? attempt.acceptedEventId,
        eventName: options.eventName,
        payloadSchemaVersion: 1,
        referenceKind: options.referenceKind,
        referenceId: attempt.operationId,
        createdAtMs: occurredAtMs,
        properties: options.properties(terminal, {
          operation_id: attempt.operationId,
          ...(attempt.parentOperationId ? { parent_action_id: attempt.parentOperationId } : {}),
          origin_started_at_ms: attempt.startedAtMs,
          occurred_at_ms: occurredAtMs,
        }),
      },
    };
  }

  function publishReceipts(db: Database.Database, jobId?: string): void {
    try {
      assertCommittedDatabaseReadAllowed(db);
      const adapter = telemetry;
      if (!adapter) return;

      const readStage = (key: string, operationId: string, stage: 'accepted' | 'terminal') => {
        const fileBacked = db.name !== ':memory:';
        const reader = openReceiptReader(db, adapter);
        try {
          assertCommittedDatabaseReadAllowed(reader);
          if (telemetry !== adapter) return null;
          const stored = readLedger(reader, key);
          if (!stored || adapter.currentAccountId() !== stored.value.ownerAccountId) return null;
          const attempt = stored.value.attempts.find((value) => value.operationId === operationId);
          if (!attempt) return null;
          if (stage === 'accepted') return buildEvent(attempt, null);
          return attempt.terminal ? buildEvent(attempt, attempt.terminal) : null;
        } finally {
          if (fileBacked) reader.close();
        }
      };

      const rows = jobId === undefined ? receiptKeys(db, prefix) : [{ key: prefix + jobId }];
      for (const { key } of rows) {
        try {
          const stored = readLedger(db, key);
          if (!stored || adapter.currentAccountId() !== stored.value.ownerAccountId) continue;
          for (const attempt of stored.value.attempts) {
            adapter.publish(() => readStage(key, attempt.operationId, 'accepted'));
            if (attempt.terminal)
              adapter.publish(() => readStage(key, attempt.operationId, 'terminal'));
          }
        } catch {}
      }
    } catch {}
  }

  return { configure, acceptAttempt, settleAttempt, readLedger, publishReceipts, purgeReceipts };
}
