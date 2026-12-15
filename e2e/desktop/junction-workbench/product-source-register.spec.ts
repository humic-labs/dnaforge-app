import { test, expect } from '../scenario-fixtures';
import type { Locator, Page } from '../base-fixtures';
import { JUNCTION_WORKBENCH_HORIZONTAL_PADDING } from '../../../apps/desktop/src/features/junction-workbench/coord-mapping';
import { ensureAssemblyDrawerOpen } from '../helpers/assembly-drawer';
import { createWorkbenchScenario } from './fixtures';
import { readWorkbenchState } from './probes';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

test.describe('junction workbench product source-register dragging', () => {
  test('gates the crossover drag behind Edit Crossover — collapsed product drag is inert', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-2region' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const viewport = workbench.getByTestId('registered-assembly-viewport').first();
    const card = workbench.getByTestId('junction-workbench-card').first();
    const productRow = viewport.getByTestId('junction-row-product');
    const productLabel = viewport.getByTestId('junction-row-label-product');
    const productSurface = viewport.getByTestId('registered-assembly-pan-surface-product');
    const toggle = productLabel.getByTestId('registered-assembly-source-rows-toggle');

    await expect(viewport).toHaveAttribute('data-registered-source-rows-visible', 'false');
    await expect(productLabel).toHaveAttribute('data-side-overview', 'product-junction-controls');
    await expect(productLabel.getByTestId('junction-row-product-controls')).toBeVisible();
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveText('Edit Crossover');
    await expectVerticallyCentered(productLabel, productSurface, 1.5);
    const labelBox = await productLabel.boundingBox();
    const surfaceBox = await productSurface.boundingBox();
    const cardBox = await card.boundingBox();
    const productRowBox = await productRow.boundingBox();
    if (!labelBox || !surfaceBox || !cardBox || !productRowBox) {
      throw new Error('Registered assembly product row layout boxes were unavailable.');
    }
    expect(labelBox.width).toBeLessThanOrEqual(170);
    expect(surfaceBox.width).toBeGreaterThan(labelBox.width * 2);
    expect(productRowBox.y - cardBox.y).toBeLessThanOrEqual(10);
    await expect(viewport.getByTestId('registered-assembly-pan-surface-left-source')).toHaveCount(
      0
    );

    await expect(productSurface).toHaveAttribute(
      'data-registered-drag-action',
      'product-source-template'
    );
    await expect(productSurface).toHaveAttribute('data-registered-crossover-drag-armed', 'false');
    await productSurface.scrollIntoViewIfNeeded();

    const sourceEndBefore = await readLeftRegionSourceEnd(desktopPage);
    const inertDrag = await productBioColPoint(productSurface, -4);
    await desktopPage.mouse.move(inertDrag.x, inertDrag.y);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(inertDrag.x + inertDrag.pxPerBase * 2 + 3, inertDrag.y);
    await expect(productSurface).toHaveAttribute(
      'data-registered-source-register-dragging',
      'false'
    );
    await desktopPage.mouse.up();
    expect(await readLeftRegionSourceEnd(desktopPage)).toBe(sourceEndBefore);

    await toggle.click();
    await expect(viewport).toHaveAttribute('data-registered-source-rows-visible', 'true');
    await expect(toggle).toHaveText('Done');
    await expect(viewport.getByTestId('registered-assembly-pan-surface-left-source')).toBeVisible();
    await expect(productSurface).toHaveAttribute('data-registered-crossover-drag-armed', 'true');

    await productSurface.scrollIntoViewIfNeeded();
    const dragStart = await productBioColPoint(productSurface, -4);
    await desktopPage.mouse.move(dragStart.x, dragStart.y);
    await desktopPage.mouse.down();
    await expect(productSurface).toHaveAttribute(
      'data-registered-source-register-dragging',
      'true'
    );
    const startValue = Number(
      await productSurface.getAttribute('data-registered-source-register-value')
    );
    await expect.poll(async () => await readLeftRegionSourceEnd(desktopPage)).toBe(startValue);
    await desktopPage.mouse.move(dragStart.x + dragStart.pxPerBase * 2 + 3, dragStart.y);

    await expect(viewport).toHaveAttribute(
      'data-registered-source-register-active-row-kind',
      'left-source'
    );
    await expect(productSurface).toHaveAttribute(
      'data-registered-source-register-value',
      String(startValue - 2)
    );
    await expect(
      viewport.getByTestId('registered-assembly-source-register-product-owner-layer-left')
    ).toHaveAttribute('data-registered-source-register-product-owner-active', 'true');

    await desktopPage.mouse.up();

    await expect(viewport).toHaveAttribute(
      'data-registered-source-register-last-end-value',
      String(startValue - 2)
    );
    await expect
      .poll(async () => await readLeftRegionSourceEnd(desktopPage), { timeout: 3000 })
      .toBe(startValue - 2);
    await expect(productSurface).toHaveAttribute(
      'data-registered-source-register-dragging',
      'false'
    );

    await expect(workbench.getByTestId('assembly-workbench-undo')).toBeEnabled();
    await expect
      .poll(async () => {
        const drawerBox = await desktopPage.getByTestId('design-drawer').boundingBox();
        const railBox = await desktopPage.getByTestId('sequence-tool-rail').boundingBox();
        if (!drawerBox || !railBox) return Infinity;
        return drawerBox.x + drawerBox.width - railBox.x;
      })
      .toBeLessThanOrEqual(1);
    await workbench.getByTestId('assembly-workbench-undo').click();
    await expect
      .poll(async () => await readLeftRegionSourceEnd(desktopPage), { timeout: 3000 })
      .toBe(startValue);
    await expect(productSurface).toHaveAttribute(
      'data-registered-source-register-value',
      String(startValue)
    );
  });

  test('spacer text writes immediately and clear removes the committed spacer', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-2region-spacer' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const spacerInput = desktopPage.getByTestId('assembly-spacer-sequence-0');
    const clearSpacer = desktopPage.getByTestId('assembly-spacer-clear-0');
    const beforeWorkbench = await readWorkbenchState(workbench);
    const beforeCommitted = await readCommittedSpacerProof(desktopPage);

    await spacerInput.fill('aagc');

    await expect(spacerInput).toHaveValue('AAGC');
    await expect
      .poll(() => readCommittedSpacerProof(desktopPage), {
        timeout: 3000,
      })
      .toEqual({
        version: beforeCommitted.version + 1,
        sequence: 'AAGC',
        spacerColumnCount: 4,
      });
    await expect
      .poll(() => readWorkbenchState(workbench), {
        timeout: 3000,
      })
      .toEqual(
        expect.objectContaining({
          baseDesignVersion: beforeWorkbench.baseDesignVersion + 1,
          commitCommandCount: beforeWorkbench.commitCommandCount,
        })
      );

    await clearSpacer.click();

    await expect(spacerInput).toHaveCount(0);
    await expect(clearSpacer).toHaveCount(0);
    await expect
      .poll(() => readCommittedSpacerProof(desktopPage), {
        timeout: 3000,
      })
      .toEqual({
        version: beforeCommitted.version + 2,
        sequence: '',
        spacerColumnCount: 0,
      });
    await expect
      .poll(() => readWorkbenchState(workbench), {
        timeout: 3000,
      })
      .toEqual(
        expect.objectContaining({
          baseDesignVersion: beforeWorkbench.baseDesignVersion + 2,
          commitCommandCount: beforeWorkbench.commitCommandCount,
        })
      );
  });

  test('anchors second Gibson junction product preview layout while dragging owner register', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.skip(
      true,
      'known issue: intermittent failure during junction-workbench scenario setup under parallel load ("Execution context was destroyed" or a locator timeout); same family as architecture-contract, cause not yet found'
    );
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-3region' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const secondCard = workbench.getByTestId('junction-workbench-card').nth(1);
    const viewport = secondCard.getByTestId('registered-assembly-viewport');
    const productRow = viewport.getByTestId('junction-row-product');
    const productSurface = viewport.getByTestId('registered-assembly-pan-surface-product');
    await secondCard.scrollIntoViewIfNeeded();
    await viewport.getByTestId('registered-assembly-source-rows-toggle').click();
    await expect(viewport).toHaveAttribute('data-registered-source-rows-visible', 'true');
    await productSurface.scrollIntoViewIfNeeded();

    const settledViewer = productRow.locator('[data-testid="sequence-viewer-1d"]').first();
    const settledSequenceY = await settledViewer.getAttribute('data-layout-sequence-row-y');
    const settledTotalHeight = await settledViewer.getAttribute('data-layout-total-height');
    expect(settledSequenceY).toBeTruthy();
    expect(settledTotalHeight).toBeTruthy();
    const settledSourceViewer = viewport
      .getByTestId('junction-row-left-source')
      .locator('[data-testid="sequence-viewer-1d"]')
      .first();
    const settledSourceSequenceY = await settledSourceViewer.getAttribute(
      'data-layout-sequence-row-y'
    );
    const settledSourceTotalHeight = await settledSourceViewer.getAttribute(
      'data-layout-total-height'
    );
    expect(settledSourceSequenceY).toBeTruthy();
    expect(settledSourceTotalHeight).toBeTruthy();

    const dragStart = await productBioColPoint(productSurface, -4);
    await desktopPage.mouse.move(dragStart.x, dragStart.y);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(dragStart.x + dragStart.pxPerBase * 2 + 3, dragStart.y);

    await expect(viewport).toHaveAttribute(
      'data-registered-source-register-active-row-kind',
      'left-source'
    );
    const previewLayer = viewport
      .locator('[data-registered-source-register-product-owner-active="true"]')
      .first();
    await expect(previewLayer).toHaveCount(1);
    const previewViewer = previewLayer.locator('[data-testid="sequence-viewer-1d"]').first();
    await expect(previewViewer).toHaveAttribute('data-layout-anchor-active', 'true');
    await expect(previewViewer).toHaveAttribute('data-layout-sequence-row-y', settledSequenceY!);
    await expect(previewViewer).toHaveAttribute('data-layout-total-height', settledTotalHeight!);
    await expect(
      previewLayer.locator('[data-registered-source-register-product-owner-content="true"]')
    ).toHaveAttribute('data-registered-source-register-product-owner-vertical-offset-px', '0');
    await expect(settledSourceViewer).toHaveAttribute('data-layout-anchor-active', 'true');
    await expect(settledSourceViewer).toHaveAttribute(
      'data-layout-sequence-row-y',
      settledSourceSequenceY!
    );
    await expect(settledSourceViewer).toHaveAttribute(
      'data-layout-total-height',
      settledSourceTotalHeight!
    );

    await desktopPage.mouse.up();
  });

  test('primer PBS number edits commit the exact previewed value once', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-2region' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const pbsInput = workbench.getByTestId('assembly-workbench-primer-pbs-0-forward');
    const initial = await readWorkbenchState(workbench);
    const initialPbs = await readFirstForwardPbsLength(desktopPage);
    await expect(pbsInput).toHaveValue(String(initialPbs));
    const nextPbs = initialPbs + 1;

    await pbsInput.fill(String(nextPbs));
    await pbsInput.press('Enter');

    await expect(pbsInput).toHaveValue(String(nextPbs));
    await expect
      .poll(() => readFirstForwardPbsLength(desktopPage), { timeout: 3000 })
      .toBe(nextPbs);
    await expect
      .poll(async () => await readWorkbenchState(workbench), {
        timeout: 3000,
      })
      .toEqual(
        expect.objectContaining({
          previewActive: false,
          baseDesignVersion: initial.baseDesignVersion + 1,
          commitCommandCount: initial.commitCommandCount + 1,
        })
      );
  });

  test('burst PBS inputs stay live-only until one exact debounced commit', async ({
    desktopPage,
    applyScenario,
  }) => {
    const runtimeErrors: string[] = [];
    desktopPage.on('pageerror', (error) => {
      runtimeErrors.push(error.message);
    });
    desktopPage.on('console', (message) => {
      if (message.type() === 'error') runtimeErrors.push(message.text());
    });

    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-2region' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const pbsInput = workbench.getByTestId('assembly-workbench-primer-pbs-0-reverse');
    await expect(pbsInput).toBeVisible();
    const before = await readWorkbenchState(workbench);
    const initialPbs = Number(await pbsInput.inputValue());
    const clockStart = new Date('2026-01-01T00:00:00.000Z');
    await desktopPage.clock.install({ time: clockStart });
    await desktopPage.clock.pauseAt(new Date(clockStart.getTime() + 1_000));

    const burst = await pbsInput.evaluate((element, iterations) => {
      const input = element as HTMLInputElement;

      input.focus();
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (!valueSetter) throw new Error('Missing input value setter.');
      let nextValue = Number(input.value);
      for (let index = 0; index < iterations; index++) {
        nextValue += 1;
        valueSetter.call(input, String(nextValue));
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }

      return {
        iterations,
        value: input.value,
      };
    }, 12);

    expect(Number(burst.value)).toBe(initialPbs + burst.iterations);
    await expect(pbsInput).toHaveValue(String(initialPbs + burst.iterations));
    await desktopPage.clock.runFor(249);
    expect(await readWorkbenchState(workbench)).toEqual(
      expect.objectContaining({
        baseDesignVersion: before.baseDesignVersion,
        previewFrameCount: before.previewFrameCount,
        previewCommandCount: before.previewCommandCount,
        commitCommandCount: before.commitCommandCount,
        fieldCommitAttemptCount: before.fieldCommitAttemptCount,
        modelBuildCount: before.modelBuildCount,
      })
    );
    expect(await readFirstReversePbsLength(desktopPage)).toBe(initialPbs);

    await desktopPage.clock.runFor(1);
    await expect
      .poll(async () => await readWorkbenchState(workbench), { timeout: 3000 })
      .toEqual(
        expect.objectContaining({
          previewActive: false,
          baseDesignVersion: before.baseDesignVersion + 1,
          commitCommandCount: before.commitCommandCount + 1,
          fieldCommitAttemptCount: before.fieldCommitAttemptCount + 1,
        })
      );
    await expect
      .poll(() => readFirstReversePbsLength(desktopPage), { timeout: 3000 })
      .toBe(initialPbs + burst.iterations);
    expect(runtimeErrors.filter(isRelevantPbsRuntimeError)).toEqual([]);
  });
});

