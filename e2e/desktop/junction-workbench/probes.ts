import type { Locator, Page } from '../base-fixtures';
import { expect } from '../scenario-fixtures';

export async function runSourceRegisterMotionQualityBenchmark(
  workbench: Locator,
  rowKind: 'left-source' | 'right-source'
) {
  return workbench.evaluate(async (root, activeRowKind) => {
    type RectSample = { left: number; top: number; width: number; height: number };
    type SamplePhase = 'sync' | 'paint';
    const group = root.querySelector<HTMLElement>('[data-testid="linked-camera-group"]');
    const sourceSurface = root.querySelector<HTMLElement>(
      `[data-testid="linked-camera-pan-surface-${activeRowKind}"]`
    );
    if (!group || !sourceSurface) throw new Error('Missing source register motion target.');

    const inactiveRowKind = activeRowKind === 'left-source' ? 'right-source' : 'left-source';
    const activeProductOwner = activeRowKind === 'left-source' ? 'left' : 'right';
    const inactiveProductOwner = activeProductOwner === 'left' ? 'right' : 'left';
    const readNumber = (el: Element, attribute: string, fallback = 0) => {
      const value = Number(el.getAttribute(attribute) ?? fallback);
      return Number.isFinite(value) ? value : fallback;
    };
    const readDatasetNumber = (el: HTMLElement, key: string, fallback = 0) => {
      const value = Number(el.dataset[key] ?? fallback);
      return Number.isFinite(value) ? value : fallback;
    };
    const readRect = (el: Element): RectSample => {
      const rect = el.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    };
    const maxAbs = (values: number[]) => Math.max(0, ...values.map((value) => Math.abs(value)));
    const quantile = (values: number[], percentile: number) => {
      if (values.length === 0) return 0;
      const sorted = [...values].sort((a, b) => a - b);
      const index = Math.min(
        sorted.length - 1,
        Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1)
      );
      return sorted[index];
    };
    const waitFrame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => window.setTimeout(resolve, 0)));
    const dispatchPointer = (
      target: Element,
      type: 'pointerdown' | 'pointermove' | 'pointerup',
      init: MouseEventInit & { pointerId: number; pointerType?: string }
    ) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
      Object.defineProperty(event, 'pointerId', { value: init.pointerId });
      Object.defineProperty(event, 'pointerType', { value: init.pointerType ?? 'mouse' });
      target.dispatchEvent(event);
    };
    const layerForRow = (targetRowKind: string) =>
      group.querySelector<HTMLElement>(
        `[data-linked-source-register-content-row-kind="${targetRowKind}"]`
      );
    const productOwnerLayer = (owner: string) =>
      group.querySelector<HTMLElement>(
        `[data-linked-source-register-product-owner-layer="${owner}"]`
      );
    const productOwnerContent = (owner: string) =>
      productOwnerLayer(owner)?.querySelector<HTMLElement>(
        '[data-linked-source-register-product-owner-content="true"]'
      ) ?? null;
    const readWorkbenchCounters = () => ({
      previewCommandCount: readNumber(root, 'data-workbench-preview-command-count'),
      commitCommandCount: readNumber(root, 'data-workbench-commit-command-count'),
      modelBuildCount: readNumber(root, 'data-workbench-model-build-count'),
    });
    const readCameraCounters = () => ({
      sharedScrollLeft: readNumber(group, 'data-shared-scroll-left'),
      inputCount: readNumber(group, 'data-linked-input-count'),
      frameCount: readNumber(group, 'data-linked-frame-count'),
    });

    const longtasks: Array<{ duration: number }> = [];
    let longtaskObserver: PerformanceObserver | null = null;
    try {
      longtaskObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longtasks.push({ duration: entry.duration });
      });
      longtaskObserver.observe({ type: 'longtask', buffered: false });
    } catch {
      longtaskObserver = null;
    }

    const frameIntervals: number[] = [];
    let collectFrames = true;
    let lastFrame = performance.now();
    const tick = (now: number) => {
      frameIntervals.push(now - lastFrame);
      lastFrame = now;
      if (collectFrames) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    await waitFrame();
    const pxPerBase = readNumber(group, 'data-linked-px-per-base', 8) || 8;
    const initialCamera = readCameraCounters();
    const initialWorkbench = readWorkbenchCounters();
    const surfaceRect = readRect(sourceSurface);
    const startX = surfaceRect.left + Math.max(36, Math.min(160, surfaceRect.width / 4));
    const startY = surfaceRect.top + surfaceRect.height / 2;
    const startValue = readNumber(sourceSurface, 'data-linked-source-register-value');

    dispatchPointer(sourceSurface, 'pointerdown', {
      pointerId: activeRowKind === 'left-source' ? 301 : 302,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: startX,
      clientY: startY,
    });
    await waitFrame();
    await waitFrame();

    const activeLayerStart = layerForRow(activeRowKind);
    const inactiveLayerStart = layerForRow(inactiveRowKind);
    const baseProductLayerStart = layerForRow('product');
    const activeProductContentStart = productOwnerContent(activeProductOwner);
    const inactiveProductContentStart = productOwnerContent(inactiveProductOwner);
    if (
      !activeLayerStart ||
      !inactiveLayerStart ||
      !baseProductLayerStart ||
      !activeProductContentStart ||
      !inactiveProductContentStart
    ) {
      throw new Error('Missing motion benchmark layers after source-register drag start.');
    }

    const startRects = {
      group: readRect(group),
      sourceSurface: readRect(sourceSurface),
      activeLayer: readRect(activeLayerStart),
      inactiveLayer: readRect(inactiveLayerStart),
      baseProductLayer: readRect(baseProductLayerStart),
      activeProductContent: readRect(activeProductContentStart),
      inactiveProductContent: readRect(inactiveProductContentStart),
    };

    const samples: Array<{
      phase: SamplePhase;
      latestValue: number;
      renderedValue: number;
      visualOffsetPx: number;
      expectedOffsetPx: number;
      presentationOffsetPx: number;
      activeLayerOffsetPx: number;
      inactiveLayerOffsetPx: number;
      baseProductOffsetPx: number;
      activeProductOffsetPx: number;
      inactiveProductOffsetPx: number;
      sharedScrollLeft: number;
      layoutShiftPx: number;
      fixedVisualLayerTransformCount: number;
    }> = [];

    const recordSample = (phase: SamplePhase) => {
      const activeLayer = layerForRow(activeRowKind);
      const inactiveLayer = layerForRow(inactiveRowKind);
      const baseProductLayer = layerForRow('product');
      const activeOwnerLayer = productOwnerLayer(activeProductOwner);
      const inactiveOwnerLayer = productOwnerLayer(inactiveProductOwner);
      const activeOwnerContent = productOwnerContent(activeProductOwner);
      const inactiveOwnerContent = productOwnerContent(inactiveProductOwner);
      if (
        !activeLayer ||
        !inactiveLayer ||
        !baseProductLayer ||
        !activeOwnerLayer ||
        !inactiveOwnerLayer ||
        !activeOwnerContent ||
        !inactiveOwnerContent
      ) {
        throw new Error('Missing current motion sample layers.');
      }

      const latestValue = readNumber(
        sourceSurface,
        'data-linked-source-register-value',
        startValue
      );
      const renderedValue = readNumber(
        sourceSurface,
        'data-linked-source-register-rendered-value',
        latestValue
      );
      const visualOffsetPx = readNumber(
        sourceSurface,
        'data-linked-source-register-visual-offset-px'
      );
      const expectedOffsetPx = visualOffsetPx - (startValue - renderedValue) * pxPerBase;
      const presentationOffsetPx = readNumber(
        sourceSurface,
        'data-linked-source-register-presentation-offset-px'
      );
      const groupRect = readRect(group);
      const sourceSurfaceRect = readRect(sourceSurface);
      const activeLayerRect = readRect(activeLayer);
      const inactiveLayerRect = readRect(inactiveLayer);
      const baseProductRect = readRect(baseProductLayer);
      const activeProductRect = readRect(activeOwnerContent);
      const inactiveProductRect = readRect(inactiveOwnerContent);
      const camera = readCameraCounters();
      const fixedVisualLayerTransformCount = Array.from(
        group.querySelectorAll<HTMLElement>('[data-linked-source-register-visual-layer]')
      ).filter((layer) => layer.style.transform !== '').length;

      samples.push({
        phase,
        latestValue,
        renderedValue,
        visualOffsetPx,
        expectedOffsetPx,
        presentationOffsetPx,
        activeLayerOffsetPx: readDatasetNumber(activeLayer, 'linkedSourceRegisterContentOffsetPx'),
        inactiveLayerOffsetPx: readDatasetNumber(
          inactiveLayer,
          'linkedSourceRegisterContentOffsetPx'
        ),
        baseProductOffsetPx: readDatasetNumber(
          baseProductLayer,
          'linkedSourceRegisterContentOffsetPx'
        ),
        activeProductOffsetPx: readNumber(
          activeOwnerLayer,
          'data-linked-source-register-product-owner-offset-px'
        ),
        inactiveProductOffsetPx: readNumber(
          inactiveOwnerLayer,
          'data-linked-source-register-product-owner-offset-px'
        ),
        sharedScrollLeft: camera.sharedScrollLeft,
        layoutShiftPx: Math.max(
          Math.abs(groupRect.left - startRects.group.left),
          Math.abs(groupRect.top - startRects.group.top),
          Math.abs(sourceSurfaceRect.left - startRects.sourceSurface.left),
          Math.abs(sourceSurfaceRect.top - startRects.sourceSurface.top),
          Math.abs(activeLayerRect.left - (startRects.activeLayer.left + expectedOffsetPx)),
          Math.abs(activeLayerRect.top - startRects.activeLayer.top),
          Math.abs(inactiveLayerRect.left - startRects.inactiveLayer.left),
          Math.abs(inactiveLayerRect.top - startRects.inactiveLayer.top),
          Math.abs(baseProductRect.left - startRects.baseProductLayer.left),
          Math.abs(baseProductRect.top - startRects.baseProductLayer.top),
          Math.abs(
            activeProductRect.left - (startRects.activeProductContent.left + expectedOffsetPx)
          ),
          Math.abs(activeProductRect.top - startRects.activeProductContent.top),
          Math.abs(inactiveProductRect.left - startRects.inactiveProductContent.left),
          Math.abs(inactiveProductRect.top - startRects.inactiveProductContent.top)
        ),
        fixedVisualLayerTransformCount,
      });
    };

    const dispatchDurations: number[] = [];
    const moveCount = 180;
    const amplitudePx = pxPerBase * 9;
    for (let i = 1; i <= moveCount; i++) {
      const phase = i / moveCount;
      const expectedDx = Math.sin(phase * Math.PI * 2) * amplitudePx;
      const t0 = performance.now();
      dispatchPointer(sourceSurface, 'pointermove', {
        pointerId: activeRowKind === 'left-source' ? 301 : 302,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: startX + expectedDx,
        clientY: startY,
      });
      dispatchDurations.push(performance.now() - t0);
      recordSample('sync');
      await waitFrame();
      recordSample('paint');
    }

    const duringWorkbench = readWorkbenchCounters();
    dispatchPointer(sourceSurface, 'pointerup', {
      pointerId: activeRowKind === 'left-source' ? 301 : 302,
      pointerType: 'mouse',
      button: 0,
      buttons: 0,
      clientX: startX,
      clientY: startY,
    });
    await waitFrame();
    await waitFrame();
    collectFrames = false;
    longtaskObserver?.disconnect();

    const snappedValues = samples.map((sample) => sample.latestValue);
    const snappedTransitionCount = snappedValues.reduce((count, value, index) => {
      if (index === 0) return value === startValue ? count : count + 1;
      return value === snappedValues[index - 1] ? count : count + 1;
    }, 0);
    const presentationErrors = samples.map((sample) =>
      Math.abs(sample.presentationOffsetPx - sample.expectedOffsetPx)
    );
    const unsyncedPresentationErrors = samples
      .filter((sample) => sample.latestValue !== sample.renderedValue)
      .map((sample) => Math.abs(sample.presentationOffsetPx - sample.expectedOffsetPx));
    const activeContentOffsetErrors = samples.map((sample) =>
      Math.abs(sample.activeLayerOffsetPx - sample.expectedOffsetPx)
    );
    const activeProductOwnerOffsetErrors = samples.map((sample) =>
      Math.abs(sample.activeProductOffsetPx - sample.expectedOffsetPx)
    );
    const scrollErrors = samples.map(
      (sample) => sample.sharedScrollLeft - initialCamera.sharedScrollLeft
    );
    const afterWorkbench = readWorkbenchCounters();

    return {
      rowKind: activeRowKind,
      sampleCount: samples.length,
      syncSampleCount: samples.filter((sample) => sample.phase === 'sync').length,
      renderLagSampleCount: samples.filter((sample) => sample.latestValue !== sample.renderedValue)
        .length,
      startValue,
      minLatestValue: Math.min(...snappedValues),
      maxLatestValue: Math.max(...snappedValues),
      snappedTransitionCount,
      previewCommandDuring:
        duringWorkbench.previewCommandCount - initialWorkbench.previewCommandCount,
      modelBuildDuring: duringWorkbench.modelBuildCount - initialWorkbench.modelBuildCount,
      commitCommandTotal: afterWorkbench.commitCommandCount - initialWorkbench.commitCommandCount,
      presentationOffsetErrorMaxPx: Math.max(0, ...presentationErrors),
      unsyncedPresentationOffsetErrorMaxPx: Math.max(0, ...unsyncedPresentationErrors),
      activeContentOffsetErrorMaxPx: Math.max(0, ...activeContentOffsetErrors),
      activeProductOwnerOffsetErrorMaxPx: Math.max(0, ...activeProductOwnerOffsetErrors),
      inactiveContentOffsetErrorMaxPx: maxAbs(
        samples.map((sample) => sample.inactiveLayerOffsetPx)
      ),
      inactiveProductOwnerOffsetErrorMaxPx: maxAbs(
        samples.map((sample) => sample.inactiveProductOffsetPx)
      ),
      baseProductOffsetErrorMaxPx: maxAbs(samples.map((sample) => sample.baseProductOffsetPx)),
      scrollDeltaMaxPx: maxAbs(scrollErrors),
      layoutShiftMaxPx: Math.max(0, ...samples.map((sample) => sample.layoutShiftPx)),
      fixedVisualLayerTransformCount: Math.max(
        0,
        ...samples.map((sample) => sample.fixedVisualLayerTransformCount)
      ),
      dispatchP95Ms: quantile(dispatchDurations, 95),
      dispatchMaxMs: Math.max(...dispatchDurations),
      frameIntervalP95Ms: quantile(frameIntervals.slice(1), 95),
      frameIntervalMaxMs: Math.max(...frameIntervals.slice(1)),
      longtaskCount: longtasks.length,
      longtaskTotalMs: longtasks.reduce((total, task) => total + task.duration, 0),
    };
  }, rowKind);
}

