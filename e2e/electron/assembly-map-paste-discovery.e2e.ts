// @electron-lane linux
import { expect, test } from './electron-fixtures';

test('assembly WebGL map names and pastes the copied fragment at the right-clicked junction', async ({
  electronApp,
  page,
}) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await electronApp.evaluate(async ({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setSize(1800, 1000);
  });
  await page.waitForFunction(
    () =>
      typeof (window.__scenarios as { applyDevScenarioPreset?: unknown } | undefined)
        ?.applyDevScenarioPreset === 'function' && !!window.__test,
    null,
    { timeout: 10_000 }
  );
  await page.evaluate(() => {
    const scenarios = window.__scenarios as {
      applyDevScenarioPreset: (presetId: string) => Promise<void>;
    };
    return scenarios.applyDevScenarioPreset('assembly-ui-cleanup-showcase');
  });

  const copiedSequence = await page.evaluate(() => {
    const copied = window.__test?.getRichSequenceClipboard?.();
    if (!copied) throw new Error('Assembly paste scenario did not seed copied-region metadata.');
    return copied.sequence;
  });
  const previousClipboard = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
  await electronApp.evaluate(({ clipboard }, value) => clipboard.writeText(value), copiedSequence);

  try {
    const map = page.getByTestId('sequence-minimap');
    await expect(map).toHaveAttribute(
      'title',
      'Right-click to paste pUC19 PCR fragment · 380 bp at this position'
    );
    const canvas = map.locator('canvas').first();
    await expect(canvas).toBeVisible();
    const canvasBox = await canvas.boundingBox();
    if (!canvasBox) throw new Error('Assembly WebGL canvas has no screen geometry.');

    const geometry = await page.evaluate(() => {
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      const state = window.__webglState;
      const junctionBp = design?.regions[0]?.sequence.length;
      const line =
        typeof junctionBp === 'number'
          ? window.__webglRenderer?.selectionHandleLineAt?.(junctionBp)
          : null;
      if (!design || !state || !line || typeof junctionBp !== 'number') {
        throw new Error('Assembly junction is not drawable.');
      }
      return {
        beforeRegionCount: design.regions.length,
        stateWidth: state.width,
        stateHeight: state.height,
        point: {
          x: (line.inner.x + line.outer.x) / 2,
          y: (line.inner.y + line.outer.y) / 2,
        },
      };
    });
    const pagePoint = {
      x: canvasBox.x + (geometry.point.x / geometry.stateWidth) * canvasBox.width,
      y: canvasBox.y + (geometry.point.y / geometry.stateHeight) * canvasBox.height,
    };

    await page.mouse.move(pagePoint.x, pagePoint.y);
    await page.mouse.click(pagePoint.x, pagePoint.y, { button: 'right' });

    const paste = page.getByRole('menuitem', {
      name: 'Paste (pUC19 PCR fragment · 380 bp)',
    });
    await expect(paste).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(paste).not.toBeVisible();

    const shapeSlider = page.getByTestId('sequence-map-topology-slider');
    await shapeSlider.focus();
    await page.keyboard.press('End');
    await expect.poll(() => page.evaluate(() => window.__webglState?.morph ?? null)).toBe(0);
    await page.keyboard.press('Home');
    await expect.poll(() => page.evaluate(() => window.__webglState?.morph ?? null)).toBe(1);

    await expect(page.getByTestId('assembly-card-view-toggle')).toHaveCount(0);
    await expect(page.getByTestId('assembly-pcr-product-list')).toHaveCount(0);
    await expect(
      page.getByTestId('assembly-drawer-step-assembly').getByTestId('assembly-workbench-story')
    ).toBeVisible();
    await page.getByTestId('map-pane-zoom-display').click();
    await expect(page.getByTestId('map-pane-zoom-display')).toHaveAttribute('data-at-rest', 'true');
    await expect(map.locator('canvas').first()).toBeVisible();

    const resetCanvasBox = await map.locator('canvas').first().boundingBox();
    if (!resetCanvasBox) throw new Error('Reset assembly WebGL canvas has no screen geometry.');
    const resetGeometry = await page.evaluate(() => {
      const store = window.__test?.getDesignStore?.();
      const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
      const state = window.__webglState;
      const junctionBp = design?.regions[0]?.sequence.length;
      const line =
        typeof junctionBp === 'number'
          ? window.__webglRenderer?.selectionHandleLineAt?.(junctionBp)
          : null;
      if (!line || !state) throw new Error('Reset assembly junction is not drawable.');
      return {
        stateWidth: state.width,
        stateHeight: state.height,
        point: {
          x: (line.inner.x + line.outer.x) / 2,
          y: (line.inner.y + line.outer.y) / 2,
        },
      };
    });
    const resetPagePoint = {
      x:
        resetCanvasBox.x +
        (resetGeometry.point.x / resetGeometry.stateWidth) * resetCanvasBox.width,
      y:
        resetCanvasBox.y +
        (resetGeometry.point.y / resetGeometry.stateHeight) * resetCanvasBox.height,
    };
    await page.mouse.move(resetPagePoint.x, resetPagePoint.y);
    await page.mouse.click(resetPagePoint.x, resetPagePoint.y, { button: 'right' });
    await expect(paste).toBeVisible();
    await paste.click();

    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          return design?.regions.map(
            (region: { sourceSequenceName: string }) => region.sourceSequenceName
          );
        })
      )
      .toEqual(['pUC19', 'pUC19 PCR fragment', 'pUC19']);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const store = window.__test?.getDesignStore?.();
          const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
          return design?.regions.length ?? 0;
        })
      )
      .toBe(geometry.beforeRegionCount + 1);
    expect(pageErrors).toEqual([]);
  } finally {
    await electronApp.evaluate(
      ({ clipboard }, value) => clipboard.writeText(value),
      previousClipboard
    );
  }
});
