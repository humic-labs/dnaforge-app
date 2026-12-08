import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chmod, cp, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { beforeAll, afterAll, it, expect } from 'vitest';
import {
  buildSequencePackageDocument,
  sequencePackagePaths,
  serializeSequencePackageDocument,
} from '../db/sequence-package';
import { parseVerifiedSequenceBytes } from '../shared/parse-sequence-file';
import { sangerRead } from '../test/sanger-read-fixture';
import { trackViewFixture } from '../shared/track-view-fixture';
import { createFileTestDb } from './__tests__/test-db';
import { TrackViewReferenceFiles } from './track-view-reference-files';
import { TrackViewLibrary } from './track-view-library';
import { ensureSchema } from './schema';

const fixtureRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../test-fixtures');
const file = (name: string) => readFile(join(fixtureRoot, name));
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
let profile: ReturnType<typeof createFileTestDb>;
let root: string;
const library = () =>
  new TrackViewLibrary(join(profile.tmpDir, 'library'), { db: () => profile.db });
beforeAll(async () => {
  profile = createFileTestDb('view-reference');
  ensureSchema(profile.db, profile.dbPath);
  root = join(profile.tmpDir, 'project');
  await mkdir(root);
  profile.db
    .prepare(
      "INSERT INTO workspaces (id,name,path,repo_uuid,created_at) VALUES(1,'References',?,'reference-project',1)"
    )
    .run(root);
});
afterAll(() => profile.cleanup());

it('requires a managed reference to resolve to a package whose manifest owns the ID', async () => {
  const bytes = await file('sequences/circular/pUC19.gb');
  const sourcePath = join(root, 'pUC19.gb');
  await writeFile(sourcePath, bytes);
  const files = new TrackViewReferenceFiles(profile.db, join(profile.tmpDir, 'references'));
  await expect(
    files.capture(root, { kind: 'managed-sequence', packageId: 'pUC19.gb', packageRoot: sourcePath })
  ).rejects.toThrow('requires its sequence package');

  const packageRoot = join(root, 'managed');
  const names = sequencePackagePaths(packageRoot, { productFile: 'product.gb' });
  await mkdir(names.metaDir, { recursive: true });
  await writeFile(names.productPath, bytes);
  const legacyId = 'sequence-0042';
  const manifest = buildSequencePackageDocument({
    id: legacyId,
    name: 'Named package',
    product: { file: 'product.gb', topology: 'circular' },
  });
  await writeFile(names.metaPath, serializeSequencePackageDocument(manifest));
  await expect(
    files.capture(root, { kind: 'managed-sequence', packageId: 'product.gb', packageRoot })
  ).rejects.toThrow('belongs to a different reference');
  const pinned = await files.capture(root, {
    kind: 'managed-sequence',
    packageId: legacyId,
    packageRoot,
  });
  expect(pinned).toMatchObject({ sourceId: legacyId, sha256: sha(bytes), extension: '.gb' });
});

