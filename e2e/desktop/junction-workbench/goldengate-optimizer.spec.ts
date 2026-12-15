import { test, expect } from '../scenario-fixtures';
import type { Locator, Page } from '../base-fixtures';
import { ensureAssemblyDrawerOpen } from '../helpers/assembly-drawer';
import { planGoldenGateAutoOptimization } from '../../../apps/desktop/src/features/junction-workbench/AssemblyWorkbenchAutoOptimizer';
import { buildAssemblyOptimizationInput } from '../../../apps/desktop/src/features/assembly/assembly-optimization-input';
import type { SequenceDesign } from '../../../apps/desktop/src/features/design/types';
import { createWorkbenchScenario, DESIGN_ID, SEQUENCE_VIEWER_1D_PX_PER_BASE } from './fixtures';
import { readWorkbenchState, sourceRegisterDragPoint } from './probes';
import { JUNCTION_WORKBENCH_HORIZONTAL_PADDING } from '../../../apps/desktop/src/features/junction-workbench/coord-mapping';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

async function revealGoldenGateOptimizer(
  page: Page,
  { afterInputChange = false }: { afterInputChange?: boolean } = {}
): Promise<Locator> {
  const optimizer = page.getByTestId('assembly-workbench-goldengate-optimizer');

  if (!afterInputChange && (await optimizer.isVisible().catch(() => false))) return optimizer;

  const runButton = page.getByTestId('assembly-workbench-goldengate-optimizer-run');
  await expect(runButton).toBeVisible();
  await runButton.click();
  await expect(optimizer).toBeVisible();
  return optimizer;
}