export async function readWorkbenchState(workbench: Locator) {
  return workbench.evaluate((el) => {
    const rawTrace = el.getAttribute('data-workbench-last-command-trace') ?? '';
    return {
      previewActive: el.getAttribute('data-workbench-preview-active') === 'true',
      previewCommand: el.getAttribute('data-workbench-preview-command') ?? '',
      baseDesignVersion: Number(el.getAttribute('data-workbench-base-design-version') ?? 0),
      renderDesignVersion: Number(el.getAttribute('data-workbench-render-design-version') ?? 0),
      previewFrameCount: Number(el.getAttribute('data-workbench-preview-frame-count') ?? 0),
      previewCommandCount: Number(el.getAttribute('data-workbench-preview-command-count') ?? 0),
      commitCommandCount: Number(el.getAttribute('data-workbench-commit-command-count') ?? 0),
      fieldCommitAttemptCount: Number(
        el.getAttribute('data-workbench-field-commit-attempt-count') ?? 0
      ),
      lastFieldCommitId: el.getAttribute('data-workbench-last-field-commit-id') ?? '',
      lastFieldCommitValue: Number(el.getAttribute('data-workbench-last-field-commit-value') ?? 0),
      lastFieldCommitResolveStatus:
        el.getAttribute('data-workbench-last-field-commit-resolve-status') ?? '',
      lastFieldCommitRejectReason:
        el.getAttribute('data-workbench-last-field-commit-reject-reason') ?? '',
      previewThrottleMs: Number(el.getAttribute('data-workbench-preview-throttle-ms') ?? 0),
      modelBuildCount: Number(el.getAttribute('data-workbench-model-build-count') ?? 0),
      lastCommandTrace: rawTrace ? JSON.parse(rawTrace) : null,
    };
  });
}

