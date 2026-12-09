import type { MigrationRun } from '../../../shared/benchling-migration';
import type { createTestDb } from '../../__tests__/test-db';
import { intakeLocalBenchlingExportBundle } from '../local-export-bundle';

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