test.describe('Golden Gate optimizer table', () => {
  test('arrowing candidates previews real junction controls before Enter commits', async ({
    desktopPage,
    applyScenario,
  }) => {
    const relevantConsoleErrors: string[] = [];
    desktopPage.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (/Golden Gate|goldengate|junction|optimizer|TypeError|ReferenceError/i.test(text)) {
        relevantConsoleErrors.push(text);
      }
    });

    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });

    const scenario = createWorkbenchScenario({ variant: 'goldengate-2region' });
    const design = scenario.designs?.designs[DESIGN_ID];
    if (!design) throw new Error('Golden Gate optimizer fixture did not create a design.');
    const plan = planGoldenGateAutoOptimization(buildAssemblyOptimizationInput(design), {
      topCombinationCount: 8,
    });
    if (plan.status !== 'planned') throw new Error('Golden Gate optimizer fixture is not planned.');
    expect(plan.topCombinations.length).toBeGreaterThan(1);

    const currentOverhangs = (design.goldenGateJunctions ?? []).map(
      (junction) => junction.overhang
    );
    const selected = plan.topCombinations[1];
    expect(plan.topCombinations[0].choices.map((choice) => choice.overhang)).toEqual(
      currentOverhangs
    );
    expect(plan.topCombinations[0].changedCount).toBe(0);
    expect(selected.choices.map((choice) => choice.overhang)).not.toEqual(currentOverhangs);

    await applyScenario(scenario);
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const optimizer = await revealGoldenGateOptimizer(desktopPage);
    await expect(workbench).toBeVisible();
    await expect(optimizer).toHaveAttribute('role', 'listbox');
    await expect(optimizer).toHaveAttribute(
      'aria-activedescendant',
      'assembly-workbench-goldengate-optimizer-row-0'
    );
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-prev')
    ).toHaveCount(0);
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-next')
    ).toHaveCount(0);
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-header')
    ).toContainText('J1');
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-header')
    ).toContainText('J2');
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-header')
    ).not.toContainText('Edits');
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-rank')
    ).toHaveText('Manual');
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-search-status')
    ).toHaveAttribute('data-exhaustive', String(plan.exhaustive));
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-row-0')
    ).toContainText('Manual');
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-row-1')
    ).toContainText('1');

    const beforeStore = await readActiveGoldenGateSummary(desktopPage);
    expect(beforeStore.overhangs).toEqual(currentOverhangs);
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-row-0')
    ).toHaveAttribute('aria-selected', 'true');
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-row-0')
    ).toHaveAttribute('data-current-design', 'true');
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-row-0')
    ).toHaveAttribute('data-previewing', 'false');

    const pbsInput = desktopPage.getByTestId('assembly-workbench-primer-pbs-0-forward');
    await pbsInput.fill('31');
    await pbsInput.press('Enter');
    await expect(pbsInput).toHaveValue('31');
    const afterPbsEditStore = await readActiveGoldenGateSummary(desktopPage);
    expect(afterPbsEditStore.version).toBe(beforeStore.version + 1);
    expect(afterPbsEditStore.overhangs).toEqual(beforeStore.overhangs);
    expect(afterPbsEditStore.pbsLengths).not.toEqual(beforeStore.pbsLengths);
    await revealGoldenGateOptimizer(desktopPage, { afterInputChange: true });
    const changedJunctionIndex = selected.choices.find(
      (choice) => choice.offset !== afterPbsEditStore.offsets[choice.junctionIndex]
    )?.junctionIndex;
    if (changedJunctionIndex === undefined) {
      throw new Error('Expected selected optimizer candidate to move at least one junction.');
    }
    const changedProductRowId = `goldengate-${changedJunctionIndex}-product`;
    const productFocusBeforePreview = await readProductViewportFocusByRow(desktopPage);
    const productPrimersBeforePreview = await readProductPrimerPositions(
      desktopPage,
      changedProductRowId
    );
    const beforeCandidateWorkbench = await readWorkbenchState(workbench);

    await desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-row-0').click();
    await expect
      .poll(async () => readActiveTestId(desktopPage), { timeout: 1000 })
      .toBe('assembly-workbench-goldengate-optimizer');
    const afterFocusWorkbench = await readWorkbenchState(workbench);
    expect(afterFocusWorkbench.previewCommandCount).toBe(
      beforeCandidateWorkbench.previewCommandCount + 1
    );
    expect(afterFocusWorkbench.commitCommandCount).toBe(
      beforeCandidateWorkbench.commitCommandCount
    );
    await desktopPage.keyboard.press('ArrowDown');

    await expect(workbench).toHaveAttribute('data-workbench-preview-active', 'true');
    await expect(workbench).toHaveAttribute('data-workbench-preview-command', 'autoOptimize');
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-rank')
    ).toHaveText('1');
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-row-1')
    ).toHaveAttribute('aria-selected', 'true');
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-row-1')
    ).toHaveAttribute('data-previewing', 'true');
    await expect(
      desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-row-0')
    ).toHaveAttribute('aria-selected', 'false');
    await expect(optimizer).toHaveAttribute(
      'aria-activedescendant',
      'assembly-workbench-goldengate-optimizer-row-1'
    );
    await expect
      .poll(async () => readActiveTestId(desktopPage), { timeout: 1000 })
      .toBe('assembly-workbench-goldengate-optimizer');
    expect(await readProductViewportFocusByRow(desktopPage)).toEqual(productFocusBeforePreview);
    expect(await readProductPrimerPositions(desktopPage, changedProductRowId)).not.toEqual(
      productPrimersBeforePreview
    );

    for (const choice of selected.choices) {
      await expect(
        desktopPage.getByTestId(
          `assembly-workbench-goldengate-optimizer-cell-1-junction-${choice.junctionIndex}`
        )
      ).toContainText(choice.overhang);
      await expect(
        desktopPage.getByTestId(`assembly-workbench-goldengate-control-${choice.junctionIndex}`)
      ).toContainText(choice.overhang);
      await expect(
        desktopPage.getByTestId(`assembly-workbench-goldengate-offset-${choice.junctionIndex}`)
      ).toHaveValue(String(choice.offset));
    }

    const previewTrace = JSON.parse(
      (await workbench.getAttribute('data-workbench-last-command-trace')) ?? '{}'
    ) as {
      commandType?: string;
      goldenGateJunctionDeltas?: Array<{ junctionIndex: number; overhangAfter: string }>;
    };
    expect(previewTrace.commandType).toBe('autoOptimize');
    expect(
      (previewTrace.goldenGateJunctionDeltas ?? []).map(({ junctionIndex, overhangAfter }) => ({
        junctionIndex,
        overhangAfter,
      }))
    ).toEqual(expectedOverhangDeltas(design.goldenGateJunctions ?? [], selected.choices));

    const previewStore = await readActiveGoldenGateSummary(desktopPage);
    expect(previewStore).toEqual(afterPbsEditStore);
    expect(await readWorkbenchState(workbench)).toEqual(
      expect.objectContaining({
        previewActive: true,
        previewCommandCount: afterFocusWorkbench.previewCommandCount + 1,
        commitCommandCount: beforeCandidateWorkbench.commitCommandCount,
      })
    );
    await expect(pbsInput).toHaveValue('31');

    await optimizer.press('Enter');

    await expect
      .poll(async () => readActiveGoldenGateSummary(desktopPage), { timeout: 3000 })
      .toEqual({
        version: afterPbsEditStore.version + 1,
        overhangs: selected.choices.map((choice) => choice.overhang),
        offsets: selected.choices.map((choice) => choice.offset),
        pbsLengths: afterPbsEditStore.pbsLengths,
      });
    await expect
      .poll(() => readWorkbenchState(workbench), { timeout: 3000 })
      .toEqual(
        expect.objectContaining({
          previewActive: false,
          baseDesignVersion: beforeCandidateWorkbench.baseDesignVersion + 1,
        })
      );
    expect(relevantConsoleErrors).toEqual([]);
  });

  test('arrow navigation keeps every candidate row visible without row focus drift', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });

    const scenario = createWorkbenchScenario({ variant: 'goldengate-2region' });
    const design = scenario.designs?.designs[DESIGN_ID];
    if (!design) throw new Error('Golden Gate optimizer fixture did not create a design.');
    const plan = planGoldenGateAutoOptimization(buildAssemblyOptimizationInput(design), {
      topCombinationCount: 8,
    });
    if (plan.status !== 'planned') throw new Error('Golden Gate optimizer fixture is not planned.');
    expect(plan.topCombinations.length).toBeGreaterThan(5);

    await applyScenario(scenario);
    await ensureAssemblyDrawerOpen(desktopPage);
    await revealGoldenGateOptimizer(desktopPage);

    const optimizer = desktopPage.getByTestId('assembly-workbench-goldengate-optimizer');
    const list = desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-list');
    await expect(optimizer).toBeVisible();
    await expect(list).toBeVisible();

    await desktopPage.getByTestId('assembly-workbench-goldengate-optimizer-row-1').click();
    await expect
      .poll(async () => readActiveTestId(desktopPage), { timeout: 1000 })
      .toBe('assembly-workbench-goldengate-optimizer');
    expect(await readOptimizerRowFocusProof(desktopPage, [1])).toEqual([
      { testId: 'assembly-workbench-goldengate-optimizer-row-1', hasVisibleOutline: false },
    ]);

    const targetRank = Math.min(plan.topCombinations.length - 1, 7);
    for (let rank = 2; rank <= targetRank; rank++) {
      await desktopPage.keyboard.press('ArrowDown');
      await expect(
        desktopPage.getByTestId(`assembly-workbench-goldengate-optimizer-row-${rank}`)
      ).toHaveAttribute('aria-selected', 'true');
    }

    const lastRowProof = await readOptimizerListScrollProof(desktopPage, targetRank);
    expect(lastRowProof.scrollHeight).toBeLessThanOrEqual(lastRowProof.clientHeight + 1);
    expect(lastRowProof.rowTop).toBeGreaterThanOrEqual(lastRowProof.listTop - 0.5);
    expect(lastRowProof.rowBottom).toBeLessThanOrEqual(lastRowProof.listBottom + 0.5);

    await expect
      .poll(async () => readActiveTestId(desktopPage), { timeout: 1000 })
      .toBe('assembly-workbench-goldengate-optimizer');
    expect(await readOptimizerRowFocusProof(desktopPage, [1, targetRank])).toEqual([
      { testId: 'assembly-workbench-goldengate-optimizer-row-1', hasVisibleOutline: false },
      {
        testId: `assembly-workbench-goldengate-optimizer-row-${targetRank}`,
        hasVisibleOutline: false,
      },
    ]);
  });

  test('optimizer candidate rows visibly vary every editable Golden Gate junction', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });

    const scenario = createWorkbenchScenario({ variant: 'goldengate-stress' });
    const design = scenario.designs?.designs[DESIGN_ID];
    if (!design) throw new Error('Golden Gate optimizer fixture did not create a design.');
    const plan = planGoldenGateAutoOptimization(buildAssemblyOptimizationInput(design), {
      topCombinationCount: 8,
    });
    if (plan.status !== 'planned') throw new Error('Golden Gate optimizer fixture is not planned.');
    const optimizedRows = plan.topCombinations.slice(1);
    const editableJunctions = plan.topCombinations[0].choices
      .filter((choice) => !choice.locked)
      .map((choice) => choice.junctionIndex);
    expect(editableJunctions.length).toBeGreaterThan(1);
    for (const junctionIndex of editableJunctions) {
      const overhangs = optimizedRows.map(
        (row) => row.choices.find((choice) => choice.junctionIndex === junctionIndex)?.overhang
      );
      expect(new Set(overhangs).size).toBeGreaterThan(1);
    }

    await applyScenario(scenario);
    await ensureAssemblyDrawerOpen(desktopPage);
    await revealGoldenGateOptimizer(desktopPage);
    await expect(desktopPage.getByTestId('assembly-workbench-goldengate-optimizer')).toBeVisible();

    const visibleMatrix = await readVisibleOptimizerOverhangMatrix(
      desktopPage,
      optimizedRows.length,
      editableJunctions
    );
    for (const junctionIndex of editableJunctions) {
      expect(new Set(visibleMatrix.map((row) => row[junctionIndex])).size).toBeGreaterThan(1);
    }
  });

  test('source-register drag recomputes visible optimizer candidates from updated Golden Gate geometry', async ({
    desktopPage,
    applyScenario,
  }) => {
    const runtimeErrors: string[] = [];
    desktopPage.on('pageerror', (error) => {
      runtimeErrors.push(error.message);
    });
    desktopPage.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (/Golden Gate|goldengate|junction|optimizer|TypeError|ReferenceError/i.test(text)) {
        runtimeErrors.push(text);
      }
    });

    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });

    await applyScenario(createWorkbenchScenario({ variant: 'goldengate-stress' }));
    await ensureAssemblyDrawerOpen(desktopPage);
    await revealGoldenGateOptimizer(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const viewport = workbench.getByTestId('registered-assembly-viewport').first();
    await expect(desktopPage.getByTestId('assembly-workbench-goldengate-optimizer')).toBeVisible();

    const beforeDesign = await readActiveSequenceDesign(desktopPage);
    const beforePlan = planGoldenGateAutoOptimization(
      buildAssemblyOptimizationInput(beforeDesign),
      {
        topCombinationCount: 8,
      }
    );
    if (beforePlan.status !== 'planned') {
      throw new Error('Expected planned Golden Gate optimizer state before source drag.');
    }
    const beforeRanks = beforePlan.topCombinations.map((_, rank) => rank);
    const beforeJunctions = beforePlan.topCombinations[0].choices.map(
      (choice) => choice.junctionIndex
    );
    const beforeExpected = optimizerMatrixForPlan(beforePlan, beforeRanks, beforeJunctions);
    const beforeOffsetRows = optimizerOffsetRowsForPlan(beforePlan);
    const beforeVisible = await readVisibleOptimizerOverhangMatrixForRanks(
      desktopPage,
      beforeRanks,
      beforeJunctions
    );
    expect(beforeVisible).toEqual(beforeExpected);

    await showRegisteredSourceRows(viewport);
    const sourceSurface = viewport.getByTestId('registered-assembly-pan-surface-left-source');
    const beforeWorkbench = await readWorkbenchState(workbench);
    const startValue = Number(
      await sourceSurface.getAttribute('data-registered-source-register-value')
    );
    const pxPerBase =
      Number(await viewport.getAttribute('data-registered-px-per-base')) ||
      SEQUENCE_VIEWER_1D_PX_PER_BASE;
    const dragPoint = await sourceRegisterDragPoint(sourceSurface);
    const deltaBp = 3;

    await sourceSurface.scrollIntoViewIfNeeded();
    await desktopPage.mouse.move(dragPoint.x, dragPoint.y);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(dragPoint.x - pxPerBase * deltaBp - 3, dragPoint.y, {
      steps: 3,
    });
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

    await revealGoldenGateOptimizer(desktopPage, { afterInputChange: true });

    const afterDesign = await readActiveSequenceDesign(desktopPage);
    const beforeJunction = beforeDesign.goldenGateJunctions?.[0];
    const afterJunction = afterDesign.goldenGateJunctions?.[0];
    if (!beforeJunction || !afterJunction) throw new Error('Missing Golden Gate junction proof.');
    expect(afterJunction.junctionPosition).not.toBe(beforeJunction.junctionPosition);
    expect(afterJunction.overhang).not.toBe(beforeJunction.overhang);

    const afterPlan = planGoldenGateAutoOptimization(buildAssemblyOptimizationInput(afterDesign), {
      topCombinationCount: 8,
    });
    if (afterPlan.status !== 'planned') {
      throw new Error('Expected planned Golden Gate optimizer state after source drag.');
    }
    const afterRanks = afterPlan.topCombinations.map((_, rank) => rank);
    const afterJunctions = afterPlan.topCombinations[0].choices.map(
      (choice) => choice.junctionIndex
    );
    const afterExpected = optimizerMatrixForPlan(afterPlan, afterRanks, afterJunctions);
    const afterOffsetRows = optimizerOffsetRowsForPlan(afterPlan);
    const afterVisible = await readVisibleOptimizerOverhangMatrixForRanks(
      desktopPage,
      afterRanks,
      afterJunctions
    );

    expect(afterVisible).toEqual(afterExpected);
    expect(afterVisible).not.toEqual(beforeVisible);
    expect(afterOffsetRows).not.toEqual(beforeOffsetRows);
    expect(afterVisible[0]?.[afterJunction.junctionIndex]).toBe(afterJunction.overhang);
    expect(runtimeErrors.filter(isRelevantOptimizerRuntimeError)).toEqual([]);
  });

  test('product-row source crossover drag recomputes optimizer offset combinations from fresh Golden Gate nucleotides', async ({
    desktopPage,
    applyScenario,
  }) => {
    const runtimeErrors: string[] = [];
    desktopPage.on('pageerror', (error) => {
      runtimeErrors.push(error.message);
    });
    desktopPage.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      if (/Golden Gate|goldengate|junction|optimizer|TypeError|ReferenceError/i.test(text)) {
        runtimeErrors.push(text);
      }
    });

    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });

    await applyScenario(createWorkbenchScenario({ variant: 'goldengate-stress' }));
    await ensureAssemblyDrawerOpen(desktopPage);
    await revealGoldenGateOptimizer(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const viewport = workbench.getByTestId('registered-assembly-viewport').first();
    const productSurface = viewport.getByTestId('registered-assembly-pan-surface-product');
    await expect(productSurface).toHaveAttribute(
      'data-registered-drag-action',
      'product-source-template'
    );
    await expect(desktopPage.getByTestId('assembly-workbench-goldengate-optimizer')).toBeVisible();

    await showRegisteredSourceRows(viewport);
    await expect(productSurface).toHaveAttribute('data-registered-crossover-drag-armed', 'true');

    const beforeDesign = await readActiveSequenceDesign(desktopPage);
    const beforePlan = planGoldenGateAutoOptimization(
      buildAssemblyOptimizationInput(beforeDesign),
      {
        topCombinationCount: 8,
      }
    );
    if (beforePlan.status !== 'planned') {
      throw new Error('Expected planned Golden Gate optimizer state before product drag.');
    }
    const beforeInput = buildAssemblyOptimizationInput(beforeDesign);
    const beforeOffsetRows = optimizerOffsetRowsForPlan(beforePlan);
    const beforeRanks = beforePlan.topCombinations.map((_, rank) => rank);
    const beforeJunctions = beforePlan.topCombinations[0].choices.map(
      (choice) => choice.junctionIndex
    );
    expect(
      await readVisibleOptimizerOverhangMatrixForRanks(desktopPage, beforeRanks, beforeJunctions)
    ).toEqual(optimizerMatrixForPlan(beforePlan, beforeRanks, beforeJunctions));

    const beforeWorkbench = await readWorkbenchState(workbench);

    await productSurface.scrollIntoViewIfNeeded();
    const dragStart = await productBioColPoint(productSurface, -4);
    await desktopPage.mouse.move(dragStart.x, dragStart.y);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(dragStart.x + dragStart.pxPerBase * 2 + 3, dragStart.y, {
      steps: 3,
    });
    await expect(productSurface).toHaveAttribute(
      'data-registered-source-register-dragging',
      'true'
    );
    await desktopPage.mouse.up();

    await expect
      .poll(async () => (await readWorkbenchState(workbench)).commitCommandCount, {
        timeout: 3000,
      })
      .toBe(beforeWorkbench.commitCommandCount + 1);

    await revealGoldenGateOptimizer(desktopPage, { afterInputChange: true });

    const afterDesign = await readActiveSequenceDesign(desktopPage);
    const afterInput = buildAssemblyOptimizationInput(afterDesign);
    expect(afterInput.optimizationFingerprint).not.toBe(beforeInput.optimizationFingerprint);
    const afterPlan = planGoldenGateAutoOptimization(afterInput, {
      topCombinationCount: 8,
    });
    if (afterPlan.status !== 'planned') {
      throw new Error('Expected planned Golden Gate optimizer state after product drag.');
    }
    const afterOffsetRows = optimizerOffsetRowsForPlan(afterPlan);
    const afterRanks = afterPlan.topCombinations.map((_, rank) => rank);
    const afterJunctions = afterPlan.topCombinations[0].choices.map(
      (choice) => choice.junctionIndex
    );
    const afterVisible = await readVisibleOptimizerOverhangMatrixForRanks(
      desktopPage,
      afterRanks,
      afterJunctions
    );

    expect(afterVisible).toEqual(optimizerMatrixForPlan(afterPlan, afterRanks, afterJunctions));
    expect(afterOffsetRows).not.toEqual(beforeOffsetRows);
    expect(runtimeErrors.filter(isRelevantOptimizerRuntimeError)).toEqual([]);
  });

  test('switching from Golden Gate optimizer preview to Gibson PCR/PCR spacer does not crash', async ({
    desktopPage,
    applyScenario,
  }) => {
    const runtimeErrors: string[] = [];
    desktopPage.on('pageerror', (error) => {
      runtimeErrors.push(error.message);
    });
    desktopPage.on('console', (message) => {
      if (message.type() !== 'error') return;
      runtimeErrors.push(message.text());
    });

    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });

    await applyScenario(createWorkbenchScenario({ variant: 'goldengate-2region' }));
    await ensureAssemblyDrawerOpen(desktopPage);
    const optimizer = await revealGoldenGateOptimizer(desktopPage);
    await optimizer.focus();
    await desktopPage.keyboard.press('ArrowDown');
    await expect(desktopPage.getByTestId('junction-workbench')).toHaveAttribute(
      'data-workbench-preview-command',
      'autoOptimize'
    );

    await applyScenario(createWorkbenchScenario({ variant: 'gibson-2region-spacer' }));
    await ensureAssemblyDrawerOpen(desktopPage);
    await expect(desktopPage.getByTestId('junction-workbench')).toBeVisible();
    await expect(desktopPage.getByTestId('junction-workbench-card').first()).toHaveAttribute(
      'data-method',
      'gibson'
    );
    await expect(desktopPage.getByTestId('junction-workbench')).toHaveAttribute(
      'data-workbench-preview-active',
      'false'
    );

    expect(runtimeErrors.filter(isRelevantOptimizerRuntimeError)).toEqual([]);
  });

  test('arrowing optimizer rows previews every command without rebuilding or committing', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      window.__test?.setJunctionWorkbenchEnabled?.(true);
      window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
    });

    const scenario = createWorkbenchScenario({ variant: 'goldengate-stress' });
    const design = scenario.designs?.designs[DESIGN_ID];
    if (!design) throw new Error('Golden Gate optimizer fixture did not create a design.');
    const plan = planGoldenGateAutoOptimization(buildAssemblyOptimizationInput(design), {
      topCombinationCount: 8,
    });
    if (plan.status !== 'planned') throw new Error('Golden Gate optimizer fixture is not planned.');
    expect(plan.topCombinations.length).toBeGreaterThan(5);

    await applyScenario(scenario);
    await ensureAssemblyDrawerOpen(desktopPage);

    const workbench = desktopPage.getByTestId('junction-workbench');
    const optimizer = await revealGoldenGateOptimizer(desktopPage);
    await optimizer.focus();
    await expect
      .poll(async () => readActiveTestId(desktopPage), { timeout: 1000 })
      .toBe('assembly-workbench-goldengate-optimizer');

    const before = await readWorkbenchState(workbench);
    const keys = [
      'ArrowDown',
      'ArrowDown',
      'ArrowDown',
      'ArrowDown',
      'ArrowDown',
      'ArrowUp',
      'ArrowUp',
      'ArrowDown',
      'ArrowDown',
      'ArrowUp',
      'ArrowDown',
      'ArrowDown',
    ] as const;
    let expectedRank = 0;
    for (const key of keys) {
      expectedRank = Math.max(
        0,
        Math.min(plan.topCombinations.length - 1, expectedRank + (key === 'ArrowDown' ? 1 : -1))
      );
      await optimizer.press(key);
      await expect(optimizer).toHaveAttribute(
        'aria-activedescendant',
        `assembly-workbench-goldengate-optimizer-row-${expectedRank}`
      );
      await expect(
        desktopPage.getByTestId(`assembly-workbench-goldengate-optimizer-row-${expectedRank}`)
      ).toHaveAttribute('aria-selected', 'true');
    }

    const after = await readWorkbenchState(workbench);
    expect(after).toEqual(
      expect.objectContaining({
        previewActive: true,
        previewCommand: 'autoOptimize',
        baseDesignVersion: before.baseDesignVersion,
        previewCommandCount: before.previewCommandCount + keys.length,
        commitCommandCount: before.commitCommandCount,
        modelBuildCount: before.modelBuildCount,
      })
    );
    await expect
      .poll(async () => readActiveTestId(desktopPage), { timeout: 1000 })
      .toBe('assembly-workbench-goldengate-optimizer');
  });

  test('Optimize overhangs applies a real change on the two-PCR Golden Gate design', async ({
    desktopPage,
  }) => {
    await assertAutoOptimizeChangesRealGoldenGate(desktopPage);
  });

  test('@evidence Optimize overhangs applies a real change on the two-PCR Golden Gate design', async ({
    desktopPage,
  }) => {
    await assertAutoOptimizeChangesRealGoldenGate(desktopPage);
  });
});

