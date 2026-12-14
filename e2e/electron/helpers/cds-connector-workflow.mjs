import assert from 'node:assert/strict';
import sharp from 'sharp';
import { presentedView } from './cds-comparison-pixels.mjs';

export async function assertNonWrappedCdsConnector(
  page,
  {
    product = 'indexed',
    canvasTestId = 'shared-sequence-read-viewer',
    featureName,
    featureType = 'CDS',
    codonVerticalInsetPx = 20,
    expectedColor,
  }
) {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  );
  const geometry = await page.evaluate(
    ({ product, featureName, featureType, codonVerticalInsetPx, expectedColor }) => {
      const renderer = window.__webglRendererByProduct?.[product];
      const path = renderer?.getCurrentPathMapper();
      if (!renderer || !path) throw Error('Missing real non-wrapped renderer');
      const state = renderer.getState();
      const feature = (renderer.annotationFeatures ?? renderer.genome.features).find(
        (feature) =>
          feature.type === featureType &&
          feature.displayName.startsWith(featureName) &&
          feature.codingSource !== 'reference'
      );
      if (!feature) throw Error(`Missing CDS ${featureName}`);
      const hits = renderer.codonTrack.hitCache.filter(
        (hit) =>
          hit.featureId === feature.id &&
          hit.xMin > 8 &&
          hit.xMax < state.width - 8 &&
          hit.yMin > codonVerticalInsetPx &&
          hit.yMax < state.height - codonVerticalInsetPx
      );
      const distance = (hit) =>
        (hit.start - feature.start + renderer.genome.length) % renderer.genome.length;
      const candidates = hits
        .filter((hit) => distance(hit) * path.pixelsPerBp > feature.displayName.length * 8 + 50)
        .sort((a, b) => distance(b) - distance(a));
      const hit = candidates[1] ?? candidates[0];
      if (!hit) throw Error('CDS needs a visible codon beyond its name label');
      const bp = (hit.start + hit.end + 1) / 2;
      const labelOffset = renderer.annotationOverlay.getFeatureRenderOffset(feature);
      if (!Number.isFinite(labelOffset)) throw Error('Missing actual CDS label geometry');
      const line = path.featureLabelPosAt(bp, labelOffset + 7 - 2.25);
      const above = path.featureLabelPosAt(bp, labelOffset + 7 - 2.25 - 5);
      if (above.y < 0 || line.y >= state.height)
        throw Error('CDS connector pixel probes must be visible');
      const aa = { x: (hit.xMin + hit.xMax) / 2, y: (hit.yMin + hit.yMax) / 2 };
      return {
        featureId: feature.id,
        name: feature.displayName,
        line: { x: line.x, y: line.y },
        above: { x: above.x, y: above.y },
        lineCodonOwner: renderer.hitTestCodon(line.x, line.y)?.featureId ?? null,
        aminoAcidOwner: renderer.hitTestCodon(aa.x, aa.y)?.featureId ?? null,
        color:
          expectedColor ??
          state.sequencePresentation?.annotationColors?.get(feature.id) ??
          feature.color,
        viewport: { width: innerWidth, height: innerHeight },
        pixelsPerBp: path.pixelsPerBp,
      };
    },
    { product, featureName, featureType, codonVerticalInsetPx, expectedColor }
  );
  assert.notEqual(
    geometry.lineCodonOwner,
    geometry.featureId,
    'The thin CDS line must sit above its amino acids'
  );
  assert.equal(
    geometry.aminoAcidOwner,
    geometry.featureId,
    'The actual amino-acid row must remain interactive'
  );
  const canvas = await page.getByTestId(canvasTestId).locator('canvas').first().boundingBox();
  assert(canvas, 'The actual non-wrapped canvas is required');
  const image = await presentedView(page);
  const { data, info } = await sharp(image)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const expected = [
    (geometry.color >> 16) & 255,
    (geometry.color >> 8) & 255,
    geometry.color & 255,
  ];
  const scaleX = info.width / geometry.viewport.width,
    scaleY = info.height / geometry.viewport.height;
  const x = Math.round((canvas.x + geometry.line.x) * scaleX),
    y = Math.round((canvas.y + geometry.line.y) * scaleY);
  let closestDistance = Infinity;
  let pixel = [];
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      const offset = ((y + dy) * info.width + x + dx) * 4;
      const candidate = [...data.subarray(offset, offset + 3)];
      const distance = Math.max(
        ...candidate.map((value, index) => Math.abs(value - expected[index]))
      );
      if (distance < closestDistance) {
        closestDistance = distance;
        pixel = candidate;
      }
    }
  assert(
    closestDistance <= 32,
    `The CDS connector must actually paint above the chevrons; expected ${expected}, saw ${pixel}`
  );
  const aboveX = Math.round((canvas.x + geometry.above.x) * scaleX);
  const aboveY = Math.round((canvas.y + geometry.above.y) * scaleY);
  const aboveOffset = (aboveY * info.width + aboveX) * 4;
  const abovePixel = [...data.subarray(aboveOffset, aboveOffset + 3)];
  const aboveDistance = Math.max(
    ...abovePixel.map((value, index) => Math.abs(value - expected[index]))
  );
  assert(aboveDistance > 32, 'The connector must be thin rather than retaining the full CDS body');
  return { ...geometry, expected, pixel, closestDistance, abovePixel };
}
