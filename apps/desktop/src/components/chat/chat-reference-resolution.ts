import { platform } from '../../platform';
import type {
  ResolveInlineReferenceTargetRequest,
  ResolveInlineReferenceTargetResult,
} from '../../shared/inline-reference-ipc';
import { setEntityReferenceWorkspaceRootPathIfMissing } from '../../db/entity-references';
import { useCanvasStore } from '../../features/canvas/store';

const RESOLVED_REFERENCE_ROOT_CACHE_MAX_ENTRIES = 256;
const INLINE_REFERENCE_TARGET_TIMEOUT_MS = 15_000;
const INLINE_REFERENCE_ORIGIN_PERSISTENCE_TIMEOUT_MS = 15_000;
const TEST_HOOKS_ENABLED = Boolean(import.meta.env.DEV || import.meta.env.MODE === 'test');

let holdNextReferenceTargetResolution = false;

export interface ReferenceActivationOwner {
  activationId: string;
  ownerId: number;
  controller: AbortController;
  signal: AbortSignal;
}

export interface ResolvedReferenceRootCacheEvent {
  kind: 'insert' | 'hit';
  evictions: number;
  size: number;
}

export interface ResolvedReferenceRootCacheOwnerDiagnostic {
  ownerId: number;
  mounted: boolean;
  size: number;
  insertions: number;
  hits: number;
  evictions: number;
  peakSize: number;
  startedActivations: number;
  activeActivations: number;
  completedActivations: number;
  successfulActivations: number;
  failedActivations: number;
  activationProtocolErrors: number;
  targetResolutionsStarted: number;
  activeTargetResolutions: number;
  completedTargetResolutions: number;
  abortedTargetResolutions: number;
  entityOpensStarted: number;
  activeEntityOpens: number;
  completedEntityOpens: number;
  abortedEntityOpens: number;
  activeEntityOpenOperationIds: string[];
  completedEntityOpenOperationIds: string[];
  abortedEntityOpenOperationIds: string[];
  originPersistencesStarted: number;
  activeOriginPersistences: number;
  completedOriginPersistences: number;
  abortedOriginPersistences: number;
}

const resolvedReferenceRootCacheOwners = new Map<
  number,
  ResolvedReferenceRootCacheOwnerDiagnostic
>();
let nextResolvedReferenceRootCacheOwnerId = 0;
let lastReleasedReferenceRootCacheOwner: ResolvedReferenceRootCacheOwnerDiagnostic | null = null;

function cloneReferenceRootCacheOwnerDiagnostic(
  owner: ResolvedReferenceRootCacheOwnerDiagnostic
): ResolvedReferenceRootCacheOwnerDiagnostic {
  return {
    ...owner,
    activeEntityOpenOperationIds: [...owner.activeEntityOpenOperationIds],
    completedEntityOpenOperationIds: [...owner.completedEntityOpenOperationIds],
    abortedEntityOpenOperationIds: [...owner.abortedEntityOpenOperationIds],
  };
}

export function holdNextFullChatViewReferenceTargetResolutionForTest(): void {
  if (!TEST_HOOKS_ENABLED) return;
  if (holdNextReferenceTargetResolution) {
    throw new Error('A FullChatView target resolution is already held.');
  }
  holdNextReferenceTargetResolution = true;
}

export function resetFullChatViewReferenceRootCacheDiagnosticsForTest(): void {
  if (!TEST_HOOKS_ENABLED) return;
  resolvedReferenceRootCacheOwners.clear();
  nextResolvedReferenceRootCacheOwnerId = 0;
  lastReleasedReferenceRootCacheOwner = null;
  holdNextReferenceTargetResolution = false;
}

export function isResolvedReferenceRootCacheOwnerMounted(ownerId: number | null): boolean {
  if (ownerId === null) return false;
  return resolvedReferenceRootCacheOwners.get(ownerId)?.mounted === true;
}

export function recordResolvedReferenceRootCacheEvent(
  ownerId: number | null,
  event: ResolvedReferenceRootCacheEvent
): void {
  if (ownerId === null) return;
  const owner = resolvedReferenceRootCacheOwners.get(ownerId);
  if (!owner) return;
  owner.size = event.size;
  owner.insertions += event.kind === 'insert' ? 1 : 0;
  owner.hits += event.kind === 'hit' ? 1 : 0;
  owner.evictions += event.evictions;
  owner.peakSize = Math.max(owner.peakSize, event.size);
}

