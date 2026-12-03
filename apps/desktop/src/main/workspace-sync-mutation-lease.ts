import type Database from 'better-sqlite3';
import {
  canonicalWorkspacePath,
  isWorkspacePathAtOrUnder,
  workspaceLockKey,
} from './workspace-path-canonicalizer';

type Release = () => void;
type Mode = 'shared' | 'exclusive';

export interface WorkspaceMutationWaitOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface Waiter {
  mode: Mode;
  canonicalRoot: string;
  resolve: (release: Release) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  abortListener?: () => void;
  timer?: ReturnType<typeof setTimeout>;
}

interface WorkspaceMutationState {
  holder: Mode | null;
  waiters: Waiter[];
}

const states = new Map<string, WorkspaceMutationState>();
const heldMutationLeases = new WeakMap<Release, string>();
const replicaApplications = new Set<string>();
const releaseListeners = new Set<(workspaceRoot: string) => void>();

export function subscribeWorkspaceMutationReleased(
  listener: (workspaceRoot: string) => void
): () => void {
  releaseListeners.add(listener);
  return () => {
    releaseListeners.delete(listener);
  };
}

export const MAX_WORKSPACE_MUTATION_WAITERS_PER_ROOT = 64;

function canonicalRootPath(workspaceRoot: string): string {
  return canonicalWorkspacePath(workspaceRoot, { allowDanglingSymlink: true });
}

function lockKeyFor(workspaceRoot: string): string {
  return workspaceLockKey(workspaceRoot, { allowDanglingSymlink: true });
}

export function acquireWorkspaceMutationShared(
  workspaceRoot: string,
  options: WorkspaceMutationWaitOptions = {}
): Promise<Release> {
  return acquire(workspaceRoot, 'shared', options);
}

export function assertWorkspaceMutationLease(lease: Release, workspaceRoot: string): void {
  if (heldMutationLeases.get(lease) !== lockKeyFor(workspaceRoot))
    throw new Error('WORKSPACE_MUTATION_LEASE_INVALID');
}

export function tryAcquireWorkspaceMutationShared(workspaceRoot: string): Release | null {
  const canonicalRoot = canonicalRootPath(workspaceRoot);
  const lockKey = lockKeyFor(canonicalRoot);
  const state = states.get(lockKey);
  if (state && (state.holder !== null || state.waiters.length > 0)) return null;
  const available = state ?? stateFor(lockKey);
  available.holder = 'shared';
  return releaseOnce(lockKey, canonicalRoot, available);
}

export function waitForWorkspaceMutationShared(
  workspaceRoot: string,
  options: WorkspaceMutationWaitOptions = {}
): Promise<Release> {
  if (options.signal?.aborted) {
    return Promise.reject(new Error('WORKSPACE_MUTATION_WAIT_ABORTED'));
  }
  return acquire(workspaceRoot, 'shared', options);
}

export function acquireWorkspaceSyncMutationLease(
  workspaceRoot: string,
  options: WorkspaceMutationWaitOptions = {}
): Promise<Release> {
  return acquire(workspaceRoot, 'exclusive', options);
}

export async function acquireWorkspaceSyncReplicaApplyLease(
  workspaceRoot: string,
  options: WorkspaceMutationWaitOptions = {}
): Promise<Release> {
  const canonicalRoot = canonicalRootPath(workspaceRoot);
  const lockKey = lockKeyFor(canonicalRoot);
  const release = await acquireWorkspaceSyncMutationLease(canonicalRoot, options);
  replicaApplications.add(lockKey);
  let released = false;
  const releaseReplica = () => {
    if (released) return;
    released = true;
    heldMutationLeases.delete(releaseReplica);
    replicaApplications.delete(lockKey);
    release();
  };
  heldMutationLeases.set(releaseReplica, lockKey);
  return releaseReplica;
}

export function isWorkspaceSyncReplicaApplying(workspaceRoot: string): boolean {
  return replicaApplications.has(lockKeyFor(workspaceRoot));
}

export async function withWorkspaceMutation<T>(
  workspaceRoot: string,
  operation: (lease: Release) => Promise<T>,
  heldLease?: Release
): Promise<T> {
  if (heldLease) {
    assertWorkspaceMutationLease(heldLease, workspaceRoot);
    return operation(heldLease);
  }
  const release = await acquireWorkspaceMutationShared(workspaceRoot);
  try {
    return await operation(release);
  } finally {
    release();
  }
}

