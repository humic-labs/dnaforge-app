import { HANDLER_FAMILIES } from '../shared/file-associations';
import type { AuthorizedProjectFolder } from '../shared/agent-project-scope';
import { UserMessageError } from '@waypoint/user-messages';
import type { PlatformBridge } from './types';
import { googleSheetsUnavailable } from './google-sheets-unavailable';
import { DEFAULT_MCP_HTTP_PORT } from '../shared/mcp-http';
import { unavailableMemoryPressure } from '../shared/memory-pressure-unavailable';
import { HARD_CAP_BYTES } from '../shared/oversized-guard';
import type { SqliteIpcValue } from '../shared/sqlite-ipc';
import { withDurableBrowserSettings } from './durable-browser-settings';
import { createMemoryNotebookPageCommands } from './memory-notebook-pages';
import {
  MockFsModule,
  MockDialogModule,
  MockDatabaseModule,
  getMockGitStatusPorcelain,
  setFileTree,
} from '../test/platform-mocks';
import { isPathInsideAnyBoundary, normalizePathForBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import { STANDARD_SAMPLE_WORKSPACE_MANIFEST } from '../shared/sample-workspace-ipc';
import { ASSEMBLY_COMPILED_BROAD_RASTER_WIRE_V1 } from '../shared/indexed-genome';
import { deriveWorkspaceSyncStatus } from '../shared/cloud-sync-status';
import {
  parseRemoteWorkspaceId,
  parseWorkspaceSyncConflictResolution,
  parseWorkspaceSyncEnabled,
  parseWorkspaceUuid,
  workspaceSyncNotImplemented,
  type WorkspaceSyncStatusEvent,
} from '../shared/workspace-sync-ipc';
import { createBrowserMockBenchlingMigrationBridge } from './browser-mock-benchling-migration';
import { createBrowserMockLimsBridge, resetBrowserMockLimsState } from './browser-mock-lims';
import { createUnavailablePort } from './unavailable-bridge';
import { BUILT_IN_AGENT_PERMISSION_CATALOG } from '../shared/agent-permissions';

type BrowserMockApiEnv = { readonly VITE_API_URL?: string };
const BROWSER_MOCK_UNCONFIGURED_API_URL = 'http://browser-mock-sidecar.test.invalid';
let browserMockSyncSequence = 0;

export function getBrowserMockApiUrl(
  env: BrowserMockApiEnv = import.meta.env as BrowserMockApiEnv
): string {
  return env.VITE_API_URL || BROWSER_MOCK_UNCONFIGURED_API_URL;
}

function browserMockSyncStatus(workspaceUuid: string) {
  return deriveWorkspaceSyncStatus({
    workspaceUuid,
    isManagedWorkspace: false,
    syncEnabled: false,
    remoteWorkspaceId: null,
    currentLocalHeadSha: null,
    latestAckedLocalHeadSha: null,
  });
}

let mockDbInstance: {
  createEntityReference: PlatformBridge['db']['createEntityReference'];
  updateEntityReference: PlatformBridge['db']['updateEntityReference'];
  deleteEntityReference: PlatformBridge['db']['deleteEntityReference'];
  setEntityReferenceWorkspaceRootPathIfMissing: PlatformBridge['db']['setEntityReferenceWorkspaceRootPathIfMissing'];
  recordEntityReferenceRevision: PlatformBridge['db']['recordEntityReferenceRevision'];
  linkCatalogEntities: PlatformBridge['db']['linkCatalogEntities'];
  recordCatalogEvent: PlatformBridge['db']['recordCatalogEvent'];
  updateCatalogEntityPresentation: PlatformBridge['db']['updateCatalogEntityPresentation'];
  writeCatalogWorkspacePlacement: PlatformBridge['db']['writeCatalogWorkspacePlacement'];
  removeCatalogWorkspacePlacement: PlatformBridge['db']['removeCatalogWorkspacePlacement'];
  restoreCatalogProviderBinding: PlatformBridge['db']['restoreCatalogProviderBinding'];
  archiveSupersededNotebookCatalog: PlatformBridge['db']['archiveSupersededNotebookCatalog'];

  ensureSequenceIndex: PlatformBridge['db']['ensureSequenceIndex'];
  rebindCatalogFiles: PlatformBridge['db']['rebindCatalogFiles'];
  clearCatalogProjection: PlatformBridge['db']['clearCatalogProjection'];
  deleteCatalogEntityIfUnbound: PlatformBridge['db']['deleteCatalogEntityIfUnbound'];
  deleteCatalogEntityWithExactBinding: PlatformBridge['db']['deleteCatalogEntityWithExactBinding'];
  ensureWorkspaceOwner: PlatformBridge['db']['ensureWorkspaceOwner'];
  setCatalogFileState: PlatformBridge['db']['setCatalogFileState'];
  refreshCatalogFileFingerprints: PlatformBridge['db']['refreshCatalogFileFingerprints'];
  releaseMissingCatalogFilePath: PlatformBridge['db']['releaseMissingCatalogFilePath'];
  registerWorkspaceFile: PlatformBridge['db']['registerWorkspaceFile'];
  registerCatalogEntity: PlatformBridge['db']['registerCatalogEntity'];
  bindCatalogEntityFile: PlatformBridge['db']['bindCatalogEntityFile'];
  execute: (
    sql: string,
    params?: unknown[]
  ) => Promise<{ changes: number; lastInsertRowid: number }>;
  select: <T>(sql: string, params?: unknown[]) => Promise<T>;
} | null = null;

export { resetBrowserMockLimsState };

async function getMockDb() {
  if (!mockDbInstance) {
    mockDbInstance = await MockDatabaseModule.load('sqlite:waypoint-mock.db');
  }
  return mockDbInstance;
}

async function browserRegisteredProjects(): Promise<AuthorizedProjectFolder[]> {
  const rows = await (
    await getMockDb()
  ).select<
    Array<{
      path: string | null;
      name: string;
      access_mode: string;
      archived_at: number | null;
      trashed_at: number | null;
    }>
  >('SELECT path,name,access_mode,archived_at,trashed_at FROM workspaces');
  return rows.flatMap((row) => {
    const path = row.path;
    if (!path || row.archived_at != null || row.trashed_at != null) return [];
    const matches = rows.filter(
      (other) =>
        other.path && normalizePathForBoundary(other.path) === normalizePathForBoundary(path)
    );
    if (matches.length !== 1) return [];
    return [{ path, name: row.name, addedAt: 0, pinned: row.access_mode !== 'writable' }];
  });
}

const BROWSER_MOCK_KEYRING_PREFIX = 'dnaforge-browser-mock-keyring:';

function getBrowserMockKeyringKey(service: string, name: string): string {
  return `${BROWSER_MOCK_KEYRING_PREFIX}${service}:${name}`;
}

async function hasBrowserMockPassword(service: string, name: string): Promise<boolean> {
  return globalThis.localStorage?.getItem(getBrowserMockKeyringKey(service, name)) != null;
}

async function getBrowserMockPassword(service: string, name: string): Promise<string | null> {
  return globalThis.localStorage?.getItem(getBrowserMockKeyringKey(service, name)) ?? null;
}

async function setBrowserMockPassword(
  service: string,
  name: string,
  password: string
): Promise<void> {
  globalThis.localStorage?.setItem(getBrowserMockKeyringKey(service, name), password);
}

async function deleteBrowserMockPassword(service: string, name: string): Promise<void> {
  globalThis.localStorage?.removeItem(getBrowserMockKeyringKey(service, name));
}

export const browserMockBridge: PlatformBridge = {
  googleSheets: googleSheetsUnavailable,
  hostedAi: {
    readIncludedAllowance: async () => ({ status: 'unavailable', code: 'not_configured' }),
  },
  runtime: {
    ...unavailableMemoryPressure,
    getProfile: () => ({
      kind: 'browser-mock',
      isElectron: false,
      isE2e: false,
      scenarioMutationAllowed: true,
      scenarioMutationReason: 'Browser/mock runtime uses in-memory fixture state.',
    }),
    getProvenance: async () => ({
      kind: 'browser-mock',
      appName: 'waypoint-browser-mock',
      appVersion: '0.0.0-browser-mock',
      isPackaged: false,
      isReleaseBuild: false,
      appPath: null,
      execPath: null,
      cwd: null,
      userDataPath: null,
      projectRoot: null,
      apiUrl: getBrowserMockApiUrl(),
      pid: null,
      sidecarPid: null,
      startedAtMs: null,
      desktopDevPort: null,
      desktopHmrPort: null,
      nodeEnv: null,
      waypointTest: null,
      cacheContractToken: null,
      buildSourceFingerprint: null,
      sidecarSourceFingerprint: null,
    }),
  },
  molecularData: {
    retain: async () => {
      throw new Error('Retaining molecular data requires the desktop app.');
    },
    load: async () => {
      throw new Error('Loading molecular data requires the desktop app.');
    },
  },
  molecularCatalog: {
    register: async () => {
      throw new Error('The shared structure catalog requires the desktop app.');
    },
    list: async () => [],
    load: async () => {
      throw new Error('The shared structure catalog requires the desktop app.');
    },
  },
  scientificDocuments: {
    read: async () => ({
      ok: false,
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'The Electron scientific document service is unavailable in a browser mock.',
      },
    }),
    cancelRead: async () => undefined,
  },
  entityNavigation: {
    getScheme: async () => 'dnaforge-dev',
    takePending: async () => [],
    onOpen: () => () => undefined,
  },
  workTasks: {
    split: async () => {
      throw new Error('Project work is unavailable in this workspace.');
    },
    dates: async () => {
      throw new Error('Project work is unavailable in this workspace.');
    },
    reminders: async () => {
      throw new Error('Project work is unavailable in this workspace.');
    },
    reminderCommand: async () => {
      throw new Error('Project work is unavailable in this workspace.');
    },
    placements: async () => {
      throw new Error('Project work is unavailable in this workspace.');
    },
    finishPlacement: async () => {
      throw new Error('Project work is unavailable in this workspace.');
    },
    assignees: async () => {
      throw new Error('Project work is unavailable in this workspace.');
    },
    occurrences: async () => {
      throw new Error('Project work is unavailable in this workspace.');
    },
    query: async () => {
      throw new Error('Project work is unavailable in this workspace.');
    },
    read: async () => {
      throw new Error('Project work is unavailable in this workspace.');
    },
    history: async () => {
      throw new Error('Project work is unavailable in this workspace.');
    },
    mutate: async () => {
      throw new Error('Project work is unavailable in this workspace.');
    },
  },
  scientificObjects: {
    catalog: async () => {
      throw new Error('Scientific objects are unavailable in this workspace.');
    },
    reconcileProjections: async () => {
      throw new Error('Scientific objects are unavailable in this workspace.');
    },
    list: async () => {
      throw new Error('Scientific objects are unavailable in this workspace.');
    },
    read: async () => {
      throw new Error('Scientific objects are unavailable in this workspace.');
    },
    submit: async () => {
      throw new Error('Scientific objects are unavailable in this workspace.');
    },
  },
  fileAssociations: {
    openPreview: async () => {
      throw new Error('External document packages require the desktop app.');
    },
    adoptPreview: async () => {
      throw new Error('External document packages require the desktop app.');
    },
    releasePreview: async () => {},
    syncPreviewTabs: async () => {},
    savePreview: async () => {
      throw new Error('External document packages require the desktop app.');
    },
    readPreviewPackage: async () => {
      throw new Error('External document packages require the desktop app.');
    },
    resolvePreviewImportSource: async () => {
      throw new Error('External document packages require the desktop app.');
    },
    describeProjectPreviewPackage: async () => {
      throw new Error('External document packages require the desktop app.');
    },
    readPreviewPresentation: async () => {
      throw new Error('External document packages require the desktop app.');
    },
    readProjectPreviewPresentation: async () => {
      throw new Error('External document packages require the desktop app.');
    },
    readProjectPreviewPackage: async () => {
      throw new Error('External document packages require the desktop app.');
    },
    readPreviewBytes: (path, maxBytes) => browserMockBridge.fs.readFileBounded(path, maxBytes),
    takePendingActivations: async () => [],
    materializeQuickLookPackage: async (request) => {
      const sourceFileName = request.sourcePath.split(/[\\/]/u).pop() ?? request.sourcePath;
      const productFileName =
        request.familyId === 'snapgene'
          ? `${sourceFileName.replace(/\.dna$/iu, '')}.gb`
          : sourceFileName;
      const packageRoot = `/browser-quick-look/${sourceFileName}`;
      const productPath = `${packageRoot}/${productFileName}`;
      return {
        sourcePath: request.sourcePath,
        productPath,
        packageRoot,
        contentHash: 'b'.repeat(64),
        familyId: request.familyId,
        sourceFileName,
        records: [
          {
            recordId: 'c'.repeat(64),
            ordinal: 0,
            displayName: productFileName.replace(/\.[^.]+$/u, ''),
            sequenceLength: 1,
            circular: false,
            productPath,
          },
        ],
      };
    },
    prepareQuickLookPackage: async () => false,
    promoteQuickLookPackage: async (request) => {
      const createdNewWorkspace = request.destination.kind === 'new-workspace';
      const workspaceRoot = createdNewWorkspace
        ? `/browser-managed/${request.destination.name}`
        : request.destination.rootPath;
      const groupName =
        request.receipt.sourceFileName.replace(/\.[^.]+$/u, '') || 'Imported sequences';
      const records = request.receipt.records.map((record) => {
        const productName = record.productPath.split(/[\\/]/u).pop() ?? 'sequence.gb';
        const packageName = productName.replace(/\.[^.]+$/u, '') || 'Imported sequence';
        const relPath =
          request.receipt.records.length === 1
            ? `${packageName}/${productName}`
            : `${groupName}/${packageName}/${productName}`;
        return {
          recordId: record.recordId,
          destPath: `${workspaceRoot}/${relPath}`,
          relPath,
        };
      });
      const first = records[0];
      if (!first) throw new Error('Quick Look promotion requires at least one record.');
      return {
        destPath: first.destPath,
        relPath: first.relPath,
        committed: false,
        workspaceRoot,
        createdNewWorkspace,
        createdWorkspaceName: createdNewWorkspace ? request.destination.name : null,
        records,
      };
    },
    onOpenFiles: () => () => undefined,
    queryHandlers: async () =>
      HANDLER_FAMILIES.map((family) => ({
        familyId: family.id,
        state: 'unsupported',
        handlerName: null,
        handlerPath: null,
        defaultAction: 'none',
        detail: 'Desktop file associations are available in the desktop app.',
      })),
    requestDefault: async (familyId) => ({
      familyId,
      outcome: 'unavailable',
      detail: 'Desktop file associations are available in the desktop app.',
    }),
  },
  benchlingMigration: createBrowserMockBenchlingMigrationBridge(),
  db: withDurableBrowserSettings({
    savedRowRecoveryGenerations: async () => { throw new Error('Saved SQLite recovery requires Electron.'); },
    listSavedEntityRowVersions: async () => { throw new Error('Saved SQLite recovery requires Electron.'); },
    recoverSavedEntityRowVersion: async () => { throw new Error('Saved SQLite recovery requires Electron.'); },
    health: async () => {
      throw new Error('Native SQLite connection diagnostics require Electron.');
    },
    assertCanonicalSequenceSource: async () => {
      throw new Error(
        'FASTA_KIND_UNSUPPORTED: Canonical FASTA source authority requires Electron.'
      );
    },
    getFastaKindReadAuthority: async () => {
      throw new Error('FASTA_KIND_UNSUPPORTED: Native FASTA kind authority requires Electron.');
    },
    getFastaKindAuthority: async () => {
      throw new Error('FASTA_KIND_UNSUPPORTED: Native FASTA kind inspection requires Electron.');
    },
    classifyFasta: async () => {
      throw new Error('FASTA_KIND_UNSUPPORTED: Native FASTA classification requires Electron.');
    },
    createEntityReference: async (row) => (await getMockDb()).createEntityReference(row),
    updateEntityReference: async (id, updates) =>
      (await getMockDb()).updateEntityReference(id, updates),
    deleteEntityReference: async (id) => (await getMockDb()).deleteEntityReference(id),
    setEntityReferenceWorkspaceRootPathIfMissing: async (id, root) =>
      (await getMockDb()).setEntityReferenceWorkspaceRootPathIfMissing(id, root),
    recordEntityReferenceRevision: async (input) =>
      (await getMockDb()).recordEntityReferenceRevision(input),
    linkCatalogEntities: async (input) => (await getMockDb()).linkCatalogEntities(input),
    recordCatalogEvent: async (input) => (await getMockDb()).recordCatalogEvent(input),
    updateCatalogEntityPresentation: async (input) =>
      (await getMockDb()).updateCatalogEntityPresentation(input),
    writeCatalogWorkspacePlacement: async (input) =>
      (await getMockDb()).writeCatalogWorkspacePlacement(input),
    removeCatalogWorkspacePlacement: async (entityId, mode) =>
      (await getMockDb()).removeCatalogWorkspacePlacement(entityId, mode),
    restoreCatalogProviderBinding: async (input) =>
      (await getMockDb()).restoreCatalogProviderBinding(input),
    archiveSupersededNotebookCatalog: async (input) =>
      (await getMockDb()).archiveSupersededNotebookCatalog(input),

    ensureSequenceIndex: async (input) => (await getMockDb()).ensureSequenceIndex(input),
    ensureWorkspaceOwner: async (root, access, discovery) =>
      (await getMockDb()).ensureWorkspaceOwner(root, access, discovery),
    setCatalogFileState: async (path, state, reason) =>
      (await getMockDb()).setCatalogFileState(path, state, reason),
    refreshCatalogFileFingerprints: async (files) =>
      (await getMockDb()).refreshCatalogFileFingerprints(files),
    releaseMissingCatalogFilePath: async (file, replacement) =>
      (await getMockDb()).releaseMissingCatalogFilePath(file, replacement),
    registerWorkspaceFile: async (input) => (await getMockDb()).registerWorkspaceFile(input),
    rebindCatalogFiles: async (input) => (await getMockDb()).rebindCatalogFiles(input),
    clearCatalogProjection: async (root) => (await getMockDb()).clearCatalogProjection(root),
    deleteCatalogEntityIfUnbound: async (id) =>
      (await getMockDb()).deleteCatalogEntityIfUnbound(id),
    deleteCatalogEntityWithExactBinding: async (input) =>
      (await getMockDb()).deleteCatalogEntityWithExactBinding(input),
    registerCatalogEntity: async (input) => {
      const db = await getMockDb();
      return db.registerCatalogEntity(input);
    },
    bindCatalogEntityFile: async (input) => {
      const db = await getMockDb();
      return db.bindCatalogEntityFile(input);
    },
    replaceNotebookProjection: async (input) =>
      createMemoryNotebookPageCommands(await getMockDb(), MockFsModule).replaceNotebookProjection(
        input
      ),
    mutateLegacyNotebookPage: async (input) =>
      createMemoryNotebookPageCommands(await getMockDb(), MockFsModule).mutateLegacyNotebookPage(
        input
      ),
    deleteNotebookPage: async (pageId) => {
      const db = await getMockDb();
      const bindings = await db.select<Array<{ path: string; file_kind: string; status: string }>>(
        'SELECT * FROM catalog_entity_files WHERE entity_id = ?',
        [pageId]
      );
      const binding = bindings.find(
        (binding) => binding.file_kind === 'waypoint-notebook' && binding.status === 'current'
      );
      if (!binding) return false;
      const trash = `${binding.path}.deleted-${crypto.randomUUID()}`;
      await MockFsModule.rename(binding.path, trash);
      await db.setCatalogFileState(binding.path, 'historical', 'notebook-deleted');
      await db.execute('DELETE FROM pages WHERE id = ?', [pageId]);
      return true;
    },
    settleEntityProjectionSource: async ({ key, fingerprint }) => {
      await (
        await getMockDb()
      ).execute(
        `INSERT INTO entity_projection_sources
         (adapter_kind, entity_id, workspace_key, relative_path, projection_version, synchronized_fingerprint, synchronized_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(adapter_kind, entity_id, workspace_key, relative_path, projection_version)
         DO UPDATE SET synchronized_fingerprint = excluded.synchronized_fingerprint, synchronized_at = excluded.synchronized_at`,
        [
          key.adapterKind,
          key.entityId,
          key.workspaceKey,
          key.relativePath,
          key.projectionVersion,
          fingerprint,
          Date.now(),
        ]
      );
    },
    execute: async (sql, params) => {
      const db = await getMockDb();
      const result = await db.execute(sql, params);
      return {
        changes: result?.changes ?? 0,
        lastInsertRowid: result?.lastInsertRowid ?? 0,
      };
    },
    select: async <T>(sql: string, params?: SqliteIpcValue[]): Promise<T> => {
      const db = await getMockDb();
      return db.select<T>(sql, params);
    },
    allocatePrimerCatalogNumber: async () => {
      const db = await getMockDb();
      const rows = await db.select<Array<{ catalog_number: string }>>(
        `SELECT catalog_number FROM primers WHERE catalog_number IS NOT NULL`
      );
      const max = rows.reduce((value, row) => {
        const match = /^P(\d+)$/.exec(row.catalog_number);
        return match ? Math.max(value, Number.parseInt(match[1], 10)) : value;
      }, 0);
      return `P${String(max + 1).padStart(3, '0')}`;
    },
    replacePrimerProjection: async (input) => {
      const db = await getMockDb();
      if (input.retireArtifact) {
        const files = await db.select<
          Array<{ relative_path: string; status: string; path: string }>
        >('SELECT * FROM catalog_entity_files WHERE entity_id = ?', [input.id]);
        const file = files.find(
          (file) => file.relative_path === input.retireArtifact!.artifactPath
        );
        if (!file || file.status === 'current' || (await browserMockBridge.fs.exists(file.path)))
          throw new Error(
            'Canonical primer retirement requires its checked file removal and historical binding.'
          );
        await db.execute('DELETE FROM primer_bindings WHERE primer_id = ?', [input.id]);
        await db.execute('DELETE FROM primers WHERE id = ?', [input.id]);
        return;
      }
      await db.execute(
        `INSERT INTO primers (
          id, catalog_number, name, sequence, length, tm, gc_percent, origin, origin_details,
          status, application, notes, workspace_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET catalog_number = excluded.catalog_number,
          name = excluded.name, sequence = excluded.sequence, length = excluded.length,
          tm = excluded.tm, gc_percent = excluded.gc_percent, origin = excluded.origin,
          origin_details = excluded.origin_details, status = excluded.status,
          application = excluded.application, notes = excluded.notes,
          workspace_id = excluded.workspace_id, updated_at = excluded.updated_at`,
        [
          input.id,
          input.catalogNumber,
          input.name,
          input.sequence,
          input.length,
          input.tm,
          input.gcPercent,
          input.origin,
          JSON.stringify(input.originDetails),
          'designed',
          input.application,
          input.notes,
          input.workspaceId,
          input.createdAt,
          input.updatedAt,
        ]
      );
      await db.execute(`DELETE FROM primer_bindings WHERE primer_id = ?`, [input.id]);
      for (const binding of input.bindings) {
        await db.execute(
          `INSERT INTO primer_bindings (
            id, primer_id, sequence_id, binding_start, binding_end, strand, source,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            binding.id,
            input.id,
            binding.sequenceId,
            binding.bindingStart,
            binding.bindingEnd,
            binding.strand,
            binding.source,
            input.createdAt,
            input.updatedAt,
          ]
        );
      }
    },
    createChatTurnWithUserMessage: async (input) => {
      const db = await getMockDb();
      await db.execute(
        `INSERT INTO chat_turns (
          id, conversation_id, route_kind, host_id, provider, model, transport,
          authority_profile_id, permission_mode, route_snapshot_json, status,
          terminal_reason, error, started_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.turn.id,
          input.turn.conversation_id,
          input.turn.route_kind,
          input.turn.host_id,
          input.turn.provider,
          input.turn.model,
          input.turn.transport,
          input.turn.authority_profile_id,
          input.turn.permission_mode,
          input.turn.route_snapshot_json,
          input.turn.status,
          input.turn.terminal_reason,
          input.turn.error,
          input.turn.started_at,
          input.turn.completed_at,
        ]
      );
      await db.execute(
        `INSERT INTO messages (
          id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.message.id,
          input.message.conversation_id,
          input.turn.id,
          input.message.role,
          input.message.content,
          input.message.tool_name,
          input.message.tool_call_id,
          input.message.created_at,
        ]
      );
      for (let position = 0; position < (input.reference_ids ?? []).length; position++) {
        await db.execute(
          `INSERT INTO message_references (message_id, reference_id, position) VALUES (?, ?, ?)`,
          [input.message.id, input.reference_ids?.[position], position]
        );
      }
      for (let position = 0; position < (input.attachment_manifests ?? []).length; position++) {
        const attachment = input.attachment_manifests?.[position];
        if (!attachment) continue;
        await db.execute(
          `INSERT INTO message_attachments (
             message_id, attachment_id, position, name, media_type, size, sha256, kind
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            input.message.id,
            attachment.id,
            position,
            attachment.name,
            attachment.mediaType,
            attachment.size,
            attachment.sha256,
            attachment.kind,
          ]
        );
      }
      await db.execute(`UPDATE conversations SET updated_at = ? WHERE id = ?`, [
        Date.now(),
        input.message.conversation_id,
      ]);
    },
    commitChatTurnTerminalState: async (input) => {
      const db = await getMockDb();
      const rows = await db.select<Array<{ status: string; conversation_id: string }>>(
        `SELECT status, conversation_id FROM chat_turns WHERE id = ?`,
        [input.turn_id]
      );
      if (rows[0]?.conversation_id !== input.conversation_id) {
        throw new Error('Chat turn does not belong to the requested conversation.');
      }
      if (rows[0]?.status !== 'running') return { committed: false };
      const { validateTerminalReferenceProposals } = await import('../shared/chat-turn-ipc');
      validateTerminalReferenceProposals(input);
      for (const row of input.proposed_entity_references ?? []) {
        await db.execute(
          `INSERT INTO entity_references (
            id, entity_type, display_label, locator, deep_link_params, data,
            source, status, workspace_scope, workspace_root_path, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            row.id,
            row.entity_type,
            row.display_label,
            row.locator,
            row.deep_link_params,
            row.data,
            row.source,
            row.status,
            row.workspace_scope,
            row.workspace_root_path,
            row.created_at,
            row.updated_at,
          ]
        );
      }
      for (const entry of input.messages) {
        await db.execute(
          `INSERT INTO messages (
            id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            entry.message.id,
            entry.message.conversation_id,
            input.turn_id,
            entry.message.role,
            entry.message.content,
            entry.message.tool_name,
            entry.message.tool_call_id,
            entry.message.created_at,
          ]
        );
        for (let position = 0; position < entry.reference_ids.length; position++) {
          await db.execute(
            `INSERT INTO message_references (message_id, reference_id, position) VALUES (?, ?, ?)`,
            [entry.message.id, entry.reference_ids[position], position]
          );
        }
      }
      await db.execute(
        `UPDATE chat_turns
         SET status = ?, terminal_reason = ?, error = ?, completed_at = ?
         WHERE id = ? AND conversation_id = ? AND status = 'running'`,
        [
          input.status,
          input.terminal_reason,
          input.error,
          input.completed_at,
          input.turn_id,
          input.conversation_id,
        ]
      );
      await db.execute(`UPDATE conversations SET updated_at = ? WHERE id = ?`, [
        Date.now(),
        input.conversation_id,
      ]);
      return { committed: true };
    },
    deleteConversation: async (id) => {
      const db = await getMockDb();
      const msgs = await db.select<Array<{ id: string }>>(
        `SELECT id FROM messages WHERE conversation_id = ?`,
        [id]
      );
      for (const msg of msgs) {
        await db.execute(`DELETE FROM message_references WHERE message_id = ?`, [msg.id]);
        await db.execute(`DELETE FROM message_attachments WHERE message_id = ?`, [msg.id]);
      }
      const turns = await db.select<Array<{ id: string }>>(
        `SELECT id FROM chat_turns WHERE conversation_id = ?`,
        [id]
      );
      for (const turn of turns) {
        await db.execute(`DELETE FROM agent_structured_outputs WHERE turn_id = ?`, [turn.id]);
        await db.execute(`DELETE FROM agent_capability_invocations WHERE turn_id = ?`, [turn.id]);
      }
      await db.execute(`DELETE FROM agent_provider_session_bindings WHERE conversation_id = ?`, [
        id,
      ]);
      await db.execute(`DELETE FROM conversation_lineage WHERE conversation_id = ?`, [id]);
      await db.execute(`DELETE FROM conversation_lineage WHERE parent_conversation_id = ?`, [id]);
      await db.execute(`DELETE FROM chat_turns WHERE conversation_id = ?`, [id]);
      await db.execute(`DELETE FROM messages WHERE conversation_id = ?`, [id]);
      await db.execute(`DELETE FROM conversations WHERE id = ?`, [id]);
    },
    deleteMessage: async (id) => {
      const db = await getMockDb();
      await db.execute(`DELETE FROM message_references WHERE message_id = ?`, [id]);
      await db.execute(`DELETE FROM message_attachments WHERE message_id = ?`, [id]);
      await db.execute(`DELETE FROM messages WHERE id = ?`, [id]);
    },
    toggleConversationPinned: async (id) => {
      const db = await getMockDb();
      const rows = await db.select<Array<{ pinned: number }>>(
        `SELECT pinned FROM conversations WHERE id = ?`,
        [id]
      );
      if (rows.length === 0) return { status: 'missing', pinned: false };
      const newPinned = rows[0].pinned === 1 ? 0 : 1;
      const result = await db.execute(`UPDATE conversations SET pinned = ? WHERE id = ?`, [
        newPinned,
        id,
      ]);
      return {
        status:
          result?.changes === 1 ? 'updated' : result?.changes === 0 ? 'not_applied' : 'not_attested',
        pinned: newPinned === 1,
      };
    },
    addMessage: async (message) => {
      const db = await getMockDb();
      await db.execute(
        `INSERT INTO messages (id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          message.id,
          message.conversation_id,
          message.turn_id ?? null,
          message.role,
          message.content,
          message.tool_name,
          message.tool_call_id,
          message.created_at,
        ]
      );
      await db.execute(`UPDATE conversations SET updated_at = ? WHERE id = ?`, [
        Date.now(),
        message.conversation_id,
      ]);
    },
    setMessageReferences: async (messageId, referenceIds) => {
      const db = await getMockDb();
      await db.execute(`DELETE FROM message_references WHERE message_id = ?`, [messageId]);
      for (let i = 0; i < referenceIds.length; i++) {
        await db.execute(
          `INSERT INTO message_references (message_id, reference_id, position) VALUES (?, ?, ?)`,
          [messageId, referenceIds[i], i]
        );
      }
    },
  }),
  importReview: createUnavailablePort<PlatformBridge['importReview']>(
    'Native import review is unavailable in this runtime.',
    { onChanged: () => () => {} }
  ),
  entityDiscovery: createUnavailablePort<PlatformBridge['entityDiscovery']>(
    'Entity discovery requires the native database.'
  ),
  notebook: createUnavailablePort<PlatformBridge['notebook']>(
    'Native notebook commands require the desktop runtime.',
    { onChanged: () => () => undefined }
  ),
  administration: {
    execute: async () => ({
      kind: 'failed',
      code: 'ADMINISTRATION_UNAVAILABLE',
      message: 'Native administration is unavailable in this runtime.',
      stateChanged: false,
    }),
    onChanged: () => () => {},
  },
  lims: createBrowserMockLimsBridge(async () => {
    const db = await getMockDb();
    return db.select<Array<{ id: number; name: string }>>('SELECT id, name FROM workspaces');
  }),
  fs: {
    listDirtyDocuments: async () => [],
    settleDirtyDocuments: async () => {
      throw new Error('Native dirty documents require the desktop runtime.');
    },
    onDirtyDocumentsChanged: () => () => {},
    sequenceDocument: async () => {
      throw new Error('Native sequence documents require the desktop runtime.');
    },
    isSequenceDocumentAvailable: async () => false,
    retainLegacySequenceDraft: async () => {
      throw new Error('Native sequence recovery requires the desktop runtime.');
    },
    completeLegacySequenceDraftMigration: async () => {
      throw new Error('Native sequence recovery requires the desktop runtime.');
    },
    subscribeSequenceDocuments: () => () => {},
    onFileDocumentFlush: () => () => {},
    acknowledgeFileDocumentFlush: async () => false,
    completeLegacyFileDraftMigration: async () => {
      throw new Error('Native draft migration requires the desktop runtime.');
    },
    retainLegacyFileDraft: async () => {
      throw new Error('Native draft migration requires the desktop runtime.');
    },
    assertFileDocumentsClean: async () => {},
    fileDocument: async () => {
      throw new Error('Native file documents require the desktop runtime.');
    },
    tableDocument: async () => {
      throw new Error('Native table documents require the desktop runtime.');
    },
    subscribeFileDocuments: () => () => {},
    beginWorkspaceMutation: async () => 'browser-workspace-mutation',
    endWorkspaceMutation: async () => undefined,
    readTextFile: (path) => MockFsModule.readTextFile(path),
    readAdmittedTextFile: async (input) => {
      const admitted =
        isPathInsideAnyBoundary(input.path, input.projectRoots) ||
        input.grantedFiles.includes(input.path);
      if (!admitted) {
        throw new Error(
          `Path access denied: ${input.path} is outside the trusted project and is not an explicitly granted file.`
        );
      }
      if (input.maxBytes !== undefined) {
        if (
          !Number.isSafeInteger(input.maxBytes) ||
          input.maxBytes <= 0 ||
          input.maxBytes > HARD_CAP_BYTES
        ) {
          throw new Error(`maxBytes must be between 1 and ${HARD_CAP_BYTES}.`);
        }
        const text = await MockFsModule.readTextFile(input.path);
        if (new TextEncoder().encode(text).byteLength > input.maxBytes) {
          throw new Error(`File exceeds ${input.maxBytes} bytes`);
        }
        return text;
      }
      return MockFsModule.readTextFile(input.path);
    },
    readTextFileSlice: async (path, maxBytes) => {
      const text = await MockFsModule.readTextFile(path);
      return { text: text.slice(0, maxBytes), bytesRead: Math.min(text.length, maxBytes) };
    },
    readFile: (path) => MockFsModule.readFile(path),
    readFileBounded: async (path, maxBytes) => {
      const bytes = await MockFsModule.readFile(path);
      if (bytes.byteLength > maxBytes) throw new Error(`File exceeds ${maxBytes} bytes`);
      return bytes;
    },
    sha256File: (path) => MockFsModule.sha256File(path),
    writeTextFile: async (path, content, options) => {
      if (options?.append) {
        const existing = await MockFsModule.readTextFile(path).catch(() => '');
        await MockFsModule.writeTextFile(path, existing + content);
      } else {
        await MockFsModule.writeTextFile(path, content);
      }
    },
    writeTextFileAtomic: async (input) => {
      await MockFsModule.writeTextFile(input.path, input.content);
    },
    canonicalPath: async (path) => path,
    saveSequenceDocument: async () => ({ status: 'unbound' }),
    commitSequenceDocumentHistory: async () => ({
      status: 'unavailable',
      nativeActionId: crypto.randomUUID(),
    }),
    publishSequenceMetadataRevision: async () => {
      throw new UserMessageError('metadata.revisionsNeedDesktop');
    },
    recoverLegacySequenceMetadataTransaction: async () => {
      throw new Error('Legacy sequence metadata recovery requires the desktop app.');
    },
    publishAcceptedAssemblyRevision: async () => {
      throw new Error('Accepted assembly revisions require the desktop app.');
    },
    publishSequenceUserAttachmentMutation: async () => {
      throw new Error('User attachment revisions require the desktop app.');
    },
    previewSequenceRestore: async () => {
      throw new Error('Sequence Restore requires the desktop app.');
    },
    applySequenceRestore: async () => {
      throw new Error('Sequence Restore requires the desktop app.');
    },
    publishSequenceAlignmentHistory: async () => {
      throw new Error('Native alignment history requires the desktop app.');
    },
    prepareSequenceEvidenceRun: async () => {
      throw new Error('Sequence evidence requires the desktop app.');
    },
    activateSequenceEvidenceRun: async () => {
      throw new Error('Sequence evidence requires the desktop app.');
    },
    completeSequenceEvidenceRun: async () => {
      throw new Error('Sequence evidence requires the desktop app.');
    },
    failSequenceEvidenceRun: async () => {
      throw new Error('Sequence evidence requires the desktop app.');
    },
    appendSequenceEvidenceState: async () => {
      throw new Error('Sequence evidence requires the desktop app.');
    },
    writeWorkspaceBinaryFileAtomic: async (input) => {
      const normalizedRoot = input.workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
      const normalizedPath = input.path.replace(/\\/g, '/');
      const parts = normalizedPath.slice(normalizedRoot.length + 1).split('/');
      if (
        !normalizedPath.startsWith(`${normalizedRoot}/`) ||
        parts.some((part) => part === '..' || part === '.')
      ) {
        throw new Error('Paper source files must be saved inside the owning workspace.');
      }
      if (await MockFsModule.exists(input.path)) {
        throw new Error('A paper source artifact already exists at that location.');
      }
      await MockFsModule.writeFile(input.path, input.content);
      const digest = await crypto.subtle.digest('SHA-256', input.content);
      const contentHash = Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
      return { path: input.path, contentHash };
    },
    writeWorkspaceTextFileAtomic: async (input) => {
      const noun = input.artifactNoun ?? 'primer';
      const Noun = noun.charAt(0).toUpperCase() + noun.slice(1);
      const normalizedRoot = input.workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
      const normalizedPath = input.path.replace(/\\/g, '/');
      const parts = normalizedPath.slice(normalizedRoot.length + 1).split('/');
      if (
        !normalizedPath.startsWith(`${normalizedRoot}/`) ||
        parts.some((part) => part === '..' || part === '.')
      ) {
        throw new Error(`${Noun} files must be saved inside the owning workspace.`);
      }
      const exists = await MockFsModule.exists(input.path);
      if (input.mode === 'create' && exists) {
        throw new Error(`A ${noun} artifact already exists at that location.`);
      }
      if (input.mode === 'replace' && !exists) {
        throw new Error(`${Noun} artifact no longer exists.`);
      }
      if (input.mode === 'replace') {
        if (!input.expectedContentHash) {
          throw new Error(`Replacing a ${noun} artifact requires its expected content hash.`);
        }
        const existingContent = await MockFsModule.readTextFile(input.path);
        const existingDigest = await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(existingContent)
        );
        const existingHash = Array.from(new Uint8Array(existingDigest))
          .map((byte) => byte.toString(16).padStart(2, '0'))
          .join('');
        if (existingHash !== input.expectedContentHash) {
          throw new Error(`${Noun} artifact changed on disk; reload before saving again.`);
        }
      }
      await MockFsModule.writeTextFile(input.path, input.content);
      const bytes = new TextEncoder().encode(input.content);
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const contentHash = Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
      return { path: input.path, contentHash };
    },
    validateWorkspacePath: async (input) => {
      const normalizedRoot = input.workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
      const normalizedPath = input.path.replace(/\\/g, '/');
      if (!normalizedPath.startsWith(`${normalizedRoot}/`)) return false;
      return !normalizedPath
        .slice(normalizedRoot.length + 1)
        .split('/')
        .some((part) => part === '..' || part === '.');
    },
    contentHash: async (input) => {
      const normalizedRoot = input.workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
      const segments = input.workspaceRelativePath.replace(/\\/g, '/').split('/');
      if (!input.workspaceRelativePath || segments.some((s) => s === '..')) {
        throw new Error(
          `[fs:contentHash] refusing: ${input.workspaceRelativePath} resolves outside the workspace`
        );
      }
      const text = await MockFsModule.readTextFile(`${normalizedRoot}/${segments.join('/')}`);
      const digest = await globalThis.crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(text)
      );
      const hex = Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
      return `sha256:${hex}`;
    },
    resolveInlineReferenceTarget: async (input) => {
      const waitForTestRelease = (
        globalThis as typeof globalThis & {
          __test?: { waitForInlineReferenceResolution?: () => Promise<void> };
        }
      ).__test?.waitForInlineReferenceResolution;
      if (waitForTestRelease) await waitForTestRelease();
      if (
        !input.segments.length ||
        input.segments.some(
          (segment) =>
            !segment ||
            segment === '.' ||
            segment === '..' ||
            segment.includes('/') ||
            segment.includes('\\')
        )
      ) {
        return { ok: false, code: 'invalid-input' };
      }
      const matches = input.roots.filter((root) => root.name === input.root);
      if (matches.length === 0) return { ok: false, code: 'root-not-found' };
      if (matches.length !== 1) return { ok: false, code: 'root-ambiguous' };

      const rootPath = matches[0].path.replace(/[\\/]+$/, '');
      const relativePath = input.segments.join('/');
      const path = `${rootPath}/${relativePath}`;
      let targetStat: Awaited<ReturnType<typeof MockFsModule.stat>>;
      try {
        targetStat = await MockFsModule.stat(path);
      } catch {
        return { ok: false, code: 'target-not-found' };
      }

      if (input.targetKind === 'structure' && !targetStat.isFile) {
        return { ok: false, code: 'wrong-kind' };
      }
      if (input.targetKind === 'sequence' && targetStat.isDirectory) {
        const markerExists = await MockFsModule.exists(`${path}/.forge/plasmid.json`);
        if (!markerExists) return { ok: false, code: 'wrong-kind' };
        return {
          ok: true,
          path,
          rootPath: matches[0].path,
          canonicalPath: path,
          canonicalRootPath: matches[0].path,
          relativePath,
          targetType: 'sequence-package',
        };
      }
      if (input.targetKind === 'workspace' && targetStat.isDirectory) {
        const markerExists = await MockFsModule.exists(`${path}/.forge/plasmid.json`);
        if (markerExists) {
          return {
            ok: true,
            path,
            rootPath: matches[0].path,
            canonicalPath: path,
            canonicalRootPath: matches[0].path,
            relativePath,
            targetType: 'sequence-package',
          };
        }
      }
      if (input.targetKind !== 'workspace' && !targetStat.isFile) {
        return { ok: false, code: 'wrong-kind' };
      }
      return {
        ok: true,
        path,
        rootPath: matches[0].path,
        canonicalPath: path,
        canonicalRootPath: matches[0].path,
        relativePath,
        targetType: targetStat.isDirectory ? 'directory' : 'file',
      };
    },
    readDir: (path) => MockFsModule.readDir(path),
    mkdir: (path) => MockFsModule.mkdir(path),
    stat: async (path) => {
      const s = await MockFsModule.stat(path);
      const now = Date.now();
      return {
        ...s,
        canonicalPath: path,
        mtime: now,
        ctime: now,
        mtimeNs: (BigInt(now) * 1_000_000n).toString(),
        ctimeNs: (BigInt(now) * 1_000_000n).toString(),
      };
    },
    exists: (path) => MockFsModule.exists(path),
    rename: (oldPath, newPath) => MockFsModule.rename(oldPath, newPath),
    move: async (sourcePath, destinationDir) => {
      const name = sourcePath.split('/').pop() ?? sourcePath;
      const destPath = `${destinationDir.replace(/\/+$/, '')}/${name}`;
      await MockFsModule.rename(sourcePath, destPath);
      return { destPath };
    },
    watchFile: async () => {},
    unwatchFile: async () => {},
  },
  dialog: {
    open: (_options) => MockDialogModule.open(),
    authorizeLocalIndexedTrack: async ({ path }) => ({
      canonicalPath: path,
      authority: 'browser-mock-local-indexed-track-authority',
    }),
    save: (_options) => MockDialogModule.save(),
  },
  path: {
    appDataDir: async () => '/tmp/waypoint-mock',
    referenceAssetCacheRoot: async () => '/tmp/waypoint-mock/reference-assets',
    referenceAssetPublicationRoot: async () => '/tmp/waypoint-mock/reference-assets',
    projectRoot: async () => null,
  },
  trackViewCommands: createUnavailablePort<PlatformBridge['trackViewCommands']>(
    'Native Track View commands require the desktop app.'
  ),
  comparisonSources: createUnavailablePort<PlatformBridge['comparisonSources']>(
    'Comparison sources require the native desktop owner.'
  ),
  contactSources: createUnavailablePort<PlatformBridge['contactSources']>(
    'Contact sources require the native desktop owner.'
  ),
  sequenceDataLayers: createUnavailablePort<PlatformBridge['sequenceDataLayers']>(
    'Sequence data layers require the native desktop owner.'
  ),
  trackViews: {
    command: async () => {
      throw new Error('Native Track View commands require the desktop app.');
    },
    locations: async () => ({
      defaultDirectory: '/tmp/waypoint-mock/Track views',
      homeDirectory: '/tmp',
    }),
    list: async () => ({ views: [], errors: [] }),
    read: async () => {
      throw new Error('Saved Track views require the desktop app.');
    },
    save: async () => {
      throw new Error('Saving Track views requires the desktop app.');
    },
  },
  molecularDocuments: {
    resolveImportedCoordinate: async () => null,
    reconcileSourceLinks: async () => {
      throw new Error('Molecular document source projection requires the desktop app.');
    },
    read: async () => {
      throw new Error('Molecular documents require the desktop app.');
    },
    save: async () => {
      throw new Error('Saving molecular documents requires the desktop app.');
    },
  },
  trackStore: {
    root: async () => '/tmp/waypoint-mock/tracks',
    listAssemblies: async () => [],
    listTracks: async () => [],
    readMeta: async () => {
      throw new Error('The track store requires the desktop app.');
    },
    readTrackFile: async () => {
      throw new Error('The track store requires the desktop app.');
    },
    refresh: async () => ({ seeded: 0 }),
  },
  referenceAssets: {
    setOpenVersions: async () => {},
    importLocal: async () => ({ status: 'cancelled' }),
    importHubGenome: async () => {
      throw new Error('Assembly hub import is Electron-only.');
    },
    listLocal: async () => [],
    getLocalPreparationStatus: async () => null,
    retryLocal: async () => {
      throw new Error('Local reference retry is Electron-only.');
    },
    listHosted: async () => [],
    getHostedPreparationStatus: async () => null,
    installHosted: async () => {
      throw new Error('Hosted reference installation is Electron-only.');
    },
    onPreparationProgress: () => () => {},
    onHostedInstallProgress: () => () => {},
  },
  workspace: {
    resolveProjectRoot: async () => {
      throw new Error('Native project root admission requires the desktop application.');
    },
    listRegisteredProjects: browserRegisteredProjects,
    resolveRegisteredProject: async (reference) => {
      const projects = await browserRegisteredProjects();
      const matches = projects.filter(
        (project) =>
          normalizePathForBoundary(project.path) === normalizePathForBoundary(reference) ||
          project.name === reference
      );
      return matches.length === 1 ? matches[0] : null;
    },
    setDocumentCommandRoots: async () => false,
    createSampleInstance: async (request) => {
      if (request.templateId !== STANDARD_SAMPLE_WORKSPACE_MANIFEST.templateId) {
        throw new Error(`Unknown sample workspace template: ${request.templateId}`);
      }
      const rootPath = `/tmp/waypoint-mock/Sample Workspaces/${request.templateId}/${STANDARD_SAMPLE_WORKSPACE_MANIFEST.version}/workspace`;
      setFileTree(rootPath, [{ name: 'sequences', isDirectory: true }]);
      setFileTree(`${rootPath}/sequences`, [{ name: 'circular', isDirectory: true }]);
      setFileTree(
        `${rootPath}/sequences/circular`,
        STANDARD_SAMPLE_WORKSPACE_MANIFEST.assets.map((asset) => ({
          name: asset.path.split('/').pop() ?? asset.path,
          isDirectory: false,
          content: `LOCUS       ${asset.id.slice(0, 12).padEnd(12)} 1 bp DNA circular SYN 01-JAN-2026
ORIGIN
        1 a
//`,
        }))
      );
      return {
        id: `sample:${request.templateId}:${STANDARD_SAMPLE_WORKSPACE_MANIFEST.version}`,
        templateId: request.templateId,
        version: STANDARD_SAMPLE_WORKSPACE_MANIFEST.version,
        displayName: STANDARD_SAMPLE_WORKSPACE_MANIFEST.displayName,
        rootPath,
        markerPath: `/tmp/waypoint-mock/Sample Workspaces/${request.templateId}/${STANDARD_SAMPLE_WORKSPACE_MANIFEST.version}/.dnaforge-sample-workspace.json`,
        manifest: STANDARD_SAMPLE_WORKSPACE_MANIFEST,
        writable: true,
        createdAt: Date.now(),
      };
    },
    importManaged: async () => {
      throw new Error('Managed workspace import is not available in the browser mock');
    },
    getOriginalDefaultProject: async () => ({
      status: 'unresolved',
      reason: 'identity-not-recorded',
      message: 'The browser fixture has no original desktop project.',
    }),
    identifyOriginalDefaultProject: async () => {
      throw new Error('Original project recovery requires the desktop application.');
    },
    recoverLegacyPrimerLibrary: async () => {
      throw new Error('Primer library file recovery requires the desktop app.');
    },
    createEmptyWorkspace: async (request) => ({
      rootPath: `/mock/empty-workspaces/${Date.now()}`,
      displayName: request?.name?.trim() || 'Untitled project',
      createdAt: Date.now(),
    }),
    importFile: async () => {
      throw new Error('Workspace file import is not available in the browser mock');
    },
    relocateEntityFile: async (request) => ({
      newPath: request.newPath,
      counts: {
        catalog: { updated: 0 },
        indexed: { indexedFilesMoved: 0, staleIndexedFilesMerged: 0, primerBindingsRepointed: 0 },
        lims: { rebasedEntityIds: [], workspaceIds: [] },
      },
    }),
    relinkMovedEntityFile: async (request) => ({
      newPath: request.newPath,
      counts: {
        catalog: { updated: 0 },
        indexed: { indexedFilesMoved: 0, staleIndexedFilesMerged: 0, primerBindingsRepointed: 0 },
        lims: { rebasedEntityIds: [], workspaceIds: [] },
      },
    }),
    importFileFromContent: async (request) => {
      const normalizedRoot = request.targetRoot.replace(/\\/g, '/').replace(/\/+$/, '');
      const fileName = request.fileName.replace(/\\/g, '/').split('/').pop() || 'sequence.gb';
      const destPath = `${normalizedRoot}/${fileName}`;
      if (request.contentBytes) {
        await MockFsModule.writeFile(destPath, new Uint8Array(request.contentBytes));
      } else {
        await MockFsModule.writeTextFile(destPath, request.content ?? '');
      }
      return { destPath, relPath: fileName, committed: false };
    },
    importSequenceFromContent: async () => ({
      kind: 'failed',
      code: 'IMPORT_FAILED',
      error: 'Native sequence import is unavailable in the browser mock.',
      retriable: false,
      stateChanged: false,
      partialEffects: [],
    }),
    importFolder: async () => {
      throw new Error('Workspace folder import is not available in the browser mock');
    },
    previewImportDedup: async () => [],
    previewSequenceImport: async ({ sourcePath }) => {
      const fileName = sourcePath.replace(/\\/g, '/').split('/').pop() ?? 'sequence';
      const sourceSha256 = (await MockFsModule.sha256File(sourcePath)).replace(/^sha256:/u, '');
      return {
        kind: 'ready',
        sourcePath,
        sourceSha256,
        packages: [
          {
            name: fileName.replace(/\.[^.]+$/, ''),
            recordIndex: 0,
            recordCount: 1,
          },
        ],
      };
    },
    importFileAsNewWorkspace: async () => {
      throw new Error('Workspace-from-file import is not available in the browser mock');
    },
    registerImportedSequence: async () => {
      throw new Error('Sequence registration import is not available in the browser mock');
    },
    registerImportedSequenceFromContent: async () => {
      throw new Error('Sequence registration import is not available in the browser mock');
    },
    getPathForFile: () => '',
    purgeTrashed: async () => ({ purged: false }),
    rootStatus: async () => [],
    relinkRoot: async () => ({ status: 'rejected', reason: 'identity-unavailable' }),
    transitionLifecycle: async (request) => {
      const db = await getMockDb();
      const now = Date.now();
      switch (request.action) {
        case 'archive-by-uuid':
          return {
            changed: (
              await db.execute(
                `UPDATE workspaces SET archived_at = ? WHERE repo_uuid = ? AND trashed_at IS NULL`,
                [now, request.repoUuid]
              )
            ).changes,
          };
        case 'archive-by-path':
          return {
            changed: (
              await db.execute(
                `UPDATE workspaces SET archived_at = ? WHERE path = ? AND trashed_at IS NULL`,
                [now, request.repoPath]
              )
            ).changes,
          };
        case 'trash-by-path':
          return {
            changed: (
              await db.execute(
                `UPDATE workspaces SET trashed_at = ?, archived_at = ? WHERE path = ?`,
                [now, null, request.repoPath]
              )
            ).changes,
          };
        case 'restore-archive-by-uuid':
          return {
            changed: (
              await db.execute(`UPDATE workspaces SET archived_at = ? WHERE repo_uuid = ?`, [
                null,
                request.repoUuid,
              ])
            ).changes,
          };
        case 'restore-trash-by-uuid':
          return {
            changed: (
              await db.execute(`UPDATE workspaces SET trashed_at = ? WHERE repo_uuid = ?`, [
                null,
                request.repoUuid,
              ])
            ).changes,
          };
        case 'restore-archive-by-path':
          return {
            changed: (
              await db.execute(
                `UPDATE workspaces SET archived_at = ? WHERE path = ? AND archived_at IS NOT NULL AND trashed_at IS NULL`,
                [null, request.repoPath]
              )
            ).changes,
          };
        case 'restore-trash-by-path':
          return {
            changed: (
              await db.execute(
                `UPDATE workspaces SET trashed_at = ? WHERE path = ? AND trashed_at IS NOT NULL`,
                [null, request.repoPath]
              )
            ).changes,
          };
      }
    },
    rename: async (request) => {
      const db = await getMockDb();
      return {
        changed: (
          await db.execute(
            `UPDATE workspaces SET name = ? WHERE path = ? AND repo_uuid IS NOT NULL AND trashed_at IS NULL`,
            [request.name.trim(), request.repoPath]
          )
        ).changes,
      };
    },
    indexManagedHead: async () => ({ headCommit: null, files: [] }),
    indexManagedCatalogHead: async () => ({
      headCommit: null,
      files: [],
      scannedFileCount: 0,
      visibleFileCount: 0,
    }),
    discoverArtifacts: async () => ({
      primerArtifactPaths: [],
      entityArtifactPaths: [],
      scannedEntries: 0,
      errors: [],
    }),
    reconcileNativeRecords: async () => {
      throw new Error('Portable custom records require the desktop project engine.');
    },
    listChildren: async (request) => {
      const parentPath = request.parentRelativePath
        ? `${request.workspaceRoot.replace(/\/$/u, '')}/${request.parentRelativePath}`
        : request.workspaceRoot;
      const entries = await MockFsModule.readDir(parentPath);
      return {
        workspaceId: 0,
        parentRelativePath: request.parentRelativePath,
        entries: entries.map((entry) => ({
          kind: 'filesystem' as const,
          entryId: `filesystem:${parentPath}/${entry.name}`,
          name: entry.name,
          path: `${parentPath}/${entry.name}`,
          isDirectory: entry.isDirectory,
          isFile: entry.isFile,
        })),
        partialError: null,
      };
    },
    onImportProgress: () => () => {},
  },
  shell: {
    savedFileSource: async () => {throw new Error('Saved native file versions require the desktop application.');},
    projectHistory: async () => {
      throw new Error('Project history requires the native desktop app.');
    },
    onProjectHistoryChanged: () => () => undefined,
    revealItemInDir: async () => {},
    trashItem: async () => {},
    fileTrash: async () => {
      throw new Error('File Trash requires the native desktop app.');
    },
    execute: async (program, args) => ({
      stdout: program === 'git' && args[0] === 'status' ? getMockGitStatusPorcelain() : '',
      stderr: '',
      code: 0,
    }),
    readGitHead: async () => null,
    cancelGitRead: async () => false,
  },
  clipboard: {
    writeText: async (text) => {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable.');
      await navigator.clipboard.writeText(text);
    },
  },
  genome: {
    open: async (source) => ({
      sessionId: 'mock-genome-session',
      sourcePath: source.sourcePath,
      sourceFingerprint: `mock:${source.sourcePath}`,
      chrom: source.chrom ?? 'mock',
      sourceSizeBytes: source.sourceSizeBytes,
      openReady: false,
      coordinateReady: false,
      validationState: 'metadata_match',
      tracks: [
        {
          id: 'mock:sequence',
          kind: 'sequence',
          label: 'Sequence',
          state: 'metadata_pending',
          userState: 'Preparing',
        },
      ],
      openedAt: Date.now(),
    }),
    closeSession: async () => ({
      released: true,
      activeSessionCount: 0,
      cancelledRequestCount: 0,
    }),
    upgradeSessionCapabilities: async (sessionId, source) => ({
      sessionId,
      sourcePath: source.sourcePath,
      sourceFingerprint: `mock:${source.sourcePath}`,
      chrom: source.chrom ?? source.manifest?.chrom ?? 'mock',
      sourceSizeBytes: source.sourceSizeBytes,
      openReady: true,
      coordinateReady: true,
      ...(source.manifest ? { manifest: source.manifest, length: source.manifest.length } : {}),
      ...(source.intent.kind === 'reference-assembly'
        ? {
            assemblyAnnotationProductsReadiness: source.intent.annotationProductsReadiness,
            assemblySearchReadiness: source.intent.searchReadiness,
            ...(source.intent.assetGeneration
              ? { assemblyAssetGeneration: source.intent.assetGeneration }
              : {}),
            ...(source.intent.searchSource
              ? { assemblySearchSource: source.intent.searchSource }
              : {}),
          }
        : {}),
      validationState: 'metadata_match' as const,
      tracks: [],
      openedAt: Date.now(),
    }),
    getAssemblyOverview: async (request) => ({
      byChrom: Object.fromEntries(
        request.chromosomes.map((c) => [
          c.chrom,
          { chrom: c.chrom, features: [], layerTypes: [], cacheState: 'miss' as const },
        ])
      ),
      hits: 0,
      misses: request.chromosomes.length,
    }),
    readAssemblyOverviewTexture: async () => null,
    readAssemblyAnnotationRasterV2: async () => null,
    prepareAssemblyAnnotationAppearanceV1: async () => ({
      status: 'unavailable',
      reason: 'source-unavailable',
    }),
    readAssemblyCompiledBroadRasterManifestV1: async () => null,
    readAssemblyCompiledBroadRasterCellsV1: async () => ({
      contract: ASSEMBLY_COMPILED_BROAD_RASTER_WIRE_V1,
      status: 'unavailable' as const,
      reason: 'repair-not-known' as const,
    }),
    writeAssemblyOverviewTexture: async () => null,
    readAssemblyAnnotationScene: async () => null,
    readAssemblyAnnotationSceneDetailV1: async () => null,
    readAssemblyCompiledBroadInteractionV1: async () => null,
    queryAssemblyAnnotationSearch: async (_request, options) => {
      options?.signal?.throwIfAborted();
      return null;
    },
    cancelAssemblyAnnotationSearch: async () => false,
    queryAssemblyProteinSearch: async (_request, options) => {
      options?.signal?.throwIfAborted();
      return null;
    },
    cancelAssemblyProteinSearch: async () => false,
    getTrustedAssemblyAnnotationScene: () => null,
    readAssemblyAnnotationProductSetInventoryV1: async () => ({ status: 'unavailable' as const }),
    writeAssemblyAnnotationScene: async () => null,
    readAssemblyOverviewFeatures: async () => null,
    writeAssemblyOverviewFeatures: async () => null,
    init: async (manifest) => ({ length: manifest.length ?? 0 }),
    getTrackTile: async (sessionId, request, requestId = 'mock-tile') => ({
      sessionId,
      requestId,
      trackId: request.trackId,
      chrom: request.chrom,
      start: request.start,
      end: request.end,
      generation: request.generation,
      state: 'missing',
      fidelity: 'best_available',
      validationState: 'metadata_match',
      byteCount: 0,
      recordCount: 0,
    }),
    getAnnotationTile: async (sessionId, request, requestId = 'mock-annotation-tile') => ({
      sessionId,
      requestId,
      trackId: request.trackId,
      chrom: request.chrom,
      start: request.start,
      end: request.end,
      generation: request.generation,
      state: 'missing',
      fidelity: 'best_available',
      validationState: 'metadata_match',
      byteCount: 0,
      recordCount: 0,
    }),
    getDebugSnapshot: async (sessionId) => ({
      sessionId,
      sourceFingerprint: 'mock',
      sourcePath: 'mock',
      sourcePathRedacted: 'mock',
      chrom: 'mock',
      coordinateReady: false,
      validationState: 'metadata_match',
      openedAt: Date.now(),
      trackStates: [],
      open: {
        acceptedAt: Date.now(),
        shellCreatedAt: Date.now(),
        status: 'source_accepted',
      },
      budgets: {
        maxSequenceWindowBases: 0,
        maxAnnotationViewportTileBases: 0,
        maxAnnotationViewportTileBytes: 0,
      },
      queues: {
        pendingRequests: 0,
        recentRequestCount: 0,
        workerCount: 0,
      },
      recentRequests: [],
    }),
    getSession: async (sessionId) => ({
      sessionId,
      sourcePath: 'mock',
      sourceFingerprint: 'mock',
      chrom: 'mock',
      openReady: false,
      coordinateReady: false,
      validationState: 'metadata_match',
      tracks: [],
      openedAt: Date.now(),
    }),
    cancelRequest: async (sessionId, requestId) => ({
      sessionId,
      requestId,
      cancelled: false,
    }),
    getFeatureDetails: async (_sessionId, request) => ({
      chrom: request.chrom,
      ...(request.featureId ? { featureId: request.featureId } : {}),
      feature: null,
      relatedFeatures: [],
      sourceRecordCount: 0,
      window: { start: request.start, end: request.end },
      truncated: false,
    }),
    getFeatureDetailsByManifest: async (_manifest, request) => ({
      chrom: request.chrom,
      ...(request.featureId ? { featureId: request.featureId } : {}),
      feature: null,
      relatedFeatures: [],
      sourceRecordCount: 0,
      window: { start: request.start, end: request.end },
      truncated: false,
    }),
    getSequenceWindow: async (sessionId, request, requestId = 'mock-sequence-window') => ({
      sessionId,
      requestId,
      chrom: request.chrom,
      start: request.start,
      end: request.end,
      generation: request.generation,
      validationState: 'metadata_match',
      byteCount: 0,
      bases: '',
    }),
    getSequence: async () => '',
    getFeatures: async () => [],
    searchSequence: async (_manifest, _chrom, _motif, _opts, control) => {
      control.signal?.throwIfAborted();
      return [];
    },
    searchAssemblySequence: async (_request, options) => {
      options?.signal?.throwIfAborted();
      return { hits: [], truncated: false };
    },
    cancelSequenceSearch: async () => false,
  },
  window: {
    showMenu: async () => {},
    setTitleBarTheme: async () => {},
    minimize: async () => {},
    maximize: async () => {},
    unmaximize: async () => {},
    close: async () => {},
    isMaximized: async () => false,
    setSize: async () => {},
    setPosition: async () => {},
    getSize: async () => ({ width: 1200, height: 800 }),
    getPosition: async () => ({ x: 0, y: 0 }),
    getDisplayColorSpace: async () => null,
    setZoomLevel: async () => ({ status: 'unavailable' }),
  },
  on: () => () => {},
  agentTools: {
    onCall: () => () => {},
    onCancel: () => () => {},
    respond: () => {},
  },
  agentConfirm: {
    onRequest: () => () => {},
    onCancel: () => () => {},
    respond: () => {},
    onUserInputRequest: () => () => {},
    onUserInputCancel: () => () => {},
    respondUserInput: () => {},
  },
  largeFileImportDialog: {
    onRequest: () => () => {},
    onCancel: () => () => {},
    respond: () => {},
  },
  startup: {
    getState: async () => ({ loadId: 'browser', pageLoaded: true, shellReady: false }),
    isErrorReportingEnabled: async () => false,
    acknowledge: async () => true,
  },
  app: {
    reportDirtyState: () => {},
    saveAllDone: () => {},
  },
  update: {
    install: async () => ({
      status: 'failed',
      message: 'Automatic update installation is available only in the desktop app.',
    }),
    retry: async () => {},
    checkManual: async () => {},
    simulate: async () => {},
  },
  keyring: {
    hasPassword: hasBrowserMockPassword,
    getPassword: getBrowserMockPassword,
    setPassword: setBrowserMockPassword,
    deletePassword: deleteBrowserMockPassword,
  },
  genomeCredentials: {
    save: async () => {
      throw new Error('Private genomic source credentials are only available in the desktop app.');
    },
    status: async (authRef: string) => ({ authRef, connected: false }),
    prepare: async () => {
      throw new Error('Private genomic source credentials are only available in the desktop app.');
    },
    remove: async (authRef: string) => ({ authRef, removed: false }),
  },
  workspaceMutations: { onLifecycle: () => () => {} },
  compute: {
    recoverLegacyResult: async () => {
      throw new Error('Compute recovery is only available in the desktop app.');
    },
    listProviders: async () => [],
    installManifest: async () => ({
      ok: false,
      kind: 'sidecar_unavailable',
      message: 'Custom compute endpoints are only available in the desktop app.',
    }),
    removeCustomProvider: async () => ({
      ok: false,
      kind: 'not_found',
      message: 'Custom compute endpoints are only available in the desktop app.',
    }),
    connect: async () => ({
      ok: false,
      kind: 'sidecar_unavailable',
      message: 'Compute providers are only available in the desktop app.',
    }),
    test: async () => ({
      ok: false,
      kind: 'sidecar_unavailable',
      message: 'Compute providers are only available in the desktop app.',
    }),
    disconnect: async (providerId: string) => ({ ok: true, providerId, removed: false }),
    recordJobIntent: async () => {
      throw new Error('Compute jobs are only available in the desktop app.');
    },
    markJobSubmitted: async () => null,
    markJobSubmissionUnknown: async () => null,
    markJobFailed: async () => null,
    markJobCanceled: async () => null,
    markJobImported: async () => null,
    listJobs: async () => [],
    listJobsSnapshot: async () => {
      throw new Error('Compute jobs are only available in the desktop app.');
    },
    findJob: async () => null,
  },
  cloudSync: {
    backupWorkspace: async () => {
      throw new Error('Cloud sync is only available in the desktop app.');
    },
    shareWorkspace: async () => {
      throw new Error('Cloud sync is only available in the desktop app.');
    },
    listSnapshots: async () => [],
    restoreSnapshot: async () => {
      throw new Error('Cloud restore is only available in the desktop app.');
    },
    getStatus: async (workspaceUuid) => browserMockSyncStatus(parseWorkspaceUuid(workspaceUuid)),
    subscribeStatus: (workspaceUuid, callback) => {
      const parsedWorkspaceUuid = parseWorkspaceUuid(workspaceUuid);
      const statusEvent: WorkspaceSyncStatusEvent = {
        workspaceUuid: parsedWorkspaceUuid,
        status: browserMockSyncStatus(parsedWorkspaceUuid),
        reason: 'subscribe',
        sequence: ++browserMockSyncSequence,
        emittedAt: Date.now(),
      };
      callback(statusEvent);
      return () => {};
    },
    onOrganizationRegistryChanged: () => () => {},
    onReplicaLifecycle: () => () => {},
    setEnabled: async (workspaceUuid, enabled) => {
      parseWorkspaceUuid(workspaceUuid);
      parseWorkspaceSyncEnabled(enabled);
      return workspaceSyncNotImplemented('setEnabled');
    },
    listOrganizations: async () => workspaceSyncNotImplemented('listOrganizations'),
    createOrganization: async () => workspaceSyncNotImplemented('createOrganization'),
    updateOrganization: async () => workspaceSyncNotImplemented('updateOrganization'),
    deleteOrganization: async () => workspaceSyncNotImplemented('deleteOrganization'),
    listOrganizationDirectory: async () => workspaceSyncNotImplemented('listOrganizationDirectory'),
    getOrganizationProvisioningStatus: async () =>
      workspaceSyncNotImplemented('getOrganizationProvisioningStatus'),
    openOrganizationProvisioningPortal: async () =>
      workspaceSyncNotImplemented('openOrganizationProvisioningPortal'),
    setOrganizationProvisioningGroupRole: async () =>
      workspaceSyncNotImplemented('setOrganizationProvisioningGroupRole'),
    listOrganizationAudit: async () => workspaceSyncNotImplemented('listOrganizationAudit'),
    inviteOrganizationMember: async () => workspaceSyncNotImplemented('inviteOrganizationMember'),
    resendOrganizationInvite: async () => workspaceSyncNotImplemented('resendOrganizationInvite'),
    revokeOrganizationInvite: async () => workspaceSyncNotImplemented('revokeOrganizationInvite'),
    changeOrganizationMemberRole: async () =>
      workspaceSyncNotImplemented('changeOrganizationMemberRole'),
    removeOrganizationMember: async () => workspaceSyncNotImplemented('removeOrganizationMember'),
    transferOrganizationOwnership: async () =>
      workspaceSyncNotImplemented('transferOrganizationOwnership'),
    prepareOrganizationRegistryClaim: async () =>
      workspaceSyncNotImplemented('prepareOrganizationRegistryClaim'),
    claimOrganizationRegistryEntity: async () =>
      workspaceSyncNotImplemented('claimOrganizationRegistryEntity'),
    listCachedOrganizationRegistries: async () =>
      workspaceSyncNotImplemented('listCachedOrganizationRegistries'),
    getOrganizationRegistry: async () => workspaceSyncNotImplemented('getOrganizationRegistry'),
    getOrganizationRegistryRecordSyncStatus: async () =>
      workspaceSyncNotImplemented('getOrganizationRegistryRecordSyncStatus'),
    getOrganizationRegistrySavedRecordReview: async () =>
      workspaceSyncNotImplemented('getOrganizationRegistrySavedRecordReview'),
    resolveOrganizationRegistrySavedRecord: async () =>
      workspaceSyncNotImplemented('resolveOrganizationRegistrySavedRecord'),
    getOrganizationRegistryRecordDetails: async () =>
      workspaceSyncNotImplemented('getOrganizationRegistryRecordDetails'),
    syncOrganizationRegistry: async () => workspaceSyncNotImplemented('syncOrganizationRegistry'),
    mutateOrganizationRegistry: async () =>
      workspaceSyncNotImplemented('mutateOrganizationRegistry'),
    configureOrganizationRegistry: async () =>
      workspaceSyncNotImplemented('configureOrganizationRegistry'),
    getOrganizationRegistrySyncHealth: async () =>
      workspaceSyncNotImplemented('getOrganizationRegistrySyncHealth'),
    getOrganizationDeletionImpact: async () =>
      workspaceSyncNotImplemented('getOrganizationDeletionImpact'),
    resolveOrganizationRegistryConflict: async () =>
      workspaceSyncNotImplemented('resolveOrganizationRegistryConflict'),
    listAccess: async (workspaceUuid) => {
      parseWorkspaceUuid(workspaceUuid);
      return workspaceSyncNotImplemented('listAccess');
    },
    setAccess: async (workspaceUuid) => {
      parseWorkspaceUuid(workspaceUuid);
      return workspaceSyncNotImplemented('setAccess');
    },
    inviteCollaborator: async (workspaceUuid) => {
      parseWorkspaceUuid(workspaceUuid);
      return workspaceSyncNotImplemented('inviteCollaborator');
    },
    revokeInvite: async (workspaceUuid) => {
      parseWorkspaceUuid(workspaceUuid);
      return workspaceSyncNotImplemented('revokeInvite');
    },
    resendInvite: async (workspaceUuid) => {
      parseWorkspaceUuid(workspaceUuid);
      return workspaceSyncNotImplemented('resendInvite');
    },
    reconcile: async (workspaceUuid) => {
      parseWorkspaceUuid(workspaceUuid);
      return workspaceSyncNotImplemented('reconcile');
    },
    getMergeConflict: async (workspaceUuid) => {
      parseWorkspaceUuid(workspaceUuid);
      return workspaceSyncNotImplemented('getMergeConflict');
    },
    resolveMergeConflict: async (workspaceUuid) => {
      parseWorkspaceUuid(workspaceUuid);
      return workspaceSyncNotImplemented('resolveMergeConflict');
    },
    forceSync: async (workspaceUuid) => {
      parseWorkspaceUuid(workspaceUuid);
      return workspaceSyncNotImplemented('forceSync');
    },
    copyShareLink: async (workspaceUuid) => {
      parseWorkspaceUuid(workspaceUuid);
      return workspaceSyncNotImplemented('copyShareLink');
    },
    listSyncedProjects: async () => [],
    openSyncedProject: async (remoteWorkspaceId) => {
      parseRemoteWorkspaceId(remoteWorkspaceId);
      return workspaceSyncNotImplemented('openSyncedProject');
    },
    recoverScientificDrafts: async (workspaceUuid, candidateId) => {
      parseWorkspaceUuid(workspaceUuid);
      parseRemoteWorkspaceId(candidateId, 'candidateId');
      return workspaceSyncNotImplemented('recoverScientificDrafts');
    },
    resolveConflict: async (workspaceUuid, resolution) => {
      parseWorkspaceUuid(workspaceUuid);
      parseWorkspaceSyncConflictResolution(resolution);
      return workspaceSyncNotImplemented('resolveConflict');
    },
    deleteCloudCopy: async (workspaceUuid) => {
      parseWorkspaceUuid(workspaceUuid);
      return workspaceSyncNotImplemented('deleteCloudCopy');
    },
    updateSelection: async (workspaceUuid) => {
      parseWorkspaceUuid(workspaceUuid);
      return workspaceSyncNotImplemented('updateSelection');
    },
    previewUpload: async (workspaceUuid) => {
      parseWorkspaceUuid(workspaceUuid);
      return workspaceSyncNotImplemented('previewUpload');
    },
    preflightDeepShare: async (request) => {
      parseWorkspaceUuid(request.workspaceUuid);
      return {
        ok: false as const,
        code: 'WORKSPACE_NOT_READY' as const,
        message: 'Deep Share is only available in the desktop app.',
      };
    },
    publishDeepShare: async (request) => {
      parseWorkspaceUuid(request.workspaceUuid);
      return {
        ok: false as const,
        code: 'PUBLISH_FAILED' as const,
        message: 'Deep Share is only available in the desktop app.',
      };
    },
    cancelDeepShare: async () => ({ ok: true }),
  },
  agentSdk: {
    detect: async (_pathOverrides) => ({
      claudeCode: {
        cli: 'missing' as const,
        path: null,
        auth: 'unauthenticated' as const,
        defaultModel: null,
        keychainEntryPresent: null,
        credentialsFilePresent: null,
      },
      codex: {
        cli: 'missing' as const,
        path: null,
        auth: 'unauthenticated' as const,
        defaultModel: null,
        authMode: null,
        authFilePresent: false,
      },
      grok: {
        cli: 'missing' as const,
        path: null,
        auth: 'unauthenticated' as const,
        defaultModel: null,
      },
    }),
    getHelperLifecycleSnapshot: async () => ({
      active: 0,
      started: 0,
      settled: 0,
      peakActive: 0,
    }),
    getExternalMcpRegistration: async () => ({
      state: 'development-build' as const,
      launcher: null,
      clients: [],
    }),
    refreshExternalMcpRegistration: async () => ({
      state: 'development-build' as const,
      launcher: null,
      clients: [],
    }),
    getMcpHttpStatus: async () => ({
      enabled: false,
      port: DEFAULT_MCP_HTTP_PORT,
      allowedHosts: [],
      state: 'unavailable' as const,
      url: null,
    }),
    setMcpHttp: async (settings) => ({
      ...settings,
      state: 'unavailable' as const,
      url: null,
    }),
    probeMatrix: async () => [
      {
        transport: 'codex-sdk' as const,
        cliInstalled: false,
        authenticated: false,
        sdkVersion: null,
        cliVersion: null,
        toolAccess: 'none' as const,
        permission: {
          mode: 'unsupported' as const,
          promptSurface: 'not_supported' as const,
          nonInteractiveDenial: 'not_supported' as const,
        },
        releaseMode: 'unsupported' as const,
        stop: {
          modelStream: 'not_supported' as const,
          providerTool: 'not_supported' as const,
          childProcessReaping: 'not_supported' as const,
          mechanisms: [],
          userVisibleStopState: 'unsupported' as const,
        },
        warnings: ['Agent SDK probes are not available in the browser mock.'],
      },
      {
        transport: 'claude-agent-sdk' as const,
        cliInstalled: false,
        authenticated: false,
        sdkVersion: null,
        cliVersion: null,
        toolAccess: 'none' as const,
        permission: {
          mode: 'unsupported' as const,
          promptSurface: 'not_supported' as const,
          nonInteractiveDenial: 'not_supported' as const,
        },
        releaseMode: 'unsupported' as const,
        stop: {
          modelStream: 'not_supported' as const,
          providerTool: 'not_supported' as const,
          childProcessReaping: 'not_supported' as const,
          mechanisms: [],
          userVisibleStopState: 'unsupported' as const,
        },
        warnings: ['Agent SDK probes are not available in the browser mock.'],
      },
      {
        transport: 'grok-acp' as const,
        cliInstalled: false,
        authenticated: false,
        sdkVersion: null,
        cliVersion: null,
        toolAccess: 'none' as const,
        permission: {
          mode: 'unsupported' as const,
          promptSurface: 'not_supported' as const,
          nonInteractiveDenial: 'not_supported' as const,
        },
        releaseMode: 'unsupported' as const,
        stop: {
          modelStream: 'not_supported' as const,
          providerTool: 'not_supported' as const,
          childProcessReaping: 'not_supported' as const,
          mechanisms: [],
          userVisibleStopState: 'unsupported' as const,
        },
        warnings: ['Agent SDK probes are not available in the browser mock.'],
      },
    ],
    onTraceEvent: () => () => {},
    onAuthEvent: () => () => {},
    cancelQuery: async () => ({ ok: true, cancelled: false }),
    authenticate: async (transport, options) => ({
      authId: options?.authId ?? 'browser-mock-auth',
      transport,
      ok: false,
      status: 'not_installed' as const,
      command: [],
      output: '',
      error: 'Agent CLI sign-in is not available in the browser mock.',
      durationMs: 0,
    }),
    query: async (transport) => ({
      transport,
      ok: false,
      text: '',
      error: 'Agent SDK probes are not available in the browser mock.',
      durationMs: 0,
    }),
  },
  agentCapabilities: {
    discover: async (request) => ({
      schemaVersion: 1,
      snapshotId: `browser-mock-${request.provider}`,
      provider: request.provider,
      providerVersion: null,
      accountFingerprint: null,
      workspaceFingerprint: null,
      capturedAt: 0,
      controls: [],
    }),
    resolve: async () => ({ ok: false, reason: 'stale-snapshot' as const }),
    inspectSkill: async () => ({
      ok: false,
      error: 'Skill inspection is not available in the browser mock.',
    }),
    forkConversation: async () => ({
      ok: false,
      error: 'Conversation forking is not available in the browser mock.',
    }),
    listManaged: async () => ({ commands: [], skills: [], memory: [] }),
    saveCommand: async () => ({
      ok: false,
      error: 'Custom commands are not available in the browser mock.',
    }),
    saveSkill: async () => ({
      ok: false,
      error: 'Managed skills are not available in the browser mock.',
    }),
    importSkill: async () => ({
      ok: false,
      error: 'Managed skills are not available in the browser mock.',
    }),
    setSkillEnabled: async () => ({
      ok: false,
      error: 'Managed skills are not available in the browser mock.',
    }),
    setProviderSkillEnabled: async () => ({
      ok: false,
      error: 'CLI skill policies are not available in the browser mock.',
    }),
    listSkillPacks: async () => [],
    browseSkillPack: async () => ({
      ok: false,
      error: 'The skill catalog is not available in the browser mock.',
    }),
    reviewCatalogSkill: async () => ({
      ok: false,
      error: 'The skill catalog is not available in the browser mock.',
    }),
    installCatalogSkill: async () => ({
      ok: false,
      error: 'The skill catalog is not available in the browser mock.',
    }),
    removeSkill: async () => ({
      ok: false,
      error: 'Managed skills are not available in the browser mock.',
    }),
    removeCommand: async () => ({
      ok: false,
      error: 'Custom commands are not available in the browser mock.',
    }),
    saveMemory: async () => ({
      ok: false,
      error: 'Agent memory is not available in the browser mock.',
    }),
    removeMemory: async () => ({
      ok: false,
      error: 'Agent memory is not available in the browser mock.',
    }),
    resetProviderMemory: async () => ({
      ok: false,
      error: 'Provider memory is not available in the browser mock.',
    }),
    inspectProviderPlugin: async () => ({
      ok: false,
      error: 'Provider plugins are not available in the browser mock.',
    }),
    installProviderPlugin: async () => ({
      ok: false,
      error: 'Provider plugins are not available in the browser mock.',
    }),
    removeProviderPlugin: async () => ({
      ok: false,
      error: 'Provider plugins are not available in the browser mock.',
    }),
  },
  agentAttachments: {
    capture: async () => ({
      ok: false,
      error: 'AI attachments are not available in the browser mock.',
    }),
    read: async () => ({
      ok: false,
      error: 'AI attachments are not available in the browser mock.',
    }),
  },
  agentSession: {
    onEvent: () => () => {},
    start: async (request) => ({
      sessionId: request.sessionId ?? 'browser-mock-session',
      provider: request.provider,
      authorityProfileId: request.authorityProfileId,
      ok: false,
      text: '',
      error: 'Agent sessions are not available in the browser mock.',
      durationMs: 0,
      stopState: 'failed' as const,
      workspaceProvenance: {
        policy: request.workspaceGrounding,
        grounded: false,
        completedWorkspaceTools: [],
        completedWorkspaceResources: [],
      },
    }),
    cancel: async () => ({ ok: true, cancelled: false, state: 'not_found' as const }),
    get: async () => null,
    listSchedules: async () => [],
    cancelSchedule: async () => ({ ok: false, schedule: null }),
    listAlwaysAllowRules: async () => [],
    setAlwaysAllowRuleEnabled: async () => [],
    removeAlwaysAllowRule: async () => [],
    permissionCatalog: async () => BUILT_IN_AGENT_PERMISSION_CATALOG,
  },
  conversationLedger: {
    appendEvent: async () => ({ ok: false, event: null }),
    unlinkConversation: async () => ({ ok: true }),
  },
  config: {
    getApiUrl: async () => getBrowserMockApiUrl(),
    getSidecarStatus: async () => 'ready',
    restartSidecar: async () => 'ready',
  },
  feedback: {
    report: async () => ({
      ok: false,
      code: 'FEEDBACK_UNAVAILABLE',
      error: 'Agent reporting requires the DNAForge desktop app.',
      retriable: false,
      stateChanged: false,
      partialEffects: [],
    }),
    send: async (payload) => ({ success: true, submission_id: payload.submission_id }),
    cancel: async (id) => ({ success: false, submission_id: id, error: 'cancelled' }),
  },
  internalFixtures: createUnavailablePort<PlatformBridge['internalFixtures']>(
    'Internal fixtures require Electron.'
  ),
  analytics: {
    getRuntimeConfig: async () => null,
    writeTableNotebookReceipt: async () => false,
    getOptIn: async () => false,
    persistConsent: async () => {},
    syncContext: async () => ({
      accepted: false,
      authority: {
        actorKind: 'unknown',
        executionMode: 'interactive',
        impersonated: false,
      },
    }),
    setConsent: async () => {},
  },
  convertFileSrc: async (path) => `https://placehold.co/800x600?text=${encodeURIComponent(path)}`,
};
