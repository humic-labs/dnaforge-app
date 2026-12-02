import {
  mergeWorkspaceSessionFiles,
  type WorkspaceSessionAdapter,
  type WorkspaceSessionIndex,
  type WorkspaceSessionSnapshot,
  type WorkspaceSessionWorkspace,
  type WorkspaceSessionFileWrite,
} from '@waypoint/domain-services';
import { toUserMessage, userMessage } from '@waypoint/user-messages';
import { HostedWorkspaceApiError, sha256Hex } from './api';
import {
  HostedSyncStore,
  type HostedPendingOperation,
  type HostedRetryReason,
  type HostedSyncRecord,
} from './sync-store';
import {
  reconcileWorkspaceSessionSnapshots,
  type WorkspaceSessionReconcileInput,
} from './sync-reconcile';

export type HostedSyncPhase = 'saved-locally' | 'pending' | 'accepted' | 'conflict' | 'blocked';
export interface HostedSyncStatus {
  readonly workspaceId: string;
  readonly state: HostedSyncPhase;
  readonly remoteAvailability: 'available' | HostedRetryReason;
  readonly pendingCount: number;
  readonly message: string;
  readonly recovery?: HostedPendingOperation['recovery'];
  readonly unbackedCount: number;
}

interface SyncRuntimeOptions {
  readonly store?: HostedSyncStore;
  readonly lock?: <T>(name: string, operation: () => Promise<T>) => Promise<T>;
  readonly retryDelayMs?: number;
  readonly canApplyRemote?: () => boolean;
  readonly prepareWrites?: (input: {
    workspaceId: string;
    snapshot: WorkspaceSessionSnapshot;
    writes: readonly WorkspaceSessionFileWrite[];
    removePaths?: readonly string[];
    expectedAccountId: string;
  }) => Promise<void>;
}

const MAX_ACKNOWLEDGEMENTS = 32;
const MAX_SUPERSESSIONS = 64;
const MAX_REBASED_OPERATION_IDS = 64;

interface WorkspaceSyncActor {
  readonly key: string;
  readonly accountId: string;
  readonly workspaceId: string;
  tail: Promise<void>;
  activeDrain: Promise<void> | null;
  drainRequested: boolean;
  disposed: boolean;
}

export function projectHostedWorkingSnapshot(record: HostedSyncRecord): WorkspaceSessionSnapshot {
  let files = [...record.accepted.files];
  for (const operation of record.operations) {
    files = mergeWorkspaceSessionFiles(
      files,
      operation.writes.map((write) => ({
        ...write,
        contentRevision: `sha256:${write.contentSha256}`,
        sizeBytes: write.bytes.byteLength,
      })),
      { removePaths: operation.removePaths }
    );
  }
  const localRevisionId = record.operations[record.operations.length - 1]?.id;
  return { ...record.accepted, files, ...(localRevisionId ? { localRevisionId } : {}) };
}

function actorKey(owner: string, workspaceId: string): string {
  return JSON.stringify([owner, workspaceId]);
}

function preparedWritePrefix(owner: string, workspaceId: string): string {
  return `${JSON.stringify([owner, workspaceId])}:`;
}

function pruneRecordMap<T>(
  map: Readonly<Record<string, T>> | undefined,
  maxEntries: number,
  protectedKeys: ReadonlySet<string>
): Readonly<Record<string, T>> | undefined {
  if (!map) return undefined;
  const entries = Object.entries(map);
  if (entries.length <= maxEntries) return map;
  const kept = new Map<string, T>();
  for (const [key, value] of entries) {
    if (protectedKeys.has(key)) kept.set(key, value);
  }
  const remainingSlots = Math.max(0, maxEntries - kept.size);
  if (remainingSlots > 0) {
    const unpinned = entries.filter(([key]) => !kept.has(key));
    for (const [key, value] of unpinned.slice(-remainingSlots)) {
      kept.set(key, value);
    }
  }
  const ordered: Record<string, T> = {};
  for (const [key] of entries) {
    if (kept.has(key)) ordered[key] = kept.get(key)!;
  }
  return ordered;
}

function pruneSyncRecordHistory(record: HostedSyncRecord): HostedSyncRecord {
  const protectedIds = new Set<string>();
  for (const operation of record.operations) {
    let currentId = operation.base.localRevisionId;
    while (currentId && !protectedIds.has(currentId)) {
      protectedIds.add(currentId);
      currentId = record.supersessions?.[currentId];
    }
  }
  const acknowledgements = pruneRecordMap(
    record.acknowledgements,
    MAX_ACKNOWLEDGEMENTS,
    protectedIds
  );
  const supersessions = pruneRecordMap(record.supersessions, MAX_SUPERSESSIONS, protectedIds);
  const rebasedOperationIds = pruneRecordMap(
    record.rebasedOperationIds,
    MAX_REBASED_OPERATION_IDS,
    protectedIds
  );
  return {
    ...record,
    ...(acknowledgements !== undefined ? { acknowledgements } : {}),
    ...(supersessions !== undefined ? { supersessions } : {}),
    ...(rebasedOperationIds !== undefined ? { rebasedOperationIds } : {}),
  };
}

