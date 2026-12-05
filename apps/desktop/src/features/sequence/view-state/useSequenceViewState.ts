import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useCanvasStore } from '../../canvas/store';
import { useTabViewState } from '../../canvas/hooks/useTabViewState';
import type { TabViewState } from '../../canvas/types';
import {
  applicableViewStatePatch,
  modelPatchToTabViewState,
  mergeSequenceViewStatePatch,
  readSequenceViewMemory,
  rememberMapLayoutZoom,
  resolveSeededViewState,
  sequenceViewPatchMissingFrom,
  tabViewStateToModelPatch,
  writeSequenceViewMemory,
  type SequenceViewContext,
  type SequenceViewState,
  type SequenceViewStatePatch,
} from './sequence-view-state';

const PERSIST_DEBOUNCE_MS = 120;

export interface SequenceViewStatePatchOptions {
  debounce?: boolean;
  debounceMs?: number;
}

export type SequenceViewStatePatchFn = (
  patch: SequenceViewStatePatch,
  opts?: SequenceViewStatePatchOptions
) => void;

function readModelPatchForDocument(documentId: string): SequenceViewStatePatch {
  for (const panel of Object.values(useCanvasStore.getState().panels)) {
    const tab = panel.tabs.find((t) => t.entityId === documentId);
    if (tab) return tabViewStateToModelPatch(tab.viewState as TabViewState | undefined);
  }
  return {};
}

function hasLiveTabForDocument(documentId: string): boolean {
  return Object.values(useCanvasStore.getState().panels).some((panel) =>
    panel.tabs.some((tab) => tab.entityId === documentId)
  );
}

export function useSequenceViewState(
  documentId: string,
  context?: SequenceViewContext,
  readCameraZoom?: () => number | null | undefined
): readonly [SequenceViewState, SequenceViewStatePatchFn] {
  const [tabViewState, setTabViewState] = useTabViewState(documentId);

  const circular = context?.circular;
  const surface = context?.surface;
  const capabilityCtx = useMemo<SequenceViewContext | undefined>(
    () => (circular === undefined ? undefined : { circular, surface }),
    [circular, surface]
  );
  const capabilityCtxRef = useRef(capabilityCtx);
  capabilityCtxRef.current = capabilityCtx;
  const gate = (patch: SequenceViewStatePatch, ctx = capabilityCtxRef.current) =>
    ctx ? applicableViewStatePatch(patch, ctx) : patch;

  const seedRef = useRef<{ documentId: string; memory: SequenceViewStatePatch }>({
    documentId,
    memory: readSequenceViewMemory(documentId),
  });
  if (seedRef.current.documentId !== documentId) {
    seedRef.current = { documentId, memory: readSequenceViewMemory(documentId) };
  }

  const tabPatch = useMemo(() => tabViewStateToModelPatch(tabViewState), [tabViewState]);
  const viewState = useMemo(
    () =>
      resolveSeededViewState({
        memory: gate(seedRef.current.memory, capabilityCtx),
        tab: gate(tabPatch, capabilityCtx),
        circular: capabilityCtx?.circular,
        surface,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tabPatch, documentId, capabilityCtx, surface]
  );

  const mapViewRef = useRef({ viewState, readCameraZoom });
  mapViewRef.current = { viewState, readCameraZoom };
  const pending = useMemo(
    () => ({
      tab: {} as SequenceViewStatePatch,
      memory: {} as SequenceViewStatePatch,
      timer: null as ReturnType<typeof setTimeout> | null,
    }),
    [documentId]
  );

  const flush = useCallback(() => {
    if (pending.timer !== null) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
    const tabPending = pending.tab;
    if (Object.keys(tabPending).length > 0) {
      pending.tab = {};
      if (hasLiveTabForDocument(documentId)) {
        setTabViewState(modelPatchToTabViewState(tabPending));
      }
    }
    const memoryPending = pending.memory;
    if (Object.keys(memoryPending).length > 0) {
      pending.memory = {};
      writeSequenceViewMemory(documentId, memoryPending);
    }
  }, [pending, documentId, setTabViewState]);

  const schedule = useCallback(
    (delayMs = PERSIST_DEBOUNCE_MS) => {
      if (pending.timer !== null) clearTimeout(pending.timer);
      pending.timer = setTimeout(() => {
        pending.timer = null;
        flush();
      }, delayMs);
    },
    [flush, pending]
  );

  const patch = useCallback<SequenceViewStatePatchFn>(
    (incoming, opts) => {
      let gated = gate(incoming);
      if (
        capabilityCtxRef.current?.surface === 'sequence' &&
        (gated.rendererVisibility !== undefined || gated.mapPlacement !== undefined)
      ) {
        const { viewState: current, readCameraZoom: readZoom } = mapViewRef.current;
        gated = rememberMapLayoutZoom({ ...current, ...pending.tab }, gated, readZoom);
      }
      if (Object.keys(gated).length === 0) return;
      pending.memory = mergeSequenceViewStatePatch(pending.memory, gated);
      if (opts?.debounce) {
        pending.tab = mergeSequenceViewStatePatch(pending.tab, gated);
        schedule(opts.debounceMs);
      } else {
        const immediate = mergeSequenceViewStatePatch(pending.tab, gated);
        pending.tab = {};
        setTabViewState(modelPatchToTabViewState(immediate));
        schedule();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [schedule, pending, setTabViewState]
  );

  useEffect(() => {
    if (
      surface === 'sequence' &&
      tabPatch.canvasMode !== '2d' &&
      (tabPatch.canvasMode === 'tracks' || seedRef.current.memory.canvasMode === 'tracks')
    ) {
      patch({ canvasMode: '2d' });
    }
  }, [documentId, surface, tabPatch.canvasMode, patch]);

  useEffect(() => {
    const memory = gate(seedRef.current.memory);
    if (Object.keys(memory).length === 0) return;
    const toSeed = sequenceViewPatchMissingFrom(memory, readModelPatchForDocument(documentId));
    if (Object.keys(toSeed).length > 0) {
      setTabViewState(modelPatchToTabViewState(toSeed));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId, capabilityCtx]);

  useEffect(() => {
    return () => flush();
  }, [flush, documentId]);

  return [viewState, patch] as const;
}
