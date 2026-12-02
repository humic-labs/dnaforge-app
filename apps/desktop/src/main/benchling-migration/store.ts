import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import Database from 'better-sqlite3';
import {
  readNativeSourceFolderMemberships,
  validateNativeSourceFolderMemberships,
} from './native-source-memberships';
import { projectionSourceHash } from './projection';
import { parseRegistryTableMappingDecision } from '../../shared/benchling-registry-table-review';
import {
  importDecisionKey,
  isPendingImportDecision,
  type ExistingPathFingerprint,
  type ImportDecision,
  type PendingImportDecision,
} from '../../shared/benchling-import-decision';
import type {
  ExternalZipEntryEvidence,
  ExternalZipSource,
  LinkedItemRecoveryState,
  LinkedItemRecoveryVersionConflictPolicy,
  LocalBenchlingExportArtifact,
  LocalBenchlingExportIntakeDescriptor,
  MigrationRun,
  ProjectionReceipt,
  RelationshipResolution,
  SourceObject,
  SourceSnapshot,
  SourceSnapshotPart,
  ValidationLinkedItemRecoveryEvidence,
  ValidationReport,
} from '../../shared/benchling-migration';
import {
  isLocalNativeFolderZipInventory,
  migrationRunSourceIdentityHash,
} from '../../shared/benchling-migration';
import { isSafeWorkspaceRelativePath } from '@waypoint/scientific-artifacts/shared/path-boundary';
import { isNeedsSequenceCompletion } from './benchling-source-version';
import { scientificSourceObjectSha256 } from './linked-item-recovery-decoder';
import { localBenchlingExportDescendantFolderId } from './local-export-hierarchy';
import {
  canTransitionMigrationRun,
  recoverMigrationRun,
  type MigrationRecoveryEvent,
} from './state-machine';
import { sourceObjectMaterializationView } from './source-object-materialization-view';
import { sourceObjectValidationView } from './source-object-validation-view';
import { assertValidationReportRendererPrivacySafe } from './validation-report-privacy';
import type {
  WorkspaceAppendHierarchyCapture,
  WorkspaceAppendHierarchyFolder,
  WorkspaceAppendHierarchyMembership,
} from './workspace-append-hierarchy-capture';
import {
  createBenchlingMigrationAttemptIdentity,
  createBenchlingMigrationTelemetryAcceptance,
  parseBenchlingMigrationTelemetryAcceptance,
  benchlingMigrationAttemptReceiptIdentity,
  projectBenchlingMigrationTerminal,
  terminalOutcomeForLinkedAttempt,
  terminalOutcomeForRun,
  terminalStageForLinkedAttempt,
  terminalStageForRunState,
  type BenchlingMigrationAttemptIdentity,
  type BenchlingMigrationAttemptTerminalReceipt,
  type BenchlingMigrationOperation,
  type BenchlingMigrationTelemetry,
  type BenchlingMigrationTelemetryAcceptance,
} from './telemetry';

export type {
  WorkspaceAppendHierarchyCapture,
  WorkspaceAppendHierarchyFolder,
  WorkspaceAppendHierarchyMembership,
} from './workspace-append-hierarchy-capture';

export const MIGRATION_DATA_DIR = '.dnaforge/migration';
export const MIGRATION_DATABASE_NAME = 'migration.sqlite';
const MIGRATION_SCHEMA_VERSION = 3;
const PROVIDER_TASK_PRIVACY_SCHEMA_VERSION = 2;
const PROVIDER_TASK_PRIVACY_MIGRATION_MARKER_KEY = 'provider_task_privacy_v2';
const PROVIDER_TASK_PRIVACY_MIGRATION_MARKER_VALUE = 'completed';
const PROVIDER_TASK_PRIVACY_BODY_TABLES = [
  { table: 'migration_run', scanQuery: 'SELECT body_json FROM migration_run ORDER BY rowid' },
  { table: 'snapshot_part', scanQuery: 'SELECT body_json FROM snapshot_part ORDER BY rowid' },
  { table: 'source_snapshot', scanQuery: 'SELECT body_json FROM source_snapshot ORDER BY rowid' },
  {
    table: 'relationship_resolution',
    scanQuery: 'SELECT body_json FROM relationship_resolution ORDER BY rowid',
  },
  {
    table: 'projection_receipt',
    scanQuery: 'SELECT body_json FROM projection_receipt ORDER BY rowid',
  },
  {
    table: 'validation_report',
    scanQuery: 'SELECT body_json FROM validation_report ORDER BY rowid',
  },
] as const;
const SHA256_REF = /^sha256:[a-f0-9]{64}$/u;
const LEGACY_PROVIDER_TASK_RECEIPT = /^task:/u;
const PROVIDER_TASK_RECEIPT = /^provider-task:[a-f0-9]{64}$/u;
const EMBEDDED_LEGACY_PROVIDER_TASK_RECEIPT =
  /(?:^|[^A-Za-z0-9._:-])task:[A-Za-z0-9][A-Za-z0-9._:-]{0,199}(?:$|[^A-Za-z0-9._:-])/u;
