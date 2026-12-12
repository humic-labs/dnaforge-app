import { test, expect } from '../scenario-fixtures';
import { ensureAssemblyDrawerOpen } from '../helpers/assembly-drawer';
import { createWorkbenchScenario } from './fixtures';
import { readGoldenGatePrimerRangeSnapshot, readWorkbenchState } from './probes';

test.describe('junction workbench handles', () => {
  test('commits a registered source primer handle drag after exact live preview', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(createWorkbenchScenario());
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const viewport = workbench.getByTestId('registered-assembly-viewport').first();
    await viewport.getByTestId('registered-assembly-source-rows-toggle').click();
    await expect(viewport).toHaveAttribute('data-registered-source-rows-visible', 'true');

    const leftSourceRow = viewport.getByTestId('junction-row-left-source');
    const handle = leftSourceRow.getByTestId('junction-field-handle-primerPbs-pbs-start').first();
    const overlay = leftSourceRow.locator('[data-workbench-primer-overlay="true"]');
    const pbsInput = workbench.getByTestId('assembly-workbench-primer-pbs-0-reverse');
    await handle.scrollIntoViewIfNeeded();
    await expect(handle).toBeVisible();

    const beforeWorkbench = await readWorkbenchState(workbench);
    const beforePrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
    const beforeReverse = beforePrimers.primers[0]?.reverse;
    if (!beforeReverse) throw new Error('Missing fragment-0 reverse primer.');
    const beforeOverlayBases =
      (await overlay.getAttribute('data-workbench-primer-overlay-drawn-bases')) ?? '';
    const pxPerBase = Number(await viewport.getAttribute('data-registered-px-per-base')) || 8;
    const dragDeltaBp = 8;
    const dragDeltaPx = -pxPerBase * dragDeltaBp;
    const box = await handle.boundingBox();
    if (!box) throw new Error('Registered primer handle is not visible.');
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;

    await desktopPage.mouse.move(startX, startY);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(startX + dragDeltaPx, startY, { steps: 16 });

    await expect(handle).toHaveAttribute(
      'data-field-value',
      String(beforeReverse.pbsLength + dragDeltaBp)
    );
    await expect(handle).toHaveAttribute('data-drag-offset-px', String(dragDeltaPx));
    await expect
      .poll(
        async () => (await overlay.getAttribute('data-workbench-primer-overlay-drawn-bases')) ?? '',
        { timeout: 3000 }
      )
      .not.toBe(beforeOverlayBases);

    const duringWorkbench = await readWorkbenchState(workbench);
    const duringPrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
    expect(duringWorkbench).toEqual(
      expect.objectContaining({
        previewActive: false,
        baseDesignVersion: beforeWorkbench.baseDesignVersion,
        renderDesignVersion: beforeWorkbench.renderDesignVersion,
        previewFrameCount: beforeWorkbench.previewFrameCount,
        previewCommandCount: beforeWorkbench.previewCommandCount,
        commitCommandCount: beforeWorkbench.commitCommandCount,
        modelBuildCount: beforeWorkbench.modelBuildCount,
      })
    );
    expect(duringPrimers.version).toBe(beforePrimers.version);
    expect(duringPrimers.primers[0]?.reverse).toEqual(beforeReverse);

    await desktopPage.mouse.up();

    await expect
      .poll(async () => (await readGoldenGatePrimerRangeSnapshot(desktopPage)).version, {
        timeout: 3000,
      })
      .toBe(beforePrimers.version + 1);
    const afterWorkbench = await readWorkbenchState(workbench);
    const afterPrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
    const afterReverse = afterPrimers.primers[0]?.reverse;
    expect(afterWorkbench.commitCommandCount).toBe(beforeWorkbench.commitCommandCount + 1);
    expect(afterWorkbench.baseDesignVersion).toBe(beforeWorkbench.baseDesignVersion + 1);
    expect(afterWorkbench.renderDesignVersion).toBe(beforeWorkbench.renderDesignVersion + 1);
    expect(afterReverse?.pbsStart).toBe(beforeReverse.pbsStart - dragDeltaBp);
    expect(afterReverse?.pbsEnd).toBe(beforeReverse.pbsEnd);
    expect(afterReverse?.pbsLength).toBe(beforeReverse.pbsLength + dragDeltaBp);
    await expect(pbsInput).toHaveValue(String(beforeReverse.pbsLength + dragDeltaBp));
  });

  test('exposes product-row primer PBS handles while source rows are hidden', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(createWorkbenchScenario());
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const viewport = workbench.getByTestId('registered-assembly-viewport').first();
    await expect(viewport).toHaveAttribute('data-registered-source-rows-visible', 'false');
    const productRow = viewport.getByTestId('junction-row-product');
    const handle = productRow.getByTestId('junction-field-handle-primerPbs-pbs-start').first();
    await handle.scrollIntoViewIfNeeded();
    await expect(handle).toBeVisible();
    await expect(handle).toHaveAttribute('data-field-kind', 'primerPbs');
    await expect(handle).toHaveAttribute('data-linked-pan-exclude', 'true');

    const proof = await productRow.evaluate(async (row) => {
      const root = row.closest<HTMLElement>('[data-testid="junction-workbench"]');
      const viewport = row.closest<HTMLElement>('[data-testid="registered-assembly-viewport"]');
      const handle = row.querySelector<HTMLElement>(
        '[data-testid="junction-field-handle-primerPbs-pbs-start"]'
      );
      const overlay = row.querySelector<HTMLElement>('[data-workbench-primer-overlay="true"]');
      const pbsInput =
        root?.querySelector<HTMLInputElement>(
          '[data-testid="assembly-workbench-primer-pbs-0-reverse"]'
        ) ??
        root?.querySelector<HTMLInputElement>('[data-testid^="assembly-workbench-primer-pbs-"]');
      const tmReadout =
        root?.querySelector<HTMLElement>(
          '[data-testid="assembly-workbench-primer-tm-0-reverse"]'
        ) ?? root?.querySelector<HTMLElement>('[data-testid^="assembly-workbench-primer-tm-"]');
      if (!root || !viewport || !handle || !overlay) {
        throw new Error('Missing product-row PBS handle proof target.');
      }
      if (!pbsInput) {
        throw new Error('Missing compact PBS number proof target.');
      }
      if (!tmReadout) {
        throw new Error('Missing compact primer Tm proof target.');
      }

      const readControls = () => {
        const input =
          root.querySelector<HTMLInputElement>(
            '[data-testid="assembly-workbench-primer-pbs-0-reverse"]'
          ) ??
          root.querySelector<HTMLInputElement>('[data-testid^="assembly-workbench-primer-pbs-"]');
        const tm =
          root.querySelector<HTMLElement>(
            '[data-testid="assembly-workbench-primer-tm-0-reverse"]'
          ) ?? root.querySelector<HTMLElement>('[data-testid^="assembly-workbench-primer-tm-"]');
        if (!input || !tm) throw new Error('Missing live compact primer controls.');
        return { pbsValue: input.value, tmText: tm.textContent ?? '' };
      };
      const readWorkbench = () => ({
        baseDesignVersion: Number(root.getAttribute('data-workbench-base-design-version') ?? 0),
        renderDesignVersion: Number(root.getAttribute('data-workbench-render-design-version') ?? 0),
        previewCommandCount: Number(root.getAttribute('data-workbench-preview-command-count') ?? 0),
        commitCommandCount: Number(root.getAttribute('data-workbench-commit-command-count') ?? 0),
        modelBuildCount: Number(root.getAttribute('data-workbench-model-build-count') ?? 0),
      });
      const waitVisualFrame = () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => window.setTimeout(resolve, 0));
        });
      const waitForState = async (ready: () => boolean, phase: string) => {
        const deadline = performance.now() + 3000;
        while (!ready()) {
          if (performance.now() >= deadline) {
            throw new Error(
              `Compact primer ${phase} did not become ready: ${JSON.stringify(readControls())}`
            );
          }
          await waitVisualFrame();
        }
      };
      const before = readWorkbench();
      const beforeBases = overlay.dataset.workbenchPrimerOverlayDrawnBases ?? '';
      const beforePbsValue = pbsInput.value;
      const beforeTmText = tmReadout.textContent ?? '';
      const rect = handle.getBoundingClientRect();
      const pxPerBase = Number(viewport.getAttribute('data-registered-px-per-base') ?? 8) || 8;
      const startX = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      handle.dispatchEvent(
        new MouseEvent('mousedown', {
          button: 0,
          buttons: 1,
          clientX: startX,
          clientY: y,
          bubbles: true,
          cancelable: true,
        })
      );
      window.dispatchEvent(
        new MouseEvent('mousemove', {
          button: 0,
          buttons: 1,
          clientX: startX - pxPerBase * 2,
          clientY: y,
          bubbles: true,
          cancelable: true,
        })
      );
      await waitForState(
        () =>
          Number(readControls().pbsValue) === Number(beforePbsValue) + 2 &&
          readControls().tmText !== beforeTmText &&
          (overlay.dataset.workbenchPrimerOverlayDrawnBases ?? '') !== beforeBases,
        'held preview'
      );
      const during = readWorkbench();
      const duringBases = overlay.dataset.workbenchPrimerOverlayDrawnBases ?? '';
      const { pbsValue: duringPbsValue, tmText: duringTmText } = readControls();
      const dragOffsetPx = Number(handle.dataset.dragOffsetPx ?? Number.NaN);
      window.dispatchEvent(
        new MouseEvent('mouseup', {
          button: 0,
          buttons: 0,
          clientX: startX - pxPerBase * 2,
          clientY: y,
          bubbles: true,
          cancelable: true,
        })
      );
      await waitForState(
        () =>
          readWorkbench().commitCommandCount > before.commitCommandCount &&
          readControls().pbsValue === duringPbsValue &&
          readControls().tmText === duringTmText,
        'commit'
      );
      const after = readWorkbench();
      const { pbsValue: afterPbsValue, tmText: afterTmText } = readControls();
      return {
        before,
        during,
        after,
        beforeBases,
        duringBases,
        beforePbsValue,
        duringPbsValue,
        afterPbsValue,
        beforeTmText,
        duringTmText,
        afterTmText,
        dragOffsetPx,
        rowId: row.getAttribute('data-row-id'),
        sourceRowsVisible: viewport.getAttribute('data-registered-source-rows-visible'),
      };
    });

    expect(proof.rowId).toContain('-product');
    expect(proof.sourceRowsVisible).toBe('false');
    expect(proof.duringBases).not.toBe(proof.beforeBases);
    expect(Number(proof.duringPbsValue)).toBe(Number(proof.beforePbsValue) + 2);
    expect(proof.duringTmText).not.toBe(proof.beforeTmText);
    expect(proof.during.previewCommandCount).toBe(proof.before.previewCommandCount);
    expect(proof.during.baseDesignVersion).toBe(proof.before.baseDesignVersion);
    expect(proof.during.renderDesignVersion).toBe(proof.before.renderDesignVersion);
    expect(proof.during.modelBuildCount).toBe(proof.before.modelBuildCount);
    expect(proof.dragOffsetPx).toBeLessThan(0);
    expect(proof.after.commitCommandCount).toBe(proof.before.commitCommandCount + 1);
    expect(proof.after.baseDesignVersion).toBeGreaterThan(proof.before.baseDesignVersion);
    expect(proof.afterPbsValue).toBe(proof.duringPbsValue);
    expect(proof.afterTmText).toBe(proof.duringTmText);
  });
});
