import { db as settings } from '../../main/__tests__/settings-panel-database';
import { sheetSyncFinalizationAcknowledged } from './sheet-sync-local-state';
import { temporaryDirectoryFixtureSync } from '../../test/fixtures/temporary-directories';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { writeWorkspaceTextFileAtomicInMain } from '../../main/primer-artifact-files';
import { sheetSyncWorkspace } from '../../main/__tests__/sheet-sync-workspace';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import type { SheetSyncConnection, SheetSyncSnapshot } from './sheet-sync-connection';
import { parseSheetSyncConnection, sheetSyncConnectionRelativePath } from './sheet-sync-connection';
import { createExcelSheetSyncConnection, pullExcelSheetConnection } from './sheet-sync-runtime';
const mocks = vi.hoisted(() => ({
  readWorkbook: vi.fn(),
  googleWorksheet: vi.fn(),
  googleGrant: vi.fn(),
  query: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  importSet: vi.fn(),
  reconcile: vi.fn(),
  authorization: vi.fn(),
}));
vi.mock('../../platform', () => ({
  platform: () => ({
    fs: { ...disk.fs, readFile: mocks.readWorkbook },
    db: settings,
    shell: { execute: executeGit },
    googleSheets: { worksheet: mocks.googleWorksheet },
  }),
}));
vi.mock('../../db/workspace-catalog', async (load) => ({
  ...(await load<typeof import('../../db/workspace-catalog')>()),
  resolveWorkspaceId: async () => 1,
  resolveWorkspaceScope: async (root: string) => root,
}));
vi.mock('../../services/workspace-mutation-transaction', () => ({
  withRendererWorkspaceMutation: async (
    _root: string,
    operation: (token: string) => Promise<unknown>
  ) => operation('project-lease'),
}));
vi.mock('../../services/workspace-operations', () => ({
  reconcileWorkspaceAfterFilesChanged: mocks.reconcile,
}));
vi.mock('../../services/lims-entity-mutations', () => ({ updateLimsEntity: mocks.update }));
vi.mock('./sheet-sync-local-state', async (load) => ({
  ...(await load<typeof import('./sheet-sync-local-state')>()),
  localSheetSyncAuthorization: mocks.authorization,
  localGoogleSheetSyncGrant: mocks.googleGrant,
}));
vi.mock('./operations', async (load) => ({
  ...(await load<typeof import('./operations')>()),
  queryLimsEntities: mocks.query,
}));
vi.mock('./import-set', () => ({ persistImportSet: mocks.importSet }));
vi.mock('./sheet-sync-artifacts', async (load) => ({
  ...(await load<typeof import('./sheet-sync-artifacts')>()),
  createSheetSyncArtifact: mocks.create,
  updateSheetSyncPrimer: vi.fn(),
}));
const disk = sheetSyncWorkspace();
function writeFixture(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}
function git(args: string[]) {
  return spawnSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    {
      cwd: disk.root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: devNull,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
      },
    }
  );
}
function executeGit(command: string, args: string[], cwd: string, mutationToken: string) {
  expect([command, cwd, mutationToken]).toEqual(['git', disk.root, 'project-lease']);
  if (args[0] === 'commit' && finalizationFailure === 'commit') {
    finalizationFailure = null;
    throw new Error('Injected commit failure');
  }
  const result = git(args);
  if (result.error) throw result.error;
  return { stdout: result.stdout, stderr: result.stderr, code: result.status };
}
const entities = new Map<
  string,
  {
    id: string;
    kind: string;
    name: string;
    fields: Record<string, unknown>;
    eventSeq: number;
    tombstone: boolean;
    archivedAt: number | null;
  }
