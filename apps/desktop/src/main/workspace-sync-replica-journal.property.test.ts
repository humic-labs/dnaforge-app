import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { ensureSchema } from './schema';
import {
  commitAllIfDirty,
  hasWorkingChanges,
  initManagedRepo,
  resolveHeadCommit,
  restoreManagedHeadAndIndex,
} from './workspace-git';
import {
  createReplicaPullJournal,
  createReplicaPullStagingJournal,
  reconcileInterruptedReplicaPulls,
  replicaJournalHash,
  replicaPullStagingPrefix,
  type ReplicaPullJournalHandle,
} from './workspace-sync-replica-journal';
import { createTestDb } from './__tests__/test-db';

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

function seedBinding(
  db: Database.Database,
  repoPath: string,
  head: string,
  remoteVersionId: string,
  remoteVersionNumber: number
): void {
  db.prepare(
    `INSERT INTO workspaces (id, name, path, repo_uuid, created_at, last_opened_at)
     VALUES (1, 'Journal PBT', ?, 'workspace-a', 1, 1)`
  ).run(repoPath);
  db.prepare(
    `INSERT INTO workspace_sync_bindings (
       workspace_id, workspace_uuid, owner_account_id, remote_workspace_id, enabled,
       remote_latest_version_id, remote_latest_version_number, remote_latest_content_sha256,
       last_acked_local_head_sha, created_at, updated_at
     ) VALUES (1, 'workspace-a', 'account-a', 'remote-a', 1, ?, ?, ?, ?, 1, 1)`
  ).run(remoteVersionId, remoteVersionNumber, 'a'.repeat(64), head);
}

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

  it('maintains phase-machine invariants and idempotent crash recovery across generated lifecycles', async () => {
    type Phase =
      | 'idle'
      | 'staging'
      | 'prepared'
      | 'files_installed'
      | 'git_committed'
      | 'sqlite_committed'
      | 'rolled_back';

    interface RecoveryModel {
      phase: Phase;
      ackedContent: string;
      ackedHead: string;
      ackedVersion: number;
      pullSeq: number;
      pendingContent: string | null;
      pendingVersion: number | null;
      pendingHead: string | null;
      sqliteUpdated: boolean;
      filesMovedToBackup: boolean;
      stagingRoot: string | null;
      handle: ReplicaPullJournalHandle | null;
    }

    interface RecoveryReal {
      db: Database.Database;
      root: string;
      repoPath: string;
    }

    const startStagingCmd = (): fc.AsyncCommand<RecoveryModel, RecoveryReal> => ({
      check: (m) => m.phase === 'idle',
      async run(m, r) {
        m.pullSeq += 1;
        const stagingRoot = join(
          r.root,
          `${replicaPullStagingPrefix('workspace-a')}s-${m.pullSeq}`
        );
        mkdirSync(stagingRoot, { recursive: true });
        createReplicaPullStagingJournal(stagingRoot, {
          repoPath: r.repoPath,
          workspaceUuid: 'workspace-a',
          oldHead: m.ackedHead,
          targetRemoteVersionId: `version-${m.ackedVersion + 1}`,
          targetRemoteVersionNumber: m.ackedVersion + 1,
        });
        m.phase = 'staging';
        m.stagingRoot = stagingRoot;
        m.pendingVersion = m.ackedVersion + 1;
      },
      toString: () => 'startStaging',
    });

    const preparePullCmd = (body: string): fc.AsyncCommand<RecoveryModel, RecoveryReal> => ({
      check: (m) => m.phase === 'idle',
      async run(m, r) {
        m.pullSeq += 1;
        const nextContent = `${body}-${m.pullSeq}\n`;
        const nextVersion = m.ackedVersion + 1;
        const stagingRoot = join(
          r.root,
          `${replicaPullStagingPrefix('workspace-a')}p-${m.pullSeq}`
        );
        mkdirSync(join(stagingRoot, '.backup'), { recursive: true });
        const handle = createReplicaPullJournal(stagingRoot, {
          repoPath: r.repoPath,
          workspaceUuid: 'workspace-a',
          oldHead: m.ackedHead,
          targetRemoteVersionId: `version-${nextVersion}`,
          targetRemoteVersionNumber: nextVersion,
          operationPaths: ['design.txt'],
          backups: [{ relativePath: 'design.txt', sha256: replicaJournalHash(m.ackedContent) }],
          installs: [{ relativePath: 'design.txt', sha256: replicaJournalHash(nextContent) }],
        });
        expect(() => handle.markGitCommitted('a'.repeat(40))).toThrow(/cannot advance/);
        expect(() => handle.markSqliteCommitted()).toThrow(/cannot advance/);

        m.phase = 'prepared';
        m.stagingRoot = stagingRoot;
        m.handle = handle;
        m.pendingContent = nextContent;
        m.pendingVersion = nextVersion;
        m.pendingHead = null;
        m.sqliteUpdated = false;
        m.filesMovedToBackup = false;
      },
      toString: () => `preparePull(${body})`,
    });

    const installFilesCmd = (): fc.AsyncCommand<RecoveryModel, RecoveryReal> => ({
      check: (m) => m.phase === 'prepared' && m.handle !== null,
      async run(m, r) {
        renameSync(
          join(r.repoPath, 'design.txt'),
          join(m.stagingRoot!, '.backup', 'design.txt')
        );
        writeFileSync(join(r.repoPath, 'design.txt'), m.pendingContent!, 'utf8');
        m.handle!.markFilesInstalled();
        expect(() => m.handle!.markSqliteCommitted()).toThrow(/cannot advance/);
        m.phase = 'files_installed';
        m.filesMovedToBackup = true;
      },
      toString: () => 'installFiles',
    });

    const commitGitCmd = (markJournal: boolean): fc.AsyncCommand<RecoveryModel, RecoveryReal> => ({
      check: (m) => m.phase === 'files_installed' && m.pendingHead === null && m.handle !== null,
      async run(m, r) {
        const newHead = (await commitAllIfDirty(r.repoPath, `pull-${m.pendingVersion}`))!;
        m.pendingHead = newHead;
        if (markJournal) {
          m.handle!.markGitCommitted(newHead);
          m.phase = 'git_committed';
        }
      },
      toString: () => `commitGit(markJournal=${markJournal})`,
    });

    const commitSqliteCmd = (
      markJournal: boolean
    ): fc.AsyncCommand<RecoveryModel, RecoveryReal> => ({
      check: (m) =>
        (m.phase === 'git_committed' || (m.phase === 'files_installed' && m.pendingHead !== null)) &&
        !m.sqliteUpdated,
      async run(m, r) {
        r.db
          .prepare(
            `UPDATE workspace_sync_bindings
             SET remote_latest_version_id = ?,
                 remote_latest_version_number = ?,
                 last_acked_local_head_sha = ?
             WHERE workspace_id = 1`
          )
          .run(`version-${m.pendingVersion}`, m.pendingVersion, m.pendingHead);
        m.sqliteUpdated = true;
        if (markJournal && m.phase === 'git_committed') {
          m.handle!.markSqliteCommitted();
          m.phase = 'sqlite_committed';
        }
      },
      toString: () => `commitSqlite(markJournal=${markJournal})`,
    });

    const cleanCommitCmd = (): fc.AsyncCommand<RecoveryModel, RecoveryReal> => ({
      check: (m) => m.phase === 'sqlite_committed' && m.handle !== null,
      async run(m) {
        await m.handle!.commit(async () => {
          rmSync(m.stagingRoot!, { recursive: true, force: true });
        });
        await m.handle!.commit(async () => {
          throw new Error('commit cleanup must be idempotent');
        });
        m.ackedContent = m.pendingContent!;
        m.ackedHead = m.pendingHead!;
        m.ackedVersion = m.pendingVersion!;
        m.phase = 'idle';
        m.pendingContent = null;
        m.pendingVersion = null;
        m.pendingHead = null;
        m.sqliteUpdated = false;
        m.filesMovedToBackup = false;
        m.stagingRoot = null;
        m.handle = null;
      },
      toString: () => 'cleanCommit',
    });

    const explicitRollbackCmd = (
      cleanupNow: boolean
    ): fc.AsyncCommand<RecoveryModel, RecoveryReal> => ({
      check: (m) =>
        (m.phase === 'prepared' || m.phase === 'files_installed' || m.phase === 'git_committed') &&
        !m.sqliteUpdated &&
        m.handle !== null,
      async run(m, r) {
        await m.handle!.rollback(async () => {
          if (m.filesMovedToBackup) {
            rmSync(join(r.repoPath, 'design.txt'), { force: true });
            renameSync(
              join(m.stagingRoot!, '.backup', 'design.txt'),
              join(r.repoPath, 'design.txt')
            );
          }
          if (m.pendingHead !== null) {
            await restoreManagedHeadAndIndex(r.repoPath, {
              restoreHead: m.ackedHead,
              expectedCurrentHead: m.pendingHead,
              paths: ['design.txt'],
            });
          }
        });
        await m.handle!.finishRollback(async () => {
          if (cleanupNow) rmSync(m.stagingRoot!, { recursive: true, force: true });
        });
        if (cleanupNow) {
          m.phase = 'idle';
          m.stagingRoot = null;
        } else {
          m.phase = 'rolled_back';
        }
        m.pendingContent = null;
        m.pendingVersion = null;
        m.pendingHead = null;
        m.sqliteUpdated = false;
        m.filesMovedToBackup = false;
        m.handle = null;
      },
      toString: () => `explicitRollback(cleanupNow=${cleanupNow})`,
    });

    const crashAndRecoverCmd = (): fc.AsyncCommand<RecoveryModel, RecoveryReal> => ({
      check: (m) => m.phase !== 'idle',
      async run(m, r) {
        const phaseAtCrash = m.phase;
        const stagingRoot = m.stagingRoot!;
        const outcome = await reconcileInterruptedReplicaPulls(r.db);

        expect(outcome.quarantined).toEqual([]);
        if (phaseAtCrash === 'staging') {
          expect(outcome).toEqual({ recovered: 1, completed: 0, quarantined: [] });
          expect(readFileSync(join(r.repoPath, 'design.txt'), 'utf8')).toBe(m.ackedContent);
          expect(await resolveHeadCommit(r.repoPath)).toBe(m.ackedHead);
        } else if (phaseAtCrash === 'rolled_back') {
          expect(outcome).toEqual({ recovered: 0, completed: 1, quarantined: [] });
          expect(readFileSync(join(r.repoPath, 'design.txt'), 'utf8')).toBe(m.ackedContent);
          expect(await resolveHeadCommit(r.repoPath)).toBe(m.ackedHead);
        } else if (phaseAtCrash === 'sqlite_committed' || m.sqliteUpdated) {
          expect(outcome).toEqual({ recovered: 0, completed: 1, quarantined: [] });
          expect(readFileSync(join(r.repoPath, 'design.txt'), 'utf8')).toBe(m.pendingContent);
          expect(await resolveHeadCommit(r.repoPath)).toBe(m.pendingHead);
          m.ackedContent = m.pendingContent!;
          m.ackedHead = m.pendingHead!;
          m.ackedVersion = m.pendingVersion!;
        } else {
          expect(outcome).toEqual({ recovered: 1, completed: 0, quarantined: [] });
          expect(readFileSync(join(r.repoPath, 'design.txt'), 'utf8')).toBe(m.ackedContent);
          expect(await resolveHeadCommit(r.repoPath)).toBe(m.ackedHead);
        }

        expect(existsSync(stagingRoot)).toBe(false);
        expect(await hasWorkingChanges(r.repoPath)).toBe(false);
        await expect(reconcileInterruptedReplicaPulls(r.db)).resolves.toEqual({
          recovered: 0,
          completed: 0,
          quarantined: [],
        });

        m.phase = 'idle';
        m.pendingContent = null;
        m.pendingVersion = null;
        m.pendingHead = null;
        m.sqliteUpdated = false;
        m.filesMovedToBackup = false;
        m.stagingRoot = null;
        m.handle = null;
      },
      toString: () => 'crashAndRecover',
    });

    const commandArbs = [
      fc.constant(startStagingCmd()),
      segArb.map((body) => preparePullCmd(body)),
      fc.constant(installFilesCmd()),
      fc.boolean().map((mark) => commitGitCmd(mark)),
      fc.boolean().map((mark) => commitSqliteCmd(mark)),
      fc.constant(cleanCommitCmd()),
      fc.boolean().map((cleanupNow) => explicitRollbackCmd(cleanupNow)),
      fc.constant(crashAndRecoverCmd()),
    ];

    await fc.assert(
      fc.asyncProperty(fc.commands(commandArbs, { maxCommands: 10 }), async (cmds) => {
        const db = createTestDb();
        ensureSchema(db, ':memory:');
        const root = mkdtempSync(join(tmpdir(), 'dnaforge-replica-journal-fsm-'));
        const repoPath = join(root, 'repo');
        try {
          mkdirSync(repoPath);
          await initManagedRepo(repoPath);
          writeFileSync(join(repoPath, 'design.txt'), 'v0\n', 'utf8');
          const oldHead = (await commitAllIfDirty(repoPath, 'initial'))!;
          seedBinding(db, repoPath, oldHead, 'version-1', 1);

          await fc.asyncModelRun(
            () => ({
              model: {
                phase: 'idle' as Phase,
                ackedContent: 'v0\n',
                ackedHead: oldHead,
                ackedVersion: 1,
                pullSeq: 0,
                pendingContent: null,
                pendingVersion: null,
                pendingHead: null,
                sqliteUpdated: false,
                filesMovedToBackup: false,
                stagingRoot: null,
                handle: null,
              },
              real: { db, root, repoPath },
            }),
            cmds
          );
        } finally {
          db.close();
          rmSync(root, { recursive: true, force: true });
        }
      }),
      { numRuns: 10 }
    );
  });
});
