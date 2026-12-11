import type { Page } from '@playwright/test';

export function readSangerTrackPaint(page: Page, laneId: string) {
  return page.evaluate((id) => {
    const registry: unknown = Reflect.get(window, '__webglRendererByProduct');
    if (!registry || typeof registry !== 'object') return null;
    const renderer: unknown = Reflect.get(registry, 'indexed');
    if (!renderer || typeof renderer !== 'object') return null;
    const inspect: unknown = Reflect.get(renderer, 'getTrackDiagnostics');
    if (typeof inspect !== 'function') return null;
    const diagnostics: unknown = Reflect.apply(inspect, renderer, [id]);
    if (!diagnostics || typeof diagnostics !== 'object') return null;
    const kind: unknown = Reflect.get(diagnostics, 'kind');
    const paintCount: unknown = Reflect.get(diagnostics, 'paintCount');
    const channelStrokes: unknown = Reflect.get(diagnostics, 'channelStrokes');
    const qualityBars: unknown = Reflect.get(diagnostics, 'qualityBars');
    const baseGlyphs: unknown = Reflect.get(diagnostics, 'baseGlyphs');
    if (
      typeof kind !== 'string' ||
      typeof paintCount !== 'number' ||
      typeof channelStrokes !== 'number' ||
      typeof qualityBars !== 'number' ||
      typeof baseGlyphs !== 'number'
    )
      return null;
    return { kind, paintCount, channelStrokes, qualityBars, baseGlyphs };
  }, laneId);
}
