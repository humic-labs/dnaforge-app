// @electron-lane linux
import { createHash } from 'crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { test, expect } from './electron-fixtures';
import { SEQUENCE_PACKAGE_FORMAT_VERSION } from '../../apps/desktop/src/db/sequence-package-contract';

const CLONE_A = '>clone-a\nACGTACGTACGTACGT\n';
const CLONE_B = '>clone-b\nTTTTCCCCAAAAGGGG\n';
const PRODUCT_DOCUMENT_ID = 'e2e-e2e2229';

test('attach two FASTAs as sequence-package members under contents/', async ({
  page,
  workspace,
}) => {
  const productName = basename(workspace.gbFile);
  const stem = productName.replace(/\.gb$/i, '');
  const packageRoot = join(workspace.dir, stem);
  const productPath = join(packageRoot, productName);
  mkdirSync(join(packageRoot, '.forge'), { recursive: true });
  copyFileSync(workspace.gbFile, productPath);
  writeFileSync(
    join(packageRoot, '.forge', 'plasmid.json'),
    `${JSON.stringify(
      {
        schema: 'waypoint.sequence.v1',
        kind: 'sequence',
        formatVersion: 4,
        id: PRODUCT_DOCUMENT_ID,
        name: stem,
        updatedAt: '2026-08-13T00:00:00.000Z',
        product: { file: productName },
        members: [],
      },
      null,
      2
    )}\n`
  );

  const cloneA = join(workspace.dir, 'clone-1.fasta');
  const cloneB = join(workspace.dir, 'incoming', 'clone-1.fasta');
  mkdirSync(join(workspace.dir, 'incoming'), { recursive: true });
  writeFileSync(cloneA, CLONE_A);
  writeFileSync(cloneB, CLONE_B);

  await page.waitForFunction(
    () =>
      Boolean(
        (window as unknown as { __storeRefs?: { verificationStore?: unknown } }).__storeRefs
          ?.verificationStore
      ),
    undefined,
    { timeout: 30_000 }
  );

  const staged = await page.evaluate(
    async ({ documentId, referencePath, queries }) => {
      const store = (
        window as unknown as {
          __storeRefs: {
            verificationStore: {
              getState: () => {
                registerReferenceSource: (documentId: string, sourcePath: string) => void;
                createSession: (
                  documentId: string,
                  input: { mode: string; name: string; queryPaths: string[] }
                ) => string;
                runSessionAlignments: (
                  documentId: string,
                  sessionId: string,
                  queryPaths: string[]
                ) => Promise<void>;
              };
            };
          };
        }
      ).__storeRefs.verificationStore.getState();
      store.registerReferenceSource(documentId, referencePath);
      const sessionId = store.createSession(documentId, {
        mode: 'one-per-clone',
        name: 'E2E-2229 attach',
        queryPaths: queries,
      });
      await store.runSessionAlignments(documentId, sessionId, queries);
      return { sessionId, documentId };
    },
    { documentId: PRODUCT_DOCUMENT_ID, referencePath: productPath, queries: [cloneA, cloneB] }
  );

  expect(staged.sessionId).toBeTruthy();

  const first = join(packageRoot, 'contents', 'clone-1.fasta');
  const second = join(packageRoot, 'contents', 'clone-1-2.fasta');
  expect(existsSync(first), 'first clone should land in contents/').toBe(true);
  expect(existsSync(second), 'same-basename second clone should get a unique name').toBe(true);
  expect(readFileSync(first, 'utf8')).toBe(CLONE_A);
  expect(readFileSync(second, 'utf8')).toBe(CLONE_B);
  expect(existsSync(join(packageRoot, 'assets', 'clone-1.fasta'))).toBe(false);

  const marker = JSON.parse(readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8')) as {
    formatVersion: number;
    members: Array<{ role: string; path: string }>;
    evidenceRuns: Array<{
      status: string;
      reference: { artifact: { path: string; sha256: string } };
      queries: Array<{ artifact: { path: string; sha256: string } }>;
      result?: { path: string; sha256: string };
    }>;
  };
  expect(marker.formatVersion).toBe(SEQUENCE_PACKAGE_FORMAT_VERSION);
  expect(marker.members.filter((member) => member.role === 'sequencing-read')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: 'contents/clone-1.fasta' }),
      expect.objectContaining({ path: 'contents/clone-1-2.fasta' }),
    ])
  );
  expect(marker.evidenceRuns).toHaveLength(1);
  const run = marker.evidenceRuns[0];
  expect(run.status).toBe('completed');
  expect(run.queries).toHaveLength(2);
  for (const artifact of [
    run.reference.artifact,
    ...run.queries.map((query) => query.artifact),
    run.result!,
  ]) {
    expect(artifact.path).toMatch(/^contents\/evidence\//);
    const bytes = readFileSync(join(packageRoot, artifact.path));
    expect(`sha256:${createHash('sha256').update(bytes).digest('hex')}`).toBe(artifact.sha256);
  }
  expect(
    readdirSync(workspace.dir).some((entry) =>
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:gb|wpdesign)$/i.test(entry)
    )
  ).toBe(false);
});
