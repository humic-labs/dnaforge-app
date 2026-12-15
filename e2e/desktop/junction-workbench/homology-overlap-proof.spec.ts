import { test, expect } from '../scenario-fixtures';
import type { Locator, Page } from '../base-fixtures';
import { ensureAssemblyDrawerOpen } from '../helpers/assembly-drawer';
import { createWorkbenchScenario, SEQUENCE_VIEWER_1D_PX_PER_BASE } from './fixtures';
import { readWorkbenchPrimerOverlaySnapshot, readWorkbenchState } from './probes';

test.describe('homology product overlap proof traces', () => {
  test('product overlap boundary can be dragged into the downstream forward primer PBS', async ({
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
    const viewport = workbench.getByTestId('registered-assembly-viewport').first();
    const productSurface = viewport.getByTestId('registered-assembly-pan-surface-product');
    const handle = viewport.getByTestId('junction-field-handle-homologyArm-tail-start').first();
    await handle.scrollIntoViewIfNeeded();
    await expect(handle).toBeVisible();
    const pxPerBase =
      Number(await viewport.getAttribute('data-registered-px-per-base')) ||
      SEQUENCE_VIEWER_1D_PX_PER_BASE;

    const drafted = await readHomologyProofSnapshot(desktopPage, viewport, 0);
    const split = Math.floor((drafted.homology.onLeft + drafted.homology.onRight) / 2);
    if (drafted.homology.onRight < split) {
      const shiftBp = split - drafted.homology.onRight;
      await dragHandleBy(desktopPage, handle, pxPerBase * shiftBp);
      await dragHandleBy(
        desktopPage,
        viewport.getByTestId('junction-field-handle-homologyArm-tail-end').first(),
        pxPerBase * shiftBp
      );
      await expect
        .poll(async () => (await readHomologyProofSnapshot(desktopPage, viewport, 0)).homology)
        .toMatchObject({ onRight: split });
    }

    const before = await readHomologyProofSnapshot(desktopPage, viewport, 0);
    const beforeWorkbench = await readWorkbenchState(workbench);
    const requestedPbsIntrusionBp = 5;
    const dragDeltaBp = before.homology.onLeft + requestedPbsIntrusionBp;
    const expectedLiveStartBioCol = before.spacerLength + requestedPbsIntrusionBp;
    const box = await handle.boundingBox();
    if (!box) throw new Error('Product overlap handle is not visible.');
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;

    await desktopPage.mouse.move(startX, startY);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(startX + pxPerBase * dragDeltaBp, startY, { steps: 4 });

    const during = await readHomologyProofSnapshot(desktopPage, viewport, 0);
    const liveSurface = await productSurface.evaluate((el) => ({
      active: el.getAttribute('data-live-overlap-preview-active'),
      kind: el.getAttribute('data-live-overlap-kind'),
      startBioCol: Number(el.getAttribute('data-live-overlap-start-bio-col') ?? Number.NaN),
      endBioCol: Number(el.getAttribute('data-live-overlap-end-bio-col') ?? Number.NaN),
      crossoverLength: Number(el.getAttribute('data-live-overlap-crossover-length') ?? Number.NaN),
      spacerLength: Number(el.getAttribute('data-live-overlap-spacer-length') ?? Number.NaN),
    }));
    const handleDuring = await handle.evaluate((el) => ({
      fieldValue: Number(el.getAttribute('data-field-value') ?? Number.NaN),
      ariaValueNow: Number(el.getAttribute('aria-valuenow') ?? Number.NaN),
      rawCenterX: Number(el.getAttribute('data-handle-raw-center-x') ?? Number.NaN),
      dragOffsetPx: Number(el.getAttribute('data-drag-offset-px') ?? Number.NaN),
    }));

    await desktopPage.mouse.up();
    await expect(productSurface).not.toHaveAttribute('data-live-overlap-preview-active');
    const after = await readHomologyProofSnapshot(desktopPage, viewport, 0);
    const afterWorkbench = await readWorkbenchState(workbench);
    const duringProductPrimers = productPrimerRenderSnapshot(during.overlay);
    const afterProductPrimers = productPrimerRenderSnapshot(after.overlay);

    await handle.scrollIntoViewIfNeeded();
    const restoreBox = await handle.boundingBox();
    if (!restoreBox) throw new Error('Product overlap handle is not visible after intrusion.');
    const restoreStartX = restoreBox.x + restoreBox.width / 2;
    const restoreStartY = restoreBox.y + restoreBox.height / 2;
    await desktopPage.mouse.move(restoreStartX, restoreStartY);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(restoreStartX - pxPerBase * dragDeltaBp, restoreStartY, {
      steps: 4,
    });

    const duringRestore = await readHomologyProofSnapshot(desktopPage, viewport, 0);
    const liveSurfaceRestore = await productSurface.evaluate((el) => ({
      active: el.getAttribute('data-live-overlap-preview-active'),
      kind: el.getAttribute('data-live-overlap-kind'),
      startBioCol: Number(el.getAttribute('data-live-overlap-start-bio-col') ?? Number.NaN),
      endBioCol: Number(el.getAttribute('data-live-overlap-end-bio-col') ?? Number.NaN),
      crossoverLength: Number(el.getAttribute('data-live-overlap-crossover-length') ?? Number.NaN),
      spacerLength: Number(el.getAttribute('data-live-overlap-spacer-length') ?? Number.NaN),
    }));
    await desktopPage.mouse.up();
    await expect(productSurface).not.toHaveAttribute('data-live-overlap-preview-active');
    const restored = await readHomologyProofSnapshot(desktopPage, viewport, 0);
    const duringRestoreProductPrimers = productPrimerRenderSnapshot(duringRestore.overlay);
    const restoredProductPrimers = productPrimerRenderSnapshot(restored.overlay);

    const proof = {
      requested: {
        requestedPbsIntrusionBp,
        dragDeltaBp,
        expectedLiveStartBioCol,
        expectedRestoredLiveStartBioCol: before.spacerLength - before.homology.onLeft,
      },
      before,
      during,
      liveSurface,
      handleDuring,
      after,
      duringRestore,
      liveSurfaceRestore,
      restored,
      workbench: {
        before: beforeWorkbench,
        after: afterWorkbench,
      },
      observedFailure: {
        liveStartClampedBeforePbs: liveSurface.startBioCol < expectedLiveStartBioCol,
        livePrimersMismatchSettledPrimers:
          JSON.stringify(duringProductPrimers) !== JSON.stringify(afterProductPrimers),
        upstreamReverseSpacerErased:
          after.designPrimers.upstreamReverse.spacerSequence !==
          before.designPrimers.upstreamReverse.spacerSequence,
        upstreamReverseOverhangChanged:
          after.designPrimers.upstreamReverse.overhangSequence !==
            before.designPrimers.upstreamReverse.overhangSequence ||
          after.designPrimers.upstreamReverse.overhangLength !==
            before.designPrimers.upstreamReverse.overhangLength,
        committedHomologyClamped: after.homology.onLeft !== -requestedPbsIntrusionBp,
        downstreamForwardPbsUnchanged:
          after.designPrimers.downstreamForward.pbsStart ===
          before.designPrimers.downstreamForward.pbsStart,
        restoredLivePrimersMismatchSettledPrimers:
          JSON.stringify(duringRestoreProductPrimers) !== JSON.stringify(restoredProductPrimers),
        restoredDownstreamForwardPbsStale:
          restored.designPrimers.downstreamForward.pbsStart !==
            before.designPrimers.downstreamForward.pbsStart ||
          restored.designPrimers.downstreamForward.pbsEnd !==
            before.designPrimers.downstreamForward.pbsEnd,
        restoredUpstreamReverseChanged:
          restored.designPrimers.upstreamReverse.pbsStart !==
            before.designPrimers.upstreamReverse.pbsStart ||
          restored.designPrimers.upstreamReverse.pbsEnd !==
            before.designPrimers.upstreamReverse.pbsEnd ||
          restored.designPrimers.upstreamReverse.overhangSequence !==
            before.designPrimers.upstreamReverse.overhangSequence,
      },
    };
    console.log(`HOMOLOGY_OVERLAP_PBS_INTRUSION_PROOF ${JSON.stringify(proof)}`);

    expect(liveSurface.startBioCol).toBe(expectedLiveStartBioCol);
    expect(duringProductPrimers).toEqual(afterProductPrimers);
    expect(after.designPrimers.downstreamForward.pbsStart).toBe(
      before.designPrimers.downstreamForward.pbsStart + requestedPbsIntrusionBp
    );
    expect(after.designPrimers.downstreamForward.pbsEnd).toBe(
      before.designPrimers.downstreamForward.pbsEnd
    );
    expect(after.designPrimers.upstreamReverse.pbsStart).toBe(
      before.designPrimers.upstreamReverse.pbsStart
    );
    expect(after.designPrimers.upstreamReverse.pbsEnd).toBe(
      before.designPrimers.upstreamReverse.pbsEnd
    );
    expect(after.designPrimers.upstreamReverse.overhangLength).toBe(
      before.designPrimers.upstreamReverse.overhangLength
    );
    expect(after.designPrimers.upstreamReverse.overhangSequence).toBe(
      before.designPrimers.upstreamReverse.overhangSequence
    );
    expect(after.designPrimers.upstreamReverse.spacerSequence).toBe(
      before.designPrimers.upstreamReverse.spacerSequence
    );
    expect(liveSurfaceRestore.startBioCol).toBe(before.spacerLength - before.homology.onLeft);
    expect(duringRestoreProductPrimers).toEqual(restoredProductPrimers);
    expect(restored.homology.onLeft).toBe(before.homology.onLeft);
    expect(restored.designPrimers.downstreamForward.pbsStart).toBe(
      before.designPrimers.downstreamForward.pbsStart
    );
    expect(restored.designPrimers.downstreamForward.pbsEnd).toBe(
      before.designPrimers.downstreamForward.pbsEnd
    );
    expect(restored.designPrimers.downstreamForward.overhangLength).toBe(
      before.designPrimers.downstreamForward.overhangLength
    );
    expect(restored.designPrimers.downstreamForward.sequence).toBe(
      before.designPrimers.downstreamForward.sequence
    );
    expect(restored.designPrimers.upstreamReverse.pbsStart).toBe(
      before.designPrimers.upstreamReverse.pbsStart
    );
    expect(restored.designPrimers.upstreamReverse.pbsEnd).toBe(
      before.designPrimers.upstreamReverse.pbsEnd
    );
    expect(restored.designPrimers.upstreamReverse.overhangSequence).toBe(
      before.designPrimers.upstreamReverse.overhangSequence
    );
    expect(restored.designPrimers.upstreamReverse.spacerSequence).toBe(
      before.designPrimers.upstreamReverse.spacerSequence
    );
  });
});

async function dragHandleBy(desktopPage: Page, target: Locator, deltaPx: number) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error('Overlap handle is not visible.');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await desktopPage.mouse.move(x, y);
  await desktopPage.mouse.down();
  await desktopPage.mouse.move(x + deltaPx, y, { steps: 4 });
  await desktopPage.mouse.up();
}

