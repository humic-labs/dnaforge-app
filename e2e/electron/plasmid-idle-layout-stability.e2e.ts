// @electron-lane linux
import { join } from 'node:path';
import { test as base, expect, openSequenceDocument } from './electron-fixtures';
import type { TestWorkspace } from './fixtures/git-workspace';
import {
  createSequenceSourceWorkspace,
  mountWorkspaceSequence,
} from './helpers/openable-workspace-sequence';
import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const SOURCE = join(
  __dirname,
  '../../apps/desktop/resources/sample-workspaces/standard-samples/workspace/sequences/kits/moclo-cidar/R0040_AB/R0040_AB.gb'
);

const test = base.extend<{ plasmidWorkspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  plasmidWorkspace: async ({}, use) => {
    const workspace = createSequenceSourceWorkspace(SOURCE, 'plasmid-idle-r0040');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('circular plasmid geometry and labels settle with an unchanged camera', async ({
  page,
  plasmidWorkspace,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1200, height: 1100 });
  await page.evaluate(async () => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
    (window as unknown as DesktopTestWindow).__webglTraceStart?.();
    await window.__test?.dismissWelcome?.();
    window.__test?.closeAllTabs();
  });
  await openSequenceDocument(
    page,
    await mountWorkspaceSequence(page, plasmidWorkspace.dir, plasmidWorkspace.gbFile)
  );
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await page.getByTestId('sequence-renderer-visibility-map').click();
  await page.locator('.sequence-map-topology-marker[data-marker="circular"]').click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as DesktopTestWindow).__webglReady))
    .toBe(true);
  const host = page.getByTestId('webgl-render-host');
  await host.evaluate((element) => {
    Object.assign((element as HTMLElement).style, {
      width: '455px',
      height: '965px',
      minWidth: '455px',
      minHeight: '965px',
      maxWidth: '455px',
      maxHeight: '965px',
      flex: 'none',
    });
  });
  await expect
    .poll(() =>
      page.evaluate(() => [
        (window as unknown as DesktopTestWindow).__webglState.width,
        (window as unknown as DesktopTestWindow).__webglState.height,
      ])
    )
    .toEqual([455, 965]);
  const setup = await page.evaluate(() => {
    const w = window as unknown as DesktopTestWindow;
    Object.assign(w.__webglState, {
      width: 455,
      height: 965,
      geometryHeight: 600,
      morph: 1,
      zoom: 0.9531337870775064,
      viewOffset: 0.6047925,
    });
    return {
      name: w.__webglGenome.name,
      length: w.__webglGenome.length,
      featureCount: w.__webglGenome.features.length,
    };
  });
  expect(setup).toEqual({ name: 'pTet', length: 2162, featureCount: 14 });

  const samples = await page.evaluate(async () => {
    const w = window as unknown as DesktopTestWindow;
    const samples: Array<Record<string, unknown>> = [];
    for (let frame = 0; frame < 90; frame += 1) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      w.__webglRenderNowForTests();
      const debug = w.__webglRenderer.getRendererDebugSnapshot();
      const labels = debug.annotationOverlay.floatingLabelFrame;
      const topology = w.__webglRenderer.getFrameLayoutContract().topology;
      samples.push({
        camera: {
          zoom: w.__webglState.zoom,
          viewOffset: w.__webglState.viewOffset,
          morph: w.__webglState.morph,
          width: w.__webglState.width,
          height: w.__webglState.height,
          geometryHeight: w.__webglState.geometryHeight,
        },
        dims: topology.dims,
        overviewLaneScale: debug.camera.overviewLaneScale,
        band: labels.assignmentZoomBandIndex,
        placed: labels.placedCount,
        assignment: labels.assignmentFingerprint,
        placement: labels.fingerprint,
      });
    }
    return samples;
  });
  await testInfo.attach('fixed-camera-rendered-frames', {
    body: JSON.stringify(samples, null, 2),
    contentType: 'application/json',
  });
  await testInfo.attach('fixed-camera-map', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const settled = samples.slice(30);
  expect(settled[0].camera).toEqual({
    zoom: 0.9531337870775064,
    viewOffset: 0.6047925,
    morph: 1,
    width: 455,
    height: 965,
    geometryHeight: 600,
  });
  expect((settled[0].placed as number) > 0).toBe(true);
  expect(settled[0].placement).toBeTruthy();
  expect(new Set(settled.map((sample) => JSON.stringify(sample))).size).toBe(1);

  const idle = await page.evaluate(async () => {
    const w = window as unknown as DesktopTestWindow;
    const frameCount = () => {
      const instance = w
        .__webglStateSnapshot()
        .instances.find(
          (candidate: any) =>
            candidate.visible && candidate.container?.connected && candidate.genome?.name === 'pTet'
        );
      if (!instance) throw new Error('Visible native plasmid renderer is unavailable');
      return instance.frameCount as number;
    };
    const serializeState = () =>
      JSON.stringify(w.__webglState, (_key, value) =>
        value instanceof Set ? [...value] : value instanceof Map ? [...value.entries()] : value
      );
    const startedAt = performance.now();
    let changedAt = startedAt;
    let previous = { frameCount: frameCount(), state: serializeState() };
    const changes = [{ at: startedAt, ...previous }];
    while (performance.now() - startedAt < 10_000 && performance.now() - changedAt < 1_000) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const current = { frameCount: frameCount(), state: serializeState() };
      if (current.frameCount !== previous.frameCount || current.state !== previous.state) {
        changedAt = performance.now();
        changes.push({ at: changedAt, ...current });
        previous = current;
      }
    }
    const endedAt = performance.now();
    const readiness = {
      ready: endedAt - changedAt >= 1_000 && endedAt - startedAt <= 10_000,
      durationMs: endedAt - startedAt,
      quietMs: endedAt - changedAt,
      changes,
    };
    const before = frameCount();
    const samples = [];
    if (readiness.ready)
      for (let frame = 0; frame < 120; frame += 1) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        samples.push({
          at: performance.now(),
          frameCount: frameCount(),
          state: serializeState(),
        });
      }
    return {
      before,
      after: frameCount(),
      readiness,
      samples,
      trace: w.__webglTraceDump?.() ?? null,
    };
  });
  await testInfo.attach('idle-render-counts', {
    body: JSON.stringify({ before: idle.before, after: idle.after }),
    contentType: 'application/json',
  });
  await testInfo.attach('idle-readiness-and-state', {
    body: JSON.stringify(
      { readiness: idle.readiness, samples: idle.samples, trace: idle.trace },
      null,
      2
    ),
    contentType: 'application/json',
  });
  expect(idle.readiness.ready, JSON.stringify(idle.readiness)).toBe(true);
  expect(idle.after - idle.before).toBeLessThanOrEqual(2);
  await assertCanvasHasContent(page, 'sequence-minimap', {
    canvasSelector: '[data-testid="webgl-render-host"] canvas',
    minNonBackground: 100,
  });
  expect(errors).toEqual([]);
});