async function assertAutoOptimizeChangesRealGoldenGate(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__test?.setJunctionWorkbenchEnabled?.(true);
    window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
  });
  await applyRealGoldenGatePcrPcrScenario(page);
  await ensureAssemblyDrawerOpen(page);
  await expect(page.getByTestId('junction-workbench')).toBeVisible();
  await expect(page.getByTestId('assembly-drawer-index')).toHaveCount(0);
  await expect(page.getByTestId('assembly-drawer-step-title-parts')).toBeVisible();
  await expect(page.getByTestId('assembly-drawer-step-title-assembly')).toBeVisible();
  await expect(page.getByTestId('assembly-drawer-step-title-optimize')).toHaveCount(0);
  await expect(page.getByTestId('assembly-drawer-step-title-export')).toBeVisible();
  await expect(page.getByTestId('assembly-workbench-optimize')).toHaveAttribute(
    'data-kind',
    'goldengate-ranked'
  );
  await expect(page.getByTestId('assembly-workbench-auto-optimize')).toHaveCount(0);
  await expect(page.getByTestId('assembly-workbench-goldengate-optimizer-run')).toBeVisible();

  const before = await readActiveGoldenGateSummary(page);
  expect(before.overhangs).toEqual(['AGTG', 'TATT']);
  expect(before.overhangs).toHaveLength(2);

  await page.getByTestId('assembly-workbench-goldengate-optimizer-run').click();
  await page.locator('[data-implicit-best="true"]').click();
  await page.getByTestId('assembly-workbench-goldengate-optimizer-apply').click();
  await expect
    .poll(async () => (await readActiveGoldenGateSummary(page)).version, {
      timeout: 10_000,
    })
    .toBeGreaterThan(before.version);

  const after = await readActiveGoldenGateSummary(page);
  expect(after.overhangs.join('|')).not.toBe(before.overhangs.join('|'));
  expect(after.overhangs).toHaveLength(before.overhangs.length);
  expect(after.overhangs.every((overhang) => overhang.length === 4)).toBe(true);
  expect(after.overhangs[after.overhangs.length - 1]).toBeTruthy();
  await expect(page.getByTestId('assembly-workbench-goldengate-optimizer')).toBeVisible();
}