async function readHomologyProofSnapshot(
  desktopPage: Page,
  viewport: Locator,
  junctionIndex: number
) {
  const designSnapshot = await desktopPage.evaluate((targetJunctionIndex) => {
    const bridge = (
      window as unknown as {
        __test?: {
          lastWorkbenchCommandTrace?: unknown;
          getDesignStore?: () => {
            activeDesignId: string | null;
            designs: Record<
              string,
              {
                id: string;
                version: number;
                spacers?: Array<{ junctionIndex: number; sequence: string }>;
                homologyRegions?: Array<{
                  junctionIndex: number;
                  start: number;
                  end: number;
                  encoding: { onLeft: number; onRight: number };
                  metadata?: { sequence?: string; tmEstimate?: number };
                }>;
                designPrimers?: Array<{
                  fragmentIndex: number;
                  forward: {
                    id: string;
                    junctionIndex: number | null;
                    sequence: string;
                    pbs: { start: number; end: number; sequence: string };
                    overhang: { length: number; sequence: string; spacerSequence?: string };
                  };
                  reverse: {
                    id: string;
                    junctionIndex: number | null;
                    sequence: string;
                    pbs: { start: number; end: number; sequence: string };
                    overhang: { length: number; sequence: string; spacerSequence?: string };
                  };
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
    const homology = (design.homologyRegions ?? []).find(
      (item) => item.junctionIndex === targetJunctionIndex
    );
    if (!homology) throw new Error('Missing homology region.');
    const spacer =
      (design.spacers ?? []).find((item) => item.junctionIndex === targetJunctionIndex)?.sequence ??
      '';
    const upstream = (design.designPrimers ?? []).find(
      (pair) => pair.reverse.junctionIndex === targetJunctionIndex
    );
    const downstream = (design.designPrimers ?? []).find(
      (pair) => pair.forward.junctionIndex === targetJunctionIndex
    );
    if (!upstream || !downstream) throw new Error('Missing junction primers.');
    const summarizePrimer = (
      primer: typeof upstream.forward,
      fragmentIndex: number,
      direction: 'forward' | 'reverse'
    ) => ({
      id: primer.id,
      fragmentIndex,
      direction,
      junctionIndex: primer.junctionIndex,
      pbsStart: primer.pbs.start,
      pbsEnd: primer.pbs.end,
      pbsLength: primer.pbs.end - primer.pbs.start,
      pbsSequence: primer.pbs.sequence,
      overhangLength: primer.overhang.length,
      overhangSequence: primer.overhang.sequence,
      spacerSequence: primer.overhang.spacerSequence ?? '',
      sequence: primer.sequence,
      sequenceLength: primer.sequence.length,
    });
    return {
      designId: design.id,
      version: design.version,
      lastWorkbenchCommandTrace: bridge?.lastWorkbenchCommandTrace ?? null,
      spacerLength: spacer.length,
      spacerSequence: spacer,
      homology: {
        junctionIndex: homology.junctionIndex,
        start: homology.start,
        end: homology.end,
        onLeft: homology.encoding.onLeft,
        onRight: homology.encoding.onRight,
        sequence: homology.metadata?.sequence ?? '',
        tmEstimate: homology.metadata?.tmEstimate ?? null,
      },
      designPrimers: {
        upstreamReverse: summarizePrimer(upstream.reverse, upstream.fragmentIndex, 'reverse'),
        downstreamForward: summarizePrimer(downstream.forward, downstream.fragmentIndex, 'forward'),
      },
    };
  }, junctionIndex);
  const overlay = await readWorkbenchPrimerOverlaySnapshot(viewport);
  return {
    ...designSnapshot,
    overlay: overlay
      .filter((primer) => !primer.isScarMarkerOnly && primer.junctionIndex === junctionIndex)
      .map((primer) => ({
        rowId: primer.rowId,
        key: primer.key,
        dir: primer.dir,
        start: primer.start,
        end: primer.end,
        overhangLength: primer.overhangLength,
        bases: primer.bases,
      })),
  };
}

function productPrimerRenderSnapshot(
  overlay: Awaited<ReturnType<typeof readHomologyProofSnapshot>>['overlay']
) {
  return overlay
    .filter((primer) => primer.rowId === 'product' || primer.rowId.endsWith('-product'))
    .map((primer) => ({
      key: primer.key,
      dir: primer.dir,
      start: primer.start,
      end: primer.end,
      overhangLength: primer.overhangLength,
      bases: primer.bases,
    }))
    .sort((a, b) => `${a.key}:${a.dir}`.localeCompare(`${b.key}:${b.dir}`));
}
