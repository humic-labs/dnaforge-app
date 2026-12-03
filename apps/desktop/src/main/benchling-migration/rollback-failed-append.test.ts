import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MigrationRun, ProjectionReceipt } from '../../shared/benchling-migration';
import {
  BENCHLING_MIGRATION_ACTION_JOURNAL_SCHEMA,
  type BenchlingMigrationActionJournal,
} from '../../shared/benchling-migration-action-journal';
import { createTestDb } from '../__tests__/test-db';
import { ensureSchema } from '../schema';
import { writeBenchlingMigrationActionJournal } from './action-journal';
import { rollbackFailedAppendForBestEffort } from './linked-item-recovery-executor';
import { hashProjectionFiles } from './projection';
import type { LinkedItemRecoveryAttempt, MigrationStore } from './store';

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function sha256(content: string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(content, 'utf8').digest('hex')}`;
}

describe('rollbackFailedAppendForBestEffort', () => {
  it('forgets receipts before unlinking files and resumes idempotently after a mid-unlink interruption', async () => {
    const workspacePath = await mkdtemp(join(tmpdir(), 'benchling-rollback-order-'));
    tempRoots.push(workspacePath);

    const fileA = 'Imported/alpha.gb';
    const fileB = 'Imported/beta.gb';
    const contentA = 'LOCUS alpha 4 bp DNA linear\nORIGIN\n1 acgt\n//\n';
    const contentB = 'LOCUS beta 4 bp DNA linear\nORIGIN\n1 tgca\n//\n';
    await mkdir(join(workspacePath, 'Imported'), { recursive: true });
    await writeFile(join(workspacePath, fileA), contentA, 'utf8');
    await writeFile(join(workspacePath, fileB), contentB, 'utf8');

    const db = createTestDb();
    ensureSchema(db, ':memory:');
    try {
      const actionId = 'attempt-failed-1';
      const runId = 'migration-run-1';
      const journal: BenchlingMigrationActionJournal = {
        schema: BENCHLING_MIGRATION_ACTION_JOURNAL_SCHEMA,
        actionId,
        runId,
        workspace: {
          projectionScopeId: 'scope-1',
          workspacePath,
          workspaceDbId: 1,
          repoUuid: 'repo-uuid-1',
        },
        durability: {
          kind: 'managed_git',
          preActionHead: 'a'.repeat(40),
          committedHead: null,
        },
        externalSource: {
          schema: 'dnaforge.benchling.external-zip-source.v1',
          sourceId: 'src-1',
          originalPath: join(workspacePath, 'export.zip'),
          displayName: 'export.zip',
          zipSha256: `sha256:${'1'.repeat(64)}`,
          sizeBytes: 10,
          selectedAt: '2026-08-30T00:00:00.000Z',
        },
        decisions: [],
        allocations: [
          {
            writeDisposition: 'create',
            sourceObjectId: 'seq_ALPHA1',
            destinationEntityId: 'dest-alpha',
            destination: { kind: 'file', relativePath: fileA },
            canonicalMembership: {
              sourceFolderId: null,
              hierarchySegments: ['Imported'],
              alternateSourceFolderIds: [],
            },
            collisionSuffixDecision: { kind: 'none' },
            expectedPriorImportedHash: null,
            actionOwnedPaths: [fileA],
            rollback: { kind: 'none' },
            installState: 'installed',
            providerIdentity: {
              provider: 'benchling',
              stableObjectId: 'seq_ALPHA1',
              objectClass: 'sequence',
            },
          },
          {
            writeDisposition: 'create',
            sourceObjectId: 'seq_BETA2',
            destinationEntityId: 'dest-beta',
            destination: { kind: 'file', relativePath: fileB },
            canonicalMembership: {
              sourceFolderId: null,
              hierarchySegments: ['Imported'],
              alternateSourceFolderIds: [],
            },
            collisionSuffixDecision: { kind: 'none' },
            expectedPriorImportedHash: null,
            actionOwnedPaths: [fileB],
            rollback: { kind: 'none' },
            installState: 'installed',
            providerIdentity: {
              provider: 'benchling',
              stableObjectId: 'seq_BETA2',
              objectClass: 'sequence',
            },
          },
        ],
        createdAt: '2026-08-30T00:00:00.000Z',
        updatedAt: '2026-08-30T00:00:01.000Z',
      };
      await writeBenchlingMigrationActionJournal(workspacePath, journal);

      let persistedReceipts: ProjectionReceipt[] = [
        {
          id: 'receipt-a',
          runId,
          sourceObjectId: 'seq_ALPHA1',
          destinationObjectId: 'dest-alpha',
          destinationPath: fileA,
          destination: { kind: 'file', relativePath: fileA },
          projection: 'native',
          converterId: 'benchling-sequence-v1',
          converterVersion: '1',
          sourceHash: sha256(contentA),
          destinationHash: hashProjectionFiles([
            { relativePath: fileA, bytes: Buffer.from(contentA, 'utf8') },
          ]),
          warnings: [],
          exception: null,
          createdAt: '2026-08-30T00:00:00.000Z',
        },
        {
          id: 'receipt-b',
          runId,
          sourceObjectId: 'seq_BETA2',
          destinationObjectId: 'dest-beta',
          destinationPath: fileB,
          destination: { kind: 'file', relativePath: fileB },
          projection: 'native',
          converterId: 'benchling-sequence-v1',
          converterVersion: '1',
          sourceHash: sha256(contentB),
          destinationHash: hashProjectionFiles([
            { relativePath: fileB, bytes: Buffer.from(contentB, 'utf8') },
          ]),
          warnings: [],
          exception: null,
          createdAt: '2026-08-30T00:00:00.000Z',
        },
      ];

      let filesExistedWhenReceiptsForgotten = false;
      const store = {
        listProjectionReceipts: vi.fn(() => [...persistedReceipts]),
        forgetFailedAppendProjectionReceipts: vi.fn(
          (_runId: string, _attemptId: string, sourceObjectIds: readonly string[]) => {
            if (persistedReceipts.length > 0) {
              filesExistedWhenReceiptsForgotten =
                existsSync(join(workspacePath, fileA)) && existsSync(join(workspacePath, fileB));
            }
            const forgotten = new Set(sourceObjectIds);
            persistedReceipts = persistedReceipts.filter(
              (receipt) => !forgotten.has(receipt.sourceObjectId)
            );
          }
        ),
      } as unknown as MigrationStore;

      const run = {
        id: runId,
        workspacePath,
        workspaceDbId: 1,
        projectionScopeId: 'scope-1',
      } as MigrationRun;
      const failed = { id: actionId, state: 'failed' } as LinkedItemRecoveryAttempt;

      let leaseChecks = 0;
      await expect(
        rollbackFailedAppendForBestEffort(run, failed, {
          store,
          destinationDb: db,
          assertMutationLeaseHeld: () => {
            leaseChecks += 1;
            if (leaseChecks === 4) {
              throw new Error('simulated crash mid-unlink');
            }
          },
        })
      ).rejects.toThrow('simulated crash mid-unlink');

      expect(filesExistedWhenReceiptsForgotten).toBe(true);
      expect(persistedReceipts).toEqual([]);
      expect(existsSync(join(workspacePath, fileA))).toBe(false);
      expect(existsSync(join(workspacePath, fileB))).toBe(true);

      await rollbackFailedAppendForBestEffort(run, failed, {
        store,
        destinationDb: db,
        assertMutationLeaseHeld: () => undefined,
      });

      expect(existsSync(join(workspacePath, fileA))).toBe(false);
      expect(existsSync(join(workspacePath, fileB))).toBe(false);
    } finally {
      db.close();
    }
  });
});