async function applyRealGoldenGatePcrPcrScenario(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const scenarios = (window as { __scenarios?: Record<string, unknown> }).__scenarios;
      return (
        typeof scenarios?.applyScenarioDev === 'function' &&
        typeof scenarios?.realAssemblyGoldenGatePcrPcr === 'function'
      );
    },
    null,
    { timeout: 10_000 }
  );
  await page.evaluate(() => {
    const scenarios = (
      window as {
        __scenarios: {
          realAssemblyGoldenGatePcrPcr: () => unknown;
          applyScenarioDev: (scenario: unknown) => void | Promise<void>;
        };
      }
    ).__scenarios;
    return scenarios.applyScenarioDev(scenarios.realAssemblyGoldenGatePcrPcr());
  });
  await page.waitForFunction(() => {
    const store = (
      window as { __test?: { getDesignStore?: () => { activeDesignId?: string } } }
    ).__test?.getDesignStore?.();
    return Boolean(store?.activeDesignId);
  });
}

async function readActiveGoldenGateSummary(page: Page): Promise<{
  version: number;
  overhangs: string[];
  offsets: number[];
  pbsLengths: number[];
}> {
  return page.evaluate(() => {
    const store = (window as unknown as DesktopTestWindow).__test?.getDesignStore?.();
    const designId = store?.activeDesignId;
    const design = designId ? store?.designs?.[designId] : null;
    if (!design) throw new Error('No active design in test bridge.');
    const junctions = design.goldenGateJunctions ?? [];
    return {
      version: design.version,
      overhangs: junctions.map((junction) => junction.overhang),
      offsets: junctions.map((junction) => junction.offset),
      pbsLengths: (design.designPrimers ?? []).flatMap((pair) => [
        pair.forward.pbs.end - pair.forward.pbs.start,
        pair.reverse.pbs.end - pair.reverse.pbs.start,
      ]),
    };
  });
}

