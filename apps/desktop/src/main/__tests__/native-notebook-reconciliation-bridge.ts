import { readFile, readdir, stat } from 'node:fs/promises';
import type Database from 'better-sqlite3';
import { createClient } from '../../shared/ipc-contract';
import { dbContract } from '../../shared/ipc/db.contract';
import { limsContract } from '../../shared/ipc/lims.contract';
import { workspaceMutationCapabilities } from '../ipc/workspace-mutation-capability';
import { discoverWorkspaceArtifacts } from '../workspace-artifact-discovery';
import {
  acquireWorkspaceMutationShared,
  workspaceMutationRootIdentity,
} from '../workspace-sync-mutation-lease';
import { createLimsBridgeForDb } from './lims-bridge-for-db';

export function createNativeNotebookReconciliationBridge(
  database: Database.Database,
  senderId: number
) {
  const { registerEntity, updateEntity, archiveEntity } = createClient(limsContract);
  return {
    runtime: 'electron' as const,
    db: createClient(dbContract),
    fs: {
      exists: async (path: string) =>
        stat(path).then(
          () => true,
          () => false
        ),
      readTextFile: (path: string) => readFile(path, 'utf8'),
      stat: async (path: string) => {
        const result = await stat(path);
        return { size: result.size, mtime: result.mtimeMs };
      },
      readDir: async (path: string) =>
        (await readdir(path, { withFileTypes: true })).map((entry) => ({
          name: entry.name,
          isDirectory: entry.isDirectory(),
          isFile: entry.isFile(),
          isSymbolicLink: entry.isSymbolicLink(),
        })),
      beginWorkspaceMutation: async (workspaceRoot: string, parentToken?: string) => {
        const rootIdentity = workspaceMutationRootIdentity(workspaceRoot);
        if (parentToken) {
          const token = workspaceMutationCapabilities.issueReentry(
            parentToken,
            senderId,
            rootIdentity
          );
          if (!token) throw new Error('Invalid fixture mutation reentry');
          return token;
        }
        const release = await acquireWorkspaceMutationShared(workspaceRoot);
        return workspaceMutationCapabilities.issue(senderId, rootIdentity, release);
      },
      endWorkspaceMutation: async (token: string) => {
        workspaceMutationCapabilities.release(token, senderId);
      },
    },
    workspace: { discoverArtifacts: discoverWorkspaceArtifacts },
    lims: { ...createLimsBridgeForDb(database), registerEntity, updateEntity, archiveEntity },
  };
}
