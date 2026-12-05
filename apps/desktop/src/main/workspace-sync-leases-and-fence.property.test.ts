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

import { createTestDb } from './__tests__/test-db';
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

class TryAcquireSharedCmd implements fc.AsyncCommand<LeaseModel, LeaseReal> {
  constructor(private readonly rootIdx: 0 | 1) {}

  check(): boolean {
    return true;
  }

  async run(model: LeaseModel, real: LeaseReal): Promise<void> {
    const rModel = model.roots[this.rootIdx];
    const rReal = real.roots[this.rootIdx];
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

  toString(): string {
    return `TryAcquireShared(root=${this.rootIdx})`;
  }
}

class AcquireLeaseCmd implements fc.AsyncCommand<LeaseModel, LeaseReal> {
  constructor(
    private readonly rootIdx: 0 | 1,
    private readonly kind: 'shared' | 'exclusive' | 'replica'
  ) {}

  check(model: Readonly<LeaseModel>): boolean {
    return model.roots[this.rootIdx].waiters.length < 4;
  }

  async run(model: LeaseModel, real: LeaseReal): Promise<void> {
    const rModel = model.roots[this.rootIdx];
    const rReal = real.roots[this.rootIdx];
    const controller = new AbortController();

    const startPromise =
      this.kind === 'shared'
        ? acquireWorkspaceMutationShared(rReal.path, { signal: controller.signal })
        : this.kind === 'exclusive'
          ? acquireWorkspaceSyncMutationLease(rReal.path, { signal: controller.signal })
          : acquireWorkspaceSyncReplicaApplyLease(rReal.path, { signal: controller.signal });

    if (rModel.holderKind === null && rModel.waiters.length === 0) {
      const release = await startPromise;
      rModel.holderKind = this.kind;
      rReal.activeRelease = release;
    } else {
      const id = rModel.nextWaiterId++;
      const entry: RootReal['queued'][number] = {
        id,
        kind: this.kind,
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
      rModel.waiters.push({ kind: this.kind, id });
      rReal.queued.push(entry);
    }

    assertLeaseAndFenceInvariants(model, real);
  }

  toString(): string {
    return `AcquireLease(root=${this.rootIdx}, ${this.kind})`;
  }
}

class ReleaseActiveLeaseCmd implements fc.AsyncCommand<LeaseModel, LeaseReal> {
  constructor(private readonly rootIdx: 0 | 1) {}

  check(model: Readonly<LeaseModel>): boolean {
    return model.roots[this.rootIdx].holderKind !== null;
  }

  async run(model: LeaseModel, real: LeaseReal): Promise<void> {
    const rModel = model.roots[this.rootIdx];
    const rReal = real.roots[this.rootIdx];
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

  toString(): string {
    return `ReleaseActiveLease(root=${this.rootIdx})`;
  }
}

class DoubleReleaseStaleLeaseCmd implements fc.AsyncCommand<LeaseModel, LeaseReal> {
  constructor(private readonly rootIdx: 0 | 1) {}

  check(): boolean {
    return true;
  }

  async run(model: LeaseModel, real: LeaseReal): Promise<void> {
    const rReal = real.roots[this.rootIdx];
    const stale = rReal.staleReleases[rReal.staleReleases.length - 1];
    if (stale) {
      stale();
      stale();
    }
    assertLeaseAndFenceInvariants(model, real);
  }

  toString(): string {
    return `DoubleReleaseStaleLease(root=${this.rootIdx})`;
  }
}

class AbortQueuedWaiterCmd implements fc.AsyncCommand<LeaseModel, LeaseReal> {
  constructor(
    private readonly rootIdx: 0 | 1,
    private readonly waiterSeed: number
  ) {}

  check(model: Readonly<LeaseModel>): boolean {
    return model.roots[this.rootIdx].waiters.length > 0;
  }