async function readProductViewportFocusByRow(
  page: Page
): Promise<Record<string, { focusBioCol: number; focusRowPosition: number }>> {
  return page.evaluate(() => {
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="junction-row-product"]')
    );
    return Object.fromEntries(
      rows.map((row) => [
        row.dataset.rowId ?? '',
        {
          focusBioCol: Number(row.dataset.viewportFocusBioCol ?? 'NaN'),
          focusRowPosition: Number(row.dataset.viewportFocusRowPosition ?? 'NaN'),
        },
      ])
    );
  });
}

async function readProductPrimerPositions(
  page: Page,
  rowId: string
): Promise<Array<{ id: string; dir: string; start: number; end: number }>> {
  return page.getByTestId(`workbench-primer-overlay-${rowId}`).evaluate((element) => {
    const raw = element.getAttribute('data-workbench-primer-overlay-drawn-primers') ?? '[]';
    return (
      JSON.parse(raw) as Array<{
        id: string;
        sourcePrimerId?: string;
        dir: string;
        start: number;
        end: number;
        isScarMarkerOnly?: boolean;
      }>
    )
      .filter((primer) => !primer.isScarMarkerOnly)
      .map((primer) => ({
        id: primer.sourcePrimerId ?? primer.id,
        dir: primer.dir,
        start: primer.start,
        end: primer.end,
      }))
      .sort((left, right) => `${left.dir}:${left.id}`.localeCompare(`${right.dir}:${right.id}`));
  });
}

