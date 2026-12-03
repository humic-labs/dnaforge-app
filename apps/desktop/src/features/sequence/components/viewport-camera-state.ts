import type { ViewportChangeSource, ViewportRange } from '@waypoint/workspace-editor';

export type ViewportCameraRestorePhase = 'not-needed' | 'running' | 'settled' | 'cancelled';

export interface WebglCameraRestoreStatus {
  scopeKey: string;
  phase: ViewportCameraRestorePhase;
  appliedFrames: number;
}

export interface PaneViewportHandoff {
  id: number;
  centerBp: number;
  mapZoom: number | null;
  sequencePending: boolean;
  mapPending: boolean;
  applied: boolean;
}

export interface LiveWebglCameraSnapshot {
  scopeKey: string;
  centerBp: number;
  zoom: number | null;
}

export interface PendingWebglDrivenCanvasEcho {
  targetCenterBp: number;
  commandId: number;
  inFlightSyncDepth: number;
}

export interface ViewportCameraState {
  scopeKey: string;
  initialLegacyWebglCenterBp: number | null;
  initialViewportRestoreComplete: boolean;
  lastViewportCenterBp: number | null;
  lastViewportRange: ViewportRange | null;
  latestLiveWebglCamera: LiveWebglCameraSnapshot | null;
  paneLayoutKey: string | null;
  paneVisibility: 'sequence' | 'map' | 'both' | undefined;
  paneHandoff: PaneViewportHandoff | null;
  webglCameraRestoreStatus: WebglCameraRestoreStatus;
  webglRestoreCancelled: boolean;
  applyingWebglRestoreCommand: boolean;
  canvasToWebglCommandDepth: number;
  nextCommandId: number;
  pendingWebglDrivenCanvasEcho: PendingWebglDrivenCanvasEcho | null;
}

export interface ViewportCameraScopeInit {
  scopeKey: string;
  initialCenterBp: number | null;
  webglEnabled: boolean;
  persistedWebglZoom: number | null | undefined;
  persistedWebglCenterBp: number | null | undefined;
  paneLayoutKey: string | null;
  paneVisibility: 'sequence' | 'map' | 'both' | undefined;
}

function initialWebglRestorePhase(
  webglEnabled: boolean,
  persistedWebglZoom: number | null | undefined,
  persistedWebglCenterBp: number | null | undefined
): ViewportCameraRestorePhase {
  return webglEnabled && (persistedWebglZoom != null || persistedWebglCenterBp != null)
    ? 'running'
    : 'not-needed';
}

export function createViewportCameraState(input: ViewportCameraScopeInit): ViewportCameraState {
  return {
    scopeKey: input.scopeKey,
    initialLegacyWebglCenterBp: input.initialCenterBp,
    initialViewportRestoreComplete: input.initialCenterBp == null,
    lastViewportCenterBp: input.initialCenterBp,
    lastViewportRange: null,
    latestLiveWebglCamera: null,
    paneLayoutKey: input.paneLayoutKey,
    paneVisibility: input.paneVisibility,
    paneHandoff: null,
    webglCameraRestoreStatus: {
      scopeKey: input.scopeKey,
      phase: initialWebglRestorePhase(
        input.webglEnabled,
        input.persistedWebglZoom,
        input.persistedWebglCenterBp
      ),
      appliedFrames: 0,
    },
    webglRestoreCancelled: false,
    applyingWebglRestoreCommand: false,
    canvasToWebglCommandDepth: 0,
    nextCommandId: 1,
    pendingWebglDrivenCanvasEcho: null,
  };
}

export function transitionViewportCameraScope(
  previous: ViewportCameraState,
  input: ViewportCameraScopeInit
): ViewportCameraState {
  return {
    ...createViewportCameraState(input),
    nextCommandId: previous.nextCommandId,
  };
}

export interface PaneLayoutTransitionInput {
  paneLayoutKey: string | null;
  paneVisibility: 'sequence' | 'map' | 'both' | undefined;
  focusedPane: 'sequence' | 'map' | null;
  mapCenterBp: number | null;
  mapZoom: number | null;
  webglEnabled: boolean;
}

export function transitionViewportCameraPaneLayout(
  state: ViewportCameraState,
  input: PaneLayoutTransitionInput
): ViewportCameraState {
  if (
    input.paneLayoutKey === null ||
    state.paneLayoutKey === null ||
    state.paneLayoutKey === input.paneLayoutKey
  ) {
    return {
      ...state,
      paneLayoutKey: input.paneLayoutKey,
      paneVisibility: input.paneVisibility,
    };
  }
  const owner =
    state.paneVisibility === 'both' ? (input.focusedPane ?? 'sequence') : state.paneVisibility;
  const centerBp =
    owner === 'map'
      ? (input.mapCenterBp ?? state.lastViewportCenterBp)
      : (state.lastViewportCenterBp ?? input.mapCenterBp);
  const validZoom =
    typeof input.mapZoom === 'number' && Number.isFinite(input.mapZoom) && input.mapZoom > 0
      ? input.mapZoom
      : null;
  const handoffId = state.nextCommandId;
  const paneHandoff: PaneViewportHandoff | null =
    centerBp == null
      ? null
      : {
          id: handoffId,
          centerBp,
          mapZoom: validZoom,
          sequencePending: input.paneVisibility !== 'map',
          mapPending: input.webglEnabled,
          applied: false,
        };
  return {
    ...state,
    nextCommandId: paneHandoff ? handoffId + 1 : state.nextCommandId,
    paneLayoutKey: input.paneLayoutKey,
    paneVisibility: input.paneVisibility,
    paneHandoff,
    pendingWebglDrivenCanvasEcho: null,
  };
}

