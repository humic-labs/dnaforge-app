import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createFileTestDb } from '../__tests__/test-db';
import { ensureSchema } from '../schema';
import { captureSequenceMigrationAdmission } from './sequence-migration-admission';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

it('protects a FASTA that the catalog owns as a protein from automatic DNA conversion', () => {
  const f = createFileTestDb('sequence-migration-admission');
  cleanup.push(f.cleanup);
  ensureSchema(f.db, f.dbPath);
  const root = join(realpathSync(f.tmpDir), 'project');
  mkdirSync(root, { recursive: true });
  const now = Date.now();
  const workspaceId = Number(
    f.db
      .prepare('INSERT INTO workspaces (name, path, created_at) VALUES (?, ?, ?)')
      .run('Project', root, now).lastInsertRowid
  );
  const entity = f.db.prepare(
    `INSERT INTO catalog_entities (id, type, name, locator, storage_type, workspace_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'file', ?, ?, ?)`
  );
  const binding = f.db.prepare(
    `INSERT INTO catalog_entity_files (id, entity_id, path, file_kind, workspace_id, created_at, updated_at)
     VALUES (?, ?, ?, 'fasta', ?, ?, ?)`
  );
  const protein = join(root, 'Renamed protein.fna');
  const dna = join(root, 'DNA.fna');
  entity.run('protein-entity', 'protein', 'Legacy', `file://${protein}`, workspaceId, now, now);
  binding.run('protein-binding', 'protein-entity', protein, workspaceId, now, now);
  entity.run('dna-entity', 'sequence', 'DNA', `file://${dna}`, workspaceId, now, now);
  binding.run('dna-binding', 'dna-entity', dna, workspaceId, now, now);

  const { protectedPaths } = captureSequenceMigrationAdmission(f.db, root);

  expect(protectedPaths).toContain(protein);
  expect(protectedPaths).not.toContain(dna);
});