const EMBEDDED_PROVIDER_TASK_STATUS_PATH =
  /(?:^|["'\s])\/(?:1\/)?api\/(?:v[0-9]+\/)?(?:tasks|exports)\/[A-Za-z0-9]/u;
const EMBEDDED_PROVIDER_TASK_PRIVATE_FIELD =
  /(?:^|[{"\\])(?:providerTaskId|statusPath)(?:"|\\")?\s*:/u;

type SourceSnapshotMetadata = Omit<SourceSnapshot, 'parts'>;

type ImmutableJsonSqliteRow = {
  id: string;
  run_id: string;
  body_json: string;
};

type LinkedItemRecoveryAttemptSqliteRow = {
  id: string;
  run_id: string;
  state: string;
  updated_at: string;
  body_json: string;
};

type LinkedItemRecoveryArtifactSqliteRow = {
  id: string;
  run_id: string;
  attempt_id: string;
  sha256: string;
  body_json: string;
};

type LinkedItemRecoveryCaptureSqliteRow = {
  id: string;
  run_id: string;
  attempt_id: string;
  artifact_id: string;
  source_object_id: string;
  snapshot_part_id: string;
  body_json: string;
};

type WorkspaceAppendHierarchyCaptureSqliteRow = {
  id: string;
  run_id: string;
  attempt_id: string;
  artifact_id: string;
  artifact_sha256: string;
  body_json: string;
};

type ProjectionReceiptSqliteRow = {
  id: string;
  run_id: string;
  source_object_id: string;
  destination_object_id: string;
  body_json: string;
};

type ProjectionReceiptRevisionSqliteRow = ProjectionReceiptSqliteRow & {
  supersedes_receipt_id: string;
};

export type LinkedItemRecoveryAttemptState = LinkedItemRecoveryState;

export type LinkedItemRecoverySafeFailure = Readonly<{
  code:
    | 'copy_failed'
    | 'source_unavailable'
    | 'unsafe_archive'
    | 'decode_failed'
    | 'target_mismatch'
    | 'projection_failed'
    | 'validation_failed'
    | 'internal';
  message: string;
  retryable: boolean;
  bestEffortFallbackSources?: readonly LinkedItemBestEffortFallbackSource[];
}>;

export type LinkedItemBestEffortFallbackSource = Readonly<{
  zipSha256: `sha256:${string}`;
  entryPaths: readonly string[];
}>;

export type LinkedItemRecoveryFileResult = Readonly<{
  fileIndex: number;
  outcome: 'accepted' | 'duplicate' | 'rejected';
  artifactId: string | null;
  failure: LinkedItemRecoverySafeFailure | null;
}>;

export type LinkedItemRecoveryAttemptMode = 'linked_item_recovery' | 'workspace_append';

export type LinkedItemRecoveryVersionConflict = Readonly<{
  sourceObjectId: string;
  stableId: string;
  name: string;
  expectedPriorScientificContentSha256: `sha256:${string}` | null;
}>;

export type LinkedItemRecoveryVersionConflictResolution =
  | Readonly<{ kind: 'none' }>
  | Readonly<{
      kind: 'awaiting_choice';
      firstConflict: LinkedItemRecoveryVersionConflict;
    }>
  | Readonly<{
      kind: 'resolved';
      policy: LinkedItemRecoveryVersionConflictPolicy;
      conflicts: readonly LinkedItemRecoveryVersionConflict[];
    }>;

export type LinkedItemRecoveryAttempt = Readonly<{
  schema: 'dnaforge.benchling.linked-item-recovery-attempt.v1';
  id: string;
  runId: string;
  mode: LinkedItemRecoveryAttemptMode;
  bestEffortFallback?: Readonly<{
    priorAttemptId: string;
    sources: readonly LinkedItemBestEffortFallbackSource[];
  }>;
  state: LinkedItemRecoveryAttemptState;
  resumeState: Exclude<LinkedItemRecoveryAttemptState, 'completed' | 'failed'> | null;
  recoveryPlan: ValidationLinkedItemRecoveryEvidence | null;
  intakeDescriptors: readonly LocalBenchlingExportIntakeDescriptor[];
  fileResults: readonly LinkedItemRecoveryFileResult[];
  artifactIds: readonly string[];
  sourceClaimsSha256?: string;
  selectedFileCount: number;
  processedFileCount: number;
  recoveredUniqueObjectCount: number;
  repairedRelationshipCount: number;
  retainedExistingObjectCount: number;
  retainedExistingObjects: readonly { stableId: string; name: string }[];
  corroboratedExistingObjectCount: number;
  pendingImportDecision: PendingImportDecision | null;
  pendingImportDecisionResumeState: 'parsing' | 'reconciling' | null;
  versionConflictResolution: LinkedItemRecoveryVersionConflictResolution;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  safeFailure: LinkedItemRecoverySafeFailure | null;
}>;

export type LinkedItemRecoveryArtifact =
  | Readonly<{
      schema: 'dnaforge.benchling.linked-item-recovery-artifact.v1';
      id: string;
      runId: string;
      attemptId: string;
      fileIndex: number;
      artifact: LocalBenchlingExportArtifact;
    }>
  | Readonly<{
      schema: 'dnaforge.benchling.linked-item-recovery-source.v2';
      id: string;
      runId: string;
      attemptId: string;
      fileIndex: number;
      externalZipSource: ExternalZipSource;
      externalZipEntries: readonly ExternalZipEntryEvidence[];
    }>;

export function linkedItemRecoveryArtifactSha256(
  artifact: LinkedItemRecoveryArtifact
): `sha256:${string}` {
  return artifact.schema === 'dnaforge.benchling.linked-item-recovery-source.v2'
    ? artifact.externalZipSource.zipSha256
    : artifact.artifact.sha256;
}

export function linkedItemRecoveryArtifactSizeBytes(artifact: LinkedItemRecoveryArtifact): number {
  return artifact.schema === 'dnaforge.benchling.linked-item-recovery-source.v2'
    ? artifact.externalZipSource.sizeBytes
    : artifact.artifact.sizeBytes;
}

export function linkedItemRecoveryArtifactDisplayName(
  artifact: LinkedItemRecoveryArtifact
): string {
  return artifact.schema === 'dnaforge.benchling.linked-item-recovery-source.v2'
    ? artifact.externalZipSource.displayName
    : artifact.artifact.logicalFilename;
}

export type LinkedItemRecoveryCapture = Readonly<{
  schema: 'dnaforge.benchling.linked-item-recovery-capture.v1';
  id: string;
  runId: string;
  attemptId: string;
  artifactId: string;
  sourceObjectId: string;
  sourceStableId: string;
  sourceScientificContentSha256: `sha256:${string}`;
  snapshotPartId: string;
  capturedAt: string;
  sourceFolderMemberships?: ReturnType<typeof readNativeSourceFolderMemberships>;
}>;

export type ProjectionReceiptHistoryEntry = Readonly<{
  receipt: ProjectionReceipt;
  supersedesReceiptId: string | null;
}>;

export type ProjectionReceiptRevisionInput = Readonly<{
  sourceSnapshot?: SourceObject;
  receipt: ProjectionReceipt;
  supersedesReceiptId: string;
}>;

export class RecoveredSourceObjectContentConflictError extends Error {
  constructor(
    readonly runId: string,
    readonly sourceObjectId: string,
    readonly existingScientificContentSha256: string,
    readonly candidateScientificContentSha256: string
  ) {
    super(
      `Recovered source object ${sourceObjectId} conflicts with the persisted scientific content.`
    );
    this.name = 'RecoveredSourceObjectContentConflictError';
  }
}

export type RecoveredSourceObjectVersionPolicy =
  | Readonly<{ kind: 'exact' }>
  | Readonly<{
      kind: 'replace_existing';
      expectedExistingScientificContentSha256: `sha256:${string}`;
    }>
  | Readonly<{
      kind: 'complete_needs_sequence';
      expectedExistingScientificContentSha256: `sha256:${string}`;
    }>;

function isNeedsSequenceReceiptCompletion(
  predecessor: ProjectionReceipt,
  candidate: ProjectionReceipt
): boolean {
  return (
    predecessor.projection === 'native' &&
    candidate.projection === 'native' &&
    predecessor.nativeRepresentation === 'dna_sequence_needs_sequence' &&
    candidate.nativeRepresentation === 'dna_sequence' &&
    projectionPackageDirectory(predecessor.destinationPath) ===
      projectionPackageDirectory(candidate.destinationPath)
  );
}

function projectionPackageDirectory(destinationPath: string): string {
  const forgeSegment = destinationPath.indexOf('/.forge/');
  return forgeSegment >= 0 ? destinationPath.slice(0, forgeSegment) : dirname(destinationPath);
}

export function migrationDataPath(workspacePath: string): string {
  return join(workspacePath, MIGRATION_DATA_DIR);
}

export function migrationDatabasePath(workspacePath: string): string {
  return join(migrationDataPath(workspacePath), MIGRATION_DATABASE_NAME);
}

export function openWorkspaceMigrationStore(
  workspacePath: string,
  telemetry: Pick<BenchlingMigrationTelemetry, 'captureOrigin'> | null = null
): MigrationStore {
  const dataPath = migrationDataPath(workspacePath);
  mkdirSync(dataPath, { recursive: true });
  const database = new Database(join(dataPath, MIGRATION_DATABASE_NAME));
  database.pragma('busy_timeout = 5000');
  database.pragma('journal_mode = WAL');
  database.pragma('synchronous = FULL');
  database.pragma('foreign_keys = ON');
  return new MigrationStore(database, true, {}, telemetry);
}

export function openWorkspaceMigrationStoreReadOnly(workspacePath: string): MigrationStore {
  const database = new Database(migrationDatabasePath(workspacePath), {
    readonly: true,
    fileMustExist: true,
  });
  database.pragma('busy_timeout = 5000');
  return new MigrationStore(database, true, {}, null, { readOnly: true });
}

export class MigrationStore {
  constructor(
    private readonly db: Database.Database,
    private readonly ownsDatabase = false,
    _instrumentation: Record<string, never> = {},
    private readonly telemetry: Pick<BenchlingMigrationTelemetry, 'captureOrigin'> | null = null,
    options: { readOnly?: boolean } = {}
  ) {
    if (!options.readOnly) {
      if (this.db.name !== ':memory:') this.db.pragma('synchronous = FULL');
      this.db.pragma('recursive_triggers = ON');
      if (this.db.pragma('recursive_triggers', { simple: true }) !== 1) {
        throw new Error('Benchling migration SQLite recursive triggers are required.');
      }
      this.initialize();
      this.migrateRecoveryCaptureOccurrences();
    }
  }

  private migrateRecoveryCaptureOccurrences(): void {
    const definition = this.db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='linked_item_recovery_capture'"
      )
      .get() as { sql: string };
    if (!/UNIQUE\s*\(\s*run_id\s*,\s*snapshot_part_id\s*\)/iu.test(definition.sql)) return;
    this.db.transaction(() => {
      this.db.exec(`
        CREATE TABLE linked_item_recovery_capture_action_scoped (
          id TEXT PRIMARY KEY, run_id TEXT NOT NULL, attempt_id TEXT NOT NULL,
          artifact_id TEXT NOT NULL, source_object_id TEXT NOT NULL,
          snapshot_part_id TEXT NOT NULL, body_json TEXT NOT NULL CHECK(json_valid(body_json)),
          FOREIGN KEY(run_id) REFERENCES migration_run(id),
          FOREIGN KEY(attempt_id) REFERENCES linked_item_recovery_attempt(id),
          FOREIGN KEY(artifact_id) REFERENCES linked_item_recovery_artifact(id),
          UNIQUE(run_id,attempt_id,artifact_id,source_object_id),
          UNIQUE(run_id,attempt_id,snapshot_part_id)
        );
        INSERT INTO linked_item_recovery_capture_action_scoped
          SELECT id,run_id,attempt_id,artifact_id,source_object_id,snapshot_part_id,body_json
          FROM linked_item_recovery_capture;
        DROP TABLE linked_item_recovery_capture;
        ALTER TABLE linked_item_recovery_capture_action_scoped RENAME TO linked_item_recovery_capture;
        CREATE INDEX idx_linked_item_recovery_capture_attempt ON linked_item_recovery_capture(run_id,attempt_id);
      `);
    })();
  }

  close(): void {
    if (this.ownsDatabase && this.db.open) this.db.close();
  }
  saveRun(run: MigrationRun): void {
    const existing = this.getRun();
    if (existing) {
      if (existing.id !== run.id) {
        throw new Error('A migration workspace may contain exactly one run.');
      }
      assertImmutableRunFields(existing, run);
      if (!canTransitionMigrationRun(existing, run.state, run.lastError)) {
        throw new Error(`Cannot persist illegal run transition ${existing.state} -> ${run.state}.`);
      }
    }
    assertExternalZipRunEvidence(run);
    assertProviderTaskPrivacySafe(run, 'migration run');
    const persist = () => {
      this.db
        .prepare(
          `INSERT INTO migration_run (singleton, id, state, body_json, updated_at)
           VALUES (1, ?, ?, ?, ?)
           ON CONFLICT(singleton) DO UPDATE SET
             state = excluded.state,
             body_json = excluded.body_json,
             updated_at = excluded.updated_at`
        )
        .run(run.id, run.state, JSON.stringify(run), run.updatedAt);
      this.updateInitialImportTelemetry(existing, run);
    };
    if (this.db.inTransaction) persist();
    else this.db.transaction(persist)();
  }

  private updateInitialImportTelemetry(existing: MigrationRun | null, run: MigrationRun): void {
    if (run.workspaceOrigin?.kind === 'adopted_existing') return;
    let attempt = this.getActiveMigrationTelemetryAttempt(run.id, 'initial_import');
    const terminalOutcome = terminalOutcomeForRun(run);
    if (!attempt && !terminalOutcome) {
      attempt = this.ensureMigrationTelemetryAttempt({
        runId: run.id,
        sourceAttemptReference: `initial_import:${run.attempt}`,
        operation: 'initial_import',
        startedAt: run.startedAt ?? run.createdAt,
        accepted: existing === null || run.attempt > existing.attempt,
      });
    }
    if (!terminalOutcome) return;
    if (!attempt) {
      const currentIdentity = this.getMigrationTelemetryAttemptBySourceReference(
        run.id,
        `initial_import:${run.attempt}`
      );
      if (!currentIdentity && existing) return;
      attempt =
        currentIdentity ??
        this.ensureMigrationTelemetryAttempt({
          runId: run.id,
          sourceAttemptReference: `initial_import:${run.attempt}`,
          operation: 'initial_import',
          startedAt: run.startedAt ?? run.createdAt,
          accepted: existing === null || run.attempt > existing.attempt,
        });
    }
    if (this.hasMigrationTelemetryTerminalReceipt(attempt.attemptId)) return;
    this.putMigrationTelemetryTerminalReceipt(
      projectBenchlingMigrationTerminal({
        identity: attempt,
        run,
        outcome: terminalOutcome,
        terminalStage: terminalStageForRunState(run.resumeState ?? existing?.state ?? run.state),
        terminalAt: run.updatedAt,
        report: this.getValidationReport(run.id),
      })
    );
  }

  ensureMigrationTelemetryAttempt(input: {
    runId: string;
    sourceAttemptReference: string;
    operation: BenchlingMigrationOperation;
    startedAt: string;
    accepted?: boolean;
  }): BenchlingMigrationAttemptIdentity {
    if (!this.db.inTransaction) {
      return this.db.transaction(() => this.ensureMigrationTelemetryAttempt(input))();
    }
    const existing = this.db
      .prepare(
        `SELECT body_json FROM migration_telemetry_attempt
          WHERE run_id = ? AND source_attempt_reference = ?`
      )
      .get(input.runId, input.sourceAttemptReference) as { body_json: string } | undefined;
    if (existing) return parseMigrationTelemetryAttempt(existing.body_json);
    const predecessor = this.db
      .prepare(
        `SELECT a.attempt_id, t.body_json AS terminal_json
           FROM migration_telemetry_attempt a
           LEFT JOIN migration_telemetry_terminal_receipt t ON t.attempt_id = a.attempt_id
          WHERE a.run_id = ? AND a.operation = ?
          ORDER BY a.attempt_sequence DESC LIMIT 1`
      )
      .get(input.runId, input.operation) as
      | { attempt_id: string; terminal_json: string | null }
      | undefined;
    const predecessorSucceeded =
      predecessor?.terminal_json !== null && predecessor?.terminal_json !== undefined
        ? parseMigrationTelemetryTerminalReceipt(predecessor.terminal_json).outcome === 'succeeded'
        : false;
    const sequenceRow = this.db
      .prepare(
        `SELECT COALESCE(MAX(attempt_sequence), 0) + 1 AS next_sequence
           FROM migration_telemetry_attempt WHERE run_id = ?`
      )
      .get(input.runId) as { next_sequence: number };
    const identity = createBenchlingMigrationAttemptIdentity({
      ...input,
      attemptSequence: sequenceRow.next_sequence,
    });
    this.db
      .prepare(
        `INSERT INTO migration_telemetry_attempt
           (attempt_id, terminal_event_id, run_id, source_attempt_reference,
            attempt_sequence, operation, started_at, body_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        identity.attemptId,
        identity.terminalEventId,
        identity.runId,
        identity.sourceAttemptReference,
        identity.attemptSequence,
        identity.operation,
        identity.startedAt,
        JSON.stringify(identity)
      );
    if (input.accepted !== false && this.telemetry) {
      const run = this.getRun();
      if (!run || run.id !== input.runId) {
        throw new Error('Accepted migration telemetry lost its owning run.');
      }
      const acceptance = createBenchlingMigrationTelemetryAcceptance({
        identity,
        run,
        origin: this.telemetry?.captureOrigin() ?? null,
        parentAttemptId: predecessor && !predecessorSucceeded ? predecessor.attempt_id : null,
      });
      this.db
        .prepare(
          `INSERT INTO migration_telemetry_acceptance (attempt_id, body_json)
           VALUES (?, ?)`
        )
        .run(identity.attemptId, JSON.stringify(acceptance));
    }
    return identity;
  }

  getMigrationTelemetryAcceptance(attemptId: string): BenchlingMigrationTelemetryAcceptance | null {
    if (this.db.inTransaction) return null;
    const row = this.db
      .prepare('SELECT body_json FROM migration_telemetry_acceptance WHERE attempt_id = ?')
      .get(attemptId) as { body_json: string } | undefined;
    if (!row) return null;
    const acceptance = parseBenchlingMigrationTelemetryAcceptance(row.body_json);
    if (acceptance.attemptId !== attemptId) {
      throw new Error('Migration telemetry acceptance identity changed.');
    }
    return acceptance;
  }

  listMigrationTelemetryAcceptances(runId: string): BenchlingMigrationTelemetryAcceptance[] {
    if (this.db.inTransaction) return [];
    const rows = this.db
      .prepare(
        `SELECT attempt_id FROM migration_telemetry_attempt
          WHERE run_id = ? ORDER BY attempt_sequence`
      )
      .all(runId) as Array<{ attempt_id: string }>;
    return rows.flatMap(({ attempt_id }) => {
      const acceptance = this.getMigrationTelemetryAcceptance(attempt_id);
      return acceptance ? [acceptance] : [];
    });
  }

  getActiveMigrationTelemetryAttempt(
    runId: string,
    operation?: BenchlingMigrationOperation
  ): BenchlingMigrationAttemptIdentity | null {
    const row = this.db
      .prepare(
        `SELECT a.body_json
           FROM migration_telemetry_attempt a
           LEFT JOIN migration_telemetry_terminal_receipt r ON r.attempt_id = a.attempt_id
          WHERE a.run_id = ? AND r.attempt_id IS NULL
            AND (? IS NULL OR a.operation = ?)
          ORDER BY a.attempt_sequence DESC
          LIMIT 1`
      )
      .get(runId, operation ?? null, operation ?? null) as { body_json: string } | undefined;
    return row ? parseMigrationTelemetryAttempt(row.body_json) : null;
  }

  private getMigrationTelemetryAttemptBySourceReference(
    runId: string,
    sourceAttemptReference: string
  ): BenchlingMigrationAttemptIdentity | null {
    const row = this.db
      .prepare(
        `SELECT body_json FROM migration_telemetry_attempt
          WHERE run_id = ? AND source_attempt_reference = ?`
      )
      .get(runId, sourceAttemptReference) as { body_json: string } | undefined;
    return row ? parseMigrationTelemetryAttempt(row.body_json) : null;
  }

  putMigrationTelemetryTerminalReceipt(receipt: BenchlingMigrationAttemptTerminalReceipt): void {
    const body = JSON.stringify(receipt);
    const existing = this.db
      .prepare('SELECT body_json FROM migration_telemetry_terminal_receipt WHERE attempt_id = ?')
      .get(receipt.identity.attemptId) as { body_json: string } | undefined;
    if (existing) {
      if (existing.body_json !== body) {
        throw new Error(`Migration telemetry terminal ${receipt.identity.attemptId} is immutable.`);
      }
      return;
    }
    const attemptRow = this.db
      .prepare('SELECT body_json FROM migration_telemetry_attempt WHERE attempt_id = ?')
      .get(receipt.identity.attemptId) as { body_json: string } | undefined;
    const attempt = attemptRow ? parseMigrationTelemetryAttempt(attemptRow.body_json) : null;
    if (
      !attempt ||
      JSON.stringify(benchlingMigrationAttemptReceiptIdentity(attempt)) !==
        JSON.stringify(receipt.identity)
    ) {
      throw new Error('Migration telemetry terminal does not match its durable attempt identity.');
    }
    this.db
      .prepare(
        `INSERT INTO migration_telemetry_terminal_receipt
           (attempt_id, run_id, terminal_event_id, terminal_at, body_json)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        receipt.identity.attemptId,
        attempt.runId,
        receipt.identity.terminalEventId,
        receipt.terminalAt,
        body
      );
  }

  private hasMigrationTelemetryTerminalReceipt(attemptId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          'SELECT 1 AS present FROM migration_telemetry_terminal_receipt WHERE attempt_id = ?'
        )
        .get(attemptId)
    );
  }

  listMigrationTelemetryTerminalReceipts(
    runId: string
  ): BenchlingMigrationAttemptTerminalReceipt[] {
    const rows = this.db
      .prepare(
        `SELECT body_json FROM migration_telemetry_terminal_receipt
          WHERE run_id = ? ORDER BY rowid`
      )
      .all(runId) as Array<{ body_json: string }>;
    return rows.map((row) => parseMigrationTelemetryTerminalReceipt(row.body_json));
  }

  getCommittedMigrationTelemetryTerminal(
    attemptId: string
  ): BenchlingMigrationAttemptTerminalReceipt | null {
    if (this.db.inTransaction) return null;
    const row = this.db
      .prepare('SELECT body_json FROM migration_telemetry_terminal_receipt WHERE attempt_id = ?')
      .get(attemptId) as { body_json: string } | undefined;
    if (!row) return null;
    const receipt = parseMigrationTelemetryTerminalReceipt(row.body_json);
    if (receipt.identity.attemptId !== attemptId) {
      throw new Error('Migration telemetry terminal identity changed.');
    }
    return receipt;
  }

  saveRuns(runs: readonly MigrationRun[]): void {
    this.db.transaction(() => {
      for (const run of runs) this.saveRun(run);
    })();
  }

  saveRunWithImportDecisions(run: MigrationRun, decisions: readonly ImportDecision[]): void {
    this.db.transaction(() => {
      this.saveRun(run);
      for (const decision of decisions) this.putImportDecision(run.id, run.id, decision);
    })();
  }

  recoverRun(expectedRun: MigrationRun, event: MigrationRecoveryEvent): MigrationRun {
    const recoveredRun = recoverMigrationRun(expectedRun, event);
    assertImmutableRunFields(expectedRun, recoveredRun);
    assertProviderTaskPrivacySafe(recoveredRun, 'migration run');
    const persist = () => {
      const restored = this.db
        .prepare(
          `UPDATE migration_run
             SET state = ?, body_json = ?, updated_at = ?
           WHERE singleton = 1 AND id = ? AND state = ? AND body_json = ?`
        )
        .run(
          recoveredRun.state,
          JSON.stringify(recoveredRun),
          recoveredRun.updatedAt,
          recoveredRun.id,
          expectedRun.state,
          JSON.stringify(expectedRun)
        );
      if (restored.changes !== 1) {
        throw new Error(`Migration recovery lost its ${expectedRun.state}-run compare-and-set.`);
      }
      if (
        event.type === 'retry_preserved_local_zip' &&
        recoveredRun.workspaceOrigin?.kind !== 'adopted_existing'
      ) {
        const sequenceRow = this.db
          .prepare(
            `SELECT COALESCE(MAX(attempt_sequence), 0) + 1 AS next_sequence
               FROM migration_telemetry_attempt WHERE run_id = ?`
          )
          .get(recoveredRun.id) as { next_sequence: number };
        this.ensureMigrationTelemetryAttempt({
          runId: recoveredRun.id,
          sourceAttemptReference: `initial_import:${recoveredRun.attempt}:retry:${sequenceRow.next_sequence}`,
          operation: 'initial_import',
          startedAt: recoveredRun.updatedAt,
          accepted: true,
        });
      }
    };
    if (this.db.inTransaction) persist();
    else this.db.transaction(persist)();
    return recoveredRun;
  }

  getRun(): MigrationRun | null {
    const row = this.db.prepare('SELECT body_json FROM migration_run WHERE singleton = 1').get() as
      | { body_json: string }
      | undefined;
    return row ? (JSON.parse(row.body_json) as MigrationRun) : null;
  }

  saveSourceSnapshot(snapshot: SourceSnapshot): void {
    assertValidSourceSnapshotMetadata(snapshot);
    const metadata = snapshotMetadata(snapshot);
    this.db.transaction(() => {
      const run = this.getRun();
      if (!run || run.id !== snapshot.runId) {
        throw new Error(`Source snapshot ${snapshot.id} is not bound to this migration run.`);
      }
      const sourceIdentityHash = migrationRunSourceIdentityHash(run);
      const firstAdoptedSource =
        run.baseline?.kind === 'adopted_workspace'
          ? this.listLinkedItemRecoveryArtifacts(run.id)[0]
          : undefined;
      const adoptedSourceHash = firstAdoptedSource
        ? linkedItemRecoveryArtifactSha256(firstAdoptedSource)
        : null;
      if ((sourceIdentityHash ?? adoptedSourceHash) !== snapshot.accountHash) {
        throw new Error(
          `Source snapshot ${snapshot.id} does not match the run's immutable source identity.`
        );
      }

      const existing = this.db
        .prepare('SELECT body_json FROM source_snapshot WHERE run_id = ?')
        .get(snapshot.runId) as { body_json: string } | undefined;
      const body = JSON.stringify(metadata);
      if (existing && existing.body_json !== body) {
        throw new Error(`Source snapshot metadata for run ${snapshot.runId} is immutable.`);
      }
      if (!existing) {
        this.db
          .prepare(
            `INSERT INTO source_snapshot (id, run_id, account_hash, created_at, body_json)
             VALUES (?, ?, ?, ?, ?)`
          )
          .run(snapshot.id, snapshot.runId, snapshot.accountHash, snapshot.createdAt, body);
      }
      for (const part of snapshot.parts) this.appendSnapshotPart(snapshot.runId, part);
    })();
  }

  initializeAdoptedSourceSnapshot(runId: string): void {
    if (this.getSourceSnapshot(runId)) return;
    const run = this.getRun();
    assertLinkedItemRecoveryRun(run, runId);
    if (run.baseline?.kind !== 'adopted_workspace') {
      throw new Error('Only an adopted workspace can start without an initial snapshot.');
    }
    const artifact = this.listLinkedItemRecoveryArtifacts(runId)[0];
    if (!artifact || artifact.schema !== 'dnaforge.benchling.linked-item-recovery-source.v2') {
      throw new Error('An adopted workspace snapshot requires an accepted external ZIP.');
    }
    this.saveSourceSnapshot({
      version: 1,
      id: `snapshot-${runId}`,
      runId,
      accountHash: artifact.externalZipSource.zipSha256,
      createdAt: artifact.externalZipSource.selectedAt,
      archiveManifestId: `external-source-${artifact.externalZipSource.sourceId}`,
      initialSourceObjectIds: [],
      expectedSourceObjectCount: 0,
      expectedAttachmentCount: 0,
      expectedMembershipCount: 0,
      parts: [],
    });
  }

  commitLocalSourceCapture(input: {
    sourceObjects: readonly SourceObject[];
    snapshot: SourceSnapshot;
    run: MigrationRun;
  }): void {
    this.db.transaction(() => {
      this.putSourceObjectsInCurrentTransaction(input.snapshot.runId, input.sourceObjects);
      this.saveSourceSnapshot(input.snapshot);
      this.saveRun(input.run);
    })();
  }

  getSourceSnapshot(runId: string): SourceSnapshot | null {
    const row = this.db
      .prepare('SELECT body_json FROM source_snapshot WHERE run_id = ?')
      .get(runId) as { body_json: string } | undefined;
    if (!row) return null;
    return {
      ...(JSON.parse(row.body_json) as SourceSnapshotMetadata),
      parts: this.listSnapshotParts(runId),
    };
  }

  appendSnapshotPart(runId: string, part: SourceSnapshotPart): void {
    assertValidSnapshotPart(part);
    const existing = this.getSnapshotPart(runId, part.id);
    if (!existing && part.supersedesPartId) {
      const superseded = this.getSnapshotPart(runId, part.supersedesPartId);
      if (!superseded) {
        throw new Error(
          `Snapshot part ${part.id} cannot supersede missing part ${part.supersedesPartId}.`
        );
      }
      if (superseded.kind !== part.kind) {
        throw new Error(
          `Snapshot part ${part.id} cannot supersede a different snapshot part kind.`
        );
      }
      if (
        (part.kind === 'targeted_read' || part.kind === 'supplemental_local_export') &&
        superseded.sourceObjectId !== part.sourceObjectId
      ) {
        throw new Error(
          `Object-scoped snapshot part ${part.id} cannot supersede a different source object.`
        );
      }
      if (Date.parse(part.capturedAt) <= Date.parse(superseded.capturedAt)) {
        throw new Error(
          `Snapshot part ${part.id} must be captured after ${part.supersedesPartId}.`
        );
      }
      const existingSuccessors = this.listSnapshotPartSuccessors(runId, part.supersedesPartId);
      if (existingSuccessors.length > 0) {
        throw new Error(
          `Snapshot part ${part.supersedesPartId} is already superseded by ${existingSuccessors[0].id}.`
        );
      }
    }
    this.appendImmutableJson('snapshot_part', part.id, runId, part);
  }

  listSnapshotParts(runId: string): SourceSnapshotPart[] {
    return this.listJson<SourceSnapshotPart>('snapshot_part', runId);
  }

  getSnapshotPart(runId: string, partId: string): SourceSnapshotPart | null {
    const row = this.db
      .prepare(
        `SELECT id, run_id, body_json
         FROM snapshot_part
         WHERE id = ?`
      )
      .get(partId) as ImmutableJsonSqliteRow | undefined;
    if (!row) return null;
    return this.parseCorrelatedSnapshotPartRow(row, runId);
  }

  private listSnapshotPartSuccessors(
    runId: string,
    supersededPartId: string
  ): SourceSnapshotPart[] {
    const rows = this.db
      .prepare(
        `SELECT id, run_id, body_json
         FROM snapshot_part
         WHERE run_id = ?
           AND json_type(body_json, '$.supersedesPartId') = 'text'
           AND json_extract(body_json, '$.supersedesPartId') = ?
         ORDER BY rowid
         LIMIT 2`
      )
      .all(runId, supersededPartId) as ImmutableJsonSqliteRow[];
    return rows.map((row) => {
      const successor = this.parseCorrelatedSnapshotPartRow(row, runId);
      if (successor.supersedesPartId !== supersededPartId) {
        throw new Error(`Snapshot part ${successor.id} has invalid supersession correlation.`);
      }
      return successor;
    });
  }

  putSourceObject(runId: string, object: SourceObject): void {
    const existing = this.db
      .prepare('SELECT body_json FROM source_object WHERE run_id = ? AND source_object_id = ?')
      .get(runId, object.id) as { body_json: string } | undefined;
    if (existing && existing.body_json === JSON.stringify(object)) return;
    this.db
      .prepare(
        `INSERT INTO source_object (run_id, source_object_id, body_json)
         VALUES (?, ?, ?)
         ON CONFLICT(run_id, source_object_id) DO UPDATE SET body_json = excluded.body_json`
      )
      .run(runId, object.id, JSON.stringify(object));
  }

  putSourceObjects(runId: string, objects: readonly SourceObject[]): void {
    this.db.transaction(() => {
      this.putSourceObjectsInCurrentTransaction(runId, objects);
    })();
  }

  private putSourceObjectsInCurrentTransaction(
    runId: string,
    objects: readonly SourceObject[]
  ): void {
    const existingRows = this.db
      .prepare('SELECT source_object_id, body_json FROM source_object WHERE run_id = ?')
      .all(runId) as Array<{ source_object_id: string; body_json: string }>;
    const existingById = new Map(
      existingRows.map((row) => [row.source_object_id, row.body_json] as const)
    );
    const upsert = this.db.prepare(
      `INSERT INTO source_object (run_id, source_object_id, body_json)
       VALUES (?, ?, ?)
       ON CONFLICT(run_id, source_object_id) DO UPDATE SET body_json = excluded.body_json`
    );
    for (const object of objects) {
      const body = JSON.stringify(object);
      if (existingById.get(object.id) === body) continue;
      upsert.run(runId, object.id, body);
      existingById.set(object.id, body);
    }
  }

  listSourceObjects(runId: string): SourceObject[] {
    return this.listJson<SourceObject>('source_object', runId);
  }

  getSourceObject(runId: string, sourceObjectId: string): SourceObject | null {
    const row = this.db
      .prepare('SELECT body_json FROM source_object WHERE run_id = ? AND source_object_id = ?')
      .get(runId, sourceObjectId) as { body_json: string } | undefined;
    return row ? (JSON.parse(row.body_json) as SourceObject) : null;
  }

  async listSourceObjectsCooperatively(
    runId: string,
    options: Readonly<{
      batchSize?: number;
      yieldToEventLoop?: () => Promise<void>;
    }> = {}
  ): Promise<SourceObject[]> {
    return this.listSourceObjectsCooperativelyMapped(
      runId,
      (sourceObject) => sourceObject,
      options
    );
  }

  async listSourceObjectValidationViewsCooperatively(
    runId: string,
    options: Readonly<{
      batchSize?: number;
      yieldToEventLoop?: () => Promise<void>;
    }> = {}
  ): Promise<SourceObject[]> {
    return this.listSourceObjectsCooperativelyMapped(runId, sourceObjectValidationView, options);
  }

  async listSourceObjectMaterializationViewsCooperatively(
    runId: string,
    options: Readonly<{
      batchSize?: number;
      yieldToEventLoop?: () => Promise<void>;
      retainContentForSourceObjectIds?: ReadonlySet<string>;
    }> = {}
  ): Promise<SourceObject[]> {
    return this.listSourceObjectsCooperativelyMapped(
      runId,
      (source) =>
        options.retainContentForSourceObjectIds?.has(source.id)
          ? source
          : sourceObjectMaterializationView(source),
      options
    );
  }

  private async listSourceObjectsCooperativelyMapped<T>(
    runId: string,
    map: (sourceObject: SourceObject) => T,
    options: Readonly<{
      batchSize?: number;
      yieldToEventLoop?: () => Promise<void>;
    }>
  ): Promise<T[]> {
    const batchSize = options.batchSize ?? 128;
    if (!Number.isSafeInteger(batchSize) || batchSize <= 0) {
      throw new Error('Source-object read batch size must be a positive safe integer.');
    }
    const yieldToEventLoop =
      options.yieldToEventLoop ??
      (() => new Promise<void>((resolvePromise) => setImmediate(resolvePromise)));
    const selectBatch = this.db.prepare(
      `SELECT rowid AS source_rowid, source_object_id, body_json
       FROM source_object
       WHERE run_id = ? AND source_object_id > ?
       ORDER BY source_object_id
       LIMIT ?`
    );
    const objects: Array<{ sourceRowId: number; value: T }> = [];
    let lastSourceObjectId = '';
    for (;;) {
      const rows = selectBatch.all(runId, lastSourceObjectId, batchSize) as Array<{
        source_rowid: number;
        source_object_id: string;
        body_json: string;
      }>;
      if (rows.length === 0) break;
      for (const row of rows) {
        objects.push({
          sourceRowId: row.source_rowid,
          value: map(JSON.parse(row.body_json) as SourceObject),
        });
        lastSourceObjectId = row.source_object_id;
      }
      if (rows.length < batchSize) break;
      await yieldToEventLoop();
    }
    return objects
      .sort((left, right) => left.sourceRowId - right.sourceRowId)
      .map(({ value }) => value);
  }

  putRecoveredSourceObjectExact(
    runId: string,
    sourceObject: SourceObject
  ): 'inserted' | 'unchanged' {
    const result = this.putRecoveredSourceObjectForSupplementalImport(runId, sourceObject, {
      kind: 'exact',
    });
    if (result === 'completed_needs_sequence' || result === 'replaced_existing') {
      throw new Error('Exact recovered-source persistence changed an existing source object.');
    }
    return result;
  }

  putRecoveredSourceObjectForSupplementalImport(
    runId: string,
    sourceObject: SourceObject,
    policy: RecoveredSourceObjectVersionPolicy
  ): 'inserted' | 'unchanged' | 'completed_needs_sequence' | 'replaced_existing' {
    assertValidRecoveredSourceObject(sourceObject);
    const run = this.getRun();
    assertLinkedItemRecoveryRun(run, runId);
    const candidateHash = scientificSourceObjectSha256(sourceObject);
    const existing = this.db
      .prepare('SELECT body_json FROM source_object WHERE run_id = ? AND source_object_id = ?')
      .get(runId, sourceObject.id) as { body_json: string } | undefined;
    if (existing) {
      const existingObject = JSON.parse(existing.body_json) as SourceObject;
      assertValidRecoveredSourceObject(existingObject);
      const existingHash = scientificSourceObjectSha256(existingObject);
      if (existingHash === candidateHash) return 'unchanged';
      if (
        policy.kind === 'complete_needs_sequence' &&
        existingHash === policy.expectedExistingScientificContentSha256 &&
        isNeedsSequenceCompletion(existingObject, sourceObject)
      ) {
        this.db
          .prepare(
            `UPDATE source_object
             SET body_json = ?
             WHERE run_id = ? AND source_object_id = ?`
          )
          .run(JSON.stringify(sourceObject), runId, sourceObject.id);
        return 'completed_needs_sequence';
      }
      if (
        policy.kind === 'replace_existing' &&
        existingHash === policy.expectedExistingScientificContentSha256
      ) {
        this.db
          .prepare(
            `UPDATE source_object
             SET body_json = ?
             WHERE run_id = ? AND source_object_id = ?`
          )
          .run(JSON.stringify(sourceObject), runId, sourceObject.id);
        return 'replaced_existing';
      }
      throw new RecoveredSourceObjectContentConflictError(
        runId,
        sourceObject.id,
        existingHash,
        candidateHash
      );
    }
    this.db
      .prepare(
        `INSERT INTO source_object (run_id, source_object_id, body_json)
         VALUES (?, ?, ?)`
      )
      .run(runId, sourceObject.id, JSON.stringify(sourceObject));
    return 'inserted';
  }

  getPersistedScientificContentSha256(
    runId: string,
    sourceObjectId: string
  ): `sha256:${string}` | null {
    const existing = this.db
      .prepare('SELECT body_json FROM source_object WHERE run_id = ? AND source_object_id = ?')
      .get(runId, sourceObjectId) as { body_json: string } | undefined;
    if (!existing) return null;
    const sourceObject = JSON.parse(existing.body_json) as SourceObject;
    return scientificSourceObjectSha256(sourceObject);
  }

  putImportDecision(runId: string, actionId: string, decision: ImportDecision): void {
    assertValidImportDecision(decision);
    const run = this.getRun();
    if (!run || run.id !== runId) {
      throw new Error(`Import decision action ${actionId} has no matching migration run.`);
    }
    if (!stableNonemptyString(actionId)) {
      throw new Error('Import decision action ID is invalid.');
    }
    const decisionKey = importDecisionKey(decision);
    const existing = this.db
      .prepare(
        `SELECT body_json
           FROM import_decision
          WHERE run_id = ? AND action_id = ? AND decision_key = ?`
      )
      .get(runId, actionId, decisionKey) as { body_json: string } | undefined;
    const bodyJson = JSON.stringify(
      decision.kind === 'registry_table_mapping'
        ? parseRegistryTableMappingDecision(decision)
        : decision
    );
    if (existing) {
      if (existing.body_json !== bodyJson) {
        throw new Error(`Import decision ${decisionKey} changed its persisted answer.`);
      }
      return;
    }
    this.db
      .prepare(
        `INSERT INTO import_decision
           (run_id, action_id, decision_key, kind, body_json)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(runId, actionId, decisionKey, decision.kind, bodyJson);
  }

  listImportDecisions(runId: string, actionId: string): ImportDecision[] {
    const rows = this.db
      .prepare(
        `SELECT body_json
           FROM import_decision
          WHERE run_id = ? AND action_id = ?
          ORDER BY CASE kind
                     WHEN 'provider_version_conflict' THEN 0
                     WHEN 'unbound_exact_match' THEN 1
                     WHEN 'structural_path_conflict' THEN 2
                     ELSE 3
                   END,
                   decision_key`
      )
      .all(runId, actionId) as Array<{ body_json: string }>;
    return rows.map((row) => parseImportDecision(row.body_json));
  }

  putLinkedItemRecoveryAttempt(candidate: LinkedItemRecoveryAttempt): void {
    if (!this.db.inTransaction) {
      this.db.transaction((value: LinkedItemRecoveryAttempt) => {
        this.putLinkedItemRecoveryAttempt(value);
      })(candidate);
      return;
    }
    const attempt = withLinkedItemRecoveryAttemptDefaults(candidate);
    assertValidLinkedItemRecoveryAttempt(attempt);
    const run = this.getRun();
    assertLinkedItemRecoveryRun(run, attempt.runId);
    const existing = this.getLinkedItemRecoveryAttempt(attempt.runId, attempt.id);
    if (existing) assertLinkedItemRecoveryAttemptUpdate(existing, attempt);
    else if (attempt.state !== 'copying') {
      throw new Error(`Linked-item recovery attempt ${attempt.id} must start while copying.`);
    }
    for (const artifactId of attempt.artifactIds) {
      const artifact = this.getLinkedItemRecoveryArtifact(attempt.runId, artifactId);
      if (!artifact) {
        throw new Error(
          `Linked-item recovery attempt ${attempt.id} references a missing artifact ${artifactId}.`
        );
      }
    }
    this.db
      .prepare(
        `INSERT INTO linked_item_recovery_attempt
           (id, run_id, state, updated_at, body_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           state = excluded.state,
           updated_at = excluded.updated_at,
           body_json = excluded.body_json`
      )
      .run(attempt.id, attempt.runId, attempt.state, attempt.updatedAt, JSON.stringify(attempt));
    const telemetryAttempt = this.ensureMigrationTelemetryAttempt({
      runId: attempt.runId,
      sourceAttemptReference: attempt.id,
      operation: attempt.mode,
      startedAt: attempt.createdAt,
      accepted: existing === null,
    });
    const telemetryOutcome = terminalOutcomeForLinkedAttempt(attempt);
    if (telemetryOutcome) {
      const runAfterAttempt = this.getRun();
      if (!runAfterAttempt || runAfterAttempt.id !== attempt.runId) {
        throw new Error('Linked-item telemetry attempt lost its migration run.');
      }
      if (this.hasMigrationTelemetryTerminalReceipt(telemetryAttempt.attemptId)) return;
      this.putMigrationTelemetryTerminalReceipt(
        projectBenchlingMigrationTerminal({
          identity: telemetryAttempt,
          run: runAfterAttempt,
          outcome: telemetryOutcome,
          terminalStage: terminalStageForLinkedAttempt(
            attempt.state === 'failed' ? attempt.resumeState : attempt.state
          ),
          terminalAt: attempt.completedAt ?? attempt.updatedAt,
          report: this.getValidationReport(attempt.runId),
          linkedAttempt: attempt,
        })
      );
    }
  }

  putLinkedItemRecoveryAttemptWithImportDecisions(
    attempt: LinkedItemRecoveryAttempt,
    decisions: readonly ImportDecision[]
  ): void {
    this.db.transaction(() => {
      this.putLinkedItemRecoveryAttempt(attempt);
      for (const decision of decisions) this.putImportDecision(attempt.runId, attempt.id, decision);
    })();
  }

  commitLinkedItemRecoveryCompletion(input: {
    attempt: LinkedItemRecoveryAttempt;
    report: ValidationReport;
    run: MigrationRun;
  }): void {
    const { attempt, report, run } = input;
    const progress = run.linkedItemRecovery;
    if (
      attempt.state !== 'completed' ||
      !report.passed ||
      report.runId !== attempt.runId ||
      run.id !== attempt.runId ||
      (run.state !== 'ready_to_unlock' && run.state !== 'unlocked') ||
      !progress ||
      progress.attemptId !== attempt.id ||
      progress.state !== 'completed' ||
      progress.selectedFileCount !== attempt.selectedFileCount ||
      progress.processedFileCount !== attempt.processedFileCount ||
      progress.recoveredUniqueObjectCount !== attempt.recoveredUniqueObjectCount ||
      progress.repairedRelationshipCount !== attempt.repairedRelationshipCount ||
      progress.retainedExistingObjectCount !== attempt.retainedExistingObjectCount ||
      progress.corroboratedExistingObjectCount !== attempt.corroboratedExistingObjectCount ||
      progress.updatedAt !== attempt.updatedAt ||
      run.updatedAt !== attempt.updatedAt ||
      report.generatedAt !== attempt.completedAt
    ) {
      throw new Error('Linked-item recovery completion is inconsistent.');
    }
    this.db.transaction(() => {
      this.writeValidationReport(report);
      this.putLinkedItemRecoveryAttempt(attempt);
      this.saveRun(run);
    })();
  }

  getLinkedItemRecoveryAttempt(runId: string, attemptId: string): LinkedItemRecoveryAttempt | null {
    const row = this.db
      .prepare(
        `SELECT id, run_id, state, updated_at, body_json
         FROM linked_item_recovery_attempt
         WHERE run_id = ? AND id = ?`
      )
      .get(runId, attemptId) as LinkedItemRecoveryAttemptSqliteRow | undefined;
    return row ? parseLinkedItemRecoveryAttemptRow(row) : null;
  }

  listLinkedItemRecoveryAttempts(runId: string): LinkedItemRecoveryAttempt[] {
    const rows = this.db
      .prepare(
        `SELECT id, run_id, state, updated_at, body_json
         FROM linked_item_recovery_attempt
         WHERE run_id = ?
         ORDER BY rowid`
      )
      .all(runId) as LinkedItemRecoveryAttemptSqliteRow[];
    return rows.map(parseLinkedItemRecoveryAttemptRow);
  }

  getActiveLinkedItemRecoveryAttempt(runId: string): LinkedItemRecoveryAttempt | null {
    const rows = this.db
      .prepare(
        `SELECT id, run_id, state, updated_at, body_json
         FROM linked_item_recovery_attempt
         WHERE run_id = ?
           AND state IN (
             'copying',
             'parsing',
             'awaiting_conflict_resolution',
             'reconciling',
             'validating'
           )
         ORDER BY rowid`
      )
      .all(runId) as LinkedItemRecoveryAttemptSqliteRow[];
    if (rows.length > 1) {
      throw new Error(`Migration ${runId} has more than one active linked-item recovery attempt.`);
    }
    return rows[0] ? parseLinkedItemRecoveryAttemptRow(rows[0]) : null;
  }

  appendLinkedItemRecoveryArtifact(artifact: LinkedItemRecoveryArtifact): void {
    assertValidLinkedItemRecoveryArtifact(artifact);
    const run = this.getRun();
    assertLinkedItemRecoveryRun(run, artifact.runId);
    const attempt = this.getLinkedItemRecoveryAttempt(artifact.runId, artifact.attemptId);
    if (!attempt) {
      throw new Error(
        `Linked-item recovery artifact ${artifact.id} has no persisted attempt ${artifact.attemptId}.`
      );
    }
    if (attempt.state === 'completed') {
      throw new Error(`Completed linked-item recovery attempt ${attempt.id} is immutable.`);
    }
    const body = JSON.stringify(artifact);
    const existing = this.db
      .prepare('SELECT body_json FROM linked_item_recovery_artifact WHERE id = ?')
      .get(artifact.id) as { body_json: string } | undefined;
    if (existing) {
      if (existing.body_json === body) return;
      throw new Error(`Linked-item recovery artifact ${artifact.id} is immutable.`);
    }
    this.db
      .prepare(
        `INSERT INTO linked_item_recovery_artifact
           (id, run_id, attempt_id, sha256, body_json)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(
        artifact.id,
        artifact.runId,
        artifact.attemptId,
        linkedItemRecoveryArtifactSha256(artifact),
        body
      );
  }

  getLinkedItemRecoveryArtifact(
    runId: string,
    artifactId: string
  ): LinkedItemRecoveryArtifact | null {
    const row = this.db
      .prepare(
        `SELECT id, run_id, attempt_id, sha256, body_json
         FROM linked_item_recovery_artifact
         WHERE run_id = ? AND id = ?`
      )
      .get(runId, artifactId) as LinkedItemRecoveryArtifactSqliteRow | undefined;
    return row ? parseLinkedItemRecoveryArtifactRow(row) : null;
  }

  getLinkedItemRecoveryArtifactBySha256(
    runId: string,
    sha256: `sha256:${string}`
  ): LinkedItemRecoveryArtifact | null {
    if (!SHA256_REF.test(sha256)) {
      throw new Error('Linked-item recovery artifact SHA-256 is invalid.');
    }
    const row = this.db
      .prepare(
        `SELECT id, run_id, attempt_id, sha256, body_json
         FROM linked_item_recovery_artifact
         WHERE run_id = ? AND sha256 = ?`
      )
      .get(runId, sha256) as LinkedItemRecoveryArtifactSqliteRow | undefined;
    return row ? parseLinkedItemRecoveryArtifactRow(row) : null;
  }

  listLinkedItemRecoveryArtifacts(runId: string, attemptId?: string): LinkedItemRecoveryArtifact[] {
    if (attemptId !== undefined) {
      const attempt = this.getLinkedItemRecoveryAttempt(runId, attemptId);
      if (!attempt) return [];
      return attempt.artifactIds.map((artifactId) => {
        const artifact = this.getLinkedItemRecoveryArtifact(runId, artifactId);
        if (!artifact) {
          throw new Error(`Linked-item recovery attempt ${attemptId} lost artifact ${artifactId}.`);
        }
        return artifact;
      });
    }
    const rows = this.db
      .prepare(
        `SELECT id, run_id, attempt_id, sha256, body_json
         FROM linked_item_recovery_artifact
         WHERE run_id = ?
         ORDER BY rowid`
      )
      .all(runId) as LinkedItemRecoveryArtifactSqliteRow[];
    return rows.map(parseLinkedItemRecoveryArtifactRow);
  }

  commitLinkedItemRecoveryCapture(input: {
    capture: LinkedItemRecoveryCapture;
    snapshotPart: SourceSnapshotPart;
    sourceObject: SourceObject;
    sourceVersionPolicy?: RecoveredSourceObjectVersionPolicy;
  }): { sourceObjectInserted: boolean } {
    const { capture, snapshotPart, sourceObject } = input;
    assertValidLinkedItemRecoveryCapture(capture);
    assertValidRecoveredSourceObject(sourceObject);
    assertValidSnapshotPart(snapshotPart);
    const run = this.getRun();
    assertLinkedItemRecoveryRun(run, capture.runId);
    const attempt = this.getLinkedItemRecoveryAttempt(capture.runId, capture.attemptId);
    const artifact = this.getLinkedItemRecoveryArtifact(capture.runId, capture.artifactId);
    if (!attempt || !artifact) {
      throw new Error(`Linked-item recovery capture ${capture.id} has invalid attempt evidence.`);
    }
    if (!attempt.artifactIds.includes(artifact.id)) {
      throw new Error(
        `Linked-item recovery capture ${capture.id} uses an artifact not accepted by its attempt.`
      );
    }
    const snapshot = this.getSourceSnapshot(capture.runId);
    if (!snapshot) {
      throw new Error(`Linked-item recovery capture ${capture.id} has no source snapshot.`);
    }
    const artifactHash = linkedItemRecoveryArtifactSha256(artifact).slice('sha256:'.length);
    if (
      snapshotPart.id !== capture.snapshotPartId ||
      snapshotPart.kind !== 'supplemental_local_export' ||
      snapshotPart.sha256 !== artifactHash ||
      snapshotPart.sizeBytes !== linkedItemRecoveryArtifactSizeBytes(artifact) ||
      snapshotPart.sourceJobId !== null ||
      snapshotPart.sourceObjectId !== sourceObject.id ||
      snapshotPart.supersedesPartId !== null ||
      snapshotPart.capturedAt !== capture.capturedAt ||
      capture.sourceObjectId !== sourceObject.id ||
      (capture.sourceFolderMemberships !== undefined &&
        !isDeepStrictEqual(
          capture.sourceFolderMemberships,
          readNativeSourceFolderMemberships(sourceObject, capture.runId)
        )) ||
      capture.sourceStableId !== sourceObject.stableId ||
      capture.sourceScientificContentSha256 !== scientificSourceObjectSha256(sourceObject)
    ) {
      throw new Error(`Linked-item recovery capture ${capture.id} correlation is invalid.`);
    }
    return this.db.transaction(() => {
      const result = this.putRecoveredSourceObjectForSupplementalImport(
        capture.runId,
        sourceObject,
        input.sourceVersionPolicy ?? { kind: 'exact' }
      );
      this.appendSnapshotPart(capture.runId, snapshotPart);
      const body = JSON.stringify(capture);
      const existing = this.db
        .prepare('SELECT body_json FROM linked_item_recovery_capture WHERE id = ?')
        .get(capture.id) as { body_json: string } | undefined;
      if (existing && existing.body_json !== body) {
        throw new Error(`Linked-item recovery capture ${capture.id} is immutable.`);
      }
      if (!existing) {
        this.db
          .prepare(
            `INSERT INTO linked_item_recovery_capture
               (id, run_id, attempt_id, artifact_id, source_object_id, snapshot_part_id, body_json)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            capture.id,
            capture.runId,
            capture.attemptId,
            capture.artifactId,
            capture.sourceObjectId,
            capture.snapshotPartId,
            body
          );
      }
      return { sourceObjectInserted: result === 'inserted' };
    })();
  }

  getLinkedItemRecoveryCapture(runId: string, captureId: string): LinkedItemRecoveryCapture | null {
    const row = this.db
      .prepare(
        `SELECT id, run_id, attempt_id, artifact_id, source_object_id, snapshot_part_id, body_json
         FROM linked_item_recovery_capture
         WHERE run_id = ? AND id = ?`
      )
      .get(runId, captureId) as LinkedItemRecoveryCaptureSqliteRow | undefined;
    return row ? parseLinkedItemRecoveryCaptureRow(row) : null;
  }

  listLinkedItemRecoveryCaptures(runId: string, attemptId?: string): LinkedItemRecoveryCapture[] {
    const rows = (
      attemptId === undefined
        ? this.db
            .prepare(
              `SELECT id, run_id, attempt_id, artifact_id, source_object_id, snapshot_part_id, body_json
             FROM linked_item_recovery_capture
             WHERE run_id = ?
             ORDER BY rowid`
            )
            .all(runId)
        : this.db
            .prepare(
              `SELECT id, run_id, attempt_id, artifact_id, source_object_id, snapshot_part_id, body_json
             FROM linked_item_recovery_capture
             WHERE run_id = ? AND attempt_id = ?
             ORDER BY rowid`
            )
            .all(runId, attemptId)
    ) as LinkedItemRecoveryCaptureSqliteRow[];
    return rows.map(parseLinkedItemRecoveryCaptureRow);
  }

  appendWorkspaceAppendHierarchyCapture(
    capture: WorkspaceAppendHierarchyCapture
  ): WorkspaceAppendHierarchyCapture {
    assertValidWorkspaceAppendHierarchyCapture(capture);
    const run = this.getRun();
    assertLinkedItemRecoveryRun(run, capture.runId);
    const attempt = this.getLinkedItemRecoveryAttempt(capture.runId, capture.attemptId);
    if (!attempt) {
      throw new Error(`Supplemental import hierarchy ${capture.id} has invalid attempt evidence.`);
    }
    const artifact = this.getLinkedItemRecoveryArtifact(capture.runId, capture.artifactId);
    if (!artifact) {
      throw new Error(`Workspace append hierarchy ${capture.id} has invalid artifact evidence.`);
    }
    if (!attempt.artifactIds.includes(artifact.id)) {
      throw new Error(
        `Workspace append hierarchy ${capture.id} uses an artifact not accepted by its attempt.`
      );
    }
    if (capture.artifactSha256 !== linkedItemRecoveryArtifactSha256(artifact)) {
      throw new Error(`Workspace append hierarchy ${capture.id} artifact SHA-256 is invalid.`);
    }
    const destinationRootSourceId =
      run.scope.kind === 'folder'
        ? run.scope.folder.id
        : run.scope.kind === 'folder_tree' && run.scope.roots.length === 1
          ? run.scope.roots[0].id
          : null;
    if (capture.destinationRootSourceId !== destinationRootSourceId) {
      throw new Error(`Workspace append hierarchy ${capture.id} destination root is invalid.`);
    }
    const body = JSON.stringify(capture);
    const existing = this.db
      .prepare(
        `SELECT id, run_id, attempt_id, artifact_id, artifact_sha256, body_json
         FROM workspace_append_hierarchy_capture
         WHERE run_id = ? AND artifact_id = ?`
      )
      .get(capture.runId, capture.artifactId) as
      | WorkspaceAppendHierarchyCaptureSqliteRow
      | undefined;
    if (existing && existing.body_json !== body) {
      parseWorkspaceAppendHierarchyCaptureRow(existing);
      throw new Error(`Workspace append hierarchy ${capture.id} is immutable.`);
    }
    if (!existing && (attempt.state === 'completed' || attempt.state === 'failed')) {
      throw new Error(
        `Terminal workspace append attempt ${attempt.id} cannot gain hierarchy evidence.`
      );
    }
    return this.db.transaction(() => {
      if (!existing) {
        this.db
          .prepare(
            `INSERT INTO workspace_append_hierarchy_capture
               (id, run_id, attempt_id, artifact_id, artifact_sha256, body_json)
             VALUES (?, ?, ?, ?, ?, ?)`
          )
          .run(
            capture.id,
            capture.runId,
            capture.attemptId,
            capture.artifactId,
            capture.artifactSha256,
            body
          );
      }

      const incomingMembershipsByObject = new Map<string, string[]>();
      for (const membership of capture.memberships) {
        const memberships = incomingMembershipsByObject.get(membership.sourceObjectId) ?? [];
        memberships.push(membership.folderSourceId);
        incomingMembershipsByObject.set(membership.sourceObjectId, memberships);
      }
      const persistedRows = this.db
        .prepare(
          `SELECT source_object_id, body_json
           FROM source_object
           WHERE run_id = ?
           ORDER BY source_object_id`
        )
        .all(capture.runId) as Array<{ source_object_id: string; body_json: string }>;
      const update = this.db.prepare(
        `UPDATE source_object SET body_json = ?
         WHERE run_id = ? AND source_object_id = ?`
      );
      for (const row of persistedRows) {
        const incomingMemberships = incomingMembershipsByObject.get(row.source_object_id);
        if (!incomingMemberships) continue;
        const sourceObject = JSON.parse(row.body_json) as SourceObject;
        if (
          sourceObject.id !== row.source_object_id ||
          sourceObject.stableId !== row.source_object_id
        ) {
          throw new Error(
            `Workspace append source object ${row.source_object_id} SQLite correlation is invalid.`
          );
        }
        const memberships = [
          ...new Set([...sourceObject.memberships, ...incomingMemberships]),
        ].sort();
        if (isDeepStrictEqual(memberships, sourceObject.memberships)) continue;
        update.run(
          JSON.stringify({ ...sourceObject, memberships }),
          capture.runId,
          sourceObject.id
        );
      }
      return existing ? parseWorkspaceAppendHierarchyCaptureRow(existing) : capture;
    })();
  }

  getWorkspaceAppendHierarchyCapture(
    runId: string,
    artifactId: string
  ): WorkspaceAppendHierarchyCapture | null {
    const row = this.db
      .prepare(
        `SELECT id, run_id, attempt_id, artifact_id, artifact_sha256, body_json
         FROM workspace_append_hierarchy_capture
         WHERE run_id = ? AND artifact_id = ?`
      )
      .get(runId, artifactId) as WorkspaceAppendHierarchyCaptureSqliteRow | undefined;
    return row ? parseWorkspaceAppendHierarchyCaptureRow(row) : null;
  }

  listWorkspaceAppendHierarchyCaptures(runId: string): WorkspaceAppendHierarchyCapture[] {
    const rows = this.db
      .prepare(
        `SELECT id, run_id, attempt_id, artifact_id, artifact_sha256, body_json
         FROM workspace_append_hierarchy_capture
         WHERE run_id = ?
         ORDER BY artifact_id`
      )
      .all(runId) as WorkspaceAppendHierarchyCaptureSqliteRow[];
    return rows.map(parseWorkspaceAppendHierarchyCaptureRow);
  }

  putRelationshipResolution(runId: string, resolution: RelationshipResolution): void {
    assertProviderTaskPrivacySafe(resolution, 'relationship resolution');
    this.db
      .prepare(
        `INSERT INTO relationship_resolution (run_id, relationship_id, body_json)
         VALUES (?, ?, ?)
         ON CONFLICT(run_id, relationship_id) DO UPDATE SET body_json = excluded.body_json`
      )
      .run(runId, resolution.relationshipId, JSON.stringify(resolution));
  }

  putRelationshipResolutions(runId: string, resolutions: readonly RelationshipResolution[]): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM relationship_resolution WHERE run_id = ?').run(runId);
      for (const resolution of resolutions) this.putRelationshipResolution(runId, resolution);
    })();
  }

  commitLocalOfflineResolution(input: {
    runId: string;
    resolutions: readonly RelationshipResolution[];
    runs: readonly MigrationRun[];
  }): void {
    this.db.transaction(() => {
      this.putRelationshipResolutions(input.runId, input.resolutions);
      for (const run of input.runs) this.saveRun(run);
    })();
  }

  listRelationshipResolutions(runId: string): RelationshipResolution[] {
    return this.listJson<RelationshipResolution>('relationship_resolution', runId);
  }

  appendProjectionReceipt(receipt: ProjectionReceipt, sourceSnapshot?: SourceObject): void {
    this.db.transaction(() =>
      this.appendProjectionReceiptInsideTransaction(receipt, sourceSnapshot)
    )();
  }

  private appendProjectionReceiptInsideTransaction(
    receipt: ProjectionReceipt,
    sourceSnapshot?: SourceObject
  ): void {
    assertProviderTaskPrivacySafe(receipt, 'projection receipt');
    const revisionWithSameId = this.db
      .prepare('SELECT id FROM projection_receipt_revision WHERE id = ?')
      .get(receipt.id) as { id: string } | undefined;
    if (revisionWithSameId) {
      throw new Error(`Projection receipt ID ${receipt.id} already belongs to a revision.`);
    }
    const existing = this.db
      .prepare(
        `SELECT body_json FROM projection_receipt
         WHERE run_id = ? AND source_object_id = ?`
      )
      .get(receipt.runId, receipt.sourceObjectId) as { body_json: string } | undefined;
    const body = JSON.stringify(receipt);
    if (existing) {
      if (existing.body_json === body) return;
      throw new Error(
        `Source object ${receipt.sourceObjectId} already has a different projection receipt.`
      );
    }
    this.db
      .prepare(
        `INSERT INTO projection_receipt
           (id, run_id, source_object_id, destination_object_id, body_json)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(receipt.id, receipt.runId, receipt.sourceObjectId, receipt.destinationObjectId, body);
    this.pinProjectionReceiptSource(receipt, sourceSnapshot);
  }

  private pinProjectionReceiptSource(
    receipt: ProjectionReceipt,
    sourceSnapshot?: SourceObject
  ): void {
    const source = sourceSnapshot
      ? { body_json: JSON.stringify(sourceSnapshot) }
      : (this.db
          .prepare('SELECT body_json FROM source_object WHERE run_id=? AND source_object_id=?')
          .get(receipt.runId, receipt.sourceObjectId) as { body_json: string } | undefined);
    if (!source) return;
    const parsed: unknown = JSON.parse(source.body_json);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !('id' in parsed) ||
      parsed.id !== receipt.sourceObjectId ||
      projectionSourceHash(parsed) !== receipt.sourceHash.replace(/^sha256:/u, '')
    )
      throw new Error('Projection receipt does not match its source snapshot.');
    this.db
      .prepare('INSERT OR IGNORE INTO projection_source_blob(sha256,body_json) VALUES(?,?)')
      .run(receipt.sourceHash, source.body_json);
    this.db
      .prepare(
        'INSERT INTO projection_receipt_source(receipt_id,run_id,source_object_id,sha256) VALUES(?,?,?,?)'
      )
      .run(receipt.id, receipt.runId, receipt.sourceObjectId, receipt.sourceHash);
    this.getProjectionReceiptSource(receipt.runId, receipt.id);
  }

  pinAvailableProjectionReceiptSources(runId: string): void {
    this.db.transaction(() => {
      const missing = this.db
        .prepare(
          `SELECT receipt.id FROM (
        SELECT id,run_id FROM projection_receipt
        UNION ALL SELECT id,run_id FROM projection_receipt_revision
      ) AS receipt LEFT JOIN projection_receipt_source AS source ON source.receipt_id=receipt.id AND source.run_id=receipt.run_id
      WHERE receipt.run_id=? AND source.receipt_id IS NULL`
        )
        .all(runId) as { id: string }[];
      if (!missing.length) return;
      const missingIds = new Set(missing.map((receipt) => receipt.id));
      const available = new Map(
        this.listSourceObjects(runId).map((source) => [
          source.id,
          { source, hash: projectionSourceHash(source) },
        ])
      );
      for (const { receipt } of this.listProjectionReceiptHistory(runId)) {
        if (!missingIds.has(receipt.id)) continue;
        const candidate = available.get(receipt.sourceObjectId);
        if (candidate?.hash === receipt.sourceHash.replace(/^sha256:/u, ''))
          this.pinProjectionReceiptSource(receipt, candidate.source);
      }
    })();
  }

  getProjectionReceiptSource(runId: string, receiptId: string): SourceObject | null {
    const row = this.db
      .prepare(
        `SELECT source.source_object_id,source.sha256,blob.body_json,
         receipt.body_json AS receipt_json,receipt.source_object_id AS receipt_source_object_id
       FROM projection_receipt_source AS source
       JOIN projection_source_blob AS blob ON blob.sha256=source.sha256
       LEFT JOIN (
         SELECT id,run_id,source_object_id,body_json FROM projection_receipt
         UNION ALL
         SELECT id,run_id,source_object_id,body_json FROM projection_receipt_revision
       ) AS receipt ON receipt.id=source.receipt_id AND receipt.run_id=source.run_id
       WHERE source.run_id=? AND source.receipt_id=?`
      )
      .get(runId, receiptId) as
      | {
          source_object_id: string;
          sha256: string;
          body_json: string;
          receipt_json: string | null;
          receipt_source_object_id: string | null;
        }
      | undefined;
    if (!row) return null;
    const receipt = row.receipt_json ? JSON.parse(row.receipt_json) : null;
    if (receipt?.sourceHash !== row.sha256 || row.receipt_source_object_id !== row.source_object_id)
      throw new Error('Projection source snapshot integrity mismatch.');
    const source: unknown = JSON.parse(row.body_json);
    if (
      !source ||
      typeof source !== 'object' ||
      !('id' in source) ||
      source.id !== row.source_object_id ||
      projectionSourceHash(source) !== row.sha256.replace(/^sha256:/u, '')
    )
      throw new Error('Projection source snapshot integrity mismatch.');
    return source as SourceObject;
  }

  appendProjectionReceipts(receipts: readonly ProjectionReceipt[]): void {
    this.db.transaction(() => {
      for (const receipt of receipts) this.appendProjectionReceipt(receipt);
    })();
  }

  commitLocalProjection(input: {
    receipts: readonly ProjectionReceipt[];
    runs: readonly MigrationRun[];
  }): void {
    this.db.transaction(() => {
      for (const receipt of input.receipts) this.appendProjectionReceipt(receipt);
      for (const run of input.runs) this.saveRun(run);
    })();
  }

  listProjectionReceipts(runId: string): ProjectionReceipt[] {
    const history = this.listProjectionReceiptHistory(runId);
    const superseded = new Set(
      history.flatMap((entry) =>
        entry.supersedesReceiptId === null ? [] : [entry.supersedesReceiptId]
      )
    );
    return history
      .filter((entry) => !superseded.has(entry.receipt.id))
      .map((entry) => entry.receipt);
  }

  forgetFailedAppendProjectionReceipts(
    runId: string,
    attemptId: string,
    sourceObjectIds: readonly string[]
  ): void {
    this.db.transaction(() => {
      const attempt = this.getLinkedItemRecoveryAttempt(runId, attemptId);
      const run = this.getRun();
      if (!run || run.id !== runId || !attempt || attempt.state !== 'failed') {
        throw new Error('Only a failed append can release unpublished projection receipts.');
      }
      const selected = new Set(sourceObjectIds);
      const captured = new Set(
        this.listLinkedItemRecoveryCaptures(runId, attemptId).map(
          (capture) => capture.sourceObjectId
        )
      );
      const original = new Set(this.getSourceSnapshot(runId)?.initialSourceObjectIds ?? []);
      const completed = new Set(
        this.listLinkedItemRecoveryAttempts(runId)
          .filter((previous) => previous.state === 'completed')
          .flatMap((previous) =>
            this.listLinkedItemRecoveryCaptures(runId, previous.id).map(
              (capture) => capture.sourceObjectId
            )
          )
      );
      if (
        selected.size !== sourceObjectIds.length ||
        [...selected].some((id) => !captured.has(id) || original.has(id) || completed.has(id))
      ) {
        throw new Error('A failed append cannot release a prior installed source.');
      }
      const history = this.listProjectionReceiptHistory(runId);
      for (const sourceObjectId of selected) {
        const entries = history.filter((entry) => entry.receipt.sourceObjectId === sourceObjectId);
        if (entries.length > 1 || entries.some((entry) => entry.supersedesReceiptId !== null)) {
          throw new Error('A failed append cannot release a revised projection receipt.');
        }
      }
      for (const sourceObjectId of selected) {
        const receipt = history.find(
          (entry) => entry.receipt.sourceObjectId === sourceObjectId
        )?.receipt;
        if (!receipt) continue;
        this.db
          .prepare('DELETE FROM projection_receipt_source WHERE receipt_id=? AND run_id=?')
          .run(receipt.id, runId);
        this.db
          .prepare('DELETE FROM projection_receipt WHERE id=? AND run_id=? AND source_object_id=?')
          .run(receipt.id, runId, sourceObjectId);
      }
    })();
  }

  listNeedsSequenceProjectionSourceIds(runId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT source_object_id
         FROM (
           SELECT source_object_id, body_json
           FROM projection_receipt
           WHERE run_id = ?
           UNION ALL
           SELECT source_object_id, body_json
           FROM projection_receipt_revision
           WHERE run_id = ?
         )
         WHERE json_extract(body_json, '$.nativeRepresentation') = 'dna_sequence_needs_sequence'
         ORDER BY source_object_id`
      )
      .all(runId, runId) as Array<{ source_object_id: string }>;
    return rows.map((row) => row.source_object_id);
  }

  appendProjectionReceiptRevision(input: ProjectionReceiptRevisionInput): void {
    const { receipt, supersedesReceiptId } = input;
    assertProviderTaskPrivacySafe(receipt, 'projection receipt revision');
    if (!stableNonemptyString(supersedesReceiptId) || receipt.id === supersedesReceiptId) {
      throw new Error('Projection receipt revision predecessor is invalid.');
    }
    this.db.transaction(() => {
      const existing = this.db
        .prepare(
          `SELECT supersedes_receipt_id, body_json
           FROM projection_receipt_revision
           WHERE id = ?`
        )
        .get(receipt.id) as { supersedes_receipt_id: string; body_json: string } | undefined;
      const body = JSON.stringify(receipt);
      if (existing) {
        if (existing.supersedes_receipt_id === supersedesReceiptId && existing.body_json === body) {
          return;
        }
        throw new Error(`Projection receipt revision ${receipt.id} is immutable.`);
      }
      const history = this.listProjectionReceiptHistory(receipt.runId);
      if (history.some((entry) => entry.receipt.id === receipt.id)) {
        throw new Error(`Projection receipt ID ${receipt.id} is already in use.`);
      }
      const predecessor = history.find(
        (entry) => entry.receipt.id === supersedesReceiptId
      )?.receipt;
      const active = this.listProjectionReceipts(receipt.runId).find(
        (candidate) => candidate.id === supersedesReceiptId
      );
      if (!predecessor || !active) {
        throw new Error(
          `Projection receipt revision ${receipt.id} must supersede the active receipt ${supersedesReceiptId}.`
        );
      }
      if (
        receipt.runId !== predecessor.runId ||
        receipt.sourceObjectId !== predecessor.sourceObjectId ||
        receipt.destinationObjectId !== predecessor.destinationObjectId ||
        (receipt.destinationPath !== predecessor.destinationPath &&
          !isNeedsSequenceReceiptCompletion(predecessor, receipt))
      ) {
        throw new Error(
          `Projection receipt revision ${receipt.id} must preserve its run, source, destination ID, and destination path.`
        );
      }
      if (
        !Number.isFinite(Date.parse(receipt.createdAt)) ||
        Date.parse(receipt.createdAt) <= Date.parse(predecessor.createdAt)
      ) {
        throw new Error(
          `Projection receipt revision ${receipt.id} must be created after ${supersedesReceiptId}.`
        );
      }
      this.db
        .prepare(
          `INSERT INTO projection_receipt_revision
             (id, run_id, source_object_id, destination_object_id,
              supersedes_receipt_id, body_json)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          receipt.id,
          receipt.runId,
          receipt.sourceObjectId,
          receipt.destinationObjectId,
          supersedesReceiptId,
          body
        );
      this.pinProjectionReceiptSource(receipt, input.sourceSnapshot);
    })();
  }

  listProjectionReceiptHistory(runId: string): ProjectionReceiptHistoryEntry[] {
    const baseRows = this.db
      .prepare(
        `SELECT id, run_id, source_object_id, destination_object_id, body_json
         FROM projection_receipt
         WHERE run_id = ?
         ORDER BY rowid`
      )
      .all(runId) as ProjectionReceiptSqliteRow[];
    const revisionRows = this.db
      .prepare(
        `SELECT id, run_id, source_object_id, destination_object_id,
                supersedes_receipt_id, body_json
         FROM projection_receipt_revision
         WHERE run_id = ?
         ORDER BY rowid`
      )
      .all(runId) as ProjectionReceiptRevisionSqliteRow[];
    const base = baseRows.map((row) => ({
      receipt: parseProjectionReceiptRow(row),
      supersedesReceiptId: null,
    }));
    const revisions = revisionRows.map((row) => ({
      receipt: parseProjectionReceiptRow(row),
      supersedesReceiptId: row.supersedes_receipt_id,
    }));
    const byId = new Map<string, ProjectionReceiptHistoryEntry>();
    for (const entry of [...base, ...revisions]) {
      if (byId.has(entry.receipt.id)) {
        throw new Error(`Projection receipt history contains duplicate ID ${entry.receipt.id}.`);
      }
      byId.set(entry.receipt.id, entry);
    }
    const successorById = new Map<string, ProjectionReceiptHistoryEntry>();
    for (const revision of revisions) {
      const predecessor = byId.get(revision.supersedesReceiptId!);
      if (
        !predecessor ||
        predecessor.receipt.runId !== revision.receipt.runId ||
        predecessor.receipt.sourceObjectId !== revision.receipt.sourceObjectId ||
        predecessor.receipt.destinationObjectId !== revision.receipt.destinationObjectId ||
        (predecessor.receipt.destinationPath !== revision.receipt.destinationPath &&
          !isNeedsSequenceReceiptCompletion(predecessor.receipt, revision.receipt)) ||
        successorById.has(predecessor.receipt.id)
      ) {
        throw new Error(
          `Projection receipt revision ${revision.receipt.id} has invalid supersession lineage.`
        );
      }
      successorById.set(predecessor.receipt.id, revision);
    }
    const ordered: ProjectionReceiptHistoryEntry[] = [];
    const visited = new Set<string>();
    for (const root of base) {
      let current: ProjectionReceiptHistoryEntry | undefined = root;
      while (current) {
        if (visited.has(current.receipt.id)) {
          throw new Error('Projection receipt history contains a cycle.');
        }
        visited.add(current.receipt.id);
        ordered.push(current);
        current = successorById.get(current.receipt.id);
      }
    }
    if (visited.size !== byId.size) {
      throw new Error('Projection receipt history contains an orphaned revision.');
    }
    return ordered;
  }

  saveValidationReport(report: ValidationReport): void {
    const run = this.getRun();
    if (!run || run.id !== report.runId) throw new Error('Validation report run does not exist.');
    if (run.state === 'unlocked') {
      const existing = this.getValidationReport(report.runId);
      if (existing && JSON.stringify(existing) !== JSON.stringify(report)) {
        throw new Error('An unlocked migration report is immutable.');
      }
    }
    this.writeValidationReport(report);
  }

  private writeValidationReport(report: ValidationReport): void {
    assertProviderTaskPrivacySafe(report, 'validation report');
    assertValidationReportRendererPrivacySafe(report);
    this.db
      .prepare(
        `INSERT INTO validation_report (run_id, passed, body_json, generated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET
           passed = excluded.passed,
           body_json = excluded.body_json,
           generated_at = excluded.generated_at`
      )
      .run(report.runId, report.passed ? 1 : 0, JSON.stringify(report), report.generatedAt);
  }

  commitLocalValidation(report: ValidationReport, run: MigrationRun): void {
    this.db.transaction(() => {
      this.saveValidationReport(report);
      this.saveRun(run);
    })();
  }

  getValidationReport(runId: string): ValidationReport | null {
    const row = this.db
      .prepare('SELECT body_json FROM validation_report WHERE run_id = ?')
      .get(runId) as { body_json: string } | undefined;
    if (!row) return null;
    const report: unknown = JSON.parse(row.body_json);
    assertValidationReportRendererPrivacySafe(report);
    return report;
  }

  private initialize(): void {
    this.db.pragma('foreign_keys = ON');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS migration_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS migration_run (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        id TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL,
        body_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS migration_telemetry_attempt (
        attempt_id TEXT PRIMARY KEY,
        terminal_event_id TEXT NOT NULL UNIQUE,
        run_id TEXT NOT NULL,
        source_attempt_reference TEXT NOT NULL,
        attempt_sequence INTEGER NOT NULL CHECK (attempt_sequence > 0),
        operation TEXT NOT NULL CHECK (
          operation IN ('initial_import', 'linked_item_recovery', 'workspace_append')
        ),
        started_at TEXT NOT NULL,
        body_json TEXT NOT NULL CHECK (json_valid(body_json)),
        FOREIGN KEY (run_id) REFERENCES migration_run(id),
        UNIQUE (run_id, source_attempt_reference),
        UNIQUE (run_id, attempt_sequence)
      );

      CREATE INDEX IF NOT EXISTS idx_migration_telemetry_attempt_run_operation
        ON migration_telemetry_attempt(run_id, operation, attempt_sequence);

      CREATE TABLE IF NOT EXISTS migration_telemetry_acceptance (
        attempt_id TEXT PRIMARY KEY,
        body_json TEXT NOT NULL CHECK (json_valid(body_json)),
        FOREIGN KEY (attempt_id) REFERENCES migration_telemetry_attempt(attempt_id)
      );

      CREATE TABLE IF NOT EXISTS migration_telemetry_terminal_receipt (
        attempt_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        terminal_event_id TEXT NOT NULL UNIQUE,
        terminal_at TEXT NOT NULL,
        body_json TEXT NOT NULL CHECK (json_valid(body_json)),
        FOREIGN KEY (attempt_id) REFERENCES migration_telemetry_attempt(attempt_id),
        FOREIGN KEY (run_id) REFERENCES migration_run(id)
      );

      CREATE INDEX IF NOT EXISTS idx_migration_telemetry_terminal_run
        ON migration_telemetry_terminal_receipt(run_id, terminal_at);

      CREATE TABLE IF NOT EXISTS snapshot_part (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        body_json TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_snapshot_part_run_supersedes
        ON snapshot_part (run_id, json_extract(body_json, '$.supersedesPartId'))
        WHERE json_type(body_json, '$.supersedesPartId') = 'text';

      CREATE TABLE IF NOT EXISTS source_snapshot (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL UNIQUE,
        account_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        body_json TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES migration_run(id)
      );

      CREATE TABLE IF NOT EXISTS source_object (
        run_id TEXT NOT NULL,
        source_object_id TEXT NOT NULL,
        body_json TEXT NOT NULL,
        PRIMARY KEY (run_id, source_object_id)
      );

      CREATE TABLE IF NOT EXISTS import_decision (
        run_id TEXT NOT NULL,
        action_id TEXT NOT NULL,
        decision_key TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (
          kind IN (
            'provider_version_conflict',
            'unbound_exact_match',
            'structural_path_conflict',
            'registry_table_mapping'
          )
        ),
        body_json TEXT NOT NULL CHECK (json_valid(body_json)),
        PRIMARY KEY (run_id, action_id, decision_key),
        FOREIGN KEY (run_id) REFERENCES migration_run(id)
      );

      CREATE INDEX IF NOT EXISTS idx_import_decision_action
        ON import_decision (run_id, action_id, kind, decision_key);

      CREATE TABLE IF NOT EXISTS linked_item_recovery_attempt (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        state TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        body_json TEXT NOT NULL CHECK (json_valid(body_json)),
        FOREIGN KEY (run_id) REFERENCES migration_run(id)
      );

      CREATE INDEX IF NOT EXISTS idx_linked_item_recovery_attempt_run
        ON linked_item_recovery_attempt (run_id);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_linked_item_recovery_one_active_attempt
        ON linked_item_recovery_attempt (run_id)
        WHERE state IN (
          'copying',
          'parsing',
          'awaiting_conflict_resolution',
          'reconciling',
          'validating'
        );

      CREATE TABLE IF NOT EXISTS linked_item_recovery_artifact (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        body_json TEXT NOT NULL CHECK (json_valid(body_json)),
        FOREIGN KEY (run_id) REFERENCES migration_run(id),
        FOREIGN KEY (attempt_id) REFERENCES linked_item_recovery_attempt(id),
        UNIQUE (run_id, sha256)
      );

      CREATE INDEX IF NOT EXISTS idx_linked_item_recovery_artifact_attempt
        ON linked_item_recovery_artifact (run_id, attempt_id);

      CREATE TABLE IF NOT EXISTS linked_item_recovery_capture (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        artifact_id TEXT NOT NULL,
        source_object_id TEXT NOT NULL,
        snapshot_part_id TEXT NOT NULL,
        body_json TEXT NOT NULL CHECK (json_valid(body_json)),
        FOREIGN KEY (run_id) REFERENCES migration_run(id),
        FOREIGN KEY (attempt_id) REFERENCES linked_item_recovery_attempt(id),
        FOREIGN KEY (artifact_id) REFERENCES linked_item_recovery_artifact(id),
        UNIQUE (run_id, attempt_id, artifact_id, source_object_id),
        UNIQUE (run_id, attempt_id, snapshot_part_id)
      );

      CREATE INDEX IF NOT EXISTS idx_linked_item_recovery_capture_attempt
        ON linked_item_recovery_capture (run_id, attempt_id);

      CREATE TABLE IF NOT EXISTS workspace_append_hierarchy_capture (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        artifact_id TEXT NOT NULL,
        artifact_sha256 TEXT NOT NULL,
        body_json TEXT NOT NULL CHECK (json_valid(body_json)),
        FOREIGN KEY (run_id) REFERENCES migration_run(id),
        FOREIGN KEY (attempt_id) REFERENCES linked_item_recovery_attempt(id),
        FOREIGN KEY (artifact_id) REFERENCES linked_item_recovery_artifact(id),
        UNIQUE (run_id, artifact_id)
      );

      CREATE INDEX IF NOT EXISTS idx_workspace_append_hierarchy_attempt
        ON workspace_append_hierarchy_capture (run_id, attempt_id);

      CREATE TABLE IF NOT EXISTS relationship_resolution (
        run_id TEXT NOT NULL,
        relationship_id TEXT NOT NULL,
        body_json TEXT NOT NULL,
        PRIMARY KEY (run_id, relationship_id)
      );

      CREATE TABLE IF NOT EXISTS projection_receipt (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        source_object_id TEXT NOT NULL,
        destination_object_id TEXT NOT NULL,
        body_json TEXT NOT NULL,
        UNIQUE (run_id, source_object_id)
      );

      CREATE TABLE IF NOT EXISTS projection_receipt_revision (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        source_object_id TEXT NOT NULL,
        destination_object_id TEXT NOT NULL,
        supersedes_receipt_id TEXT NOT NULL UNIQUE,
        body_json TEXT NOT NULL CHECK (json_valid(body_json))
      );

      CREATE INDEX IF NOT EXISTS idx_projection_receipt_revision_run_source
        ON projection_receipt_revision (run_id, source_object_id);

      CREATE TABLE IF NOT EXISTS projection_source_blob (
        sha256 TEXT PRIMARY KEY,
        body_json TEXT NOT NULL CHECK(json_valid(body_json))
      );

      CREATE TABLE IF NOT EXISTS projection_receipt_source (
        receipt_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        source_object_id TEXT NOT NULL,
        sha256 TEXT NOT NULL REFERENCES projection_source_blob(sha256)
      );

      CREATE TABLE IF NOT EXISTS validation_report (
        run_id TEXT PRIMARY KEY,
        passed INTEGER NOT NULL,
        body_json TEXT NOT NULL,
        generated_at TEXT NOT NULL
      );
    `);
    const decisionTable = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'import_decision'")
      .get() as { sql: string };
    if (!decisionTable.sql.includes("'registry_table_mapping'")) {
      this.db.transaction(() => {
        this.db.exec(`
          CREATE TABLE import_decision_v2 (
            run_id TEXT NOT NULL, action_id TEXT NOT NULL, decision_key TEXT NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN (
              'provider_version_conflict', 'unbound_exact_match', 'structural_path_conflict', 'registry_table_mapping'
            )),
            body_json TEXT NOT NULL CHECK(json_valid(body_json)),
            PRIMARY KEY(run_id, action_id, decision_key),
            FOREIGN KEY(run_id) REFERENCES migration_run(id)
          );
          INSERT INTO import_decision_v2 (run_id, action_id, decision_key, kind, body_json)
            SELECT run_id, action_id, decision_key, kind, body_json FROM import_decision;
          DROP TABLE import_decision;
          ALTER TABLE import_decision_v2 RENAME TO import_decision;
          CREATE INDEX idx_import_decision_action
            ON import_decision (run_id, action_id, kind, decision_key);
        `);
        const violations = this.db.pragma('foreign_key_check(import_decision)');
        if (!Array.isArray(violations) || violations.length !== 0) {
          throw new Error('Import decision upgrade failed its reference check.');
        }
      })();
    }
    this.db.exec(`
      DROP INDEX IF EXISTS idx_linked_item_recovery_one_active_attempt;
      CREATE UNIQUE INDEX idx_linked_item_recovery_one_active_attempt
        ON linked_item_recovery_attempt (run_id)
        WHERE state IN (
          'copying',
          'parsing',
          'awaiting_conflict_resolution',
          'reconciling',
          'validating'
        );
    `);
    const version = this.db
      .prepare("SELECT value FROM migration_meta WHERE key = 'schema_version'")
      .get() as { value: string } | undefined;
    const parsedVersion = version === undefined ? null : Number(version.value);
    if (
      parsedVersion !== null &&
      parsedVersion !== 1 &&
      parsedVersion !== PROVIDER_TASK_PRIVACY_SCHEMA_VERSION &&
      parsedVersion !== MIGRATION_SCHEMA_VERSION
    ) {
      throw new Error(
        `Unsupported Benchling migration schema version ${version?.value ?? 'missing'}.`
      );
    }
    this.assertPersistedProviderTaskPrivacySafe();
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO migration_meta (key, value) VALUES ('schema_version', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        )
        .run(String(MIGRATION_SCHEMA_VERSION));
      this.db
        .prepare(
          `INSERT INTO migration_meta (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        )
        .run(
          PROVIDER_TASK_PRIVACY_MIGRATION_MARKER_KEY,
          PROVIDER_TASK_PRIVACY_MIGRATION_MARKER_VALUE
        );
    })();
  }

  private assertPersistedProviderTaskPrivacySafe(): void {
    for (const descriptor of PROVIDER_TASK_PRIVACY_BODY_TABLES) {
      const rows = this.db.prepare(descriptor.scanQuery).all() as Array<{
        body_json: string;
      }>;
      for (const row of rows) {
        assertProviderTaskPrivacySafe(
          JSON.parse(row.body_json),
          `${descriptor.table} persisted record`
        );
      }
    }
  }

  private appendImmutableJson(table: string, id: string, runId: string, value: unknown): void {
    if (table !== 'source_object') {
      assertProviderTaskPrivacySafe(value, `${table} record`);
    }
    const body = JSON.stringify(value);
    const existing = this.db.prepare(`SELECT body_json FROM ${table} WHERE id = ?`).get(id) as
      | { body_json: string }
      | undefined;
    if (existing) {
      if (existing.body_json === body) return;
      throw new Error(`Immutable migration record ${table}/${id} already exists.`);
    }
    this.db
      .prepare(`INSERT INTO ${table} (id, run_id, body_json) VALUES (?, ?, ?)`)
      .run(id, runId, body);
  }

  private listJson<T>(table: string, runId: string): T[] {
    const rows = this.db
      .prepare(`SELECT body_json FROM ${table} WHERE run_id = ? ORDER BY rowid`)
      .all(runId) as Array<{ body_json: string }>;
    return rows.map((row) => JSON.parse(row.body_json) as T);
  }

  private parseCorrelatedSnapshotPartRow(
    row: ImmutableJsonSqliteRow,
    expectedRunId: string,
    expectedSourceJobId?: string
  ): SourceSnapshotPart {
    const part = JSON.parse(row.body_json) as SourceSnapshotPart;
    assertValidSnapshotPart(part);
    if (
      row.id !== part.id ||
      row.run_id !== expectedRunId ||
      (expectedSourceJobId !== undefined && part.sourceJobId !== expectedSourceJobId)
    ) {
      throw new Error(`Snapshot part ${row.id} SQLite correlation is invalid.`);
    }
    return part;
  }
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function assertExactRecordKeys(
  record: Record<string, unknown>,
  expected: string[],
  label: string
): void {
  const actual = Object.keys(record).sort();
  const sortedExpected = [...expected].sort();
  if (
    actual.length !== sortedExpected.length ||
    actual.some((key, index) => key !== sortedExpected[index])
  ) {
    throw new Error(`${label} contains non-allowlisted fields.`);
  }
}

function assertImmutableRunFields(existing: MigrationRun, next: MigrationRun): void {
  if (!isDeepStrictEqual(existing.localRetryExclusion, next.localRetryExclusion)) {
    throw new Error('Local retry exclusions are immutable after run creation.');
  }
  if (!isDeepStrictEqual(existing.localBestEffortFallback, next.localBestEffortFallback)) {
    throw new Error('Local best-effort fallback entries are immutable after run creation.');
  }
  const completingInitialFileLocalSourceIntake =
    existing.state === 'draft' &&
    existing.scope.kind === 'file' &&
    existing.scope.acquisition === 'local_bundle' &&
    existing.scope.source.id.startsWith('local-export-pending-') &&
    existing.localExportIntake?.schema === 'dnaforge.benchling.local-export-intake.v1' &&
    !existing.localExportArtifact &&
    !existing.externalZipSource &&
    next.scope.kind === 'file' &&
    next.scope.acquisition === 'local_bundle' &&
    next.scope.source.id.startsWith('local-export-') &&
    !next.localExportIntake &&
    (next.localExportArtifact?.schema === 'dnaforge.benchling.local-export-artifact.v1' ||
      next.externalZipSource?.schema === 'dnaforge.benchling.external-zip-source.v1');
  const attachingFolderLocalIntake =
    existing.scope.kind !== 'file' &&
    existing.scope.acquisition === 'local_bundle' &&
    existing.binding === null &&
    !existing.localExportIntake &&
    !existing.localExportArtifact &&
    !existing.externalZipSource &&
    (existing.state === 'scope_planning' ||
      ((existing.state === 'action_required' || existing.state === 'cancelled_preserved') &&
        existing.resumeState === 'scope_planning')) &&
    next.state === 'scope_planning' &&
    next.binding === null &&
    next.localExportIntake?.schema === 'dnaforge.benchling.local-export-intake.v1' &&
    !next.localExportArtifact &&
    !next.externalZipSource &&
    samePersistedValue(existing.scope, next.scope);
  const completingAttachedFolderLocalSourceIntake =
    existing.scope.kind !== 'file' &&
    existing.scope.acquisition === 'local_bundle' &&
    existing.state === 'scope_planning' &&
    existing.binding === null &&
    existing.localExportIntake?.schema === 'dnaforge.benchling.local-export-intake.v1' &&
    !existing.localExportArtifact &&
    !existing.externalZipSource &&
    next.state === 'scope_planning' &&
    next.binding === null &&
    !next.localExportIntake &&
    (next.localExportArtifact?.schema === 'dnaforge.benchling.local-export-artifact.v1' ||
      next.externalZipSource?.schema === 'dnaforge.benchling.external-zip-source.v1') &&
    samePersistedValue(existing.scope, next.scope);
  const completingLocalSourceIntake =
    completingInitialFileLocalSourceIntake || completingAttachedFolderLocalSourceIntake;
  const abandoningLocalIntake =
    existing.localExportIntake?.schema === 'dnaforge.benchling.local-export-intake.v1' &&
    !existing.localExportArtifact &&
    !existing.externalZipSource &&
    (next.state === 'failed' || next.state === 'action_required') &&
    !next.localExportIntake &&
    !next.localExportArtifact &&
    !next.externalZipSource &&
    samePersistedValue(existing.scope, next.scope);
  if (
    existing.workspaceId !== next.workspaceId ||
    existing.workspacePath !== next.workspacePath ||
    (JSON.stringify(existing.scope) !== JSON.stringify(next.scope) &&
      !completingInitialFileLocalSourceIntake)
  ) {
    throw new Error('Migration workspace and scope are immutable after run creation.');
  }
  if (
    existing.localExportIntake &&
    !completingLocalSourceIntake &&
    !abandoningLocalIntake &&
    !samePersistedValue(existing.localExportIntake, next.localExportIntake)
  ) {
    throw new Error('Local export intake restart authority is immutable after selection.');
  }
  if (!existing.localExportIntake && next.localExportIntake && !attachingFolderLocalIntake) {
    throw new Error('Local export intake restart authority must exist in the initial draft save.');
  }
  if (
    existing.localExportArtifact &&
    !samePersistedValue(existing.localExportArtifact, next.localExportArtifact)
  ) {
    throw new Error('Local export artifact identity is immutable after intake.');
  }
  if (!existing.localExportArtifact && next.localExportArtifact && !completingLocalSourceIntake) {
    throw new Error('Local export artifact may be attached only during initial intake.');
  }
  if (
    existing.externalZipSource &&
    (!samePersistedValue(existing.externalZipSource, next.externalZipSource) ||
      !samePersistedValue(existing.externalZipEntries, next.externalZipEntries))
  ) {
    throw new Error('External ZIP source evidence is immutable after selection.');
  }
  if (!existing.externalZipSource && next.externalZipSource && !completingLocalSourceIntake) {
    throw new Error('External ZIP source may be attached only during initial intake.');
  }
  if (existing.binding && !samePersistedValue(existing.binding, next.binding)) {
    throw new Error('Migration source binding is immutable after confirmation.');
  }
}

function assertExternalZipRunEvidence(run: MigrationRun): void {
  const fallback = run.localBestEffortFallback;
  if (fallback) {
    if (
      run.scope.kind !== 'file' ||
      run.scope.acquisition !== 'local_bundle' ||
      !SHA256_REF.test(fallback.zipSha256) ||
      !stableNonemptyString(fallback.priorRunId) ||
      fallback.priorRunId === run.id ||
      (fallback.rootRunId !== undefined &&
        (!stableNonemptyString(fallback.rootRunId) || fallback.rootRunId === run.id)) ||
      !Array.isArray(fallback.entryPaths) ||
      fallback.entryPaths.length === 0 ||
      new Set(fallback.entryPaths).size !== fallback.entryPaths.length ||
      fallback.entryPaths.some(
        (entryPath) =>
          !stableNonemptyString(entryPath) ||
          entryPath.startsWith('/') ||
          entryPath.includes('\\') ||
          entryPath
            .split('/')
            .some((segment) => segment === '..' || segment === '.' || segment === '')
      )
    ) {
      throw new Error('Local best-effort fallback evidence is invalid.');
    }
    if (run.externalZipSource) {
      if (
        run.externalZipSource.zipSha256 !== fallback.zipSha256 ||
        fallback.entryPaths.some(
          (entryPath) =>
            !run.externalZipEntries?.some(
              (entry) => entry.entryPath === entryPath && entry.role === 'source-record'
            )
        )
      ) {
        throw new Error('Local best-effort fallback does not match the selected ZIP.');
      }
    } else if (!run.localExportIntake && run.state !== 'failed') {
      throw new Error('Local best-effort fallback requires a pending or selected ZIP.');
    }
  }
  const exclusion = run.localRetryExclusion;
  if (exclusion) {
    if (
      run.scope.kind !== 'file' ||
      run.scope.acquisition !== 'local_bundle' ||
      !SHA256_REF.test(exclusion.zipSha256) ||
      !Array.isArray(exclusion.entryPaths) ||
      exclusion.entryPaths.length === 0 ||
      new Set(exclusion.entryPaths).size !== exclusion.entryPaths.length ||
      exclusion.entryPaths.some(
        (entryPath) =>
          !stableNonemptyString(entryPath) ||
          entryPath.startsWith('/') ||
          entryPath.includes('\\') ||
          entryPath
            .split('/')
            .some((segment) => segment === '..' || segment === '.' || segment === '')
      )
    ) {
      throw new Error('Local retry exclusion evidence is invalid.');
    }
    if (run.externalZipSource) {
      if (
        run.externalZipSource.zipSha256 !== exclusion.zipSha256 ||
        exclusion.entryPaths.some(
          (entryPath) =>
            !run.externalZipEntries?.some(
              (entry) => entry.entryPath === entryPath && entry.role === 'source-record'
            )
        )
      ) {
        throw new Error('Local retry exclusion does not match the selected ZIP.');
      }
    } else if (!run.localExportIntake && run.state !== 'failed') {
      throw new Error('Local retry exclusion requires a pending or selected ZIP.');
    }
  }
  if (!run.externalZipSource) {
    if (run.externalZipEntries !== undefined) {
      throw new Error('External ZIP entry evidence requires its source record.');
    }
    return;
  }
  if (run.localExportArtifact || run.localExportIntake) {
    throw new Error('External ZIP source cannot coexist with legacy local source state.');
  }
  const source = run.externalZipSource;
  const entries = run.externalZipEntries;
  if (
    source.schema !== 'dnaforge.benchling.external-zip-source.v1' ||
    !stableNonemptyString(source.sourceId) ||
    !isAbsolute(source.originalPath) ||
    !stableNonemptyString(source.displayName) ||
    !SHA256_REF.test(source.zipSha256) ||
    !nonnegativeSafeInteger(source.sizeBytes) ||
    !Number.isFinite(Date.parse(source.selectedAt)) ||
    !Array.isArray(entries)
  ) {
    throw new Error('External ZIP source evidence is invalid.');
  }
  const entryPaths = new Set<string>();
  for (const entry of entries) {
    if (
      entry.schema !== 'dnaforge.benchling.external-zip-entry.v1' ||
      entry.sourceId !== source.sourceId ||
      !stableNonemptyString(entry.sourceObjectId) ||
      !stableNonemptyString(entry.entryPath) ||
      entryPaths.has(entry.entryPath) ||
      !SHA256_REF.test(entry.entrySha256) ||
      !nonnegativeSafeInteger(entry.sizeBytes) ||
      !(entry.mediaType === null || stableNonemptyString(entry.mediaType)) ||
      !['source-record', 'attachment'].includes(entry.role)
    ) {
      throw new Error('External ZIP entry evidence is invalid.');
    }
    entryPaths.add(entry.entryPath);
  }
}

function samePersistedValue(left: unknown, right: unknown): boolean {
  return isDeepStrictEqual(
    JSON.parse(JSON.stringify(left)) as unknown,
    JSON.parse(JSON.stringify(right)) as unknown
  );
}

function snapshotMetadata(snapshot: SourceSnapshot): SourceSnapshotMetadata {
  return {
    version: snapshot.version,
    id: snapshot.id,
    runId: snapshot.runId,
    accountHash: snapshot.accountHash,
    createdAt: snapshot.createdAt,
    archiveManifestId: snapshot.archiveManifestId,
    initialSourceObjectIds: [...snapshot.initialSourceObjectIds],
    expectedSourceObjectCount: snapshot.expectedSourceObjectCount,
    expectedAttachmentCount: snapshot.expectedAttachmentCount,
    expectedMembershipCount: snapshot.expectedMembershipCount,
    ...(snapshot.localExportWarnings === undefined
      ? {}
      : { localExportWarnings: [...snapshot.localExportWarnings] }),
    ...(snapshot.localNativeFolderZipInventory === undefined
      ? {}
      : {
          localNativeFolderZipInventory: JSON.parse(
            JSON.stringify(snapshot.localNativeFolderZipInventory)
          ),
        }),
  };
}

function assertValidSourceSnapshotMetadata(snapshot: SourceSnapshot): void {
  if (snapshot.archiveManifestId.trim() === '') {
    throw new Error(`Source snapshot ${snapshot.id} requires an archive manifest ID.`);
  }
  for (const [label, value] of [
    ['source object', snapshot.expectedSourceObjectCount],
    ['attachment', snapshot.expectedAttachmentCount],
    ['membership', snapshot.expectedMembershipCount],
  ] as const) {
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(
        `Source snapshot ${snapshot.id} expected ${label} count must be non-negative.`
      );
    }
  }
  if (
    !Array.isArray(snapshot.initialSourceObjectIds) ||
    snapshot.initialSourceObjectIds.length !== snapshot.expectedSourceObjectCount ||
    snapshot.initialSourceObjectIds.some(
      (sourceObjectId) => typeof sourceObjectId !== 'string' || sourceObjectId.trim().length === 0
    ) ||
    new Set(snapshot.initialSourceObjectIds).size !== snapshot.initialSourceObjectIds.length ||
    snapshot.initialSourceObjectIds.some(
      (sourceObjectId, index) =>
        index > 0 && snapshot.initialSourceObjectIds[index - 1]! >= sourceObjectId
    )
  ) {
    throw new Error(`Source snapshot ${snapshot.id} initial source identities are invalid.`);
  }
  if (snapshot.localExportWarnings !== undefined) {
    if (
      !Array.isArray(snapshot.localExportWarnings) ||
      snapshot.localExportWarnings.length > 10_000 ||
      snapshot.localExportWarnings.some(
        (warning) =>
          typeof warning !== 'string' || warning.trim().length === 0 || warning.length > 2_048
      ) ||
      new Set(snapshot.localExportWarnings).size !== snapshot.localExportWarnings.length
    ) {
      throw new Error(`Source snapshot ${snapshot.id} local export warnings are invalid.`);
    }
  }
  if (
    snapshot.localNativeFolderZipInventory !== undefined &&
    !isLocalNativeFolderZipInventory(snapshot.localNativeFolderZipInventory)
  ) {
    throw new Error(`Source snapshot ${snapshot.id} local Folder ZIP inventory is invalid.`);
  }
}

function assertLinkedItemRecoveryRun(
  run: MigrationRun | null,
  runId: string
): asserts run is MigrationRun {
  if (
    !run ||
    run.id !== runId ||
    (run.state !== 'ready_to_unlock' && run.state !== 'unlocked') ||
    run.binding !== null ||
    run.scope.acquisition !== 'local_bundle' ||
    !(
      run.baseline?.kind === 'adopted_workspace' ||
      run.externalZipSource?.schema === 'dnaforge.benchling.external-zip-source.v1' ||
      run.localExportArtifact?.schema === 'dnaforge.benchling.local-export-artifact.v1'
    )
  ) {
    throw new Error(
      `Linked-item recovery requires a validated local-bundle migration run ${runId}.`
    );
  }
}

const LINKED_ITEM_RECOVERY_STATES = new Set<LinkedItemRecoveryAttemptState>([
  'copying',
  'parsing',
  'awaiting_conflict_resolution',
  'reconciling',
  'validating',
  'completed',
  'failed',
]);

const LINKED_ITEM_RECOVERY_TRANSITIONS: Readonly<
  Record<
    Exclude<LinkedItemRecoveryAttemptState, 'failed'>,
    ReadonlySet<LinkedItemRecoveryAttemptState>
  >
> = {
  copying: new Set(['copying', 'parsing', 'failed']),
  parsing: new Set(['parsing', 'awaiting_conflict_resolution', 'reconciling', 'failed']),
  awaiting_conflict_resolution: new Set([
    'awaiting_conflict_resolution',
    'parsing',
    'reconciling',
    'failed',
  ]),
  reconciling: new Set(['reconciling', 'awaiting_conflict_resolution', 'validating', 'failed']),
  validating: new Set(['validating', 'completed', 'failed']),
  completed: new Set(['completed']),
};

const LINKED_ITEM_RECOVERY_ATTEMPT_MODES: ReadonlySet<string> = new Set([
  'linked_item_recovery',
  'workspace_append',
]);

function assertValidLinkedItemRecoveryAttempt(
  candidate: unknown
): asserts candidate is LinkedItemRecoveryAttempt {
  const record = requireRecord(candidate, 'Linked-item recovery attempt');
  assertExactRecordKeys(
    record,
    [
      'artifactIds',
      ...(record.bestEffortFallback === undefined ? [] : ['bestEffortFallback']),
      ...(record.sourceClaimsSha256 === undefined ? [] : ['sourceClaimsSha256']),
      'completedAt',
      'corroboratedExistingObjectCount',
      'createdAt',
      'fileResults',
      'id',
      'intakeDescriptors',
      'mode',
      'pendingImportDecision',
      'pendingImportDecisionResumeState',
      'processedFileCount',
      'recoveryPlan',
      'recoveredUniqueObjectCount',
      'repairedRelationshipCount',
      'resumeState',
      'retainedExistingObjectCount',
      'retainedExistingObjects',
      'runId',
      'safeFailure',
      'schema',
      'selectedFileCount',
      'state',
      'updatedAt',
      'versionConflictResolution',
    ],
    'Linked-item recovery attempt'
  );
  const attempt = record as LinkedItemRecoveryAttempt;
  if (attempt.bestEffortFallback !== undefined) {
    const fallback = requireRecord(attempt.bestEffortFallback, 'Linked-item fallback authority');
    assertExactRecordKeys(
      fallback,
      ['priorAttemptId', 'sources'],
      'Linked-item fallback authority'
    );
    if (
      !stableNonemptyString(fallback.priorAttemptId) ||
      !validLinkedItemFallbackSources(fallback.sources)
    ) {
      throw new Error('Linked-item fallback authority is invalid.');
    }
  }
  if (
    attempt.sourceClaimsSha256 !== undefined &&
    !/^sha256:[a-f0-9]{64}$/u.test(attempt.sourceClaimsSha256)
  )
    throw new Error('Linked-item recovery source claims digest is invalid.');
  if (
    attempt.schema !== 'dnaforge.benchling.linked-item-recovery-attempt.v1' ||
    !stableNonemptyString(attempt.id) ||
    !stableNonemptyString(attempt.runId) ||
    !LINKED_ITEM_RECOVERY_ATTEMPT_MODES.has(attempt.mode) ||
    !LINKED_ITEM_RECOVERY_STATES.has(attempt.state) ||
    !Array.isArray(attempt.intakeDescriptors) ||
    !Array.isArray(attempt.fileResults) ||
    attempt.intakeDescriptors.length === 0 ||
    !Array.isArray(attempt.artifactIds) ||
    attempt.artifactIds.some((id) => !stableNonemptyString(id)) ||
    new Set(attempt.artifactIds).size !== attempt.artifactIds.length ||
    !Number.isSafeInteger(attempt.selectedFileCount) ||
    attempt.selectedFileCount !== attempt.intakeDescriptors.length ||
    !Number.isSafeInteger(attempt.processedFileCount) ||
    attempt.processedFileCount < 0 ||
    attempt.processedFileCount !== attempt.fileResults.length ||
    attempt.processedFileCount > attempt.selectedFileCount ||
    attempt.artifactIds.length > attempt.selectedFileCount ||
    !Number.isSafeInteger(attempt.recoveredUniqueObjectCount) ||
    attempt.recoveredUniqueObjectCount < 0 ||
    !Number.isSafeInteger(attempt.repairedRelationshipCount) ||
    attempt.repairedRelationshipCount < 0 ||
    !Number.isSafeInteger(attempt.retainedExistingObjectCount) ||
    attempt.retainedExistingObjectCount < 0 ||
    !Number.isSafeInteger(attempt.corroboratedExistingObjectCount) ||
    attempt.corroboratedExistingObjectCount < 0 ||
    !Array.isArray(attempt.retainedExistingObjects) ||
    attempt.retainedExistingObjects.length !== attempt.retainedExistingObjectCount ||
    attempt.retainedExistingObjects.some(
      (entry) =>
        !entry ||
        typeof entry !== 'object' ||
        !stableNonemptyString((entry as { stableId?: unknown }).stableId) ||
        typeof (entry as { name?: unknown }).name !== 'string'
    ) ||
    new Set(attempt.retainedExistingObjects.map((entry) => entry.stableId)).size !==
      attempt.retainedExistingObjects.length ||
    !isValidVersionConflictResolution(attempt.versionConflictResolution) ||
    (attempt.pendingImportDecision !== null &&
      !isPendingImportDecision(attempt.pendingImportDecision)) ||
    (attempt.state === 'awaiting_conflict_resolution' ||
      (attempt.state === 'failed' && attempt.resumeState === 'awaiting_conflict_resolution')) !==
      (attempt.pendingImportDecision !== null) ||
    (attempt.pendingImportDecision === null) !==
      (attempt.pendingImportDecisionResumeState === null) ||
    (attempt.pendingImportDecision?.kind === 'provider_version_conflict') !==
      (attempt.versionConflictResolution.kind === 'awaiting_choice') ||
    !Number.isFinite(Date.parse(attempt.createdAt)) ||
    !Number.isFinite(Date.parse(attempt.updatedAt)) ||
    Date.parse(attempt.updatedAt) < Date.parse(attempt.createdAt)
  ) {
    throw new Error('Linked-item recovery attempt is invalid.');
  }
  const resultArtifactIds = new Set<string>();
  for (const [index, result] of attempt.fileResults.entries()) {
    const record = requireRecord(result, 'Linked-item recovery file result');
    assertExactRecordKeys(
      record,
      ['artifactId', 'failure', 'fileIndex', 'outcome'],
      'Linked-item recovery file result'
    );
    if (
      result.fileIndex !== index ||
      !['accepted', 'duplicate', 'rejected'].includes(result.outcome)
    ) {
      throw new Error('Linked-item recovery file result is invalid.');
    }
    if (result.outcome === 'rejected') {
      if (result.artifactId !== null || result.failure === null) {
        throw new Error('Rejected linked-item recovery file result is invalid.');
      }
      assertValidLinkedItemRecoverySafeFailure(result.failure);
    } else {
      if (!stableNonemptyString(result.artifactId) || result.failure !== null) {
        throw new Error('Accepted linked-item recovery file result is invalid.');
      }
      resultArtifactIds.add(result.artifactId);
    }
  }
  if (
    resultArtifactIds.size !== attempt.artifactIds.length ||
    attempt.artifactIds.some((artifactId) => !resultArtifactIds.has(artifactId))
  ) {
    throw new Error('Linked-item recovery file results do not match accepted artifacts.');
  }
  if (attempt.recoveryPlan === null) {
    if (attempt.mode !== 'workspace_append') {
      throw new Error('A linked-item recovery attempt requires a recovery plan.');
    }
  } else {
    assertValidLinkedItemRecoveryPlan(attempt.recoveryPlan);
  }
  for (const descriptor of attempt.intakeDescriptors) {
    assertValidLinkedItemRecoveryIntakeDescriptor(descriptor);
  }
  if (attempt.state === 'failed') {
    if (!attempt.resumeState || !attempt.safeFailure || attempt.completedAt !== null) {
      throw new Error(`Failed linked-item recovery attempt ${attempt.id} is not resumable.`);
    }
    assertValidLinkedItemRecoverySafeFailure(attempt.safeFailure);
    return;
  }
  if (attempt.resumeState !== null || attempt.safeFailure !== null) {
    throw new Error(`Active linked-item recovery attempt ${attempt.id} contains failure state.`);
  }
  if (attempt.state === 'completed') {
    if (
      attempt.completedAt === null ||
      !Number.isFinite(Date.parse(attempt.completedAt)) ||
      Date.parse(attempt.completedAt) !== Date.parse(attempt.updatedAt) ||
      attempt.processedFileCount !== attempt.selectedFileCount
    ) {
      throw new Error(`Completed linked-item recovery attempt ${attempt.id} is invalid.`);
    }
  } else if (attempt.completedAt !== null) {
    throw new Error(`Active linked-item recovery attempt ${attempt.id} cannot be completed.`);
  }
}

function isValidVersionConflictResolution(
  candidate: unknown
): candidate is LinkedItemRecoveryVersionConflictResolution {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
  const resolution = candidate as Record<string, unknown>;
  if (resolution.kind === 'none') {
    return Object.keys(resolution).length === 1;
  }
  if (resolution.kind === 'awaiting_choice') {
    return Object.keys(resolution).length === 2 && isValidVersionConflict(resolution.firstConflict);
  }
  if (resolution.kind !== 'resolved') return false;
  if (
    Object.keys(resolution).length !== 3 ||
    (resolution.policy !== 'keep_existing' && resolution.policy !== 'use_incoming') ||
    !Array.isArray(resolution.conflicts) ||
    resolution.conflicts.length === 0 ||
    resolution.conflicts.some((conflict) => !isValidVersionConflict(conflict))
  ) {
    return false;
  }
  const conflicts = resolution.conflicts as readonly LinkedItemRecoveryVersionConflict[];
  return (
    new Set(conflicts.map((conflict) => conflict.sourceObjectId)).size === conflicts.length &&
    new Set(conflicts.map((conflict) => conflict.stableId)).size === conflicts.length
  );
}

function isValidVersionConflict(
  candidate: unknown
): candidate is LinkedItemRecoveryVersionConflict {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
  const conflict = candidate as Record<string, unknown>;
  return (
    Object.keys(conflict).length === 4 &&
    stableNonemptyString(conflict.sourceObjectId) &&
    stableNonemptyString(conflict.stableId) &&
    typeof conflict.name === 'string' &&
    (conflict.expectedPriorScientificContentSha256 === null ||
      (typeof conflict.expectedPriorScientificContentSha256 === 'string' &&
        SHA256_REF.test(conflict.expectedPriorScientificContentSha256)))
  );
}

function assertLinkedItemRecoveryAttemptUpdate(
  existing: LinkedItemRecoveryAttempt,
  next: LinkedItemRecoveryAttempt
): void {
  if (JSON.stringify(existing) === JSON.stringify(next)) return;
  if (
    existing.id !== next.id ||
    existing.runId !== next.runId ||
    existing.schema !== next.schema ||
    existing.createdAt !== next.createdAt ||
    existing.selectedFileCount !== next.selectedFileCount ||
    existing.mode !== next.mode ||
    !isDeepStrictEqual(existing.bestEffortFallback, next.bestEffortFallback) ||
    (existing.sourceClaimsSha256 !== undefined &&
      existing.sourceClaimsSha256 !== next.sourceClaimsSha256) ||
    !isDeepStrictEqual(existing.recoveryPlan, next.recoveryPlan) ||
    JSON.stringify(existing.intakeDescriptors) !== JSON.stringify(next.intakeDescriptors)
  ) {
    throw new Error(`Linked-item recovery attempt ${existing.id} changed immutable authority.`);
  }
  if (
    Date.parse(next.updatedAt) <= Date.parse(existing.updatedAt) ||
    next.processedFileCount < existing.processedFileCount ||
    next.recoveredUniqueObjectCount < existing.recoveredUniqueObjectCount ||
    next.repairedRelationshipCount < existing.repairedRelationshipCount ||
    next.retainedExistingObjectCount < existing.retainedExistingObjectCount ||
    next.corroboratedExistingObjectCount < existing.corroboratedExistingObjectCount ||
    next.retainedExistingObjects.length < existing.retainedExistingObjects.length ||
    existing.artifactIds.some((id, index) => next.artifactIds[index] !== id) ||
    existing.fileResults.some(
      (result, index) => !isDeepStrictEqual(result, next.fileResults[index])
    )
  ) {
    throw new Error(`Linked-item recovery attempt ${existing.id} did not advance monotonically.`);
  }
  if (existing.state === 'completed' || existing.state === 'failed') {
    throw new Error(`Terminal linked-item recovery attempt ${existing.id} is immutable.`);
  }
  const stateAllowed = LINKED_ITEM_RECOVERY_TRANSITIONS[existing.state].has(next.state);
  if (!stateAllowed) {
    throw new Error(
      `Linked-item recovery attempt ${existing.id} cannot transition from ${existing.state} to ${next.state}.`
    );
  }
  assertVersionConflictResolutionUpdate(
    existing.id,
    existing.versionConflictResolution,
    next.versionConflictResolution
  );
  assertPendingImportDecisionUpdate(existing, next);
}

function assertPendingImportDecisionUpdate(
  existing: LinkedItemRecoveryAttempt,
  next: LinkedItemRecoveryAttempt
): void {
  const previous = existing.pendingImportDecision;
  const current = next.pendingImportDecision;
  if (previous === null && current === null) return;
  if (previous === null && current !== null) {
    if (next.state === 'awaiting_conflict_resolution') return;
  } else if (previous !== null && current !== null) {
    if (
      isDeepStrictEqual(previous, current) &&
      existing.pendingImportDecisionResumeState === next.pendingImportDecisionResumeState
    ) {
      return;
    }
  } else if (
    previous !== null &&
    current === null &&
    next.state === existing.pendingImportDecisionResumeState
  ) {
    return;
  }
  throw new Error(
    `Linked-item recovery attempt ${existing.id} changed its pending import decision.`
  );
}

function assertVersionConflictResolutionUpdate(
  attemptId: string,
  existing: LinkedItemRecoveryVersionConflictResolution,
  next: LinkedItemRecoveryVersionConflictResolution
): void {
  if (existing.kind === 'none') {
    if (next.kind === 'none' || next.kind === 'awaiting_choice') return;
  } else if (existing.kind === 'awaiting_choice') {
    if (
      (next.kind === 'awaiting_choice' &&
        isDeepStrictEqual(existing.firstConflict, next.firstConflict)) ||
      (next.kind === 'resolved' && isDeepStrictEqual(existing.firstConflict, next.conflicts[0]))
    ) {
      return;
    }
  } else if (
    next.kind === 'resolved' &&
    next.policy === existing.policy &&
    existing.conflicts.every((conflict, index) =>
      isDeepStrictEqual(conflict, next.conflicts[index])
    )
  ) {
    return;
  }
  throw new Error(
    `Linked-item recovery attempt ${attemptId} changed its version-conflict decision.`
  );
}

function assertValidLinkedItemRecoveryPlan(plan: ValidationLinkedItemRecoveryEvidence): void {
  const record = requireRecord(plan, 'Linked-item recovery plan');
  assertExactRecordKeys(
    record,
    [
      'attempts',
      'folderCount',
      'folders',
      'organizationBaseUrl',
      'recoveredUniqueObjectCount',
      'relationshipCount',
      'remainingRelationshipCount',
      'remainingUniqueObjectCount',
      'repairedRelationshipCount',
      'schema',
      'targets',
      'uniqueTargetCount',
    ],
    'Linked-item recovery plan'
  );
  if (
    plan.schema !== 'dnaforge.benchling.linked-item-recovery-validation.v1' ||
    !safeRecoveryUrl(plan.organizationBaseUrl) ||
    !Array.isArray(plan.folders) ||
    !Array.isArray(plan.targets) ||
    !Array.isArray(plan.attempts) ||
    !nonnegativeSafeInteger(plan.relationshipCount) ||
    !nonnegativeSafeInteger(plan.uniqueTargetCount) ||
    !nonnegativeSafeInteger(plan.folderCount) ||
    !nonnegativeSafeInteger(plan.recoveredUniqueObjectCount) ||
    !nonnegativeSafeInteger(plan.remainingUniqueObjectCount) ||
    !nonnegativeSafeInteger(plan.repairedRelationshipCount) ||
    !nonnegativeSafeInteger(plan.remainingRelationshipCount) ||
    plan.uniqueTargetCount !== plan.targets.length ||
    plan.folderCount !== plan.folders.length ||
    plan.recoveredUniqueObjectCount + plan.remainingUniqueObjectCount !== plan.uniqueTargetCount ||
    plan.repairedRelationshipCount + plan.remainingRelationshipCount !== plan.relationshipCount
  ) {
    throw new Error('Linked-item recovery plan is invalid.');
  }

  const folderIds = new Set<string>();
  for (const folder of plan.folders) {
    const folderRecord = requireRecord(folder, 'Linked-item recovery folder');
    assertExactRecordKeys(
      folderRecord,
      [
        'countsByType',
        'name',
        'recoveredTargetCount',
        'relationshipCount',
        'sourceId',
        'sourceUrl',
        'targetCount',
      ],
      'Linked-item recovery folder'
    );
    const counts = requireRecord(folder.countsByType, 'Linked-item recovery folder counts');
    assertExactRecordKeys(
      counts,
      ['dna_rna_sequence', 'other', 'protein', 'protocol'],
      'Linked-item recovery folder counts'
    );
    const countValues = [
      folder.countsByType.dna_rna_sequence,
      folder.countsByType.other,
      folder.countsByType.protein,
      folder.countsByType.protocol,
    ];
    if (
      !stableNonemptyString(folder.sourceId) ||
      folderIds.has(folder.sourceId) ||
      !stableNonemptyString(folder.name) ||
      !safeRecoveryUrl(folder.sourceUrl) ||
      !nonnegativeSafeInteger(folder.targetCount) ||
      !nonnegativeSafeInteger(folder.relationshipCount) ||
      !nonnegativeSafeInteger(folder.recoveredTargetCount) ||
      folder.recoveredTargetCount > folder.targetCount ||
      !countValues.every(nonnegativeSafeInteger) ||
      countValues.reduce((sum, value) => sum + value, 0) !== folder.targetCount
    ) {
      throw new Error('Linked-item recovery folder is invalid.');
    }
    folderIds.add(folder.sourceId);
  }

  const targetIds = new Set<string>();
  const relationshipIds = new Set<string>();
  for (const target of plan.targets) {
    const targetRecord = requireRecord(target, 'Linked-item recovery target');
    assertExactRecordKeys(
      targetRecord,
      [
        'folderId',
        'name',
        'objectType',
        'recovered',
        'relationshipCount',
        'relationshipIds',
        'sourceId',
        'sourceUrl',
      ],
      'Linked-item recovery target'
    );
    if (
      !stableNonemptyString(target.sourceId) ||
      targetIds.has(target.sourceId) ||
      !stableNonemptyString(target.name) ||
      !safeRecoveryUrl(target.sourceUrl) ||
      !['dna_rna_sequence', 'protein', 'protocol', 'other'].includes(target.objectType) ||
      !stableNonemptyString(target.folderId) ||
      !folderIds.has(target.folderId) ||
      !Array.isArray(target.relationshipIds) ||
      !nonnegativeSafeInteger(target.relationshipCount) ||
      target.relationshipCount !== target.relationshipIds.length ||
      typeof target.recovered !== 'boolean' ||
      target.relationshipIds.some(
        (relationshipId: string) =>
          !stableNonemptyString(relationshipId) || relationshipIds.has(relationshipId)
      )
    ) {
      throw new Error('Linked-item recovery target is invalid.');
    }
    targetIds.add(target.sourceId);
    for (const relationshipId of target.relationshipIds as readonly string[]) {
      relationshipIds.add(relationshipId);
    }
  }
  if (
    relationshipIds.size !== plan.relationshipCount ||
    [...targetIds].filter(
      (targetId) => plan.targets.find((target) => target.sourceId === targetId)?.recovered
    ).length !== plan.recoveredUniqueObjectCount
  ) {
    throw new Error('Linked-item recovery target counts are invalid.');
  }

  const attemptIds = new Set<string>();
  for (const attempt of plan.attempts) {
    const attemptRecord = requireRecord(attempt, 'Linked-item recovery plan attempt');
    assertExactRecordKeys(
      attemptRecord,
      [
        'acceptedFileCount',
        'attemptId',
        'completedAt',
        'duplicateFileCount',
        'outcome',
        'rejectedFileCount',
        'recoveredTargetCount',
        'repairedRelationshipCount',
        'selectedFileCount',
      ],
      'Linked-item recovery plan attempt'
    );
    if (
      !stableNonemptyString(attempt.attemptId) ||
      attemptIds.has(attempt.attemptId) ||
      !nonnegativeSafeInteger(attempt.selectedFileCount) ||
      !nonnegativeSafeInteger(attempt.acceptedFileCount) ||
      !nonnegativeSafeInteger(attempt.duplicateFileCount) ||
      !nonnegativeSafeInteger(attempt.rejectedFileCount) ||
      attempt.acceptedFileCount > attempt.selectedFileCount ||
      attempt.duplicateFileCount > attempt.selectedFileCount ||
      attempt.rejectedFileCount > attempt.selectedFileCount ||
      attempt.acceptedFileCount + attempt.duplicateFileCount + attempt.rejectedFileCount !==
        attempt.selectedFileCount ||
      !nonnegativeSafeInteger(attempt.recoveredTargetCount) ||
      !nonnegativeSafeInteger(attempt.repairedRelationshipCount) ||
      !['completed', 'partial', 'failed'].includes(attempt.outcome) ||
      !Number.isFinite(Date.parse(attempt.completedAt))
    ) {
      throw new Error('Linked-item recovery plan attempt is invalid.');
    }
    attemptIds.add(attempt.attemptId);
  }
}

function safeRecoveryUrl(value: unknown): value is string {
  if (!stableNonemptyString(value)) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === ''
    );
  } catch {
    return false;
  }
}

function nonnegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function assertValidLinkedItemRecoverySafeFailure(failure: LinkedItemRecoverySafeFailure): void {
  const record = requireRecord(failure, 'Linked-item recovery safe failure');
  assertExactRecordKeys(
    record,
    [
      'code',
      'message',
      'retryable',
      ...(record.bestEffortFallbackSources === undefined ? [] : ['bestEffortFallbackSources']),
    ],
    'Linked-item recovery safe failure'
  );
  if (
    ![
      'copy_failed',
      'source_unavailable',
      'unsafe_archive',
      'decode_failed',
      'target_mismatch',
      'projection_failed',
      'validation_failed',
      'internal',
    ].includes(failure.code) ||
    !stableNonemptyString(failure.message) ||
    failure.message.length > 1_024 ||
    typeof failure.retryable !== 'boolean' ||
    (failure.bestEffortFallbackSources !== undefined &&
      !validLinkedItemFallbackSources(failure.bestEffortFallbackSources))
  ) {
    throw new Error('Linked-item recovery safe failure is invalid.');
  }
}

function validLinkedItemFallbackSources(
  candidate: unknown
): candidate is readonly LinkedItemBestEffortFallbackSource[] {
  if (!Array.isArray(candidate) || candidate.length === 0) return false;
  const seenSha = new Set<string>();
  for (const value of candidate) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    if (
      Object.keys(record).sort().join(',') !== 'entryPaths,zipSha256' ||
      typeof record.zipSha256 !== 'string' ||
      !SHA256_REF.test(record.zipSha256) ||
      seenSha.has(record.zipSha256) ||
      !Array.isArray(record.entryPaths) ||
      record.entryPaths.length === 0 ||
      record.entryPaths.some(
        (path: unknown) => typeof path !== 'string' || !isSafeWorkspaceRelativePath(path)
      ) ||
      new Set(record.entryPaths).size !== record.entryPaths.length
    )
      return false;
    seenSha.add(record.zipSha256);
  }
  return true;
}