function deduplicateOrderedRoots(roots: readonly (string | null)[]): string[] {
  const byKey = new Map<string, string>();
  for (const root of roots) {
    if (root === null) continue;
    const key = lockKeyFor(root);
    if (!byKey.has(key)) byKey.set(key, root);
  }
  return [...byKey.entries()]
    .sort(([leftKey], [rightKey]) => (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0))
    .map(([, root]) => root);
}

export async function withKnownWorkspacePathMutation<T>(
  db: Database.Database,
  paths: readonly string[],
  operation: () => Promise<T>
): Promise<T> {
  const roots = deduplicateOrderedRoots(findKnownWorkspaceRoots(db, paths));
  if (roots.length > 1) {
    throw new Error('WORKSPACE_MUTATION_CROSSES_KNOWN_WORKSPACES');
  }
  const releases: Release[] = [];
  try {
    for (const root of roots) releases.push(await acquireWorkspaceMutationShared(root));
    return await operation();
  } finally {
    for (const release of releases.reverse()) release();
  }
}

export async function withKnownWorkspacePathsMutationAcrossWorkspaces<T>(
  db: Database.Database,
  paths: readonly string[],
  operation: (leases: ReadonlyMap<string, Release>) => Promise<T>
): Promise<T> {
  const roots = deduplicateOrderedRoots(findKnownWorkspaceRoots(db, paths));
  const releases: Release[] = [];
  try {
    for (const root of roots) releases.push(await acquireWorkspaceMutationShared(root));
    return await operation(new Map(roots.map((root, index) => [root, releases[index]])));
  } finally {
    for (const release of releases.reverse()) release();
  }
}

export async function withDeclaredWorkspaceMutation<T>(
  db: Database.Database,
  declaredWorkspaceRoot: string,
  mutationPaths: readonly string[],
  operation: (lease: Release) => Promise<T>
): Promise<T> {
  const [owningRoot, ...pathRoots] = findKnownWorkspaceRoots(db, [
    declaredWorkspaceRoot,
    ...mutationPaths,
  ]);
  if (!owningRoot) throw new Error('WORKSPACE_MUTATION_UNKNOWN_WORKSPACE');
  const owningKey = lockKeyFor(owningRoot);
  for (const pathRoot of pathRoots) {
    if (!pathRoot || lockKeyFor(pathRoot) !== owningKey) {
      throw new Error('WORKSPACE_MUTATION_DECLARED_ROOT_MISMATCH');
    }
  }
  return withWorkspaceMutation(owningRoot, operation);
}

