import type { ElectronApplication } from '@playwright/test';
import { isAbsolute } from 'node:path';

type FixtureApplication = Pick<ElectronApplication, 'evaluate'>;

function fixtureRoot(root: string): string {
  if (!isAbsolute(root) || root.includes('\0') || root.length > 4096)
    throw new Error('The native fixture requires a bounded absolute project path.');
  return root;
}

function fixtureId(id: string): string {
  if (!id || id.includes('\0') || id.length > 200)
    throw new Error('The native fixture requires a bounded entity identity.');
  return id;
}

export async function deletePrimerProjectionRows(
  electronApp: FixtureApplication,
  workspaceRoot: string,
  entityIds: readonly string[]
): Promise<{ primers: number; bindings: number }> {
  if (
    entityIds.length === 0 ||
    entityIds.length > 100 ||
    new Set(entityIds).size !== entityIds.length
  )
    throw new Error(
      'The primer projection fixture requires between one and 100 distinct identities.'
    );
  return electronApp.evaluate(
    async ({ app }, input) => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
      const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
      const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
      const Database = createRequire(join(app.getAppPath(), 'package.json'))(
        'better-sqlite3'
      ) as typeof import('better-sqlite3');
      const db = new Database(join(app.getPath('userData'), 'dnaforge.db'), {
        fileMustExist: true,
      });
      try {
        db.pragma('busy_timeout = 5000');
        db.pragma('foreign_keys = ON');
        return db
          .transaction(() => {
            let primers = 0;
            let bindings = 0;
            for (const id of input.ids) {
              const owners = db
                .prepare(
                  `SELECT e.id FROM catalog_entities e
             JOIN catalog_entity_files f ON f.entity_id=e.id AND f.workspace_id=e.workspace_id
             JOIN workspaces w ON w.id=e.workspace_id
             WHERE e.id=? AND e.type='primer' AND f.file_kind='primer-artifact'
               AND f.status='current' AND w.path=?`
                )
                .all(id, input.root);
              if (owners.length !== 1)
                throw new Error(
                  'The primer projection fixture has no unique canonical project owner.'
                );
              bindings += db
                .prepare('DELETE FROM primer_bindings WHERE primer_id=?')
                .run(id).changes;
              const removed = db.prepare('DELETE FROM primers WHERE id=?').run(id).changes;
              if (removed !== 1)
                throw new Error('The canonical primer projection fixture is missing.');
              primers += removed;
            }
            return { primers, bindings };
          })
          .immediate();
      } finally {
        db.close();
      }
    },
    { root: fixtureRoot(workspaceRoot), ids: entityIds.map(fixtureId) }
  );
}

export async function setNotebookProjectionDivergence(
  electronApp: FixtureApplication,
  input: { workspaceRoot: string; entityId: string; expectedContent: string; content: string }
): Promise<void> {
  fixtureRoot(input.workspaceRoot);
  fixtureId(input.entityId);
  if (
    input.content.length > 1_000_000 ||
    input.expectedContent.length > 1_000_000 ||
    input.content === input.expectedContent
  )
    throw new Error('The notebook divergence fixture requires distinct bounded content.');
  await electronApp.evaluate(async ({ app }, input) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
    const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
    const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
    const { existsSync } = runtime.getBuiltinModule('fs') as typeof import('node:fs');
    const Database = createRequire(join(app.getAppPath(), 'package.json'))(
      'better-sqlite3'
    ) as typeof import('better-sqlite3');
    const db = new Database(join(app.getPath('userData'), 'dnaforge.db'), { fileMustExist: true });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('foreign_keys = ON');
      db.transaction(() => {
        if (
          db.prepare('SELECT id FROM workspaces WHERE path=?').all(input.workspaceRoot).length !==
            1 ||
          !existsSync(join(input.workspaceRoot, 'Content convergence', 'Content convergence.md'))
        )
          throw new Error('The notebook divergence fixture project is unavailable.');
        const owners = db
          .prepare(
            `SELECT p.id FROM pages p JOIN catalog_entities e ON e.id=p.id
           JOIN workspaces w ON w.id=e.workspace_id
           JOIN catalog_entity_files f ON f.entity_id=e.id AND f.workspace_id=w.id
           WHERE p.id=? AND e.type IN ('notebook','page') AND e.status='active'
             AND w.path=? AND w.archived_at IS NULL AND w.trashed_at IS NULL
             AND f.status='current' AND f.file_kind='waypoint-notebook' AND f.path=?`
          )
          .all(
            input.entityId,
            input.workspaceRoot,
            join(input.workspaceRoot, 'Content convergence')
          );
        if (owners.length !== 1)
          throw new Error('The notebook divergence fixture has no exact current project owner.');
        const result = db
          .prepare('UPDATE pages SET content=?,updated_at=? WHERE id=? AND title=? AND content=?')
          .run(
            input.content,
            Date.now(),
            input.entityId,
            'Content convergence',
            input.expectedContent
          );
        if (result.changes !== 1)
          throw new Error(
            'The notebook divergence fixture no longer matches its retained projection.'
          );
      }).immediate();
    } finally {
      db.close();
    }
  }, input);
}

