import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { watch, type FSWatcher } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type Database from 'better-sqlite3';
import {
  parseWorkspaceSyncStoragePolicy,
  type WorkspaceSyncStoragePolicy,
} from '../../../packages/core/share-bundle/src/workspace-sync-storage-policy';
import type { StoredSession } from '../../../apps/desktop/src/main/auth/session-store';
import {
  ManagedWorkspaceSyncWatcher,
  computeWorkspaceTreeFingerprint,
  type ManagedWorkspaceSyncChangeEvent,
  type WatchDirectoryCallback,
} from '../../../apps/desktop/src/main/workspace-sync-watcher';
import {
  WorkspaceSyncRuntime,
  type WorkspaceSyncRuntimeDeps,
} from '../../../apps/desktop/src/main/workspace-sync-runtime';
import {
  forceWorkspaceSync,
  setWorkspaceSyncEnabled,
} from '../../../apps/desktop/src/main/workspace-sync-actions';
import {
  ensureWorkspaceSyncBinding,
  type WorkspaceSyncBinding,
} from '../../../apps/desktop/src/main/workspace-sync-binding';
import { resolveHeadCommit } from '../../../apps/desktop/src/main/workspace-git';
import { STERILE_GIT_READ_RUNTIME } from '../../../apps/desktop/src/main/ipc/git-read-executor';

export interface NativeWatcherProofInput {
  databasePath: string;
  roots: [string, string];
  outputDir: string;
  source: Record<string, unknown>;
}

type NativePolicyRequest = {
  remoteWorkspaceId: string;
  ownerAccountId: string;
  workspaceUuid: string;
  workspaceId: number;
};

function createNativeWatcherStoragePolicyEndpoint(
  bindings: ReadonlyMap<string, WorkspaceSyncBinding>,
  accountId: string,
  requests: NativePolicyRequest[]
) {
  const policy = parseWorkspaceSyncStoragePolicy({
    schemaVersion: 1,
    policyKey: 'p16',
    revision: 1,
    maxFileBytes: 16 * 1024 ** 2,
    maxProjectBytes: 64 * 1024 ** 2,
    maxFiles: 2000,
    storageQuotaBytes: 128 * 1024 ** 2,
  } satisfies WorkspaceSyncStoragePolicy);
  return async (remoteWorkspaceId: string, ownerAccountId: string) => {
    const binding = bindings.get(remoteWorkspaceId);
    assert(binding, 'P16 storage policy requires a product-claimed workspace binding');
    assert.equal(binding.remoteWorkspaceId, remoteWorkspaceId);
    assert.equal(binding.ownerAccountId, accountId);
    assert.equal(ownerAccountId, accountId);
    assert.equal(binding.enabled, true);
    requests.push({
      remoteWorkspaceId,
      ownerAccountId,
      workspaceUuid: binding.workspaceUuid,
      workspaceId: binding.workspaceId,
    });
    return parseWorkspaceSyncStoragePolicy(policy);
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function barrier() {
  return { reached: deferred<void>(), release: deferred<void>() };
}

type Barrier = ReturnType<typeof barrier>;
type Workspace = { id: number; path: string; repo_uuid: string };
type NativeOwner = {
  id: string;
  workspace: Workspace;
  callback: WatchDirectoryCallback;
  native: FSWatcher | null;
  closeCalls: number;
  closeObserved: boolean;
  emergencyClose: boolean;
  closed: ReturnType<typeof deferred<void>>;
  retired: boolean;
  scans: number;
  initialComplete: boolean;
  poll: NativePoll | null;
};
type NativePoll = {
  owner: NativeOwner;
  handle: ReturnType<typeof setInterval>;
  callback: () => void;
  clearCalls: number;
  ticks: number;
  emergencyClear: boolean;
};

async function within<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`P16 deadline: ${label}`)), 15_000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function held<T>(gate: Barrier, ready: Promise<T>, label: string): Promise<void> {
  await within(
    Promise.race([
      gate.reached.promise,
      ready.then((result) => {
        throw new Error(`${label} completed before its barrier: ${JSON.stringify(result)}`);
      }),
    ]),
    label
  );
}

