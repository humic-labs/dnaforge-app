// @electron-lane linux
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { test, expect } from './electron-fixtures';
import { verifyFinalCdsGallery } from './helpers/cds-final-workflow.mjs';
import { verifyAnnotationMutationSectors } from './helpers/cds-annotation-mutation-workflow.mjs';
import { assertNonWrappedCdsConnector } from './helpers/cds-connector-workflow.mjs';
import { presentedView } from './helpers/cds-comparison-pixels.mjs';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
const fixture = JSON.parse(
  readFileSync(
    join(__dirname, '../../test-fixtures/alignments/cds-mutation-gallery/cases.json'),
    'utf8'
  )
);
test('final CDS chevrons mark non-wild-type residues without original labels or remnants', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 693 });
  await page.waitForFunction(
    () =>
      typeof (window as unknown as DesktopTestWindow).__scenarios?.applyDevScenarioPreset ===
      'function'
  );
  await page.evaluate(async () => {
    const runtime = window as unknown as DesktopTestWindow;
    runtime.__webglExposeForTests = true;
    await runtime.__scenarios.applyDevScenarioPreset('cds-mutation-gallery');
  });
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  const drawer = page.getByTestId('toolbar-alignments');
  if ((await drawer.getAttribute('data-active')) !== 'true') await drawer.click();
  await expect(page.getByTestId('cds-comparison-controls')).toBeVisible();
  await expect(page.getByTestId('alignment-drop-target').locator('summary')).toHaveCount(0);
  await test.info().attach('before-cds-feature-navigation', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const result = await verifyFinalCdsGallery(page, fixture, {
    onCase: async (example: { name: string }, image?: Buffer) => {
      if (image) await test.info().attach(example.name, { body: image, contentType: 'image/png' });
      if (example.name === 'Missense substitution') {
        const connector = await assertNonWrappedCdsConnector(page, {
          featureName: example.name,
          expectedColor: 0x9e9e9e,
        });
        await test.info().attach('non-wrapped-alignment-cds-connector', {
          body: JSON.stringify(connector),
          contentType: 'application/json',
        });
      }
    },
  }).catch(async (error: unknown) => {
    const failure = await Promise.allSettled([
      presentedView(page).then(async (body: Buffer) => {
        const raw = await sharp(body).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        console.log('CDS_FAILED_IMAGE', JSON.stringify(raw.info));
        await test.info().attach('cds-gallery-failed-frame', { body, contentType: 'image/png' });
        return raw;
      }),
      page
        .evaluate(() => {
          const renderer = (window as unknown as DesktopTestWindow).__webglRendererByProduct
            ?.indexed;
          const state = renderer?.getState();
          const features =
            renderer?.genome.features
              .filter((feature: any) =>
                renderer.codonTrack.hitCache.some((hit: any) => hit.featureId === feature.id)
              )
              .map((feature: any) => ({
                id: feature.id,
                name: feature.displayName,
                source: feature.codingSource,
                start: feature.start,
                end: feature.end,
              })) ?? [];
          const ids = new Set(features.map((feature: any) => feature.id));
          const canvas = document.querySelector(
            '[data-testid="shared-sequence-read-viewer"] canvas'
          );
          const box = canvas?.getBoundingClientRect();
          return {
            viewport: { width: innerWidth, height: innerHeight },
            canvas: box && { x: box.x, y: box.y, width: box.width, height: box.height },
            state: state && { width: state.width, height: state.height, zoom: state.zoom },
            camera: renderer?.getRendererDebugSnapshot().camera,
            features,
            hits: renderer?.codonTrack.hitCache
              .filter((hit: any) => ids.has(hit.featureId))
              .map((hit: any) => ({
                id: hit.featureId,
                start: hit.start,
                end: hit.end,
                xMin: hit.xMin,
                xMax: hit.xMax,
                yMin: hit.yMin,
                yMax: hit.yMax,
                mutation: hit.mutation,
              })),
          };
        })
        .then(async (state) => {
          console.log('CDS_FAILED_STATE', JSON.stringify(state));
          await test.info().attach('cds-gallery-failed-state', {
            body: JSON.stringify(state),
            contentType: 'application/json',
          });
          return state;
        }),
    ]);
    if (failure[0].status === 'fulfilled' && failure[1].status === 'fulfilled') {
      const raw = failure[0].value;
      const geometry = failure[1].value;
      const hit = geometry.hits?.find(
        (candidate: any) =>
          candidate.xMin > 4 &&
          candidate.xMax < geometry.state!.width - 4 &&
          candidate.xMax - candidate.xMin > 12 &&
          ['match', 'synonymous'].includes(candidate.mutation?.kind) &&
          !['A', 'G', '*', 'X', '?'].includes(candidate.mutation?.queryAa)
      );
      if (hit && geometry.canvas) {
        const sx = raw.info.width / geometry.viewport.width;
        const sy = raw.info.height / geometry.viewport.height;
        const left = Math.floor((geometry.canvas.x + hit.xMin * 0.75 + hit.xMax * 0.25) * sx);
        const right = Math.ceil((geometry.canvas.x + hit.xMin * 0.25 + hit.xMax * 0.75) * sx);
        const top = Math.floor((geometry.canvas.y + hit.yMin * 0.8 + hit.yMax * 0.2) * sy);
        const bottom = Math.ceil((geometry.canvas.y + hit.yMin * 0.2 + hit.yMax * 0.8) * sy);
        const colors = new Map<string, number>();
        for (let y = top; y < bottom; y++)
          for (let x = left; x < right; x++) {
            const offset = (y * raw.info.width + x) * 4;
            const color = [...raw.data.subarray(offset, offset + 3)].join(',');
            colors.set(color, (colors.get(color) ?? 0) + 1);
          }
        console.log(
          'CDS_FAILED_SAMPLE',
          JSON.stringify({
            hit,
            left,
            right,
            top,
            bottom,
            colors: [...colors].sort((a, b) => b[1] - a[1]).slice(0, 16),
          })
        );
      }
    }
    throw error;
  });
  await test.info().attach('after-cds-gallery-and-alignment-reload', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await test.info().attach('final-cds-gallery-state', {
    body: JSON.stringify(result),
    contentType: 'application/json',
  });
  expect(result.results).toHaveLength(19);
  expect(result.errors).toEqual([]);
  const sectors = await verifyAnnotationMutationSectors(page, {
    onCapture: async (name: string, body: Buffer, state?: unknown) => {
      await test.info().attach(name, { body, contentType: 'image/png' });
      if (state)
        await test.info().attach(`${name}-state`, {
          body: JSON.stringify(state),
          contentType: 'application/json',
        });
    },
  });
  await test.info().attach('annotation-mutation-zoom-and-palette-state', {
    body: JSON.stringify(sectors),
    contentType: 'application/json',
  });
  expect(sectors.errors).toEqual([]);
});