function parseImportDecision(bodyJson: string): ImportDecision {
  const candidate = JSON.parse(bodyJson) as unknown;
  assertValidImportDecision(candidate);
  return candidate;
}

function assertValidImportDecision(candidate: unknown): asserts candidate is ImportDecision {
  const decision = requireRecord(candidate, 'Import decision');
  if (decision.kind === 'registry_table_mapping') {
    parseRegistryTableMappingDecision(decision);
    return;
  }
  if (decision.kind === 'provider_version_conflict') {
    assertExactRecordKeys(decision, ['kind', 'policy'], 'Provider version conflict decision');
    if (decision.policy !== 'keep_existing' && decision.policy !== 'use_incoming') {
      throw new Error('Provider version conflict decision policy is invalid.');
    }
    return;
  }
  if (decision.kind === 'unbound_exact_match') {
    assertExactRecordKeys(
      decision,
      [
        'candidateEntityId',
        'expectedBindingState',
        'expectedCandidateScientificSha256',
        'kind',
        'policy',
        'sourceObjectId',
      ],
      'Unbound exact-match decision'
    );
    if (
      !stableNonemptyString(decision.sourceObjectId) ||
      !stableNonemptyString(decision.candidateEntityId) ||
      !SHA256_REF.test(String(decision.expectedCandidateScientificSha256)) ||
      decision.expectedBindingState !== 'unbound' ||
      (decision.policy !== 'link_existing' && decision.policy !== 'import_separate')
    ) {
      throw new Error('Unbound exact-match decision is invalid.');
    }
    return;
  }
  if (decision.kind === 'structural_path_conflict') {
    assertExactRecordKeys(
      decision,
      ['expectedExistingState', 'kind', 'policy', 'relativePath'],
      'Structural path conflict decision'
    );
    if (
      !stableNonemptyString(decision.relativePath) ||
      !isSafeWorkspaceRelativePath(decision.relativePath)
    ) {
      throw new Error('Structural path conflict decision relative path is invalid.');
    }
    assertValidExistingPathFingerprint(decision.expectedExistingState);
    if (
      decision.policy !== 'rename_incoming' &&
      decision.policy !== 'replace_existing' &&
      decision.policy !== 'cancel_import'
    ) {
      throw new Error('Structural path conflict decision policy is invalid.');
    }
    return;
  }
  throw new Error('Import decision kind is invalid.');
}

