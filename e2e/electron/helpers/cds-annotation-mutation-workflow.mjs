import assert from 'node:assert/strict';
import sharp from 'sharp';
import { presentedView, mutationColorPixelMatches } from './cds-comparison-pixels.mjs';

async function changeInput(input, value) {
  await input.evaluate((element, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }, String(value));
  await input
    .page()
    .evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    );
}

async function snapshot(page) {
  return page.evaluate(() => {
    const renderer = window.__webglRendererByProduct.indexed;
    const state = renderer.getState();
    const debug = renderer.getRendererDebugSnapshot();
    const labels = [];
    const visit = (node, visible = true) => {
      visible = visible && node.visible !== false && node.alpha > 0;
      if (!visible) return;
      if (node.text && node.style) labels.push({ text: node.text, color: node.style.fill });
      for (const child of node.children ?? []) visit(child, visible);
    };
    visit(renderer.annotationOverlay.container);
    return {
      sectors: debug.annotationOverlay.annotationMutationSectors,
      detail: renderer._overlayLayout.sequenceRevealProgress,
      camera: { zoom: state.zoom, viewOffset: state.viewOffset },
      selectedIds: [...state.selectedIds],
      outlineCommandCount: debug.annotationOverlay.lastInteractionOutlineCommandCount,
      viewport: { width: innerWidth, height: innerHeight },
      features: renderer.genome.features.map((feature) => ({
        id: feature.id,
        type: feature.type,
        name: feature.displayName,
        codingSource: feature.codingSource,
      })),
      visibleTypes: [
        ...new Set(
          renderer.genome.features
            .filter(
              (feature) =>
                feature.start < debug.camera.viewEndBp && feature.end > debug.camera.viewStartBp
            )
            .map((feature) => feature.type)
        ),
      ],
      colors: [...state.sequencePresentation.annotationColors],
      nucleotideColors: [
        ...new Map(
          state.sequencePresentation.nucleotideChanges.map((change) => [change.kind, change.color])
        ),
      ],
      labels,
      violations: debug.annotationOverlay.annotationPresentationOwnerViolations,
      originalFeatures: renderer.genome.features.filter(
        (feature) => feature.codingSource === 'reference'
      ).length,
      originalRows: debug.codonTrack.codingRows.filter((row) => row.source === 'reference').length,
      data: {
        reference: state.sequencePresentation.referenceCoding.genome.sequence,
        query: state.sequencePresentation.biologicalGenome.sequence,
        documents: window.__test.getLoadedSequences().sequences.map((document) => ({
          id: document.documentId,
          version: document.version,
          dirty: document.dirty,
        })),
      },
    };
  });
}

async function awaitZoom(page, slider, value) {
  const max = Number(await slider.getAttribute('max'));
  await page.waitForFunction(
    ({ value, max }) => {
      const renderer = window.__webglRendererByProduct.indexed;
      const camera = renderer.getRendererDebugSnapshot().camera;
      const pixelsPerBp = camera.viewportWidthPx / (camera.viewEndBp - camera.viewStartBp);
      const expected =
        (renderer.getState().sequencePresentation.maxSequencePixelsPerBp * value) / max;
      return Math.abs(pixelsPerBp - expected) <= Math.max(0.00001, expected * 0.005);
    },
    { value: Number(value), max }
  );
}

