import { test, expect } from '../scenario-fixtures';
import { ensureAssemblyDrawerOpen } from '../helpers/assembly-drawer';
import { createWorkbenchScenario, DESIGN_ID } from './fixtures';
import { runSourceRegisterMotionQualityBenchmark } from './probes';

test.describe('junction workbench legacy linked camera', () => {
  test('source register drag harness proves continuous linked-lane preview without scrolling @perf', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('legacy-linked-camera');
    });
    await applyScenario(createWorkbenchScenario());
    await ensureAssemblyDrawerOpen(desktopPage);
    const workbench = desktopPage.getByTestId('junction-workbench');
    const group = workbench.getByTestId('linked-camera-group').first();
    const sourceSurface = group.getByTestId('linked-camera-pan-surface-left-source');
    await expect(workbench).toBeVisible();
    await expect(sourceSurface).toHaveAttribute('data-linked-drag-action', 'source-boundary');

    const result = await workbench.evaluate(async (root) => {
      const group = root.querySelector<HTMLElement>('[data-testid="linked-camera-group"]');
      const sourceSurface = root.querySelector<HTMLElement>(
        '[data-testid="linked-camera-pan-surface-left-source"]'
      );
      if (!group || !sourceSurface) throw new Error('Missing source register harness target.');
      const activeSourceRowKind = 'left-source';
      const inactiveSourceRowKind = 'right-source';
      const activeProductOwner = 'left';
      const inactiveProductOwner = 'right';

      const contentLayers = Array.from(
        group.querySelectorAll<HTMLElement>('[data-linked-source-register-content-layer="true"]')
      );
      const productOwnerLayers = Array.from(
        group.querySelectorAll<HTMLElement>('[data-linked-source-register-product-owner-layer]')
      );
      const fixedLayers = Array.from(
        group.querySelectorAll<HTMLElement>('[data-linked-source-register-visual-layer]')
      );
      const fixedCursors = Array.from(
        group.querySelectorAll<HTMLElement>('[data-testid^="junction-assembly-highlight-cursor-"]')
      );
      const fixedHandles = Array.from(
        group.querySelectorAll<HTMLElement>('[data-testid^="junction-field-handle-"]')
      );
      if (contentLayers.length !== 3) {
        throw new Error(`Expected 3 linked content layers, found ${contentLayers.length}.`);
      }
      if (productOwnerLayers.length !== 2) {
        throw new Error(
          `Expected 2 product owner preview layers, found ${productOwnerLayers.length}.`
        );
      }

      const readWorkbench = () => ({
        previewCommandCount: Number(root.getAttribute('data-workbench-preview-command-count') ?? 0),
        commitCommandCount: Number(root.getAttribute('data-workbench-commit-command-count') ?? 0),
        modelBuildCount: Number(root.getAttribute('data-workbench-model-build-count') ?? 0),
      });
      const readCamera = () => ({
        sharedScrollLeft: Number(group.getAttribute('data-shared-scroll-left') ?? 0),
        inputCount: Number(group.getAttribute('data-linked-input-count') ?? 0),
        frameCount: Number(group.getAttribute('data-linked-frame-count') ?? 0),
        endCount: Number(group.getAttribute('data-source-register-end-count') ?? 0),
        commitHandlerCallCount: Number(
          group.getAttribute('data-source-register-commit-handler-call-count') ?? 0
        ),
      });
      const readRect = (el: Element) => {
        const rect = el.getBoundingClientRect();
        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      };
      const readContentOffsets = () =>
        contentLayers.map((layer) => ({
          rowKind: layer.getAttribute('data-linked-source-register-content-row-kind') ?? '',
          offsetPx: Number(layer.dataset.linkedSourceRegisterContentOffsetPx ?? 0),
          transform: layer.style.transform,
        }));
      const readProductOwnerOffsets = () =>
        productOwnerLayers.map((layer) => {
          const content = layer.querySelector<HTMLElement>(
            '[data-linked-source-register-product-owner-content="true"]'
          );
          return {
            owner: layer.getAttribute('data-linked-source-register-product-owner-layer') ?? '',
            active: layer.getAttribute('data-linked-source-register-product-owner-active') ?? '',
            rendered:
              layer.getAttribute('data-linked-source-register-product-owner-rendered') ?? '',
            offsetPx: Number(
              layer.getAttribute('data-linked-source-register-product-owner-offset-px') ?? 0
            ),
            transform: content?.style.transform ?? '',
          };
        });
      const readFixedLayerTransforms = () =>
        fixedLayers.map((layer) => ({
          rowKind: layer.getAttribute('data-linked-source-register-visual-row-kind') ?? '',
          transform: layer.style.transform,
        }));
      const quantile = (values: number[], percentile: number) => {
        if (values.length === 0) return 0;
        const sorted = [...values].sort((a, b) => a - b);
        const index = Math.min(
          sorted.length - 1,
          Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1)
        );
        return sorted[index];
      };
      const waitVisualFrame = () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => window.setTimeout(resolve, 0));
        });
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

      await waitVisualFrame();
      const surfaceRect = readRect(sourceSurface);
      const startX = surfaceRect.left + Math.max(36, Math.min(160, surfaceRect.width / 4));
      const startY = surfaceRect.top + surfaceRect.height / 2;
      const pxPerBase = Number(group.getAttribute('data-linked-px-per-base') ?? 8) || 8;
      const maxDx = pxPerBase * 5;
      const moveCount = 120;
      const beforeWorkbench = readWorkbench();
      const beforeCamera = readCamera();
      const beforeSurfaceRect = readRect(sourceSurface);
      const beforeGroupRect = readRect(group);
      const beforeCursorRects = fixedCursors.map(readRect);
      const beforeHandleRects = fixedHandles.map(readRect);
      const startValue = Number(sourceSurface.getAttribute('data-linked-source-register-value'));

      const dispatchDurations: number[] = [];
      const activeSourceOffsetErrors: number[] = [];
      const inactiveSourceOffsetErrors: number[] = [];
      const baseProductOffsetErrors: number[] = [];
      const activeProductOwnerOffsetErrors: number[] = [];
      const inactiveProductOwnerOffsetErrors: number[] = [];
      const activeTransformSamples: string[] = [];
      const inactiveTransformSamples: string[] = [];
      const snappedValues: number[] = [];
      const scrollSamples: number[] = [];
      const fixedSurfaceTopErrors: number[] = [];
      const fixedSurfaceLeftErrors: number[] = [];
      const fixedGroupTopErrors: number[] = [];
      const fixedCursorLeftErrors: number[] = [];
      const fixedHandleLeftErrors: number[] = [];
      const fixedHandleTopErrors: number[] = [];

      dispatchPointer(sourceSurface, 'pointerdown', {
        pointerId: 91,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: startX,
        clientY: startY,
      });

      for (let i = 1; i <= moveCount; i++) {
        let expectedDx: number;
        if (i <= 40) expectedDx = (maxDx * i) / 40;
        else if (i <= 80) expectedDx = maxDx - (2 * maxDx * (i - 40)) / 40;
        else expectedDx = -maxDx + (1.6 * maxDx * (i - 80)) / 40;

        const t0 = performance.now();
        dispatchPointer(sourceSurface, 'pointermove', {
          pointerId: 91,
          pointerType: 'mouse',
          button: 0,
          buttons: 1,
          clientX: startX + expectedDx,
          clientY: startY,
        });
        dispatchDurations.push(performance.now() - t0);
        await waitVisualFrame();

        const contentOffsets = readContentOffsets();
        const productOwnerOffsets = readProductOwnerOffsets();
        const activeSource = contentOffsets.find(
          (sample) => sample.rowKind === activeSourceRowKind
        );
        const inactiveSource = contentOffsets.find(
          (sample) => sample.rowKind === inactiveSourceRowKind
        );
        const baseProduct = contentOffsets.find((sample) => sample.rowKind === 'product');
        const activeOwner = productOwnerOffsets.find(
          (sample) => sample.owner === activeProductOwner
        );
        const inactiveOwner = productOwnerOffsets.find(
          (sample) => sample.owner === inactiveProductOwner
        );
        if (!activeSource || !inactiveSource || !baseProduct || !activeOwner || !inactiveOwner) {
          throw new Error('Missing ownership-scoped source-register samples.');
        }
        if (activeOwner.rendered !== 'true' || inactiveOwner.rendered !== 'false') {
          throw new Error('Product owner preview rendered state does not match active source.');
        }
        const snappedValue = Number(
          sourceSurface.getAttribute('data-linked-source-register-value') ?? startValue
        );
        const renderedValue = Number(
          sourceSurface.getAttribute('data-linked-source-register-rendered-value') ?? snappedValue
        );
        const visualOffsetPx = Number(
          sourceSurface.getAttribute('data-linked-source-register-visual-offset-px') ?? expectedDx
        );
        const expectedRenderedOffsetPx = (startValue - renderedValue) * pxPerBase;
        const expectedResidualDx = visualOffsetPx - expectedRenderedOffsetPx;
        activeSourceOffsetErrors.push(Math.abs(activeSource.offsetPx - expectedResidualDx));
        inactiveSourceOffsetErrors.push(Math.abs(inactiveSource.offsetPx));
        baseProductOffsetErrors.push(Math.abs(baseProduct.offsetPx));
        activeProductOwnerOffsetErrors.push(Math.abs(activeOwner.offsetPx - expectedResidualDx));
        inactiveProductOwnerOffsetErrors.push(Math.abs(inactiveOwner.offsetPx));
        activeTransformSamples.push(activeSource.transform, activeOwner.transform);
        inactiveTransformSamples.push(
          inactiveSource.transform,
          baseProduct.transform,
          inactiveOwner.transform
        );
        snappedValues.push(snappedValue);
        const camera = readCamera();
        scrollSamples.push(camera.sharedScrollLeft);
        const surfaceNow = readRect(sourceSurface);
        const groupNow = readRect(group);
        fixedSurfaceTopErrors.push(Math.abs(surfaceNow.top - beforeSurfaceRect.top));
        fixedSurfaceLeftErrors.push(Math.abs(surfaceNow.left - beforeSurfaceRect.left));
        fixedGroupTopErrors.push(Math.abs(groupNow.top - beforeGroupRect.top));
        fixedCursorLeftErrors.push(
          ...fixedCursors.map((cursor, index) => {
            const before = beforeCursorRects[index];
            return before ? Math.abs(readRect(cursor).left - before.left) : 0;
          })
        );
        fixedHandleLeftErrors.push(
          ...fixedHandles.map((handle, index) => {
            const before = beforeHandleRects[index];
            return before ? Math.abs(readRect(handle).left - before.left) : 0;
          })
        );
        fixedHandleTopErrors.push(
          ...fixedHandles.map((handle, index) => {
            const before = beforeHandleRects[index];
            return before ? Math.abs(readRect(handle).top - before.top) : 0;
          })
        );
      }

      const duringWorkbench = readWorkbench();
      const duringCamera = readCamera();
      const fixedLayerTransformsDuring = readFixedLayerTransforms();
      dispatchPointer(sourceSurface, 'pointerup', {
        pointerId: 91,
        pointerType: 'mouse',
        button: 0,
        buttons: 0,
        clientX: startX + maxDx * 0.6,
        clientY: startY,
      });
      await waitVisualFrame();
      await waitVisualFrame();
      const afterWorkbench = readWorkbench();
      const afterCamera = readCamera();
      const afterContentOffsets = readContentOffsets();
      const afterProductOwnerOffsets = readProductOwnerOffsets();
      collectFrames = false;
      longtaskObserver?.disconnect();

      const uniqueSnappedValues = Array.from(new Set(snappedValues));
      const snappedTransitionCount = snappedValues.reduce((count, value, index) => {
        if (index === 0) return value === startValue ? count : count + 1;
        return value === snappedValues[index - 1] ? count : count + 1;
      }, 0);
      const uniqueActiveTransforms = Array.from(new Set(activeTransformSamples.filter(Boolean)));
      const uniqueInactiveTransforms = Array.from(
        new Set(inactiveTransformSamples.filter(Boolean))
      );
      return {
        moveCount,
        startValue,
        minSnappedValue: Math.min(...snappedValues),
        maxSnappedValue: Math.max(...snappedValues),
        uniqueSnappedValueCount: uniqueSnappedValues.length,
        snappedTransitionCount,
        uniqueActiveTransformCount: uniqueActiveTransforms.length,
        uniqueInactiveTransformCount: uniqueInactiveTransforms.length,
        beforeWorkbench,
        duringWorkbench,
        afterWorkbench,
        beforeCamera,
        duringCamera,
        afterCamera,
        afterContentOffsets,
        afterProductOwnerOffsets,
        fixedLayerTransformsDuring,
        dispatchP95Ms: quantile(dispatchDurations, 95),
        dispatchMaxMs: Math.max(...dispatchDurations),
        frameIntervalP95Ms: quantile(frameIntervals.slice(1), 95),
        frameIntervalMaxMs: Math.max(...frameIntervals.slice(1)),
        activeSourceOffsetErrorMaxPx: Math.max(...activeSourceOffsetErrors),
        inactiveSourceOffsetErrorMaxPx: Math.max(...inactiveSourceOffsetErrors),
        baseProductOffsetErrorMaxPx: Math.max(...baseProductOffsetErrors),
        activeProductOwnerOffsetErrorMaxPx: Math.max(...activeProductOwnerOffsetErrors),
        inactiveProductOwnerOffsetErrorMaxPx: Math.max(...inactiveProductOwnerOffsetErrors),
        scrollDeltaMaxPx: Math.max(
          ...scrollSamples.map((scrollLeft) => Math.abs(scrollLeft - beforeCamera.sharedScrollLeft))
        ),
        fixedSurfaceTopErrorMaxPx: Math.max(...fixedSurfaceTopErrors),
        fixedSurfaceLeftErrorMaxPx: Math.max(...fixedSurfaceLeftErrors),
        fixedGroupTopErrorMaxPx: Math.max(...fixedGroupTopErrors),
        fixedCursorLeftErrorMaxPx: Math.max(0, ...fixedCursorLeftErrors),
        fixedHandleLeftErrorMaxPx: Math.max(0, ...fixedHandleLeftErrors),
        fixedHandleTopErrorMaxPx: Math.max(0, ...fixedHandleTopErrors),
        longtaskCount: longtasks.length,
        longtaskTotalMs: longtasks.reduce((total, task) => total + task.duration, 0),
      };
    });

    console.log(
      `[junction-source-register-harness] moves=${result.moveCount} snapped=${result.uniqueSnappedValueCount} activeTransforms=${result.uniqueActiveTransformCount} inactiveTransforms=${result.uniqueInactiveTransformCount} dispatchP95=${result.dispatchP95Ms.toFixed(
        3
      )}ms frameP95=${result.frameIntervalP95Ms.toFixed(
        2
      )}ms residualSourceError=${result.activeSourceOffsetErrorMaxPx.toFixed(
        3
      )}px residualProductOwnerError=${result.activeProductOwnerOffsetErrorMaxPx.toFixed(3)}px scrollDelta=${result.scrollDeltaMaxPx.toFixed(
        3
      )}px modelBuildDuring=${
        result.duringWorkbench.modelBuildCount - result.beforeWorkbench.modelBuildCount
      } previewDuring=${
        result.duringWorkbench.previewCommandCount - result.beforeWorkbench.previewCommandCount
      } snappedTransitions=${result.snappedTransitionCount} longtasks=${result.longtaskCount}`
    );

    expect(result.moveCount).toBe(120);
    expect(result.uniqueActiveTransformCount).toBeGreaterThan(4);
    expect(result.uniqueInactiveTransformCount).toBe(0);
    expect(result.activeSourceOffsetErrorMaxPx).toBeLessThan(1);
    expect(result.activeProductOwnerOffsetErrorMaxPx).toBeLessThan(1);
    expect(result.inactiveSourceOffsetErrorMaxPx).toBe(0);
    expect(result.baseProductOffsetErrorMaxPx).toBe(0);
    expect(result.inactiveProductOwnerOffsetErrorMaxPx).toBe(0);
    expect(result.uniqueSnappedValueCount).toBeGreaterThanOrEqual(8);
    expect(result.minSnappedValue).toBeLessThan(result.startValue);
    expect(result.maxSnappedValue).toBeGreaterThan(result.startValue);
    expect(result.scrollDeltaMaxPx).toBe(0);
    expect(result.duringCamera.inputCount).toBe(result.beforeCamera.inputCount);
    expect(result.duringCamera.frameCount).toBe(result.beforeCamera.frameCount);
    expect(result.fixedSurfaceTopErrorMaxPx).toBe(0);
    expect(result.fixedSurfaceLeftErrorMaxPx).toBe(0);
    expect(result.fixedGroupTopErrorMaxPx).toBe(0);
    expect(result.fixedCursorLeftErrorMaxPx).toBe(0);
    expect(result.fixedHandleLeftErrorMaxPx).toBe(0);
    expect(result.fixedHandleTopErrorMaxPx).toBe(0);
    expect(result.fixedLayerTransformsDuring.map((sample) => sample.transform)).toEqual(
      result.fixedLayerTransformsDuring.map(() => '')
    );
    expect(result.afterContentOffsets.map((sample) => sample.offsetPx)).toEqual([0, 0, 0]);
    expect(result.afterContentOffsets.map((sample) => sample.transform)).toEqual(['', '', '']);
    expect(
      result.afterProductOwnerOffsets.map((sample) => [
        sample.owner,
        sample.offsetPx,
        sample.active,
        sample.rendered,
        sample.transform,
      ])
    ).toEqual([
      ['left', 0, 'false', 'false', ''],
      ['right', 0, 'false', 'false', ''],
    ]);
    expect(result.afterWorkbench.commitCommandCount).toBe(
      result.beforeWorkbench.commitCommandCount + 1
    );
    expect(result.afterCamera.endCount).toBe(result.beforeCamera.endCount + 1);
    expect(result.afterCamera.commitHandlerCallCount).toBe(
      result.beforeCamera.commitHandlerCallCount + 1
    );
    expect(
      result.duringWorkbench.previewCommandCount - result.beforeWorkbench.previewCommandCount
    ).toBe(result.snappedTransitionCount);
    expect(result.duringWorkbench.modelBuildCount - result.beforeWorkbench.modelBuildCount).toBe(0);
  });

  test('source register motion-quality benchmark covers snap-boundary jitter under stressed context @perf', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('legacy-linked-camera');
    });
    await applyScenario(createWorkbenchScenario({ stressSourceContext: true }));
    await ensureAssemblyDrawerOpen(desktopPage);
    const workbench = desktopPage.getByTestId('junction-workbench');
    await expect(workbench).toBeVisible();

    const left = await runSourceRegisterMotionQualityBenchmark(workbench, 'left-source');
    const right = await runSourceRegisterMotionQualityBenchmark(workbench, 'right-source');

    for (const result of [left, right]) {
      console.log(
        `[junction-source-register-motion-quality] row=${result.rowKind} samples=${result.sampleCount} sync=${result.syncSampleCount} lag=${result.renderLagSampleCount} snappedTransitions=${result.snappedTransitionCount} presentationError=${result.presentationOffsetErrorMaxPx.toFixed(
          3
        )}px unsyncedError=${result.unsyncedPresentationOffsetErrorMaxPx.toFixed(
          3
        )}px activeLayerError=${result.activeContentOffsetErrorMaxPx.toFixed(
          3
        )}px productOwnerError=${result.activeProductOwnerOffsetErrorMaxPx.toFixed(
          3
        )}px layoutShift=${result.layoutShiftMaxPx.toFixed(
          3
        )}px dispatchP95=${result.dispatchP95Ms.toFixed(
          3
        )}ms frameP95=${result.frameIntervalP95Ms.toFixed(2)}ms modelBuildDuring=${
          result.modelBuildDuring
        } previewDuring=${result.previewCommandDuring} longtasks=${result.longtaskCount}`
      );

      expect(result.sampleCount).toBe(360);
      expect(result.syncSampleCount).toBe(180);
      expect(result.snappedTransitionCount).toBeGreaterThanOrEqual(16);
      expect(result.minLatestValue).toBeLessThan(result.startValue);
      expect(result.maxLatestValue).toBeGreaterThan(result.startValue);
      expect(result.presentationOffsetErrorMaxPx).toBeLessThan(0.1);
      expect(result.unsyncedPresentationOffsetErrorMaxPx).toBeLessThan(0.1);
      expect(result.activeContentOffsetErrorMaxPx).toBeLessThan(0.1);
      expect(result.activeProductOwnerOffsetErrorMaxPx).toBeLessThan(0.1);
      expect(result.inactiveContentOffsetErrorMaxPx).toBe(0);
      expect(result.inactiveProductOwnerOffsetErrorMaxPx).toBe(0);
      expect(result.baseProductOffsetErrorMaxPx).toBe(0);
      expect(result.scrollDeltaMaxPx).toBe(0);
      expect(result.layoutShiftMaxPx).toBeLessThan(0.5);
      expect(result.fixedVisualLayerTransformCount).toBe(0);
      expect(result.previewCommandDuring).toBe(result.snappedTransitionCount);
      expect(result.modelBuildDuring).toBe(0);
      expect(result.commitCommandTotal).toBe(1);
    }
  });

  test('source register native drag previews both source fragments in both directions', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('legacy-linked-camera');
    });
    await applyScenario(createWorkbenchScenario());
    await ensureAssemblyDrawerOpen(desktopPage);
    const workbench = desktopPage.getByTestId('junction-workbench');
    const group = workbench.getByTestId('linked-camera-group').first();
    await expect(workbench).toBeVisible();

    const pxPerBase = Number(await group.getAttribute('data-linked-px-per-base'));
    expect(pxPerBase).toBeGreaterThan(0);

    const readRegion = (regionId: string) =>
      desktopPage.evaluate(
        ({ designId, regionId: targetRegionId }) => {
          const design = window.__test?.getDesignStore?.().designs[designId];
          const region = design?.regions.find((item) => item.id === targetRegionId);
          if (!region) throw new Error(`Missing design region ${targetRegionId}.`);
          return {
            sourceStart: region.sourceStart,
            sourceEnd: region.sourceEnd,
          };
        },
        { designId: DESIGN_ID, regionId }
      );
    const readDesignVersion = () =>
      desktopPage.evaluate((designId) => {
        const design = window.__test?.getDesignStore?.().designs[designId];
        if (!design) throw new Error(`Missing design ${designId}.`);
        return design.version;
      }, DESIGN_ID);
    const waitWorkbenchSyncedToStore = async () => {
      const version = await readDesignVersion();
      await expect(workbench).toHaveAttribute(
        'data-workbench-base-design-version',
        String(version)
      );
    };

    const dragSource = async (rowKind: 'left-source' | 'right-source', dxBases: number) => {
      const surface = group.getByTestId(`linked-camera-pan-surface-${rowKind}`);
      await expect(surface).toHaveAttribute('data-linked-drag-action', 'source-boundary');
      await surface.scrollIntoViewIfNeeded();
      const box = await surface.boundingBox();
      if (!box) throw new Error(`Missing source surface box for ${rowKind}.`);
      const localStartX =
        rowKind === 'right-source'
          ? box.width - Math.max(36, Math.min(160, box.width / 4))
          : Math.max(36, Math.min(160, box.width / 4));
      const startX = box.x + localStartX;
      const startY = box.y + Math.max(18, box.height * 0.25);
      const regionId = rowKind === 'left-source' ? 'fragment-1' : 'fragment-2';
      const beforeRegion = await readRegion(regionId);

      await desktopPage.mouse.move(startX, startY);
      await desktopPage.mouse.down();
      await desktopPage.mouse.move(startX + pxPerBase * dxBases, startY, {
        steps: Math.max(8, Math.abs(dxBases) * 3),
      });
      expect(await readRegion(regionId)).toEqual(beforeRegion);
      await desktopPage.mouse.up();

      await expect(surface).toHaveAttribute('data-linked-source-register-dragging', 'false');
    };

    const originalLeft = await readRegion('fragment-1');
    await dragSource('left-source', 4);
    await expect
      .poll(async () => (await readRegion('fragment-1')).sourceEnd)
      .toBeLessThan(originalLeft.sourceEnd);
    await waitWorkbenchSyncedToStore();
    await dragSource('left-source', -8);
    await expect
      .poll(async () => (await readRegion('fragment-1')).sourceEnd)
      .toBeGreaterThan(originalLeft.sourceEnd);
    await waitWorkbenchSyncedToStore();

    const originalRight = await readRegion('fragment-2');
    await dragSource('right-source', 4);
    await expect
      .poll(async () => (await readRegion('fragment-2')).sourceStart)
      .toBeLessThan(originalRight.sourceStart);
    await waitWorkbenchSyncedToStore();
    await dragSource('right-source', -8);
    await expect
      .poll(async () => (await readRegion('fragment-2')).sourceStart)
      .toBeGreaterThan(originalRight.sourceStart);
    await waitWorkbenchSyncedToStore();
  });
});