export async function readSourceRegisterEndState(group: Locator) {
  return group.evaluate((el) => ({
    endCount: Number(el.getAttribute('data-source-register-end-count') ?? 0),
    commitHandlerCallCount: Number(
      el.getAttribute('data-source-register-commit-handler-call-count') ?? 0
    ),
    commitHandlerLastFieldId:
      el.getAttribute('data-source-register-commit-handler-last-field-id') ?? '',
    commitHandlerLastValue: Number(
      el.getAttribute('data-source-register-commit-handler-last-value') ?? 0
    ),
    lastFieldId: el.getAttribute('data-source-register-last-end-field-id') ?? '',
    lastValue: Number(el.getAttribute('data-source-register-last-end-value') ?? 0),
    lastCommit: el.getAttribute('data-source-register-last-end-commit') ?? '',
    lastHasCommitHandler: el.getAttribute('data-source-register-last-end-has-commit-handler') ?? '',
  }));
}

export async function readRegisteredAssemblyViewport(viewport: Locator) {
  return viewport.evaluate((el) => ({
    pxPerBase: Number(el.getAttribute('data-registered-px-per-base') ?? 0),
    rowScrollLefts: Array.from(el.querySelectorAll<HTMLElement>('[data-row-id]')).map((row) =>
      Number(row.getAttribute('data-registered-scroll-left') ?? 0)
    ),
    contentOffsets: Array.from(
      el.querySelectorAll<HTMLElement>('[data-registered-source-register-content-layer="true"]')
    ).map((layer) => ({
      rowKind: layer.getAttribute('data-registered-source-register-content-row-kind') ?? '',
      offsetPx: Number(
        layer.getAttribute('data-registered-source-register-content-offset-px') ?? 0
      ),
      transform: layer.style.transform,
    })),
    visualTransforms: Array.from(
      el.querySelectorAll<HTMLElement>('[data-registered-source-register-visual-layer]')
    ).map((layer) => ({
      rowKind: layer.getAttribute('data-registered-source-register-visual-row-kind') ?? '',
      transform: layer.style.transform,
    })),
    productOwnerOffsets: Array.from(
      el.querySelectorAll<HTMLElement>('[data-registered-source-register-product-owner-layer]')
    ).map((layer) => {
      const content = layer.querySelector<HTMLElement>(
        '[data-registered-source-register-product-owner-content="true"]'
      );
      return {
        owner: layer.getAttribute('data-registered-source-register-product-owner-layer') ?? '',
        active: layer.getAttribute('data-registered-source-register-product-owner-active') ?? '',
        offsetPx: Number(
          layer.getAttribute('data-registered-source-register-product-owner-offset-px') ?? 0
        ),
        transform: content?.style.transform ?? '',
      };
    }),
    endState: {
      endCount: Number(el.getAttribute('data-registered-source-register-end-count') ?? 0),
      commitHandlerCallCount: Number(
        el.getAttribute('data-registered-source-register-commit-handler-call-count') ?? 0
      ),
      commitHandlerLastFieldId:
        el.getAttribute('data-registered-source-register-commit-handler-last-field-id') ?? '',
      commitHandlerLastValue: Number(
        el.getAttribute('data-registered-source-register-commit-handler-last-value') ?? 0
      ),
      lastFieldId: el.getAttribute('data-registered-source-register-last-end-field-id') ?? '',
      lastValue: Number(el.getAttribute('data-registered-source-register-last-end-value') ?? 0),
      lastCommit: el.getAttribute('data-registered-source-register-last-end-commit') ?? '',
      lastHasCommitHandler:
        el.getAttribute('data-registered-source-register-last-end-has-commit-handler') ?? '',
    },
  }));
}