function updateReferenceTargetResolutionDiagnostic(
  ownerId: number,
  phase: 'start' | 'complete' | 'abort'
): void {
  const owner = resolvedReferenceRootCacheOwners.get(ownerId);
  if (!owner) return;
  if (phase === 'start') {
    owner.targetResolutionsStarted += 1;
    owner.activeTargetResolutions += 1;
    return;
  }
  owner.activeTargetResolutions = Math.max(0, owner.activeTargetResolutions - 1);
  owner.completedTargetResolutions += phase === 'complete' ? 1 : 0;
  owner.abortedTargetResolutions += phase === 'abort' ? 1 : 0;
}

export function resolveInlineReferenceTargetBounded(
  request: ResolveInlineReferenceTargetRequest,
  activation: ReferenceActivationOwner | null = null
): Promise<ResolveInlineReferenceTargetResult> {
  if (activation?.signal.aborted) {
    return Promise.resolve({ ok: false, code: 'target-unavailable' });
  }
  const rawResolution = platform().fs.resolveInlineReferenceTarget(request);
  if (activation) updateReferenceTargetResolutionDiagnostic(activation.ownerId, 'start');
  const holdDelivery =
    TEST_HOOKS_ENABLED && activation !== null && holdNextReferenceTargetResolution;
  if (holdDelivery) holdNextReferenceTargetResolution = false;
  return new Promise((resolve) => {
    let settled = false;
    const settle = (
      result: ResolveInlineReferenceTargetResult,
      phase: 'complete' | 'abort'
    ): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      activation?.signal.removeEventListener('abort', abort);
      if (activation) updateReferenceTargetResolutionDiagnostic(activation.ownerId, phase);
      resolve(result);
    };
    const timeout = setTimeout(
      () => settle({ ok: false, code: 'target-unavailable' }, 'complete'),
      INLINE_REFERENCE_TARGET_TIMEOUT_MS
    );
    const abort = (): void => settle({ ok: false, code: 'target-unavailable' }, 'abort');
    activation?.signal.addEventListener('abort', abort, { once: true });
    if (activation?.signal.aborted) {
      abort();
      return;
    }
    void rawResolution.then(
      (result) => {
        if (!holdDelivery) settle(result, 'complete');
      },
      () => {
        if (!holdDelivery) settle({ ok: false, code: 'target-unavailable' }, 'complete');
      }
    );
  });
}

function updateReferenceEntityOpenDiagnostic(
  ownerId: number,
  operationId: string,
  phase: 'start' | 'complete' | 'abort'
): void {
  const owner = resolvedReferenceRootCacheOwners.get(ownerId);
  if (!owner) return;
  if (phase === 'start') {
    owner.entityOpensStarted += 1;
    owner.activeEntityOpens += 1;
    owner.activeEntityOpenOperationIds.push(operationId);
    return;
  }
  owner.activeEntityOpens = Math.max(0, owner.activeEntityOpens - 1);
  owner.activeEntityOpenOperationIds = owner.activeEntityOpenOperationIds.filter(
    (candidate) => candidate !== operationId
  );
  owner.completedEntityOpens += phase === 'complete' ? 1 : 0;
  owner.abortedEntityOpens += phase === 'abort' ? 1 : 0;
  if (phase === 'complete') owner.completedEntityOpenOperationIds = [operationId];
  else owner.abortedEntityOpenOperationIds = [operationId];
}

function trackReferenceEntityOpen<T>(
  activation: ReferenceActivationOwner,
  operation: () => Promise<T>
): Promise<T | null> {
  if (activation.signal.aborted) return Promise.resolve(null);
  updateReferenceEntityOpenDiagnostic(activation.ownerId, activation.activationId, 'start');
  let rawOperation: Promise<T>;
  try {
    rawOperation = operation();
  } catch (error) {
    updateReferenceEntityOpenDiagnostic(activation.ownerId, activation.activationId, 'complete');
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (phase: 'complete' | 'abort', callback: () => void): void => {
      if (settled) return;
      settled = true;
      activation.signal.removeEventListener('abort', abort);
      updateReferenceEntityOpenDiagnostic(activation.ownerId, activation.activationId, phase);
      callback();
    };
    const abort = (): void => settle('abort', () => resolve(null));
    activation.signal.addEventListener('abort', abort, { once: true });
    if (activation.signal.aborted) {
      abort();
      return;
    }
    rawOperation.then(
      (value) => settle('complete', () => resolve(value)),
      (error: unknown) => settle('complete', () => reject(error))
    );
  });
}

