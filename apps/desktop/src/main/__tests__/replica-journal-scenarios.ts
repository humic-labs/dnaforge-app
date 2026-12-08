import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { expect } from 'vitest';
import {
  commitAllIfDirty,
  hasWorkingChanges,
  resolveHeadCommit,
  restoreManagedHeadAndIndex,
} from '../workspace-git';
import {
  createReplicaPullJournal,
  createReplicaPullStagingJournal,
  reconcileInterruptedReplicaPulls,
  replicaJournalHash,
} from '../workspace-sync-replica-journal';
import { insertWorkspaceRow } from './test-db';

export function seedBinding(
  db: Database.Database,
  repoPath: string,
  head: string,
  remoteVersionId: string,
  remoteVersionNumber: number,
  name = 'Journal test'
): void {
  insertWorkspaceRow(db, name, repoPath, 1, {
    id: 1,
    repo_uuid: 'workspace-a',
    last_opened_at: 1,
  });
  db.prepare(
    `INSERT INTO workspace_sync_bindings (
       workspace_id, workspace_uuid, owner_account_id, remote_workspace_id, enabled,
       remote_latest_version_id, remote_latest_version_number, remote_latest_content_sha256,
       last_acked_local_head_sha, created_at, updated_at
     ) VALUES (1, 'workspace-a', 'account-a', 'remote-a', 1, ?, ?, ?, ?, 1, 1)`
  ).run(remoteVersionId, remoteVersionNumber, 'a'.repeat(64), head);
}

type Write = 'install' | 'commit Git' | 'mark Git' | 'update SQLite' | 'mark SQLite';
type Finish = 'restart' | 'rollback' | 'rollback and clean' | 'commit and clean';
const recoveryOutcomes = {
  'restore previous': { recovered: 1, completed: 0, newVersion: false },
  'keep previous': { recovered: 0, completed: 1, newVersion: false },
  'accept new': { recovered: 0, completed: 1, newVersion: true },
  'clean previous': { recovered: 0, completed: 0, newVersion: false },
  'clean new': { recovered: 0, completed: 0, newVersion: true },
};

export const installed: Write[] = ['install'];
const committed: Write[] = [...installed, 'commit Git'];
const marked: Write[] = [...committed, 'mark Git'];
export const acknowledged: Write[] = [...marked, 'update SQLite'];
export const acknowledgedBeforeGitMarker: Write[] = [...committed, 'update SQLite'];
const terminal: Write[] = [...acknowledged, 'mark SQLite'];

export interface PullScenario {
  writes: readonly Write[] | 'staging only';
  finish: Finish;
  expected: keyof typeof recoveryOutcomes;
}

export const restartCases: PullScenario[] = [
  { writes: 'staging only', finish: 'restart', expected: 'restore previous' },
  ...[[], installed, committed, marked].flatMap((writes): PullScenario[] => [
    { writes, finish: 'restart', expected: 'restore previous' },
    { writes, finish: 'rollback', expected: 'keep previous' },
    { writes, finish: 'rollback and clean', expected: 'clean previous' },
  ]),
  ...[acknowledgedBeforeGitMarker, acknowledged, terminal].map(
    (writes): PullScenario => ({
      writes,
      finish: 'restart',
      expected: 'accept new',
    })
  ),
  { writes: terminal, finish: 'commit and clean', expected: 'clean new' },
];

interface ReplicaVersion {
  head: string;
  content: string;
  version: number;
}

export async function runReplicaPull(
  db: Database.Database,
  repoPath: string,
  stagingRoot: string,
  previous: ReplicaVersion,
  content: string,
  scenario: PullScenario,
  versionId = `version-${previous.version + 1}`
): Promise<ReplicaVersion> {
  const next = { content, head: '', version: previous.version + 1 };
  const identity = {
    repoPath,
    workspaceUuid: 'workspace-a',
    oldHead: previous.head,
    targetRemoteVersionId: versionId,
    targetRemoteVersionNumber: next.version,
  };
  const file = join(repoPath, 'design.txt');
  const backup = join(stagingRoot, '.backup', 'design.txt');
  const clean = () => rmSync(stagingRoot, { recursive: true, force: true });
  if (scenario.writes === 'staging only') {
    mkdirSync(stagingRoot);
    createReplicaPullStagingJournal(stagingRoot, identity);
  } else {
    mkdirSync(join(stagingRoot, '.backup'), { recursive: true });
    const journal = createReplicaPullJournal(stagingRoot, {
      ...identity,
      operationPaths: ['design.txt'],
      backups: [{ relativePath: 'design.txt', sha256: replicaJournalHash(previous.content) }],
      installs: [{ relativePath: 'design.txt', sha256: replicaJournalHash(content) }],
    });
    expect(() => journal.markGitCommitted('a'.repeat(40))).toThrow(/cannot advance/);
    expect(() => journal.markSqliteCommitted()).toThrow(/cannot advance/);
    for (const write of scenario.writes) {
      switch (write) {
        case 'install':
          renameSync(file, backup);
          writeFileSync(file, content);
          journal.markFilesInstalled();
          expect(() => journal.markSqliteCommitted()).toThrow(/cannot advance/);
          break;
        case 'commit Git': {
          const head = await commitAllIfDirty(repoPath, `pull-${versionId}`);
          if (!head) throw new Error('Expected a Git commit for the installed replica');
          next.head = head;
          break;
        }
        case 'mark Git':
          journal.markGitCommitted(next.head);
          break;
        case 'update SQLite':
          db.prepare(
            `UPDATE workspace_sync_bindings SET remote_latest_version_id = ?,
             remote_latest_version_number = ?, last_acked_local_head_sha = ? WHERE workspace_id = 1`
          ).run(versionId, next.version, next.head);
          break;
        case 'mark SQLite':
          journal.markSqliteCommitted();
      }
    }
    if (scenario.finish === 'commit and clean') {
      await journal.commit(async () => clean());
      await journal.commit(async () => {
        throw new Error('Commit cleanup ran twice');
      });
    } else if (scenario.finish === 'rollback' || scenario.finish === 'rollback and clean') {
      await journal.rollback(async () => {
        if (scenario.writes.includes('install')) {
          rmSync(file);
          renameSync(backup, file);
        }
        if (next.head) {
          await restoreManagedHeadAndIndex(repoPath, {
            restoreHead: previous.head,
            expectedCurrentHead: next.head,
            paths: ['design.txt'],
          });
        }
      });
      await journal.finishRollback(async () => {
        if (scenario.finish === 'rollback and clean') clean();
      });
    }
  }

  const { recovered, completed, newVersion } = recoveryOutcomes[scenario.expected];
  const expected = newVersion ? next : previous;
  await expect(reconcileInterruptedReplicaPulls(db)).resolves.toEqual({
    recovered,
    completed,
    quarantined: [],
  });
  expect(readFileSync(file, 'utf8')).toBe(expected.content);
  expect(await resolveHeadCommit(repoPath)).toBe(expected.head);
  expect(await hasWorkingChanges(repoPath)).toBe(false);
  expect(existsSync(stagingRoot)).toBe(false);
  expect(
    db
      .prepare(
        'SELECT remote_latest_version_number, last_acked_local_head_sha FROM workspace_sync_bindings WHERE workspace_id = 1'
      )
      .get()
  ).toEqual({
    remote_latest_version_number: expected.version,
    last_acked_local_head_sha: expected.head,
  });
  await expect(reconcileInterruptedReplicaPulls(db)).resolves.toEqual({
    recovered: 0,
    completed: 0,
    quarantined: [],
  });
  return expected;
}