function retainedByteKeys(record: HostedSyncRecord): Set<string> {
  const retained = new Set<string>();
  const retainSnapshot = (snapshot: WorkspaceSessionSnapshot) => {
    for (const file of snapshot.files) {
      retained.add(`${file.contentRevision}\u0000${file.path}`);
    }
  };
  retainSnapshot(record.accepted);
  for (const operation of record.operations) {
    retainSnapshot(operation.base);
    for (const write of operation.writes) {
      retained.add(`sha256:${write.contentSha256}\u0000${write.path}`);
    }
  }
  for (const ack of Object.values(record.acknowledgements ?? {})) {
    retainSnapshot(ack);
  }
  return retained;
}

export function createDurableHostedRuntime(
  authority: WorkspaceSessionAdapter,
  options: SyncRuntimeOptions = {}
) {
  const store = options.store ?? new HostedSyncStore();
  const listeners = new Set<() => void>();
  const accountChangeListeners = new Set<(accountId: string | null) => void>();
  const statuses = new Map<string, HostedSyncStatus>();
  const statusSignatures = new Map<string, string>();
  const actors = new Map<string, WorkspaceSyncActor>();
  const preparedWrites = new Map<string, Promise<void>>();
  let accountId: string | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let accountEpoch = 0;
  let signOutGeneration = 0;
  let revision = 0;
  const lock =
    options.lock ??
    (<T>(name: string, operation: () => Promise<T>) => {
      if (!globalThis.navigator?.locks)
        return Promise.reject(
          new Error(
            'This browser cannot safely coordinate sync between tabs. Your changes remain saved on this device.'
          )
        );
      return navigator.locks.request(name, operation);
    });

  function emitAccountChange(nextAccountId: string | null): void {
    for (const listener of accountChangeListeners) {
      try {
        listener(nextAccountId);
      } catch {}
    }
  }

  function getOrCreateActor(owner: string, workspaceId: string): WorkspaceSyncActor {
    const key = actorKey(owner, workspaceId);
    const existing = actors.get(key);
    if (existing && !existing.disposed) return existing;
    const created: WorkspaceSyncActor = {
      key,
      accountId: owner,
      workspaceId,
      tail: Promise.resolve(),
      activeDrain: null,
      drainRequested: false,
      disposed: false,
    };
    actors.set(key, created);
    return created;
  }

  function releaseActorIfIdle(syncActor: WorkspaceSyncActor, tailRef: Promise<void>): void {
    if (
      actors.get(syncActor.key) === syncActor &&
      syncActor.tail === tailRef &&
      syncActor.activeDrain === null &&
      !syncActor.drainRequested
    ) {
      actors.delete(syncActor.key);
    }
  }

  function teardownAccountActors(targetAccountId?: string): void {
    for (const [key, syncActor] of actors) {
      if (targetAccountId === undefined || syncActor.accountId === targetAccountId) {
        syncActor.disposed = true;
        syncActor.drainRequested = false;
        actors.delete(key);
      }
    }
  }

  function runActorExclusive<T>(
    owner: string,
    workspaceId: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const syncActor = getOrCreateActor(owner, workspaceId);
    const lockName = `dnaforge-sync:${owner}:${workspaceId}`;
    const run = () => lock(lockName, operation);
    const result = syncActor.tail.then(run, run);
    const nextTail = result.then(
      () => undefined,
      () => undefined
    );
    syncActor.tail = nextTail;
    void nextTail.finally(() => releaseActorIfIdle(syncActor, nextTail));
    return result;
  }

  function notify(
    record: HostedSyncRecord,
    transient?: string,
    remoteAvailability?: HostedSyncStatus['remoteAvailability']
  ) {
    if (record.accountId !== accountId || stopped) return;
    const first = record.operations[0];
    const state: HostedSyncPhase =
      first?.state === 'conflict' || first?.state === 'blocked'
        ? first.state
        : record.operations.length === 0
          ? 'accepted'
          : transient || first?.error
            ? 'saved-locally'
            : 'pending';
    const status: HostedSyncStatus = {
      workspaceId: record.workspaceId,
      state,
      remoteAvailability: remoteAvailability ?? first?.retryReason ?? 'available',
      pendingCount: record.operations.length,
      recovery: first?.recovery,
      unbackedCount: record.operations.filter(
        (operation) => !operation.recovery || Date.parse(operation.recovery.expiresAt) <= Date.now()
      ).length,
      message:
        first?.error ??
        transient ??
        (state === 'accepted'
          ? `Synced — server accepted revision ${record.accepted.revisionNumber}.`
          : 'Saved on this device. Syncing to your account…'),
    };
    const signature = JSON.stringify([
      status,
      record.accepted.revisionId,
      record.operations[record.operations.length - 1]?.id,
    ]);
    if (statusSignatures.get(record.workspaceId) === signature) return;
    statusSignatures.set(record.workspaceId, signature);
    statuses.set(record.workspaceId, status);
    revision += 1;
    for (const listener of listeners) listener();
  }

  function actor(): string {
    if (!accountId) throw new Error('Sign in before saving a hosted project.');
    return accountId;
  }

  function mutationOwner(expectedAccountId?: string): string {
    const owner = actor();
    if (expectedAccountId !== undefined && expectedAccountId !== owner)
      throw new HostedWorkspaceApiError(
        409,
        'account_changed',
        'The signed-in account changed. Reload before changing this project.'
      );
    return owner;
  }

  function scheduleRetry() {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void flushAll();
    }, options.retryDelayMs ?? 2_000);
  }

  function prepareQueuedWrites(record: HostedSyncRecord): void {
    if (!options.prepareWrites || stopped || record.accountId !== accountId) return;
    const prefix = preparedWritePrefix(record.accountId, record.workspaceId);
    const retained = new Set(record.operations.map((operation) => prefix + operation.id));
    for (const key of preparedWrites.keys()) {
      if (key.startsWith(prefix) && !retained.has(key)) preparedWrites.delete(key);
    }
    if (record.operations[0]?.state === 'blocked' || record.operations[0]?.state === 'conflict')
      return;
    for (const operation of record.operations.slice(0, 4)) {
      const key = prefix + operation.id;
      if (preparedWrites.has(key) || operation.writes.length === 0) continue;
      const pending = Promise.resolve()
        .then(() =>
          options.prepareWrites!({
            workspaceId: record.workspaceId,
            snapshot: operation.base,
            writes: operation.writes,
            removePaths: operation.removePaths,
            expectedAccountId: record.accountId,
          })
        )
        .catch(() => {
          if (preparedWrites.get(key) === pending) preparedWrites.delete(key);
        });
      preparedWrites.set(key, pending);
    }
  }

  async function liveIndex(expectedOwner?: string): Promise<WorkspaceSessionIndex> {
    const epoch = accountEpoch;
    const index = await authority.listWorkspaces();
    if (stopped || epoch !== accountEpoch)
      throw new HostedWorkspaceApiError(
        401,
        'account_changed',
        'The sign-in session changed while this request was running.'
      );
    if (!index.principal) throw new Error('Hosted account identity is missing.');
    if (expectedOwner !== undefined && index.principal.id !== expectedOwner) {
      return index;
    }
    await store.saveIndex(index, () => !stopped && epoch === accountEpoch);
    return index;
  }

  async function refreshRecord(workspace: WorkspaceSessionWorkspace): Promise<HostedSyncRecord> {
    const owner = actor();
    const currentSignOut = signOutGeneration;
    const current = await store.load(owner, workspace.workspaceId);
    if (current && (current.operations.length || options.canApplyRemote?.() === false)) {
      notify(current);
      return current;
    }
    try {
      const index = await liveIndex(owner);
      if (index.principal?.id !== owner)
        throw new HostedWorkspaceApiError(
          409,
          'account_changed',
          'The signed-in account changed. Reload to continue with that account.'
        );
      const latestWorkspace = index.workspaces.find(
        (candidate) => candidate.workspaceId === workspace.workspaceId
      );
      if (!latestWorkspace)
        throw new HostedWorkspaceApiError(403, 'ACCESS_REVOKED', 'Project access is unavailable.');
      const snapshot = await authority.loadWorkspace(latestWorkspace);
      const record = await store.update(
        owner,
        workspace.workspaceId,
        (latest) =>
          pruneSyncRecordHistory({
            ...latest,
            accountId: owner,
            workspaceId: workspace.workspaceId,
            accepted:
              latest &&
              (latest.operations.length ||
                options.canApplyRemote?.() === false ||
                latest.accepted.revisionNumber > snapshot.revisionNumber)
                ? latest.accepted
                : snapshot,
            operations: latest?.operations ?? [],
          }),
        () => currentSignOut === signOutGeneration
      );
      notify(record);
      void store
        .pruneWorkspaceBytes(owner, workspace.workspaceId, retainedByteKeys(record))
        .catch(() => undefined);
      return record;
    } catch (error) {
      if (!isRetryable(error) || !current) throw error;
      notify(current, userMessage('service.unavailable'), retryReason(error));
      return current;
    }
  }

  async function updateOperation(
    owner: string,
    workspaceId: string,
    operationId: string,
    patch: Partial<HostedPendingOperation>,
    expectedSignOutGeneration: number
  ) {
    return store.update(
      owner,
      workspaceId,
      (record) => {
        if (!record) throw new Error('Saved sync operation is missing.');
        return {
          ...record,
          operations: record.operations.map((operation) =>
            operation.id === operationId ? { ...operation, ...patch } : operation
          ),
        };
      },
      () => expectedSignOutGeneration === signOutGeneration
    );
  }

  async function drain(
    owner: string,
    workspaceId: string,
    syncActor: WorkspaceSyncActor
  ): Promise<boolean> {
    const startSignOut = signOutGeneration;
    return runActorExclusive(owner, workspaceId, async () => {
      let automaticRebases = 0;
      while (!stopped && !syncActor.disposed && accountId === owner) {
        syncActor.drainRequested = false;
        let record = await store.load(owner, workspaceId);
        const operation = record?.operations[0];
        if (
          !record ||
          !operation ||
          operation.state === 'conflict' ||
          operation.state === 'blocked'
        )
          return true;
        try {
          const index = await liveIndex(owner);
          if (index.principal?.id !== owner)
            throw new HostedWorkspaceApiError(
              409,
              'account_changed',
              'The signed-in account changed. Sign back into the original account to sync this saved draft.'
            );
          if (!index.workspaces.some((workspace) => workspace.workspaceId === workspaceId))
            throw new HostedWorkspaceApiError(
              403,
              'ACCESS_REVOKED',
              'Project access is unavailable. This draft is still saved on this device.'
            );
          if (operation.base.localRevisionId)
            throw new Error('A preceding saved operation has not been acknowledged.');
          prepareQueuedWrites(record);
          record = await updateOperation(
            owner,
            workspaceId,
            operation.id,
            {
              state: 'sending',
              error: undefined,
              retryReason: undefined,
            },
            startSignOut
          );
          notify(record);
          if (
            authority.retainRecoveryCandidate &&
            (!operation.recovery || Date.parse(operation.recovery.expiresAt) <= Date.now())
          ) {
            const recoveryIntentId = operation.recovery
              ? crypto.randomUUID()
              : (operation.recoveryIntentId ?? operation.id);
            record = await updateOperation(
              owner,
              workspaceId,
              operation.id,
              {
                recoveryIntentId,
                recovery: undefined,
              },
              startSignOut
            );
            const recovery = await authority.retainRecoveryCandidate({
              snapshot: operation.base,
              writes: operation.writes,
              removePaths: operation.removePaths,
              operationId: recoveryIntentId,
              expectedAccountId: owner,
            });
            if (Date.parse(recovery.expiresAt) <= Date.now())
              throw new Error(
                'The recovery copy expired before this save could sync. Retry to retain a fresh copy.'
              );
            record = await updateOperation(
              owner,
              workspaceId,
              operation.id,
              { recovery },
              startSignOut
            );
            notify(record);
          }
          const accepted = await authority.commit({
            snapshot: operation.base,
            writes: operation.writes,
            removePaths: operation.removePaths,
            operationId: operation.id,
            expectedAccountId: owner,
          });
          if (startSignOut !== signOutGeneration) return false;
          for (const write of operation.writes)
            await store.saveBytes(
              owner,
              workspaceId,
              `sha256:${write.contentSha256}`,
              write.path,
              write.bytes,
              () => startSignOut === signOutGeneration
            );
          record = await store.update(
            owner,
            workspaceId,
            (latest) => {
              if (!latest || latest.operations[0]?.id !== operation.id)
                throw new Error('Sync operation ownership changed before acknowledgement.');
              return pruneSyncRecordHistory({
                ...latest,
                accepted,
                acknowledgements: { ...latest.acknowledgements, [operation.id]: accepted },
                operations: latest.operations
                  .slice(1)
                  .map((next) =>
                    next.base.localRevisionId === operation.id ? { ...next, base: accepted } : next
                  ),
              });
            },
            () => startSignOut === signOutGeneration
          );
          notify(record);
          prepareQueuedWrites(record);
          void store
            .pruneWorkspaceBytes(owner, workspaceId, retainedByteKeys(record))
            .catch(() => undefined);
        } catch (error) {
          if (stopped || startSignOut !== signOutGeneration) return false;
          if (
            error instanceof HostedWorkspaceApiError &&
            error.code === 'RECOVERY_CANDIDATE_EXPIRED'
          ) {
            record = await updateOperation(
              owner,
              workspaceId,
              operation.id,
              {
                recoveryIntentId: crypto.randomUUID(),
                recovery: undefined,
                state: 'queued',
                error: 'Saved on this device. Renewing expired recovery retention.',
              },
              startSignOut
            );
            notify(record);
            scheduleRetry();
            return false;
          }
          if (
            automaticRebases < 3 &&
            error instanceof HostedWorkspaceApiError &&
            error.code === 'SYNC_CONFLICT'
          ) {
            const review = await inspectConflict(workspaceId, true).catch(() => null);
            if (review?.result.kind === 'merged') {
              const replaced = await replaceReviewedQueue(review, startSignOut)
                .then(() => true)
                .catch(() => false);
              if (replaced) {
                automaticRebases += 1;
                continue;
              }
            }
          }
          const state =
            error instanceof HostedWorkspaceApiError && error.code === 'SYNC_CONFLICT'
              ? 'conflict'
              : isRetryable(error)
                ? 'queued'
                : 'blocked';
          const message =
            state === 'conflict'
              ? 'This project changed elsewhere. Your draft is saved on this device; review both versions before syncing.'
              : state === 'queued'
                ? userMessage('service.unavailable')
                : errorMessage(error);
          record = await updateOperation(
            owner,
            workspaceId,
            operation.id,
            {
              state,
              error: message,
              retryReason: state === 'queued' ? retryReason(error) : undefined,
            },
            startSignOut
          );
          notify(record);
          if (state === 'queued') scheduleRetry();
          return false;
        }
      }
      return false;
    });
  }

  function flush(workspaceId: string, scheduleFollowUp = false): Promise<void> {
    if (!accountId || stopped) return Promise.resolve();
    const owner = accountId;
    const syncActor = getOrCreateActor(owner, workspaceId);
    if (syncActor.activeDrain) {
      if (scheduleFollowUp) syncActor.drainRequested = true;
      return syncActor.activeDrain;
    }
    syncActor.drainRequested = true;
    const runPass = async (): Promise<void> => {
      while (syncActor.drainRequested && !syncActor.disposed && !stopped && accountId === owner) {
        try {
          const completedCleanly = await drain(owner, workspaceId, syncActor);
          if (!completedCleanly) {
            syncActor.drainRequested = false;
            return;
          }
        } catch (error) {
          syncActor.drainRequested = false;
          if (stopped || syncActor.disposed || accountId !== owner) return;
          const record = await store.load(owner, workspaceId).catch(() => undefined);
          if (record) notify(record, errorMessage(error), retryReason(error));
          scheduleRetry();
          return;
        }
      }
    };
    const pending = runPass().finally(() => {
      if (syncActor.activeDrain === pending) syncActor.activeDrain = null;
      releaseActorIfIdle(syncActor, syncActor.tail);
    });
    syncActor.activeDrain = pending;
    return pending;
  }

  async function flushAll(): Promise<void> {
    if (!accountId || stopped) return;
    try {
      const records = await store.listPending(accountId);
      await Promise.all(records.map((record) => flush(record.workspaceId)));
    } catch {
      scheduleRetry();
    }
  }

  async function adoptAcceptedSnapshot(
    snapshot: WorkspaceSessionSnapshot,
    expectedAccountId?: string
  ): Promise<WorkspaceSessionSnapshot> {
    const owner = mutationOwner(expectedAccountId);
    const startSignOut = signOutGeneration;
    const updated = await store.update(
      owner,
      snapshot.workspaceId,
      (current) =>
        pruneSyncRecordHistory({
          ...current,
          accountId: owner,
          workspaceId: snapshot.workspaceId,
          accepted:
            current && current.accepted.revisionNumber > snapshot.revisionNumber
              ? current.accepted
              : snapshot,
          operations: current?.operations ?? [],
        }),
      () => startSignOut === signOutGeneration
    );
    notify(updated);
    void store
      .pruneWorkspaceBytes(owner, snapshot.workspaceId, retainedByteKeys(updated))
      .catch(() => undefined);
    return projectHostedWorkingSnapshot(updated);
  }

  const runtime: WorkspaceSessionAdapter = {
    ...authority,
    async listWorkspaces() {
      const startEpoch = accountEpoch;
      stopped = false;
      let index: WorkspaceSessionIndex;
      let fromCache = false;
      try {
        index = await authority.listWorkspaces();
        if (stopped || startEpoch !== accountEpoch) {
          throw new HostedWorkspaceApiError(
            401,
            'account_changed',
            'The sign-in session changed while this request was running.'
          );
        }
        if (!index.principal) throw new Error('Hosted account identity is missing.');
      } catch (error) {
        if (startEpoch !== accountEpoch || stopped) throw error;
        if (!isRetryable(error)) {
          const previousAccountId = accountId;
          accountEpoch += 1;
          if (previousAccountId) teardownAccountActors(previousAccountId);
          accountId = null;
          statuses.clear();
          statusSignatures.clear();
          preparedWrites.clear();
          await store.clearIndex();
          if (previousAccountId !== null) emitAccountChange(null);
          throw error;
        }
        const cached = await store.loadIndex();
        if (startEpoch !== accountEpoch || stopped) {
          throw new HostedWorkspaceApiError(401, 'account_changed', 'The sign-in session changed.');
        }
        if (!cached?.principal) throw error;
        index = cached;
        fromCache = true;
      }
      if (startEpoch !== accountEpoch || stopped)
        throw new HostedWorkspaceApiError(401, 'account_changed', 'The sign-in session changed.');
      const nextAccountId = index.principal!.id;
      const switchedAccount = accountId !== null && accountId !== nextAccountId;
      const previousAccountId = accountId;
      if (switchedAccount) {
        accountEpoch += 1;
        teardownAccountActors(previousAccountId!);
        statuses.clear();
        statusSignatures.clear();
        preparedWrites.clear();
      }
      const persistEpoch = accountEpoch;
      if (!fromCache) {
        await store.saveIndex(index, () => !stopped && persistEpoch === accountEpoch);
      }
      if (persistEpoch !== accountEpoch || stopped)
        throw new HostedWorkspaceApiError(401, 'account_changed', 'The sign-in session changed.');
      accountId = nextAccountId;
      stopped = false;
      if (switchedAccount) emitAccountChange(nextAccountId);
      scheduleRetry();
      return index;
    },
    async loadWorkspace(workspace) {
      return projectHostedWorkingSnapshot(await refreshRecord(workspace));
    },
    async createWorkspace(displayName, expectedAccountId) {
      const owner = mutationOwner(expectedAccountId);
      const index = await liveIndex(owner);
      if (index.principal?.id !== owner)
        throw new HostedWorkspaceApiError(409, 'account_changed', 'The signed-in account changed.');
      return authority.createWorkspace(displayName, owner);
    },
    async readFile({ snapshot, file }) {
      const owner = actor();
      const startSignOut = signOutGeneration;
      const record = await store.load(owner, snapshot.workspaceId);
      for (const operation of [...(record?.operations ?? [])].reverse()) {
        const write = operation.writes.find(
          (candidate) =>
            candidate.path === file.path &&
            `sha256:${candidate.contentSha256}` === file.contentRevision
        );
        if (write) return write.bytes.slice();
      }
      const cached = await store.readBytes(
        owner,
        snapshot.workspaceId,
        file.contentRevision,
        file.path
      );
      if (cached) return cached;
      const bytes = await authority.readFile({ snapshot, file });
      if (!stopped && startSignOut === signOutGeneration && accountId === owner) {
        await store
          .saveBytes(
            owner,
            snapshot.workspaceId,
            file.contentRevision,
            file.path,
            bytes,
            () => !stopped && startSignOut === signOutGeneration && accountId === owner
          )
          .catch(() => undefined);
      }
      return bytes;
    },
    async commit({
      snapshot,
      writes,
      removePaths = [],
      expectedAccountId,
      publicationCondition,
      onProgress,
    }) {
      const owner = mutationOwner(expectedAccountId);
      const startSignOut = signOutGeneration;
      const immutableWrites = await Promise.all(
        writes.map(async (write) => {
          const bytes = write.bytes.slice();
          const existingId = snapshot.files.find((file) => file.path === write.path)?.resourceId;
          const resourceId =
            write.resourceId === null
              ? crypto.randomUUID()
              : (write.resourceId ?? existingId ?? crypto.randomUUID());
          return { ...write, resourceId, bytes, contentSha256: await sha256Hex(bytes) };
        })
      );
      if (publicationCondition) {
        return runActorExclusive(owner, snapshot.workspaceId, async () => {
          mutationOwner(owner);
          const record = await store.load(owner, snapshot.workspaceId);
          if (record?.operations.length || snapshot.localRevisionId) {
            throw new Error(
              'Sync your saved edits before attaching this result. The job result is retained.'
            );
          }
          if (
            publicationCondition.baseRevisionId !== snapshot.revisionId ||
            record?.accepted.revisionId !== snapshot.revisionId
          ) {
            throw new HostedWorkspaceApiError(
              409,
              'SYNC_CONFLICT',
              'The project changed before result attachment. The job result is retained.'
            );
          }
          const index = await liveIndex(owner);
          if (index.principal?.id !== owner) {
            throw new HostedWorkspaceApiError(
              409,
              'account_changed',
              'The signed-in account changed.'
            );
          }
          if (
            !index.workspaces.some((workspace) => workspace.workspaceId === snapshot.workspaceId)
          ) {
            throw new HostedWorkspaceApiError(
              403,
              'ACCESS_REVOKED',
              'Project access is unavailable.'
            );
          }
          const accepted = await authority.commit({
            snapshot,
            writes: immutableWrites,
            removePaths,
            onProgress,
            expectedAccountId: owner,
            publicationCondition,
            operationId: `result:${(await sha256Hex(new TextEncoder().encode(JSON.stringify(publicationCondition)))).slice(0, 32)}`,
          });
          for (const write of immutableWrites) {
            const file = accepted.files.find((candidate) => candidate.path === write.path);
            if (file)
              await store.saveBytes(
                owner,
                snapshot.workspaceId,
                file.contentRevision,
                file.path,
                write.bytes,
                () => startSignOut === signOutGeneration
              );
          }
          const updated = await store.update(
            owner,
            snapshot.workspaceId,
            (current) =>
              pruneSyncRecordHistory({
                ...current,
                accountId: owner,
                workspaceId: snapshot.workspaceId,
                accepted,
                operations: current?.operations ?? [],
              }),
            () => startSignOut === signOutGeneration
          );
          notify(updated);
          mutationOwner(owner);
          void store
            .pruneWorkspaceBytes(owner, snapshot.workspaceId, retainedByteKeys(updated))
            .catch(() => undefined);
          return projectHostedWorkingSnapshot(updated);
        });
      }
      const operation: HostedPendingOperation = {
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
        base: structuredClone(snapshot),
        writes: immutableWrites,
        removePaths: [...removePaths],
        state: 'queued',
      };
      const record = await store.update(
        owner,
        snapshot.workspaceId,
        (current) => {
          const queued = { ...operation, base: acknowledgedBase(current, operation.base) };
          const updated = pruneSyncRecordHistory({
            ...current,
            accountId: owner,
            workspaceId: snapshot.workspaceId,
            accepted: current?.accepted ?? snapshot,
            operations: [...(current?.operations ?? []), queued],
          });
          projectHostedWorkingSnapshot(updated);
          return updated;
        },
        () => startSignOut === signOutGeneration
      );
      notify(record);
      prepareQueuedWrites(record);
      scheduleRetry();
      void flush(snapshot.workspaceId, true);
      return projectHostedWorkingSnapshot(record);
    },
    async restoreRevision(input) {
      const owner = mutationOwner(input.expectedAccountId);
      const startSignOut = signOutGeneration;
      return runActorExclusive(owner, input.workspace.workspaceId, async () => {
        const record = await store.load(owner, input.workspace.workspaceId);
        if (record?.operations.length)
          throw new Error('Sync or resolve your saved local changes before restoring history.');
        if (!authority.restoreRevision) throw new Error('Revision restore is unavailable.');
        const index = await liveIndex(owner);
        if (index.principal?.id !== owner)
          throw new HostedWorkspaceApiError(
            409,
            'account_changed',
            'The signed-in account changed.'
          );
        const accepted = await authority.restoreRevision({ ...input, expectedAccountId: owner });
        const updated = await store.update(
          owner,
          input.workspace.workspaceId,
          (current) =>
            pruneSyncRecordHistory({
              ...current,
              accountId: owner,
              workspaceId: input.workspace.workspaceId,
              accepted,
              operations: current?.operations ?? [],
            }),
          () => startSignOut === signOutGeneration
        );
        notify(updated);
        void store
          .pruneWorkspaceBytes(owner, input.workspace.workspaceId, retainedByteKeys(updated))
          .catch(() => undefined);
        return projectHostedWorkingSnapshot(updated);
      });
    },
  };

  async function inspectConflict(
    workspaceId: string,
    wholeQueue = true,
    choices?: WorkspaceSessionReconcileInput['choices']
  ) {
    const owner = actor();
    const record = await store.load(owner, workspaceId);
    if (!record?.operations.length) throw new Error('No pending draft is available.');
    const index = await liveIndex(owner);
    if (index.principal?.id !== owner)
      throw new HostedWorkspaceApiError(
        409,
        'account_changed',
        'Sign back into the original account to review this draft.'
      );
    const workspace = index.workspaces.find((candidate) => candidate.workspaceId === workspaceId);
    if (!workspace)
      throw new HostedWorkspaceApiError(403, 'ACCESS_REVOKED', 'Project access is unavailable.');
    const remote = await authority.loadWorkspace(workspace);
    const operations = wholeQueue ? record.operations : record.operations.slice(0, 1);
    const base = operations[0].base;
    const local = projectHostedWorkingSnapshot({ ...record, accepted: base, operations });
    const result = await reconcileWorkspaceSessionSnapshots({
      base,
      local,
      remote,
      choices,
      readBytes: (snapshot, file) => runtime.readFile({ snapshot, file }),
    });
    return {
      accountId: owner,
      workspaceId,
      wholeQueue,
      operationIds: operations.map((operation) => operation.id),
      base,
      local,
      remote,
      result,
    };
  }

  async function replaceReviewedQueue(
    review: Awaited<ReturnType<typeof inspectConflict>>,
    expectedSignOutGeneration = signOutGeneration
  ) {
    if (review.result.kind !== 'merged') throw new Error('Review still has unresolved conflicts.');
    const writes = await Promise.all(
      review.result.writes.map(async (write) => ({
        ...write,
        bytes: write.bytes.slice(),
        contentSha256: await sha256Hex(write.bytes),
      }))
    );
    const replacement: HostedPendingOperation = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      base: review.remote,
      writes,
      removePaths: [...review.result.removePaths],
      state: 'queued',
    };
    const replacedWrites: HostedPendingOperation['writes'][number][] = [];
    const record = await store.update(
      review.accountId,
      review.workspaceId,
      (current) => {
        if (
          !current ||
          (review.wholeQueue && current.operations.length !== review.operationIds.length) ||
          review.operationIds.some((id, index) => current.operations[index]?.id !== id)
        )
          throw new Error('Saved changes changed during review. Review the current draft again.');
        for (const operation of current.operations.slice(0, review.operationIds.length)) {
          replacedWrites.push(...operation.writes);
        }
        const rebasedOperationIds = { ...current.rebasedOperationIds };
        for (const id of review.operationIds) rebasedOperationIds[id] = true;
        const remaining = current.operations.slice(review.operationIds.length).map((operation) => {
          if (!review.operationIds.includes(operation.base.localRevisionId ?? '')) return operation;
          const { localRevisionId: _rebased, ...originalBase } = operation.base;
          return { ...operation, base: originalBase };
        });
        if (replacement.writes.length === 0 && replacement.removePaths.length === 0) {
          return pruneSyncRecordHistory({
            ...current,
            accepted: review.remote,
            rebasedOperationIds,
            operations: remaining,
          });
        }
        return pruneSyncRecordHistory({
          ...current,
          accepted: review.remote,
          rebasedOperationIds,
          operations: [replacement, ...remaining],
        });
      },
      () => expectedSignOutGeneration === signOutGeneration
    );
    for (const write of replacedWrites) {
      await store.saveBytes(
        review.accountId,
        review.workspaceId,
        `sha256:${write.contentSha256}`,
        write.path,
        write.bytes,
        () => expectedSignOutGeneration === signOutGeneration
      );
    }
    notify(record);
  }

  return {
    runtime,
    store,
    flush,
    flushAll,
    adoptAcceptedSnapshot,
    async runWorkspaceExclusive<T>(
      workspaceId: string,
      operation: (context: { accountId: string; workspaceId: string }) => Promise<T>,
      expectedAccountId?: string
    ): Promise<T> {
      const owner = mutationOwner(expectedAccountId);
      const startEpoch = accountEpoch;
      return runActorExclusive(owner, workspaceId, async () => {
        if (stopped || startEpoch !== accountEpoch || accountId !== owner) {
          throw new HostedWorkspaceApiError(
            409,
            'account_changed',
            'The signed-in account changed. Reload before changing this project.'
          );
        }
        return operation({ accountId: owner, workspaceId });
      });
    },
    onAccountChange: (listener: (accountId: string | null) => void) => {
      accountChangeListeners.add(listener);
      return () => {
        accountChangeListeners.delete(listener);
      };
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getRevision: () => revision,
    getStatus: (workspaceId: string) => statuses.get(workspaceId),
    inspectConflict: (workspaceId: string) => inspectConflict(workspaceId),
    async resolveConflict(workspaceId: string, choices: WorkspaceSessionReconcileInput['choices']) {
      const owner = actor();
      const review = await runActorExclusive(owner, workspaceId, async () => {
        const reviewed = await inspectConflict(workspaceId, true, choices);
        if (reviewed.result.kind !== 'merged') return reviewed;
        if (authority.retainRecoveryCandidate) {
          const writes = await Promise.all(
            reviewed.local.files.map(async (file) => ({
              path: file.path,
              resourceId: file.resourceId,
              contentType: file.contentType,
              bytes: await runtime.readFile({ snapshot: reviewed.local, file }),
            }))
          );
          const recovery = await authority.retainRecoveryCandidate({
            snapshot: reviewed.base,
            writes,
            removePaths: reviewed.base.files
              .filter((file) => !reviewed.local.files.some((local) => local.path === file.path))
              .map((file) => file.path),
            operationId: `review-${crypto.randomUUID()}`,
            expectedAccountId: owner,
          });
          if (Date.parse(recovery.expiresAt) <= Date.now())
            throw new Error(
              'The recovery copy expired. Review again to retain a fresh copy before replacing your draft.'
            );
        }
        await replaceReviewedQueue(reviewed);
        return reviewed;
      });
      if (review.result.kind === 'merged') {
        scheduleRetry();
        void flush(workspaceId, true);
      }
      return review;
    },
    async retry(workspaceId: string) {
      const owner = actor();
      const startSignOut = signOutGeneration;
      const record = await store.update(
        owner,
        workspaceId,
        (current) => {
          if (!current) throw new Error('No saved draft is available.');
          return {
            ...current,
            operations: current.operations.map((operation) =>
              operation.state === 'blocked'
                ? { ...operation, state: 'queued', error: undefined, retryReason: undefined }
                : operation
            ),
          };
        },
        () => startSignOut === signOutGeneration
      );
      notify(record);
      await flush(workspaceId, true);
    },
    async signOut() {
      const previousAccountId = accountId;
      accountEpoch += 1;
      signOutGeneration += 1;
      stopped = true;
      accountId = null;
      teardownAccountActors();
      statuses.clear();
      statusSignatures.clear();
      preparedWrites.clear();
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      emitAccountChange(null);
      await store.clearAccount(previousAccountId ?? undefined);
    },
    dispose() {
      accountEpoch += 1;
      stopped = true;
      teardownAccountActors();
      preparedWrites.clear();
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      listeners.clear();
      accountChangeListeners.clear();
    },
  };
}

