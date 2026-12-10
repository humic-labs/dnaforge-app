import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { MigrationRun } from '../../../shared/benchling-migration';
import { createTestDb } from '../../__tests__/test-db';
import { ContentArchive } from '../content-archive';
import { intakeLocalBenchlingExportBundle } from '../local-export-bundle';
import { unlockMigrationWorkspace } from '../staging-workspace';
import { MigrationStore } from '../store';
import { buildSyntheticNativeExportZip } from './native-export-zip-fixture';

export async function createStoredZipRun({
  name,
  displayName,
  workspacePath,
  sourcePath,
  now,
}: {
  name: string;
  displayName: string;
  workspacePath: string;
  sourcePath: string;
  now: () => string;
}): Promise<MigrationRun> {
  const artifact = await intakeLocalBenchlingExportBundle({ workspacePath, sourcePath });
  if (artifact.format !== 'zip') throw new Error('Expected a ZIP artifact.');
  return {
    version: 1,
    id: `run-${name}`,
    workspaceId: `workspace-${name}`,
    workspacePath,
    displayName,
    scope: {
      version: 1,
      kind: 'folder',
      acquisition: 'local_bundle',
      folder: {
        id: 'lib_SELECTED_ROOT',
        url: 'https://benchling.com/exampleuser/f_/lib_SELECTED_ROOT-selected-root',
        objectType: 'folder',
      },
      includeChildren: false,
      includeArchived: false,
    },
    binding: null,
    state: 'scope_planning',
    resumeState: null,
    attempt: 0,
    converterVersions: {},
    createdAt: now(),
    updatedAt: now(),
    startedAt: now(),
    unlockedAt: null,
    lastError: null,
    localExportArtifact: {
      schema: artifact.schema,
      format: artifact.format,
      logicalFilename: artifact.logicalFilename,
      sha256: artifact.sha256,
      sizeBytes: artifact.sizeBytes,
      immutableLocalPath: artifact.immutableLocalPath,
      capturedAt: now(),
      archive: artifact.archive,
      resources: [],
    },
  };
}

export function testFinalizationDeps(globalDb: ReturnType<typeof createTestDb>) {
  return {
    resolveHeadCommit: async () => 'a'.repeat(40),
    commitAllIfDirty: async () => 'b'.repeat(40),
    openTransactionDb: () => ({ db: globalDb, close: () => undefined }),
  };
}

export async function passingRenderValidator(input: {
  selectedSourceObjectIds: readonly string[];
}): Promise<Array<{ sourceObjectId: string; passed: boolean }>> {
  return input.selectedSourceObjectIds.map((sourceObjectId) => ({
    sourceObjectId,
    passed: true,
  }));
}

export function monotonicClock(start: string): () => string {
  let value = Date.parse(start);
  return () => {
    value += 1_000;
    return new Date(value).toISOString();
  };
}

export function openStoredZipTestWorkspace(
  workspacePath: string,
  exportDirectory: string,
  now: () => string
) {
  const archive = new ContentArchive(join(workspacePath, '.dnaforge', 'migration', 'archive'));
  const db = createTestDb();
  const store = new MigrationStore(db);

  async function writeBytes(filename: string, bytes: Uint8Array): Promise<string> {
    const path = join(exportDirectory, filename);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    return path;
  }

  return {
    store,
    close: () => db.close(),
    dependencies: () => ({
      store,
      archive,
      now,
      renderValidator: passingRenderValidator,
      persistPassedReport: async () => undefined,
    }),
    unlock: (globalDb: ReturnType<typeof createTestDb>) =>
      unlockMigrationWorkspace({
        workspacePath,
        globalDb,
        now,
        openStore: () => store,
        finalizationDeps: testFinalizationDeps(globalDb),
      }),
    writeBytes,
    writeZip(filename: string, entries: Parameters<typeof buildSyntheticNativeExportZip>[0]) {
      return writeBytes(filename, Buffer.from(buildSyntheticNativeExportZip(entries).bytes));
    },
    async importedFiles(): Promise<string[]> {
      const files: string[] = [];
      async function walk(relative: string): Promise<void> {
        for (const entry of await readdir(join(workspacePath, relative), { withFileTypes: true })) {
          const next = `${relative}/${entry.name}`;
          if (entry.isDirectory()) await walk(next);
          else if (entry.isFile()) files.push(next);
        }
      }
      await walk('Benchling Imports');
      return files.sort();
    },
  };
}
