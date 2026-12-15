import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, readFileSync, rmSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import type { TestWorkspace } from './git-workspace';

export function restoreCapturedScientificWorkspace(
  captureRoot: string,
  workspace: TestWorkspace,
  profilePath: string
): void {
  if (!isAbsolute(captureRoot) || resolve(captureRoot) === resolve(workspace.dir))
    throw new Error('Use an absolute, separate closed capture as the save input.');
  const capture = JSON.parse(readFileSync(join(captureRoot, 'manifest.json'), 'utf8')) as {
    status: string;
    receipt: { workspace: string };
    nativeDatabase: { path: string; sha256: string; byteLength: number };
    files: { path: string; kind: string; sha256?: string; byteLength?: number }[];
  };
  if (capture.status !== 'captured' || !capture.nativeDatabase)
    throw new Error('A closed native scientific capture is required.');
  const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const sourceDb = join(captureRoot, capture.nativeDatabase.path);
  const databaseBytes = readFileSync(sourceDb);
  if (
    databaseBytes.length !== capture.nativeDatabase.byteLength ||
    digest(databaseBytes) !== capture.nativeDatabase.sha256
  )
    throw new Error('The captured native database changed.');
  for (const file of capture.files) {
    if (file.kind !== 'file')
      throw new Error('This saved-project fixture requires regular captured files.');
    const source = resolve(captureRoot, 'working-files', file.path);
    if (!source.startsWith(`${resolve(captureRoot, 'working-files')}/`))
      throw new Error('A captured file escapes its input root.');
    const bytes = readFileSync(source);
    if (bytes.length !== file.byteLength || digest(bytes) !== file.sha256)
      throw new Error(`Captured scientific file changed: ${file.path}`);
  }

  for (const path of workspace.files) {
    if (!resolve(path).startsWith(`${resolve(workspace.dir)}/`))
      throw new Error('The test fixture file has a different owner.');
    rmSync(path);
  }
  cpSync(join(captureRoot, 'working-files'), workspace.dir, { recursive: true });
  workspace.files = capture.files
    .filter((file) => file.kind === 'file')
    .map((file) => join(workspace.dir, file.path));
  const rootSequence = capture.files.find(
    (file) => !file.path.includes('/') && /\.gb(?:ff)?$/iu.test(file.path)
  );
  if (!rootSequence)
    throw new Error('The captured project has no root sequence for fixture readiness.');
  workspace.gbFile = join(workspace.dir, rootSequence.path);
  workspace.git('add -A');
  workspace.git("commit -m 'Mount the preserved scientific project for ordinary Save'");
  const targetDb = join(profilePath, 'dnaforge.db');
  copyFileSync(sourceDb, targetDb);
  const db = new Database(targetDb, {
    nativeBinding: join(
      __dirname,
      '../../../apps/desktop/src/main/__tests__/__fixtures__/better_sqlite3_node.node'
    ),
  });
  try {
    const sourceRoot = capture.receipt.workspace;
    const owner = db.prepare('SELECT id FROM workspaces WHERE path = ?').get(sourceRoot) as
      | { id: number }
      | undefined;
    if (!owner) throw new Error('The captured scientific project has no native owner.');
    db.transaction(() => {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[];
      const pathColumns = new Set([
        'path',
        'workspace_path',
        'file_path',
        'source_path',
        'package_root',
        'product_path',
        'root_path',
        'folder_path',
        'directory',
      ]);
      for (const { name } of tables) {
        if (name.startsWith('scientific_') || !/^[a-z_]+$/u.test(name)) continue;
        const columns = db.prepare(`PRAGMA table_info("${name}")`).all() as {
          name: string;
          type: string;
        }[];
        for (const column of columns) {
          if (!pathColumns.has(column.name) || column.type.toUpperCase() !== 'TEXT') continue;
          db.prepare(
            `UPDATE "${name}" SET "${column.name}" = ? || substr("${column.name}", ?) WHERE "${column.name}" = ? OR substr("${column.name}", 1, ?) = ?`
          ).run(
            workspace.dir,
            sourceRoot.length + 1,
            sourceRoot,
            sourceRoot.length + 1,
            `${sourceRoot}/`
          );
        }
      }
      db.prepare('UPDATE workspaces SET archived_at = ? WHERE id != ? AND archived_at IS NULL').run(
        Date.now(),
        owner.id
      );
    })();
  } finally {
    db.close();
  }
}
