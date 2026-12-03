// @vitest-environment node

import { describe, expect, it } from 'vitest';
import {
  beginWebglCameraRestore,
  beginWebglDrivenCanvasScroll,
  cancelWebglCameraRestoreState,
  completeMapHandoff,
  consumeWebglDrivenCanvasEcho,
  createViewportCameraState,
  endWebglDrivenCanvasScrollSync,
  resolveWebglRestoreTarget,
  settleWebglCameraRestore,
  transitionViewportCameraPaneLayout,
  transitionViewportCameraScope,
} from './viewport-camera-state';

describe('viewport-camera-state', () => {
  it('resets range, live camera, and handoff cleanly across document scopes', () => {
    let state = createViewportCameraState({
      scopeKey: 'doc-a.gb',
      initialCenterBp: 500,
      webglEnabled: true,
      persistedWebglZoom: 4,
      persistedWebglCenterBp: 500,
      paneLayoutKey: 'both:right',
      paneVisibility: 'both',
    });
    state = {
      ...state,
      initialViewportRestoreComplete: true,
      lastViewportRange: { start: 100, end: 200 },
      latestLiveWebglCamera: { scopeKey: 'doc-a.gb', centerBp: 750, zoom: 8 },
    };

    const next = transitionViewportCameraScope(state, {
      scopeKey: 'doc-b.gb',
      initialCenterBp: 120,
      webglEnabled: true,
      persistedWebglZoom: null,
      persistedWebglCenterBp: null,
      paneLayoutKey: 'sequence:right',
      paneVisibility: 'sequence',
    });

    expect(next.scopeKey).toBe('doc-b.gb');
    expect(next.initialViewportRestoreComplete).toBe(false);
    expect(next.lastViewportCenterBp).toBe(120);
    expect(next.lastViewportRange).toBeNull();
    expect(next.latestLiveWebglCamera).toBeNull();
    expect(next.paneHandoff).toBeNull();
    expect(next.webglCameraRestoreStatus).toEqual({
      scopeKey: 'doc-b.gb',
      phase: 'not-needed',
      appliedFrames: 0,
    });
  });

  it('builds a pane handoff from the active owner and settles after one restore frame', () => {
    const initial = createViewportCameraState({
      scopeKey: 'doc-a.gb',
      initialCenterBp: 300,
      webglEnabled: true,
      persistedWebglZoom: 2,
      persistedWebglCenterBp: 900,
      paneLayoutKey: 'both:right',
      paneVisibility: 'both',
    });
    const handed = transitionViewportCameraPaneLayout(initial, {
      paneLayoutKey: 'both:bottom',
      paneVisibility: 'both',
      focusedPane: 'map',
      mapCenterBp: 950,
      mapZoom: 6,
      webglEnabled: true,
    });

    expect(handed.paneHandoff).toMatchObject({
      centerBp: 950,
      mapZoom: 6,
      sequencePending: true,
      mapPending: true,
    });
    expect(resolveWebglRestoreTarget(handed, { webglZoom: 2, webglCenterBp: 900 })).toEqual({
      savedZoom: 6,
      savedCenterBp: 950,
    });

    const running = beginWebglCameraRestore(handed, 'doc-a.gb', true);
    expect(running.webglCameraRestoreStatus).toEqual({
      scopeKey: 'doc-a.gb',
      phase: 'running',
      appliedFrames: 0,
    });

    const settled = settleWebglCameraRestore(running, 'doc-a.gb', handed.paneHandoff!.id, true);
    expect(settled.webglCameraRestoreStatus).toEqual({
      scopeKey: 'doc-a.gb',
      phase: 'settled',
      appliedFrames: 1,
    });
    expect(settled.paneHandoff?.mapPending).toBe(false);
    expect(settled.paneHandoff?.sequencePending).toBe(true);
  });

  it('keeps a completed map handoff as the restore target after the handoff clears', () => {
    const initial = createViewportCameraState({
      scopeKey: 'doc-a.gb',
      initialCenterBp: null,
      webglEnabled: false,
      persistedWebglZoom: 2.5,
      persistedWebglCenterBp: 1200,
      paneLayoutKey: 'sequence:right',
      paneVisibility: 'sequence',
    });
    const handed = transitionViewportCameraPaneLayout(
      { ...initial, lastViewportCenterBp: 213 },
      {
        paneLayoutKey: 'map:right',
        paneVisibility: 'map',
        focusedPane: null,
        mapCenterBp: 1200,
        mapZoom: 2.5,
        webglEnabled: true,
      }
    );
    const applied = { ...handed, paneHandoff: { ...handed.paneHandoff!, applied: true } };

    const completed = completeMapHandoff(applied, applied.paneHandoff.id);

    expect(completed.paneHandoff).toBeNull();
    expect(resolveWebglRestoreTarget(completed, { webglZoom: 2.5, webglCenterBp: 1200 })).toEqual({
      savedZoom: 2.5,
      savedCenterBp: 213,
    });
  });

  it('cancels a running WebGL restore and preserves cancellation', () => {
    const base = createViewportCameraState({
      scopeKey: 'doc-a.gb',
      initialCenterBp: null,
      webglEnabled: true,
      persistedWebglZoom: 3,
      persistedWebglCenterBp: 100,
      paneLayoutKey: null,
      paneVisibility: undefined,
    });
    const running = beginWebglCameraRestore(base, 'doc-a.gb', true);
    const cancelled = cancelWebglCameraRestoreState(running, true);
    expect(cancelled.webglRestoreCancelled).toBe(true);
    expect(cancelled.webglCameraRestoreStatus.phase).toBe('cancelled');
  });

  it('suppresses WebGL-driven canvas echoes by source command instead of a wall-clock timeout', () => {
    const base = createViewportCameraState({
      scopeKey: 'doc-a.gb',
      initialCenterBp: null,
      webglEnabled: true,
      persistedWebglZoom: null,
      persistedWebglCenterBp: null,
      paneLayoutKey: null,
      paneVisibility: undefined,
    });
    const started = beginWebglDrivenCanvasScroll(base, 400);
    const syncEcho = consumeWebglDrivenCanvasEcho(started.state, 400, 'scroll');
    expect(syncEcho.isWebglDrivenEcho).toBe(true);

    const afterSync = endWebglDrivenCanvasScrollSync(syncEcho.state, started.commandId);
    const matchingAsyncEcho = consumeWebglDrivenCanvasEcho(afterSync, 400, 'scroll');
    expect(matchingAsyncEcho.isWebglDrivenEcho).toBe(true);
    expect(matchingAsyncEcho.state.pendingWebglDrivenCanvasEcho).toBeNull();

    const userScroll = consumeWebglDrivenCanvasEcho(matchingAsyncEcho.state, 400, 'scroll');
    expect(userScroll.isWebglDrivenEcho).toBe(false);

    const startedSecond = beginWebglDrivenCanvasScroll(base, 400);
    const afterSecondSync = endWebglDrivenCanvasScrollSync(
      startedSecond.state,
      startedSecond.commandId
    );
    const distinctUserScroll = consumeWebglDrivenCanvasEcho(afterSecondSync, 950, 'scroll');
    expect(distinctUserScroll.isWebglDrivenEcho).toBe(false);
    expect(distinctUserScroll.state.pendingWebglDrivenCanvasEcho).toBeNull();
  });
});
