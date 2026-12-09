// @vitest-environment node
import { createTemporaryProjectElectronPorts } from '../test/fixtures/temporary-project-electron-ports';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePrimerArtifact, serializePrimerArtifact } from '../shared/primers/primer-artifact';
import { createFileTestDb, insertWorkspaceRow } from './__tests__/test-db';
import { ensureSchema } from './schema';
import { registerAdmittedProjectRoot } from './admitted-project-roots';
import { registerCatalogEntityInDb } from './catalog-entity-registration';
import { bindCatalogEntityFileInDb } from './catalog-file-binding';
import { withCatalogFileSource } from './catalog-file-source-retention';
import { restoreSavedFileSource } from './saved-file-sources';

vi.mock('electron', () => createTemporaryProjectElectronPorts());

const LEGACY_PRIMER = join(
  process.cwd(),
  '..',
  '..',
  'test-fixtures',
  'primers',
  'legacy-schema-v1',
  'F2-fwd-ba88c3c4.primer.json'
);
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

let profile: ReturnType<typeof createFileTestDb>, root: string, path: string;
beforeEach(async () => {
  profile = createFileTestDb('primer-source-retention');
  root = join(profile.tmpDir, 'project');
  path = join(root, 'primers', 'F2-fwd-ba88c3c4.primer.json');
  await mkdir(join(root, 'primers'), { recursive: true });
  await copyFile(LEGACY_PRIMER, path);
  ensureSchema(profile.db, profile.dbPath);
  insertWorkspaceRow(profile.db, 'Primer project', root, 1, { id: 1 });
  registerAdmittedProjectRoot(root);
});
afterEach(() => profile.cleanup());

async function bindPrimerFile(contentHash: string) {
  const artifact = parsePrimerArtifact(await readFile(LEGACY_PRIMER, 'utf8'));
  registerCatalogEntityInDb(profile.db, {
    id: artifact.id,
    type: 'primer',
    name: artifact.name,
    locator: `waypoint://primer/${artifact.id}`,
    storageType: 'file',
    workspaceRoot: root,
  });
  const input = {
    entityId: artifact.id,
    path,
    fileKind: 'primer-artifact',
    workspaceRoot: root,
    contentHash,
    status: 'current',
  } as const;
  return withCatalogFileSource(
    profile.db,
    input,
    () => bindCatalogEntityFileInDb(profile.db, input),
    (row) => row.entity_id,
    () => {}
  );
}

describe('primer document source retention', () => {
  it('binds a schema version 1 primer under its canonical checksum and keeps its bytes', async () => {
    const bytes = await readFile(path, 'utf8');
    const checksum = sha256(serializePrimerArtifact(parsePrimerArtifact(bytes)));
    expect(checksum).not.toBe(sha256(bytes));

    const row = await bindPrimerFile(`sha256:${checksum}`);
    expect(row).toMatchObject({ status: 'current', content_hash: `sha256:${checksum}` });

    const restored = join(profile.tmpDir, 'restored.primer.json');
    await restoreSavedFileSource(profile.db, {
      workspaceId: 1,
      entityId: row.entity_id,
      destination: restored,
    });
    expect(await readFile(restored, 'utf8')).toBe(bytes);
  });

  it('rejects a primer whose content no longer matches its canonical checksum', async () => {
    const bytes = await readFile(path, 'utf8');
    const checksum = sha256(serializePrimerArtifact(parsePrimerArtifact(bytes)));
    await writeFile(path, bytes.replace('"name": "F2-fwd"', '"name": "F2-fwd-edited"'));

    await expect(bindPrimerFile(`sha256:${checksum}`)).rejects.toThrow(
      'The saved file changed since it was verified.'
    );
  });
});