  async run(model: LeaseModel, real: LeaseReal): Promise<void> {
    const rModel = model.roots[this.rootIdx];
    const rReal = real.roots[this.rootIdx];
    const idx = Math.abs(this.waiterSeed) % rModel.waiters.length;
    rModel.waiters.splice(idx, 1);
    const [entry] = rReal.queued.splice(idx, 1);
    entry.controller.abort();
    await expect(entry.promise).rejects.toThrow('WORKSPACE_MUTATION_WAIT_ABORTED');
    assertLeaseAndFenceInvariants(model, real);
  }

  toString(): string {
    return `AbortQueuedWaiter(root=${this.rootIdx})`;
  }
}

class ToggleDatabaseFenceCmd implements fc.AsyncCommand<LeaseModel, LeaseReal> {
  check(model: Readonly<LeaseModel>): boolean {
    return model.inTxOwner === null;
  }

  async run(model: LeaseModel, real: LeaseReal): Promise<void> {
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

  toString(): string {
    return 'ToggleDatabaseFence()';
  }
}

class TrackRendererMutationCmd implements fc.AsyncCommand<LeaseModel, LeaseReal> {
  constructor(private readonly start: boolean) {}

  check(model: Readonly<LeaseModel>): boolean {
    return this.start ? model.trackedMutations < 4 : model.trackedMutations > 0;
  }

  async run(model: LeaseModel, real: LeaseReal): Promise<void> {
    if (this.start) {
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

  toString(): string {
    return `TrackRendererMutation(start=${this.start})`;
  }
}

class RendererTransactionCmd implements fc.AsyncCommand<LeaseModel, LeaseReal> {
  constructor(private readonly owner: 1 | 2) {}

  check(model: Readonly<LeaseModel>): boolean {
    return !model.fenced;
  }

  async run(model: LeaseModel, real: LeaseReal): Promise<void> {
    const sender = this.owner === 1 ? real.senderA : real.senderB;
    if (model.inTxOwner === null) {
      withRendererDatabaseStatement(real.db, sender, () => {
        real.db.exec('BEGIN');
      });
      model.inTxOwner = this.owner;
    } else {
      const rolled = rollbackRendererDatabaseTransactionForOwner(real.db, model.inTxOwner);
      expect(rolled).toBe(true);
      model.inTxOwner = null;
    }
    assertLeaseAndFenceInvariants(model, real);
  }

  toString(): string {
    return `RendererTransaction(owner=${this.owner})`;
  }
}

let rootRunCounter = 0;

describe('workspace-sync mutation leases, database fence, and write admission properties', () => {
  const commandArbs = [
    fc.constantFrom<0 | 1>(0, 1).map((r) => new TryAcquireSharedCmd(r)),
    fc
      .tuple(
        fc.constantFrom<0 | 1>(0, 1),
        fc.constantFrom<'shared' | 'exclusive' | 'replica'>('shared', 'exclusive', 'replica')
      )
      .map(([r, k]) => new AcquireLeaseCmd(r, k)),
    fc.constantFrom<0 | 1>(0, 1).map((r) => new ReleaseActiveLeaseCmd(r)),
    fc.constantFrom<0 | 1>(0, 1).map((r) => new DoubleReleaseStaleLeaseCmd(r)),
    fc
      .tuple(fc.constantFrom<0 | 1>(0, 1), fc.integer({ min: 0, max: 10 }))
      .map(([r, seed]) => new AbortQueuedWaiterCmd(r, seed)),
    fc.constant(new ToggleDatabaseFenceCmd()),
    fc.boolean().map((start) => new TrackRendererMutationCmd(start)),
    fc.constantFrom<1 | 2>(1, 2).map((owner) => new RendererTransactionCmd(owner)),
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
            { path: `/tmp/dnaforge-pbt-lease-${runId}-a`, activeRelease: null, staleReleases: [], queued: [] },
            { path: `/tmp/dnaforge-pbt-lease-${runId}-b`, activeRelease: null, staleReleases: [], queued: [] },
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
      db.prepare(
        `INSERT INTO workspaces (id, name, path, created_at, access_mode, archived_at, trashed_at)
         VALUES (1, 'WS', ?, 1, 'writable', NULL, NULL)`
      ).run(wsRoot);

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
