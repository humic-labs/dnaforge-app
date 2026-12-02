import type { IndexedPixiLinearRenderer } from '@waypoint/genome-renderer';
import type { AnnotatedSequence, SequenceFormat } from '@waypoint/sequence-utils';
import {
  getAnalyticsCaptureGeneration,
  isAnalyticsCaptureReady,
  trackRendererEvent,
} from '../../lib/analytics';
import type {
  SangerReadOrigin,
  SangerReadReason,
  SangerReadStage,
  SangerReadViewportKind,
} from '../../shared/sanger-read-telemetry-vocab';
import { sequenceDocumentKey } from '@waypoint/scientific-artifacts/shared/managed-sequence-document';
import { useCanvasStore } from '../canvas/store';
import type { CanvasState, Tab } from '../canvas/types';

type FileReadOrigin = Extract<
  SangerReadOrigin,
  'initial_read' | 'reopen' | 'local_reload' | 'native_reload'
>;
type InitialReadOrigin = Extract<FileReadOrigin, 'initial_read' | 'reopen'>;

export interface SangerReadOwner {
  readonly documentKey: string;
  readonly sourcePath: string;
}

interface LiveSangerDocument {
  readonly sourcePath: string;
  readonly origin: InitialReadOrigin;
  tabIds: Set<string>;
}

const liveDocuments = new Map<string, LiveSangerDocument>();
const recentlyClosedDocuments = new Map<string, string>();
const MAX_RECENTLY_CLOSED_SANGER_DOCUMENTS = 128;

function ownsSangerTab(tab: Tab, owner: SangerReadOwner): boolean {
  if (tab.entityId !== owner.documentKey) return false;
  if (tab.type === 'file') return true;
  if (tab.type !== 'sequence' || !tab.sequenceDocument) return false;
  if (sequenceDocumentKey(tab.sequenceDocument) !== owner.documentKey) return false;
  return (
    tab.sequenceDocument.kind !== 'import-source-sequence' ||
    tab.sequenceDocument.sourcePath === owner.sourcePath
  );
}

export function resetSangerDocumentOpens(): void {
  liveDocuments.clear();
  recentlyClosedDocuments.clear();
}

export function reconcileSangerDocumentOpens(
  state: Pick<CanvasState, 'panels' | 'recentlyClosed'>
): void {
  const tabs = Object.values(state.panels).flatMap((panel) => panel.tabs);
  if (tabs.length === 0 && state.recentlyClosed.length === 0) {
    resetSangerDocumentOpens();
    return;
  }
  const tabIds = new Set(tabs.map((tab) => tab.id));
  for (const [documentKey, document] of liveDocuments) {
    const owner = { documentKey, sourcePath: document.sourcePath };
    const ownedTabs = tabs.filter((tab) => ownsSangerTab(tab, owner));
    if (ownedTabs.length > 0) {
      document.tabIds = new Set(ownedTabs.map((tab) => tab.id));
      continue;
    }
    liveDocuments.delete(documentKey);
    if (Array.from(document.tabIds).some((tabId) => tabIds.has(tabId))) continue;
    recentlyClosedDocuments.delete(documentKey);
    recentlyClosedDocuments.set(documentKey, document.sourcePath);
    if (recentlyClosedDocuments.size > MAX_RECENTLY_CLOSED_SANGER_DOCUMENTS) {
      const oldest = recentlyClosedDocuments.keys().next();
      if (!oldest.done) recentlyClosedDocuments.delete(oldest.value);
    }
  }
}

export function claimSangerInitialReadOrigin(
  owner: SangerReadOwner | undefined
): InitialReadOrigin {
  if (!owner) return 'initial_read';
  const state = useCanvasStore.getState();
  reconcileSangerDocumentOpens(state);
  const current = liveDocuments.get(owner.documentKey);
  if (current) return current.sourcePath === owner.sourcePath ? current.origin : 'initial_read';
  const ownedTabs = Object.values(state.panels).flatMap((panel) =>
    panel.tabs.filter((tab) => ownsSangerTab(tab, owner))
  );
  if (ownedTabs.length === 0) return 'initial_read';
  const origin =
    recentlyClosedDocuments.get(owner.documentKey) === owner.sourcePath ? 'reopen' : 'initial_read';
  recentlyClosedDocuments.delete(owner.documentKey);
  liveDocuments.set(owner.documentKey, {
    sourcePath: owner.sourcePath,
    origin,
    tabIds: new Set(ownedTabs.map((tab) => tab.id)),
  });
  return origin;
}