function assertValidExistingPathFingerprint(
  candidate: unknown
): asserts candidate is ExistingPathFingerprint {
  const fingerprint = requireRecord(candidate, 'Existing path fingerprint');
  if (fingerprint.kind === 'file') {
    assertExactRecordKeys(
      fingerprint,
      ['kind', 'sha256', 'sizeBytes'],
      'Existing file fingerprint'
    );
    if (
      !SHA256_REF.test(String(fingerprint.sha256)) ||
      !nonnegativeSafeInteger(fingerprint.sizeBytes)
    ) {
      throw new Error('Existing file fingerprint is invalid.');
    }
    return;
  }
  if (fingerprint.kind === 'directory') {
    assertExactRecordKeys(fingerprint, ['kind', 'treeSha256'], 'Existing directory fingerprint');
    if (!SHA256_REF.test(String(fingerprint.treeSha256))) {
      throw new Error('Existing directory fingerprint is invalid.');
    }
    return;
  }
  throw new Error('Existing path fingerprint kind is invalid.');
}

function assertValidLinkedItemRecoveryIntakeDescriptor(
  descriptor: LocalBenchlingExportIntakeDescriptor
): void {
  if (
    !descriptor ||
    descriptor.schema !== 'dnaforge.benchling.local-export-intake.v1' ||
    descriptor.format !== 'zip' ||
    !stableNonemptyString(descriptor.sourcePath) ||
    !stableNonemptyString(descriptor.logicalFilename) ||
    !Number.isFinite(Date.parse(descriptor.selectedAt)) ||
    !Number.isSafeInteger(descriptor.plannedCopyBytes) ||
    descriptor.plannedCopyBytes < 0 ||
    !Array.isArray(descriptor.plannedResources) ||
    descriptor.plannedResources.length !== 0 ||
    !descriptor.sourceIdentity ||
    !stableNonemptyString(descriptor.sourceIdentity.deviceId) ||
    !stableNonemptyString(descriptor.sourceIdentity.inode) ||
    !Number.isSafeInteger(descriptor.sourceIdentity.sizeBytes) ||
    descriptor.sourceIdentity.sizeBytes < 0 ||
    !stableNonemptyString(descriptor.sourceIdentity.modifiedTimeNs) ||
    !stableNonemptyString(descriptor.sourceIdentity.changedTimeNs)
  ) {
    throw new Error('Linked-item recovery intake descriptor is invalid.');
  }
}

