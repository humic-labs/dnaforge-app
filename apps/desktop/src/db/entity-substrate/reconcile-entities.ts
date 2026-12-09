import { platform } from '../../platform';
import { isDeveloperImportSourcePath } from '../../shared/developer-import-sources';
import { cooperateWithRendererInteraction } from '../../lib/renderer-interaction-activity';
import { resolveArtifactFile } from '../workspace-artifacts';
import { getCatalogEntity, resolveWorkspaceId, resolveWorkspaceScope } from '../workspace-catalog';
import {
  ensureNotebookRegisteredInLims,
  notebookPackageRootFromAdapterPath,
} from '../../features/lims/register-notebook-entity';
import { discoverEntityFiles } from './discover-entity-files';
import {
  getEntityAdapterForPath,
  reconcileEntitySnapshot,
  type EntityReconcileContext,
  type EntityReconcileConflictReason,
} from './adapter';
import { announceProjectionUpdated } from './adapter-events';

export interface EntityReconcileResult {
  scanned: number;
  reconciled: number;
  conflicts: number;
  conflictDetails?: Array<{ id: string; path: string; reason: EntityReconcileConflictReason }>;
  errors: Array<{ path: string; message: string }>;
}

function mtimeMs(stat: { mtime?: number | Date | null }): number {
  const m = stat.mtime;
  if (m instanceof Date) return m.getTime();
  if (typeof m === 'number') return m;
  return 0;
}

export async function reconcileWorkspaceEntities(
  rootPath: string,
  options: {
    signal?: AbortSignal;
    candidatePaths?: readonly string[];
    mutationToken?: string;

    acceptedPaths?: readonly string[];
  } = {}
): Promise<EntityReconcileResult> {
  const { signal, candidatePaths, mutationToken } = options;
  const acceptedPaths = new Set(options.acceptedPaths ?? []);
  signal?.throwIfAborted();
  if (isDeveloperImportSourcePath(rootPath)) {
    return { scanned: 0, reconciled: 0, conflicts: 0, errors: [] };
  }

  const nativeReconcile = platform().entityReconcile?.reconcileWorkspace;
  if (typeof nativeReconcile === 'function') {
    const nativeResult = await nativeReconcile({
      workspaceRoot: rootPath,
      ...(candidatePaths !== undefined ? { candidatePaths } : {}),
      ...(mutationToken !== undefined ? { mutationToken } : {}),
      ...(options.acceptedPaths !== undefined ? { acceptedPaths: options.acceptedPaths } : {}),
    });
    signal?.throwIfAborted();
    for (const notebookId of nativeResult.updatedNotebooks ?? []) {
      announceProjectionUpdated('notebook', notebookId);
    }
    return {
      scanned: nativeResult.scanned,
      reconciled: nativeResult.reconciled,
      conflicts: nativeResult.conflicts,
      ...(nativeResult.conflictDetails ? { conflictDetails: nativeResult.conflictDetails } : {}),
      errors: nativeResult.errors,
    };
  }

  const [workspaceId, workspaceScope] = await Promise.all([
    resolveWorkspaceId(rootPath),
    resolveWorkspaceScope(rootPath),
  ]);
  signal?.throwIfAborted();
  const ctx: EntityReconcileContext = {
    workspaceRoot: rootPath,
    workspaceId,
    workspaceScope,
    mutationToken,
  };
  const result: EntityReconcileResult = {
    scanned: 0,
    reconciled: 0,
    conflicts: 0,
    errors: [],
  };
  const relationshipPass: Array<{
    adapter: NonNullable<ReturnType<typeof getEntityAdapterForPath>>;
    doc: unknown;
    id: string;
    path: string;
  }> = [];

  const reconcileOne = async (path: string): Promise<void> => {
    signal?.throwIfAborted();
    if (acceptedPaths.has(path)) return;
    if (isDeveloperImportSourcePath(path)) return;
    const adapter = getEntityAdapterForPath(path);
    if (!adapter) return;
    result.scanned++;
    try {
      let catalogBindOk = true;
      if (adapter.schema) {
        try {
          await resolveArtifactFile({ path, workspaceRoot: rootPath, mutationToken });
        } catch (err) {
          result.errors.push({
            path,
            message: `binding: ${err instanceof Error ? err.message : String(err)}`,
          });
          catalogBindOk = false;
        }
      }
      const [bytes, stat] = await Promise.all([
        platform().fs.readTextFile(path),
        platform().fs.stat(path),
      ]);
      signal?.throwIfAborted();

      const parsedSource = adapter.parseSource
        ? await adapter.parseSource(bytes, path, mtimeMs(stat), ctx)
        : { document: await adapter.parse(bytes, path), fileMtimeMs: mtimeMs(stat) };
      const { id, outcome, conflictReason } = await reconcileEntitySnapshot(
        adapter,
        parsedSource,
        path,
        ctx,
        { catalogBindOk }
      );
      if (outcome === 'created' || outcome === 'updated-from-file') result.reconciled++;
      else if (outcome === 'conflict') {
        result.conflicts++;
        (result.conflictDetails ??= []).push({
          id,
          path,
          reason: conflictReason ?? 'unknown-base',
        });
      }
      if (
        adapter.kind === 'notebook' &&
        catalogBindOk &&
        outcome !== 'skipped-unbound' &&
        outcome !== 'skipped-import-source'
      ) {
        try {
          const catalog = await getCatalogEntity(id);
          await ensureNotebookRegisteredInLims({
            id,
            name: catalog?.name ?? 'Untitled',
            packagePath: notebookPackageRootFromAdapterPath(path),
            workspaceId: ctx.workspaceId,
            mutationToken: ctx.mutationToken,
            throwOnError: true,
          });
        } catch (err) {
          result.errors.push({
            path,
            message: `lims: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
      if (
        adapter.reconcileRelationships &&
        outcome !== 'conflict' &&
        outcome !== 'skipped-unbound' &&
        outcome !== 'skipped-import-source'
      ) {
        relationshipPass.push({
          adapter,
          doc: parsedSource.document,
          id,
          path,
        });
      }
    } catch (err) {
      result.errors.push({ path, message: err instanceof Error ? err.message : String(err) });
    }
  };

  if (candidatePaths === undefined) {
    await discoverEntityFiles(rootPath, {
      readDir: (path) => platform().fs.readDir(path),
      exists: (path) => platform().fs.exists(path),
      accepts: (path) => Boolean(getEntityAdapterForPath(path)),
      visit: reconcileOne,
      errors: result.errors,
      signal,
      beforeEntry: (index) => cooperateWithRendererInteraction(index, { signal }),
    });
  } else {
    for (let index = 0; index < candidatePaths.length; index++) {
      await cooperateWithRendererInteraction(index, { signal });
      await reconcileOne(candidatePaths[index]);
    }
  }

  for (let index = 0; index < relationshipPass.length; index++) {
    await cooperateWithRendererInteraction(index, { signal });
    signal?.throwIfAborted();
    const item = relationshipPass[index];
    try {
      await item.adapter.reconcileRelationships?.(item.doc, item.id, item.path, ctx);
    } catch (err) {
      result.errors.push({
        path: item.path,
        message: `relationships: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  signal?.throwIfAborted();
  return result;
}