const cases = [
  ['circular.gb', () => file('sequences/circular/origin-spanning-synthetic.gb')],
  ['linear.gbk', () => file('sequences/linear/sfgfp-cds.gb')],
  ['binary.dna', () => file('sequences/snapgene/sample-f.dna')],
  ['read.ab1', async () => Buffer.from(sangerRead())],
  ['reads.fastq', async () => Buffer.from('@quality\nACGT\n+\nI!II\n')],
  ['contigs.fna', async () => Buffer.from('>A\nACGT\n>B\nTGCA\n')],
  ['compressed.gbff.gz', async () => gzipSync(await file('sequences/circular/pUC19.gb'))],
] as const;
it.each(cases)(
  'reopens the exact published bytes of %s after replacement, deletion and restart',
  async (name, load) => {
    const original = await load(),
      sourcePath = join(root, name),
      sourceId = 'source-' + name;
    await writeFile(sourcePath, original);
    profile.db
      .prepare(
        "INSERT INTO catalog_entities(id,type,name,locator,storage_type,status,workspace_id,created_at,updated_at) VALUES(?,'sequence',?,?,'file','active',1,1,1)"
      )
      .run(sourceId, name, sourcePath);
    profile.db
      .prepare(
        'INSERT INTO catalog_entity_files(id,entity_id,workspace_id,path,relative_path,file_kind,created_at,updated_at) VALUES(?,?,1,?,?,?,1,1)'
      )
      .run(name, sourceId, sourcePath, name, 'sequence');
    const id = 'track-view-' + sha(original).slice(0, 18);
    const { sequence } = await parseVerifiedSequenceBytes(original, sourcePath, sha(original));
    const length = sequence.sequence.length;
    const document = {
      ...trackViewFixture(id),
      viewport: { start0: 0, end0: length },
      reference: {
        assemblyId: sourceId,
        name,
        chromosomes: [{ chrom: sourceId, length }],
        sourceFingerprint: null,
        bundleFingerprint: null,
        inventoryFingerprint: null,
      },
      sequenceView: {
        reference: { kind: 'catalog-sequence', entityId: sourceId },
        attachments: [],
        layout: { version: 1, tracks: {}, rows: [] },
      },
    };
    const destination = {
      workspaceRoot: root,
      path: join(root, 'Saved views', id + '.dnaforge-track-view.json'),
    };
    const request = {
      document,
      destination,
      expectedRevision: null,
      referenceProof: { sourcePath, sha256: sha(original) },
    };
    const replaced = Buffer.from(original);
    replaced[replaced.length - 1] ^= 1;
    await writeFile(sourcePath, replaced);
    await expect(library().save(request)).rejects.toThrow();
    await expect(readFile(destination.path)).rejects.toMatchObject({ code: 'ENOENT' });
    await writeFile(sourcePath, original);
    await expect(
      library().save({
        ...request,
        document: {
          ...document,
          reference: {
            ...document.reference,
            chromosomes: [{ chrom: sourceId, length: length + 1 }],
          },
        },
      })
    ).rejects.toThrow(/sequence length/);
    const saved = await library().save(request);
    expect(saved.document.referenceBinding).toMatchObject({
      kind: 'project-file',
      sourceId,
      scope: 'reference-project',
      sha256: sha(original),
    });
    await rename(sourcePath, sourcePath + '.moved');
    await writeFile(sourcePath, replaced);
    await unlink(sourcePath + '.moved');
    const reopened = await library().read(destination.path);
    if (reopened.resolvedReference?.kind !== 'project-file') throw Error(reopened.referenceProblem);
    const retained = reopened.resolvedReference.sourcePath;
    expect(await readFile(retained)).toEqual(original);
    expect(await readFile(sourcePath)).toEqual(replaced);
    expect(
      profile.db
        .prepare('SELECT count(*) FROM retained_file_source_revisions WHERE entity_id=?')
        .pluck()
        .get(sourceId)
    ).toBe(0);
    const fresh = createFileTestDb('portable-view');
    try {
      ensureSchema(fresh.db, fresh.dbPath);
      const imported = join(fresh.tmpDir, 'renamed-project');
      const viewPath = join(imported, 'Saved views', id + '.dnaforge-track-view.json');
      await mkdir(dirname(viewPath), { recursive: true });
      await cp(destination.path, viewPath);
      fresh.db
        .prepare(
          "INSERT INTO workspaces (id,name,path,repo_uuid,created_at) VALUES(43,'Imported',?,'reference-project',1)"
        )
        .run(imported);
      const importedLibrary = new TrackViewLibrary(join(fresh.tmpDir, 'library'), {
        db: () => fresh.db,
      });
      expect((await importedLibrary.read(viewPath)).referenceProblem).toMatch(/unavailable/);
      await cp(join(root, '.dnaforge-view-versions'), join(imported, '.dnaforge-view-versions'), {
        recursive: true,
      });
      fresh.db.prepare("UPDATE workspaces SET repo_uuid='other-project' WHERE id=43").run();
      expect((await importedLibrary.read(viewPath)).referenceProblem).toMatch(/another project/);
      fresh.db.prepare("UPDATE workspaces SET repo_uuid='reference-project' WHERE id=43").run();
      const importedView = await importedLibrary.read(viewPath);
      if (importedView.resolvedReference?.kind !== 'project-file')
        throw Error(importedView.referenceProblem);
      expect(await readFile(importedView.resolvedReference.sourcePath)).toEqual(original);
    } finally {
      fresh.cleanup();
    }
    await chmod(retained, 0o600);
    await writeFile(retained, replaced);
    const damaged = await library().read(destination.path);
    expect(damaged.resolvedReference).toBeUndefined();
    expect(damaged.referenceProblem).toMatch(/verification/);
  }
);