function withLinkedItemRecoveryAttemptDefaults(candidate: unknown): unknown {
  const record = requireRecord(candidate, 'Linked-item recovery attempt');
  const withMode = record.mode === undefined ? { ...record, mode: 'linked_item_recovery' } : record;
  const withRetained =
    withMode.retainedExistingObjectCount === undefined
      ? { ...withMode, retainedExistingObjectCount: 0 }
      : withMode;
  const withObjects =
    withRetained.retainedExistingObjects === undefined
      ? { ...withRetained, retainedExistingObjects: [] }
      : withRetained;
  const withCorroborated =
    withObjects.corroboratedExistingObjectCount === undefined
      ? { ...withObjects, corroboratedExistingObjectCount: 0 }
      : withObjects;
  const withPending =
    withCorroborated.pendingImportDecision === undefined
      ? {
          ...withCorroborated,
          pendingImportDecision:
            withCorroborated.versionConflictResolution &&
            typeof withCorroborated.versionConflictResolution === 'object' &&
            !Array.isArray(withCorroborated.versionConflictResolution) &&
            (withCorroborated.versionConflictResolution as Record<string, unknown>).kind ===
              'awaiting_choice'
              ? legacyProviderPendingImportDecision(withCorroborated.versionConflictResolution)
              : null,
        }
      : withCorroborated;
  const withPendingResume =
    withPending.pendingImportDecisionResumeState === undefined
      ? {
          ...withPending,
          pendingImportDecisionResumeState:
            withPending.pendingImportDecision === null ? null : 'parsing',
        }
      : withPending;
  return {
    ...withPendingResume,
    versionConflictResolution:
      withPendingResume.versionConflictResolution === undefined
        ? { kind: 'none' }
        : withVersionConflictHashDefaults(withPendingResume.versionConflictResolution),
  };
}

