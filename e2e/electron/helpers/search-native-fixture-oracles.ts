import type { ElectronApplication } from '@playwright/test';
import { isAbsolute, relative } from 'node:path';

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

export async function removeLegacyPuc19SearchProjection(
  electronApp: FixtureApplication,
  workspaceRoot: string
): Promise<number> {
  return electronApp.evaluate(async ({ app }, root) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
    const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
    const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
    const Database = createRequire(join(app.getAppPath(), 'package.json'))(
      'better-sqlite3'
    ) as typeof import('better-sqlite3');
    const db = new Database(join(app.getPath('userData'), 'dnaforge.db'), { fileMustExist: true });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('foreign_keys = ON');
      return db
        .transaction(() => {
          const owners = db.prepare('SELECT id FROM workspaces WHERE path=?').all(root) as Array<{
            id: number;
          }>;
          if (owners.length !== 1) throw new Error('The Search fixture project is unavailable.');
          const rows = db
            .prepare(
              `SELECT s.id,f.workspace_id FROM sequences s JOIN indexed_files f ON f.id=s.file_id
           WHERE s.name LIKE '%pUC19%'`
            )
            .all() as Array<{ id: number; workspace_id: number }>;
          if (rows.length > 10 || rows.some((row) => row.workspace_id !== owners[0].id))
            throw new Error('The legacy Search projection fixture exceeds its project boundary.');
          for (const row of rows) db.prepare('DELETE FROM sequences WHERE id=?').run(row.id);
          return (
            db
              .prepare("SELECT count(*) AS count FROM sequences WHERE name LIKE '%pUC19%'")
              .get() as { count: number }
          ).count;
        })
        .immediate();
    } finally {
      db.close();
    }
  }, fixtureRoot(workspaceRoot));
}

export async function seedDatabaseOnlySearchNotebook(
  electronApp: FixtureApplication,
  workspaceRoot: string,
  entityId: string
): Promise<{ entityId: string; title: string }> {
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
            const owners = db
              .prepare(
                `SELECT e.id FROM catalog_entities e JOIN workspaces w ON w.id=e.workspace_id
             WHERE e.id=? AND e.type='notebook' AND e.storage_type='database'
               AND e.locator=? AND w.path=?`
              )
              .all(input.entityId, `entity://page/${input.entityId}`, input.root);
            if (owners.length !== 1)
              throw new Error(
                'The database-only notebook fixture has no exact native catalog owner.'
              );
            const entityId = input.entityId;
            const title = 'Database-only Search Notebook';
            const content = JSON.stringify({
              type: 'doc',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'SQLite-only body' }] },
              ],
            });
            const now = Date.now();
            db.prepare(
              'INSERT INTO pages(id,title,content,created_at,updated_at) VALUES(?,?,?,?,?)'
            ).run(entityId, title, content, now, now);
            return { entityId, title };
          })
          .immediate();
      } finally {
        db.close();
      }
    },
    { root: fixtureRoot(workspaceRoot), entityId: fixtureId(entityId) }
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