export async function expectRegisteredSourceRegisterReleaseSettles(input: {
  workbench: Locator;
  viewport: Locator;
  sourceSurface: Locator;
  deltaBp: number;
  moveDeltaBp?: number;
  pointerId?: number;
}) {
  const {
    workbench,
    viewport,
    sourceSurface,
    deltaBp,
    moveDeltaBp = deltaBp,
    pointerId = 171,
  } = input;
  if (deltaBp === 0) throw new Error('Use a non-zero source-register delta for settlement proof.');

  const beforeWorkbench = await readWorkbenchState(workbench);
  const beforeViewport = await readRegisteredAssemblyViewport(viewport);
  const pxPerBase = beforeViewport.pxPerBase || 8;
  const startValue = Number(
    await sourceSurface.getAttribute('data-registered-source-register-value')
  );
  const fieldId = await sourceSurface.getAttribute('data-registered-source-register-field-id');
  const expectedMoveValue = startValue + moveDeltaBp;
  const expectedReleaseValue = startValue + deltaBp;
  const dragPoint = await sourceRegisterDragPoint(sourceSurface);
  const moveX =
    dragPoint.x -
    moveDeltaBp * pxPerBase -
    Math.sign(moveDeltaBp || deltaBp) * Math.min(pxPerBase * 0.35, 3);
  const releaseX =
    dragPoint.x - deltaBp * pxPerBase - Math.sign(deltaBp) * Math.min(pxPerBase * 0.35, 3);

  await sourceSurface.dispatchEvent('pointerdown', {
    pointerId,
    pointerType: 'mouse',
    button: 0,
    buttons: 1,
    clientX: dragPoint.x,
    clientY: dragPoint.y,
    bubbles: true,
    cancelable: true,
  });
  await expect(sourceSurface).toHaveAttribute('data-registered-source-register-dragging', 'true');

  await sourceSurface.dispatchEvent('pointermove', {
    pointerId,
    pointerType: 'mouse',
    button: 0,
    buttons: 1,
    clientX: moveX,
    clientY: dragPoint.y,
    bubbles: true,
    cancelable: true,
  });
  await expect
    .poll(
      async () => Number(await sourceSurface.getAttribute('data-registered-source-register-value')),
      { timeout: 3000 }
    )
    .toBe(expectedMoveValue);
  const movePreviewValue = Number(
    await sourceSurface.getAttribute('data-registered-source-register-value')
  );
  const duringWorkbench = await readWorkbenchState(workbench);
  expect(duringWorkbench.previewCommandCount).toBe(beforeWorkbench.previewCommandCount);
  expect(duringWorkbench.modelBuildCount).toBe(beforeWorkbench.modelBuildCount);
  expect(duringWorkbench.baseDesignVersion).toBe(beforeWorkbench.baseDesignVersion);

  await sourceSurface.dispatchEvent('pointerup', {
    pointerId,
    pointerType: 'mouse',
    button: 0,
    buttons: 0,
    clientX: releaseX,
    clientY: dragPoint.y,
    bubbles: true,
    cancelable: true,
  });
  await expect(sourceSurface).toHaveAttribute('data-registered-source-register-dragging', 'false');
  const afterReleaseViewport = await readRegisteredAssemblyViewport(viewport);
  expect(afterReleaseViewport.endState.lastFieldId).toBe(fieldId);
  expect(afterReleaseViewport.endState.lastValue).toBe(expectedReleaseValue);
  expect(afterReleaseViewport.endState.commitHandlerLastValue).toBe(expectedReleaseValue);
  expect(afterReleaseViewport.endState.lastCommit).toBe('true');

  await expect
    .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, { timeout: 3000 })
    .toBe(beforeWorkbench.commitCommandCount + 1);
  await expect
    .poll(async () => (await readWorkbenchState(workbench)).baseDesignVersion, { timeout: 3000 })
    .toBeGreaterThan(beforeWorkbench.baseDesignVersion);

  const settledValue = Number(
    await sourceSurface.getAttribute('data-registered-source-register-value')
  );
  expect(settledValue).toBe(expectedReleaseValue);
  const afterViewport = await readRegisteredAssemblyViewport(viewport);
  expect(afterViewport.contentOffsets.every((layer) => layer.offsetPx === 0)).toBe(true);
  expect(afterViewport.productOwnerOffsets.every((layer) => layer.offsetPx === 0)).toBe(true);

  return {
    fieldId,
    startValue,
    movePreviewValue,
    releaseValue: expectedReleaseValue,
    settledValue,
    expectedMoveValue,
    expectedReleaseValue,
  };
}

export async function readGoldenGateProductOverhangRegisterProof(
  desktopPage: Page,
  junctionIndex = 0
) {
  return desktopPage.evaluate(async (index) => {
    const bridge = (
      window as unknown as {
        __test?: {
          getDesignStore?: () => {
            activeDesignId: string | null;
            designs: Record<
              string,
              {
                id: string;
                goldenGateJunctions?: Array<{
                  junctionIndex: number;
                  junctionPosition: number;
                  offset: number;
                  overhangStart: number;
                  overhangEnd: number;
                  overhang: string;
                }>;
              }
            >;
          };
          getJunctionWorkbenchModels?: (designId?: string) => Promise<
            Array<{
              junctionIndex: number;
              rows: Array<{
                kind: string;
                anchorRowPosition: number;
                constraints?: Array<{
                  kind: string;
                  startBioCol: number;
                  endBioCol: number;
                  label: string;
                }>;
              }>;
            }>
          >;
        };
      }
    ).__test;
    if (!bridge?.getDesignStore || !bridge.getJunctionWorkbenchModels) {
      throw new Error('Missing junction workbench test bridge.');
    }
    const store = bridge.getDesignStore();
    const designId = store.activeDesignId;
    const design = designId ? store.designs[designId] : null;
    if (!design) throw new Error('Missing active design.');
    const junction = design.goldenGateJunctions?.find((item) => item.junctionIndex === index);
    if (!junction) throw new Error(`Missing Golden Gate junction ${index}.`);
    const model = (await bridge.getJunctionWorkbenchModels(design.id)).find(
      (item) => item.junctionIndex === index
    );
    const product = model?.rows.find((row) => row.kind === 'product');
    const constraint = product?.constraints?.find((item) => item.kind === 'fixed-overhang');
    if (!product || !constraint) throw new Error('Missing Golden Gate product overhang model.');
    return {
      designId: design.id,
      junctionIndex: index,
      junction,
      product: {
        anchorRowPosition: product.anchorRowPosition,
        constraint,
      },
    };
  }, junctionIndex);
}