async function productBioColPoint(
  surface: Locator,
  bioCol: number
): Promise<{ x: number; y: number; pxPerBase: number }> {
  return surface.evaluate(
    (node, input) => {
      const surfaceEl = node as HTMLElement;
      const row = surfaceEl.closest<HTMLElement>('[data-row-id]');
      const viewport = surfaceEl.closest<HTMLElement>(
        '[data-testid="registered-assembly-viewport"]'
      );
      if (!row || !viewport) throw new Error('registered product surface is missing row context');
      const rect = surfaceEl.getBoundingClientRect();
      const scrollLeft = Number(row.dataset.registeredScrollLeft ?? 0);
      const anchor = Number(row.dataset.anchorRowPosition ?? 0);
      const pxPerBase = Number(viewport.dataset.registeredPxPerBase ?? 8);
      return {
        x: rect.left + input.padding + (anchor + input.bioCol) * pxPerBase - scrollLeft,
        y: rect.top + Math.min(rect.height - 8, Math.max(8, rect.height / 2)),
        pxPerBase,
      };
    },
    { bioCol, padding: JUNCTION_WORKBENCH_HORIZONTAL_PADDING }
  );
}

async function readLeftRegionSourceEnd(page: Page) {
  return page.evaluate(() => {
    const store = (window as unknown as DesktopTestWindow).__test?.getDesignStore?.();
    const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
    const region = design?.regions?.[0];
    if (!region) throw new Error('Missing left design region.');
    return region.sourceEnd;
  });
}

