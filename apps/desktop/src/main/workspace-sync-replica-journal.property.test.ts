import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { ensureSchema } from './schema';
import { commitAllIfDirty, initManagedRepo } from './workspace-git';
import {
  createReplicaPullJournal,
  replicaJournalHash,
  replicaPullStagingPrefix,
} from './workspace-sync-replica-journal';
import { createTestDb } from './__tests__/test-db';
import {
  restartCases,
  runReplicaPull,
  seedBinding,
  type PullScenario,
} from './__tests__/replica-journal-scenarios';

const segArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,8}$/);
const safeDottedSegArb = fc.oneof(
  fc.constant('.forge'),
  fc.constant('a..b'),
  fc.constant('..lead'),
  fc.constant('trail..'),
  segArb
);

const unsafeRelativePathArb = fc.oneof(
  fc.constant(''),
  fc.constant('.'),
  fc.constant('..'),
  fc.constant('./..'),
  fc.tuple(segArb, segArb).map(([a, b]) => `${a}\0${b}.txt`),
  fc.tuple(segArb, segArb).map(([a, b]) => `${a}\\${b}.txt`),
  fc.tuple(segArb, segArb).map(([a, b]) => `\\${a}\\${b}`),
  fc.tuple(fc.constantFrom('C', 'D', 'z'), segArb).map(([drive, file]) => `${drive}:${file}.txt`),
  fc.tuple(segArb, segArb).map(([a, b]) => `/${a}/${b}.txt`),
  fc.tuple(segArb, segArb).map(([a, b]) => `${a}//${b}.txt`),
  fc.tuple(segArb, segArb).map(([a, b]) => `${a}/${b}/`),
  fc.tuple(segArb, segArb).map(([a, b]) => `${a}/./${b}.txt`),
  fc.tuple(segArb, segArb).map(([a, b]) => `${a}/../${b}.txt`),
  segArb.map((a) => `${a}/..`),
  segArb.map((a) => `${a}/.`),
  segArb.map((a) => `../${a}.txt`),
  segArb.map((a) => `./${a}.txt`)
);

const validRelativePathArb = fc
  .array(safeDottedSegArb, { minLength: 1, maxLength: 4 })
  .map((segs) => segs.join('/'));