function acknowledgedBase(
  record: HostedSyncRecord | undefined,
  base: WorkspaceSessionSnapshot
): WorkspaceSessionSnapshot {
  let id = base.localRevisionId;
  const seen = new Set<string>();
  while (id) {
    if (record?.rebasedOperationIds?.[id]) {
      const { localRevisionId: _rebased, ...originalBase } = base;
      return originalBase;
    }
    const superseded = record?.supersessions?.[id];
    if (!superseded) break;
    if (seen.has(id)) throw new Error('Saved operation dependencies are inconsistent.');
    seen.add(id);
    id = superseded;
  }
  return id && record?.acknowledgements?.[id]
    ? record.acknowledgements[id]
    : id !== base.localRevisionId
      ? { ...base, localRevisionId: id }
      : base;
}

function isRetryable(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof DOMException && error.name === 'TimeoutError') ||
    (error instanceof HostedWorkspaceApiError &&
      (error.status >= 500 || error.status === 408 || error.status === 429))
  );
}

function retryReason(error: unknown): HostedRetryReason | undefined {
  if (!isRetryable(error)) return undefined;
  if (error instanceof HostedWorkspaceApiError) return 'server-retrying';
  return globalThis.navigator?.onLine === false ? 'offline' : 'connection-unavailable';
}

function errorMessage(error: unknown): string {
  return toUserMessage(error, 'document.saveFailed');
}