function withVersionConflictHashDefaults(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const resolution = value as Record<string, unknown>;
  if (resolution.kind === 'awaiting_choice') {
    return {
      ...resolution,
      firstConflict: withVersionConflictHashDefault(resolution.firstConflict),
    };
  }
  if (resolution.kind === 'resolved' && Array.isArray(resolution.conflicts)) {
    return {
      ...resolution,
      conflicts: resolution.conflicts.map(withVersionConflictHashDefault),
    };
  }
  return value;
}

function withVersionConflictHashDefault(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const conflict = value as Record<string, unknown>;
  return conflict.expectedPriorScientificContentSha256 === undefined
    ? { ...conflict, expectedPriorScientificContentSha256: null }
    : conflict;
}

function legacyProviderPendingImportDecision(value: unknown): PendingImportDecision | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const firstConflict = (value as { firstConflict?: unknown }).firstConflict;
  if (!firstConflict || typeof firstConflict !== 'object' || Array.isArray(firstConflict)) {
    return null;
  }
  const conflict = firstConflict as Record<string, unknown>;
  if (
    !stableNonemptyString(conflict.sourceObjectId) ||
    !stableNonemptyString(conflict.stableId) ||
    typeof conflict.name !== 'string'
  ) {
    return null;
  }
  return {
    kind: 'provider_version_conflict',
    conflicts: [
      {
        sourceObjectId: conflict.sourceObjectId,
        stableId: conflict.stableId,
        displayName: conflict.name,
      },
    ],
  };
}