async function readActiveTestId(page: Page): Promise<string | null> {
  return page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null);
}

async function readOptimizerRowFocusProof(
  page: Page,
  ranks: number[]
): Promise<Array<{ testId: string; hasVisibleOutline: boolean }>> {
  return page.evaluate((candidateRanks) => {
    return candidateRanks.map((rank) => {
      const testId = `assembly-workbench-goldengate-optimizer-row-${rank}`;
      const row = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
      if (!row) throw new Error(`Missing optimizer row ${rank}.`);
      const style = getComputedStyle(row);
      const outlineWidth = Number.parseFloat(style.outlineWidth || '0');
      const hasVisibleOutline =
        style.outlineStyle !== 'none' &&
        outlineWidth > 0 &&
        style.outlineColor !== 'rgba(0, 0, 0, 0)';
      return { testId, hasVisibleOutline };
    });
  }, ranks);
}

async function readOptimizerListScrollProof(
  page: Page,
  rank: number
): Promise<{
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  listTop: number;
  listBottom: number;
  rowTop: number;
  rowBottom: number;
}> {
  return page.evaluate((candidateRank) => {
    const list = document.querySelector<HTMLElement>(
      '[data-testid="assembly-workbench-goldengate-optimizer-list"]'
    );
    const row = document.querySelector<HTMLElement>(
      `[data-testid="assembly-workbench-goldengate-optimizer-row-${candidateRank}"]`
    );
    if (!list || !row) throw new Error('Missing optimizer list or target row.');
    const listRect = list.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    return {
      scrollTop: list.scrollTop,
      clientHeight: list.clientHeight,
      scrollHeight: list.scrollHeight,
      listTop: listRect.top,
      listBottom: listRect.bottom,
      rowTop: rowRect.top,
      rowBottom: rowRect.bottom,
    };
  }, rank);
}