async function openSavedEntityBesideChat(
  tabType: 'sequence' | 'structure',
  entityId: string | null,
  sourceConversationId: string | null,
  signal: AbortSignal,
  open: (
    strategy: { kind: 'focused' } | { kind: 'panel'; panelId: string }
  ) => Promise<string | null>
): Promise<string | null> {
  if (signal.aborted) return null;
  const canvas = useCanvasStore.getState();
  const chatPanel = sourceConversationId ? canvas.findTab('chat', sourceConversationId) : null;
  if (!chatPanel) {
    const openedTabId = await open({ kind: 'focused' });
    return signal.aborted ? null : openedTabId;
  }

  const existing = entityId ? canvas.findTab(tabType, entityId) : null;
  if (existing) {
    if (signal.aborted) return null;
    const placement = canvas.agentContentPlacement(chatPanel.panelId);
    if (existing.panelId !== placement.targetPanelId) {
      canvas.moveTab(existing.panelId, placement.targetPanelId, existing.tabId);
    }
    const current = useCanvasStore.getState();
    current.setActiveTab(placement.targetPanelId, existing.tabId);
    current.focusPanel(placement.workingPanelId);
    return existing.tabId;
  }

  const openedTabId = await open({ kind: 'panel', panelId: chatPanel.panelId });
  if (!openedTabId || signal.aborted) return null;

  const current = useCanvasStore.getState();
  const openedPanelId = Object.values(current.panels).find((panel) =>
    panel.tabs.some((tab) => tab.id === openedTabId)
  )?.id;
  const currentChatPanel = sourceConversationId
    ? current.findTab('chat', sourceConversationId)
    : null;
  if (!openedPanelId || !currentChatPanel) return openedTabId;

  const placement = current.agentContentPlacement(currentChatPanel.panelId);
  if (openedPanelId !== placement.targetPanelId) {
    current.moveTab(openedPanelId, placement.targetPanelId, openedTabId);
  }
  const placed = useCanvasStore
    .getState()
    .panels[placement.targetPanelId]?.tabs.some((tab) => tab.id === openedTabId);
  if (!placed) {
    const afterMove = useCanvasStore.getState();
    if (placement.createdPanelId && afterMove.panels[placement.createdPanelId]?.tabs.length === 0) {
      afterMove.closePanel(placement.createdPanelId);
    }
    return null;
  }
  current.setActiveTab(placement.targetPanelId, openedTabId);
  current.focusPanel(placement.workingPanelId);
  return openedTabId;
}

export async function resolveSequencePackageProductForReference(
  packageRoot: string
): Promise<string> {
  const { resolveSequencePackageProductPath } =
    await import('../../features/sequence/sequence-package-product');
  return resolveSequencePackageProductPath(packageRoot);
}

export function openSequenceReference(
  input: { sourcePath: string; label: string },
  sourceConversationId: string | null,
  activation: ReferenceActivationOwner
): Promise<{ tabId: string; documentId: string } | null> {
  return trackReferenceEntityOpen(activation, async () => {
    const { openSequenceFile } = await import('../../features/document-opening/compat');
    if (activation.signal.aborted) return null;
    const tabId = await openSequenceFile({
      filePath: input.sourcePath,
      label: input.label,
      strategy: { kind: 'smart' },
      signal: activation.signal,
    });
    if (!tabId || activation.signal.aborted) return null;
    const tab = Object.values(useCanvasStore.getState().panels)
      .flatMap((panel) => panel.tabs)
      .find((candidate) => candidate.id === tabId && candidate.type === 'sequence');
    if (!tab) return null;
    const placedTabId = await openSavedEntityBesideChat(
      'sequence',
      tab.entityId,
      sourceConversationId,
      activation.signal,
      async () => tabId
    );
    return placedTabId ? { tabId: placedTabId, documentId: tab.entityId } : null;
  });
}

export function openStructureReference(
  input: { filePath: string; label: string },
  sourceConversationId: string | null,
  activation: ReferenceActivationOwner
): Promise<string | null> {
  return trackReferenceEntityOpen(activation, async () => {
    const { openStructureFile } = await import('../../features/document-opening/compat');
    if (activation.signal.aborted) return null;
    return openSavedEntityBesideChat(
      'structure',
      null,
      sourceConversationId,
      activation.signal,
      (strategy) =>
        openStructureFile({
          ...input,
          strategy,
          signal: activation.signal,
          operationId: activation.activationId,
        })
    );
  });
}

