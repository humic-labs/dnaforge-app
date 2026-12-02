import type Database from 'better-sqlite3';
import { handleGroup } from '../../shared/ipc-contract';
import { entityReconcileContract } from '../../shared/ipc/entity-reconcile.contract';
import { reconcileWorkspaceEntitiesInMain } from '../workspace-entity-reconciliation';
import { withRendererDatabaseStatement } from '../workspace-sync-database-fence';
import { getDb } from './database';
import { assertSafePath } from './path-allowlist';
import { withDeclaredRendererWorkspaceMutation } from './workspace-mutation-authority';

export function registerEntityReconcileHandlers(
  resolveDatabase: () => Database.Database = getDb
): void {
  handleGroup(entityReconcileContract, {
    reconcileWorkspace: async (event, request) => {
      const database = resolveDatabase();
      const safeWorkspaceRoot = await assertSafePath(request.workspaceRoot, {
        requireAbsolute: true,
      });
      const safeCandidatePaths = request.candidatePaths
        ? await Promise.all(
            request.candidatePaths.map((candidate) =>
              assertSafePath(candidate, { requireAbsolute: true })
            )
          )
        : undefined;
      return withDeclaredRendererWorkspaceMutation({
        db: database,
        ownerId: event.sender.id,
        workspaceRoot: safeWorkspaceRoot,
        mutationPaths: safeCandidatePaths ?? [safeWorkspaceRoot],
        mutationToken: request.mutationToken,
        operation: () =>
          reconcileWorkspaceEntitiesInMain(
            database,
            {
              ...request,
              workspaceRoot: safeWorkspaceRoot,
              ...(safeCandidatePaths ? { candidatePaths: safeCandidatePaths } : {}),
            },
            (work) => withRendererDatabaseStatement(database, event.sender, work)
          ),
      });
    },
  });
}
