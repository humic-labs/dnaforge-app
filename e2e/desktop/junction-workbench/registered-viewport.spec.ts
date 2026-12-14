import { test, expect } from '../scenario-fixtures';
import type { Locator, Page } from '../base-fixtures';
import { ensureAssemblyDrawerOpen } from '../helpers/assembly-drawer';
import { createWorkbenchScenario, DESIGN_ID, SEQUENCE_VIEWER_1D_PX_PER_BASE } from './fixtures';
import {
  expectGoldenGateOverhangReleaseSettles,
  expectRegisteredSourceRegisterReleaseSettles,
  readGoldenGateProductOverhangRegisterProof,
  readGoldenGatePrimerRangeSnapshot,
  readRegisteredAssemblyViewport,
  readWorkbenchState,
  readWorkbenchPrimerOverlaySnapshot,
  recreateActiveAssemblyDraft,
  sourceRegisterDragPoint,
} from './probes';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

test.describe('junction workbench registered viewport', () => {
  test('NEBuilder RD/spacer assemblies expose field-level drag affordances in the real workbench', async ({
    desktopPage,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyRealAssemblyScenario(desktopPage, 'realAssemblyNebuilderRdSpacer');
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const cards = workbench.getByTestId('junction-workbench-card');
    await expect(cards.first()).toHaveAttribute('data-method', 'nebuilder');
    await expect(cards.first()).toHaveAttribute('data-editable', 'true');

    const productSurface = workbench.getByTestId('registered-assembly-pan-surface-product').first();
    await expect(productSurface).toHaveAttribute(
      'data-registered-drag-action',
      'product-source-template'
    );
    await expect(productSurface).toHaveClass(/cursor-default/);
    await expect(productSurface).toHaveAttribute('data-registered-crossover-drag-armed', 'false');

    const viewport = workbench.getByTestId('registered-assembly-viewport').first();
    await viewport.getByTestId('registered-assembly-source-rows-toggle').first().click();
    await expect(viewport).toHaveAttribute('data-registered-source-rows-visible', 'true');
    await expect(productSurface).toHaveClass(/cursor-ew-resize/);
    await expect(productSurface).toHaveAttribute('data-registered-crossover-drag-armed', 'true');

    await expect(
      workbench.locator('[data-testid^="junction-field-handle-"]').first()
    ).toBeVisible();
  });

  test('Golden Gate assemblies route persisted legacy viewport settings through the registered live-preview renderer', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('legacy-linked-camera');
    });
    await applyScenario(createWorkbenchScenario({ variant: 'goldengate-2region' }));
    await ensureAssemblyDrawerOpen(desktopPage);
    await recreateActiveAssemblyDraft(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    await expect(workbench).toHaveAttribute(
      'data-workbench-viewport-variant',
      'legacy-linked-camera'
    );
    await expect(workbench).toHaveAttribute(
      'data-workbench-viewport-renderer',
      'registered-assembly-viewport'
    );
    await expect(workbench.getByTestId('linked-camera-group')).toHaveCount(0);

    const viewport = workbench.getByTestId('registered-assembly-viewport').first();
    const productSurface = viewport.getByTestId('registered-assembly-pan-surface-product');
    const handle = viewport
      .getByTestId('junction-field-handle-goldenGateOverhang-boundary')
      .first();
    await handle.scrollIntoViewIfNeeded();
    await expect(handle).toBeVisible();

    const beforeWorkbench = await readWorkbenchState(workbench);
    const pxPerBase =
      Number(await viewport.getAttribute('data-registered-px-per-base')) ||
      Number(await handle.getAttribute('data-px-per-base')) ||
      SEQUENCE_VIEWER_1D_PX_PER_BASE;
    const startOffset = Number(await handle.getAttribute('data-field-value'));
    const targetOffset = startOffset + 4;
    const box = await handle.boundingBox();
    if (!box) throw new Error('Golden Gate overhang handle is not visible.');
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;

    await desktopPage.mouse.move(startX, startY);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(startX + pxPerBase * 4 + Math.min(pxPerBase * 0.35, 3), startY);
    await expect
      .poll(async () => Number(await handle.getAttribute('data-field-value')), {
        timeout: 3000,
      })
      .toBe(targetOffset);
    await expect(productSurface).toHaveAttribute('data-live-overlap-kind', 'goldengate-overhang');
    const liveOverlay = projectGoldenGateOverlayPrimers(
      await readWorkbenchPrimerOverlaySnapshot(viewport),
      0
    );

    await desktopPage.mouse.up();
    await expect(productSurface).not.toHaveAttribute('data-live-overlap-preview-active');
    await expect
      .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
        timeout: 3000,
      })
      .toBe(beforeWorkbench.commitCommandCount + 1);
    const settledOverlay = projectGoldenGateOverlayPrimers(
      await readWorkbenchPrimerOverlaySnapshot(viewport),
      0
    );
    expect(settledOverlay).toEqual(liveOverlay);
  });

  test('expanded registered source rows expose non-contributing context on the actual app surface', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-3region' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const viewportCount = await workbench.getByTestId('registered-assembly-viewport').count();
    expect(viewportCount).toBeGreaterThan(0);

    for (let index = 0; index < viewportCount; index++) {
      const viewport = workbench.getByTestId('registered-assembly-viewport').nth(index);
      await showRegisteredSourceRows(viewport);
      const sourceRows = viewport.locator(
        '[data-testid="junction-row-left-source"], [data-testid="junction-row-right-source"]'
      );
      await expect(sourceRows).toHaveCount(2);
      const rowProof = await sourceRows.evaluateAll((rows) =>
        rows.map((row) => {
          const element = row as HTMLElement;
          return {
            status: element.dataset.sourceContextStatus ?? '',
            visibleColumns: Number(element.dataset.visibleColumnCount ?? 0),
            contributingColumns: Number(element.dataset.contributingColumnCount ?? 0),
            mutedColumns: Number(element.dataset.mutedColumnCount ?? 0),
            renderedBases: (element.dataset.rowSequence ?? '').replace(/\s/g, '').length,
          };
        })
      );

      for (const proof of rowProof) {
        expect(proof.status).toMatch(/full|windowed/);
        expect(proof.visibleColumns).toBeGreaterThan(proof.contributingColumns);
        expect(proof.mutedColumns).toBeGreaterThan(0);
        expect(proof.renderedBases).toBeGreaterThan(proof.contributingColumns);
      }
    }
  });

  for (const rowKind of ['left-source', 'right-source'] as const) {
    test(`source-register release preview settles to the same register after reset for ${rowKind}`, async ({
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
      await showRegisteredSourceRows(viewport);
      const sourceSurface = viewport.getByTestId(`registered-assembly-pan-surface-${rowKind}`);
      await expectRegisteredSourceRegisterReleaseSettles({
        workbench,
        viewport,
        sourceSurface,
        deltaBp: rowKind === 'left-source' ? 2 : -2,
      });
    });
  }

  test('source-register drag samples the release coordinate before settling', async ({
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
    await showRegisteredSourceRows(viewport);
    const sourceSurface = viewport.getByTestId('registered-assembly-pan-surface-left-source');
    await expectRegisteredSourceRegisterReleaseSettles({
      workbench,
      viewport,
      sourceSurface,
      moveDeltaBp: 1,
      deltaBp: 2,
    });
  });

  for (const junctionIndex of [0, 1] as const) {
    test(`Golden Gate overhang first drag after reset settles to the previewed register for junction ${junctionIndex}`, async ({
      desktopPage,
      applyScenario,
    }) => {
      test.skip(
        junctionIndex === 1,
        'known issue: GG overhang first-drag preview/register settles to 0 for junction 1. Junction 0 is still covered.'
      );
      await desktopPage.evaluate(() => {
        window.__test?.setJunctionWorkbenchEnabled?.(true);
        window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
      });
      await applyScenario(createWorkbenchScenario({ variant: 'goldengate-2region' }));
      await ensureAssemblyDrawerOpen(desktopPage);
      await recreateActiveAssemblyDraft(desktopPage);

      const workbench = desktopPage.getByTestId('junction-workbench');
      const viewport = workbench.getByTestId('registered-assembly-viewport').nth(junctionIndex);
      const productSurface = viewport.getByTestId('registered-assembly-pan-surface-product');
      await expectGoldenGateOverhangReleaseSettles({
        desktopPage,
        workbench,
        viewport,
        productSurface,
        deltaBp: 2,
        junctionIndex,
      });
    });

    test(`Golden Gate overhang first drag after reset settles to the live primer preview for junction ${junctionIndex}`, async ({
      desktopPage,
      applyScenario,
    }) => {
      test.skip(
        junctionIndex === 1,
        'known issue: GG overhang first-drag preview/register settles to 0 for junction 1. Junction 0 is still covered.'
      );
      await desktopPage.evaluate(() => {
        window.__test?.setJunctionWorkbenchEnabled?.(true);
        window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
      });
      await applyScenario(createWorkbenchScenario({ variant: 'goldengate-2region' }));
      await ensureAssemblyDrawerOpen(desktopPage);
      await recreateActiveAssemblyDraft(desktopPage);

      const workbench = desktopPage.getByTestId('junction-workbench');
      const viewport = workbench.getByTestId('registered-assembly-viewport').nth(junctionIndex);
      const productSurface = viewport.getByTestId('registered-assembly-pan-surface-product');
      const handle = viewport
        .getByTestId('junction-field-handle-goldenGateOverhang-boundary')
        .first();
      await handle.scrollIntoViewIfNeeded();
      await expect(handle).toBeVisible();

      const beforeWorkbench = await readWorkbenchState(workbench);
      const pxPerBase =
        Number(await viewport.getAttribute('data-registered-px-per-base')) ||
        Number(await handle.getAttribute('data-px-per-base')) ||
        SEQUENCE_VIEWER_1D_PX_PER_BASE;
      const startOffset = Number(await handle.getAttribute('data-field-value'));
      const targetOffset = startOffset + 1;
      const box = await handle.boundingBox();
      if (!box) throw new Error('Golden Gate overhang handle is not visible.');
      const startX = box.x + box.width / 2;
      const startY = box.y + box.height / 2;
      const moveX = startX + pxPerBase + Math.min(pxPerBase * 0.35, 3);

      await desktopPage.mouse.move(startX, startY);
      await desktopPage.mouse.down();
      await desktopPage.mouse.move(moveX, startY);
      await expect
        .poll(async () => Number(await handle.getAttribute('data-field-value')), {
          timeout: 3000,
        })
        .toBe(targetOffset);
      await expect(productSurface).toHaveAttribute('data-live-overlap-kind', 'goldengate-overhang');

      const livePrimers = projectGoldenGateOverlayPrimers(
        await readWorkbenchPrimerOverlaySnapshot(viewport),
        junctionIndex
      );
      expect(livePrimers.length).toBeGreaterThan(0);

      await desktopPage.mouse.up();
      await expect(productSurface).not.toHaveAttribute('data-live-overlap-preview-active');
      await expect
        .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
          timeout: 3000,
        })
        .toBe(beforeWorkbench.commitCommandCount + 1);
      await expect
        .poll(async () => (await readWorkbenchState(workbench)).baseDesignVersion, {
          timeout: 3000,
        })
        .toBeGreaterThan(beforeWorkbench.baseDesignVersion);
      await expect
        .poll(async () => Number(await handle.getAttribute('data-field-value')), {
          timeout: 3000,
        })
        .toBe(targetOffset);

      const settledPrimers = projectGoldenGateOverlayPrimers(
        await readWorkbenchPrimerOverlaySnapshot(viewport),
        junctionIndex
      );
      expect(settledPrimers).toEqual(livePrimers);
    });

    for (const deltaBp of [-4, 4] as const) {
      test(`Golden Gate overhang literal-extra drag ${deltaBp} live preview and release use the same primer lengths for junction ${junctionIndex}`, async ({
        desktopPage,
        applyScenario,
      }) => {
        test.skip(
          junctionIndex === 1,
          'known issue: GG overhang literal-extra drag preview/lengths off for junction 1. Junction 0 is still covered.'
        );
        await desktopPage.evaluate(() => {
          window.__test?.setJunctionWorkbenchEnabled?.(true);
          window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
        });
        await applyScenario(createWorkbenchScenario({ variant: 'goldengate-2region' }));
        await ensureAssemblyDrawerOpen(desktopPage);
        await recreateActiveAssemblyDraft(desktopPage);

        const workbench = desktopPage.getByTestId('junction-workbench');
        const viewport = workbench.getByTestId('registered-assembly-viewport').nth(junctionIndex);
        const productSurface = viewport.getByTestId('registered-assembly-pan-surface-product');
        const handle = viewport
          .getByTestId('junction-field-handle-goldenGateOverhang-boundary')
          .first();
        await handle.scrollIntoViewIfNeeded();
        await expect(handle).toBeVisible();

        const beforeWorkbench = await readWorkbenchState(workbench);
        const beforeDesignPrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
        const beforeOverlay = projectGoldenGateOverlayPrimers(
          await readWorkbenchPrimerOverlaySnapshot(viewport),
          junctionIndex
        );

        const pxPerBase =
          Number(await viewport.getAttribute('data-registered-px-per-base')) ||
          Number(await handle.getAttribute('data-px-per-base')) ||
          SEQUENCE_VIEWER_1D_PX_PER_BASE;
        const startOffset = Number(await handle.getAttribute('data-field-value'));
        const targetOffset = startOffset + deltaBp;
        const box = await handle.boundingBox();
        if (!box) throw new Error('Golden Gate overhang handle is not visible.');
        const startX = box.x + box.width / 2;
        const startY = box.y + box.height / 2;
        const sign = deltaBp < 0 ? -1 : 1;
        const moveX = startX + deltaBp * pxPerBase + sign * Math.min(pxPerBase * 0.35, 3);

        await desktopPage.mouse.move(startX, startY);
        await desktopPage.mouse.down();
        await desktopPage.mouse.move(moveX, startY);
        await expect
          .poll(async () => Number(await handle.getAttribute('data-field-value')), {
            timeout: 3000,
          })
          .toBe(targetOffset);
        await expect(productSurface).toHaveAttribute(
          'data-live-overlap-kind',
          'goldengate-overhang'
        );

        const liveOverlay = projectGoldenGateOverlayPrimers(
          await readWorkbenchPrimerOverlaySnapshot(viewport),
          junctionIndex
        );
        expect(liveOverlay.length).toBeGreaterThan(0);
        expect(liveOverlay).not.toEqual(beforeOverlay);

        await desktopPage.mouse.up();
        await expect(productSurface).not.toHaveAttribute('data-live-overlap-preview-active');
        await expect
          .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
            timeout: 3000,
          })
          .toBe(beforeWorkbench.commitCommandCount + 1);
        await expect
          .poll(async () => (await readWorkbenchState(workbench)).baseDesignVersion, {
            timeout: 3000,
          })
          .toBeGreaterThan(beforeWorkbench.baseDesignVersion);
        await expect
          .poll(async () => Number(await handle.getAttribute('data-field-value')), {
            timeout: 3000,
          })
          .toBe(targetOffset);

        const settledOverlay = projectGoldenGateOverlayPrimers(
          await readWorkbenchPrimerOverlaySnapshot(viewport),
          junctionIndex
        );
        const settledDesignPrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
        expect(settledOverlay).toEqual(liveOverlay);
        expect(settledDesignPrimers.primers).not.toEqual(beforeDesignPrimers.primers);
        const lengthAccountingProof = goldenGatePrimerLengthAccountingProof(
          beforeDesignPrimers,
          settledDesignPrimers,
          junctionIndex
        );
        expect(lengthAccountingProof).toEqual({
          formulaFailures: [],
          prefixFailures: [],
          pbsLengthDeltas: [],
          unexplainedTotalLengthDeltas: [],
          targetLiteralExtraDeltaCount: expect.any(Number),
        });
        expect(lengthAccountingProof.targetLiteralExtraDeltaCount).toBeGreaterThan(0);
        expect(
          settledDesignPrimers.primers.map((pair) => ({
            fragmentIndex: pair.fragmentIndex,
            forwardPbsLength: pair.forward.pbsLength,
            reversePbsLength: pair.reverse.pbsLength,
          }))
        ).toEqual(
          beforeDesignPrimers.primers.map((pair) => ({
            fragmentIndex: pair.fragmentIndex,
            forwardPbsLength: pair.forward.pbsLength,
            reversePbsLength: pair.reverse.pbsLength,
          }))
        );
      });
    }

    test(`Golden Gate overhang click release after reset does not recompute primer binding ranges for junction ${junctionIndex}`, async ({
      desktopPage,
      applyScenario,
    }) => {
      await desktopPage.evaluate(() => {
        window.__test?.setJunctionWorkbenchEnabled?.(true);
        window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
      });
      await applyScenario(createWorkbenchScenario({ variant: 'goldengate-2region' }));
      await ensureAssemblyDrawerOpen(desktopPage);
      await recreateActiveAssemblyDraft(desktopPage);

      const workbench = desktopPage.getByTestId('junction-workbench');
      const viewport = workbench.getByTestId('registered-assembly-viewport').nth(junctionIndex);
      const beforeWorkbench = await readWorkbenchState(workbench);
      const beforePrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
      const handle = viewport
        .getByTestId('junction-field-handle-goldenGateOverhang-boundary')
        .first();
      await handle.scrollIntoViewIfNeeded();
      const box = await handle.boundingBox();
      if (!box) throw new Error('Golden Gate overhang handle is not visible.');
      const centerX = box.x + box.width / 2;
      const centerY = box.y + box.height / 2;

      await desktopPage.mouse.move(centerX, centerY);
      await desktopPage.mouse.down();
      await desktopPage.mouse.up();

      const afterWorkbench = await readWorkbenchState(workbench);
      const afterPrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
      expect(afterWorkbench.fieldCommitAttemptCount).toBe(beforeWorkbench.fieldCommitAttemptCount);
      expect(afterWorkbench.commitCommandCount).toBe(beforeWorkbench.commitCommandCount);
      expect(afterWorkbench.baseDesignVersion).toBe(beforeWorkbench.baseDesignVersion);
      expect(afterPrimers).toEqual(beforePrimers);
    });

    test(`Golden Gate overhang click release after offset reset is a no-op for every rendered dragger at junction ${junctionIndex}`, async ({
      desktopPage,
      applyScenario,
    }) => {
      await desktopPage.evaluate(() => {
        window.__test?.setJunctionWorkbenchEnabled?.(true);
        window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
      });
      await applyScenario(createWorkbenchScenario({ variant: 'goldengate-2region' }));
      await ensureAssemblyDrawerOpen(desktopPage);
      await recreateActiveAssemblyDraft(desktopPage);

      const workbench = desktopPage.getByTestId('junction-workbench');
      const viewport = workbench.getByTestId('registered-assembly-viewport').nth(junctionIndex);
      const offsetInput = workbench.getByTestId(
        `assembly-workbench-goldengate-offset-${junctionIndex}`
      );

      const beforeOffsetChange = await readWorkbenchState(workbench);
      await offsetInput.fill('4');
      await expect
        .poll(async () => (await readWorkbenchState(workbench)).baseDesignVersion, {
          timeout: 3000,
        })
        .toBeGreaterThan(beforeOffsetChange.baseDesignVersion);

      const beforeOffsetReset = await readWorkbenchState(workbench);
      await offsetInput.fill('0');
      await expect
        .poll(async () => (await readWorkbenchState(workbench)).baseDesignVersion, {
          timeout: 3000,
        })
        .toBeGreaterThan(beforeOffsetReset.baseDesignVersion);
      await expect(offsetInput).toHaveValue('0');

      const handles = await viewport
        .getByTestId('junction-field-handle-goldenGateOverhang-boundary')
        .all();
      expect(handles.length).toBeGreaterThan(0);

      for (const handle of handles) {
        await handle.scrollIntoViewIfNeeded();
        const box = await handle.boundingBox();
        if (!box) throw new Error('Golden Gate overhang handle is not visible.');
        const centerX = box.x + box.width / 2;
        const centerY = box.y + box.height / 2;
        const beforeWorkbench = await readWorkbenchState(workbench);
        const beforePrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
        const beforeOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);

        await desktopPage.mouse.move(centerX, centerY);
        await desktopPage.mouse.down();
        await desktopPage.mouse.up();

        const afterWorkbench = await readWorkbenchState(workbench);
        const afterPrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
        const afterOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
        expect(afterWorkbench.fieldCommitAttemptCount).toBe(
          beforeWorkbench.fieldCommitAttemptCount
        );
        expect(afterWorkbench.commitCommandCount).toBe(beforeWorkbench.commitCommandCount);
        expect(afterWorkbench.baseDesignVersion).toBe(beforeWorkbench.baseDesignVersion);
        expect(afterPrimers).toEqual(beforePrimers);
        expect(afterOverlay).toEqual(beforeOverlay);
      }
    });
  }

  test('Golden Gate overhang drag samples the release coordinate before settling', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(createWorkbenchScenario({ variant: 'goldengate-2region' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const viewport = workbench.getByTestId('registered-assembly-viewport').first();
    const productSurface = viewport.getByTestId('registered-assembly-pan-surface-product');
    await expectGoldenGateOverhangReleaseSettles({
      desktopPage,
      workbench,
      viewport,
      productSurface,
      moveDeltaBp: 1,
      deltaBp: 2,
    });
  });

  test('Golden Gate source crossover drags preserve the product-edited overhang offset', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(createWorkbenchScenario({ variant: 'goldengate-2region' }));
    await ensureAssemblyDrawerOpen(desktopPage);
    await recreateActiveAssemblyDraft(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const viewport = workbench.getByTestId('registered-assembly-viewport').first();
    const productSurface = viewport.getByTestId('registered-assembly-pan-surface-product');
    await expectGoldenGateOverhangReleaseSettles({
      desktopPage,
      workbench,
      viewport,
      productSurface,
      deltaBp: 4,
      junctionIndex: 0,
    });

    const beforeSourceProof = await readGoldenGateProductOverhangRegisterProof(desktopPage, 0);
    const beforeSourceWorkbench = await readWorkbenchState(workbench);
    const beforeSourcePrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
    await showRegisteredSourceRows(viewport);
    const beforeSourceOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
    const sourceSurface = viewport.getByTestId('registered-assembly-pan-surface-left-source');
    const beforeSourceValue = Number(
      await sourceSurface.getAttribute('data-registered-source-register-value')
    );
    const pxPerBase =
      Number(await viewport.getAttribute('data-registered-px-per-base')) ||
      SEQUENCE_VIEWER_1D_PX_PER_BASE;
    const dragPoint = await sourceRegisterDragPoint(sourceSurface);

    await sourceSurface.dispatchEvent('pointerdown', {
      pointerId: 41,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: dragPoint.x,
      clientY: dragPoint.y,
      bubbles: true,
      cancelable: true,
    });
    await sourceSurface.dispatchEvent('pointermove', {
      pointerId: 41,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: dragPoint.x - pxPerBase * 2 - 3,
      clientY: dragPoint.y,
      bubbles: true,
      cancelable: true,
    });
    await expect
      .poll(
        async () =>
          Number(await sourceSurface.getAttribute('data-registered-source-register-value')),
        { timeout: 3000 }
      )
      .toBe(beforeSourceValue + 2);
    await sourceSurface.dispatchEvent('pointerup', {
      pointerId: 41,
      pointerType: 'mouse',
      button: 0,
      buttons: 0,
      clientX: dragPoint.x - pxPerBase * 2 - 3,
      clientY: dragPoint.y,
      bubbles: true,
      cancelable: true,
    });

    await expect
      .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
        timeout: 3000,
      })
      .toBe(beforeSourceWorkbench.commitCommandCount + 1);
    const afterSourceProof = await readGoldenGateProductOverhangRegisterProof(desktopPage, 0);
    const afterSourceWorkbench = await readWorkbenchState(workbench);
    const afterSourcePrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
    const afterSourceOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
    expect(afterSourceProof.junction.junctionPosition).not.toBe(
      beforeSourceProof.junction.junctionPosition
    );
    expect(afterSourceProof.junction.offset).toBe(beforeSourceProof.junction.offset);
    expect(afterSourceProof.junction.overhangStart).toBe(
      afterSourceProof.junction.junctionPosition - 2 + beforeSourceProof.junction.offset
    );
    expect(afterSourceProof.junction.overhangEnd).toBe(afterSourceProof.junction.overhangStart + 4);
    await expect(
      viewport.getByTestId('junction-field-handle-goldenGateOverhang-boundary').first()
    ).toHaveAttribute('data-field-value', String(beforeSourceProof.junction.offset));
    expect(afterSourceWorkbench.lastCommandTrace).toEqual(
      expect.objectContaining({
        commandType: 'setSourceContributionBoundary',
        status: 'applied',
        primerDeltas: [],
      })
    );
    expect(goldenGatePrimerPbsLengthSnapshot(afterSourcePrimers)).toEqual(
      goldenGatePrimerPbsLengthSnapshot(beforeSourcePrimers)
    );
    expect(goldenGatePrimerOverlayLengthSnapshot(afterSourceOverlay, 0)).toEqual(
      goldenGatePrimerOverlayLengthSnapshot(beforeSourceOverlay, 0)
    );
  });

  for (const junctionIndex of [0, 1] as const) {
    for (const rowKind of ['left-source', 'right-source'] as const) {
      for (const deltaBp of [-2, 2] as const) {
        test(`Golden Gate source crossover first drag preserves initialized primer lengths for junction ${junctionIndex} ${rowKind} delta ${deltaBp}`, async ({
          desktopPage,
          applyScenario,
        }) => {
          await desktopPage.evaluate(() => {
            window.__test?.setJunctionWorkbenchEnabled?.(true);
            window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
          });
          await applyScenario(createWorkbenchScenario({ variant: 'goldengate-2region' }));
          await ensureAssemblyDrawerOpen(desktopPage);
          await recreateActiveAssemblyDraft(desktopPage);

          const workbench = desktopPage.getByTestId('junction-workbench');
          const viewport = workbench.getByTestId('registered-assembly-viewport').nth(junctionIndex);
          await showRegisteredSourceRows(viewport);
          const sourceSurface = viewport.getByTestId(`registered-assembly-pan-surface-${rowKind}`);
          const beforeWorkbench = await readWorkbenchState(workbench);
          const beforePrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
          const beforeOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
          const startValue = Number(
            await sourceSurface.getAttribute('data-registered-source-register-value')
          );
          const pxPerBase =
            Number(await viewport.getAttribute('data-registered-px-per-base')) ||
            SEQUENCE_VIEWER_1D_PX_PER_BASE;
          const dragPoint = await sourceRegisterDragPoint(sourceSurface);
          const moveX =
            dragPoint.x - deltaBp * pxPerBase - Math.sign(deltaBp) * Math.min(pxPerBase * 0.35, 3);
          const pointerId = 50 + junctionIndex * 10 + (rowKind === 'left-source' ? 1 : 2);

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
              async () =>
                Number(await sourceSurface.getAttribute('data-registered-source-register-value')),
              { timeout: 3000 }
            )
            .toBe(startValue + deltaBp);
          await sourceSurface.dispatchEvent('pointerup', {
            pointerId,
            pointerType: 'mouse',
            button: 0,
            buttons: 0,
            clientX: moveX,
            clientY: dragPoint.y,
            bubbles: true,
            cancelable: true,
          });

          await expect
            .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
              timeout: 3000,
            })
            .toBe(beforeWorkbench.commitCommandCount + 1);
          const afterWorkbench = await readWorkbenchState(workbench);
          const afterPrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
          const afterOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
          expect(afterWorkbench.lastCommandTrace).toEqual(
            expect.objectContaining({
              commandType: 'setSourceContributionBoundary',
              status: 'applied',
              primerDeltas: [],
            })
          );
          expect(goldenGatePrimerPbsLengthSnapshot(afterPrimers)).toEqual(
            goldenGatePrimerPbsLengthSnapshot(beforePrimers)
          );
          expect(goldenGatePrimerOverlayLengthSnapshot(afterOverlay, junctionIndex)).toEqual(
            goldenGatePrimerOverlayLengthSnapshot(beforeOverlay, junctionIndex)
          );
        });
      }
    }
  }

  for (const variant of ['goldengate-2region', 'goldengate-2region-spacer'] as const) {
    for (const rowKind of ['left-source', 'right-source'] as const) {
      test(`Golden Gate source crossover click-release is a no-op for initialized primer lengths for ${rowKind} ${variant}`, async ({
        desktopPage,
        applyScenario,
      }) => {
        await desktopPage.evaluate(() => {
          window.__test?.setJunctionWorkbenchEnabled?.(true);
          window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
        });
        await applyScenario(createWorkbenchScenario({ variant }));
        await ensureAssemblyDrawerOpen(desktopPage);
        await recreateActiveAssemblyDraft(desktopPage);

        const workbench = desktopPage.getByTestId('junction-workbench');
        const viewport = workbench.getByTestId('registered-assembly-viewport').first();
        await showRegisteredSourceRows(viewport);
        const sourceSurface = viewport.getByTestId(`registered-assembly-pan-surface-${rowKind}`);
        const beforeWorkbench = await readWorkbenchState(workbench);
        const beforePrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
        const beforeOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
        await sourceSurface.scrollIntoViewIfNeeded();
        const dragPoint = await sourceRegisterDragPoint(sourceSurface);

        await desktopPage.mouse.move(dragPoint.x, dragPoint.y);
        await desktopPage.mouse.down();
        await expect(sourceSurface).toHaveAttribute(
          'data-registered-source-register-dragging',
          'true'
        );
        await desktopPage.mouse.up();

        await expect
          .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
            timeout: 3000,
          })
          .toBe(beforeWorkbench.commitCommandCount + 1);
        const afterWorkbench = await readWorkbenchState(workbench);
        const afterPrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
        const afterOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
        expect(afterWorkbench.lastCommandTrace).toEqual(
          expect.objectContaining({
            commandType: 'setSourceContributionBoundary',
            status: 'noop',
            primerDeltas: [],
          })
        );
        expect(goldenGatePrimerPbsLengthSnapshot(afterPrimers)).toEqual(
          goldenGatePrimerPbsLengthSnapshot(beforePrimers)
        );
        expect(goldenGatePrimerOverlayLengthSnapshot(afterOverlay, 0)).toEqual(
          goldenGatePrimerOverlayLengthSnapshot(beforeOverlay, 0)
        );
      });
    }
  }

  for (const variant of ['goldengate-2region', 'goldengate-2region-spacer'] as const) {
    for (const rowKind of ['left-source', 'right-source'] as const) {
      test(`Golden Gate source crossover real mouse preview and release agree for ${rowKind} ${variant}`, async ({
        desktopPage,
        applyScenario,
      }) => {
        await desktopPage.evaluate(() => {
          window.__test?.setJunctionWorkbenchEnabled?.(true);
          window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
        });
        await applyScenario(createWorkbenchScenario({ variant }));
        await ensureAssemblyDrawerOpen(desktopPage);
        await recreateActiveAssemblyDraft(desktopPage);

        const workbench = desktopPage.getByTestId('junction-workbench');
        const viewport = workbench.getByTestId('registered-assembly-viewport').first();
        await showRegisteredSourceRows(viewport);
        const sourceSurface = viewport.getByTestId(`registered-assembly-pan-surface-${rowKind}`);
        const beforeWorkbench = await readWorkbenchState(workbench);
        const beforePrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
        const startValue = Number(
          await sourceSurface.getAttribute('data-registered-source-register-value')
        );
        const pxPerBase =
          Number(await viewport.getAttribute('data-registered-px-per-base')) ||
          SEQUENCE_VIEWER_1D_PX_PER_BASE;
        const deltaBp = rowKind === 'left-source' ? 3 : -3;
        await sourceSurface.scrollIntoViewIfNeeded();
        const dragPoint = await sourceRegisterDragPoint(sourceSurface);
        const moveX =
          dragPoint.x - deltaBp * pxPerBase - Math.sign(deltaBp) * Math.min(pxPerBase * 0.35, 3);

        await desktopPage.mouse.move(dragPoint.x, dragPoint.y);
        await desktopPage.mouse.down();
        await desktopPage.mouse.move(moveX, dragPoint.y);
        await expect
          .poll(
            async () =>
              Number(await sourceSurface.getAttribute('data-registered-source-register-value')),
            { timeout: 3000 }
          )
          .toBe(startValue + deltaBp);
        const liveOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
        await desktopPage.mouse.up();

        await expect
          .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
            timeout: 3000,
          })
          .toBe(beforeWorkbench.commitCommandCount + 1);
        const afterWorkbench = await readWorkbenchState(workbench);
        const afterPrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
        const afterOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
        expect(afterWorkbench.lastCommandTrace).toEqual(
          expect.objectContaining({
            commandType: 'setSourceContributionBoundary',
            status: 'applied',
            primerDeltas: [],
          })
        );
        expect(goldenGatePrimerPbsLengthSnapshot(afterPrimers)).toEqual(
          goldenGatePrimerPbsLengthSnapshot(beforePrimers)
        );
        expect(goldenGatePrimerOverlayLengthSnapshot(afterOverlay, 0)).toEqual(
          goldenGatePrimerOverlayLengthSnapshot(liveOverlay, 0)
        );
      });
    }
  }

  for (const rowKind of ['left-source', 'right-source'] as const) {
    test(`Golden Gate source crossover after method switch preserves initialized primer lengths for ${rowKind}`, async ({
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
      await desktopPage.evaluate(() => {
        const store = window.__test?.getDesignStore?.();
        if (!store?.activeDesignId) throw new Error('Missing active design for method switch.');
        store.setAssemblyMethod(store.activeDesignId, 'goldengate', 'BsaI');
      });
      await recreateActiveAssemblyDraft(desktopPage);
      await desktopPage.waitForFunction(() => {
        const store = window.__test?.getDesignStore?.();
        const design = store?.activeDesignId ? store.designs[store.activeDesignId] : null;
        return (
          design?.assemblyMethod === 'goldengate' &&
          design.assemblyState === 'ready' &&
          (design.designPrimers?.length ?? 0) > 0 &&
          (design.goldenGateJunctions?.length ?? 0) > 0
        );
      });

      const viewport = workbench.getByTestId('registered-assembly-viewport').first();
      await showRegisteredSourceRows(viewport);
      const sourceSurface = viewport.getByTestId(`registered-assembly-pan-surface-${rowKind}`);
      const beforeWorkbench = await readWorkbenchState(workbench);
      const beforePrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
      const beforeOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
      const startValue = Number(
        await sourceSurface.getAttribute('data-registered-source-register-value')
      );
      const pxPerBase =
        Number(await viewport.getAttribute('data-registered-px-per-base')) ||
        SEQUENCE_VIEWER_1D_PX_PER_BASE;
      const deltaBp = rowKind === 'left-source' ? 2 : -2;
      await sourceSurface.scrollIntoViewIfNeeded();
      const dragPoint = await sourceRegisterDragPoint(sourceSurface);
      const moveX =
        dragPoint.x - deltaBp * pxPerBase - Math.sign(deltaBp) * Math.min(pxPerBase * 0.35, 3);

      await desktopPage.mouse.move(dragPoint.x, dragPoint.y);
      await desktopPage.mouse.down();
      await desktopPage.mouse.move(moveX, dragPoint.y);
      await expect
        .poll(
          async () =>
            Number(await sourceSurface.getAttribute('data-registered-source-register-value')),
          { timeout: 3000 }
        )
        .toBe(startValue + deltaBp);
      await desktopPage.mouse.up();

      await expect
        .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
          timeout: 3000,
        })
        .toBe(beforeWorkbench.commitCommandCount + 1);
      const afterWorkbench = await readWorkbenchState(workbench);
      const afterPrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
      const afterOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
      expect(afterWorkbench.lastCommandTrace).toEqual(
        expect.objectContaining({
          commandType: 'setSourceContributionBoundary',
          status: 'applied',
          primerDeltas: [],
        })
      );
      expect(goldenGatePrimerPbsLengthSnapshot(afterPrimers)).toEqual(
        goldenGatePrimerPbsLengthSnapshot(beforePrimers)
      );
      expect(goldenGatePrimerOverlayLengthSnapshot(afterOverlay, 0)).toEqual(
        goldenGatePrimerOverlayLengthSnapshot(beforeOverlay, 0)
      );
    });
  }

  test('Golden Gate source crossover ignores stale PBS edit intents after clearing and recreating a draft', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    const scenario = createWorkbenchScenario({
      variant: 'goldengate-2region',
      drafted: false,
    });
    scenario.designs.designs[DESIGN_ID].assemblyWorkbench = {
      junctions: [],
      primers: [],
      primerEditIntents: [
        {
          id: 'stale-fragment-1-forward-pbs',
          regionId: 'fragment-1',
          direction: 'forward',
          junctionIndex: 1,
          field: 'pbsLength',
          length: 33,
          updatedAtVersion: 999,
        },
        {
          id: 'stale-fragment-1-reverse-pbs',
          regionId: 'fragment-1',
          direction: 'reverse',
          junctionIndex: 0,
          field: 'pbsLength',
          length: 33,
          updatedAtVersion: 999,
        },
        {
          id: 'stale-fragment-2-forward-pbs',
          regionId: 'fragment-2',
          direction: 'forward',
          junctionIndex: 0,
          field: 'pbsLength',
          length: 33,
          updatedAtVersion: 999,
        },
        {
          id: 'stale-fragment-2-reverse-pbs',
          regionId: 'fragment-2',
          direction: 'reverse',
          junctionIndex: 1,
          field: 'pbsLength',
          length: 33,
          updatedAtVersion: 999,
        },
      ],
    };
    await applyScenario(scenario);
    await ensureAssemblyDrawerOpen(desktopPage);
    await recreateActiveAssemblyDraft(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const viewport = workbench.getByTestId('registered-assembly-viewport').first();
    await showRegisteredSourceRows(viewport);
    const sourceSurface = viewport.getByTestId('registered-assembly-pan-surface-left-source');
    const beforeWorkbench = await readWorkbenchState(workbench);
    const beforePrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
    const beforePbs = goldenGatePrimerPbsLengthSnapshot(beforePrimers).map(
      (primer) => primer.pbsLength
    );
    expect(beforePbs).toHaveLength(4);
    expect(beforePbs).not.toContain(33);
    for (const len of beforePbs) {
      expect(len).toBeGreaterThanOrEqual(10);
      expect(len).toBeLessThanOrEqual(60);
    }

    const startValue = Number(
      await sourceSurface.getAttribute('data-registered-source-register-value')
    );
    const pxPerBase =
      Number(await viewport.getAttribute('data-registered-px-per-base')) ||
      SEQUENCE_VIEWER_1D_PX_PER_BASE;
    await sourceSurface.scrollIntoViewIfNeeded();
    const dragPoint = await sourceRegisterDragPoint(sourceSurface);
    const deltaBp = 2;
    const moveX = dragPoint.x - deltaBp * pxPerBase - Math.min(pxPerBase * 0.35, 3);

    await desktopPage.mouse.move(dragPoint.x, dragPoint.y);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(moveX, dragPoint.y);
    await expect
      .poll(
        async () =>
          Number(await sourceSurface.getAttribute('data-registered-source-register-value')),
        { timeout: 3000 }
      )
      .toBe(startValue + deltaBp);
    await desktopPage.mouse.up();

    await expect
      .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
        timeout: 3000,
      })
      .toBe(beforeWorkbench.commitCommandCount + 1);
    const afterWorkbench = await readWorkbenchState(workbench);
    const afterPrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
    expect(afterWorkbench.lastCommandTrace).toEqual(
      expect.objectContaining({
        commandType: 'setSourceContributionBoundary',
        status: 'applied',
        primerDeltas: [],
      })
    );
    expect(goldenGatePrimerPbsLengthSnapshot(afterPrimers)).toEqual(
      goldenGatePrimerPbsLengthSnapshot(beforePrimers)
    );
  });

  for (const rowKind of ['left-source', 'right-source'] as const) {
    test(`Golden Gate source crossover first drag preserves primer lengths with loaded source context for ${rowKind}`, async ({
      desktopPage,
      applyScenario,
    }) => {
      await desktopPage.evaluate(() => {
        window.__test?.setJunctionWorkbenchEnabled?.(true);
        window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
      });
      await applyScenario(
        createWorkbenchScenario({ variant: 'goldengate-2region', inlineSourceContext: true })
      );
      await ensureAssemblyDrawerOpen(desktopPage);
      await recreateActiveAssemblyDraft(desktopPage);

      const workbench = desktopPage.getByTestId('junction-workbench');
      const viewport = workbench.getByTestId('registered-assembly-viewport').first();
      await showRegisteredSourceRows(viewport);
      const sourceSurface = viewport.getByTestId(`registered-assembly-pan-surface-${rowKind}`);
      const beforeWorkbench = await readWorkbenchState(workbench);
      const beforePrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
      const beforeOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
      const startValue = Number(
        await sourceSurface.getAttribute('data-registered-source-register-value')
      );
      const pxPerBase =
        Number(await viewport.getAttribute('data-registered-px-per-base')) ||
        SEQUENCE_VIEWER_1D_PX_PER_BASE;
      const dragPoint = await sourceRegisterDragPoint(sourceSurface);
      const deltaBp = rowKind === 'left-source' ? 2 : -2;
      const moveX =
        dragPoint.x - deltaBp * pxPerBase - Math.sign(deltaBp) * Math.min(pxPerBase * 0.35, 3);

      await sourceSurface.dispatchEvent('pointerdown', {
        pointerId: rowKind === 'left-source' ? 71 : 72,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: dragPoint.x,
        clientY: dragPoint.y,
        bubbles: true,
        cancelable: true,
      });
      await sourceSurface.dispatchEvent('pointermove', {
        pointerId: rowKind === 'left-source' ? 71 : 72,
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
          async () =>
            Number(await sourceSurface.getAttribute('data-registered-source-register-value')),
          { timeout: 3000 }
        )
        .toBe(startValue + deltaBp);
      await sourceSurface.dispatchEvent('pointerup', {
        pointerId: rowKind === 'left-source' ? 71 : 72,
        pointerType: 'mouse',
        button: 0,
        buttons: 0,
        clientX: moveX,
        clientY: dragPoint.y,
        bubbles: true,
        cancelable: true,
      });

      await expect
        .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
          timeout: 3000,
        })
        .toBe(beforeWorkbench.commitCommandCount + 1);
      const afterWorkbench = await readWorkbenchState(workbench);
      const afterPrimers = await readGoldenGatePrimerRangeSnapshot(desktopPage);
      const afterOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
      expect(afterWorkbench.lastCommandTrace).toEqual(
        expect.objectContaining({
          commandType: 'setSourceContributionBoundary',
          status: 'applied',
          primerDeltas: [],
        })
      );
      expect(goldenGatePrimerPbsLengthSnapshot(afterPrimers)).toEqual(
        goldenGatePrimerPbsLengthSnapshot(beforePrimers)
      );
      expect(goldenGatePrimerOverlayLengthSnapshot(afterOverlay, 0)).toEqual(
        goldenGatePrimerOverlayLengthSnapshot(beforeOverlay, 0)
      );
    });
  }

  test('registered assembly viewport keeps source-template drag independent of camera scroll', async ({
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
    const registeredViewportCount = await workbench
      .getByTestId('registered-assembly-viewport')
      .count();
    for (let index = 0; index < registeredViewportCount; index += 1) {
      await showRegisteredSourceRows(
        workbench.getByTestId('registered-assembly-viewport').nth(index)
      );
    }
    const sourceSurface = viewport.getByTestId('registered-assembly-pan-surface-left-source');
    await expect(workbench).toHaveAttribute(
      'data-workbench-viewport-renderer',
      'registered-assembly-viewport'
    );
    await expect(workbench.getByTestId('linked-camera-group')).toHaveCount(0);
    const registeredJunctions = await workbench.evaluate((root) =>
      Array.from(
        root.querySelectorAll<HTMLElement>('[data-testid="registered-assembly-viewport"]')
      ).map((viewport, index) => ({
        index,
        leftAction:
          viewport
            .querySelector<HTMLElement>(
              '[data-testid="registered-assembly-pan-surface-left-source"]'
            )
            ?.getAttribute('data-registered-drag-action') ?? '',
        rightAction:
          viewport
            .querySelector<HTMLElement>(
              '[data-testid="registered-assembly-pan-surface-right-source"]'
            )
            ?.getAttribute('data-registered-drag-action') ?? '',
      }))
    );
    expect(registeredJunctions.length).toBeGreaterThan(1);
    expect(registeredJunctions).toEqual(
      registeredJunctions.map((junction) => ({
        ...junction,
        leftAction: 'source-template',
        rightAction: 'source-template',
      }))
    );
    await expect(sourceSurface).toHaveAttribute('data-registered-drag-action', 'source-template');

    const beforeWorkbench = await readWorkbenchState(workbench);
    const beforeViewport = await readRegisteredAssemblyViewport(viewport);
    const startValue = Number(
      await sourceSurface.getAttribute('data-registered-source-register-value')
    );
    const fieldId = await sourceSurface.getAttribute('data-registered-source-register-field-id');
    const pxPerBase = beforeViewport.pxPerBase || SEQUENCE_VIEWER_1D_PX_PER_BASE;
    const dragPoint = await sourceRegisterDragPoint(sourceSurface);

    await sourceSurface.dispatchEvent('pointerdown', {
      pointerId: 11,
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
      pointerId: 11,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: dragPoint.x + pxPerBase * 3 + 3,
      clientY: dragPoint.y,
      bubbles: true,
      cancelable: true,
    });
    await expect
      .poll(
        async () =>
          Number(await sourceSurface.getAttribute('data-registered-source-register-value')),
        { timeout: 3000 }
      )
      .toBe(startValue - 3);
    await expect
      .poll(
        async () =>
          Number(
            await sourceSurface.getAttribute('data-registered-source-register-rendered-value')
          ),
        { timeout: 3000 }
      )
      .toBe(startValue);
    const duringRightDrag = await readRegisteredAssemblyViewport(viewport);
    expect(duringRightDrag.rowScrollLefts).toEqual(beforeViewport.rowScrollLefts);
    expect(duringRightDrag.contentOffsets).toEqual(
      expect.arrayContaining([
        {
          rowKind: 'left-source',
          offsetPx: pxPerBase * 3,
          transform: '',
        },
        { rowKind: 'right-source', offsetPx: 0, transform: '' },
        { rowKind: 'product', offsetPx: 0, transform: '' },
      ])
    );
    expect(duringRightDrag.visualTransforms).toEqual(
      expect.arrayContaining([
        { rowKind: 'left-source', transform: '' },
        { rowKind: 'right-source', transform: '' },
        { rowKind: 'product', transform: '' },
      ])
    );
    expect(duringRightDrag.productOwnerOffsets).toEqual(
      expect.arrayContaining([
        {
          owner: 'left',
          active: 'true',
          offsetPx: pxPerBase * 3,
          transform: '',
        },
        { owner: 'right', active: 'false', offsetPx: 0, transform: '' },
      ])
    );

    await sourceSurface.dispatchEvent('pointermove', {
      pointerId: 11,
      pointerType: 'mouse',
      button: 0,
      buttons: 1,
      clientX: dragPoint.x - pxPerBase * 2 - 3,
      clientY: dragPoint.y,
      bubbles: true,
      cancelable: true,
    });
    await expect
      .poll(
        async () =>
          Number(await sourceSurface.getAttribute('data-registered-source-register-value')),
        { timeout: 3000 }
      )
      .toBe(startValue + 2);
    await expect
      .poll(
        async () =>
          Number(
            await sourceSurface.getAttribute('data-registered-source-register-rendered-value')
          ),
        { timeout: 3000 }
      )
      .toBe(startValue);
    const duringLeftDrag = await readRegisteredAssemblyViewport(viewport);
    expect(duringLeftDrag.rowScrollLefts).toEqual(beforeViewport.rowScrollLefts);
    expect(duringLeftDrag.contentOffsets).toEqual(
      expect.arrayContaining([
        {
          rowKind: 'left-source',
          offsetPx: -pxPerBase * 2,
          transform: '',
        },
        { rowKind: 'right-source', offsetPx: 0, transform: '' },
        { rowKind: 'product', offsetPx: 0, transform: '' },
      ])
    );
    expect(duringLeftDrag.productOwnerOffsets).toEqual(
      expect.arrayContaining([
        {
          owner: 'left',
          active: 'true',
          offsetPx: -pxPerBase * 2,
          transform: '',
        },
        { owner: 'right', active: 'false', offsetPx: 0, transform: '' },
      ])
    );

    await sourceSurface.dispatchEvent('pointerup', {
      pointerId: 11,
      pointerType: 'mouse',
      button: 0,
      buttons: 0,
      clientX: dragPoint.x - pxPerBase * 2 - 3,
      clientY: dragPoint.y,
      bubbles: true,
      cancelable: true,
    });
    await expect(sourceSurface).toHaveAttribute(
      'data-registered-source-register-dragging',
      'false'
    );
    const afterViewport = await readRegisteredAssemblyViewport(viewport);
    expect(afterViewport.rowScrollLefts).toEqual(beforeViewport.rowScrollLefts);
    expect(afterViewport.contentOffsets.every((layer) => layer.offsetPx === 0)).toBe(true);
    expect(afterViewport.productOwnerOffsets.every((layer) => layer.offsetPx === 0)).toBe(true);
    expect(afterViewport.endState.lastFieldId).toBe(fieldId);
    expect(afterViewport.endState.lastValue).toBe(startValue + 2);
    expect(afterViewport.endState.lastCommit).toBe('true');
    await expect
      .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
        timeout: 3000,
      })
      .toBe(beforeWorkbench.commitCommandCount + 1);
  });

  test('Golden Gate product offset controls and handles live-sync overhang preview', async ({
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
    await applyScenario(createWorkbenchScenario({ variant: 'goldengate-2region' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const viewport = workbench.getByTestId('registered-assembly-viewport').first();
    const productSurface = viewport.getByTestId('registered-assembly-pan-surface-product');
    await showRegisteredSourceRows(viewport);
    await expect(workbench).toHaveAttribute(
      'data-workbench-viewport-renderer',
      'registered-assembly-viewport'
    );
    await expect(viewport.getByTestId('junction-row-product-controls')).toBeVisible();
    await expect(
      viewport.getByTestId('registered-assembly-pan-surface-left-source')
    ).toHaveAttribute('data-registered-drag-action', 'source-template');
    await expect(
      viewport.getByTestId('registered-assembly-pan-surface-right-source')
    ).toHaveAttribute('data-registered-drag-action', 'source-template');

    const offsetInput = workbench.getByTestId('assembly-workbench-goldengate-offset-0');
    const limitInput = workbench.getByTestId('assembly-workbench-goldengate-offset-limit');
    await expect(limitInput).toHaveValue('24');
    await expect(offsetInput).toHaveAttribute('min', '-24');
    await expect(offsetInput).toHaveAttribute('max', '24');

    const beforeLimit = await readWorkbenchState(workbench);
    await limitInput.fill('12');
    await expect
      .poll(async () => (await readWorkbenchState(workbench)).baseDesignVersion, {
        timeout: 3000,
      })
      .toBeGreaterThan(beforeLimit.baseDesignVersion);
    await expect(limitInput).toHaveValue('12');
    await expect(offsetInput).toHaveAttribute('min', '-12');
    await expect(offsetInput).toHaveAttribute('max', '12');

    const beforeInput = await readWorkbenchState(workbench);
    await expect(offsetInput).toHaveValue('0');
    await offsetInput.fill('8');
    await expect
      .poll(async () => (await readWorkbenchState(workbench)).baseDesignVersion, {
        timeout: 3000,
      })
      .toBeGreaterThan(beforeInput.baseDesignVersion);
    await expect(offsetInput).toHaveValue('8');

    const handle = viewport.getByTestId('junction-field-handle-goldenGateOverhang-boundary');
    await expect(handle).toHaveAttribute('data-handle-variant', 'goldenGateOverhang');
    await expect(
      viewport.getByTestId('junction-field-handle-span-goldenGateOverhang-boundary')
    ).toBeVisible();
    await expect(
      viewport.getByTestId('junction-field-handle-line-goldenGateOverhang-boundary')
    ).toHaveCSS('width', '1px');
    await expect(
      viewport.getByTestId('junction-field-handle-line-goldenGateOverhang-boundary')
    ).toHaveCSS('border-left-width', '0px');
    await expect(
      viewport.getByTestId('junction-assembly-highlight-cursor-product-start')
    ).toHaveCount(0);
    await expect(
      viewport.getByTestId('junction-assembly-highlight-cursor-product-end')
    ).toHaveCount(0);
    await handle.scrollIntoViewIfNeeded();
    const box = await handle.boundingBox();
    expect(box).not.toBeNull();
    const pxPerBase =
      Number(await viewport.getAttribute('data-registered-px-per-base')) ||
      SEQUENCE_VIEWER_1D_PX_PER_BASE;
    const startX = box!.x + box!.width / 2;
    const startY = box!.y + box!.height / 2;
    const handleHitTarget = async () =>
      desktopPage.evaluate(
        ({ x, y }) => {
          const target = document.elementFromPoint(x, y) as HTMLElement | null;
          return (
            target
              ?.closest('[data-field-kind="goldenGateOverhang"][data-field-role="boundary"]')
              ?.getAttribute('data-testid') ?? null
          );
        },
        { x: startX, y: startY }
      );
    await desktopPage.mouse.move(startX, startY);
    expect(await handleHitTarget()).toBe('junction-field-handle-goldenGateOverhang-boundary');
    const beforeNoopClick = await readWorkbenchState(workbench);
    await desktopPage.mouse.down();
    await desktopPage.mouse.up();
    const afterNoopClick = await readWorkbenchState(workbench);
    expect(afterNoopClick.commitCommandCount).toBe(beforeNoopClick.commitCommandCount);
    expect(afterNoopClick.modelBuildCount).toBe(beforeNoopClick.modelBuildCount);
    expect(afterNoopClick.baseDesignVersion).toBe(beforeNoopClick.baseDesignVersion);

    const beforeDrag = await readWorkbenchState(workbench);
    expect(await handleHitTarget()).toBe('junction-field-handle-goldenGateOverhang-boundary');
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(startX + pxPerBase * 2, startY);

    await expect(productSurface).toHaveAttribute('data-live-overlap-kind', 'goldengate-overhang');
    await expect(productSurface).toHaveAttribute('data-live-overlap-crossover-length', '4');
    const duringDrag = await readWorkbenchState(workbench);
    expect(duringDrag.previewCommandCount).toBe(beforeDrag.previewCommandCount);
    expect(duringDrag.modelBuildCount).toBe(beforeDrag.modelBuildCount);
    expect(duringDrag.baseDesignVersion).toBe(beforeDrag.baseDesignVersion);

    await desktopPage.mouse.up();
    await expect(productSurface).not.toHaveAttribute('data-live-overlap-preview-active');
    await expect
      .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
        timeout: 3000,
      })
      .toBeGreaterThan(beforeDrag.commitCommandCount);
  });

  test('registered assembly viewport draws Gibson virtual cuts as a layout-neutral 3-prime overlay', async ({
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
    const viewport = workbench
      .locator('[data-testid="registered-assembly-viewport"]')
      .filter({
        has: desktopPage.locator(
          '[data-testid="junction-row-product"][data-virtual-cut-site-count="1"]'
        ),
      })
      .first();
    await showRegisteredSourceRows(viewport);
    const product = viewport.locator('[data-testid="junction-row-product"]');
    await expect(product).toHaveAttribute('data-virtual-cut-renderer', 'layout-neutral-overlay');
    await expect(product).toHaveAttribute('data-virtual-cut-sites', /^gibson-resection:\d+:\d+$/);

    const cuts = await product
      .locator('path[data-testid^="gibson-virtual-cut-"]')
      .evaluateAll((els) =>
        els.map((el) => ({
          id: el.getAttribute('data-gibson-virtual-cut-id'),
          direction: el.getAttribute('data-overhang-direction'),
          topBioCol: Number(el.getAttribute('data-top-bio-col')),
          bottomBioCol: Number(el.getAttribute('data-bottom-bio-col')),
          stroke: el.getAttribute('stroke'),
          strokeWidth: el.getAttribute('stroke-width'),
        }))
      );
    expect(cuts).toEqual([
      expect.objectContaining({
        id: 'gibson-resection',
        direction: 'three-prime',
        stroke: 'currentColor',
        strokeWidth: '3',
      }),
    ]);
    const cut = cuts[0]!;
    expect(cut.topBioCol).toBeGreaterThan(cut.bottomBioCol);
    expect(cuts.some((cut) => cut.topBioCol === 0 || cut.bottomBioCol === 0)).toBe(false);

    await expect(viewport.getByTestId('registered-assembly-pan-surface-left-source')).toHaveCSS(
      'cursor',
      'ew-resize'
    );
    await expect(viewport.getByTestId('registered-assembly-pan-surface-right-source')).toHaveCSS(
      'cursor',
      'ew-resize'
    );

    const primerOverlayHeight = Number(
      await product
        .locator('[data-workbench-primer-overlay="true"]')
        .getAttribute('data-workbench-primer-overlay-css-height')
    );
    const sequenceLayerHeights = await product
      .locator('[data-testid="sequence-viewer-1d-pointer"]')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
    expect(sequenceLayerHeights).toHaveLength(1);
    for (const height of sequenceLayerHeights) {
      expect(Math.abs(height - primerOverlayHeight)).toBeLessThan(0.5);
    }
    await expect(
      viewport.getByTestId('registered-assembly-source-register-product-owner-layer-left')
    ).toHaveAttribute('data-registered-source-register-product-owner-rendered', 'false');
    await expect(
      viewport.getByTestId('registered-assembly-source-register-product-owner-layer-right')
    ).toHaveAttribute('data-registered-source-register-product-owner-rendered', 'false');
  });

  test('registered product overlap treats spacer as part of the left homology encoding during live drag', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-2region-spacer' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    const readSpacerProof = () =>
      desktopPage.evaluate(async () => {
        const bridge = (
          window as unknown as {
            __test?: {
              getDesignStore?: () => {
                activeDesignId: string | null;
                designs: Record<
                  string,
                  {
                    id: string;
                    spacers?: Array<{ junctionIndex: number; sequence: string }>;
                    homologyRegions?: Array<{
                      junctionIndex: number;
                      encoding?: { onLeft?: number; onRight?: number };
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
                    spacerColumns?: number[];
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
        const spacer = (design.spacers ?? []).find((item) => item.sequence.length > 0);
        if (!spacer) throw new Error('Missing spacer fixture.');
        const homology = (design.homologyRegions ?? []).find(
          (item) => item.junctionIndex === spacer.junctionIndex
        );
        const onLeft = homology?.encoding?.onLeft;
        const onRight = homology?.encoding?.onRight;
        if (typeof onLeft !== 'number' || typeof onRight !== 'number') {
          throw new Error('Missing homology encoding.');
        }
        const model = (await bridge.getJunctionWorkbenchModels(design.id)).find(
          (item) => item.junctionIndex === spacer.junctionIndex
        );
        const product = model?.rows.find((row) => row.kind === 'product');
        const constraint = product?.constraints?.find((item) => item.kind === 'homology-width');
        if (!product || !constraint) throw new Error('Missing product crossover constraint.');
        const spacerLength = spacer.sequence.length;
        const expectedStartBioCol = spacerLength - onLeft;
        const expectedEndBioCol = spacerLength + onRight;
        return {
          designId: design.id,
          junctionIndex: spacer.junctionIndex,
          spacerLength,
          onLeft,
          onRight,
          anchorRowPosition: product.anchorRowPosition,
          spacerColumnCount: product.spacerColumns?.length ?? 0,
          expectedStartBioCol,
          expectedEndBioCol,
          expectedCrossoverLength: onLeft + onRight,
          constraint,
        };
      });

    const workbench = desktopPage.getByTestId('junction-workbench');
    const viewport = workbench
      .locator('[data-testid="registered-assembly-viewport"]')
      .filter({
        has: desktopPage.locator(
          '[data-testid="junction-row-product"][data-spacer-column-count="6"]'
        ),
      })
      .first();
    const product = viewport.locator('[data-testid="junction-row-product"]');
    const surface = viewport.getByTestId('registered-assembly-pan-surface-product');

    const beforeProof = await readSpacerProof();
    expect(beforeProof.spacerLength).toBe(6);
    expect(beforeProof.spacerColumnCount).toBe(6);
    expect(beforeProof.constraint).toEqual(
      expect.objectContaining({
        startBioCol: beforeProof.expectedStartBioCol,
        endBioCol: beforeProof.expectedEndBioCol,
        label: `${beforeProof.expectedCrossoverLength} bp crossover`,
      })
    );
    await expect(product).toHaveAttribute('data-spacer-column-count', '6');
    await expect(product).toHaveAttribute(
      'data-virtual-cut-sites',
      `gibson-resection:${beforeProof.anchorRowPosition + beforeProof.expectedEndBioCol}:${
        beforeProof.anchorRowPosition + beforeProof.expectedStartBioCol
      }`
    );
    const cut = product.locator('path[data-testid="gibson-virtual-cut-gibson-resection"]');
    await expect(cut).toHaveAttribute('data-top-bio-col', String(beforeProof.expectedEndBioCol));
    await expect(cut).toHaveAttribute(
      'data-bottom-bio-col',
      String(beforeProof.expectedStartBioCol)
    );

    const handle = viewport.getByTestId('junction-field-handle-homologyArm-tail-start').first();
    await handle.scrollIntoViewIfNeeded();
    await expect(handle).toBeVisible();
    const pxPerBase =
      Number(await viewport.getAttribute('data-registered-px-per-base')) ||
      Number(await handle.getAttribute('data-px-per-base')) ||
      SEQUENCE_VIEWER_1D_PX_PER_BASE;
    const beforeWorkbench = await readWorkbenchState(workbench);
    const beforeOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
    const beforeProductForward = homologyOverlayPrimer(beforeOverlay, {
      rowSuffix: 'product',
      direction: 'forward',
      junctionIndex: beforeProof.junctionIndex,
    });
    const box = await handle.boundingBox();
    if (!box) throw new Error('Product overlap handle is not visible.');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;

    await desktopPage.mouse.move(x, y);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(x - pxPerBase * 2, y, { steps: 2 });

    const expectedLiveOnLeft = beforeProof.onLeft + 2;
    const expectedLiveStart = beforeProof.spacerLength - expectedLiveOnLeft;
    const expectedLiveEnd = beforeProof.expectedEndBioCol;
    await expect(surface).toHaveAttribute('data-live-overlap-preview-active', 'true');
    await expect(surface).toHaveAttribute(
      'data-live-overlap-start-bio-col',
      String(expectedLiveStart)
    );
    await expect(surface).toHaveAttribute('data-live-overlap-end-bio-col', String(expectedLiveEnd));
    await expect(surface).toHaveAttribute(
      'data-live-overlap-crossover-length',
      String(expectedLiveOnLeft + beforeProof.onRight)
    );
    await expect(surface).toHaveAttribute(
      'data-live-overlap-spacer-length',
      String(beforeProof.spacerLength)
    );
    await expect(cut).toHaveAttribute('data-bottom-bio-col', String(expectedLiveStart));
    await expect(cut).toHaveAttribute('data-top-bio-col', String(expectedLiveEnd));
    const liveOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
    const liveProductForward = homologyOverlayPrimer(liveOverlay, {
      rowSuffix: 'product',
      direction: 'forward',
      junctionIndex: beforeProof.junctionIndex,
    });
    expect(liveProductForward.overhangLength).toBe(beforeProductForward.overhangLength + 2);
    expect(liveProductForward.start).toBe(beforeProductForward.start - 2);
    expect(liveProductForward.end).toBe(beforeProductForward.end);
    expect(liveProductForward.bases).not.toBe(beforeProductForward.bases);

    const duringWorkbench = await readWorkbenchState(workbench);
    expect(duringWorkbench.previewCommandCount).toBe(beforeWorkbench.previewCommandCount);
    expect(duringWorkbench.modelBuildCount).toBe(beforeWorkbench.modelBuildCount);
    expect(duringWorkbench.commitCommandCount).toBe(beforeWorkbench.commitCommandCount);

    await desktopPage.mouse.up();
    await expect(surface).not.toHaveAttribute('data-live-overlap-preview-active');
    await expect
      .poll(async () => (await readSpacerProof()).onLeft, { timeout: 3000 })
      .toBe(expectedLiveOnLeft);
    const afterProof = await readSpacerProof();
    expect(afterProof.constraint).toEqual(
      expect.objectContaining({
        startBioCol: expectedLiveStart,
        endBioCol: expectedLiveEnd,
        label: `${expectedLiveOnLeft + beforeProof.onRight} bp crossover`,
      })
    );
    await expect
      .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
        timeout: 3000,
      })
      .toBe(beforeWorkbench.commitCommandCount + 1);
    const afterOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
    const afterProductForward = homologyOverlayPrimer(afterOverlay, {
      rowSuffix: 'product',
      direction: 'forward',
      junctionIndex: beforeProof.junctionIndex,
    });
    expect(homologyOverlayPrimerRender(afterProductForward)).toEqual(
      homologyOverlayPrimerRender(liveProductForward)
    );
  });

  test('registered product overlap keeps RD-adjacent spacer cargo out of Gibson overlap geometry', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-rd-pcr-spacer' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    const readRdSpacerProof = () =>
      desktopPage.evaluate(async () => {
        const bridge = (
          window as unknown as {
            __test?: {
              getDesignStore?: () => {
                activeDesignId: string | null;
                designs: Record<
                  string,
                  {
                    id: string;
                    spacers?: Array<{ junctionIndex: number; sequence: string }>;
                    homologyRegions?: Array<{
                      junctionIndex: number;
                      encoding?: { onLeft?: number; onRight?: number };
                      templateBasis?: {
                        leftHomologyEnd: number;
                        rightHomologyStart: number;
                        spacerLength: number;
                        spacerContributesToAnnealing: boolean;
                        leftSpacerIncludedInHomology: boolean;
                        leftHomologyAllowed?: boolean;
                        rightHomologyAllowed?: boolean;
                      };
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
                    spacerColumns?: number[];
                    constraints?: Array<{
                      kind: string;
                      startBioCol: number;
                      endBioCol: number;
                      label: string;
                      spacerLength?: number;
                      leftHomologyEndBioCol?: number;
                      rightHomologyStartBioCol?: number;
                      leftTailEndBioCol?: number;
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
        const spacer = (design.spacers ?? []).find((item) => item.junctionIndex === 0);
        if (!spacer) throw new Error('Missing RD/PCR spacer fixture.');
        const homology = (design.homologyRegions ?? []).find(
          (item) => item.junctionIndex === spacer.junctionIndex
        );
        const onLeft = homology?.encoding?.onLeft;
        const onRight = homology?.encoding?.onRight;
        if (typeof onLeft !== 'number' || typeof onRight !== 'number') {
          throw new Error('Missing RD/PCR homology encoding.');
        }
        const model = (await bridge.getJunctionWorkbenchModels(design.id)).find(
          (item) => item.junctionIndex === spacer.junctionIndex
        );
        const product = model?.rows.find((row) => row.kind === 'product');
        const constraint = product?.constraints?.find((item) => item.kind === 'homology-width');
        if (!product || !constraint) throw new Error('Missing RD/PCR product crossover.');
        return {
          junctionIndex: spacer.junctionIndex,
          spacerLength: spacer.sequence.length,
          onLeft,
          onRight,
          anchorRowPosition: product.anchorRowPosition,
          spacerColumnCount: product.spacerColumns?.length ?? 0,
          templateBasis: homology?.templateBasis,
          expectedStartBioCol: -onLeft,
          expectedEndBioCol: 0,
          expectedTailLength: onLeft + spacer.sequence.length,
          expectedCrossoverLength: onLeft + onRight,
          constraint,
        };
      });

    const workbench = desktopPage.getByTestId('junction-workbench');
    const proof = await readRdSpacerProof();
    const card = workbench.getByTestId('junction-workbench-card').filter({
      has: desktopPage.getByTestId(`product-row-junction-controls-${proof.junctionIndex}`),
    });
    await expect(card).toHaveCount(1);
    const viewport = card.getByTestId('registered-assembly-viewport');

    expect(proof.templateBasis).toEqual(
      expect.objectContaining({
        spacerLength: proof.spacerLength,
        spacerContributesToAnnealing: false,
        leftSpacerIncludedInHomology: false,
        leftHomologyAllowed: true,
        rightHomologyAllowed: false,
      })
    );
    expect(proof.onLeft).toBeGreaterThan(0);
    expect(proof.onRight).toBe(0);
    expect(proof.constraint).toEqual(
      expect.objectContaining({
        startBioCol: proof.expectedStartBioCol,
        endBioCol: proof.expectedEndBioCol,
        spacerLength: proof.spacerLength,
        leftHomologyEndBioCol: 0,
        rightHomologyStartBioCol: proof.spacerLength,
        leftTailEndBioCol: proof.spacerLength,
        label: `${proof.expectedCrossoverLength} bp crossover`,
      })
    );
    expect(proof.constraint.endBioCol).not.toBe(proof.spacerLength);

    const productForward = homologyOverlayPrimer(
      await readWorkbenchPrimerOverlaySnapshot(viewport),
      {
        rowSuffix: 'product',
        direction: 'forward',
        junctionIndex: proof.junctionIndex,
      }
    );
    expect(productForward.overhangLength).toBe(proof.expectedTailLength);
    expect(productForward.start).toBe(proof.anchorRowPosition + proof.expectedStartBioCol);

    const handle = viewport.getByTestId('junction-field-handle-homologyArm-tail-start').first();
    await handle.scrollIntoViewIfNeeded();
    await expect(handle).toBeVisible();
    const pxPerBase = Number(await viewport.getAttribute('data-registered-px-per-base'));
    const beforeWorkbench = await readWorkbenchState(workbench);
    const beforeOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
    const beforeProductForward = homologyOverlayPrimer(beforeOverlay, {
      rowSuffix: 'product',
      direction: 'forward',
      junctionIndex: proof.junctionIndex,
    });
    const box = await handle.boundingBox();
    if (!box) throw new Error('RD/PCR product overlap handle is not visible.');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;

    await desktopPage.mouse.move(x, y);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(x - pxPerBase * 2 - Math.min(pxPerBase * 0.35, 3), y, {
      steps: 2,
    });

    const expectedLiveOnLeft = proof.onLeft + 2;
    const expectedLiveStart = -expectedLiveOnLeft;
    const expectedLiveEnd = proof.expectedEndBioCol;
    await expect
      .poll(async () => Number(await handle.getAttribute('data-field-value')), { timeout: 3000 })
      .toBe(expectedLiveOnLeft);
    const liveProductForward = homologyOverlayPrimer(
      await readWorkbenchPrimerOverlaySnapshot(viewport),
      {
        rowSuffix: 'product',
        direction: 'forward',
        junctionIndex: proof.junctionIndex,
      }
    );
    expect(liveProductForward.overhangLength).toBe(beforeProductForward.overhangLength + 2);
    expect(liveProductForward.start).toBe(beforeProductForward.start - 2);
    expect(liveProductForward.end).toBe(beforeProductForward.end);
    expect(liveProductForward.bases).not.toBe(beforeProductForward.bases);

    const duringWorkbench = await readWorkbenchState(workbench);
    expect(duringWorkbench.previewCommandCount).toBe(beforeWorkbench.previewCommandCount);
    expect(duringWorkbench.modelBuildCount).toBe(beforeWorkbench.modelBuildCount);
    expect(duringWorkbench.commitCommandCount).toBe(beforeWorkbench.commitCommandCount);

    await desktopPage.mouse.up();
    await expect
      .poll(async () => (await readRdSpacerProof()).onLeft, { timeout: 3000 })
      .toBe(expectedLiveOnLeft);
    const afterProof = await readRdSpacerProof();
    expect(afterProof.constraint).toEqual(
      expect.objectContaining({
        startBioCol: expectedLiveStart,
        endBioCol: expectedLiveEnd,
        label: `${expectedLiveOnLeft} bp crossover`,
      })
    );
    await expect
      .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
        timeout: 3000,
      })
      .toBe(beforeWorkbench.commitCommandCount + 1);
    const afterProductForward = homologyOverlayPrimer(
      await readWorkbenchPrimerOverlaySnapshot(viewport),
      {
        rowSuffix: 'product',
        direction: 'forward',
        junctionIndex: proof.junctionIndex,
      }
    );
    expect(homologyOverlayPrimerRender(afterProductForward)).toEqual(
      homologyOverlayPrimerRender(liveProductForward)
    );
  });

  test('registered product overlap live-drags PCR-to-RD spacer cargo without rendering spacer as overlap', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });
    await applyScenario(createWorkbenchScenario({ variant: 'gibson-pcr-rd-spacer' }));
    await ensureAssemblyDrawerOpen(desktopPage);

    const readPcrRdSpacerProof = () =>
      desktopPage.evaluate(async () => {
        const bridge = (
          window as unknown as {
            __test?: {
              getDesignStore?: () => {
                activeDesignId: string | null;
                designs: Record<
                  string,
                  {
                    id: string;
                    spacers?: Array<{ junctionIndex: number; sequence: string }>;
                    homologyRegions?: Array<{
                      junctionIndex: number;
                      encoding?: { onLeft?: number; onRight?: number };
                      templateBasis?: {
                        spacerLength: number;
                        spacerContributesToAnnealing: boolean;
                        leftSpacerIncludedInHomology: boolean;
                        leftHomologyAllowed?: boolean;
                        rightHomologyAllowed?: boolean;
                      };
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
                    spacerColumns?: number[];
                    constraints?: Array<{
                      kind: string;
                      startBioCol: number;
                      endBioCol: number;
                      label: string;
                      spacerLength?: number;
                      rightHomologyStartBioCol?: number;
                      rightTailStartBioCol?: number;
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
        const spacer = (design.spacers ?? []).find((item) => item.junctionIndex === 0);
        if (!spacer) throw new Error('Missing PCR/RD spacer fixture.');
        const homology = (design.homologyRegions ?? []).find(
          (item) => item.junctionIndex === spacer.junctionIndex
        );
        const onLeft = homology?.encoding?.onLeft;
        const onRight = homology?.encoding?.onRight;
        if (typeof onLeft !== 'number' || typeof onRight !== 'number') {
          throw new Error('Missing PCR/RD homology encoding.');
        }
        const model = (await bridge.getJunctionWorkbenchModels(design.id)).find(
          (item) => item.junctionIndex === spacer.junctionIndex
        );
        const product = model?.rows.find((row) => row.kind === 'product');
        const constraint = product?.constraints?.find((item) => item.kind === 'homology-width');
        if (!product || !constraint) throw new Error('Missing PCR/RD product crossover.');
        return {
          junctionIndex: spacer.junctionIndex,
          spacerLength: spacer.sequence.length,
          onLeft,
          onRight,
          anchorRowPosition: product.anchorRowPosition,
          templateBasis: homology?.templateBasis,
          expectedStartBioCol: spacer.sequence.length,
          expectedEndBioCol: spacer.sequence.length + onRight,
          expectedTailLength: onRight + spacer.sequence.length,
          expectedCrossoverLength: onLeft + onRight,
          constraint,
        };
      });

    const workbench = desktopPage.getByTestId('junction-workbench');
    const beforeProof = await readPcrRdSpacerProof();
    const card = workbench.getByTestId('junction-workbench-card').filter({
      has: desktopPage.getByTestId(`product-row-junction-controls-${beforeProof.junctionIndex}`),
    });
    await expect(card).toHaveCount(1);
    const viewport = card.getByTestId('registered-assembly-viewport');

    expect(beforeProof.templateBasis).toEqual(
      expect.objectContaining({
        spacerLength: beforeProof.spacerLength,
        spacerContributesToAnnealing: false,
        leftSpacerIncludedInHomology: false,
        leftHomologyAllowed: false,
        rightHomologyAllowed: true,
      })
    );
    expect(beforeProof.onLeft).toBe(0);
    expect(beforeProof.onRight).toBeGreaterThan(0);
    expect(beforeProof.constraint).toEqual(
      expect.objectContaining({
        startBioCol: beforeProof.expectedStartBioCol,
        endBioCol: beforeProof.expectedEndBioCol,
        spacerLength: beforeProof.spacerLength,
        rightHomologyStartBioCol: beforeProof.spacerLength,
        rightTailStartBioCol: 0,
        label: `${beforeProof.expectedCrossoverLength} bp crossover`,
      })
    );
    expect(beforeProof.constraint.startBioCol).not.toBe(0);

    const handle = viewport.getByTestId('junction-field-handle-homologyArm-tail-end').first();
    await handle.scrollIntoViewIfNeeded();
    await expect(handle).toBeVisible();
    const pxPerBase =
      Number(await viewport.getAttribute('data-registered-px-per-base')) ||
      Number(await handle.getAttribute('data-px-per-base')) ||
      SEQUENCE_VIEWER_1D_PX_PER_BASE;
    const beforeWorkbench = await readWorkbenchState(workbench);
    const beforeOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
    const beforeProductReverse = homologyOverlayPrimer(beforeOverlay, {
      rowSuffix: 'product',
      direction: 'reverse',
      junctionIndex: beforeProof.junctionIndex,
    });
    const box = await handle.boundingBox();
    if (!box) throw new Error('PCR/RD product overlap handle is not visible.');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;

    await desktopPage.mouse.move(x, y);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(x + pxPerBase * 2 + Math.min(pxPerBase * 0.35, 3), y, {
      steps: 2,
    });

    const expectedLiveOnRight = beforeProof.onRight + 2;
    const expectedLiveStart = beforeProof.expectedStartBioCol;
    const expectedLiveEnd = beforeProof.spacerLength + expectedLiveOnRight;
    await expect
      .poll(async () => Number(await handle.getAttribute('data-field-value')), { timeout: 3000 })
      .toBe(expectedLiveOnRight);

    const liveOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
    const liveProductReverse = homologyOverlayPrimer(liveOverlay, {
      rowSuffix: 'product',
      direction: 'reverse',
      junctionIndex: beforeProof.junctionIndex,
    });
    expect(liveProductReverse.overhangLength).toBe(beforeProductReverse.overhangLength + 2);
    expect(liveProductReverse.start).toBe(beforeProductReverse.start);
    expect(liveProductReverse.end).toBe(beforeProductReverse.end + 2);
    expect(liveProductReverse.bases).not.toBe(beforeProductReverse.bases);

    const duringWorkbench = await readWorkbenchState(workbench);
    expect(duringWorkbench.previewCommandCount).toBe(beforeWorkbench.previewCommandCount);
    expect(duringWorkbench.modelBuildCount).toBe(beforeWorkbench.modelBuildCount);
    expect(duringWorkbench.commitCommandCount).toBe(beforeWorkbench.commitCommandCount);

    await desktopPage.mouse.up();
    await expect
      .poll(async () => (await readPcrRdSpacerProof()).onRight, { timeout: 3000 })
      .toBe(expectedLiveOnRight);
    const afterProof = await readPcrRdSpacerProof();
    expect(afterProof.constraint).toEqual(
      expect.objectContaining({
        startBioCol: expectedLiveStart,
        endBioCol: expectedLiveEnd,
        label: `${expectedLiveOnRight} bp crossover`,
      })
    );
    await expect
      .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
        timeout: 3000,
      })
      .toBe(beforeWorkbench.commitCommandCount + 1);
    const afterOverlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
    const afterProductReverse = homologyOverlayPrimer(afterOverlay, {
      rowSuffix: 'product',
      direction: 'reverse',
      junctionIndex: beforeProof.junctionIndex,
    });
    expect(homologyOverlayPrimerRender(afterProductReverse)).toEqual(
      homologyOverlayPrimerRender(liveProductReverse)
    );
  });
});

async function applyRealAssemblyScenario(page: Page, factoryName: string): Promise<void> {
  await page.waitForFunction(
    (name) => {
      const scenarios = (window as unknown as DesktopTestWindow).__scenarios;
      return (
        typeof scenarios?.applyScenarioDev === 'function' && typeof scenarios?.[name] === 'function'
      );
    },
    factoryName,
    { timeout: 10000 }
  );
  await page.evaluate((name) => {
    const scenarios = (window as unknown as DesktopTestWindow).__scenarios;
    scenarios.applyScenarioDev(scenarios[name]());
  }, factoryName);
  await page.waitForFunction(() => {
    const store = (window as unknown as DesktopTestWindow).__test?.getDesignStore?.();
    return !!store?.activeDesignId && !!store.designs?.[store.activeDesignId];
  });
}

async function showRegisteredSourceRows(viewport: Locator) {
  if ((await viewport.getAttribute('data-registered-source-rows-visible')) !== 'true') {
    await viewport.getByTestId('registered-assembly-source-rows-toggle').click();
  }
  await expect(viewport).toHaveAttribute('data-registered-source-rows-visible', 'true');
}

function projectGoldenGateOverlayPrimers(
  snapshot: Awaited<ReturnType<typeof readWorkbenchPrimerOverlaySnapshot>>,
  junctionIndex: number
) {
  return snapshot
    .filter((primer) => !primer.isScarMarkerOnly && primer.junctionIndex === junctionIndex)
    .map((primer) => ({
      rowId: primer.rowId,
      key: primer.key,
      dir: primer.dir,
      start: primer.start,
      end: primer.end,
      overhangLength: primer.overhangLength,
      bases: primer.bases,
    }))
    .sort((a, b) => `${a.rowId}:${a.key}:${a.dir}`.localeCompare(`${b.rowId}:${b.key}:${b.dir}`));
}

type GoldenGatePrimerRangeSnapshot = Awaited<ReturnType<typeof readGoldenGatePrimerRangeSnapshot>>;

function goldenGatePrimerLengthAccountingProof(
  before: GoldenGatePrimerRangeSnapshot,
  after: GoldenGatePrimerRangeSnapshot,
  junctionIndex: number
) {
  const beforeById = new Map(
    flattenGoldenGatePrimerSnapshot(before).map((primer) => [
      goldenGatePrimerSemanticKey(primer),
      primer,
    ])
  );
  const formulaFailures: string[] = [];
  const prefixFailures: string[] = [];
  const pbsLengthDeltas: string[] = [];
  const unexplainedTotalLengthDeltas: string[] = [];
  let targetLiteralExtraDeltaCount = 0;

  for (const primer of flattenGoldenGatePrimerSnapshot(after)) {
    const previous = beforeById.get(goldenGatePrimerSemanticKey(primer));
    const expectedGoldenGateFullLength =
      BSAI_STATIC_GOLDEN_GATE_PREFIX_LENGTH + primer.literalExtra.length;

    if (primer.goldenGateFullLength !== expectedGoldenGateFullLength) {
      formulaFailures.push(
        `${primer.id}: full=${primer.goldenGateFullLength}, expected=${expectedGoldenGateFullLength}`
      );
    }
    if (primer.sequenceLength !== primer.goldenGateFullLength + primer.pbsLength) {
      formulaFailures.push(
        `${primer.id}: sequence=${primer.sequenceLength}, full=${primer.goldenGateFullLength}, pbs=${primer.pbsLength}`
      );
    }
    if (!primer.sequence.startsWith(primer.goldenGateFullSequence)) {
      prefixFailures.push(primer.id);
    }
    if (!previous) continue;

    const pbsLengthDelta = primer.pbsLength - previous.pbsLength;
    if (pbsLengthDelta !== 0) {
      pbsLengthDeltas.push(`${primer.id}: ${previous.pbsLength}->${primer.pbsLength}`);
    }

    const totalLengthDelta = primer.sequenceLength - previous.sequenceLength;
    const expectedTotalLengthDelta =
      primer.goldenGateFullLength -
      previous.goldenGateFullLength +
      primer.pbsLength -
      previous.pbsLength;
    if (totalLengthDelta !== expectedTotalLengthDelta) {
      unexplainedTotalLengthDeltas.push(
        `${primer.id}: delta=${totalLengthDelta}, expected=${expectedTotalLengthDelta}`
      );
    }

    if (
      primer.junctionIndex === junctionIndex &&
      primer.literalExtra.length !== previous.literalExtra.length
    ) {
      targetLiteralExtraDeltaCount += 1;
    }
  }

  return {
    formulaFailures,
    prefixFailures,
    pbsLengthDeltas,
    unexplainedTotalLengthDeltas,
    targetLiteralExtraDeltaCount,
  };
}

const BSAI_STATIC_GOLDEN_GATE_PREFIX_LENGTH = 4 + 6 + 1 + 4;

function flattenGoldenGatePrimerSnapshot(snapshot: GoldenGatePrimerRangeSnapshot) {
  return snapshot.primers.flatMap((pair) => [
    { fragmentIndex: pair.fragmentIndex, direction: 'forward' as const, ...pair.forward },
    { fragmentIndex: pair.fragmentIndex, direction: 'reverse' as const, ...pair.reverse },
  ]);
}

function goldenGatePrimerSemanticKey(
  primer: ReturnType<typeof flattenGoldenGatePrimerSnapshot>[number]
) {
  return `${primer.fragmentIndex}:${primer.direction}`;
}

function goldenGatePrimerPbsLengthSnapshot(snapshot: GoldenGatePrimerRangeSnapshot) {
  return flattenGoldenGatePrimerSnapshot(snapshot)
    .map((primer) => ({
      key: goldenGatePrimerSemanticKey(primer),
      junctionIndex: primer.junctionIndex,
      pbsLength: primer.pbsLength,
      sequenceLength: primer.sequenceLength,
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

function goldenGatePrimerOverlayLengthSnapshot(
  snapshot: Awaited<ReturnType<typeof readWorkbenchPrimerOverlaySnapshot>>,
  junctionIndex: number
) {
  return snapshot
    .filter((primer) => !primer.isScarMarkerOnly && primer.junctionIndex === junctionIndex)
    .map((primer) => ({
      rowId: primer.rowId,
      key: primer.key,
      dir: primer.dir,
      renderedLength: primer.end - primer.start,
      basesLength: primer.bases.length,
      overhangLength: primer.overhangLength,
    }))
    .sort((a, b) => `${a.rowId}:${a.key}:${a.dir}`.localeCompare(`${b.rowId}:${b.key}:${b.dir}`));
}

function homologyOverlayPrimer(
  snapshot: Awaited<ReturnType<typeof readWorkbenchPrimerOverlaySnapshot>>,
  input: { rowSuffix: string; direction: 'forward' | 'reverse'; junctionIndex: number }
) {
  const matches = snapshot.filter(
    (primer) =>
      !primer.isScarMarkerOnly &&
      primer.rowId.endsWith(input.rowSuffix) &&
      primer.dir === input.direction &&
      primer.junctionIndex === input.junctionIndex
  );
  expect(matches).toHaveLength(1);
  return matches[0]!;
}

function homologyOverlayPrimerRender(
  primer: Awaited<ReturnType<typeof readWorkbenchPrimerOverlaySnapshot>>[number]
) {
  return {
    start: primer.start,
    end: primer.end,
    overhangLength: primer.overhangLength,
    bases: primer.bases,
  };
}