export async function seedLegacyStartupProjects(
  electronApp: FixtureApplication,
  workspaceRoot: string
): Promise<void> {
  await electronApp.evaluate(async ({ app }, root) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
    const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
    const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
    const { realpathSync } = runtime.getBuiltinModule('fs') as typeof import('node:fs');
    const Database = createRequire(join(app.getAppPath(), 'package.json'))(
      'better-sqlite3'
    ) as typeof import('better-sqlite3');
    const db = new Database(join(app.getPath('userData'), 'dnaforge.db'), { fileMustExist: true });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('foreign_keys = ON');
      db.transaction(() => {
        if (db.prepare('SELECT id FROM workspaces WHERE path=?').all(root).length !== 1)
          throw new Error('The legacy startup fixture project is unavailable.');
        for (const name of ['Older project', 'Archived project']) {
          const path = join(root, name);
          if (realpathSync(path) !== join(realpathSync(root), name))
            throw new Error('The legacy startup fixture must use its exact project directory.');
          db.prepare(
            'INSERT INTO workspaces(name,path,created_at,archived_at) VALUES(?,?,?,?)'
          ).run(name, path, Date.now(), name === 'Archived project' ? Date.now() : null);
        }
        db.prepare("DELETE FROM settings WHERE key='current_workspace_path'").run();
      }).immediate();
    } finally {
      db.close();
    }
  }, fixtureRoot(workspaceRoot));
}

export async function setMetadataFixtureProjectAccess(
  electronApp: FixtureApplication,
  workspaceRoot: string,
  access: 'writable' | 'reference',
  archived: boolean
): Promise<void> {
  await electronApp.evaluate(
    async ({ app }, input) => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
      const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
      const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
      const { existsSync } = runtime.getBuiltinModule('fs') as typeof import('node:fs');
      const Database = createRequire(join(app.getAppPath(), 'package.json'))(
        'better-sqlite3'
      ) as typeof import('better-sqlite3');
      const db = new Database(join(app.getPath('userData'), 'dnaforge.db'), {
        fileMustExist: true,
      });
      try {
        db.pragma('busy_timeout = 5000');
        db.pragma('foreign_keys = ON');
        db.transaction(() => {
          if (!existsSync(join(input.root, 'sequences', 'pUC19-package', '.forge', 'plasmid.json')))
            throw new Error('The Metadata access fixture package is unavailable.');
          const result = db
            .prepare('UPDATE workspaces SET access_mode=?,name=?,archived_at=? WHERE path=?')
            .run(
              input.access,
              input.access === 'reference' ? 'Reference sequences' : 'Editable sequences',
              input.archived ? Date.now() : null,
              input.root
            );
          if (result.changes !== 1)
            throw new Error('The Metadata access fixture has no unique project owner.');
        }).immediate();
      } finally {
        db.close();
      }
    },
    { root: fixtureRoot(workspaceRoot), access, archived }
  );
}