function parseLinkedItemRecoveryAttemptRow(
  row: LinkedItemRecoveryAttemptSqliteRow
): LinkedItemRecoveryAttempt {
  const attempt = withLinkedItemRecoveryAttemptDefaults(JSON.parse(row.body_json));
  assertValidLinkedItemRecoveryAttempt(attempt);
  if (
    row.id !== attempt.id ||
    row.run_id !== attempt.runId ||
    row.state !== attempt.state ||
    row.updated_at !== attempt.updatedAt
  ) {
    throw new Error(`Linked-item recovery attempt ${row.id} SQLite correlation is invalid.`);
  }
  return attempt;
}

function assertValidLinkedItemRecoveryArtifact(
  candidate: unknown
): asserts candidate is LinkedItemRecoveryArtifact {
  const record = requireRecord(candidate, 'Linked-item recovery artifact');
  const commonValid =
    stableNonemptyString(record.id) &&
    stableNonemptyString(record.runId) &&
    stableNonemptyString(record.attemptId) &&
    Number.isSafeInteger(record.fileIndex) &&
    Number(record.fileIndex) >= 0;
  if (!commonValid) throw new Error('Linked-item recovery artifact is invalid.');
  if (record.schema === 'dnaforge.benchling.linked-item-recovery-source.v2') {
    assertExactRecordKeys(
      record,
      [
        'attemptId',
        'externalZipEntries',
        'externalZipSource',
        'fileIndex',
        'id',
        'runId',
        'schema',
      ],
      'Linked-item recovery external source'
    );
    const source = requireRecord(record.externalZipSource, 'Linked-item recovery ZIP source');
    if (
      source.schema !== 'dnaforge.benchling.external-zip-source.v1' ||
      !stableNonemptyString(source.sourceId) ||
      !stableNonemptyString(source.originalPath) ||
      !stableNonemptyString(source.displayName) ||
      !SHA256_REF.test(String(source.zipSha256)) ||
      !nonnegativeSafeInteger(source.sizeBytes) ||
      !Number.isFinite(Date.parse(String(source.selectedAt))) ||
      !Array.isArray(record.externalZipEntries)
    ) {
      throw new Error('Linked-item recovery external source is invalid.');
    }
    for (const candidateEntry of record.externalZipEntries) {
      const entry = requireRecord(candidateEntry, 'Linked-item recovery ZIP entry');
      if (
        entry.schema !== 'dnaforge.benchling.external-zip-entry.v1' ||
        entry.sourceId !== source.sourceId ||
        !stableNonemptyString(entry.sourceObjectId) ||
        !stableNonemptyString(entry.entryPath) ||
        !SHA256_REF.test(String(entry.entrySha256)) ||
        !nonnegativeSafeInteger(entry.sizeBytes) ||
        !(entry.mediaType === null || stableNonemptyString(entry.mediaType)) ||
        !['source-record', 'attachment'].includes(String(entry.role))
      ) {
        throw new Error('Linked-item recovery external ZIP entry is invalid.');
      }
    }
    return;
  }
  assertExactRecordKeys(
    record,
    ['artifact', 'attemptId', 'fileIndex', 'id', 'runId', 'schema'],
    'Linked-item recovery artifact'
  );
  const value = record as Extract<
    LinkedItemRecoveryArtifact,
    { schema: 'dnaforge.benchling.linked-item-recovery-artifact.v1' }
  >;
  const artifact = value.artifact;
  if (
    value.schema !== 'dnaforge.benchling.linked-item-recovery-artifact.v1' ||
    !artifact ||
    artifact.schema !== 'dnaforge.benchling.local-export-artifact.v1' ||
    artifact.format !== 'zip' ||
    !stableNonemptyString(artifact.logicalFilename) ||
    !SHA256_REF.test(artifact.sha256) ||
    !Number.isSafeInteger(artifact.sizeBytes) ||
    artifact.sizeBytes < 0 ||
    !stableNonemptyString(artifact.immutableLocalPath) ||
    !Number.isFinite(Date.parse(artifact.capturedAt)) ||
    !artifact.archive ||
    !Array.isArray(artifact.resources) ||
    artifact.resources.length !== 0
  ) {
    throw new Error('Linked-item recovery artifact is invalid.');
  }
  for (const count of [
    artifact.archive.entryCount,
    artifact.archive.totalCompressedEntryBytes,
    artifact.archive.totalUncompressedEntryBytes,
  ]) {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error(`Linked-item recovery artifact ${value.id} archive counts are invalid.`);
    }
  }
}

