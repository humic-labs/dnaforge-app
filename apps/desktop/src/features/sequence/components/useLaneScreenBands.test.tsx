import { act, renderHook } from '@testing-library/react';
import type { RefObject } from 'react';
import type { TrackStack } from '@waypoint/genome-data';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IndexedGenomeTileNativeMapHandle } from './IndexedGenomeTileNativeMap';
import { useLaneScreenBands, usePresentedLaneLayout } from './useLaneScreenBands';

describe('useLaneScreenBands', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the presented renderer projection used to align the lane gutter', () => {
    vi.useFakeTimers();
    const getLaneScreenSnapshot = vi.fn(() => ({
      overlayLayout: {
        offset: 20,
        totalHeight: 100,
        annotationHeight: 40,
        fwdStrandTop: 60,
        revStrandBottom: 100,
        trackScrollTop: 0,
      },
      trackScreenBounds: {
        pileup: { topPx: 120, heightPx: 80, scrollsVertically: true },
      },
      annotationOverlay: {
        annotationSearchFocusResolvedTrackId: 'mRNA',
        annotationSearchFocusResolvedCanonicalIdentity: 'ENST00000456328.2',
        annotationSearchFocusPresentationLane: 3,
      },
    }));
    const getRendererDebugSnapshot = vi.fn(() => {
      throw new Error('the DOM gutter must not materialize the forensic renderer snapshot');
    });
    const listeners = new Set<() => void>();
    const unsubscribe = vi.fn();
    const requestRender = vi.fn();
    const webglRef = {
      current: {
        requestRender,
        subscribeToPresentedFrames: (listener: () => void) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
            unsubscribe();
          };
        },
        getLinearRenderer: () => ({
          getLaneScreenSnapshot,
          getRendererDebugSnapshot,
        }),
      },
    } as unknown as RefObject<IndexedGenomeTileNativeMapHandle | null>;

    const { result, unmount } = renderHook(() => useLaneScreenBands(webglRef));

    expect(result.current.reference).toEqual({ topPx: 20, heightPx: 100 });
    expect(result.current.dataBounds.pileup).toEqual({ topPx: 120, heightPx: 80 });
    expect(result.current.annotationSearchFocusPresentation).toEqual({
      trackId: 'mRNA',
      canonicalIdentity: 'ENST00000456328.2',
      lane: 3,
    });
    expect(getLaneScreenSnapshot).toHaveBeenCalledTimes(1);
    expect(getRendererDebugSnapshot).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(getLaneScreenSnapshot).toHaveBeenCalledTimes(1);
    expect(requestRender).toHaveBeenCalledOnce();
    act(() => {
      for (const listener of listeners) listener();
    });
    expect(getLaneScreenSnapshot).toHaveBeenCalledTimes(2);
    expect(getRendererDebugSnapshot).not.toHaveBeenCalled();

    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(listeners.size).toBe(0);
  });

  it('publishes the installed track stack and its measured bounds together when the canvas presents', () => {
    const first: TrackStack = [];
    const second: TrackStack = [];
    const installed = { current: first };
    const listeners = new Set<() => void>();
    let trackId = 'first';
    const map = {
      current: {
        requestRender: vi.fn(),
        subscribeToPresentedFrames(listener: () => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        getLinearRenderer: () => ({
          getLaneScreenSnapshot: () => ({
            trackScreenBounds: {
              [trackId]: { topPx: 58, heightPx: 138, scrollsVertically: true },
            },
          }),
        }),
      },
    } as unknown as RefObject<IndexedGenomeTileNativeMapHandle | null>;
    const present = () =>
      act(() => {
        for (const notify of listeners) notify();
      });
    const { result, rerender } = renderHook(() => usePresentedLaneLayout(map, 1, installed));
    present();
    expect(result.current.stack).toBe(first);
    installed.current = second;
    trackId = 'second';
    rerender();
    expect(result.current.stack).toBe(first);
    expect(result.current.bands.dataBounds.first?.heightPx).toBe(138);
    present();
    expect(result.current.stack).toBe(second);
    expect(result.current.bands.dataBounds.second?.heightPx).toBe(138);
    expect(result.current.bands.dataBounds.first).toBeUndefined();
  });
});
