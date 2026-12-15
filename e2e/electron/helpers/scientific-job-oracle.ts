import type { ElectronApplication } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';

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
    return db
      .prepare(
        "SELECT status FROM scientific_materialization_jobs WHERE workspace_id = ? AND status != 'succeeded'"
      )
      .all(workspaceId) as { status: string }[];
  } finally {
    db.close();
  }
}

export async function readPendingScientificJobs(
  electronApp: ElectronApplication,
  workspaceId: number
): Promise<{ status: string }[]> {
  return electronApp.evaluate(({ app }, id) => {
    const runtimeProcess = process as typeof process & {
      getBuiltinModule(name: string): unknown;
    };
    const moduleBuiltin = runtimeProcess.getBuiltinModule('module') as typeof import('node:module');
    const pathBuiltin = runtimeProcess.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = moduleBuiltin.createRequire(
      pathBuiltin.join(app.getAppPath(), 'package.json')
    );
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(pathBuiltin.join(app.getPath('userData'), 'dnaforge.db'), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('query_only = ON');
      return db
        .prepare(
          "SELECT status FROM scientific_materialization_jobs WHERE workspace_id = ? AND status != 'succeeded'"
        )
        .all(id) as { status: string }[];
    } finally {
      db.close();
    }
  }, workspaceId);
}