async function readFirstForwardPbsLength(page: Page): Promise<number> {
  return page.evaluate(() => {
    const store = (window as unknown as DesktopTestWindow).__test?.getDesignStore?.();
    const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
    const primer = design?.designPrimers?.[0]?.forward;
    if (!primer) throw new Error('Missing first forward design primer.');
    return primer.pbs.end - primer.pbs.start;
  });
}

async function readFirstReversePbsLength(page: Page): Promise<number> {
  return page.evaluate(() => {
    const store = (window as unknown as DesktopTestWindow).__test?.getDesignStore?.();
    const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
    const primer = design?.designPrimers?.[0]?.reverse;
    if (!primer) throw new Error('Missing first reverse design primer.');
    return primer.pbs.end - primer.pbs.start;
  });
}

async function readCommittedSpacerProof(
  page: Page
): Promise<{ version: number; sequence: string; spacerColumnCount: number }> {
  return page.evaluate(async () => {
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
                spacers?: Array<{ junctionIndex: number; sequence: string }>;
              }
            >;
          };
          getJunctionWorkbenchModels?: (designId?: string) => Promise<
            Array<{
              junctionIndex: number;
              rows: Array<{ kind: string; spacerColumns?: number[] }>;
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
    const junctionIndex = 0;
    const spacer =
      design.spacers?.find((item) => item.junctionIndex === junctionIndex)?.sequence ?? '';
    const model = (await bridge.getJunctionWorkbenchModels(design.id)).find(
      (item) => item.junctionIndex === junctionIndex
    );
    const product = model?.rows.find((row) => row.kind === 'product');
    if (!product) throw new Error('Missing product-row spacer model.');
    return {
      version: design.version,
      sequence: spacer,
      spacerColumnCount: product.spacerColumns?.length ?? 0,
    };
  });
}

async function expectVerticallyCentered(
  left: Locator,
  right: Locator,
  tolerancePx: number
): Promise<void> {
  const leftBox = await left.boundingBox();
  const rightBox = await right.boundingBox();
  if (!leftBox || !rightBox) throw new Error('Unable to measure vertical alignment.');
  const leftCenter = leftBox.y + leftBox.height / 2;
  const rightCenter = rightBox.y + rightBox.height / 2;
  expect(Math.abs(leftCenter - rightCenter)).toBeLessThanOrEqual(tolerancePx);
}

function isRelevantPbsRuntimeError(entry: string): boolean {
  if (/HTMLCanvasElement\.prototype\.getContext/.test(entry)) return false;
  if (/Fetch API cannot load sentry-ipc:\/\/scope\/sentry_key/.test(entry)) return false;
  return true;
}
