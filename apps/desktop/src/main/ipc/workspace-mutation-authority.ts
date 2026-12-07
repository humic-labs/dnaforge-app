import { assertWorkspaceWriteAllowed } from '../workspace-write-admission';
import type Database from 'better-sqlite3';

import {
  findKnownWorkspaceRoots,
  withKnownWorkspacePathMutation,
  workspaceMutationRootIdentity,
  tryAcquireWorkspaceMutationShared,
  withKnownWorkspacePathsMutationAcrossWorkspaces,
} from '../workspace-sync-mutation-lease';
import { workspaceLockKey } from '../workspace-path-canonicalizer';
import { workspaceMutationCapabilities } from './workspace-mutation-capability';
import { recoverNativeCatalogRecordPublications } from '../native-catalog-record-mutations';
import {
  assertRendererDatabaseStatementAllowed,
  notifyRendererDatabaseStatementSettled,
} from '../workspace-sync-database-fence';
import { isPathInsideBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import {
  assertUnversionedSequencePackageMutationAllowed,
  createRegisteredSequencePackagePublicationContext,
} from '../sequence-package-registry-publication';
import { assertEnrolledPrimerPathMutationAllowed } from '../primer-artifact-mutation-guard';
import { assertWorkspaceMigrationActionsSettled } from '../workspace-migration-admission';
import {
  assertProjectFilesystemMutationAllowed,
  type ProjectFilesystemMutationOptions,
} from '../project-filesystem-authority';
import { developmentScenarioRoots } from '../development-checkout';

interface DeclaredRendererWorkspaceMutationInput<T> {
  db: Database.Database;
  ownerId: number;
  workspaceRoot: string;
  mutationPaths?: readonly string[];

  additionalWorkspacePaths?: readonly string[];
  mutationToken?: string;
  operation: (lease?: () => void) => Promise<T>;
  fileWrite?: boolean;
  allowMocloKitDefinitions?: boolean;
  allowAppProjectRecords?: boolean;
}

export async function withDeclaredRendererWorkspaceMutation<T>(
  input: DeclaredRendererWorkspaceMutationInput<T>
): Promise<T> {
  const writePaths = input.mutationPaths?.length ? input.mutationPaths : [input.workspaceRoot];
  if (input.fileWrite) assertWorkspaceWriteAllowed(input.db, writePaths);
  const mutationPaths = input.mutationPaths ?? [];
  const additionalPaths = input.additionalWorkspacePaths ?? [];
  const resolvedRoots = findKnownWorkspaceRoots(input.db, [
    input.workspaceRoot,
    ...mutationPaths,
    ...additionalPaths,
  ]);
  const owningRoot = resolvedRoots[0];
  if (!owningRoot) throw new Error('WORKSPACE_MUTATION_UNKNOWN_WORKSPACE');
  const owningKey = workspaceLockKey(owningRoot, { allowDanglingSymlink: true });
  for (let index = 0; index < mutationPaths.length; index += 1) {
    const pathRoot = resolvedRoots[1 + index];
    if (!pathRoot || workspaceLockKey(pathRoot, { allowDanglingSymlink: true }) !== owningKey) {
      throw new Error('WORKSPACE_MUTATION_DECLARED_ROOT_MISMATCH');
    }
  }
  const rootsByKey = new Map<string, string>([[owningKey, owningRoot]]);
  for (let index = 0; index < additionalPaths.length; index += 1) {
    const root = resolvedRoots[1 + mutationPaths.length + index];
    if (root === null) continue;
    const key = workspaceLockKey(root, { allowDanglingSymlink: true });
    if (!rootsByKey.has(key)) rootsByKey.set(key, root);
  }
  const roots = [...rootsByKey.entries()]
    .sort(([leftKey], [rightKey]) => (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0))
    .map(([, root]) => root);
  const operation = async (lease?: () => void) => {
    if (input.fileWrite) assertWorkspaceWriteAllowed(input.db, writePaths);
    for (const root of roots) {
      await assertWorkspaceMigrationActionsSettled(root);
      await recoverNativeCatalogRecordPublications({
        db: input.db,
        workspacePath: root,
        runDatabase: (run) => {
          assertRendererDatabaseStatementAllowed(input.db, input.ownerId);
          return run();
        },
      });
    }
    return input.operation(lease);
  };
  if (input.mutationToken) {
    const reentry = await workspaceMutationCapabilities.runWithToken(
      input.mutationToken,
      input.ownerId,
      owningRoot,
      async () => {
        const releases: Array<() => void> = [];
        try {
          for (const root of roots) {
            if (workspaceLockKey(root, { allowDanglingSymlink: true }) === owningKey) continue;
            const release = tryAcquireWorkspaceMutationShared(root);
            if (!release)
              throw new Error('WORKSPACE_MUTATION_ADDITIONAL_ROOT_BUSY: Retry catalog binding.');
            releases.push(release);
          }
          return await operation();
        } finally {
          for (const release of releases.reverse()) release();
        }
      }
    );
    if (!reentry.active) throw new Error('WORKSPACE_MUTATION_TOKEN_INVALID');
    return reentry.value;
  }
  return withKnownWorkspacePathsMutationAcrossWorkspaces(input.db, roots, (leases) =>
    operation(leases.get(owningRoot))
  );
}

async function assertScientificFilesystemMutationAllowed(
  db: Database.Database,
  ownerId: number,
  paths: readonly string[]
): Promise<void> {
  const runDatabase = <T>(work: () => T): T => {
    assertRendererDatabaseStatementAllowed(db, ownerId);
    try {
      return work();
    } finally {
      notifyRendererDatabaseStatementSettled(db);
    }
  };
  await assertUnversionedSequencePackageMutationAllowed(
    createRegisteredSequencePackagePublicationContext({ db, runDatabase }),
    paths
  );
  runDatabase(() => assertEnrolledPrimerPathMutationAllowed(db, paths));
}

export async function assertUnversionedRendererFilesystemMutationAllowed(
  db: Database.Database,
  ownerId: number,
  paths: readonly string[],
  options?: Pick<
    ProjectFilesystemMutationOptions,
    'allowMocloKitDefinitions' | 'allowAppProjectRecords'
  >
): Promise<void> {
  await assertScientificFilesystemMutationAllowed(db, ownerId, paths);
  await assertProjectFilesystemMutationAllowed(db, paths, undefined, {
    ...options,
    allowedExtraRoots: developmentScenarioRoots(),
  });
}

export async function assertWorkspaceFileTrashMutationAllowed(
  db: Database.Database,
  ownerId: number,
  paths: readonly string[],
  contentPaths: readonly string[]
): Promise<void> {
  await assertScientificFilesystemMutationAllowed(db, ownerId, paths);
  await assertProjectFilesystemMutationAllowed(db, contentPaths);
}

export function withDeclaredRendererFilesystemMutation<T>(
  input: DeclaredRendererWorkspaceMutationInput<T>
): Promise<T> {
  return withDeclaredRendererWorkspaceMutation({
    ...input,
    operation: async () => {
      await assertUnversionedRendererFilesystemMutationAllowed(
        input.db,
        input.ownerId,
        input.mutationPaths ?? [input.workspaceRoot],
        {
          allowMocloKitDefinitions: input.allowMocloKitDefinitions,
          allowAppProjectRecords: input.allowAppProjectRecords,
        }
      );
      return input.operation();
    },
  });
}

export async function withKnownRendererFilesystemMutation<T>(input: {
  db: Database.Database;
  ownerId: number;
  paths: readonly string[];
  mutationToken?: string;
  operation: () => Promise<T>;
}): Promise<T> {
  const { db, ownerId, paths, mutationToken } = input;
  assertRendererDatabaseStatementAllowed(db, ownerId);
  const directRoots = findKnownWorkspaceRoots(db, paths);

  const canonicalPaths = paths.map(workspaceMutationRootIdentity);
  const containingProjects = (
    db
      .prepare(
        `SELECT path FROM workspaces WHERE path IS NOT NULL AND archived_at IS NULL AND trashed_at IS NULL`
      )
      .all() as Array<{ path: string }>
  )
    .map((row) => workspaceMutationRootIdentity(row.path))
    .filter((root) => canonicalPaths.some((path) => isPathInsideBoundary(root, path)));
  const uniqueRoots = new Map<string, string>();
  for (const root of [...directRoots, ...containingProjects]) {
    if (root === null) continue;
    const key = workspaceLockKey(root, { allowDanglingSymlink: true });
    if (!uniqueRoots.has(key)) uniqueRoots.set(key, root);
  }
  const roots = [...uniqueRoots.values()];
  if (roots.length > 1) throw new Error('WORKSPACE_MUTATION_CROSSES_KNOWN_WORKSPACES');
  const operation = async () => {
    await assertUnversionedRendererFilesystemMutationAllowed(db, ownerId, paths);
    return input.operation();
  };
  if (mutationToken) {
    if (!roots[0]) throw new Error('WORKSPACE_MUTATION_TOKEN_INVALID');
    const reentry = await workspaceMutationCapabilities.runWithToken(
      mutationToken,
      ownerId,
      roots[0],
      operation
    );
    if (!reentry.active) throw new Error('WORKSPACE_MUTATION_TOKEN_INVALID');
    return reentry.value;
  }
  return withKnownWorkspacePathMutation(db, roots.length ? roots : paths, operation);
}
