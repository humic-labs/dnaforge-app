import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  buildSequencePackageDocument,
  serializeSequencePackageDocument,
} from '../../db/sequence-package';
import { runInTemporaryDirectory } from '../../test/fixtures/temporary-directories';
import { configureSavedFileBlobRoot } from '../saved-file-sources';
import { collectPlasmidPackageGitFiles } from '../workspace-git/convert-tree-to-packages';
import { importIntoManagedWorkspaceRepo } from '../workspace-git/import';
import { createSchemaTestDb } from './schema-test-db';

type Outcome =
  | { kind: 'fulfilled'; value: Awaited<ReturnType<typeof importIntoManagedWorkspaceRepo>> }
  | { kind: 'rejected'; reason: unknown };
type RetainedRow = {
  workspace_id: number;
  entity_id: string;
  source_path: string;
  manifest_json: string;
  created_at: number;
};
function barrier() {
  const { promise, resolve: release } = Promise.withResolvers<void>();
  return { promise, release };
}
export function packageRoot(source: string) {
  const parent = dirname(source);
  return basename(parent) === '.forge' ? dirname(parent) : parent;
}
export const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

export interface RetainedImportContext {
  root: string;
  source: string;
  db: ReturnType<typeof createSchemaTestDb>;
  blobRoot: string;
  gate(): ReturnType<typeof barrier>;
  start(): { settled: Promise<Outcome>; finished(): boolean };
  orderedRoots(member: string): Promise<string[]>;
  rows(): RetainedRow[];
}

export function withRetainedImport(
  prefix: string,
  packages: readonly { id: string; copies: number }[],
  run: (context: RetainedImportContext) => Promise<void>,
  afterImport: () => void | Promise<void>
) {
  return runInTemporaryDirectory(prefix, async (root) => {
    using database = createSchemaTestDb();
    const source = join(root, 'source');
    const blobRoot = join(root, 'blobs');
    configureSavedFileBlobRoot(database, blobRoot);
    const gates: ReturnType<typeof barrier>[] = [];
    let pending: Promise<Outcome> | undefined;
    try {
      for (const [index, { id, copies }] of packages.entries()) {
        const directory = join(source, `pkg-${index}`);
        await mkdir(join(directory, '.forge'), { recursive: true });
        const product = `LOCUS       SYNTHETIC  ${4 * copies} bp DNA linear SYN\nORIGIN\n        1 ${'acgt'.repeat(copies)}\n//\n`;
        const document = buildSequencePackageDocument({
          id,
          name: `fixture-${index}`,
          product: { file: 'product.gb', topology: 'linear' },
          updatedAt: '2026-01-01T00:00:00.000Z',
        });
        await writeFile(join(directory, 'product.gb'), product);
        await writeFile(
          join(directory, '.forge', 'plasmid.json'),
          serializeSequencePackageDocument(document)
        );
      }
      let order: Promise<string[]> | undefined;
      await run({
        root,
        source,
        db: database,
        blobRoot,
        gate: () => {
          const value = barrier();
          gates.push(value);
          return value;
        },
        start: () => {
          if (pending) throw new Error('IMPORT_ALREADY_STARTED');
          let finished = false;
          pending = importIntoManagedWorkspaceRepo(source, {
            db: database,
            managedRootDir: join(root, 'managed'),
            commitAllIfDirty: async () => null,
          }).then(
            (value): Outcome => {
              finished = true;
              return { kind: 'fulfilled', value };
            },
            (reason): Outcome => {
              finished = true;
              return { kind: 'rejected', reason };
            }
          );
          return { settled: pending, finished: () => finished };
        },
        orderedRoots: (member) =>
          (order ??= collectPlasmidPackageGitFiles(dirname(packageRoot(member))).then((paths) =>
            paths
              .filter(
                (path) => basename(path) === 'plasmid.json' && basename(dirname(path)) === '.forge'
              )
              .map((path) => dirname(dirname(path)))
          )),
        rows: () =>
          database
            .prepare<
              [],
              RetainedRow
            >("SELECT workspace_id,entity_id,source_path,manifest_json,created_at FROM retained_file_source_revisions WHERE status='committed' ORDER BY rowid")
            .all(),
      });
    } finally {
      for (const gate of gates) gate.release();
      if (pending) await pending;
      await afterImport();
    }
  });
}