export async function seedLegacySequencePrimerBinding(
  electronApp: FixtureApplication,
  input: {
    workspaceRoot: string;
    sourcePath: string;
    sequenceId: number;
    name: string;
    sequence: string;
    start: number;
    end: number;
    strand: 1 | -1;
  }
): Promise<{ primerId: string; artifactPath: null }> {
  fixtureRoot(input.workspaceRoot);
  fixtureRoot(input.sourcePath);
  fixtureId(input.name);
  const sourceRelative = relative(input.workspaceRoot, input.sourcePath);
  if (
    !sourceRelative ||
    isAbsolute(sourceRelative) ||
    sourceRelative === '..' ||
    sourceRelative.startsWith('../') ||
    !Number.isSafeInteger(input.sequenceId) ||
    input.sequenceId < 1 ||
    !Number.isSafeInteger(input.start) ||
    !Number.isSafeInteger(input.end) ||
    input.start < 0 ||
    input.end - input.start !== input.sequence.length ||
    !/^[ACGTN]{1,200}$/u.test(input.sequence) ||
    ![1, -1].includes(input.strand)
  )
    throw new Error('The legacy primer fixture requires one bounded source binding.');
  return electronApp.evaluate(async ({ app }, input) => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
    const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
    const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
    const { randomUUID } = runtime.getBuiltinModule('crypto') as typeof import('node:crypto');
    const Database = createRequire(join(app.getAppPath(), 'package.json'))(
      'better-sqlite3'
    ) as typeof import('better-sqlite3');
    const db = new Database(join(app.getPath('userData'), 'dnaforge.db'), { fileMustExist: true });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('foreign_keys = ON');
      return db
        .transaction(() => {
          const owners = db
            .prepare(
              `SELECT s.length FROM sequences s JOIN indexed_files f ON f.id=s.file_id
             JOIN workspaces w ON w.id=f.workspace_id
             WHERE s.id=? AND f.path=? AND w.path=? AND w.access_mode='writable'
               AND w.archived_at IS NULL AND w.trashed_at IS NULL`
            )
            .all(input.sequenceId, input.sourcePath, input.workspaceRoot) as Array<{
            length: number;
          }>;
          if (owners.length !== 1 || owners[0].length < input.end)
            throw new Error('The legacy primer fixture has no exact writable source owner.');
          const primerId = randomUUID();
          db.prepare(
            'INSERT INTO primers(id,name,sequence,length,created_at,updated_at) VALUES(?,?,?,?,1,1)'
          ).run(primerId, input.name, input.sequence, input.sequence.length);
          db.prepare(
            `INSERT INTO primer_bindings
           (id,primer_id,sequence_id,binding_start,binding_end,strand,source,created_at,updated_at)
           VALUES(?,?,?,?,?,?,'manual',1,1)`
          ).run(randomUUID(), primerId, input.sequenceId, input.start, input.end, input.strand);
          return { primerId, artifactPath: null };
        })
        .immediate();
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

export async function seedLegacyMg1655PrimerBindings(
  electronApp: FixtureApplication,
  workspaceRoot: string,
  sequenceId: number,
  sourcePath?: string
): Promise<void> {
  if (!Number.isSafeInteger(sequenceId) || sequenceId < 1)
    throw new Error('The MG1655 fixture requires its actual indexed sequence identity.');
  const root = fixtureRoot(workspaceRoot);
  if (sourcePath !== undefined) {
    const child = relative(root, sourcePath);
    if (!isAbsolute(sourcePath) || !child || child.startsWith('..') || isAbsolute(child))
      throw new Error('The MG1655 fixture source must be inside its project.');
  }
  await electronApp.evaluate(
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
        db.transaction(() => {
          const rows = db
            .prepare(
              `SELECT s.id,s.length FROM sequences s JOIN indexed_files f ON f.id=s.file_id
           JOIN workspaces w ON w.id=f.workspace_id WHERE s.id=? AND w.path=? AND f.path=?`
            )
            .all(
              input.sequenceId,
              input.root,
              input.sourcePath ?? join(input.root, 'ecoli-mg1655-complete.gb')
            ) as Array<{ id: number; length: number }>;
          if (rows.length !== 1 || rows[0].length < 10_024 + 119 * 30_000)
            throw new Error('The primer stress fixture has no exact complete MG1655 source owner.');
          const primer = db.prepare(
            'INSERT INTO primers(id,name,sequence,length,created_at,updated_at) VALUES(?,?,?,?,?,?)'
          );
          const binding = db.prepare(
            `INSERT INTO primer_bindings
           (id,primer_id,sequence_id,binding_start,binding_end,strand,source,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?)`
          );
          const now = Date.now();
          for (let index = 0; index < 120; index++) {
            const id = `mg1655-primer-${index}`;
            primer.run(id, `MG1655 primer ${index}`, 'A'.repeat(24), 24, now, now);
            binding.run(
              `mg1655-binding-${index}`,
              id,
              input.sequenceId,
              10_000 + index * 30_000,
              10_024 + index * 30_000,
              index % 2 === 0 ? 1 : -1,
              'manual',
              now,
              now
            );
          }
        }).immediate();
      } finally {
        db.close();
      }
    },
    { root, sequenceId, sourcePath }
  );
}
