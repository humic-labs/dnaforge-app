import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { OptionalTelemetryOrigin } from '../shared/analytics-types';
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

export function workspaceSyncReceiptLedger<
  Format extends string,
  Version extends number,
  Terminal extends z.ZodType<{ eventId: string; occurredAtMs: number }>,
>(prefix: string, format: Format, schemaVersion: Version, terminalSchema: Terminal) {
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

  function readLedger(
    db: Database.Database,
    key: string
  ): { value: Ledger; encoded: string } | null {
    const row = z
      .object({ value: z.string() })
      .safeParse(db.prepare('SELECT value FROM settings WHERE key = ?').get(key));
    if (!row.success) return null;
    try {
      const parsed = ledgerSchema.safeParse(JSON.parse(row.data.value));
      return parsed.success && key === prefix + parsed.data.jobId
        ? { value: parsed.data, encoded: row.data.value }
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

  function publishReceipts<Event>(
    db: Database.Database,
    jobId: string | undefined,
    currentAdapter: () => WorkspaceSyncReceiptTelemetry<Event> | null,
    buildEvent: (attempt: Ledger['attempts'][number], terminal: z.output<Terminal> | null) => Event
  ): void {
    try {
      assertCommittedDatabaseReadAllowed(db);
      const adapter = currentAdapter();
      if (!adapter) return;

      const readStage = (key: string, operationId: string, stage: 'accepted' | 'terminal') => {
        const fileBacked = db.name !== ':memory:';
        const reader = fileBacked
          ? (adapter.openCommittedDatabase?.(db) ??
            openSqliteConnection(db.name, { readonly: true, fileMustExist: true }))
          : db;
        try {
          assertCommittedDatabaseReadAllowed(reader);
          if (currentAdapter() !== adapter) return null;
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

      const rows = z
        .array(z.object({ key: z.string() }))
        .parse(
          jobId === undefined
            ? db
                .prepare('SELECT key FROM settings WHERE substr(key,1,?) = ? ORDER BY key')
                .all(prefix.length, prefix)
            : [{ key: prefix + jobId }]
        );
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

  return { ledgerSchema, readLedger, writeLedger, publishReceipts };
}
