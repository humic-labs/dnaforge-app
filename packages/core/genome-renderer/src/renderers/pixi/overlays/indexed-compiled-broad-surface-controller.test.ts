// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { IndexedAnnotationOverlay } from './annotation-overlay';
import { CompiledBroadSurfaceController } from './indexed-compiled-broad-surface-controller';
import type { CompiledBroadSurfaceTrackOwnerV2 } from './indexed-compiled-broad-frame';

function fakeOwner(trackId: string): CompiledBroadSurfaceTrackOwnerV2 {
  return {
    manifest: { trackId, manifestFingerprint: `${trackId}-fp` },
    provenance: { prepackedOwnerKey: trackId },
    presenter: { hide() {}, destroy() {}, isPresenting: false },
  } as unknown as CompiledBroadSurfaceTrackOwnerV2;
}

describe('CompiledBroadSurfaceController', () => {
  it('holds the track-owner map on the controller itself', () => {
    const controller = new CompiledBroadSurfaceController();
    const owner = fakeOwner('mRNA');

    controller.compiledBroadSurfaceTrackOwners.set('mRNA', owner);

    expect(controller.compiledBroadSurfaceTrackOwners.get('mRNA')).toBe(owner);
    expect(controller.compiledBroadSurfaceTrackOwners.size).toBe(1);
    expect(controller.compiledBroadSurfaceOwnerForTrack('mRNA')?.manifest.trackId).toBe('mRNA');

    controller.installCompiledBroadSurfaceActiveOwner(owner);

    expect(controller.compiledBroadSurfaceManifest).toBe(owner.manifest);
    expect(controller.compiledBroadSurfacePresenter).toBe(owner.presenter);
    expect(controller.compiledBroadSurfaceProvenance).toBe(owner.provenance);
  });

  it('installs case-distinct scientific track owners without evicting either one', () => {
    const controller = new CompiledBroadSurfaceController();
    const lower = fakeOwner('transposon:Dm88');
    const upper = fakeOwner('transposon:DM88');

    controller.installCompiledBroadSurfaceActiveOwner(lower);
    controller.installCompiledBroadSurfaceActiveOwner(upper);

    expect(controller.compiledBroadSurfaceTrackOwners.size).toBe(2);
    expect(controller.compiledBroadSurfaceOwnerForTrack(lower.manifest.trackId)).toBe(lower);
    expect(controller.compiledBroadSurfaceOwnerForTrack(upper.manifest.trackId)).toBe(upper);
    expect(controller.compiledBroadSurfaceOwnerForTrack('transposon:dm88')).toBeNull();
  });
});
