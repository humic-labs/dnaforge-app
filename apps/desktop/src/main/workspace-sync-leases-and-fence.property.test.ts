import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import * as fc from 'fast-check';

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.0.0',
    isPackaged: false,
    getPath: () => '/tmp',
    on: vi.fn(),
  },
}));

import { createTestDb, insertWorkspaceRow } from './__tests__/test-db';
import { ensureSchema } from './schema';
import {
  acquireWorkspaceMutationShared,
  acquireWorkspaceSyncMutationLease,
  acquireWorkspaceSyncReplicaApplyLease,
  assertWorkspaceMutationLease,
  hasWorkspaceSyncMutationLeaseForTest,
  isWorkspaceSyncReplicaApplying,
  tryAcquireWorkspaceMutationShared,
  workspaceMutationHasWaiters,
} from './workspace-sync-mutation-lease';
import {
  acquireWorkspaceSyncDatabaseFence,
  assertCommittedDatabaseReadAllowed,
  assertRendererDatabaseStatementAllowed,
  assertWorkspaceSyncDatabaseFence,
  rollbackRendererDatabaseTransactionForOwner,
  trackRendererWorkspaceMutation,
  withRendererDatabaseStatement,
  workspaceDatabaseWorkIsWaiting,
  type RendererDatabaseLifecycleSender,
} from './workspace-sync-database-fence';
import {
  assertWorkspaceWriteAllowed,
  WorkspaceWriteAdmissionError,
} from './workspace-write-admission';
import { WORKSPACE_SYNC_DATABASE_BUSY_MESSAGE } from '../shared/workspace-sync-errors';

type Release = () => void;

interface RootModel {
  holderKind: 'shared' | 'exclusive' | 'replica' | null;
  waiters: Array<{ kind: 'shared' | 'exclusive' | 'replica'; id: number }>;
  nextWaiterId: number;
}

interface LeaseModel {
  roots: [RootModel, RootModel];
  fenced: boolean;
  trackedMutations: number;
  inTxOwner: number | null;
}

interface RootReal {
  path: string;
  activeRelease: Release | null;
  staleReleases: Release[];
  queued: Array<{
    id: number;
    kind: 'shared' | 'exclusive' | 'replica';
    controller: AbortController;
    promise: Promise<Release>;
    settledRelease?: Release;
    aborted?: boolean;
  }>;
}

