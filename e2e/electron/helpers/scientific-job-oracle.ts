import type { ElectronApplication } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { readProfileRows } from './read-only-profile';

const pendingJobsQuery =
  "SELECT status FROM scientific_materialization_jobs WHERE workspace_id = ? AND status != 'succeeded'";

export function readPendingScientificJobsFromProfile(
  profilePath: string,
  workspaceId: number
): { status: string }[] {
  const db = new Database(join(profilePath, 'dnaforge.db'), {
    readonly: true,
    fileMustExist: true,
    nativeBinding: join(
      __dirname,
      '../../../apps/desktop/src/main/__tests__/__fixtures__/better_sqlite3_node.node'
    ),
  });
  try {
    db.pragma('busy_timeout = 5000');
    db.pragma('query_only = ON');
    return db.prepare(pendingJobsQuery).all(workspaceId) as { status: string }[];
  } finally {
    db.close();
  }
}

export async function readPendingScientificJobs(
  electronApp: ElectronApplication,
  workspaceId: number
): Promise<{ status: string }[]> {
  return readProfileRows<{ status: string }>(electronApp, pendingJobsQuery, workspaceId);
}