it('retries interrupted layout publication and preserves the identity of a moved local project', async () => {
  const filename = 'reference.seq';
  const bytes = Buffer.from('ACGT'.repeat(10) + '\n');
  const localRoot = join(profile.tmpDir, 'local');
  await mkdir(localRoot);
  const sourcePath = join(localRoot, filename);
  await writeFile(sourcePath, bytes);
  const sourceId = 'local-seq';
  const id = 'track-view-local-retry';
  profile.db
    .prepare("INSERT INTO workspaces(id,name,path,created_at) VALUES(2,'Local',?,1)")
    .run(localRoot);
  profile.db
    .prepare(
      "INSERT INTO catalog_entities(id,type,name,locator,storage_type,status,workspace_id,created_at,updated_at) VALUES(?,'sequence',?,?,'file','active',2,1,1)"
    )
    .run(sourceId, filename, sourcePath);
  profile.db
    .prepare(
      "INSERT INTO catalog_entity_files(id,entity_id,workspace_id,path,relative_path,file_kind,created_at,updated_at) VALUES('local-file',?,2,?,?,'sequence',1,1)"
    )
    .run(sourceId, sourcePath, filename);
  const base = trackViewFixture(id);
  const request = {
    document: {
      ...base,
      reference: {
        ...(base.reference as object),
        assemblyId: sourceId,
        chromosomes: [{ chrom: sourceId, length: 40 }],
      },
      viewport: { start0: 0, end0: 40 },
      sequenceView: {
        reference: { kind: 'catalog-sequence', entityId: sourceId },
        attachments: [],
        layout: { version: 1, tracks: {}, rows: [] },
      },
    },
    destination: {
      workspaceRoot: localRoot,
      path: join(localRoot, 'Views', 'detail.dnaforge-track-view.json'),
    },
    expectedRevision: null,
    referenceProof: { sourcePath, sha256: sha(bytes) },
  };
  profile.db.exec(
    "CREATE TEMP TRIGGER interrupt_layout BEFORE INSERT ON retained_file_source_revisions WHEN NEW.entity_id='track-view-local-retry' BEGIN SELECT RAISE(ABORT,'publication interrupted'); END"
  );
  try {
    await expect(library().save(request)).rejects.toThrow(/publication interrupted/);
    await expect(readFile(request.destination.path)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(
      profile.db
        .prepare(
          "SELECT count(*) FROM retained_file_source_revisions WHERE workspace_id=2 AND entity_id LIKE 'view-reference-%' AND status='committed'"
        )
        .pluck()
        .get()
    ).toBe(1);
  } finally {
    profile.db.exec('DROP TRIGGER interrupt_layout');
  }
  const saved = await library().save(request);
  expect(saved.document.referenceBinding?.kind).toBe('project-file');
  await unlink(sourcePath);
  const other = createFileTestDb('moved-local');
  try {
    ensureSchema(other.db, other.dbPath);
    const copy = join(other.tmpDir, 'moved');
    await cp(localRoot, copy, { recursive: true });
    other.db
      .prepare("INSERT INTO workspaces(id,name,path,created_at) VALUES(9,'Moved local',?,1)")
      .run(copy);
    const reopened = await new TrackViewLibrary(join(other.tmpDir, 'library'), {
      db: () => other.db,
    }).read(join(copy, 'Views', 'detail.dnaforge-track-view.json'));
    if (reopened.resolvedReference?.kind !== 'project-file') throw Error(reopened.referenceProblem);
    expect(reopened.resolvedReference.binding).toEqual(saved.document.referenceBinding);
    expect(await readFile(reopened.resolvedReference.sourcePath)).toEqual(bytes);
  } finally {
    other.cleanup();
  }
});

it('retains both GFF and FASTA and separates the same annotations on different sequences', async () => {
  const ref = { kind: 'catalog-sequence', entityId: 'genes' } as const;
  const source = join(root, 'genes.gff3');
  const fasta = join(root, 'genes.fna.gz');
  const annotation = Buffer.from('##gff-version 3\nchr1\ttest\tgene\t1\t4\t.\t+\t.\tID=g1\n');
  await writeFile(source, annotation);
  profile.db
    .prepare(
      "INSERT INTO catalog_entities(id,type,name,locator,storage_type,status,workspace_id,created_at,updated_at) VALUES('genes','sequence','genes',?,'file','active',1,1,1)"
    )
    .run(source);
  profile.db
    .prepare(
      "INSERT INTO catalog_entity_files(id,entity_id,workspace_id,path,relative_path,file_kind,created_at,updated_at) VALUES('genes-file','genes',1,?,'genes.gff3','sequence',1,1)"
    )
    .run(source);
  const files = new TrackViewReferenceFiles(
    profile.db,
    join(profile.tmpDir, 'track-view-reference-files')
  );
  await expect(files.capture(root, ref)).rejects.toThrow(/companion FASTA/);
  const original = gzipSync('>chr1\nACGT\n');
  await writeFile(fasta, original);
  const first = await files.capture(root, ref);
  const old = await files.resolve(root, first, true);
  const updated = gzipSync('>chr1\nAGGT\n');
  await writeFile(fasta, updated);
  const second = await files.capture(root, ref);
  const next = await files.resolve(root, second, true);
  expect(first.sha256).toBe(second.sha256);
  expect(first.companion?.sha256).toBe(sha(original));
  expect(second.companion?.sha256).toBe(sha(updated));
  expect(next.sourcePath).not.toBe(old.sourcePath);
  expect(await readFile(join(dirname(old.sourcePath), 'reference.fna.gz'))).toEqual(original);
  expect(await readFile(join(dirname(next.sourcePath), 'reference.fna.gz'))).toEqual(updated);
  await unlink(source);
  await unlink(fasta);
  const other = createFileTestDb('gff-import');
  try {
    ensureSchema(other.db, other.dbPath);
    const copy = join(other.tmpDir, 'project');
    await mkdir(copy);
    await cp(join(root, '.dnaforge-view-versions'), join(copy, '.dnaforge-view-versions'), {
      recursive: true,
    });
    other.db
      .prepare(
        "INSERT INTO workspaces(id,name,path,repo_uuid,created_at) VALUES(9,'GFF',?,'reference-project',1)"
      )
      .run(copy);
    const imported = new TrackViewReferenceFiles(
      other.db,
      join(other.tmpDir, 'track-view-reference-files')
    );
    for (const [binding, bytes] of [
      [first, original],
      [second, updated],
    ] as const) {
      const restored = await imported.resolve(copy, binding);
      expect(await readFile(restored.sourcePath)).toEqual(annotation);
      expect(await readFile(join(dirname(restored.sourcePath), 'reference.fna.gz'))).toEqual(bytes);
    }
  } finally {
    other.cleanup();
  }
});
