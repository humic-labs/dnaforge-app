import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type {
  CoordinateSpace,
  ViewportChangeSource,
  ViewportRange,
} from '@waypoint/workspace-editor';
import { gappedToBioClamped } from '@waypoint/workspace-editor';
import type { WebGLMapHandle } from '@waypoint/plasmid-viewer';
import type { SequenceViewState } from '../view-state/sequence-view-state';
import type { SequenceViewStatePatchFn } from '../view-state/useSequenceViewState';
import type {
  ScrollToPositionWithTimeout,
  SequenceNavigationSnapshot,
} from './useSequenceScrollNavigation';
import { shouldSyncCanvasCenterFromWebGL, shouldSyncViewportCenterToWebGL } from './viewport-sync';
import {
  normalizeSequenceViewportCenterBp,
  viewportCenterBpFromRange,
} from './sequence-viewport-state';
import type { SequenceViewMode } from './SequenceViewerModeToggle';
import { clampWebglMapZoom, resolveWebglMapZoomBounds } from './SequenceMapPaneControls';
import {
  beginWebglCameraRestore,
  beginWebglDrivenCanvasScroll,
  cancelWebglCameraRestoreState,
  consumeWebglDrivenCanvasEcho,
  createViewportCameraState,
  endWebglDrivenCanvasScrollSync,
  resolveWebglRestoreTarget,
  settleWebglCameraRestore,
  transitionViewportCameraPaneLayout,
  transitionViewportCameraScope,
  type ViewportCameraState,
  type WebglCameraRestoreStatus,
} from './viewport-camera-state';

interface CurrentRef<T> {
  current: T;
}

interface MinimapSizingSnapshot {
  paneHeightRaw: number;
  geometryHeightRaw: number;
}

interface PendingSequencePersist {
  centerBp: number;
  patchSeqView: SequenceViewStatePatchFn;
}

interface PendingWebglPersist {
  centerBp: number;
  zoom: number;
  patchSeqView: SequenceViewStatePatchFn;
}

const HIGH_FREQUENCY_CAMERA_PERSIST_DEBOUNCE_MS = 120;

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

interface UseSequenceViewportSyncInput {
  sequenceLength: number;
  sequenceViewportScopeKey: string;
  circular: boolean;
  coordinateSpace?: CoordinateSpace;
  seqView: Pick<SequenceViewState, 'centerBp' | 'webglZoom' | 'webglCenterBp'>;
  patchSeqView: SequenceViewStatePatchFn;
  minimapRef: CurrentRef<WebGLMapHandle | null>;
  webglEnabled: boolean;
  webglRendererReadyEpoch: number;
  isWebglSyncLocked: boolean;
  restoreLayoutZoom?: boolean;
  onZoomRestored?: (zoom: number) => void;
  scrollToPositionWithTimeoutRef: CurrentRef<ScrollToPositionWithTimeout | null>;
  scrollActiveSequenceViewerToBiologicalPosition: (
    position: number,
    options?: { continuousCircular?: boolean; animate?: boolean }
  ) => void;
  morphToCircleRef: CurrentRef<number>;
  handleMorphToCircleChangeRef: CurrentRef<(morph: number) => void>;
  minimapRawSizingRef: CurrentRef<MinimapSizingSnapshot>;
  setMinimapHeights: (h: { pane?: number; geometry?: number }) => void;
  lastSequenceNavigationRef: CurrentRef<SequenceNavigationSnapshot | null>;
  paneLayout?: Pick<SequenceViewState, 'rendererVisibility' | 'mapPlacement'>;
  focusedPaneRef?: CurrentRef<'sequence' | 'map' | null>;
}

