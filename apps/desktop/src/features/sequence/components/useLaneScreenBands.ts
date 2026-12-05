import { useEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { TrackStack } from '@waypoint/genome-data';

import type { IndexedGenomeTileNativeMapHandle } from './IndexedGenomeTileNativeMap';
import { normalizeLaneScreenBands, type LaneScreenBands } from './lane-screen-bands';

const EMPTY: LaneScreenBands = { dataBounds: {} };

function bandKey(v?: { topPx: number; heightPx: number }): string {
  return v ? `${Math.round(v.topPx)}:${Math.round(v.heightPx)}` : '-';
}

function bandsKey(b: LaneScreenBands): string {
  const data = Object.entries(b.dataBounds)
    .map(([id, v]) => `${id}=${bandKey(v)}`)
    .sort()
    .join(',');
  const focus = b.annotationSearchFocusPresentation;
  const focusKey = focus ? `${focus.trackId}:${focus.canonicalIdentity}:${focus.lane}` : '-';
  return `r${bandKey(b.reference)}|a${bandKey(b.annotation)}|s${bandKey(b.sequence)}|f${focusKey}|${data}`;
}

export function usePresentedLaneLayout(
  webglRef: RefObject<IndexedGenomeTileNativeMapHandle | null>,
  rendererEpoch = 0,
  installedStack?: RefObject<TrackStack | undefined>
) {
  const [layout, setLayout] = useState<{ bands: LaneScreenBands; stack?: TrackStack }>({
    bands: EMPTY,
  });
  const last = useRef<{ key: string; stack?: TrackStack } | null>(null);

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    let retryFrame: number | null = null;
    let disposed = false;
    const read = (map: IndexedGenomeTileNativeMapHandle, presented = false) => {
      if (disposed) return;
      const renderer = map.getLinearRenderer?.();
      const snap = renderer?.getLaneScreenSnapshot?.();
      if (!snap) return;
      const next = normalizeLaneScreenBands(snap);
      const key = bandsKey(next);
      const stack = installedStack?.current;
      if (key !== last.current?.key || stack !== last.current?.stack) {
        last.current = { key, stack };
        const update = () => setLayout({ bands: next, stack });
        if (presented) flushSync(update);
        else update();
      }
    };
    const attach = () => {
      if (disposed) return;
      const map = webglRef.current;
      if (!map) {
        retryFrame = requestAnimationFrame(attach);
        return;
      }
      unsubscribe = map.subscribeToPresentedFrames(() => read(map, true));
      if (!installedStack) read(map);
      map.requestRender();
    };
    attach();
    return () => {
      disposed = true;
      if (retryFrame !== null) cancelAnimationFrame(retryFrame);
      unsubscribe?.();
    };
  }, [webglRef, rendererEpoch, installedStack]);

  return layout;
}

export function useLaneScreenBands(
  webglRef: RefObject<IndexedGenomeTileNativeMapHandle | null>,
  rendererEpoch = 0
): LaneScreenBands {
  return usePresentedLaneLayout(webglRef, rendererEpoch).bands;
}