export async function recreateActiveAssemblyDraft(desktopPage: Page) {
  await desktopPage.evaluate(() => {
    const bridge = (
      window as unknown as {
        __test?: {
          getDesignStore?: () => {
            activeDesignId: string | null;
            clearDraftAssembly: (designId: string) => void;
            draftAssembly: (designId: string) => void;
          };
        };
      }
    ).__test;
    const store = bridge?.getDesignStore?.();
    const designId = store?.activeDesignId;
    if (!store || !designId) throw new Error('Missing active design store.');
    store.clearDraftAssembly(designId);
    store.draftAssembly(designId);
  });
  await desktopPage.waitForFunction(() => {
    const bridge = (
      window as unknown as {
        __test?: {
          getDesignStore?: () => {
            activeDesignId: string | null;
            designs: Record<
              string,
              {
                assemblyState?: string;
                designPrimers?: unknown[];
                goldenGateJunctions?: unknown[];
              }
            >;
          };
        };
      }
    ).__test;
    const store = bridge?.getDesignStore?.();
    const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
    return (
      design?.assemblyState === 'ready' &&
      (design.designPrimers?.length ?? 0) > 0 &&
      (design.goldenGateJunctions?.length ?? 0) > 0
    );
  });
}

export async function readGoldenGatePrimerRangeSnapshot(desktopPage: Page) {
  return desktopPage.evaluate(() => {
    const bridge = (
      window as unknown as {
        __test?: {
          getDesignStore?: () => {
            activeDesignId: string | null;
            designs: Record<
              string,
              {
                id: string;
                version: number;
                designPrimers?: Array<{
                  fragmentIndex: number;
                  forward: {
                    id: string;
                    sequence: string;
                    junctionIndex: number | null;
                    pbs: { start: number; end: number };
                    overhang: { length: number };
                    goldenGateOverhang?: {
                      fullSequence: string;
                      overhang: string;
                      literalExtra: string;
                    };
                  };
                  reverse: {
                    id: string;
                    sequence: string;
                    junctionIndex: number | null;
                    pbs: { start: number; end: number };
                    overhang: { length: number };
                    goldenGateOverhang?: {
                      fullSequence: string;
                      overhang: string;
                      literalExtra: string;
                    };
                  };
                }>;
                goldenGateJunctions?: Array<{
                  junctionIndex: number;
                  offset: number;
                  overhangStart: number;
                  overhangEnd: number;
                  overhang: string;
                }>;
              }
            >;
          };
        };
      }
    ).__test;
    const store = bridge?.getDesignStore?.();
    const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
    if (!design) throw new Error('Missing active design.');
    return {
      designId: design.id,
      version: design.version,
      primers: (design.designPrimers ?? []).map((pair) => ({
        fragmentIndex: pair.fragmentIndex,
        forward: {
          id: pair.forward.id,
          junctionIndex: pair.forward.junctionIndex,
          sequenceLength: pair.forward.sequence.length,
          sequence: pair.forward.sequence,
          pbsStart: pair.forward.pbs.start,
          pbsEnd: pair.forward.pbs.end,
          pbsLength: pair.forward.pbs.end - pair.forward.pbs.start,
          overhangLength: pair.forward.overhang.length,
          goldenGateFullLength: pair.forward.goldenGateOverhang?.fullSequence.length ?? 0,
          goldenGateFullSequence: pair.forward.goldenGateOverhang?.fullSequence ?? '',
          goldenGateOverhang: pair.forward.goldenGateOverhang?.overhang ?? '',
          literalExtra: pair.forward.goldenGateOverhang?.literalExtra ?? '',
        },
        reverse: {
          id: pair.reverse.id,
          junctionIndex: pair.reverse.junctionIndex,
          sequenceLength: pair.reverse.sequence.length,
          sequence: pair.reverse.sequence,
          pbsStart: pair.reverse.pbs.start,
          pbsEnd: pair.reverse.pbs.end,
          pbsLength: pair.reverse.pbs.end - pair.reverse.pbs.start,
          overhangLength: pair.reverse.overhang.length,
          goldenGateFullLength: pair.reverse.goldenGateOverhang?.fullSequence.length ?? 0,
          goldenGateFullSequence: pair.reverse.goldenGateOverhang?.fullSequence ?? '',
          goldenGateOverhang: pair.reverse.goldenGateOverhang?.overhang ?? '',
          literalExtra: pair.reverse.goldenGateOverhang?.literalExtra ?? '',
        },
      })),
      junctions: (design.goldenGateJunctions ?? []).map((junction) => ({
        junctionIndex: junction.junctionIndex,
        offset: junction.offset,
        overhangStart: junction.overhangStart,
        overhangEnd: junction.overhangEnd,
        overhang: junction.overhang,
      })),
    };
  });
}

export async function readWorkbenchPrimerOverlaySnapshot(viewport: Locator) {
  return viewport.evaluate((root) =>
    Array.from(root.querySelectorAll<HTMLElement>('[data-workbench-primer-overlay="true"]'))
      .flatMap((overlay) => {
        const testId = overlay.getAttribute('data-testid') ?? '';
        const rowId = testId.startsWith('workbench-primer-overlay-')
          ? testId.slice('workbench-primer-overlay-'.length)
          : testId;
        const raw = overlay.dataset.workbenchPrimerOverlayDrawnPrimers ?? '[]';
        const primers = JSON.parse(raw) as Array<{
          id: string;
          sourcePrimerId?: string;
          dir: string;
          start: number;
          end: number;
          overhangLength?: number;
          junctionIndex?: number;
          isScarMarkerOnly?: boolean;
          bases: string;
        }>;
        return primers.map((primer) => ({
          rowId,
          key: primer.sourcePrimerId ?? primer.id,
          id: primer.id,
          sourcePrimerId: primer.sourcePrimerId,
          dir: primer.dir,
          start: primer.start,
          end: primer.end,
          overhangLength: primer.overhangLength ?? 0,
          junctionIndex: primer.junctionIndex,
          isScarMarkerOnly: primer.isScarMarkerOnly === true,
          bases: primer.bases,
        }));
      })
      .sort((a, b) =>
        `${a.rowId}:${a.key}:${a.dir}:${a.start}:${a.end}`.localeCompare(
          `${b.rowId}:${b.key}:${b.dir}:${b.start}:${b.end}`
        )
      )
  );
}

