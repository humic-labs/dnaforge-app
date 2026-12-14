import assert from 'node:assert/strict';
import sharp from 'sharp';

export function mutationColorPixelMatches(rgb, color) {
  const expected = [(color >>> 16) & 255, (color >>> 8) & 255, color & 255];
  const chroma = (channels) => Math.max(...channels) - Math.min(...channels);
  if (chroma(expected) >= 90 && chroma(rgb) < 45) return false;
  if (expected.every((channel, index) => Math.abs(channel - rgb[index]) < 35)) return true;
  if (chroma(expected) < 45 || chroma(rgb) < 45) return false;
  const hue = ([r, g, b]) => {
    const maximum = Math.max(r, g, b),
      delta = maximum - Math.min(r, g, b);
    const sector =
      maximum === r ? (g - b) / delta : maximum === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
    return (sector * 60 + 360) % 360;
  };
  const distance = Math.abs(hue(rgb) - hue(expected));
  return Math.min(distance, 360 - distance) <= 7;
}

export async function presentedView(page) {
  if (process.platform !== 'linux') return page.screenshot();
  const session = await page.context().newCDPSession(page);
  try {
    const result = await session.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: false,
      captureBeyondViewport: false,
    });
    return Buffer.from(result.data, 'base64');
  } finally {
    await session.detach();
  }
}

export async function assertCdsComparisonPerimeter(page, featureId) {
  const canvas = await page
    .getByTestId('shared-sequence-read-viewer')
    .locator('canvas')
    .boundingBox();
  assert(canvas, 'The actual alignment canvas is required');
  const background = await page.evaluate(() => {
    const renderer = window.__webglRendererByProduct.indexed;
    const state = renderer.getState();
    const path = renderer.getCurrentPathMapper();
    const overlays = renderer.getOverlayRegistry();
    if (!path || !overlays) throw Error('The actual alignment hit-test owners are required');
    for (let y = 8; y < state.height - 8; y += 8) {
      for (const x of [25, state.width / 2, state.width - 25]) {
        if (
          !overlays.hitTestAll(x, y, path, state) &&
          !renderer.hitTestCodon(x, y) &&
          !renderer.hitTestOrf(x, y) &&
          !renderer.hitTestCutSite(x, y) &&
          !renderer.hitTestNucleotideText(x, y, state)
        )
          return { x, y };
      }
    }
    throw Error('The alignment needs an empty background point for deselection');
  });
  await page.mouse.click(canvas.x + background.x, canvas.y + background.y);
  await page.mouse.move(10, 10);
  await page.waitForFunction(
    () => window.__webglRendererByProduct.indexed.getState().selectedIds.size === 0
  );
  const geometry = await page.evaluate((id) => {
    const r = window.__webglRendererByProduct.indexed;
    const bounds = (hit) => ({
      xMin: hit.xMin,
      xMax: hit.xMax,
      yMin: hit.yMin,
      yMax: hit.yMax,
    });
    const visible = r.codonTrack.hitCache.filter(
      (hit) =>
        hit.xMin > 5 &&
        hit.xMax < r.getState().width - 5 &&
        hit.yMin > 10 &&
        hit.yMax < r.getState().height - 10
    );
    const query = visible.filter((hit) => hit.featureId === id);
    const hit = query.find((hit) => hit.mutation?.kind === 'frameshifted') ?? query[0];
    if (!hit) throw Error('The final CDS needs a visible codon target');
    return {
      hit: bounds(hit),
      viewport: { width: innerWidth, height: innerHeight },
    };
  }, featureId);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  );
  const before = await presentedView(page);
  await page.mouse.click(
    canvas.x + (geometry.hit.xMin + geometry.hit.xMax) / 2,
    canvas.y + (geometry.hit.yMin + geometry.hit.yMax) / 2
  );
  await page.mouse.move(10, 10);
  await page.waitForFunction((id) => {
    const state = window.__webglRendererByProduct.indexed.getState();
    return state.selectedIds.has(id) && state.hoveredCodon === null;
  }, featureId);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  );
  const owners = await page.evaluate(() => {
    const r = window.__webglRendererByProduct.indexed;
    return {
      compound: r.getRendererDebugSnapshot().annotationOverlay.lastInteractionOutlineCommandCount,
      codon: r.codonTrack.graphics.context.instructions.filter(
        (instruction) => instruction.action === 'stroke' && instruction.data.style.width >= 2
      ).length,
    };
  });
  assert.deepEqual(
    owners,
    { compound: 1, codon: 0 },
    'One owner must draw the selected CDS perimeter'
  );
  const after = await presentedView(page);
  const left = await sharp(before).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const right = await sharp(after).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual(left.info, right.info, 'Selection must preserve the actual viewport');
  const scaleX = left.info.width / geometry.viewport.width;
  const scaleY = left.info.height / geometry.viewport.height;
  const x = Math.round((canvas.x + (geometry.hit.xMin + geometry.hit.xMax) / 2) * scaleX);
  const top = Math.floor((canvas.y + geometry.hit.yMin - 8) * scaleY);
  const bottom = Math.ceil((canvas.y + geometry.hit.yMax + 8) * scaleY);
  const bands = [];
  for (let y = top; y <= bottom; y++) {
    const offset = (y * left.info.width + x) * 4;
    const delta = Math.max(
      ...[0, 1, 2].map((channel) =>
        Math.abs(left.data[offset + channel] - right.data[offset + channel])
      )
    );
    if (delta <= 30) continue;
    const previous = bands.at(-1);
    if (previous?.end === y - 1) previous.end = y;
    else bands.push({ start: y, end: y });
  }
  assert.equal(
    bands.length,
    2,
    'The selected CDS must add only its top and bottom borders, with no nested border or line across the amino acids'
  );
  assert(
    bands.every((band) => band.end - band.start + 1 <= Math.ceil(4 * scaleY)),
    'The selected outline must remain narrow'
  );
  return { before, after, evidence: { featureId, background, owners, bands, scaleX, scaleY } };
}