export function resolveWebglRestoreTarget(
  state: ViewportCameraState,
  persisted: { webglZoom: number | null | undefined; webglCenterBp: number | null | undefined }
): { savedZoom: number | null | undefined; savedCenterBp: number | null | undefined } {
  const handoff = state.paneHandoff;
  const liveCamera =
    state.latestLiveWebglCamera?.scopeKey === state.scopeKey ? state.latestLiveWebglCamera : null;
  const savedZoom = handoff?.mapZoom ?? liveCamera?.zoom ?? persisted.webglZoom;
  const mapOwnsItsCamera = savedZoom != null || persisted.webglCenterBp != null;
  const savedCenterBp =
    handoff?.centerBp ??
    liveCamera?.centerBp ??
    (mapOwnsItsCamera ? persisted.webglCenterBp : state.initialLegacyWebglCenterBp);
  return { savedZoom, savedCenterBp };
}

export function beginWebglCameraRestore(
  state: ViewportCameraState,
  scopeKey: string,
  needed: boolean
): ViewportCameraState {
  return {
    ...state,
    webglRestoreCancelled: false,
    webglCameraRestoreStatus: {
      scopeKey,
      phase: needed ? 'running' : 'not-needed',
      appliedFrames: 0,
    },
  };
}

export function completeMapHandoff(
  state: ViewportCameraState,
  handoffId: number
): ViewportCameraState {
  const handoff = state.paneHandoff;
  if (!handoff || handoff.id !== handoffId) return state;
  return {
    ...state,
    paneHandoff:
      handoff.applied && !handoff.sequencePending ? null : { ...handoff, mapPending: false },
    latestLiveWebglCamera: {
      scopeKey: state.scopeKey,
      centerBp: handoff.centerBp,
      zoom: handoff.mapZoom,
    },
  };
}

export function settleWebglCameraRestore(
  state: ViewportCameraState,
  scopeKey: string,
  handoffId: number | null,
  mapAttached: boolean
): ViewportCameraState {
  const completed =
    mapAttached && handoffId !== null ? completeMapHandoff(state, handoffId) : state;
  return {
    ...completed,
    webglCameraRestoreStatus: {
      scopeKey,
      phase: 'settled',
      appliedFrames: 1,
    },
  };
}

export function cancelWebglCameraRestoreState(
  state: ViewportCameraState,
  clearHandoff: boolean
): ViewportCameraState {
  const nextStatus: WebglCameraRestoreStatus =
    state.webglCameraRestoreStatus.phase === 'running'
      ? { ...state.webglCameraRestoreStatus, phase: 'cancelled' }
      : state.webglCameraRestoreStatus;
  return {
    ...state,
    paneHandoff: clearHandoff ? null : state.paneHandoff,
    webglRestoreCancelled: true,
    webglCameraRestoreStatus: nextStatus,
  };
}

export function beginWebglDrivenCanvasScroll(
  state: ViewportCameraState,
  targetCenterBp: number
): { state: ViewportCameraState; commandId: number } {
  const commandId = state.nextCommandId;
  const activeDepth = state.pendingWebglDrivenCanvasEcho?.inFlightSyncDepth ?? 0;
  return {
    commandId,
    state: {
      ...state,
      nextCommandId: commandId + 1,
      pendingWebglDrivenCanvasEcho: {
        targetCenterBp,
        commandId,
        inFlightSyncDepth: activeDepth + 1,
      },
    },
  };
}

export function endWebglDrivenCanvasScrollSync(
  state: ViewportCameraState,
  commandId: number
): ViewportCameraState {
  const pending = state.pendingWebglDrivenCanvasEcho;
  if (!pending || pending.commandId !== commandId) return state;
  return {
    ...state,
    pendingWebglDrivenCanvasEcho: {
      ...pending,
      inFlightSyncDepth: Math.max(0, pending.inFlightSyncDepth - 1),
    },
  };
}

export function consumeWebglDrivenCanvasEcho(
  state: ViewportCameraState,
  centerBp: number,
  source: ViewportChangeSource
): { state: ViewportCameraState; isWebglDrivenEcho: boolean } {
  const pending = state.pendingWebglDrivenCanvasEcho;
  if (!pending) return { state, isWebglDrivenEcho: false };
  if (pending.inFlightSyncDepth > 0) {
    return { state, isWebglDrivenEcho: true };
  }
  if (source === 'scroll' && Math.abs(centerBp - pending.targetCenterBp) <= 1) {
    return {
      state: { ...state, pendingWebglDrivenCanvasEcho: null },
      isWebglDrivenEcho: true,
    };
  }
  return {
    state: { ...state, pendingWebglDrivenCanvasEcho: null },
    isWebglDrivenEcho: false,
  };
}