export async function expectGoldenGateOverhangReleaseSettles(input: {
  desktopPage: Page;
  workbench: Locator;
  viewport: Locator;
  productSurface: Locator;
  deltaBp: number;
  moveDeltaBp?: number;
  junctionIndex?: number;
}) {
  const {
    desktopPage,
    workbench,
    viewport,
    productSurface,
    deltaBp,
    moveDeltaBp = deltaBp,
    junctionIndex = 0,
  } = input;
  if (deltaBp === 0) throw new Error('Use a non-zero overhang delta for settlement proof.');

  const beforeWorkbench = await readWorkbenchState(workbench);
  const beforeProof = await readGoldenGateProductOverhangRegisterProof(desktopPage, junctionIndex);
  const handle = viewport.getByTestId('junction-field-handle-goldenGateOverhang-boundary').first();
  await expect(handle).toHaveAttribute('data-handle-variant', 'goldenGateOverhang');
  await handle.scrollIntoViewIfNeeded();
  await expect(handle).toBeVisible();
  const pxPerBase =
    Number(await viewport.getAttribute('data-registered-px-per-base')) ||
    Number(await handle.getAttribute('data-px-per-base')) ||
    8;
  const box = await handle.boundingBox();
  if (!box) throw new Error('Golden Gate overhang handle is not visible.');
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  const expectedMoveOffset = beforeProof.junction.offset + moveDeltaBp;
  const expectedReleaseOffset = beforeProof.junction.offset + deltaBp;
  const moveX =
    startX +
    moveDeltaBp * pxPerBase +
    Math.sign(moveDeltaBp || deltaBp) * Math.min(pxPerBase * 0.35, 3);
  const releaseX =
    startX + deltaBp * pxPerBase + Math.sign(deltaBp) * Math.min(pxPerBase * 0.35, 3);

  const dispatchWindowMouse = (type: 'mousemove' | 'mouseup', x: number, y: number) =>
    desktopPage.evaluate(
      ({ eventType, clientX, clientY }) => {
        window.dispatchEvent(
          new MouseEvent(eventType, {
            bubbles: true,
            cancelable: true,
            button: 0,
            buttons: eventType === 'mouseup' ? 0 : 1,
            clientX,
            clientY,
          })
        );
      },
      { eventType: type, clientX: x, clientY: y }
    );
  const syntheticReleaseWithoutMove = moveDeltaBp !== deltaBp;
  if (syntheticReleaseWithoutMove) {
    await handle.dispatchEvent('mousedown', {
      button: 0,
      buttons: 1,
      clientX: startX,
      clientY: startY,
      bubbles: true,
      cancelable: true,
    });
    await dispatchWindowMouse('mousemove', moveX, startY);
  } else {
    await desktopPage.mouse.move(startX, startY);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(moveX, startY);
  }
  await expect
    .poll(async () => Number(await handle.getAttribute('data-field-value')), { timeout: 3000 })
    .toBe(expectedMoveOffset);
  if (moveDeltaBp === deltaBp) {
    await expect(productSurface).toHaveAttribute('data-live-overlap-kind', 'goldengate-overhang');
  }
  const duringWorkbench = await readWorkbenchState(workbench);
  expect(duringWorkbench.previewCommandCount).toBe(beforeWorkbench.previewCommandCount);
  expect(duringWorkbench.modelBuildCount).toBe(beforeWorkbench.modelBuildCount);
  expect(duringWorkbench.baseDesignVersion).toBe(beforeWorkbench.baseDesignVersion);

  if (syntheticReleaseWithoutMove) {
    await dispatchWindowMouse('mouseup', releaseX, startY);
  } else {
    await desktopPage.mouse.up();
  }
  await expect(productSurface).not.toHaveAttribute('data-live-overlap-preview-active');
  await expect
    .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, { timeout: 3000 })
    .toBe(beforeWorkbench.commitCommandCount + 1);
  await expect
    .poll(async () => (await readWorkbenchState(workbench)).baseDesignVersion, { timeout: 3000 })
    .toBeGreaterThan(beforeWorkbench.baseDesignVersion);
  await expect
    .poll(
      async () =>
        (await readGoldenGateProductOverhangRegisterProof(desktopPage, junctionIndex)).junction
          .offset,
      { timeout: 3000 }
    )
    .toBe(expectedReleaseOffset);

  const afterProof = await readGoldenGateProductOverhangRegisterProof(desktopPage, junctionIndex);
  expect(afterProof.junction.offset).toBe(expectedReleaseOffset);
  expect(afterProof.product.constraint.startBioCol).toBe(
    beforeProof.product.constraint.startBioCol + deltaBp
  );
  expect(afterProof.product.constraint.endBioCol).toBe(
    beforeProof.product.constraint.endBioCol + deltaBp
  );
  await expect(handle).toHaveAttribute('data-field-value', String(expectedReleaseOffset));

  return {
    startOffset: beforeProof.junction.offset,
    movePreviewOffset: expectedMoveOffset,
    releaseOffset: expectedReleaseOffset,
    settledOffset: afterProof.junction.offset,
    releaseStartBioCol: beforeProof.product.constraint.startBioCol + deltaBp,
    releaseEndBioCol: beforeProof.product.constraint.endBioCol + deltaBp,
  };
}

