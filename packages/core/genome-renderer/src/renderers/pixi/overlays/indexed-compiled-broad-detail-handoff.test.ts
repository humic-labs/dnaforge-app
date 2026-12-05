import { describe, expect, it } from 'vitest';
import { collectCompiledBroadDetailHandoffCells } from './indexed-compiled-broad-detail-handoff';

describe('collectCompiledBroadDetailHandoffCells', () => {
  it('skips when there is no detail corridor and the plan is still broad', () => {
    expect(
      collectCompiledBroadDetailHandoffCells({
        detail: undefined,
        planStatus: 'broad-ready',
        ownsViewport: false,
        manifest: {} as never,
        planIsoformMode: 'canonical',
        resolvedPolicy: { isoformMode: 'canonical', laneLimit: 1 },
        camera: {
          viewportStartBp: 0,
          viewportEndBp: 100,
          viewportCssWidthPx: 800,
          devicePixelRatio: 2,
        },
      })
    ).toEqual({ status: 'skipped' });
  });

  it('skips a retained detail corridor once broad owns the camera', () => {
    expect(
      collectCompiledBroadDetailHandoffCells({
        detail: {
          coverageStartBp: -100,
          coverageEndBp: -1,
          handoffStartBp: -100,
          handoffEndBp: -1,
        },
        planStatus: 'broad-ready',
        ownsViewport: true,
        manifest: {} as never,
        planIsoformMode: 'canonical',
        resolvedPolicy: { isoformMode: 'canonical', laneLimit: 1 },
        camera: {
          viewportStartBp: 0,
          viewportEndBp: 100,
          viewportCssWidthPx: 800,
          devicePixelRatio: 2,
        },
      })
    ).toEqual({ status: 'skipped' });
  });
});