>();
const connection: SheetSyncConnection = {
  schema: 'dnaforge.sheet-sync',
  schemaVersion: 1,
  id: 'd788e456-ebdf-4672-818c-d5e6a1ff99b4',
  importSetId: 'connected-import-set',
  source: {
    path: '/master.xlsx',
    sheetName: 'Strains',
    keyColumn: 'ID',
    forcedKind: 'strain',
    columnMappings: [
      { sourceColumn: 'ID', mappingMode: 'source_only' },
      { sourceColumn: 'Name', mappingMode: 'mapped', mappedField: 'entity.name' },
      { sourceColumn: 'Notes', mappingMode: 'mapped', mappedField: 'fields.notes' },
      { sourceColumn: 'Genotype', mappingMode: 'mapped', mappedField: 'fields.genotypeCanonical' },
    ],
  },
  destinationRelativePath: '',
  revision: `sha256:${'0'.repeat(64)}`,
  enabled: true,
  pending: null,
  finalization: null,
  checkpoints: [],
};
let connectionPath: string;
let failCheckpoint = false;
let finalizationFailure: 'after-revision' | 'import-set' | 'reconcile' | 'commit' | null = null;
const tempSource = temporaryDirectoryFixtureSync();
let workbookPath: string;
function saveWorkbook(rows: Array<{ key: string; name: string; notes: string }>) {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ['ID', 'Name', 'Notes', 'Genotype'],
    ...rows.map((row) => [row.key, row.name, row.notes, 'wildtype']),
  ]);
  XLSX.utils.book_append_sheet(book, sheet, 'Strains');
  writeFileSync(workbookPath, XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }));
}
function stored() {
  return parseSheetSyncConnection(readFileSync(connectionPath, 'utf8'));
}
beforeEach(() => {
  vi.resetAllMocks();
  connectionPath = join(disk.root, sheetSyncConnectionRelativePath(connection.id));
  entities.clear();
  failCheckpoint = false;
  finalizationFailure = null;
  workbookPath = join(tempSource('sheet-source-'), 'master.xlsx');
  if ('path' in connection.source) connection.source.path = workbookPath;
  mocks.readWorkbook.mockImplementation((path: string) => readFileSync(path));
  mocks.authorization.mockResolvedValue('authorized');
  mocks.reconcile.mockImplementation(async () => {
    if (finalizationFailure === 'reconcile') {
      finalizationFailure = null;
      throw new Error('Injected reconcile failure');
    }
  });
  writeFixture(connectionPath, JSON.stringify(connection));
  disk.fs.writeWorkspaceTextFileAtomic.mockImplementation(async (input) => {
    const { path, content } = input;
    expect(input.workspaceRoot).toBe(disk.root);
    if (
      failCheckpoint &&
      path === connectionPath &&
      JSON.parse(content).pending === null &&
      JSON.parse(content).checkpoints.length
    ) {
      failCheckpoint = false;
      throw new Error('Interrupted after artifact creation');
    }
    const saved = await writeWorkspaceTextFileAtomicInMain(input);
    if (
      finalizationFailure === 'after-revision' &&
      path === connectionPath &&
      JSON.parse(content).revision !== connection.revision &&
      JSON.parse(content).pending === null
    ) {
      finalizationFailure = null;
      throw new Error('Injected after-revision failure');
    }
    return saved;
  });
  mocks.query.mockImplementation(async () => [...entities.values()]);
  mocks.importSet.mockImplementation(async () => {
    if (finalizationFailure === 'import-set') {
      finalizationFailure = null;
      throw new Error('Injected import-set failure');
    }
    const path = '.waypoint/import-sets/connected-import-set/manifest.json';
    writeFixture(join(disk.root, path), JSON.stringify({ members: stored().checkpoints }));
    return { importSet: { id: connection.importSetId }, relativePaths: [path] };
  });
  saveWorkbook([{ key: '001', name: 'Before', notes: 'Source' }]);
  mocks.create.mockImplementation(
    async ({
      row,
      intent,
    }: {
      row: SheetSyncSnapshot['rows'][number];
      intent: { entityId: string };
    }) => {
      expect(stored().pending?.operation.kind).toBe('create');
      if (!entities.has(intent.entityId))
        entities.set(intent.entityId, {
          id: intent.entityId,
          ...row.record,
          eventSeq: 1,
          tombstone: false,
          archivedAt: null,
        });
      writeFixture(
        join(disk.root, 'records', `${intent.entityId}.entity.json`),
        JSON.stringify(entities.get(intent.entityId))
      );
      return {
        key: row.key,
        entityId: intent.entityId,
        artifactRelativePath: `records/${intent.entityId}.entity.json`,
        source: row.record,
        applied: row.record,
      };
    }
  );
  mocks.update.mockImplementation(
    async (input: {
      id: string;
      operationId: string;
      expectedEventSeq: number;
      name: string;
      fields: Record<string, unknown>;
    }) => {
      const pending = stored().pending?.operation;
      expect(pending?.kind).toBe('update-record');
      if (pending?.kind === 'update-record') expect(pending.operationId).toBe(input.operationId);
      const current = entities.get(input.id);
      if (!current || current.eventSeq !== input.expectedEventSeq) throw new Error('Stale entity');
      const updated = {
        ...current,
        name: input.name,
        fields: input.fields,
        eventSeq: current.eventSeq + 1,
      };
      entities.set(input.id, updated);
      writeFixture(join(disk.root, 'records', `${input.id}.entity.json`), JSON.stringify(updated));
      return updated;
    }
  );
});
describe('living Excel pull transaction', () => {
  it('refuses an unsupported sync kind before reading the source or changing the project', async () => {
    await expect(
      createExcelSheetSyncConnection({
        workspaceRoot: '/workspace',
        source: {
          path: '/master.xlsx',
          sheetName: 'Records',
          keyColumn: 'id',
          forcedKind: 'unsupported-kind',
          columnMappings: [],
        },
        destinationRelativePath: 'Records',
      })
    ).rejects.toThrow();
    expect(mocks.readWorkbook).not.toHaveBeenCalled();
    expect(disk.fs.writeWorkspaceTextFileAtomic).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('recovers an interrupted artifact creation with the same ID before applying a newer sheet revision', async () => {
    failCheckpoint = true;
    await expect(
      pullExcelSheetConnection({ workspaceRoot: disk.root, id: connection.id })
    ).rejects.toThrow('Interrupted');
    expect(entities.size).toBe(1);
    const id = [...entities.keys()][0];
    expect(stored().pending?.operation.kind).toBe('create');
    saveWorkbook([{ key: '001', name: 'After', notes: 'New source' }]);
    const result = await pullExcelSheetConnection({ workspaceRoot: disk.root, id: connection.id });
    expect(entities.size).toBe(1);
    expect(entities.get(id)?.name).toBe('After');
    expect(stored().checkpoints[0].entityId).toBe(id);
    expect(stored().pending).toBeNull();
    expect(result).toMatchObject({ created: 1, updated: 1 });
  });
  it('preserves local fields, reports simultaneous changes, and never deletes a missing row', async () => {
    await pullExcelSheetConnection({ workspaceRoot: disk.root, id: connection.id });
    const entity = [...entities.values()][0];
    entity.fields.customLocalTag = 'Keep';
    saveWorkbook([{ key: '001', name: 'Renamed', notes: 'Source' }]);
    await pullExcelSheetConnection({ workspaceRoot: disk.root, id: connection.id });
    expect(entities.get(entity.id)?.fields.customLocalTag).toBe('Keep');
    const current = entities.get(entity.id);
    if (!current) throw new Error('Missing test entity');
    current.fields.notes = 'Local';
    current.eventSeq += 1;
    saveWorkbook([{ key: '001', name: 'Renamed', notes: 'Remote' }]);
    const conflict = await pullExcelSheetConnection({
      workspaceRoot: disk.root,
      id: connection.id,
    });
    expect(conflict?.conflicts).toEqual([{ key: '001', reason: 'both-edited' }]);
    expect(entities.get(entity.id)?.fields.notes).toBe('Local');
    saveWorkbook([]);
    const missing = await pullExcelSheetConnection({
      workspaceRoot: disk.root,
      id: connection.id,
    });
    expect(missing?.missingRows).toEqual(['001']);
    expect(entities.size).toBe(1);
    expect(stored().checkpoints).toHaveLength(1);
  });
  for (const phase of ['after-revision', 'import-set', 'reconcile', 'commit'] as const) {
    it(`retries incomplete ${phase} finalization on an unchanged source without duplicate records`, async () => {
      expect(git(['init', '--quiet']).status).toBe(0);
      finalizationFailure = phase;
      await expect(
        pullExcelSheetConnection({ workspaceRoot: disk.root, id: connection.id })
      ).rejects.toThrow('Injected');
      expect(entities.size).toBe(1);
      const intent = stored().finalization;
      if (!intent) throw new Error('Missing durable publication intent');
      expect(await sheetSyncFinalizationAcknowledged(disk.root, stored())).toBe(false);
      const firstEntityId = [...entities.keys()][0];
      await pullExcelSheetConnection({ workspaceRoot: disk.root, id: connection.id });
      expect(entities.size).toBe(1);
      expect([...entities.keys()][0]).toBe(firstEntityId);
      expect(stored().finalization?.id).toBe(intent.id);
      expect(await sheetSyncFinalizationAcknowledged(disk.root, stored())).toBe(true);
      const head = git(['rev-parse', 'HEAD']).stdout.trim();
      expect(head).toMatch(/^[a-f0-9]{40,64}$/);
      const rows = await settings.select('SELECT value FROM settings', []);
      expect(rows.map((row) => JSON.parse((row as { value: string }).value))).toContainEqual({
        id: intent.id,
        sourceRevision: intent.sourceRevision,
        gitCommit: head,
      });

      const reconciles = mocks.reconcile.mock.calls.length;
      await pullExcelSheetConnection({ workspaceRoot: disk.root, id: connection.id });
      expect(git(['rev-parse', 'HEAD']).stdout.trim()).toBe(head);
      expect(mocks.reconcile.mock.calls.length).toBe(reconciles);
    });
  }

  it('does not read an unapproved portable connection source or execute its pending work', async () => {
    mocks.authorization.mockResolvedValue('required');
    writeFixture(
      connectionPath,
      JSON.stringify({
        ...connection,
        pending: {
          revision: `sha256:${'a'.repeat(64)}`,
          snapshotHash: `sha256:${'a'.repeat(64)}`,
          snapshotRelativePath: `.waypoint/sheet-sync/snapshots/${'a'.repeat(64)}.json`,
          operation: {
            kind: 'create',
            rows: [{ owner: 'record', key: '001', entityId: 'foreign-target' }],
          },
        },
      })
    );
    await expect(
      pullExcelSheetConnection({ workspaceRoot: disk.root, id: connection.id })
    ).rejects.toThrow('Choose the workbook');
    expect(mocks.readWorkbook).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('preserves checkpoints when source access fails and performs no work while paused', async () => {
    const before = readFileSync(connectionPath, 'utf8');
    mocks.readWorkbook.mockRejectedValue(new Error('Permission denied'));
    await expect(
      pullExcelSheetConnection({ workspaceRoot: disk.root, id: connection.id })
    ).rejects.toThrow('Permission denied');
    expect(readFileSync(connectionPath, 'utf8')).toBe(before);
    expect(mocks.create).not.toHaveBeenCalled();
    writeFixture(connectionPath, JSON.stringify({ ...connection, enabled: false }));
    expect(
      await pullExcelSheetConnection({ workspaceRoot: disk.root, id: connection.id })
    ).toBeNull();
    expect(mocks.readWorkbook).toHaveBeenCalledTimes(1);
  });
});

describe('living Google pull through the shared artifact transaction', () => {
  it('creates stable row artifacts, retries finalization and applies later source edits without duplicate records', async () => {
    const google: SheetSyncConnection = {
      ...connection,
      source: {
        provider: 'google-sheets',
        spreadsheetId: 'source-id',
        sheetId: 17,
        keyColumn: 'ID',
        forcedKind: 'strain',
        columnMappings: [
          { sourceColumn: 'ID', mappingMode: 'source_only' },
          { sourceColumn: 'Name', mappingMode: 'mapped', mappedField: 'entity.name' },
          { sourceColumn: 'Notes', mappingMode: 'mapped', mappedField: 'fields.notes' },
          {
            sourceColumn: 'Genotype',
            mappingMode: 'mapped',
            mappedField: 'fields.genotypeCanonical',
          },
        ],
      },
    };
    writeFixture(connectionPath, JSON.stringify(google));
    mocks.googleGrant.mockResolvedValue('local-only-grant');
    const row = (values: string[]) =>
      values.map((display) => ({ kind: 'value', value: display, display }));
    mocks.googleWorksheet.mockResolvedValue({
      spreadsheetId: 'source-id',
      sheetId: 17,
      sheetTitle: 'Strains',
      revision: `sha256:${'c'.repeat(64)}`,
      rows: [
        row(['ID', 'Name', 'Notes', 'Genotype']),
        row(['001', 'First', 'Sheet note', 'wildtype']),
      ],
    });
    finalizationFailure = 'import-set';
    await expect(
      pullExcelSheetConnection({ workspaceRoot: disk.root, id: google.id })
    ).rejects.toThrow('import-set');
    expect(entities.size).toBe(1);
    const id = [...entities.keys()][0];
    await pullExcelSheetConnection({ workspaceRoot: disk.root, id: google.id });
    expect(entities.size).toBe(1);
    expect(stored().checkpoints[0].entityId).toBe(id);
    expect(mocks.readWorkbook).not.toHaveBeenCalled();
    expect(mocks.googleWorksheet).toHaveBeenCalledWith({
      grantId: 'local-only-grant',
      spreadsheetId: 'source-id',
      sheetId: 17,
    });
    mocks.googleWorksheet.mockResolvedValue({
      spreadsheetId: 'source-id',
      sheetId: 17,
      sheetTitle: 'Renamed tab',
      revision: `sha256:${'d'.repeat(64)}`,
      rows: [
        row(['ID', 'Name', 'Notes', 'Genotype']),
        row(['001', 'Updated', 'Next note', 'wildtype']),
      ],
    });
    const result = await pullExcelSheetConnection({ workspaceRoot: disk.root, id: google.id });
    expect(result?.updated).toBe(1);
    expect(entities.get(id)?.name).toBe('Updated');
    expect(entities.size).toBe(1);
    const connector = mocks.importSet.mock.calls.at(-1)?.[0].source.connector;
    expect(connector).toMatchObject({
      connectorType: 'google-sheets',
      externalDocumentId: 'source-id',
      externalSheetId: '17',
    });
    expect(JSON.stringify(stored())).not.toContain('local-only-grant');
  });
});