export async function runRegisteredSourceDragRegressionProbe(
  sourceSurface: Locator,
  options: { moves: number; amplitudePx: number }
) {
  return sourceSurface.evaluate(async (surface, input) => {
    const workbench = surface.closest<HTMLElement>('[data-testid="junction-workbench"]');
    const viewport = surface.closest<HTMLElement>('[data-testid="registered-assembly-viewport"]');
    if (!workbench) throw new Error('Missing junction workbench for drag regression probe.');
    if (!viewport)
      throw new Error('Missing registered assembly viewport for drag regression probe.');

    const readNumber = (el: Element, attr: string): number => {
      const value = Number(el.getAttribute(attr) ?? 0);
      return Number.isFinite(value) ? value : 0;
    };
    const readWorkbenchCounters = () => ({
      previewCommandCount: readNumber(workbench, 'data-workbench-preview-command-count'),
      modelBuildCount: readNumber(workbench, 'data-workbench-model-build-count'),
    });
    const rowScrolls = () =>
      Array.from(viewport.querySelectorAll<HTMLElement>('[data-row-id]')).map((row) =>
        readNumber(row, 'data-registered-scroll-left')
      );
    const contentLayers = () =>
      Array.from(
        viewport.querySelectorAll<HTMLElement>(
          '[data-registered-source-register-content-layer="true"]'
        )
      );
    const activeRowKind: 'left-source' | 'right-source' =
      surface.getAttribute('data-testid') === 'registered-assembly-pan-surface-right-source'
        ? 'right-source'
        : 'left-source';
    const activeProductOwner: 'left' | 'right' = activeRowKind === 'left-source' ? 'left' : 'right';
    const activeContentLayer = () =>
      contentLayers().find(
        (layer) =>
          layer.getAttribute('data-registered-source-register-content-row-kind') === activeRowKind
      );
    const activeProductOwnerLayer = () =>
      viewport.querySelector<HTMLElement>(
        `[data-registered-source-register-product-owner-layer="${activeProductOwner}"]`
      );
    const staticFrameRects = () =>
      Array.from(
        viewport.querySelectorAll<HTMLElement>('[data-registered-viewer-frame="true"]')
      ).map((frame) => {
        const rect = frame.getBoundingClientRect();
        return {
          key: frame.getAttribute('data-testid') ?? '',
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
        };
      });
    const primerHandleRects = () =>
      Array.from(
        viewport.querySelectorAll<HTMLElement>(
          'button[data-field-kind="primerPbs"],button[data-field-kind="primerTail"]'
        )
      ).map((handle) => {
        const rect = handle.getBoundingClientRect();
        const rowId =
          handle.closest<HTMLElement>('[data-row-id]')?.getAttribute('data-row-id') ?? '';
        const frame = handle.closest<HTMLElement>('[data-registered-viewer-frame="true"]');
        const frameRect = frame?.getBoundingClientRect();
        return {
          key: `${rowId}:${handle.getAttribute('data-field-id') ?? ''}:${
            handle.getAttribute('data-field-role') ?? ''
          }`,
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          escapePx: frameRect
            ? Math.max(0, frameRect.left - rect.left, rect.right - frameRect.right)
            : 0,
        };
      });
    const maxRectDrift = (
      baseline: Array<{ key: string; left: number; top: number; right: number; bottom: number }>,
      current: Array<{ key: string; left: number; top: number; right: number; bottom: number }>
    ) => {
      let max = 0;
      const byKey = new Map(baseline.map((rect) => [rect.key, rect]));
      for (const rect of current) {
        const before = byKey.get(rect.key);
        if (!before) continue;
        max = Math.max(
          max,
          Math.abs(rect.left - before.left),
          Math.abs(rect.top - before.top),
          Math.abs(rect.right - before.right),
          Math.abs(rect.bottom - before.bottom)
        );
      }
      return max;
    };
    const quantile = (values: number[], percentile: number) => {
      if (values.length === 0) return 0;
      const sorted = [...values].sort((a, b) => a - b);
      const index = Math.min(
        sorted.length - 1,
        Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1)
      );
      return sorted[index];
    };
    const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
    const dispatchPointer = (type: string, clientX: number, clientY: number, buttons: number) => {
      surface.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 77,
          pointerType: 'mouse',
          isPrimary: true,
          button: type === 'pointerup' ? 0 : 0,
          buttons,
          clientX,
          clientY,
        })
      );
    };

    const longtasks: Array<{ startTime: number; duration: number }> = [];
    const observer =
      typeof PerformanceObserver !== 'undefined'
        ? new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              longtasks.push({ startTime: entry.startTime, duration: entry.duration });
            }
          })
        : null;
    try {
      observer?.observe({ type: 'longtask', buffered: false });
    } catch {}

    const surfaceRect = surface.getBoundingClientRect();
    const startX = surfaceRect.left + Math.min(96, Math.max(24, surfaceRect.width / 5));
    const y = surfaceRect.top + surfaceRect.height / 2;
    const pxPerBase = readNumber(viewport, 'data-registered-px-per-base') || 8;
    const beforeCounters = readWorkbenchCounters();
    const beforeScrolls = rowScrolls();
    const beforeFrameRects = staticFrameRects();
    const beforePrimerRects = primerHandleRects();
    const frameTimes: number[] = [];
    let rafActive = true;
    const rafLoop = (ts: number) => {
      frameTimes.push(ts);
      if (rafActive) requestAnimationFrame(rafLoop);
    };
    requestAnimationFrame(rafLoop);

    const dragStartAt = performance.now();
    dispatchPointer('pointerdown', startX, y, 1);
    await nextFrame();

    const samples: Array<{
      expectedDx: number;
      activeOffsetPx: number;
      activeStyleTransform: string;
      rowScrollDeltaPx: number;
      staticFrameDriftPx: number;
      primerHandleDriftPx: number;
      primerHandleEscapePx: number;
      productOwnerOffsetPx: number;
      productOwnerSnapErrorPx: number;
    }> = [];
    const dispatchDurations: number[] = [];
    const moves = Math.max(1, input.moves);
    for (let index = 0; index < moves; index++) {
      const phase = moves === 1 ? 1 : index / (moves - 1);
      const expectedDx = Math.sin(phase * Math.PI * 2) * input.amplitudePx;
      const started = performance.now();
      dispatchPointer('pointermove', startX + expectedDx, y, 1);
      dispatchDurations.push(performance.now() - started);
      await nextFrame();
      const layer = activeContentLayer();
      const activeOffsetPx = layer
        ? readNumber(layer, 'data-registered-source-register-content-offset-px')
        : 0;
      const activeStyleTransform = layer ? layer.style.transform : '';
      const productOwnerLayer = activeProductOwnerLayer();
      const productOwnerOffsetPx = productOwnerLayer
        ? readNumber(productOwnerLayer, 'data-registered-source-register-product-owner-offset-px')
        : 0;
      const expectedSnappedOffsetPx = Math.round(expectedDx / pxPerBase) * pxPerBase;
      const scrolls = rowScrolls();
      const primerRects = primerHandleRects();
      samples.push({
        expectedDx,
        activeOffsetPx,
        activeStyleTransform,
        rowScrollDeltaPx: Math.max(
          0,
          ...scrolls.map((scrollLeft, scrollIndex) =>
            Math.abs(scrollLeft - (beforeScrolls[scrollIndex] ?? scrollLeft))
          )
        ),
        staticFrameDriftPx: maxRectDrift(beforeFrameRects, staticFrameRects()),
        primerHandleDriftPx: maxRectDrift(beforePrimerRects, primerRects),
        primerHandleEscapePx: Math.max(0, ...primerRects.map((rect) => rect.escapePx)),
        productOwnerOffsetPx,
        productOwnerSnapErrorPx: Math.abs(productOwnerOffsetPx - expectedSnappedOffsetPx),
      });
    }
    const duringCounters = readWorkbenchCounters();
    const dragEndAt = performance.now();
    dispatchPointer('pointerup', startX, y, 0);
    await nextFrame();
    rafActive = false;
    observer?.disconnect();
    const dragLongtasks = longtasks.filter(
      (task) => task.startTime + task.duration >= dragStartAt && task.startTime <= dragEndAt
    );

    const frameIntervals = frameTimes
      .slice(1)
      .map((time, index) => time - frameTimes[index])
      .filter((value) => Number.isFinite(value) && value >= 0);

    return {
      moveCount: moves,
      dispatchP95Ms: quantile(dispatchDurations, 95),
      dispatchMaxMs: Math.max(0, ...dispatchDurations),
      frameIntervalP95Ms: quantile(frameIntervals, 95),
      frameIntervalMaxMs: Math.max(0, ...frameIntervals),
      modelBuildDelta: duringCounters.modelBuildCount - beforeCounters.modelBuildCount,
      previewCommandDelta: duringCounters.previewCommandCount - beforeCounters.previewCommandCount,
      scrollDeltaMaxPx: Math.max(0, ...samples.map((sample) => sample.rowScrollDeltaPx)),
      activeTransformErrorMaxPx: Math.max(
        0,
        ...samples.map((sample) => Math.abs(sample.activeOffsetPx - sample.expectedDx))
      ),
      sourceRowStyleTransformAlwaysEmpty: samples.every(
        (sample) => sample.activeStyleTransform === ''
      ),
      activeSnappedOffsetErrorMaxPx: Math.max(
        0,
        ...samples.map((sample) =>
          Math.abs(sample.activeOffsetPx - Math.round(sample.expectedDx / pxPerBase) * pxPerBase)
        )
      ),
      staticFrameDriftMaxPx: Math.max(0, ...samples.map((sample) => sample.staticFrameDriftPx)),
      primerHandleDriftMaxPx: Math.max(0, ...samples.map((sample) => sample.primerHandleDriftPx)),
      primerHandleEscapeMaxPx: Math.max(0, ...samples.map((sample) => sample.primerHandleEscapePx)),
      productOwnerSnapErrorMaxPx: Math.max(
        0,
        ...samples.map((sample) => sample.productOwnerSnapErrorPx)
      ),
      productOwnerUniqueOffsetCount: new Set(samples.map((sample) => sample.productOwnerOffsetPx))
        .size,
      longtaskCount: dragLongtasks.length,
      longtaskTotalMs: dragLongtasks.reduce((total, task) => total + task.duration, 0),
    };
  }, options);
}