async function assertSectorPixels(page, state, onCapture, captureName) {
  const canvas = await page
    .getByTestId('shared-sequence-read-viewer')
    .locator('canvas')
    .boundingBox();
  assert(canvas, 'The alignment canvas must be present');
  const png = await presentedView(page);
  const raw = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const scaleX = raw.info.width / state.viewport.width,
    scaleY = raw.info.height / state.viewport.height;
  const targets = new Map();
  for (const sample of state.sectors.samples) {
    const feature = state.features.find((feature) => feature.id === sample.featureId);
    const key = `${feature.type === 'CDS' ? 'CDS' : feature.type === 'source' ? 'source' : 'non-CDS'}:${sample.color}`;
    const polygon = sample.polygons[0];
    const xs = polygon.filter((_, index) => index % 2 === 0),
      ys = polygon.filter((_, index) => index % 2 === 1);
    const bounds = {
      left: Math.min(...xs),
      right: Math.max(...xs),
      top: Math.min(...ys),
      bottom: Math.max(...ys),
    };
    if (
      bounds.left < 0 ||
      bounds.right > canvas.width ||
      bounds.top < 0 ||
      bounds.bottom > canvas.height
    )
      continue;
    const area = (bounds.right - bounds.left) * (bounds.bottom - bounds.top);
    if (!targets.has(key) || targets.get(key).area < area)
      targets.set(key, { ...sample, bounds, area });
  }
  const checked = [];
  for (const [kind, target] of targets) {
    const expected = [(target.color >>> 16) & 255, (target.color >>> 8) & 255, target.color & 255];
    let matchingPixels = 0,
      closestDistance = Infinity,
      closestPixel = null;
    for (
      let y = Math.ceil((canvas.y + target.bounds.top + 2) * scaleY);
      y < Math.floor((canvas.y + target.bounds.bottom - 2) * scaleY);
      y++
    ) {
      for (
        let x = Math.floor((canvas.x + target.bounds.left) * scaleX);
        x < Math.ceil((canvas.x + target.bounds.right) * scaleX);
        x++
      ) {
        const offset = (y * raw.info.width + x) * 4;
        const rgb = Array.from(raw.data.subarray(offset, offset + 3));
        if (mutationColorPixelMatches(rgb, target.color)) matchingPixels++;
        const distance = Math.max(
          ...expected.map((channel, index) => Math.abs(channel - rgb[index]))
        );
        if (distance < closestDistance) {
          closestDistance = distance;
          closestPixel = rgb;
        }
      }
    }
    checked.push({
      kind,
      featureId: target.featureId,
      color: target.color,
      matchingPixels,
      closestPixel,
      closestDistance,
      bounds: target.bounds,
    });
  }
  await onCapture?.(captureName, png, { ...state, canvas, scaleX, scaleY, checked });
  for (const color of [0xffc800, 0x4caf50, 0xff9800, 0xf44336])
    assert(
      targets.has(`CDS:${color}`),
      `CDS color ${color.toString(16)} must survive full zoom-out`
    );
  for (const [, color] of state.nucleotideColors) {
    assert(
      targets.has(`source:${color}`),
      `Source DNA color ${color.toString(16)} must survive full zoom-out`
    );
    assert(
      targets.has(`non-CDS:${color}`),
      `Non-CDS DNA color ${color.toString(16)} must survive full zoom-out`
    );
  }
  for (const target of checked)
    assert(
      target.matchingPixels > 0,
      `${target.kind} must paint visible pixels of the correct mutation color at full zoom-out; closest pixel ${target.closestPixel}`
    );
  return { png, checked };
}

