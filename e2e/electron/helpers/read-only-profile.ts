import type { ElectronApplication } from '@playwright/test';

type QueryValue = string | number | null;

export async function readProfileSnapshot<Key extends string, Row = Record<string, unknown>>(
  electronApp: ElectronApplication,
  queries: Record<Key, string>,
  params: QueryValue[],
  consistency: 'separate' | 'transaction'
): Promise<Record<Key, Row[]>> {
  return electronApp.evaluate(
    ({ app }, { queries, params, consistency }) => {
      const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
      const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
      const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
      const Database = createRequire(join(app.getAppPath(), 'package.json'))(
        'better-sqlite3'
      ) as typeof import('better-sqlite3');
      const db = new Database(join(app.getPath('userData'), 'dnaforge.db'), {
        readonly: true,
        fileMustExist: true,
      });
      try {
        db.pragma('busy_timeout = 5000');
        db.pragma('query_only = ON');
        const read = () =>
          Object.fromEntries(
            Object.entries<string>(queries).map(([key, sql]) => [
              key,
              db.prepare(sql).all(...params),
            ])
          ) as Record<Key, Row[]>;
        return consistency === 'transaction' ? db.transaction(read)() : read();
      } finally {
        db.close();
      }
    },
    { queries, params, consistency }
  );
}

export async function readProfileRows<Row>(
  electronApp: ElectronApplication,
  sql: string,
  ...params: QueryValue[]
): Promise<Row[]> {
  const { rows } = await readProfileSnapshot<'rows', Row>(
    electronApp,
    { rows: sql },
    params,
    'separate'
  );
  return rows;
}