export function registerSangerDocumentOpen(input: SangerReadOwner & { tabId: string }): void {
  const state = useCanvasStore.getState();
  reconcileSangerDocumentOpens(state);
  const tab = Object.values(state.panels)
    .flatMap((panel) => panel.tabs)
    .find((candidate) => candidate.id === input.tabId);
  if (!tab || !ownsSangerTab(tab, input)) return;
  const previous = liveDocuments.get(input.documentKey);
  if (previous && previous.sourcePath !== input.sourcePath) {
    liveDocuments.delete(input.documentKey);
    recentlyClosedDocuments.delete(input.documentKey);
  }
  claimSangerInitialReadOrigin(input);
}

export type SangerReadPaintReceipt = NonNullable<
  ReturnType<IndexedPixiLinearRenderer['getSequenceReadPaintReceipt']>
>;

interface ViewProperties {
  sanger_view_id: string;
  sanger_view_started_at_ms: number;
  sanger_trace_available: boolean;
  sanger_quality_available: boolean;
  sanger_trace_visible?: boolean;
  sanger_quality_visible?: boolean;
  sanger_bases_visible?: boolean;
  viewport_operation_id?: string;
  viewport_started_at_ms?: number;
  sanger_viewport_kind?: SangerReadViewportKind;
}

interface AcceptedRead {
  current(): boolean;
  canCarryPendingView(): boolean;
  emit(stage: SangerReadStage, reason?: SangerReadReason, view?: ViewProperties): void;
}

const acceptedReads = new WeakMap<AnnotatedSequence, AcceptedRead>();
const bindingListeners = new WeakMap<AnnotatedSequence, Set<() => void>>();
const viewSources = new WeakMap<AnnotatedSequence, AnnotatedSequence>();

export function bindSangerReadViewProjection(
  source: AnnotatedSequence,
  projected: AnnotatedSequence
) {
  if (source !== projected) viewSources.set(projected, viewSources.get(source) ?? source);
}

function publishSangerReadBinding(sequence: AnnotatedSequence, read: AcceptedRead) {
  acceptedReads.set(sequence, read);
  for (const listener of bindingListeners.get(sequence) ?? []) listener();
}

export function getSangerReadBinding(sequence: AnnotatedSequence) {
  const read = acceptedReads.get(viewSources.get(sequence) ?? sequence);
  return read?.current() ? read : undefined;
}

export function subscribeToSangerReadBinding(sequence: AnnotatedSequence, listener: () => void) {
  const source = viewSources.get(sequence) ?? sequence;
  let listeners = bindingListeners.get(source);
  if (!listeners) {
    listeners = new Set();
    bindingListeners.set(source, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) bindingListeners.delete(source);
  };
}

export function bindSangerReadProjection(
  source: AnnotatedSequence,
  published: AnnotatedSequence,
  current: () => boolean
) {
  const read = acceptedReads.get(source);
  if (read && current()) publishSangerReadBinding(published, { ...read, current });
}

export function beginSangerRead(origin: FileReadOrigin) {
  try {
    const operationId = crypto.randomUUID();
    const readRevisionId = crypto.randomUUID();
    const startedAt = Date.now();
    const captureGeneration = getAnalyticsCaptureGeneration();
    const eligible = isAnalyticsCaptureReady();
    let phase: 'requested' | 'parsing' | 'ready' | 'ended' = 'requested';
    let parseStartedAt: number | undefined;
    let presentedView = false;
    const captureIsCurrent = () =>
      eligible &&
      isAnalyticsCaptureReady() &&
      captureGeneration === getAnalyticsCaptureGeneration();
    const canCarryPendingView = () => !presentedView && captureIsCurrent();

    const emit = (stage: SangerReadStage, reason?: SangerReadReason, view?: ViewProperties) => {
      try {
        if (!captureIsCurrent()) return;
        if (stage === 'first_viewport_presented') presentedView = true;
        trackRendererEvent('sanger_read_stage', {
          feature_area: 'file',
          operation_id: operationId,
          sanger_stage: stage,
          sanger_origin: origin,
          sanger_classification: phase === 'ready' ? 'decoded_ab1' : 'requested_ab1',
          sanger_started_at_ms: startedAt,
          sanger_parse_started_at_ms: parseStartedAt,
          sanger_read_revision_id: phase === 'ready' ? readRevisionId : undefined,
          sanger_reason: reason,
          ...view,
          occurred_at_ms: Date.now(),
        });
      } catch {}
    };

    emit('read_requested');
    return {
      parseStarted() {
        if (phase !== 'requested') return;
        phase = 'parsing';
        parseStartedAt = Date.now();
        emit('parse_started');
      },
      parsed(format: SequenceFormat, sequence: AnnotatedSequence, current: () => boolean) {
        if (phase !== 'parsing') return;
        if (format !== 'ab1') {
          phase = 'ended';
          emit('read_refused', 'decode');
          return;
        }
        phase = 'ready';
        emit('parsed');
        publishSangerReadBinding(sequence, { current, canCarryPendingView, emit });
      },
      revisionReady(
        format: SequenceFormat | undefined,
        sequence: AnnotatedSequence,
        current: () => boolean
      ) {
        if (phase !== 'requested') return;
        if (format !== 'ab1') {
          phase = 'ended';
          emit('read_refused', 'decode');
          return;
        }
        phase = 'ready';
        emit('revision_ready');
        publishSangerReadBinding(sequence, { current, canCarryPendingView, emit });
      },
      end(stage: 'read_failed' | 'read_cancelled' | 'read_superseded', reason: SangerReadReason) {
        if (phase === 'ended' || phase === 'ready') return;
        phase = 'ended';
        emit(stage, reason);
      },
    };
  } catch {
    return undefined;
  }
}