export async function assertFinalCdsMarkup(page, featureId) {
  const canvas = await page
    .getByTestId('shared-sequence-read-viewer')
    .locator('canvas')
    .boundingBox();
  assert(canvas);
  const geometry = await page.evaluate((id) => {
    const r = window.__webglRendererByProduct.indexed;
    const visible = r.codonTrack.hitCache.filter(
      (h) =>
        h.featureId === id && h.xMin > 4 && h.xMax < r.getState().width - 4 && h.xMax - h.xMin > 12
    );
    const point = (h) => ({
      xMin: h.xMin,
      xMax: h.xMax,
      yMin: h.yMin,
      yMax: h.yMax,
      mutation: h.mutation,
    });
    const normal = visible.find(
      (h) =>
        (h.mutation?.kind === 'match' || h.mutation?.kind === 'synonymous') &&
        !['A', 'G', '*', 'X', '?'].includes(h.mutation?.queryAa ?? '')
    );
    return {
      references: r.genome.features.filter((f) => f.codingSource === 'reference').length,
      letters: r.codonTrack.letterPool.filter((t) => t.visible).length,
      codons: new Set(r.codonTrack.hitCache.map((h) => `${h.featureId}:${h.start}:${h.end}`)).size,
      normal: normal ? point(normal) : null,
      changed: visible
        .filter((h) => ['substitution', 'inserted', 'frameshifted'].includes(h.mutation?.kind))
        .map(point),
      viewport: { width: innerWidth, height: innerHeight },
    };
  }, featureId);
  assert.equal(geometry.references, 0, 'Only the final protein may have displayed features');
  assert(geometry.letters <= geometry.codons, 'There must not be extra old-amino-acid subtitles');
  assert(geometry.normal, 'An unchanged amino acid must be visible for the palette check');
  assert(geometry.changed.length > 0, 'A non-wild-type amino acid must be visible');
  await page.mouse.move(10, 10);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  );
  const png = await presentedView(page),
    raw = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const ratio = (hit, predicate) => {
    const left = Math.floor(
        ((canvas.x + hit.xMin + (hit.xMax - hit.xMin) * 0.25) * raw.info.width) /
          geometry.viewport.width
      ),
      right = Math.ceil(
        ((canvas.x + hit.xMax - (hit.xMax - hit.xMin) * 0.25) * raw.info.width) /
          geometry.viewport.width
      );
    const top = Math.floor(
        ((canvas.y + hit.yMin + (hit.yMax - hit.yMin) * 0.2) * raw.info.height) /
          geometry.viewport.height
      ),
      bottom = Math.ceil(
        ((canvas.y + hit.yMax - (hit.yMax - hit.yMin) * 0.2) * raw.info.height) /
          geometry.viewport.height
      );
    let total = 0,
      matching = 0;
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) {
        const i = (y * raw.info.width + x) * 4;
        total++;
        if (predicate([raw.data[i], raw.data[i + 1], raw.data[i + 2]])) matching++;
      }
    return matching / total;
  };
  const neutralCoverage = ratio(
    geometry.normal,
    (rgb) => Math.max(...rgb) - Math.min(...rgb) <= 24
  );
  assert(
    neutralCoverage > 0.8,
    `Wild-type chevrons must be muted so only mutation colors carry meaning; neutral coverage ${neutralCoverage}`
  );
  const changes = geometry.changed.map((hit) => {
    const m = hit.mutation;
    const expected =
      m.queryAa === '*'
        ? [244, 67, 54]
        : m.frameShifted
          ? [255, 152, 0]
          : m.kind === 'inserted'
            ? [76, 175, 80]
            : [255, 200, 0];
    const coverage = ratio(hit, (rgb) =>
      rgb.every((value, i) => Math.abs(value - expected[i]) <= 6)
    );
    assert(coverage > 0.35, `The whole ${m.kind} chevron must have visible mutation markup`);
    return { kind: m.kind, aminoAcid: m.queryAa, expected, coverage };
  });
  return {
    image: png,
    evidence: { neutralCoverage, changes, noOriginalFeatures: true, noExtraLetters: true },
  };
}