function parseLinkedItemRecoveryArtifactRow(
  row: LinkedItemRecoveryArtifactSqliteRow
): LinkedItemRecoveryArtifact {
  const artifact = JSON.parse(row.body_json) as LinkedItemRecoveryArtifact;
  assertValidLinkedItemRecoveryArtifact(artifact);
  if (
    row.id !== artifact.id ||
    row.run_id !== artifact.runId ||
    row.attempt_id !== artifact.attemptId ||
    row.sha256 !== linkedItemRecoveryArtifactSha256(artifact)
  ) {
    throw new Error(`Linked-item recovery artifact ${row.id} SQLite correlation is invalid.`);
  }
  return artifact;
}

function assertValidLinkedItemRecoveryCapture(
  candidate: unknown
): asserts candidate is LinkedItemRecoveryCapture {
  const record = requireRecord(candidate, 'Linked-item recovery capture');
  assertExactRecordKeys(
    record,
    [
      'artifactId',
      'attemptId',
      'capturedAt',
      'id',
      'runId',
      'schema',
      'snapshotPartId',
      'sourceObjectId',
      'sourceScientificContentSha256',
      'sourceStableId',
      ...(record.sourceFolderMemberships === undefined ? [] : ['sourceFolderMemberships']),
    ],
    'Linked-item recovery capture'
  );
  const capture = record as LinkedItemRecoveryCapture;
  if (capture.sourceFolderMemberships !== undefined)
    validateNativeSourceFolderMemberships(capture.sourceFolderMemberships, capture.runId);
  if (
    capture.schema !== 'dnaforge.benchling.linked-item-recovery-capture.v1' ||
    !stableNonemptyString(capture.id) ||
    !stableNonemptyString(capture.runId) ||
    !stableNonemptyString(capture.attemptId) ||
    !stableNonemptyString(capture.artifactId) ||
    !stableNonemptyString(capture.sourceObjectId) ||
    !stableNonemptyString(capture.sourceStableId) ||
    !SHA256_REF.test(capture.sourceScientificContentSha256) ||
    !stableNonemptyString(capture.snapshotPartId) ||
    !Number.isFinite(Date.parse(capture.capturedAt))
  ) {
    throw new Error('Linked-item recovery capture is invalid.');
  }
}

function parseLinkedItemRecoveryCaptureRow(
  row: LinkedItemRecoveryCaptureSqliteRow
): LinkedItemRecoveryCapture {
  const capture = JSON.parse(row.body_json) as LinkedItemRecoveryCapture;
  assertValidLinkedItemRecoveryCapture(capture);
  if (
    row.id !== capture.id ||
    row.run_id !== capture.runId ||
    row.attempt_id !== capture.attemptId ||
    row.artifact_id !== capture.artifactId ||
    row.source_object_id !== capture.sourceObjectId ||
    row.snapshot_part_id !== capture.snapshotPartId
  ) {
    throw new Error(`Linked-item recovery capture ${row.id} SQLite correlation is invalid.`);
  }
  return capture;
}

function assertValidWorkspaceAppendHierarchyCapture(
  candidate: unknown
): asserts candidate is WorkspaceAppendHierarchyCapture {
  const record = requireRecord(candidate, 'Workspace append hierarchy capture');
  assertExactRecordKeys(
    record,
    [
      'artifactId',
      'artifactSha256',
      'attemptId',
      'capturedAt',
      'destinationRootSourceId',
      'folders',
      'id',
      'memberships',
      'runId',
      'schema',
      'zipRootName',
    ],
    'Workspace append hierarchy capture'
  );
  const capture = record as WorkspaceAppendHierarchyCapture;
  if (
    capture.schema !== 'dnaforge.benchling.workspace-append-hierarchy-capture.v1' ||
    !stableNonemptyString(capture.id) ||
    !stableNonemptyString(capture.runId) ||
    !stableNonemptyString(capture.attemptId) ||
    !stableNonemptyString(capture.artifactId) ||
    !SHA256_REF.test(capture.artifactSha256) ||
    !stableNonemptyString(capture.destinationRootSourceId) ||
    !safeNormalizedFolderSegment(capture.zipRootName) ||
    !Array.isArray(capture.folders) ||
    !Array.isArray(capture.memberships) ||
    !Number.isFinite(Date.parse(capture.capturedAt))
  ) {
    throw new Error('Workspace append hierarchy capture is invalid.');
  }

  const folderIds = new Set<string>();
  const folderPaths = new Set<string>();
  let priorFolderPath = '';
  for (const candidateFolder of capture.folders) {
    const folderRecord = requireRecord(candidateFolder, 'Workspace append hierarchy folder');
    assertExactRecordKeys(
      folderRecord,
      ['archiveRelativePath', 'name', 'parentSourceId', 'sourceId'],
      'Workspace append hierarchy folder'
    );
    const folder = folderRecord as WorkspaceAppendHierarchyFolder;
    const segments = validRelativeFolderPath(folder.archiveRelativePath);
    const parentRelativePath = segments.slice(0, -1).join('/');
    const expectedParentSourceId = parentRelativePath
      ? localBenchlingExportDescendantFolderId(
          capture.destinationRootSourceId,
          `${capture.zipRootName}/${parentRelativePath}`
        )
      : capture.destinationRootSourceId;
    if (
      !stableNonemptyString(folder.sourceId) ||
      !safeNormalizedFolderSegment(folder.name) ||
      folder.name !== segments[segments.length - 1] ||
      !stableNonemptyString(folder.parentSourceId) ||
      folder.parentSourceId !== expectedParentSourceId ||
      folder.sourceId !==
        localBenchlingExportDescendantFolderId(
          capture.destinationRootSourceId,
          `${capture.zipRootName}/${folder.archiveRelativePath}`
        ) ||
      folderIds.has(folder.sourceId) ||
      folderPaths.has(folder.archiveRelativePath) ||
      (priorFolderPath !== '' && priorFolderPath >= folder.archiveRelativePath)
    ) {
      throw new Error('Workspace append hierarchy folder evidence is invalid.');
    }
    folderIds.add(folder.sourceId);
    folderPaths.add(folder.archiveRelativePath);
    priorFolderPath = folder.archiveRelativePath;
  }

  const authorizedFolderIds = new Set([capture.destinationRootSourceId, ...folderIds]);
  const membershipKeys = new Set<string>();
  let priorMembershipKey = '';
  for (const candidateMembership of capture.memberships) {
    const membershipRecord = requireRecord(
      candidateMembership,
      'Workspace append hierarchy membership'
    );
    assertExactRecordKeys(
      membershipRecord,
      ['folderSourceId', 'sourceObjectId'],
      'Workspace append hierarchy membership'
    );
    const membership = membershipRecord as WorkspaceAppendHierarchyMembership;
    const key = `${membership.sourceObjectId}\0${membership.folderSourceId}`;
    if (
      !/^(?:bfi|etr|seq|prtn|prt)_[A-Za-z0-9]+$/u.test(membership.sourceObjectId) ||
      !authorizedFolderIds.has(membership.folderSourceId) ||
      membershipKeys.has(key) ||
      (priorMembershipKey !== '' && priorMembershipKey >= key)
    ) {
      throw new Error('Workspace append hierarchy membership evidence is invalid.');
    }
    membershipKeys.add(key);
    priorMembershipKey = key;
  }
}

function parseWorkspaceAppendHierarchyCaptureRow(
  row: WorkspaceAppendHierarchyCaptureSqliteRow
): WorkspaceAppendHierarchyCapture {
  const capture = JSON.parse(row.body_json) as WorkspaceAppendHierarchyCapture;
  assertValidWorkspaceAppendHierarchyCapture(capture);
  if (
    row.id !== capture.id ||
    row.run_id !== capture.runId ||
    row.attempt_id !== capture.attemptId ||
    row.artifact_id !== capture.artifactId ||
    row.artifact_sha256 !== capture.artifactSha256
  ) {
    throw new Error(`Workspace append hierarchy ${row.id} SQLite correlation is invalid.`);
  }
  return capture;
}

function validRelativeFolderPath(value: unknown): string[] {
  if (typeof value !== 'string' || value !== value.normalize('NFC') || value.startsWith('/')) {
    throw new Error('Workspace append hierarchy folder path is invalid.');
  }
  const segments = value.split('/');
  if (segments.length === 0 || segments.some((segment) => !safeNormalizedFolderSegment(segment))) {
    throw new Error('Workspace append hierarchy folder path is invalid.');
  }
  return segments;
}

function safeNormalizedFolderSegment(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value === value.normalize('NFC') &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !value.includes('\0')
  );
}

function assertValidRecoveredSourceObject(sourceObject: SourceObject): void {
  if (
    !sourceObject ||
    !stableNonemptyString(sourceObject.id) ||
    !stableNonemptyString(sourceObject.stableId) ||
    sourceObject.id !== sourceObject.stableId ||
    !stableNonemptyString(sourceObject.sourceType) ||
    !stableNonemptyString(sourceObject.name) ||
    !stableNonemptyString(sourceObject.sourceUrl) ||
    !Array.isArray(sourceObject.aliases) ||
    sourceObject.aliases.some((value) => typeof value !== 'string') ||
    !Array.isArray(sourceObject.attachmentHashes) ||
    sourceObject.attachmentHashes.some(
      (value) => typeof value !== 'string' || !SHA256_REF.test(value)
    ) ||
    !Array.isArray(sourceObject.memberships) ||
    sourceObject.memberships.some((value) => typeof value !== 'string') ||
    !Array.isArray(sourceObject.relationships) ||
    !sourceObject.metadata ||
    typeof sourceObject.metadata !== 'object' ||
    Array.isArray(sourceObject.metadata) ||
    JSON.stringify(sourceObject) === undefined
  ) {
    throw new Error(`Recovered source object ${String(sourceObject?.id)} is invalid.`);
  }
}

function parseProjectionReceiptRow(row: ProjectionReceiptSqliteRow): ProjectionReceipt {
  const receipt = JSON.parse(row.body_json) as ProjectionReceipt;
  assertProviderTaskPrivacySafe(receipt, `projection receipt ${row.id}`);
  if (
    !stableNonemptyString(receipt.id) ||
    !stableNonemptyString(receipt.runId) ||
    !stableNonemptyString(receipt.sourceObjectId) ||
    !stableNonemptyString(receipt.destinationObjectId) ||
    (receipt.destination?.kind === 'catalog-record'
      ? receipt.destinationPath !== ''
      : !stableNonemptyString(receipt.destinationPath)) ||
    !Number.isFinite(Date.parse(receipt.createdAt)) ||
    row.id !== receipt.id ||
    row.run_id !== receipt.runId ||
    row.source_object_id !== receipt.sourceObjectId ||
    row.destination_object_id !== receipt.destinationObjectId
  ) {
    throw new Error(`Projection receipt ${row.id} SQLite correlation is invalid.`);
  }
  return receipt;
}

function assertValidSnapshotPart(part: SourceSnapshotPart): void {
  if (!part || typeof part !== 'object' || typeof part.id !== 'string' || !part.id.trim()) {
    throw new Error('Snapshot part ID is required.');
  }
  if (typeof part.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(part.sha256)) {
    throw new Error(`Snapshot part ${part.id} requires a lowercase SHA-256 hash.`);
  }
  if (!Number.isSafeInteger(part.sizeBytes) || part.sizeBytes < 0) {
    throw new Error(`Snapshot part ${part.id} size must be a non-negative safe integer.`);
  }
  if (!Number.isFinite(Date.parse(part.capturedAt))) {
    throw new Error(`Snapshot part ${part.id} requires a valid capture timestamp.`);
  }
  if (
    part.supersedesPartId !== null &&
    (typeof part.supersedesPartId !== 'string' || part.supersedesPartId.trim() === '')
  ) {
    throw new Error(`Snapshot part ${part.id} has an invalid superseded part ID.`);
  }
  if (part.supersedesPartId === part.id) {
    throw new Error(`Snapshot part ${part.id} cannot supersede itself.`);
  }
  if (
    part.kind !== 'export_archive' &&
    part.kind !== 'targeted_read' &&
    part.kind !== 'local_export' &&
    part.kind !== 'supplemental_local_export'
  ) {
    throw new Error(`Snapshot part ${part.id} has an invalid kind.`);
  }
  if (part.kind === 'local_export') {
    if (part.sourceJobId !== null || part.sourceObjectId !== null) {
      throw new Error(
        `Local export snapshot part ${part.id} cannot claim a provider job or source object.`
      );
    }
    return;
  }
  if (part.kind === 'export_archive') {
    if (!part.sourceJobId?.trim() || part.sourceObjectId !== null) {
      throw new Error(
        `Export snapshot part ${part.id} requires one source job and no source object.`
      );
    }
    return;
  }
  if (part.sourceJobId !== null || !part.sourceObjectId?.trim()) {
    throw new Error(
      `Object-scoped snapshot part ${part.id} requires one source object and no source job.`
    );
  }
}

function stableNonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

export function assertProviderTaskPrivacySafe(value: unknown, context: string): void {
  const seen = new WeakSet<object>();
  const visit = (candidate: unknown, key: string | null): void => {
    if (typeof candidate === 'string') {
      if (key === 'providerTaskHandleSha256' && !SHA256_REF.test(candidate)) {
        throw new Error(`${context} contains an invalid provider task handle.`);
      }
      if (key === 'receiptId' && LEGACY_PROVIDER_TASK_RECEIPT.test(candidate)) {
        throw new Error(`${context} contains a legacy raw provider task receipt.`);
      }
      if (
        key === 'receiptId' &&
        candidate.startsWith('provider-task:') &&
        !PROVIDER_TASK_RECEIPT.test(candidate)
      ) {
        throw new Error(`${context} contains an invalid provider task receipt.`);
      }
      if (EMBEDDED_PROVIDER_TASK_PRIVATE_FIELD.test(candidate)) {
        throw new Error(`${context} embeds private provider task fields.`);
      }
      if (EMBEDDED_LEGACY_PROVIDER_TASK_RECEIPT.test(candidate)) {
        throw new Error(`${context} embeds a legacy raw provider task receipt.`);
      }
      if (EMBEDDED_PROVIDER_TASK_STATUS_PATH.test(candidate)) {
        throw new Error(`${context} embeds a provider task status path.`);
      }
      return;
    }
    if (!candidate || typeof candidate !== 'object') return;
    if (seen.has(candidate)) throw new Error(`${context} is cyclic.`);
    seen.add(candidate);
    if (Array.isArray(candidate)) {
      for (const item of candidate) visit(item, null);
      seen.delete(candidate);
      return;
    }
    for (const [nestedKey, nestedValue] of Object.entries(candidate)) {
      if (nestedKey === 'providerTaskId' || nestedKey === 'statusPath') {
        throw new Error(`${context} contains a private provider task field.`);
      }
      visit(nestedValue, nestedKey);
    }
    seen.delete(candidate);
  };
  visit(value, null);
}

function parseMigrationTelemetryAttempt(bodyJson: string): BenchlingMigrationAttemptIdentity {
  const value = JSON.parse(bodyJson) as Partial<BenchlingMigrationAttemptIdentity>;
  if (
    value.schema !== 'dnaforge.benchling.telemetry-attempt.v1' ||
    typeof value.attemptId !== 'string' ||
    typeof value.terminalEventId !== 'string' ||
    typeof value.runId !== 'string' ||
    typeof value.sourceAttemptReference !== 'string' ||
    !Number.isSafeInteger(value.attemptSequence) ||
    (value.attemptSequence ?? 0) < 1 ||
    !['initial_import', 'linked_item_recovery', 'workspace_append'].includes(
      value.operation ?? ''
    ) ||
    typeof value.startedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.startedAt))
  ) {
    throw new Error('Persisted migration telemetry attempt is invalid.');
  }
  return value as BenchlingMigrationAttemptIdentity;
}

function parseMigrationTelemetryTerminalReceipt(
  bodyJson: string
): BenchlingMigrationAttemptTerminalReceipt {
  const value = JSON.parse(bodyJson) as Partial<BenchlingMigrationAttemptTerminalReceipt>;
  const identity = value.identity as
    | Partial<BenchlingMigrationAttemptTerminalReceipt['identity']>
    | undefined;
  if (
    value.schema !== 'dnaforge.benchling.telemetry-terminal.v1' ||
    !identity ||
    identity.schema !== 'dnaforge.benchling.telemetry-attempt.v1' ||
    typeof identity.attemptId !== 'string' ||
    typeof identity.terminalEventId !== 'string' ||
    !MIGRATION_TELEMETRY_UUID_RE.test(identity.attemptId) ||
    !MIGRATION_TELEMETRY_UUID_RE.test(identity.terminalEventId) ||
    !Number.isSafeInteger(identity.attemptSequence) ||
    (identity.attemptSequence ?? 0) < 1 ||
    !['initial_import', 'linked_item_recovery', 'workspace_append'].includes(
      identity.operation ?? ''
    ) ||
    typeof identity.startedAt !== 'string' ||
    !Number.isFinite(Date.parse(identity.startedAt)) ||
    !['succeeded', 'failed', 'cancelled_preserved', 'needs_action'].includes(value.outcome ?? '') ||
    typeof value.terminalAt !== 'string' ||
    !Number.isFinite(Date.parse(value.terminalAt)) ||
    !value.counts ||
    !Array.isArray(value.issues)
  ) {
    throw new Error('Persisted migration telemetry terminal receipt is invalid.');
  }
  return value as BenchlingMigrationAttemptTerminalReceipt;
}

const MIGRATION_TELEMETRY_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
