// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { IndexedAnnotationOverlay } from './annotation-overlay';
import { RetainedLinearPresenter } from './indexed-retained-linear-presenter';
import type { RetainedLinearTranscriptLayer } from '../overview/retained-linear-transcript-layer';
import type { RetainedOverviewAnnotationLayer } from '../overview/retained-overview-layer';
import type { RetainedLinearFeatureLayer } from '../overview/retained-linear-feature-layer';
import type { GenomeWideTextureCacheLayer } from '../overview/genome-wide-texture-cache-layer';

function fakeLayer<T>(label: string): T {
  return {
    label,
    hide() {},
    destroy() {},
    resetData() {},
    container: { parent: null },
  } as unknown as T;
}

describe('RetainedLinearPresenter', () => {
  it('holds retained-linear layers and maps on the presenter itself', () => {
    const presenter = new RetainedLinearPresenter();
    const overview = fakeLayer<RetainedOverviewAnnotationLayer>('overview');
    const feature = fakeLayer<RetainedLinearFeatureLayer>('feature');
    const transcript = fakeLayer<RetainedLinearTranscriptLayer>('transcript');
    const texture = fakeLayer<GenomeWideTextureCacheLayer>('texture');

    presenter.retainedOverviewLayer = overview;
    presenter.retainedLinearFeatureLayer = feature;
    presenter.retainedLinearTranscriptLayer = transcript;
    presenter.genomeWideTextureCacheLayer = texture;
    presenter.retainedLinearTranscriptFeatureSet = new Set();
    presenter.retainedLinearTranscriptKey = 'linear-tx|g:1';
    presenter.presentationVisible = false;
    presenter.lastRenderKey = 'k';
    presenter.retainedDrawStateClean = true;

    expect(presenter.retainedOverviewLayer).toBe(overview);
    expect(presenter.retainedLinearFeatureLayer).toBe(feature);
    expect(presenter.retainedLinearTranscriptLayer).toBe(transcript);
    expect(presenter.genomeWideTextureCacheLayer).toBe(texture);
    expect(presenter.retainedLinearTranscriptFeatureSet).toBeInstanceOf(Set);
    expect(presenter.retainedLinearTranscriptFeatureKeyCache).toBeInstanceOf(WeakMap);
    expect(presenter.presentationVisible).toBe(false);
    expect(presenter.lastRenderKey).toBe('k');
    expect(presenter.retainedDrawStateClean).toBe(true);
  });

  it('invalidates the decoration cache key when clearing decoration graphics', () => {
    const overlay = new IndexedAnnotationOverlay();
    const presenter = overlay.getRetainedLinearPresenterForTest();
    presenter.decorationCacheKey = 'chev|must-not-survive';
    presenter.retainedTranscriptDecorationGraphics.position.x = 12;
    presenter.clearDecorationCache();
    expect(presenter.decorationCacheKey).toBe('');
    expect(presenter.retainedTranscriptDecorationGraphics.position.x).toBe(0);
  });

  it('does not hop leftover overviewCacheContext through the retained presenter', () => {
    const overlay = new IndexedAnnotationOverlay();
    const presenter = overlay.getRetainedLinearPresenterForTest();
    const leftover = (
      presenter as unknown as {
        overlay: { overviewCacheContext: () => ReturnType<typeof presenter.overviewCacheContext> };
      }
    ).overlay;
    const fromLeftover = leftover.overviewCacheContext();
    const fromPresenter = presenter.overviewCacheContext();
    expect(fromLeftover.genomeLength).toBe(fromPresenter.genomeLength);
    expect(fromLeftover.features).toBe(fromPresenter.features);
    expect(typeof fromLeftover.getOffset).toBe('function');
    expect(typeof fromPresenter.getOffset).toBe('function');
  });
});