export function findKnownWorkspaceRoots(
  db: Database.Database,
  paths: readonly string[]
): Array<string | null> {
  if (paths.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT path
       FROM workspaces
       WHERE path IS NOT NULL
         AND archived_at IS NULL
         AND trashed_at IS NULL`
    )
    .all() as Array<{ path: string }>;
  const uniqueRoots = new Map<string, { canonical: string; lockKey: string }>();
  for (const row of rows) {
    const canonical = canonicalRootPath(row.path);
    const lockKey = lockKeyFor(canonical);
    if (!uniqueRoots.has(lockKey)) uniqueRoots.set(lockKey, { canonical, lockKey });
  }
  const activeRoots = [...uniqueRoots.values()].sort(
    (left, right) => right.lockKey.length - left.lockKey.length
  );
  return paths.map((path) => {
    const candidateKey = lockKeyFor(path);
    const matching = activeRoots.filter((root) => isWorkspacePathAtOrUnder(candidateKey, root.lockKey));
    const deepest = matching[0];
    if (!deepest) return null;
    const deepestMatches = matching.filter(
      (root) => root.lockKey.length === deepest.lockKey.length
    );
    return deepestMatches.length === 1 ? deepest.canonical : null;
  });
}

export function findKnownWorkspaceRoot(db: Database.Database, path: string): string | null {
  return findKnownWorkspaceRoots(db, [path])[0] ?? null;
}

export function hasWorkspaceSyncMutationLeaseForTest(workspaceRoot?: string): boolean {
  if (workspaceRoot) return states.get(lockKeyFor(workspaceRoot))?.holder === 'exclusive';
  return [...states.values()].some((state) => state.holder === 'exclusive');
}

export function workspaceMutationHasWaiters(workspaceRoot: string): boolean {
  return (states.get(lockKeyFor(workspaceRoot))?.waiters.length ?? 0) > 0;
}

export function workspaceMutationWaiterCountForTest(workspaceRoot: string): number {
  return states.get(lockKeyFor(workspaceRoot))?.waiters.length ?? 0;
}

export function workspaceMutationRootIdentity(workspaceRoot: string): string {
  return canonicalRootPath(workspaceRoot);
}

function acquire(
  workspaceRoot: string,
  mode: Mode,
  options: WorkspaceMutationWaitOptions = {}
): Promise<Release> {
  const canonicalRoot = canonicalRootPath(workspaceRoot);
  const lockKey = lockKeyFor(canonicalRoot);
  const state = stateFor(lockKey);
  if (state.holder === null && state.waiters.length === 0) {
    state.holder = mode;
    return Promise.resolve(releaseOnce(lockKey, canonicalRoot, state));
  }
  return enqueueWaiter(lockKey, canonicalRoot, state, mode, options);
}

function cleanupWaiter(waiter: Waiter): void {
  if (waiter.signal && waiter.abortListener) {
    waiter.signal.removeEventListener('abort', waiter.abortListener);
    waiter.abortListener = undefined;
  }
  if (waiter.timer !== undefined) {
    clearTimeout(waiter.timer);
    waiter.timer = undefined;
  }
}

function enqueueWaiter(
  lockKey: string,
  canonicalRoot: string,
  state: WorkspaceMutationState,
  mode: Mode,
  options: WorkspaceMutationWaitOptions
): Promise<Release> {
  const { signal, timeoutMs } = options;
  if (signal?.aborted) {
    return Promise.reject(new Error('WORKSPACE_MUTATION_WAIT_ABORTED'));
  }
  if (state.waiters.length >= MAX_WORKSPACE_MUTATION_WAITERS_PER_ROOT) {
    return Promise.reject(new Error('WORKSPACE_MUTATION_WAIT_QUEUE_FULL'));
  }
  return new Promise((resolveWaiter, rejectWaiter) => {
    const waiter: Waiter = {
      mode,
      canonicalRoot,
      resolve: resolveWaiter,
      reject: rejectWaiter,
      signal,
    };
    const cancelWaiter = (error: Error): void => {
      const index = state.waiters.indexOf(waiter);
      if (index < 0) return;
      state.waiters.splice(index, 1);
      cleanupWaiter(waiter);
      rejectWaiter(error);
      grantQueued(lockKey, state);
    };
    if (signal) {
      waiter.abortListener = () => cancelWaiter(new Error('WORKSPACE_MUTATION_WAIT_ABORTED'));
      signal.addEventListener('abort', waiter.abortListener, { once: true });
    }
    if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs >= 0) {
      waiter.timer = setTimeout(() => {
        cancelWaiter(new Error('WORKSPACE_MUTATION_WAIT_TIMEOUT'));
      }, timeoutMs);
    }
    state.waiters.push(waiter);
  });
}

function stateFor(lockKey: string): WorkspaceMutationState {
  const existing = states.get(lockKey);
  if (existing) return existing;
  const created: WorkspaceMutationState = { holder: null, waiters: [] };
  states.set(lockKey, created);
  return created;
}

function releaseOnce(lockKey: string, canonicalRoot: string, state: WorkspaceMutationState): Release {
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    heldMutationLeases.delete(release);
    state.holder = null;
    grantQueued(lockKey, state);
    for (const listener of [...releaseListeners]) {
      try {
        listener(canonicalRoot);
      } catch (error) {
        console.warn('[WorkspaceMutation] Release notification failed:', error);
      }
    }
  };
  heldMutationLeases.set(release, lockKey);
  return release;
}

function grantQueued(lockKey: string, state: WorkspaceMutationState): void {
  if (state.holder !== null) return;
  const first = state.waiters.shift();
  if (!first) {
    states.delete(lockKey);
    return;
  }
  cleanupWaiter(first);
  state.holder = first.mode;
  first.resolve(releaseOnce(lockKey, first.canonicalRoot, state));
}