async function until(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`P16 observation deadline: ${label}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
}

async function microtasks() {
  for (let count = 0; count < 8; count += 1) await Promise.resolve();
}

class NativeHarness {
  readonly owners: NativeOwner[] = [];
  readonly polls: NativePoll[] = [];
  readonly changes: ManagedWorkspaceSyncChangeEvent[] = [];
  readonly scans: Array<{ owner: string; hash: string; initial: boolean; failed: boolean }> = [];
  readonly walks: Array<{ owner: string; root: string; durationMs: number; completed: boolean }> =
    [];
  readonly pendingWalks = new Set<Promise<string>>();
  readonly concurrentWalks = new Map<string, number>();
  readonly maxConcurrentWalks = new Map<string, number>();
  readonly holds = new Map<string, Barrier>();
  readonly gates: Barrier[] = [];
  readonly current = new Map<string, NativeOwner>();
  readonly watcher: ManagedWorkspaceSyncWatcher;
  failNextNative = false;
  failNextInitialFingerprint = false;

  constructor(
    db: Database.Database,
    readonly workspaces: Workspace[],
    readonly label: string,
    pollIntervalMs = 60_000
  ) {
    this.watcher = new ManagedWorkspaceSyncWatcher(db, {
      debounceMs: 0,
      pollIntervalMs,
      watchDirectory: (root, callback) => {
        const workspace = workspaces.find((entry) => entry.path === root);
        assert(workspace, 'Native watch must use a product-resolved root');
        const owner: NativeOwner = {
          id: `${label}:${workspace.repo_uuid}:${this.owners.length + 1}`,
          workspace,
          callback,
          native: null,
          closeCalls: 0,
          closeObserved: false,
          emergencyClose: false,
          closed: deferred<void>(),
          retired: false,
          scans: 0,
          initialComplete: false,
          poll: null,
        };
        this.owners.push(owner);
        this.current.set(root, owner);
        if (this.failNextNative) {
          this.failNextNative = false;
          throw new Error('P16 controlled native attachment refusal');
        }
        const native = watch(
          root,
          { recursive: true, persistent: false },
          (eventType, filename) => {
            callback({ eventType, filename: filename?.toString() ?? null });
          }
        );
        owner.native = native;
        native.once('close', () => {
          owner.closeObserved = true;
          owner.closed.resolve(undefined);
        });
        return {
          close: () => {
            owner.closeCalls += 1;
            native.close();
          },
        };
      },
      computeFingerprint: async (root) => {
        const owner = this.current.get(root);
        assert(owner, 'A fingerprint must belong to a native-attempt generation');
        const initial = owner.scans++ === 0;
        const count = (this.concurrentWalks.get(root) ?? 0) + 1;
        this.concurrentWalks.set(root, count);
        this.maxConcurrentWalks.set(root, Math.max(count, this.maxConcurrentWalks.get(root) ?? 0));
        const started = performance.now();
        const walk = computeWorkspaceTreeFingerprint(root);
        this.pendingWalks.add(walk);
        let hash: string;
        let completed = false;
        try {
          hash = await walk;
          completed = true;
        } finally {
          this.pendingWalks.delete(walk);
          this.concurrentWalks.set(root, (this.concurrentWalks.get(root) ?? 1) - 1);
          this.walks.push({
            owner: owner.id,
            root,
            durationMs: performance.now() - started,
            completed,
          });
        }
        const fail = initial && this.failNextInitialFingerprint;
        if (fail) this.failNextInitialFingerprint = false;
        this.scans.push({ owner: owner.id, hash, initial, failed: fail });
        const hold = initial ? this.holds.get(root) : undefined;
        if (hold) {
          this.holds.delete(root);
          hold.reached.resolve(undefined);
          await hold.release.promise;
        }
        if (initial) owner.initialComplete = true;
        if (fail) throw new Error('P16 controlled initial fingerprint refusal after real scan');
        return hash;
      },
      setPollInterval: (callback, intervalMs) => {
        const eligible = this.owners.filter(
          (owner) => !owner.retired && owner.initialComplete && owner.poll === null
        );
        assert.equal(eligible.length, 1, 'Fixture schedule must identify one polling owner');
        const owner = eligible[0];
        const record: NativePoll = {
          owner,
          callback,
          clearCalls: 0,
          ticks: 0,
          emergencyClear: false,
          handle: setInterval(() => {
            record.ticks += 1;
            callback();
          }, intervalMs),
        };
        owner.poll = record;
        this.polls.push(record);
        return record.handle;
      },
      clearPollInterval: (handle) => {
        const record = this.polls.find((entry) => entry.handle === handle);
        assert(record, 'Only an owned native poll timer may be cleared');
        record.clearCalls += 1;
        clearInterval(record.handle);
      },
      onWorkspaceChanged: (event) => {
        this.changes.push(event);
      },
    });
  }

  holdNext(workspace: Workspace) {
    const gate = barrier();
    this.holds.set(workspace.path, gate);
    this.gates.push(gate);
    return gate;
  }

  stop(workspace: Workspace) {
    for (const owner of this.owners)
      if (owner.workspace.repo_uuid === workspace.repo_uuid) owner.retired = true;
    this.watcher.stopWatching(workspace.repo_uuid);
  }

  stopAll() {
    for (const owner of this.owners) owner.retired = true;
    this.watcher.stopAll();
  }

  runtimeWatcher() {
    return {
      ensureWatching: (uuid: string) => this.watcher.ensureWatching(uuid),
      stopWatching: (uuid: string) => {
        const workspace = this.workspaces.find((entry) => entry.repo_uuid === uuid);
        assert(workspace);
        this.stop(workspace);
      },
      stopAll: () => this.stopAll(),
    };
  }

  async settleWalks() {
    while (this.pendingWalks.size > 0) await Promise.allSettled([...this.pendingWalks]);
    await microtasks();
  }

  receipt() {
    return {
      label: this.label,
      active: this.watcher.activeWatcherCount(),
      owners: this.owners.map(
        ({ id, workspace, native, closeCalls, closeObserved, emergencyClose, retired, scans }) => ({
          id,
          workspaceUuid: workspace.repo_uuid,
          root: workspace.path,
          nativeAcquired: native !== null,
          closeCalls,
          closeObserved,
          emergencyClose,
          retired,
          scans,
        })
      ),
      polls: this.polls.map(({ owner, clearCalls, ticks, emergencyClear }) => ({
        owner: owner.id,
        clearCalls,
        ticks,
        emergencyClear,
      })),
      scans: this.scans,
      fingerprintMeasurements: {
        walks: this.walks,
        maxConcurrentWalksByRoot: Object.fromEntries(this.maxConcurrentWalks),
        pendingWalks: this.pendingWalks.size,
        coalescingQualified: false,
      },
      changes: this.changes,
    };
  }
}

export async function runNativeWatcherProof(
  input: NativeWatcherProofInput,
  DatabaseConstructor: typeof Database
) {
  assert.equal(process.platform, 'darwin', 'This proof requires native macOS fs.watch');
  assert.equal(process.env.DNAFORGE_BACKGROUND_WINDOW, '1');
  await readFile(STERILE_GIT_READ_RUNTIME.executable);
  const db = new DatabaseConstructor(input.databasePath);
  try {
    return await runWithDatabase(input, db);
  } finally {
    db.close();
  }
}

async function runWithDatabase(input: NativeWatcherProofInput, db: Database.Database) {
  const workspaces = input.roots.map((path) => {
    const row = db
      .prepare('SELECT id, path, repo_uuid FROM workspaces WHERE path = ?')
      .get(path) as Workspace | undefined;
    assert(row?.repo_uuid, 'DevPanel must create and load the managed project identity');
    return row;
  });
  const [a, b] = workspaces;
  assert.notEqual(a.repo_uuid, b.repo_uuid);
  const harnesses: NativeHarness[] = [];
  const runtimes: WorkspaceSyncRuntime[] = [];
  const extraGates: Barrier[] = [];
  const runtimePolls: Array<{
    handle: ReturnType<typeof setInterval>;
    clears: number;
    emergencyClear: boolean;
  }> = [];
  const cases: Array<{ name: string; result: unknown }> = [];
  const cleanupErrors: string[] = [];
  let failure: unknown;
  const notes = workspaces.map((workspace) => join(workspace.path, 'notes.txt'));
  const expectedNotes = new Map(
    await Promise.all(notes.map(async (path) => [path, await readFile(path, 'utf8')] as const))
  );
  const harness = (label: string, pollMs?: number) => {
    const value = new NativeHarness(db, workspaces, label, pollMs);
    harnesses.push(value);
    return value;
  };
  const edit = async (workspace: Workspace, label: string) => {
    const path = join(workspace.path, 'notes.txt');
    const addition = `\nSaved user edit: ${label}\n`;
    await appendFile(path, addition);
    expectedNotes.set(path, expectedNotes.get(path)! + addition);
  };
  const makeRuntime = (
    owner: NativeHarness | undefined,
    deps: Partial<WorkspaceSyncRuntimeDeps> = {}
  ) => {
    const runtime = new WorkspaceSyncRuntime(db, {
      appVersion: '1.0.0',
      getActiveAccountId: () => null,
      ...(owner ? { watcher: owner.runtimeWatcher() } : {}),
      uploadSnapshotRoot: join(input.outputDir, `captures-${runtimes.length}`),
      setPollInterval: (callback, intervalMs) => {
        const record = {
          handle: setInterval(callback, intervalMs),
          clears: 0,
          emergencyClear: false,
        };
        runtimePolls.push(record);
        return record.handle;
      },
      clearPollInterval: (handle) => {
        const record = runtimePolls.find((entry) => entry.handle === handle);
        assert(record);
        record.clears += 1;
        clearInterval(record.handle);
      },
      ...deps,
    });
    runtimes.push(runtime);
    return runtime;
  };
  const accountId = randomUUID();
  const policyBindings = new Map<string, WorkspaceSyncBinding>();
  const policyRequests: NativePolicyRequest[] = [];
  const readStoragePolicy = createNativeWatcherStoragePolicyEndpoint(
    policyBindings,
    accountId,
    policyRequests
  );
  const session: StoredSession = {
    accountId,
    desktopSessionId: randomUUID(),
    accessToken: 'synthetic-p16-token',
    refreshToken: 'synthetic-p16-refresh',
    accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    channel: 'dev',
    updatedAt: Date.now(),
  };
  const bind = () =>
    ensureWorkspaceSyncBinding(db, {
      workspaceUuid: a.repo_uuid,
      ownerAccountId: accountId,
      ownerOrgId: null,
      nowMs: Date.now(),
      claimClient: {
        claimWorkspace: async (request) => ({
          remoteWorkspaceId: randomUUID(),
          clientWorkspaceId: request.clientWorkspaceId,
          claimedByAccountId: accountId,
          owner: { kind: 'personal', accountId },
        }),
      },
    }).then((binding) => {
      assert(binding.remoteWorkspaceId);
      policyBindings.set(binding.remoteWorkspaceId, binding);
      return binding;
    });
  try {
    const joined = harness('joined');
    const joinedGate = joined.holdNext(a);
    const starts = Array.from({ length: 8 }, () => joined.watcher.ensureWatching(a.repo_uuid));
    await held(joinedGate, Promise.all(starts), 'shared real initial fingerprint');
    assert.equal(joined.owners.length, 1);
    assert.equal(joined.scans.length, 1);
    assert.equal(joined.polls.length, 0);
    joinedGate.release.resolve(undefined);
    const states = await within(Promise.all(starts), 'eight joined callers');
    assert.deepEqual(
      states.map((state) => state.reused),
      [false, true, true, true, true, true, true, true]
    );
    assert(states.every((state) => state.nativeWatchActive && state.pollFallbackActive));
    assert.equal(joined.polls.length, 1);
    joined.stopAll();
    cases.push({ name: 'eight concurrent native starts share one generation', result: states });

    const early = harness('stop-before-initial');
    const earlyStart = early.watcher.ensureWatching(a.repo_uuid);
    early.stop(a);
    const earlyState = await within(earlyStart, 'stop before native acquisition');
    assert.equal(early.owners.length, 0);
    assert.equal(early.scans.length, 0);
    assert.equal(early.polls.length, 0);
    assert.equal(early.watcher.activeWatcherCount(), 0);
    assert.equal(earlyState.nativeWatchActive, false);
    assert.equal(earlyState.pollFallbackActive, false);
    cases.push({
      name: 'stop before deferred initialization acquires no native resources',
      result: earlyState,
    });

    const stopped = harness('stop-initial');
    const stoppedGate = stopped.holdNext(a);
    const oldStart = stopped.watcher.ensureWatching(a.repo_uuid);
    await held(stoppedGate, oldStart, 'stop initial scan');
    stopped.stop(a);
    assert.equal(stopped.owners[0].closeCalls, 1);
    stoppedGate.release.resolve(undefined);
    const retired = await within(oldStart, 'retired initial result');
    assert.equal(retired.nativeWatchActive, false);
    assert.equal(retired.pollFallbackActive, false);
    assert.equal(stopped.polls.length, 0);
    assert.equal(stopped.watcher.activeWatcherCount(), 0);
    cases.push({ name: 'stop during native initialization prevents late timer', result: retired });

    for (const order of ['old-first', 'new-first']) {
      const replacement = harness(`replacement-${order}`);
      const oldGate = replacement.holdNext(a);
      const old = replacement.watcher.ensureWatching(a.repo_uuid);
      await held(oldGate, old, 'old generation scanned');
      replacement.stop(a);
      const newGate = replacement.holdNext(a);
      const current = replacement.watcher.ensureWatching(a.repo_uuid);
      await held(newGate, current, 'replacement generation scanned');
      if (order === 'old-first') {
        oldGate.release.resolve(undefined);
        await within(old, 'old resolves first');
        newGate.release.resolve(undefined);
      } else {
        newGate.release.resolve(undefined);
        await within(current, 'new resolves first');
        oldGate.release.resolve(undefined);
      }
      await within(Promise.all([old, current]), 'both replacement starts');
      assert.equal(replacement.watcher.activeWatcherCount(), 1);
      assert.equal(replacement.polls.length, 1);
      assert.equal(replacement.owners[0].closeCalls, 1);
      assert.equal(replacement.owners[1].closeCalls, 0);
      await edit(a, order);
      await until(
        () => replacement.changes.some((event) => event.reason === 'fs_event'),
        'replacement detects real native edit'
      );
      assert(replacement.changes.every((event) => event.workspaceUuid === a.repo_uuid));
      replacement.stopAll();
      cases.push({
        name: `replacement ${order} detects a saved native edit`,
        result: replacement.changes,
      });
    }

    const callbacks = harness('retired-callbacks');
    await callbacks.watcher.ensureWatching(a.repo_uuid);
    const oldOwner = callbacks.owners[0];
    const oldPoll = callbacks.polls[0];
    callbacks.stop(a);
    await callbacks.watcher.ensureWatching(a.repo_uuid);
    const scansBefore = callbacks.scans.length;
    oldOwner.callback({ eventType: 'change', filename: 'notes.txt' });
    oldPoll.callback();
    await microtasks();
    assert.equal(callbacks.scans.length, scansBefore);
    assert.equal(callbacks.changes.length, 0);
    callbacks.stopAll();
    cases.push({
      name: 'retired native and timer callbacks cannot target replacement',
      result: scansBefore,
    });

    const independent = harness('independent-roots');
    const heldA = independent.holdNext(a);
    const pendingA = independent.watcher.ensureWatching(a.repo_uuid);
    await held(heldA, pendingA, 'A initial scan held');
    const readyB = await within(
      independent.watcher.ensureWatching(b.repo_uuid),
      'B ready independently'
    );
    assert.equal(readyB.nativeWatchActive, true);
    assert.equal(independent.polls.length, 1);
    assert.equal(independent.polls[0].owner.workspace.repo_uuid, b.repo_uuid);
    await edit(b, 'B while A held');
    await until(
      () =>
        independent.changes.some(
          (event) => event.workspaceUuid === b.repo_uuid && event.reason === 'fs_event'
        ),
      'B native edit independent of A'
    );
    independent.stop(a);
    heldA.release.resolve(undefined);
    assert.equal((await within(pendingA, 'A retired after B edit')).pollFallbackActive, false);
    independent.stopAll();
    cases.push({
      name: 'B initializes and detects a real edit while A is held',
      result: independent.changes,
    });

    const fallback = harness('native-fallback', 100);
    fallback.failNextNative = true;
    fallback.failNextInitialFingerprint = true;
    const fallbackState = await fallback.watcher.ensureWatching(a.repo_uuid);
    assert.equal(fallbackState.nativeWatchActive, false);
    assert.equal(fallbackState.pollFallbackActive, true);
    await until(
      () => fallback.scans.filter((scan) => !scan.failed).length >= 1,
      'real fallback timer seeds fingerprint'
    );
    await edit(a, 'fallback polling');
    await until(
      () => fallback.changes.some((event) => event.reason === 'poll_changed'),
      'real timer detects saved edit'
    );
    assert(fallback.polls[0].ticks >= 2);
    fallback.stopAll();
    cases.push({
      name: 'one real polling fallback survives controlled native/initial-scan refusals',
      result: fallbackState,
    });

    const publicOwner = harness('public-drain');
    const publicGate = publicOwner.holdNext(a);
    const publicRuntime = makeRuntime(publicOwner);
    const publicStart = publicRuntime.ensureWatchingWorkspace(a.repo_uuid);
    await held(publicGate, publicStart, 'public watcher held');
    let idleDone = false;
    let stopDone = false;
    const idle = publicRuntime.waitForIdle(a.repo_uuid).then(() => {
      idleDone = true;
    });
    const stop = publicRuntime.stop().then(() => {
      stopDone = true;
    });
    await microtasks();
    assert.equal(idleDone, false);
    assert.equal(stopDone, false);
    assert.equal(publicOwner.owners[0].closeCalls, 1);
    publicGate.release.resolve(undefined);
    await within(Promise.all([publicStart, idle, stop]), 'public idle and stop drain');
    cases.push({
      name: 'public initialization stays owned by idle and stop',
      result: { idleDone, stopDone },
    });

    await bind();
    const actionOwner = harness('startup-manual-disable');
    const actionGate = actionOwner.holdNext(a);
    const actionRuntime = makeRuntime(actionOwner);
    const startup = actionRuntime.start();
    await held(actionGate, startup, 'startup watcher held');
    const actionDeps = { runtime: actionRuntime, getActiveSession: async () => session };
    let manualDone = false;
    let disableDone = false;
    const manual = forceWorkspaceSync(db, a.repo_uuid, actionDeps).then((result) => {
      manualDone = true;
      return result;
    });
    await microtasks();
    const disabling = setWorkspaceSyncEnabled(db, a.repo_uuid, false, actionDeps).then((result) => {
      disableDone = true;
      return result;
    });
    await microtasks();
    assert.equal(manualDone, false);
    assert.equal(disableDone, false);
    assert.equal(actionOwner.owners.length, 1);
    assert.equal(actionOwner.owners[0].closeCalls, 1);
    actionGate.release.resolve(undefined);
    const [startupResult, manualResult, disabled] = await within(
      Promise.all([startup, manual, disabling]),
      'startup manual sync and disable'
    );
    assert.equal(manualResult.ok, true);
    assert.equal(disabled.ok, true);
    assert.equal(actionOwner.watcher.activeWatcherCount(), 0);
    const binding = db
      .prepare('SELECT enabled FROM workspace_sync_bindings WHERE workspace_uuid = ?')
      .get(a.repo_uuid) as { enabled: number };
    assert.equal(binding.enabled, 0);
    await actionRuntime.stop();
    cases.push({
      name: 'startup manual Sync and disable drain one retired generation',
      result: { startupResult, manualResult, disabled },
    });

    await bind();
    const handoffOwner = harness('upload-idle-handoff');
    const watcherGate = handoffOwner.holdNext(a);
    const headGate = barrier();
    extraGates.push(headGate);
    let headHeld = false;
    let uploadRequests = 0;
    const handoffRuntime = makeRuntime(handoffOwner, {
      getActiveAccountId: () => accountId,
      getCurrentLocalHeadSha: async (workspace) => {
        const head = await resolveHeadCommit(workspace.repoPath);
        if (!headHeld) {
          headHeld = true;
          headGate.reached.resolve(undefined);
          await headGate.release.promise;
        }
        return head;
      },
      client: {
        readStoragePolicy,
        createVersion: async () => {
          uploadRequests += 1;
          throw Object.assign(
            new Error('P16 synthetic upload refusal; no cloud request was sent'),
            { code: 'VALIDATION', retryable: false }
          );
        },
      },
    });
    const flush = handoffRuntime.flushWorkspace(a.repo_uuid, { force: true });
    await held(headGate, flush, 'real product HEAD read held during owned flush');
    let handoffIdleDone = false;
    const handoffIdle = handoffRuntime.waitForIdle(a.repo_uuid).then(() => {
      handoffIdleDone = true;
    });
    const handoffStart = handoffRuntime.ensureWatchingWorkspace(a.repo_uuid);
    await held(watcherGate, handoffStart, 'watcher admitted during active upload drain');
    headGate.release.resolve(undefined);
    const flushResult = await within(flush, 'synthetically refused native snapshot upload');
    await microtasks();
    assert.equal(
      handoffIdleDone,
      false,
      'Upload drain must not lose newly admitted watcher ownership'
    );
    assert.equal(flushResult.status, 'failed');
    assert.equal(uploadRequests, 1);
    assert(policyRequests.some((request) => request.workspaceUuid === a.repo_uuid));
    watcherGate.release.resolve(undefined);
    await within(Promise.all([handoffStart, handoffIdle]), 'combined idle handoff drains watcher');
    await handoffRuntime.stop();
    cases.push({
      name: 'actual upload drain rechecks newly admitted watcher ownership',
      result: { flushResult, uploadRequests },
    });

    const remoteIds = new Map<string, string>();
    for (const workspace of workspaces) {
      const binding = await ensureWorkspaceSyncBinding(db, {
        workspaceUuid: workspace.repo_uuid,
        ownerAccountId: accountId,
        ownerOrgId: null,
        nowMs: Date.now(),
        claimClient: {
          claimWorkspace: async (request) => ({
            remoteWorkspaceId: randomUUID(),
            clientWorkspaceId: request.clientWorkspaceId,
            claimedByAccountId: accountId,
            owner: { kind: 'personal', accountId },
          }),
        },
      });
      assert(binding.remoteWorkspaceId);
      policyBindings.set(binding.remoteWorkspaceId, binding);
      remoteIds.set(workspace.repo_uuid, binding.remoteWorkspaceId);
    }
    const defaultRequests: string[] = [];
    const defaultRequestEvidence: Array<{
      remoteWorkspaceId: string;
      idempotencyKey: string;
    }> = [];
    let uploadSchedules = 0;
    const pendingUploadDebounces = new Set<ReturnType<typeof setTimeout>>();
    const defaultRuntime = makeRuntime(undefined, {
      getActiveAccountId: () => accountId,
      setDebounceTimer: (callback, ms) => {
        uploadSchedules += 1;
        const timer = setTimeout(() => {
          pendingUploadDebounces.delete(timer);
          return callback();
        }, ms);
        pendingUploadDebounces.add(timer);
        return timer;
      },
      clearDebounceTimer: (handle) => {
        pendingUploadDebounces.delete(handle as ReturnType<typeof setTimeout>);
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      },
      client: {
        readStoragePolicy,
        createVersion: async (request) => {
          defaultRequests.push(request.remoteWorkspaceId);
          defaultRequestEvidence.push({
            remoteWorkspaceId: request.remoteWorkspaceId,
            idempotencyKey: request.idempotencyKey,
          });
          throw Object.assign(
            new Error('P16 default-route synthetic upload refusal; no network request'),
            { code: 'VALIDATION', retryable: false }
          );
        },
      },
    });
    const defaultStartup = await within(
      defaultRuntime.start(),
      'default production watcher startup'
    );
    assert.equal(defaultStartup.watched, 2);
    const queueRows = () =>
      db
        .prepare(
          'SELECT id, workspace_id, status, error_code, idempotency_key FROM workspace_sync_queue WHERE workspace_id IN (?, ?) ORDER BY id'
        )
        .all(a.id, b.id) as Array<{
        id: string;
        workspace_id: number;
        status: string;
        error_code: string | null;
        idempotency_key: string | null;
      }>;
    const observeDefaultSavedEdit = async (workspace: Workspace, label: string) => {
      await until(() => pendingUploadDebounces.size === 0, `${label} pre-edit debounce drain`);
      await defaultRuntime.waitForIdle();
      assert.equal(pendingUploadDebounces.size, 0);
      const remoteWorkspaceId = remoteIds.get(workspace.repo_uuid);
      assert(remoteWorkspaceId);
      const before = {
        requestCount: defaultRequests.filter((id) => id === remoteWorkspaceId).length,
        requestOffset: defaultRequestEvidence.length,
        queue: queueRows().filter((row) => row.workspace_id === workspace.id),
      };
      const baselineIds = new Set(before.queue.map((row) => row.id));
      const freshRequests = () =>
        defaultRequestEvidence
          .slice(before.requestOffset)
          .filter((request) => request.remoteWorkspaceId === remoteWorkspaceId);
      const matchingTerminalRows = () =>
        queueRows().filter(
          (row) =>
            row.workspace_id === workspace.id &&
            !baselineIds.has(row.id) &&
            row.status === 'failed' &&
            row.error_code === 'VALIDATION' &&
            freshRequests().some((request) => request.idempotencyKey === row.idempotency_key)
        );
      await edit(workspace, label);
      await until(
        () => freshRequests().length > 0 && matchingTerminalRows().length > 0,
        `${label} fresh request and new matching terminal VALIDATION row`
      );
      await until(() => pendingUploadDebounces.size === 0, `${label} upload debounce drained`);
      await defaultRuntime.waitForIdle();
      assert.equal(pendingUploadDebounces.size, 0);
      assert(defaultRequests.filter((id) => id === remoteWorkspaceId).length > before.requestCount);
      const requests = freshRequests();
      const generated = queueRows().filter(
        (row) => row.workspace_id === workspace.id && !baselineIds.has(row.id)
      );
      const terminalRows = matchingTerminalRows();
      assert(requests.length > 0);
      assert(terminalRows.length > 0);
      const path = join(workspace.path, 'notes.txt');
      assert.equal(await readFile(path, 'utf8'), expectedNotes.get(path));
      return {
        workspaceId: workspace.id,
        workspaceUuid: workspace.repo_uuid,
        remoteWorkspaceId,
        before,
        requests,
        generated,
        terminalRows,
      };
    };
    const defaultEditObservations = [
      await observeDefaultSavedEdit(a, 'default production startup watcher'),
    ];
    const fingerprintBeforeOperational = await computeWorkspaceTreeFingerprint(a.path);
    const operationalPath = join(a.path, '.waypoint', 'lims', 'log');
    await mkdir(operationalPath, { recursive: true });
    await appendFile(
      join(operationalPath, 'p16.jsonl'),
      '{"event":"synthetic local Registry bookkeeping"}\n'
    );
    assert.equal(await computeWorkspaceTreeFingerprint(a.path), fingerprintBeforeOperational);
    const beforeQuiet = {
      schedules: uploadSchedules,
      requests: defaultRequests.length,
      queue: queueRows(),
    };
    await new Promise<void>((resolve) => setTimeout(resolve, 6_000));
    assert.equal(uploadSchedules, beforeQuiet.schedules);
    assert.equal(defaultRequests.length, beforeQuiet.requests);
    assert.deepEqual(queueRows(), beforeQuiet.queue);
    defaultEditObservations.push(
      await observeDefaultSavedEdit(b, 'default independent B startup watcher')
    );
    await defaultRuntime.stop();
    await defaultRuntime.waitForIdle();
    const afterStop = {
      schedules: uploadSchedules,
      requests: defaultRequests.length,
      queue: queueRows(),
    };
    await edit(a, 'post-stop local edit');
    await new Promise<void>((resolve) => setTimeout(resolve, 6_000));
    assert.equal(uploadSchedules, afterStop.schedules);
    assert.equal(defaultRequests.length, afterStop.requests);
    assert.deepEqual(queueRows(), afterStop.queue);
    assert.equal(await defaultRuntime.ensureWatchingWorkspace(a.repo_uuid), undefined);
    for (const workspace of workspaces)
      assert(policyRequests.some((request) => request.workspaceUuid === workspace.repo_uuid));
    cases.push({
      name: 'default runtime startup detects real saved edits through its normal upload queue',
      result: {
        startup: defaultStartup,
        generated: defaultEditObservations.flatMap((observation) => observation.generated),
        defaultEditObservations,
        uploadSchedules,
        defaultRequests,
        defaultRequestEvidence,
        operationalQuietObservationMs: 6_000,
        postStopQuietObservationMs: 6_000,
        exactDefaultPrivateHandleCountsClaimed: false,
      },
    });
    for (const path of notes) assert.equal(await readFile(path, 'utf8'), expectedNotes.get(path));
  } catch (error) {
    failure = error;
  } finally {
    for (const owner of harnesses) for (const gate of owner.gates) gate.release.resolve(undefined);
    for (const gate of extraGates) gate.release.resolve(undefined);
    for (const runtime of runtimes) {
      try {
        await within(runtime.stop(), 'runtime cleanup');
      } catch (error) {
        cleanupErrors.push(String(error));
      }
    }
    for (const owner of harnesses) {
      try {
        owner.stopAll();
      } catch (error) {
        cleanupErrors.push(String(error));
      }
      try {
        await within(owner.settleWalks(), 'owned full-tree scans finish');
      } catch (error) {
        cleanupErrors.push(String(error));
      }
      for (const resource of owner.owners)
        if (resource.native) {
          try {
            if (resource.closeCalls !== 1 && !resource.closeObserved) {
              resource.emergencyClose = true;
              resource.native.close();
            }
            await within(resource.closed.promise, 'native close event');
            assert.equal(resource.closeCalls, 1);
            assert.equal(resource.closeObserved, true);
          } catch (error) {
            cleanupErrors.push(String(error));
          }
        }
      for (const timer of owner.polls) {
        if (timer.clearCalls !== 1) {
          cleanupErrors.push(`Poll clear count ${timer.owner.id}: ${timer.clearCalls}`);
          timer.emergencyClear = true;
          clearInterval(timer.handle);
        }
      }
      if (owner.watcher.activeWatcherCount() !== 0)
        cleanupErrors.push(`Active owner remains: ${owner.label}`);
    }
    for (const timer of runtimePolls) {
      if (timer.clears !== 1) {
        cleanupErrors.push(`Runtime poll clear count: ${timer.clears}`);
        timer.emergencyClear = true;
        clearInterval(timer.handle);
      }
    }
    const receipt = {
      source: input.source,
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
      node: process.versions.node,
      pid: process.pid,
      databasePath: input.databasePath,
      protectedGit: {
        executable: STERILE_GIT_READ_RUNTIME.executable,
        sha256: createHash('sha256')
          .update(await readFile(STERILE_GIT_READ_RUNTIME.executable))
          .digest('hex'),
      },
      workspaces,
      cases,
      policyRequests,
      harnesses: harnesses.map((owner) => owner.receipt()),
      runtimePolls: runtimePolls.map(({ clears, emergencyClear }) => ({ clears, emergencyClear })),
      cleanupErrors,
      error:
        failure instanceof Error
          ? { message: failure.message, stack: failure.stack }
          : failure
            ? String(failure)
            : null,
      cloudAccepted: false,
      scanCoalescingQualified: false,
    };
    await mkdir(input.outputDir, { recursive: true });
    await writeFile(
      join(input.outputDir, 'native-watcher-receipt.json'),
      JSON.stringify(receipt, null, 2)
    );
  }
  if (failure) throw failure;
  assert.deepEqual(cleanupErrors, []);
  return {
    cases: cases.map(({ name }) => name),
    resourceCounts: harnesses.map((owner) => owner.receipt()),
    scanCoalescingQualified: false,
    cloudAccepted: false,
  };
}