export async function readSourceRegisterHarnessState(sourceSurface: Locator) {
  return sourceSurface.evaluate((el) => ({
    value: Number(el.getAttribute('data-linked-source-register-value')),
    moveCount: Number(el.getAttribute('data-linked-source-register-move-count') ?? 0),
    deltaPx: Number(el.getAttribute('data-linked-source-register-delta-px') ?? 0),
    pxPerBase: Number(el.getAttribute('data-linked-source-register-px-per-base') ?? 0),
    visualOffsetPx: Number(el.getAttribute('data-linked-source-register-visual-offset-px') ?? 0),
  }));
}

export async function sourceRegisterDragPoint(
  sourceSurface: Locator
): Promise<{ x: number; y: number }> {
  return sourceSurface.evaluate((surface) => {
    const rect = surface.getBoundingClientRect();
    const excludedRects = Array.from(
      surface.querySelectorAll<HTMLElement>(
        '[data-linked-pan-exclude="true"],button,input,select,textarea,a'
      )
    ).map((el) => el.getBoundingClientRect());
    const clearAt = (x: number, y: number) =>
      excludedRects.every((box) => x < box.left || x > box.right || y < box.top || y > box.bottom);
    const yCandidates = [rect.top + 16, rect.top + rect.height / 2, rect.bottom - 16];
    for (const y of yCandidates) {
      for (let x = rect.left + 32; x <= rect.right - 32; x += 24) {
        if (clearAt(x, y)) return { x, y };
      }
    }
    return { x: rect.left + 32, y: rect.top + 16 };
  });
}

export async function readSourceRegisterHarnessLayout(workbench: Locator, sourceSurface: Locator) {
  const card = workbench.getByTestId('junction-workbench-card').first();
  const notificationRegion = workbench.getByTestId('assembly-workbench-notification-region');
  return {
    cardTop: await elementTop(card),
    sourceSurfaceTop: await elementTop(sourceSurface),
    notificationHeight: await elementHeight(notificationRegion),
  };
}

export async function expectSourceRegisterHarnessLayoutStable(
  workbench: Locator,
  sourceSurface: Locator,
  before: Awaited<ReturnType<typeof readSourceRegisterHarnessLayout>>
) {
  const after = await readSourceRegisterHarnessLayout(workbench, sourceSurface);
  expect(after.cardTop).toBeCloseTo(before.cardTop, 0);
  expect(after.sourceSurfaceTop).toBeCloseTo(before.sourceSurfaceTop, 0);
  expect(after.notificationHeight).toBeCloseTo(before.notificationHeight, 0);
}

async function elementTop(locator: Locator): Promise<number> {
  return locator.evaluate((el) => el.getBoundingClientRect().top);
}

async function elementHeight(locator: Locator): Promise<number> {
  return locator.evaluate((el) => el.getBoundingClientRect().height);
}

export async function readBpMetric(locator: Locator): Promise<number> {
  const text = (await locator.textContent()) ?? '';
  const match = text.match(/^(\d+) bp$/);
  if (!match) throw new Error(`Expected bp metric, got "${text}".`);
  return Number(match[1]);
}

export async function readLinkedCamera(group: Locator) {
  return group.evaluate((el) => {
    const rows = Array.from(el.querySelectorAll<HTMLElement>('[data-row-id]'));
    return {
      sharedScrollLeft: Number(el.getAttribute('data-shared-scroll-left') ?? 0),
      maxSharedScrollLeft: Number(el.getAttribute('data-linked-max-shared-scroll-left') ?? 0),
      pxPerBase: Number(el.getAttribute('data-linked-px-per-base') ?? 0),
      inputCount: Number(el.getAttribute('data-linked-input-count') ?? 0),
      frameCount: Number(el.getAttribute('data-linked-frame-count') ?? 0),
      zoomPercent: Number(el.getAttribute('data-linked-zoom-percent') ?? 0),
      rowScrollLefts: rows.map((row) => Number(row.getAttribute('data-linked-scroll-left') ?? 0)),
      rowAxis: {
        rowBp: rows.map((row) => Number(row.getAttribute('data-row-bp') ?? 0)),
        anchorRowPositions: rows.map((row) =>
          Number(row.getAttribute('data-anchor-row-position') ?? 0)
        ),
        visibleColumnCounts: rows.map((row) =>
          Number(row.getAttribute('data-visible-column-count') ?? 0)
        ),
        contributingColumnCounts: rows.map((row) =>
          Number(row.getAttribute('data-contributing-column-count') ?? 0)
        ),
        mutedColumnCounts: rows.map((row) =>
          Number(row.getAttribute('data-muted-column-count') ?? 0)
        ),
        spacerColumnCounts: rows.map((row) =>
          Number(row.getAttribute('data-spacer-column-count') ?? 0)
        ),
        strandCounts: rows.map((row) => Number(row.getAttribute('data-strand-count') ?? 0)),
        primerCounts: rows.map((row) => Number(row.getAttribute('data-primer-count') ?? 0)),
        sourceContextStatuses: rows.map(
          (row) => row.getAttribute('data-source-context-status') ?? ''
        ),
      },
    };
  });
}

export function rowScrollChanged(before: number[], after: number[]): boolean {
  return before.some((scrollLeft, index) => scrollLeft !== after[index]);
}

export function hasNoXOverflow(el: HTMLElement): boolean {
  return el.scrollWidth <= el.clientWidth + 1;
}