export function getFullChatViewReferenceRootCacheDiagnostics(): {
  activeOwners: number;
  totalSize: number;
  insertions: number;
  hits: number;
  evictions: number;
  peakSize: number;
  startedActivations: number;
  activeActivations: number;
  completedActivations: number;
  successfulActivations: number;
  failedActivations: number;
  activationProtocolErrors: number;
  targetResolutionsStarted: number;
  activeTargetResolutions: number;
  completedTargetResolutions: number;
  abortedTargetResolutions: number;
  entityOpensStarted: number;
  activeEntityOpens: number;
  completedEntityOpens: number;
  abortedEntityOpens: number;
  originPersistencesStarted: number;
  activeOriginPersistences: number;
  completedOriginPersistences: number;
  abortedOriginPersistences: number;
  owners: ResolvedReferenceRootCacheOwnerDiagnostic[];
  lastReleasedOwner: ResolvedReferenceRootCacheOwnerDiagnostic | null;
} {
  const diagnostics = {
    activeOwners: resolvedReferenceRootCacheOwners.size,
    totalSize: 0,
    insertions: 0,
    hits: 0,
    evictions: 0,
    peakSize: 0,
    startedActivations: 0,
    activeActivations: 0,
    completedActivations: 0,
    successfulActivations: 0,
    failedActivations: 0,
    activationProtocolErrors: 0,
    targetResolutionsStarted: 0,
    activeTargetResolutions: 0,
    completedTargetResolutions: 0,
    abortedTargetResolutions: 0,
    entityOpensStarted: 0,
    activeEntityOpens: 0,
    completedEntityOpens: 0,
    abortedEntityOpens: 0,
    originPersistencesStarted: 0,
    activeOriginPersistences: 0,
    completedOriginPersistences: 0,
    abortedOriginPersistences: 0,
    owners: [] as ResolvedReferenceRootCacheOwnerDiagnostic[],
    lastReleasedOwner: lastReleasedReferenceRootCacheOwner
      ? cloneReferenceRootCacheOwnerDiagnostic(lastReleasedReferenceRootCacheOwner)
      : null,
  };
  for (const owner of resolvedReferenceRootCacheOwners.values()) {
    diagnostics.totalSize += owner.size;
    diagnostics.insertions += owner.insertions;
    diagnostics.hits += owner.hits;
    diagnostics.evictions += owner.evictions;
    diagnostics.peakSize = Math.max(diagnostics.peakSize, owner.peakSize);
    diagnostics.startedActivations += owner.startedActivations;
    diagnostics.activeActivations += owner.activeActivations;
    diagnostics.completedActivations += owner.completedActivations;
    diagnostics.successfulActivations += owner.successfulActivations;
    diagnostics.failedActivations += owner.failedActivations;
    diagnostics.activationProtocolErrors += owner.activationProtocolErrors;
    diagnostics.targetResolutionsStarted += owner.targetResolutionsStarted;
    diagnostics.activeTargetResolutions += owner.activeTargetResolutions;
    diagnostics.completedTargetResolutions += owner.completedTargetResolutions;
    diagnostics.abortedTargetResolutions += owner.abortedTargetResolutions;
    diagnostics.entityOpensStarted += owner.entityOpensStarted;
    diagnostics.activeEntityOpens += owner.activeEntityOpens;
    diagnostics.completedEntityOpens += owner.completedEntityOpens;
    diagnostics.abortedEntityOpens += owner.abortedEntityOpens;
    diagnostics.originPersistencesStarted += owner.originPersistencesStarted;
    diagnostics.activeOriginPersistences += owner.activeOriginPersistences;
    diagnostics.completedOriginPersistences += owner.completedOriginPersistences;
    diagnostics.abortedOriginPersistences += owner.abortedOriginPersistences;
    diagnostics.owners.push(cloneReferenceRootCacheOwnerDiagnostic(owner));
  }
  return diagnostics;
}

export function registerResolvedReferenceRootCacheOwner(): number {
  const ownerId = ++nextResolvedReferenceRootCacheOwnerId;
  resolvedReferenceRootCacheOwners.set(ownerId, {
    ownerId,
    mounted: true,
    size: 0,
    insertions: 0,
    hits: 0,
    evictions: 0,
    peakSize: 0,
    startedActivations: 0,
    activeActivations: 0,
    completedActivations: 0,
    successfulActivations: 0,
    failedActivations: 0,
    activationProtocolErrors: 0,
    targetResolutionsStarted: 0,
    activeTargetResolutions: 0,
    completedTargetResolutions: 0,
    abortedTargetResolutions: 0,
    entityOpensStarted: 0,
    activeEntityOpens: 0,
    completedEntityOpens: 0,
    abortedEntityOpens: 0,
    activeEntityOpenOperationIds: [],
    completedEntityOpenOperationIds: [],
    abortedEntityOpenOperationIds: [],
    originPersistencesStarted: 0,
    activeOriginPersistences: 0,
    completedOriginPersistences: 0,
    abortedOriginPersistences: 0,
  });
  return ownerId;
}