async function readVisibleOptimizerOverhangMatrix(
  page: Page,
  optimizedRowCount: number,
  junctionIndexes: number[]
): Promise<Array<Record<number, string>>> {
  return readVisibleOptimizerOverhangMatrixForRanks(
    page,
    Array.from({ length: optimizedRowCount }, (_, index) => index + 1),
    junctionIndexes
  );
}

async function readVisibleOptimizerOverhangMatrixForRanks(
  page: Page,
  ranks: number[],
  junctionIndexes: number[]
): Promise<Array<Record<number, string>>> {
  return page.evaluate(
    ({ candidateRanks, junctions }) =>
      candidateRanks.map((rank) => {
        return Object.fromEntries(
          junctions.map((junctionIndex) => {
            const cell = document.querySelector<HTMLElement>(
              `[data-testid="assembly-workbench-goldengate-optimizer-cell-${rank}-junction-${junctionIndex}"]`
            );
            if (!cell) {
              throw new Error(`Missing optimizer cell row ${rank} junction ${junctionIndex}.`);
            }
            return [junctionIndex, cell.textContent?.trim() ?? ''];
          })
        ) as Record<number, string>;
      }),
    { candidateRanks: ranks, junctions: junctionIndexes }
  );
}

async function readActiveSequenceDesign(page: Page): Promise<SequenceDesign> {
  return page.evaluate(() => {
    const store = (window as unknown as DesktopTestWindow).__test?.getDesignStore?.();
    const designId = store?.activeDesignId;
    const design = designId ? store?.designs?.[designId] : null;
    if (!design) throw new Error('No active design in test bridge.');
    return JSON.parse(JSON.stringify(design));
  });
}