export function beginSangerReadView(sequence: AnnotatedSequence) {
  try {
    const read = getSangerReadBinding(sequence);
    if (!read) return undefined;
    const viewId = crypto.randomUUID();
    const startedAt = Date.now();
    let phase: 'pending' | 'admitted' | 'presented' | 'closed' = 'pending';
    let traceAvailable = false;
    let qualityAvailable = false;
    let minimumPaintCount = 0;
    let viewport:
      | {
          operationId: string;
          startedAt: number;
          kind: SangerReadViewportKind;
          minimumPaintCount: number;
        }
      | undefined;

    const fields = (): ViewProperties => ({
      sanger_view_id: viewId,
      sanger_view_started_at_ms: startedAt,
      sanger_trace_available: traceAvailable,
      sanger_quality_available: qualityAvailable,
    });
    const viewportFields = (operation: NonNullable<typeof viewport>): ViewProperties => ({
      ...fields(),
      viewport_operation_id: operation.operationId,
      viewport_started_at_ms: operation.startedAt,
      sanger_viewport_kind: operation.kind,
    });

    return {
      admit(trace: boolean, quality: boolean, paintCount: number) {
        if (phase === 'closed' || !read.current()) return;
        traceAvailable = trace;
        qualityAvailable = quality;
        minimumPaintCount = paintCount;
        if (viewport) viewport.minimumPaintCount = paintCount;
        if (phase !== 'pending') return;
        phase = 'admitted';
        read.emit('scene_admitted', undefined, fields());
      },
      acceptViewport(kind: SangerReadViewportKind, paintCount: number) {
        if (phase === 'pending' || phase === 'closed' || !read.current()) return;
        if (viewport) read.emit('viewport_superseded', 'superseded', viewportFields(viewport));
        viewport = {
          operationId: crypto.randomUUID(),
          startedAt: Date.now(),
          kind,
          minimumPaintCount: paintCount,
        };
        read.emit('viewport_accepted', undefined, viewportFields(viewport));
      },
      presented(receipt: SangerReadPaintReceipt | null) {
        if (!receipt || phase === 'pending' || phase === 'closed' || !read.current()) return;
        const visible = {
          sanger_trace_visible: receipt.traceVisible,
          sanger_quality_visible: receipt.qualityVisible,
          sanger_bases_visible: receipt.basesVisible,
        };
        if (phase === 'admitted' && receipt.paintCount > minimumPaintCount) {
          phase = 'presented';
          read.emit('first_viewport_presented', undefined, { ...fields(), ...visible });
        }
        if (viewport && receipt.paintCount > viewport.minimumPaintCount) {
          const presented = viewport;
          viewport = undefined;
          read.emit('viewport_presented', undefined, {
            ...viewportFields(presented),
            ...visible,
          });
        }
      },
      fail() {
        if (phase === 'closed' || !read.current()) return;
        phase = 'closed';
        read.emit('read_failed', 'scene', fields());
      },
      close() {
        if (phase === 'closed') return;
        if (read.current()) {
          if (phase !== 'presented') read.emit('read_cancelled', 'closed', fields());
          if (viewport) read.emit('viewport_cancelled', 'closed', viewportFields(viewport));
        }
        viewport = undefined;
        phase = 'closed';
      },
    };
  } catch {
    return undefined;
  }
}