describe('workspace-sync-replica-journal property invariants', () => {
  it('rejects every unsafe relative path across operationPaths, backups, and installs without writing a journal', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dnaforge-replica-journal-pbt-bad-'));
    const repoPath = join(root, 'repo');
    const stagingRoot = join(root, `${replicaPullStagingPrefix('workspace-a')}reject`);
    const journalFile = join(stagingRoot, 'replica-pull-journal.json');
    const hash = replicaJournalHash('payload');

    try {
      mkdirSync(repoPath);
      mkdirSync(stagingRoot);
      await initManagedRepo(repoPath);
      writeFileSync(join(repoPath, 'design.txt'), 'OLD\n', 'utf8');
      const oldHead = (await commitAllIfDirty(repoPath, 'seed'))!;

      fc.assert(
        fc.property(unsafeRelativePathArb, (badPath) => {
          expect(() =>
            createReplicaPullJournal(stagingRoot, {
              repoPath,
              workspaceUuid: 'workspace-a',
              oldHead,
              targetRemoteVersionId: 'version-2',
              targetRemoteVersionNumber: 2,
              operationPaths: [badPath],
              backups: [],
              installs: [],
            })
          ).toThrow('operationPaths is invalid');

          expect(() =>
            createReplicaPullJournal(stagingRoot, {
              repoPath,
              workspaceUuid: 'workspace-a',
              oldHead,
              targetRemoteVersionId: 'version-2',
              targetRemoteVersionNumber: 2,
              operationPaths: [],
              backups: [{ relativePath: badPath, sha256: hash }],
              installs: [],
            })
          ).toThrow('backups is invalid');

          expect(() =>
            createReplicaPullJournal(stagingRoot, {
              repoPath,
              workspaceUuid: 'workspace-a',
              oldHead,
              targetRemoteVersionId: 'version-2',
              targetRemoteVersionNumber: 2,
              operationPaths: [],
              backups: [],
              installs: [{ relativePath: badPath, sha256: hash }],
            })
          ).toThrow('installs is invalid');

          expect(existsSync(journalFile)).toBe(false);
        }),
        { numRuns: 100 }
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('accepts and durably round-trips valid multi-segment POSIX relative paths across all journal fields', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dnaforge-replica-journal-pbt-good-'));
    const repoPath = join(root, 'repo');
    const stagingRoot = join(root, `${replicaPullStagingPrefix('workspace-a')}accept`);

    try {
      mkdirSync(repoPath);
      mkdirSync(stagingRoot);
      await initManagedRepo(repoPath);
      writeFileSync(join(repoPath, 'design.txt'), 'OLD\n', 'utf8');
      const oldHead = (await commitAllIfDirty(repoPath, 'seed'))!;

      fc.assert(
        fc.property(
          fc.uniqueArray(validRelativePathArb, { minLength: 1, maxLength: 3 }),
          (paths) => {
            const backups = paths.map((relativePath, i) => ({
              relativePath,
              sha256: replicaJournalHash(`old-${i}`),
            }));
            const installs = paths.map((relativePath, i) => ({
              relativePath,
              sha256: replicaJournalHash(`new-${i}`),
            }));

            const handle = createReplicaPullJournal(stagingRoot, {
              repoPath,
              workspaceUuid: 'workspace-a',
              oldHead,
              targetRemoteVersionId: 'version-2',
              targetRemoteVersionNumber: 2,
              operationPaths: paths,
              backups,
              installs,
            });

            expect(handle.value.operationPaths).toEqual(paths);
            expect(handle.value.backups).toEqual(backups);
            expect(handle.value.installs).toEqual(installs);
            expect(existsSync(handle.path)).toBe(true);
            const persisted = JSON.parse(readFileSync(handle.path, 'utf8')) as {
              operationPaths: string[];
              backups: typeof backups;
              installs: typeof installs;
            };
            expect(persisted.operationPaths).toEqual(paths);
            expect(persisted.backups).toEqual(backups);
            expect(persisted.installs).toEqual(installs);
          }
        ),
        { numRuns: 25 }
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  async function runPulls(attempts: { scenario: PullScenario; body: string }[]) {
    const db = createTestDb();
    ensureSchema(db, ':memory:');
    const root = mkdtempSync(join(tmpdir(), 'dnaforge-replica-journal-fsm-'));
    const repoPath = join(root, 'repo');
    try {
      mkdirSync(repoPath);
      await initManagedRepo(repoPath);
      writeFileSync(join(repoPath, 'design.txt'), 'v0\n');
      const head = (await commitAllIfDirty(repoPath, 'initial'))!;
      let previous = { head, content: 'v0\n', version: 1 };
      seedBinding(db, repoPath, head, 'version-1', 1, 'Journal PBT');
      for (const [index, { scenario, body }] of attempts.entries()) {
        const stagingRoot = join(root, `${replicaPullStagingPrefix('workspace-a')}${index}`);
        previous = await runReplicaPull(
          db,
          repoPath,
          stagingRoot,
          previous,
          `${body}-${index}\n`,
          scenario
        );
      }
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  }

  it.each(restartCases)('recovers after $writes with $finish', (scenario) =>
    runPulls([{ scenario, body: 'saved' }])
  );

  it('maintains phase-machine invariants and idempotent crash recovery across generated lifecycles', async () => {
    const attempt = fc.record({ scenario: fc.constantFrom(...restartCases), body: segArb });
    await fc.assert(fc.asyncProperty(fc.array(attempt, { minLength: 1, maxLength: 5 }), runPulls), {
      numRuns: 10,
    });
  });
});
