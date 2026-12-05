import { mkdtemp, mkdir, readFile, writeFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { readSavedViewGeneration } from './saved-view-generation';
import {
  preparedReferenceAssemblyEntry,
  parseReferencePreparationManifestV1,
  preparedReferenceDefinitionV1,
  REFERENCE_PREPARATION_MANIFEST_V1,
  PREPARED_REFERENCE_DEFINITION_FILE,
} from './reference-preparation-manifest';
import {
  createLocalPreparedSourceReceipt,
  LOCAL_PREPARED_REFERENCE_SOURCE_RECEIPT_FILE,
} from './prepared-reference-source-receipt';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'track-view-generation-'));
  roots.push(root);
  const id = 'two-contigs';
  const input = parseReferencePreparationManifestV1(
    {
      contract: REFERENCE_PREPARATION_MANIFEST_V1,
      assembly: { id, name: id, organism: 'synthetic', description: 'Two contigs' },
      sources: {
        fasta: { path: 'source.fa', sha256: 'a'.repeat(64) },
        annotations: {
          format: 'gff3',
          path: 'source.gff3',
          sha256: 'b'.repeat(64),
          provider: 'fixture',
          datasetId: id,
          datasetVersion: '1',
        },
      },
      contigs: ['ring', 'line'].map((chrom) => ({
        chrom,
        sourceSeqId: chrom,
        circular: chrom === 'ring',
        lengthBp: 4,
      })),
    },
    join(root, 'source.json')
  );
  const definition = preparedReferenceDefinitionV1(input, input.entry);
  const definitionPath = join(root, PREPARED_REFERENCE_DEFINITION_FILE);
  await writeFile(definitionPath, JSON.stringify(definition));
  for (const member of definition.members) {
    const { chrom, manifest } = member;
    const fasta = join(root, manifest.fastaPath),
      fai = join(root, manifest.faiPath),
      gff = join(root, manifest.gffPath!),
      tbi = join(root, manifest.tbiPath!);
    await mkdir(dirname(fasta), { recursive: true });
    await writeFile(fasta, gzipSync('>' + chrom + '\nACGT\n'));
    await writeFile(fai, chrom + '\t4\t6\t4\t5\n');
    await writeFile(fasta + '.gzi', Buffer.alloc(8));
    await writeFile(gff, gzipSync('##gff-version 3\n'));
    await writeFile(tbi, 'TBIfixture');
    const identity = async (path: string) => {
      const { size, mtimeMs, ctimeMs } = await stat(path);
      return { size, mtimeMs, ctimeMs };
    };
    const output = {
      fasta: await identity(fasta),
      fai: await identity(fai),
      gff: await identity(gff),
      tbi: await identity(tbi),
    };
    const receipt = createLocalPreparedSourceReceipt({
      chrom,
      indexerVersion: 'fixture',
      output,
      source: { fasta: output.fasta, gff: output.gff },
    });
    await writeFile(
      join(dirname(fasta), LOCAL_PREPARED_REFERENCE_SOURCE_RECEIPT_FILE),
      JSON.stringify(receipt)
    );
  }
  const identity = preparedReferenceAssemblyEntry(definition).referenceIdentity!.sequenceIdentity;
  const read = () => readSavedViewGeneration(root, id, id, identity);
  return { read, root, definitionPath, definition };
}

it.each(['fa.gz', 'fa.gz.fai', 'gff3.gz', 'gff3.gz.tbi'])(
  'rejects changed %s bytes on the second contig',
  async (ext) => {
    const f = await fixture();
    await f.read();
    const path = join(f.root, 'prepared/line', 'line.' + ext);
    const bytes = await readFile(path);
    bytes[0] ^= 1;
    await writeFile(path, bytes);
    await expect(f.read()).rejects.toThrow(/changed/);
  }
);
it('includes the BGZF offset index in the saved digest', async () => {
  const f = await fixture();
  const before = await f.read();
  expect(before.entry.members.map((m) => m.chrom)).toEqual(['ring', 'line']);
  const path = join(f.root, 'prepared/line/line.fa.gz.gzi');
  await writeFile(path, Buffer.alloc(8, 1));
  expect((await f.read()).artifactsSha256).not.toBe(before.artifactsSha256);
});
it('rejects reordered contigs and changed topology', async () => {
  const f = await fixture();
  await f.read();
  await writeFile(
    f.definitionPath,
    JSON.stringify({ ...f.definition, members: [...f.definition.members].reverse() })
  );
  await expect(f.read()).rejects.toThrow(/sequence revision/);
  await writeFile(
    f.definitionPath,
    JSON.stringify({
      ...f.definition,
      members: f.definition.members.map((m) => ({ ...m, circular: false })),
    })
  );
  await expect(f.read()).rejects.toThrow(/sequence revision/);
});
it('rejects a member redirected outside the generation', async () => {
  const f = await fixture();
  await f.read();
  const path = join(f.root, 'prepared/line/line.fa.gz.gzi');
  const outside = await mkdtemp(join(tmpdir(), 'external-index-'));
  roots.push(outside);
  await writeFile(join(outside, 'index'), await readFile(path));
  await rm(path);
  await symlink(join(outside, 'index'), path);
  await expect(f.read()).rejects.toThrow();
});