async function showRegisteredSourceRows(viewport: Locator): Promise<void> {
  if ((await viewport.getAttribute('data-registered-source-rows-visible')) !== 'true') {
    await viewport.getByTestId('registered-assembly-source-rows-toggle').click();
  }
  await expect(viewport).toHaveAttribute('data-registered-source-rows-visible', 'true');
}

function optimizerMatrixForPlan(
  plan: Extract<ReturnType<typeof planGoldenGateAutoOptimization>, { status: 'planned' }>,
  ranks: number[],
  junctionIndexes: number[]
): Array<Record<number, string>> {
  return ranks.map((rank) => {
    const combination = plan.topCombinations[rank];
    if (!combination) throw new Error(`Missing optimizer combination rank ${rank}.`);
    const choicesByJunctionIndex = new Map(
      combination.choices.map((choice) => [choice.junctionIndex, choice])
    );
    return Object.fromEntries(
      junctionIndexes.map((junctionIndex) => {
        const choice = choicesByJunctionIndex.get(junctionIndex);
        return [junctionIndex, choice ? `${choice.overhang}${choice.locked ? '*' : ''}` : '-'];
      })
    ) as Record<number, string>;
  });
}

function optimizerOffsetRowsForPlan(
  plan: Extract<ReturnType<typeof planGoldenGateAutoOptimization>, { status: 'planned' }>
): string[] {
  return plan.topCombinations.map((combination) =>
    combination.choices.map((choice) => choice.offset).join(',')
  );
}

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

function expectedOverhangDeltas(
  current: Array<{ junctionIndex: number; overhang: string }>,
  choices: Array<{ junctionIndex: number; overhang: string }>
): Array<{ junctionIndex: number; overhangAfter: string }> {
  const selected = new Map(choices.map((choice) => [choice.junctionIndex, choice.overhang]));
  return current
    .map((junction) => ({
      junctionIndex: junction.junctionIndex,
      overhangBefore: junction.overhang,
      overhangAfter: selected.get(junction.junctionIndex) ?? junction.overhang,
    }))
    .filter((delta) => delta.overhangBefore !== delta.overhangAfter)
    .map(({ junctionIndex, overhangAfter }) => ({ junctionIndex, overhangAfter }));
}

function isRelevantOptimizerRuntimeError(entry: string): boolean {
  if (/HTMLCanvasElement\.prototype\.getContext/.test(entry)) return false;
  if (/Fetch API cannot load sentry-ipc:\/\/scope\/sentry_key/.test(entry)) return false;
  return true;
}