export async function verifyAnnotationMutationSectors(page, { onCapture } = {}) {
  const errors = [];
  const onError = (error) => errors.push(String(error));
  const onConsole = (message) => {
    if (message.type() === 'error' && /codon|sequence|renderer|alignment/i.test(message.text()))
      errors.push(message.text());
  };
  const onResponse = (response) => {
    if (response.status() >= 400 && /alignment|operations|sequence/.test(response.url()))
      errors.push(`${response.status()} ${response.url()}`);
  };
  page.on('pageerror', onError);
  page.on('console', onConsole);
  page.on('response', onResponse);
  const initial = await snapshot(page);
  const slider = page.getByRole('slider', { name: 'Zoom', exact: true });
  const initialZoom = await slider.inputValue();
  const states = [];
  let originalColor;
  try {
    await slider.press('Home');
    await awaitZoom(page, slider, await slider.getAttribute('min'));
    await page.waitForFunction(
      () => window.__webglRendererByProduct.indexed._overlayLayout.sequenceRevealProgress === 0
    );
    const overview = await snapshot(page);
    assert.deepEqual(overview.violations, []);
    const prematureStop = overview.features.find(
      (feature) =>
        feature.codingSource === 'query' &&
        feature.name.startsWith('Premature stop') &&
        feature.type === 'CDS'
    );
    assert(
      prematureStop && overview.selectedIds.includes(prematureStop.id),
      "The minimum-zoom pixel check must retain the gallery's selected premature-stop CDS"
    );
    assert.equal(
      overview.outlineCommandCount,
      1,
      'The selected overview CDS must retain one perimeter owner'
    );
    const pixels = await assertSectorPixels(
      page,
      overview,
      onCapture,
      'mutation-sectors-full-overview'
    );
    states.push({
      zoom: await slider.inputValue(),
      detail: overview.detail,
      pixels: pixels.checked,
    });
    const menu = page.getByRole('combobox', { name: 'Jump to feature', exact: true });
    for (const zoom of [3, 4, 5, 6, 8, 120]) {
      await changeInput(slider, zoom);
      await awaitZoom(page, slider, zoom);
      await menu.selectOption({ label: 'Missense substitution' });
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      );
      const state = await snapshot(page);
      assert.equal(state.originalFeatures, 0);
      assert.equal(state.originalRows, 0);
      assert.deepEqual(
        state.violations.filter(
          (violation) =>
            !violation.startsWith('missing-annotation-layer-coverage:') ||
            state.visibleTypes.includes(
              violation.slice('missing-annotation-layer-coverage:'.length)
            )
        ),
        []
      );
      for (const sample of state.sectors.samples) {
        const coding =
          state.features.find((feature) => feature.id === sample.featureId).type === 'CDS';
        assert(Math.abs(sample.alpha - (coding ? 1 - state.detail : 1)) < 1e-6);
      }
      states.push({ zoom, detail: state.detail, sectors: state.sectors.sectorCount });
      if (state.detail > 0 && state.detail < 1)
        await onCapture?.(
          `mutation-sectors-chevron-transition-${zoom}`,
          await presentedView(page),
          state
        );
    }
    assert(
      states.some((state) => state.detail > 0 && state.detail < 1),
      'The actual zoom sweep must exercise the chevron/body transition'
    );
    assert(
      states.some((state) => state.detail === 1),
      'The actual zoom sweep must return to complete chevrons'
    );
    await slider.press('Home');
    await awaitZoom(page, slider, await slider.getAttribute('min'));
    await page.waitForFunction(
      () => window.__webglRendererByProduct.indexed._overlayLayout.sequenceRevealProgress === 0
    );
    await page.getByRole('button', { name: 'Comparison colors', exact: true }).click();
    const input = page.getByLabel('Changed change color', { exact: true });
    originalColor = await input.inputValue();
    const beforeColorEdit = await snapshot(page);
    await changeInput(input, '#c03aca');
    await page.waitForFunction(
      () =>
        window.__webglRendererByProduct.indexed
          .getState()
          .sequencePresentation.annotationColors.get(0) === 0xc03aca
    );
    await page.getByRole('button', { name: 'Comparison colors', exact: true }).click();
    await input.waitFor({ state: 'hidden' });
    const recolored = await snapshot(page);
    assert(
      recolored.labels.some((label) => label.text === 'source' && label.color === 0xc03aca),
      'The rendered annotation name must follow the palette without a camera move'
    );
    assert(Math.abs(recolored.camera.zoom - beforeColorEdit.camera.zoom) < 1e-6);
    assert(Math.abs(recolored.camera.viewOffset - beforeColorEdit.camera.viewOffset) < 1e-6);
    assert.equal(new Map(recolored.nucleotideColors).get('substitution'), 0xc03aca);
    const recoloredPixels = await assertSectorPixels(
      page,
      recolored,
      onCapture,
      'mutation-sectors-palette-and-font'
    );
    assert.deepEqual(
      recolored.data,
      initial.data,
      'Zoom and palette edits must preserve DNA and saved documents'
    );
    assert.deepEqual(errors, []);
    return { states, fontColor: 0xc03aca, recoloredPixels: recoloredPixels.checked, errors };
  } finally {
    if (originalColor !== undefined) {
      const input = page.getByLabel('Changed change color', { exact: true });
      if (!(await input.isVisible()))
        await page.getByRole('button', { name: 'Comparison colors', exact: true }).click();
      await changeInput(input, originalColor);
    }
    await page.keyboard.press('Escape');
    await changeInput(slider, initialZoom);
    await awaitZoom(page, slider, initialZoom);
    page.off('pageerror', onError);
    page.off('console', onConsole);
    page.off('response', onResponse);
  }
}