interface LeaseReal {
  roots: [RootReal, RootReal];
  db: ReturnType<typeof createTestDb>;
  activeFence: Release | null;
  staleFences: Release[];
  trackedReleases: Release[];
  staleTrackedReleases: Release[];
  senderA: RendererDatabaseLifecycleSender;
  senderB: RendererDatabaseLifecycleSender;
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function assertLeaseAndFenceInvariants(model: LeaseModel, real: LeaseReal): void {
  for (let i = 0; i < 2; i++) {
    const rModel = model.roots[i];
    const rReal = real.roots[i];

    expect(isWorkspaceSyncReplicaApplying(rReal.path)).toBe(rModel.holderKind === 'replica');
    expect(hasWorkspaceSyncMutationLeaseForTest(rReal.path)).toBe(
      rModel.holderKind === 'exclusive' || rModel.holderKind === 'replica'
    );
    expect(workspaceMutationHasWaiters(rReal.path)).toBe(rModel.waiters.length > 0);

    if (rModel.holderKind !== null && rReal.activeRelease) {
      expect(() => assertWorkspaceMutationLease(rReal.activeRelease!, rReal.path)).not.toThrow();
      const otherRoot = real.roots[1 - i].path;
      expect(() => assertWorkspaceMutationLease(rReal.activeRelease!, otherRoot)).toThrow(
        'WORKSPACE_MUTATION_LEASE_INVALID'
      );
      expect(tryAcquireWorkspaceMutationShared(rReal.path)).toBeNull();
    }
  }

  expect(workspaceDatabaseWorkIsWaiting(real.db)).toBe(model.trackedMutations > 0);

  if (model.fenced) {
    expect(real.activeFence).not.toBeNull();
    expect(() => assertWorkspaceSyncDatabaseFence(real.db, real.activeFence!)).not.toThrow();
    expect(() => assertRendererDatabaseStatementAllowed(real.db, 1)).toThrow(
      WORKSPACE_SYNC_DATABASE_BUSY_MESSAGE
    );
    expect(() => assertCommittedDatabaseReadAllowed(real.db)).toThrow(
      WORKSPACE_SYNC_DATABASE_BUSY_MESSAGE
    );
    expect(() => assertCommittedDatabaseReadAllowed(real.db, real.activeFence!)).not.toThrow();
  } else if (model.inTxOwner === null) {
    expect(() => assertRendererDatabaseStatementAllowed(real.db, 1)).not.toThrow();
    expect(() => assertCommittedDatabaseReadAllowed(real.db)).not.toThrow();
  } else {
    const otherSender = model.inTxOwner === 1 ? 2 : 1;
    expect(() => assertRendererDatabaseStatementAllowed(real.db, model.inTxOwner!)).not.toThrow();
    expect(() => assertRendererDatabaseStatementAllowed(real.db, otherSender)).toThrow(
      'DATABASE_TRANSACTION_OWNED_BY_ANOTHER_RENDERER'
    );
    expect(() => assertCommittedDatabaseReadAllowed(real.db)).toThrow(
      'DATABASE_TRANSACTION_OWNED_BY_ANOTHER_RENDERER'
    );
  }
}

type LeaseCommand = fc.AsyncCommand<LeaseModel, LeaseReal>;

function leaseCommand(
  description: string,
  check: LeaseCommand['check'],
  run: LeaseCommand['run']
): LeaseCommand {
  return { check, run, toString: () => description };
}

function tryAcquireShared(rootIdx: 0 | 1): LeaseCommand {
  return leaseCommand(
    `TryAcquireShared(root=${rootIdx})`,
    () => true,
    async (model, real) => {
      const rModel = model.roots[rootIdx];
      const rReal = real.roots[rootIdx];
      const release = tryAcquireWorkspaceMutationShared(rReal.path);

      if (rModel.holderKind === null && rModel.waiters.length === 0) {
        expect(release).not.toBeNull();
        rModel.holderKind = 'shared';
        rReal.activeRelease = release;
      } else {
        expect(release).toBeNull();
      }
      assertLeaseAndFenceInvariants(model, real);
    }
  );
}

function acquireLease(rootIdx: 0 | 1, kind: 'shared' | 'exclusive' | 'replica'): LeaseCommand {
  return leaseCommand(
    `AcquireLease(root=${rootIdx}, ${kind})`,
    (model) => model.roots[rootIdx].waiters.length < 4,
    async (model, real) => {
      const rModel = model.roots[rootIdx];
      const rReal = real.roots[rootIdx];
      const controller = new AbortController();

      const startPromise =
        kind === 'shared'
          ? acquireWorkspaceMutationShared(rReal.path, { signal: controller.signal })
          : kind === 'exclusive'
            ? acquireWorkspaceSyncMutationLease(rReal.path, { signal: controller.signal })
            : acquireWorkspaceSyncReplicaApplyLease(rReal.path, { signal: controller.signal });

      if (rModel.holderKind === null && rModel.waiters.length === 0) {
        const release = await startPromise;
        rModel.holderKind = kind;
        rReal.activeRelease = release;
      } else {
        const id = rModel.nextWaiterId++;
        const entry: RootReal['queued'][number] = {
          id,
          kind: kind,
          controller,
          promise: startPromise,
        };
        startPromise.then(
          (rel) => {
            entry.settledRelease = rel;
          },
          () => {
            entry.aborted = true;
          }
        );
        rModel.waiters.push({ kind: kind, id });
        rReal.queued.push(entry);
      }

      assertLeaseAndFenceInvariants(model, real);
    }
  );
}

function releaseActiveLease(rootIdx: 0 | 1): LeaseCommand {
  return leaseCommand(
    `ReleaseActiveLease(root=${rootIdx})`,
    (model) => model.roots[rootIdx].holderKind !== null,
    async (model, real) => {
      const rModel = model.roots[rootIdx];
      const rReal = real.roots[rootIdx];
      const release = rReal.activeRelease!;
      rReal.activeRelease = null;
      rReal.staleReleases.push(release);

      release();
      expect(() => assertWorkspaceMutationLease(release, rReal.path)).toThrow(
        'WORKSPACE_MUTATION_LEASE_INVALID'
      );

      const nextWaiter = rModel.waiters.shift();
      if (nextWaiter) {
        const queuedEntry = rReal.queued.shift()!;
        expect(queuedEntry.id).toBe(nextWaiter.id);
        const nextRelease = await queuedEntry.promise;
        await flushMicrotasks();
        rModel.holderKind = nextWaiter.kind;
        rReal.activeRelease = nextRelease;
      } else {
        rModel.holderKind = null;
      }

      assertLeaseAndFenceInvariants(model, real);
    }
  );
}

function doubleReleaseStaleLease(rootIdx: 0 | 1): LeaseCommand {
  return leaseCommand(
    `DoubleReleaseStaleLease(root=${rootIdx})`,
    () => true,
    async (model, real) => {
      const rReal = real.roots[rootIdx];
      const stale = rReal.staleReleases[rReal.staleReleases.length - 1];
      if (stale) {
        stale();
        stale();
      }
      assertLeaseAndFenceInvariants(model, real);
    }
  );
}

function abortQueuedWaiter(rootIdx: 0 | 1, waiterSeed: number): LeaseCommand {
  return leaseCommand(
    `AbortQueuedWaiter(root=${rootIdx})`,
    (model) => model.roots[rootIdx].waiters.length > 0,
    async (model, real) => {
      const rModel = model.roots[rootIdx];
      const rReal = real.roots[rootIdx];
      const idx = Math.abs(waiterSeed) % rModel.waiters.length;
      rModel.waiters.splice(idx, 1);
      const [entry] = rReal.queued.splice(idx, 1);
      entry.controller.abort();
      await expect(entry.promise).rejects.toThrow('WORKSPACE_MUTATION_WAIT_ABORTED');
      assertLeaseAndFenceInvariants(model, real);
    }
  );
}

function toggleDatabaseFence(): LeaseCommand {
  return leaseCommand(
    'ToggleDatabaseFence()',
    (model) => model.inTxOwner === null,
    async (model, real) => {
      if (!model.fenced) {
        real.activeFence = await acquireWorkspaceSyncDatabaseFence(real.db);
        model.fenced = true;
      } else {
        const fence = real.activeFence!;
        real.activeFence = null;
        real.staleFences.push(fence);
        fence();
        fence();
        expect(() => assertWorkspaceSyncDatabaseFence(real.db, fence)).toThrow(
          'WORKSPACE_DATABASE_FENCE_INVALID'
        );
        model.fenced = false;
      }
      assertLeaseAndFenceInvariants(model, real);
    }
  );
}

function trackRendererMutation(start: boolean): LeaseCommand {
  return leaseCommand(
    `TrackRendererMutation(start=${start})`,
    (model) => (start ? model.trackedMutations < 4 : model.trackedMutations > 0),
    async (model, real) => {
      if (start) {
        real.trackedReleases.push(trackRendererWorkspaceMutation(real.db));
        model.trackedMutations += 1;
      } else {
        const rel = real.trackedReleases.pop()!;
        rel();
        rel();
        real.staleTrackedReleases.push(rel);
        model.trackedMutations -= 1;
      }
      assertLeaseAndFenceInvariants(model, real);
    }
  );
}

function rendererTransaction(owner: 1 | 2): LeaseCommand {
  return leaseCommand(
    `RendererTransaction(owner=${owner})`,
    (model) => !model.fenced,
    async (model, real) => {
      const sender = owner === 1 ? real.senderA : real.senderB;
      if (model.inTxOwner === null) {
        withRendererDatabaseStatement(real.db, sender, () => {
          real.db.exec('BEGIN');
        });
        model.inTxOwner = owner;
      } else {
        const rolled = rollbackRendererDatabaseTransactionForOwner(real.db, model.inTxOwner);
        expect(rolled).toBe(true);
        model.inTxOwner = null;
      }
      assertLeaseAndFenceInvariants(model, real);
    }
  );
}

let rootRunCounter = 0;

describe('workspace-sync mutation leases, database fence, and write admission properties', () => {
  const root = fc.constantFrom<0 | 1>(0, 1);
  const commandArbs = [
    root.map(tryAcquireShared),
    fc
      .tuple(
        root,
        fc.constantFrom<'shared' | 'exclusive' | 'replica'>('shared', 'exclusive', 'replica')
      )
      .map(([r, k]) => acquireLease(r, k)),
    root.map(releaseActiveLease),
    root.map(doubleReleaseStaleLease),
    fc
      .tuple(root, fc.integer({ min: 0, max: 10 }))
      .map(([r, seed]) => abortQueuedWaiter(r, seed)),
    fc.constant(toggleDatabaseFence()),
    fc.boolean().map(trackRendererMutation),
    fc.constantFrom<1 | 2>(1, 2).map(rendererTransaction),
  ];

  it('enforces mutual exclusion, FIFO queuing, release idempotency, and database fencing under fc.commands', async () => {
    await fc.assert(
      fc.asyncProperty(fc.commands(commandArbs, { maxCommands: 28 }), async (cmds) => {
        const runId = ++rootRunCounter;
        const db = createTestDb();
        const senderA = Object.assign(new EventEmitter(), {
          id: 1,
        }) as unknown as RendererDatabaseLifecycleSender;
        const senderB = Object.assign(new EventEmitter(), {
          id: 2,
        }) as unknown as RendererDatabaseLifecycleSender;

        const real: LeaseReal = {
          roots: [
            {
              path: `/tmp/dnaforge-pbt-lease-${runId}-a`,
              activeRelease: null,
              staleReleases: [],
              queued: [],
            },
            {
              path: `/tmp/dnaforge-pbt-lease-${runId}-b`,
              activeRelease: null,
              staleReleases: [],
              queued: [],
            },
          ],
          db,
          activeFence: null,
          staleFences: [],
          trackedReleases: [],
          staleTrackedReleases: [],
          senderA,
          senderB,
        };

        try {
          await fc.asyncModelRun(
            () => ({
              model: {
                roots: [
                  { holderKind: null, waiters: [], nextWaiterId: 1 },
                  { holderKind: null, waiters: [], nextWaiterId: 1 },
                ],
                fenced: false,
                trackedMutations: 0,
                inTxOwner: null,
              },
              real,
            }),
            cmds
          );
        } finally {
          for (const root of real.roots) {
            for (const q of root.queued) {
              q.controller.abort();
              await q.promise.catch(() => {});
            }
            root.activeRelease?.();
          }
          if (real.db.inTransaction) {
            real.db.exec('ROLLBACK');
          }
          real.activeFence?.();
          for (const rel of real.trackedReleases) rel();
          real.db.close();
        }
      }),
      { numRuns: 50 }
    );
  });

  it('assertWorkspaceWriteAllowed fails closed for reference, archived, and trashed workspaces while permitting writable and outside paths', () => {
    const segmentArb = fc.stringMatching(/^[a-z0-9][a-z0-9_-]{1,10}$/);
    const db = createTestDb();
    try {
      ensureSchema(db, ':memory:');
      const wsRoot = '/tmp/dnaforge-admission-ws';
      insertWorkspaceRow(db, 'WS', wsRoot, 1, {
        id: 1,
        access_mode: 'writable',
        archived_at: null,
        trashed_at: null,
      });

      fc.assert(
        fc.property(
          fc.constantFrom<'writable' | 'reference'>('writable', 'reference'),
          fc.option(fc.integer({ min: 1, max: 1_000_000 }), { nil: null }),
          fc.option(fc.integer({ min: 1, max: 1_000_000 }), { nil: null }),
          fc.array(segmentArb, { minLength: 1, maxLength: 3 }),
          (accessMode, archivedAt, trashedAt, subSegments) => {
            db.prepare(
              `UPDATE workspaces SET access_mode = ?, archived_at = ?, trashed_at = ? WHERE id = 1`
            ).run(accessMode, archivedAt, trashedAt);

            const insidePath = `${wsRoot}/${subSegments.join('/')}`;
            const siblingPath = `${wsRoot}-sibling/${subSegments.join('/')}`;

            expect(() => assertWorkspaceWriteAllowed(db, [siblingPath])).not.toThrow();

            if (accessMode !== 'writable') {
              expect(() => assertWorkspaceWriteAllowed(db, [insidePath])).toThrowError(
                WorkspaceWriteAdmissionError
              );
              try {
                assertWorkspaceWriteAllowed(db, [insidePath]);
              } catch (err) {
                expect((err as WorkspaceWriteAdmissionError).code).toBe('WORKSPACE_READ_ONLY');
              }
            } else if (archivedAt !== null || trashedAt !== null) {
              expect(() => assertWorkspaceWriteAllowed(db, [insidePath])).toThrowError(
                WorkspaceWriteAdmissionError
              );
              try {
                assertWorkspaceWriteAllowed(db, [insidePath]);
              } catch (err) {
                expect((err as WorkspaceWriteAdmissionError).code).toBe('WORKSPACE_INACTIVE');
              }
            } else {
              expect(() => assertWorkspaceWriteAllowed(db, [insidePath])).not.toThrow();
            }
          }
        ),
        { numRuns: 80 }
      );
    } finally {
      db.close();
    }
  });
});