export function beginResolvedReferenceRootActivation(ownerId: number): void {
  const owner = resolvedReferenceRootCacheOwners.get(ownerId);
  if (!owner) return;
  owner.startedActivations += 1;
  owner.activeActivations += 1;
}

export function completeResolvedReferenceRootActivation(ownerId: number, succeeded: boolean): void {
  const owner = resolvedReferenceRootCacheOwners.get(ownerId);
  if (!owner) return;
  if (owner.activeActivations <= 0) {
    owner.activationProtocolErrors += 1;
    return;
  }
  owner.activeActivations -= 1;
  owner.completedActivations += 1;
  owner.successfulActivations += succeeded ? 1 : 0;
  owner.failedActivations += succeeded ? 0 : 1;
  if (!owner.mounted && owner.activeActivations === 0) {
    lastReleasedReferenceRootCacheOwner = cloneReferenceRootCacheOwnerDiagnostic(owner);
    resolvedReferenceRootCacheOwners.delete(ownerId);
  }
}

export function releaseResolvedReferenceRootCacheOwner(ownerId: number): void {
  const owner = resolvedReferenceRootCacheOwners.get(ownerId);
  if (!owner) return;
  owner.mounted = false;
  owner.size = 0;
  if (owner.activeActivations === 0) {
    lastReleasedReferenceRootCacheOwner = cloneReferenceRootCacheOwnerDiagnostic(owner);
    resolvedReferenceRootCacheOwners.delete(ownerId);
  }
}

export function persistReferenceOriginBounded(
  referenceId: string,
  rootPath: string,
  activation: ReferenceActivationOwner
): Promise<string | null> {
  if (activation.signal.aborted) return Promise.resolve(null);
  const owner = resolvedReferenceRootCacheOwners.get(activation.ownerId);
  if (owner) {
    owner.originPersistencesStarted += 1;
    owner.activeOriginPersistences += 1;
  }
  const rawPersistence = setEntityReferenceWorkspaceRootPathIfMissing(referenceId, rootPath);
  return new Promise((resolve) => {
    let settled = false;
    const settle = (winner: string | null, phase: 'complete' | 'abort'): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      activation.signal.removeEventListener('abort', abort);
      const currentOwner = resolvedReferenceRootCacheOwners.get(activation.ownerId);
      if (currentOwner) {
        currentOwner.activeOriginPersistences = Math.max(
          0,
          currentOwner.activeOriginPersistences - 1
        );
        currentOwner.completedOriginPersistences += phase === 'complete' ? 1 : 0;
        currentOwner.abortedOriginPersistences += phase === 'abort' ? 1 : 0;
      }
      resolve(winner);
    };
    const timeout = setTimeout(
      () => settle(null, 'complete'),
      INLINE_REFERENCE_ORIGIN_PERSISTENCE_TIMEOUT_MS
    );
    const abort = (): void => settle(null, 'abort');
    activation.signal.addEventListener('abort', abort, { once: true });
    if (activation.signal.aborted) {
      abort();
      return;
    }
    void rawPersistence.then(
      (winner) => settle(winner, 'complete'),
      () => settle(null, 'complete')
    );
  });
}

export function rememberResolvedReferenceRoot(
  cache: Map<string, string>,
  referenceId: string,
  rootPath: string,
  onCacheEvent?: (event: ResolvedReferenceRootCacheEvent) => void
): void {
  const kind = cache.has(referenceId) ? 'hit' : 'insert';
  cache.delete(referenceId);
  cache.set(referenceId, rootPath);
  let evictions = 0;
  while (cache.size > RESOLVED_REFERENCE_ROOT_CACHE_MAX_ENTRIES) {
    const oldestReferenceId = cache.keys().next().value;
    if (oldestReferenceId === undefined) break;
    cache.delete(oldestReferenceId);
    evictions += 1;
  }
  onCacheEvent?.({ kind, evictions, size: cache.size });
}