export function useSequenceViewportSync({
  sequenceLength,
  sequenceViewportScopeKey,
  circular,
  coordinateSpace,
  seqView,
  patchSeqView,
  minimapRef,
  webglEnabled,
  webglRendererReadyEpoch,
  isWebglSyncLocked,
  restoreLayoutZoom,
  onZoomRestored,
  scrollToPositionWithTimeoutRef,
  scrollActiveSequenceViewerToBiologicalPosition,
  morphToCircleRef,
  handleMorphToCircleChangeRef,
  minimapRawSizingRef,
  setMinimapHeights,
  lastSequenceNavigationRef,
  paneLayout,
  focusedPaneRef,
}: UseSequenceViewportSyncInput) {
  const initialSequenceViewportCenterBp = normalizeSequenceViewportCenterBp(
    seqView.centerBp,
    sequenceLength
  );
  const paneLayoutKey = paneLayout
    ? `${paneLayout.rendererVisibility}:${paneLayout.mapPlacement}`
    : null;

  const appliedCameraRef = useRef<{ scope: string; epoch: number; target: WebGLMapHandle } | null>(
    null
  );
  const cameraStateRef = useRef<ViewportCameraState | null>(null);
  if (cameraStateRef.current === null) {
    cameraStateRef.current = createViewportCameraState({
      scopeKey: sequenceViewportScopeKey,
      initialCenterBp: initialSequenceViewportCenterBp,
      webglEnabled,
      persistedWebglZoom: seqView.webglZoom,
      persistedWebglCenterBp: seqView.webglCenterBp,
      paneLayoutKey,
      paneVisibility: paneLayout?.rendererVisibility,
    });
  }

  const lastViewportCenterRef = useRef<number | null>(initialSequenceViewportCenterBp);
  const ownedWorkspaceViewerTestBridgeRef = useRef<object | null>(null);
  const pendingSequenceViewportPersistRef = useRef<PendingSequencePersist | null>(null);
  const sequenceViewportPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sequenceViewportPersistDeadlineRef = useRef(0);
  const pendingWebglCameraPersistRef = useRef<PendingWebglPersist | null>(null);
  const webglCameraPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const webglCameraPersistDeadlineRef = useRef(0);

  const flushSequenceViewportPersist = useCallback(() => {
    if (sequenceViewportPersistTimerRef.current !== null) {
      clearTimeout(sequenceViewportPersistTimerRef.current);
      sequenceViewportPersistTimerRef.current = null;
    }
    const pending = pendingSequenceViewportPersistRef.current;
    pendingSequenceViewportPersistRef.current = null;
    if (!pending || !cameraStateRef.current?.initialViewportRestoreComplete) return;
    pending.patchSeqView({ centerBp: pending.centerBp }, { debounce: true });
  }, []);

  const flushWebglCameraPersist = useCallback(() => {
    if (webglCameraPersistTimerRef.current !== null) {
      clearTimeout(webglCameraPersistTimerRef.current);
      webglCameraPersistTimerRef.current = null;
    }
    const pending = pendingWebglCameraPersistRef.current;
    pendingWebglCameraPersistRef.current = null;
    if (!pending || !cameraStateRef.current?.initialViewportRestoreComplete) return;
    pending.patchSeqView(
      { webglZoom: pending.zoom, webglCenterBp: pending.centerBp },
      { debounce: true }
    );
  }, []);

  useLayoutEffect(() => {
    const state = cameraStateRef.current!;
    if (state.scopeKey !== sequenceViewportScopeKey) {
      const next = transitionViewportCameraScope(state, {
        scopeKey: sequenceViewportScopeKey,
        initialCenterBp: initialSequenceViewportCenterBp,
        webglEnabled,
        persistedWebglZoom: seqView.webglZoom,
        persistedWebglCenterBp: seqView.webglCenterBp,
        paneLayoutKey,
        paneVisibility: paneLayout?.rendererVisibility,
      });
      cameraStateRef.current = next;
      lastViewportCenterRef.current = next.lastViewportCenterBp;
      if (focusedPaneRef) focusedPaneRef.current = null;
    }
    return () => {
      flushSequenceViewportPersist();
      flushWebglCameraPersist();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flushSequenceViewportPersist, flushWebglCameraPersist, sequenceViewportScopeKey]);

  const syncViewportTarget = useCallback(
    (target: WebGLMapHandle | null) => {
      const current = cameraStateRef.current;
      if (!current) return;
      const range = current.lastViewportRange;
      if (target && range) target.setViewport(range);
      const handoff = current.paneHandoff;
      if (target && handoff?.mapPending) {
        const handoffId = handoff.id;
        cameraStateRef.current = {
          ...current,
          applyingWebglRestoreCommand: true,
        };
        try {
          if (handoff.mapZoom != null) {
            const bounds = resolveWebglMapZoomBounds(target.getCameraZoomBounds?.());
            const zoom = clampWebglMapZoom(handoff.mapZoom, bounds);
            target.setZoom?.(zoom);
            onZoomRestored?.(zoom);
          }
          target.setViewCenter?.(handoff.centerBp - 1);
        } finally {
          const latest = cameraStateRef.current;
          if (latest) {
            const activeHandoff = latest.paneHandoff;
            const nextHandoff =
              activeHandoff && activeHandoff.id === handoffId
                ? activeHandoff.applied && !activeHandoff.sequencePending
                  ? null
                  : { ...activeHandoff, mapPending: false }
                : activeHandoff;
            cameraStateRef.current = {
              ...latest,
              applyingWebglRestoreCommand: false,
              paneHandoff: nextHandoff,
            };
          }
        }
      }
    },
    [onZoomRestored]
  );

  useLayoutEffect(() => {
    const current = cameraStateRef.current!;
    if (current.scopeKey !== sequenceViewportScopeKey) return;
    const cameraCenter = minimapRef.current?.getCameraCenter?.();
    const mapCenterBp = normalizeSequenceViewportCenterBp(
      cameraCenter == null ? seqView.webglCenterBp : cameraCenter + 1,
      sequenceLength
    );
    const rawMapZoom =
      restoreLayoutZoom && webglEnabled
        ? seqView.webglZoom
        : (minimapRef.current?.getCameraZoom?.() ?? seqView.webglZoom);
    const next = transitionViewportCameraPaneLayout(current, {
      paneLayoutKey,
      paneVisibility: paneLayout?.rendererVisibility,
      focusedPane: focusedPaneRef?.current ?? null,
      mapCenterBp,
      mapZoom: typeof rawMapZoom === 'number' ? rawMapZoom : null,
      webglEnabled,
    });
    cameraStateRef.current = next;

    const handoff = next.paneHandoff;
    if (!handoff || handoff.applied) return;
    const appliedHandoff = { ...handoff, applied: true };
    cameraStateRef.current = {
      ...next,
      paneHandoff: appliedHandoff,
      initialViewportRestoreComplete: true,
      lastViewportCenterBp: appliedHandoff.centerBp,
      latestLiveWebglCamera: null,
    };
    lastViewportCenterRef.current = appliedHandoff.centerBp;
    const target = minimapRef.current;
    if (webglEnabled && target) {
      syncViewportTarget(target);
      appliedCameraRef.current = {
        scope: sequenceViewportScopeKey,
        epoch: webglRendererReadyEpoch,
        target,
      };
      cameraStateRef.current = settleWebglCameraRestore(
        cameraStateRef.current!,
        sequenceViewportScopeKey,
        appliedHandoff.id,
        true
      );
    }

    if (sequenceViewportPersistTimerRef.current !== null) {
      clearTimeout(sequenceViewportPersistTimerRef.current);
      sequenceViewportPersistTimerRef.current = null;
    }
    if (webglCameraPersistTimerRef.current !== null) {
      clearTimeout(webglCameraPersistTimerRef.current);
      webglCameraPersistTimerRef.current = null;
    }
    pendingSequenceViewportPersistRef.current = null;
    pendingWebglCameraPersistRef.current = null;
    patchSeqView(
      {
        centerBp: appliedHandoff.centerBp,
        webglCenterBp: appliedHandoff.centerBp,
        ...(appliedHandoff.mapZoom == null ? {} : { webglZoom: appliedHandoff.mapZoom }),
      },
      { debounce: true }
    );
    if (appliedHandoff.sequencePending) {
      const handoffId = appliedHandoff.id;
      scrollToPositionWithTimeoutRef.current?.(
        appliedHandoff.centerBp,
        () => {
          const latest = cameraStateRef.current;
          const activeHandoff = latest?.paneHandoff;
          if (!latest || !activeHandoff || activeHandoff.id !== handoffId) return;
          cameraStateRef.current = {
            ...latest,
            paneHandoff: activeHandoff.mapPending
              ? { ...activeHandoff, sequencePending: false }
              : null,
          };
        },
        { animate: false, completion: 'viewer' }
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    minimapRef,
    paneLayoutKey,
    patchSeqView,
    restoreLayoutZoom,
    scrollToPositionWithTimeoutRef,
    sequenceViewportScopeKey,
    syncViewportTarget,
    webglEnabled,
    webglRendererReadyEpoch,
  ]);

  const applyCanvasDrivenMapCenter = useCallback((target: WebGLMapHandle, centerBp: number) => {
    const current = cameraStateRef.current;
    if (!current) return;
    cameraStateRef.current = {
      ...current,
      canvasToWebglCommandDepth: current.canvasToWebglCommandDepth + 1,
    };
    try {
      target.setViewCenter?.(centerBp);
    } finally {
      const latest = cameraStateRef.current;
      if (latest) {
        cameraStateRef.current = {
          ...latest,
          canvasToWebglCommandDepth: Math.max(0, latest.canvasToWebglCommandDepth - 1),
        };
      }
    }
  }, []);

  useEffect(() => {
    if (webglEnabled) syncViewportTarget(minimapRef.current);
  }, [
    minimapRef,
    sequenceViewportScopeKey,
    syncViewportTarget,
    webglEnabled,
    webglRendererReadyEpoch,
  ]);

  useEffect(
    () => () => {
      const testState = (window as unknown as { __test?: { workspaceViewer?: object } }).__test;
      const ownedBridge = ownedWorkspaceViewerTestBridgeRef.current;
      if (ownedBridge && testState?.workspaceViewer === ownedBridge) {
        delete testState.workspaceViewer;
      }
      ownedWorkspaceViewerTestBridgeRef.current = null;
    },
    []
  );

  const armSequenceViewportPersistTimer = useCallback(() => {
    if (sequenceViewportPersistTimerRef.current !== null) return;
    const tick = () => {
      const remainingMs = sequenceViewportPersistDeadlineRef.current - nowMs();
      if (remainingMs > 0) {
        sequenceViewportPersistTimerRef.current = setTimeout(tick, remainingMs);
        return;
      }
      sequenceViewportPersistTimerRef.current = null;
      flushSequenceViewportPersist();
    };
    sequenceViewportPersistTimerRef.current = setTimeout(
      tick,
      HIGH_FREQUENCY_CAMERA_PERSIST_DEBOUNCE_MS
    );
  }, [flushSequenceViewportPersist]);

  const armWebglCameraPersistTimer = useCallback(() => {
    if (webglCameraPersistTimerRef.current !== null) return;
    const tick = () => {
      const remainingMs = webglCameraPersistDeadlineRef.current - nowMs();
      if (remainingMs > 0) {
        webglCameraPersistTimerRef.current = setTimeout(tick, remainingMs);
        return;
      }
      webglCameraPersistTimerRef.current = null;
      flushWebglCameraPersist();
    };
    webglCameraPersistTimerRef.current = setTimeout(
      tick,
      HIGH_FREQUENCY_CAMERA_PERSIST_DEBOUNCE_MS
    );
  }, [flushWebglCameraPersist]);

  const scheduleSequenceViewportPersist = useCallback(
    (centerBp: number) => {
      if (!cameraStateRef.current?.initialViewportRestoreComplete) return;
      pendingSequenceViewportPersistRef.current = { centerBp, patchSeqView };
      sequenceViewportPersistDeadlineRef.current =
        nowMs() + HIGH_FREQUENCY_CAMERA_PERSIST_DEBOUNCE_MS;
      armSequenceViewportPersistTimer();
    },
    [armSequenceViewportPersistTimer, patchSeqView]
  );

  const scheduleWebglCameraPersist = useCallback(
    (centerBp: number, zoom: number) => {
      if (!cameraStateRef.current?.initialViewportRestoreComplete || !Number.isFinite(zoom)) return;
      pendingWebglCameraPersistRef.current = { centerBp, zoom, patchSeqView };
      webglCameraPersistDeadlineRef.current = nowMs() + HIGH_FREQUENCY_CAMERA_PERSIST_DEBOUNCE_MS;
      armWebglCameraPersistTimer();
    },
    [armWebglCameraPersistTimer, patchSeqView]
  );

  const persistSequenceViewport = useCallback(
    (centerBp: number) => {
      scheduleSequenceViewportPersist(centerBp);
    },
    [scheduleSequenceViewportPersist]
  );

  useEffect(() => {
    const current = cameraStateRef.current;
    if (!current || current.initialViewportRestoreComplete) return;

    const savedCenter = normalizeSequenceViewportCenterBp(seqView.centerBp, sequenceLength);
    if (savedCenter == null) {
      cameraStateRef.current = { ...current, initialViewportRestoreComplete: true };
      return;
    }

    cameraStateRef.current = { ...current, lastViewportCenterBp: savedCenter };
    lastViewportCenterRef.current = savedCenter;
    const restoreTimer = setTimeout(() => {
      const latest = cameraStateRef.current;
      if (!latest || latest.initialViewportRestoreComplete) return;

      scrollToPositionWithTimeoutRef.current?.(
        savedCenter,
        () => {
          const afterScroll = cameraStateRef.current;
          if (!afterScroll || afterScroll.scopeKey !== sequenceViewportScopeKey) return;
          cameraStateRef.current = { ...afterScroll, initialViewportRestoreComplete: true };
        },
        { animate: false }
      );
    }, 0);

    return () => clearTimeout(restoreTimer);
  }, [scrollToPositionWithTimeoutRef, sequenceLength, sequenceViewportScopeKey, seqView.centerBp]);

  useEffect(() => {
    const current = cameraStateRef.current;
    if (!current) return;
    if (!webglEnabled) {
      cameraStateRef.current = beginWebglCameraRestore(current, sequenceViewportScopeKey, false);
      return;
    }
    const applied = appliedCameraRef.current;
    if (
      applied?.scope === sequenceViewportScopeKey &&
      applied.epoch === webglRendererReadyEpoch &&
      applied.target === minimapRef.current
    )
      return;
    const handoff = current.paneHandoff;
    const { savedZoom, savedCenterBp } = resolveWebglRestoreTarget(current, {
      webglZoom: seqView.webglZoom,
      webglCenterBp: seqView.webglCenterBp,
    });
    if (savedZoom == null && savedCenterBp == null) {
      cameraStateRef.current = beginWebglCameraRestore(current, sequenceViewportScopeKey, false);
      return;
    }
    cameraStateRef.current = beginWebglCameraRestore(current, sequenceViewportScopeKey, true);
    let active = true;
    const raf = requestAnimationFrame(() => {
      if (!active) return;
      const latest = cameraStateRef.current;
      if (!latest || latest.scopeKey !== sequenceViewportScopeKey) return;
      if (latest.webglRestoreCancelled) {
        cameraStateRef.current = cancelWebglCameraRestoreState(latest, false);
        return;
      }
      const map = minimapRef.current;
      cameraStateRef.current = {
        ...latest,
        applyingWebglRestoreCommand: true,
      };
      try {
        if (savedZoom != null) {
          const bounds = resolveWebglMapZoomBounds(map?.getCameraZoomBounds?.());
          map?.setZoom?.(clampWebglMapZoom(savedZoom, bounds));
        }
        if (savedCenterBp != null) map?.setViewCenter?.(Math.max(0, savedCenterBp - 1));
        if (map)
          appliedCameraRef.current = {
            scope: sequenceViewportScopeKey,
            epoch: webglRendererReadyEpoch,
            target: map,
          };
      } finally {
        const postApply = cameraStateRef.current;
        if (postApply) {
          const clearedApply = { ...postApply, applyingWebglRestoreCommand: false };
          cameraStateRef.current = clearedApply.webglRestoreCancelled
            ? cancelWebglCameraRestoreState(clearedApply, false)
            : settleWebglCameraRestore(
                clearedApply,
                sequenceViewportScopeKey,
                handoff?.id ?? null,
                map !== null
              );
        }
      }
    });
    return () => {
      active = false;
      cancelAnimationFrame(raf);
      const latest = cameraStateRef.current;
      if (
        latest &&
        latest.webglCameraRestoreStatus.scopeKey === sequenceViewportScopeKey &&
        latest.webglCameraRestoreStatus.phase === 'running'
      ) {
        cameraStateRef.current = {
          ...latest,
          webglCameraRestoreStatus: {
            ...latest.webglCameraRestoreStatus,
            phase: 'cancelled',
          },
        };
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sequenceViewportScopeKey, webglEnabled, webglRendererReadyEpoch, paneLayoutKey]);

  const cancelWebglCameraRestore = useCallback(() => {
    const current = cameraStateRef.current;
    if (!current) return;
    cameraStateRef.current = cancelWebglCameraRestoreState(current, true);
  }, []);

  const handleWebglMapCameraChange = useCallback(
    (centerBp: number, reason: 'scroll' | 'zoom', zoom: number) => {
      const seqLen = sequenceLength;
      const current = cameraStateRef.current;
      if (seqLen <= 0 || !current) return;
      if (current.applyingWebglRestoreCommand) return;
      if (current.canvasToWebglCommandDepth > 0) return;

      const afterCancel = cancelWebglCameraRestoreState(current, false);
      const centerBio = Math.max(1, Math.min(seqLen, Math.round(centerBp) + 1));

      cameraStateRef.current =
        Number.isFinite(zoom) && zoom > 0
          ? {
              ...afterCancel,
              latestLiveWebglCamera: {
                scopeKey: sequenceViewportScopeKey,
                centerBp: centerBio,
                zoom,
              },
            }
          : afterCancel;

      scheduleWebglCameraPersist(centerBio, zoom);

      if (!shouldSyncCanvasCenterFromWebGL({ reason, isWebglSyncLocked })) return;
      cameraStateRef.current = {
        ...cameraStateRef.current,
        lastViewportCenterBp: centerBio,
      };
      lastViewportCenterRef.current = centerBio;
      persistSequenceViewport(centerBio);

      const started = beginWebglDrivenCanvasScroll(cameraStateRef.current, centerBio);
      cameraStateRef.current = started.state;
      try {
        scrollActiveSequenceViewerToBiologicalPosition(centerBio, { continuousCircular: true });
      } finally {
        if (cameraStateRef.current) {
          cameraStateRef.current = endWebglDrivenCanvasScrollSync(
            cameraStateRef.current,
            started.commandId
          );
        }
      }
    },
    [
      isWebglSyncLocked,
      persistSequenceViewport,
      scheduleWebglCameraPersist,
      scrollActiveSequenceViewerToBiologicalPosition,
      sequenceLength,
      sequenceViewportScopeKey,
    ]
  );

  const handleViewportChange = useCallback(
    (range: ViewportRange, source: ViewportChangeSource = 'scroll') => {
      const current = cameraStateRef.current;
      if (!current) return;
      const previousRange = current.lastViewportRange;
      cameraStateRef.current = { ...current, lastViewportRange: range };
      if (
        !previousRange ||
        previousRange.start !== range.start ||
        previousRange.end !== range.end ||
        Boolean(previousRange.wraps) !== Boolean(range.wraps)
      ) {
        minimapRef.current?.setViewport(range);
      }
      const seqLen = sequenceLength;
      if (seqLen <= 0) return;

      const gappedSeq =
        coordinateSpace?.mode === 'gapped' ? coordinateSpace?.gappedSequence : undefined;
      const colToBio = (col: number): number =>
        gappedSeq ? gappedToBioClamped(col, gappedSeq) : col + 1;
      const centerBio =
        typeof range.centerColumn === 'number' && Number.isFinite(range.centerColumn)
          ? colToBio(Math.round(range.centerColumn))
          : viewportCenterBpFromRange(range, seqLen, colToBio);
      if (centerBio == null) return;

      const latest = cameraStateRef.current;
      const handoff = latest.paneHandoff;
      if (handoff?.sequencePending || paneLayout?.rendererVisibility === 'map') return;

      let stateForSync = latest;
      if (!stateForSync.initialViewportRestoreComplete) {
        if (source !== 'scroll') return;
        stateForSync = { ...stateForSync, initialViewportRestoreComplete: true };
      }

      const echoCheck = consumeWebglDrivenCanvasEcho(stateForSync, centerBio, source);
      cameraStateRef.current = {
        ...echoCheck.state,
        lastViewportCenterBp: centerBio,
      };
      lastViewportCenterRef.current = centerBio;
      persistSequenceViewport(centerBio);
      if (
        shouldSyncViewportCenterToWebGL({
          source,
          isWebglSyncLocked,
          isWebglDrivenEcho: echoCheck.isWebglDrivenEcho,
        })
      ) {
        const target = minimapRef.current;
        if (target) applyCanvasDrivenMapCenter(target, centerBio - 1);
      }

      const w = window as Window & {
        __webglFireCameraChange?: (r: 'scroll' | 'zoom') => void;
        __test?: {
          workspaceViewer?: {
            getLastViewportCenterBp: () => number | null;
            getLastViewportRange: () => { start: number; end: number; wraps?: boolean } | null;
            setViewport: (range: { start: number; end: number; wraps?: boolean }) => void;
            scrollToBp: (bp: number) => void;
            getSequenceLength: () => number;
            getCircular: () => boolean;
            getWebglCameraZoom: () => number | null;
            getWebglCameraZoomBounds: () => { min: number; max: number } | null;
            getWebglCameraCenter: () => number | null;
            setWebglCameraZoom: (zoom: number) => void;
            getWebglCameraRestoreStatus: () => WebglCameraRestoreStatus;
            isInitialViewportRestoreComplete: () => boolean;
            getWebglMorph: () => number;
            setWebglMorph: (morph: number) => void;
            getMinimapHeights: () => { pane: number; geometry: number };
            setMinimapHeights: (h: { pane?: number; geometry?: number }) => void;
            getLastSequenceNavigation: () => {
              position: number;
              mode: SequenceViewMode;
              usedImperative2d: boolean;
              hadSequenceViewerRef: boolean;
              continuousCircular: boolean;
            } | null;
          };
        };
      };
      if (w.__test) {
        const previousBridge = w.__test.workspaceViewer as
          | (Record<string, unknown> & {
              setViewport?: (range: { start: number; end: number; wraps?: boolean }) => void;
            })
          | undefined;
        const bridge = {
          ...previousBridge,
          getLastViewportCenterBp: () => lastViewportCenterRef.current,
          getLastViewportRange: () => ({
            start: range.start,
            end: range.end,
            ...(range.wraps ? { wraps: true } : {}),
          }),
          setViewport:
            previousBridge?.setViewport ??
            ((nextRange: { start: number; end: number; wraps?: boolean }) => {
              const target = minimapRef.current;
              if (!target) return;
              target.setViewport(nextRange);
              const nextCenter = viewportCenterBpFromRange(nextRange, sequenceLength);
              if (cameraStateRef.current) {
                cameraStateRef.current = {
                  ...cameraStateRef.current,
                  lastViewportCenterBp: nextCenter,
                };
              }
              lastViewportCenterRef.current = nextCenter;
            }),
          scrollToBp: (bp: number) => {
            scrollActiveSequenceViewerToBiologicalPosition(bp);
          },
          getSequenceLength: () => sequenceLength,
          getCircular: () => circular,
          getWebglCameraZoom: () => minimapRef.current?.getCameraZoom?.() ?? null,
          getWebglCameraZoomBounds: () => minimapRef.current?.getCameraZoomBounds?.() ?? null,
          getWebglCameraCenter: () => minimapRef.current?.getCameraCenter?.() ?? null,
          setWebglCameraZoom: (zoom: number) => {
            minimapRef.current?.setZoom?.(zoom);
            w.__webglFireCameraChange?.('zoom');
          },
          getWebglCameraRestoreStatus: () => ({
            ...(cameraStateRef.current?.webglCameraRestoreStatus ?? {
              scopeKey: sequenceViewportScopeKey,
              phase: 'not-needed' as const,
              appliedFrames: 0,
            }),
          }),
          isInitialViewportRestoreComplete: () =>
            cameraStateRef.current?.initialViewportRestoreComplete ?? true,
          getWebglMorph: () => morphToCircleRef.current,
          setWebglMorph: (morph: number) => handleMorphToCircleChangeRef.current(morph),
          getMinimapHeights: () => ({
            pane: minimapRawSizingRef.current.paneHeightRaw,
            geometry: minimapRawSizingRef.current.geometryHeightRaw,
          }),
          setMinimapHeights,
          getLastSequenceNavigation: () => lastSequenceNavigationRef.current,
        };
        w.__test.workspaceViewer = bridge;
        ownedWorkspaceViewerTestBridgeRef.current = bridge;
      }
    },
    [
      applyCanvasDrivenMapCenter,
      circular,
      coordinateSpace,
      handleMorphToCircleChangeRef,
      isWebglSyncLocked,
      lastSequenceNavigationRef,
      minimapRawSizingRef,
      minimapRef,
      morphToCircleRef,
      paneLayout?.rendererVisibility,
      persistSequenceViewport,
      scrollActiveSequenceViewerToBiologicalPosition,
      sequenceLength,
      sequenceViewportScopeKey,
      setMinimapHeights,
    ]
  );

  return {
    lastViewportCenterRef,
    syncViewportTarget,
    handleWebglMapCameraChange,
    handleViewportChange,
    cancelWebglCameraRestore,
  };
}
