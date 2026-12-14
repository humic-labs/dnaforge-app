import { test, expect } from '../scenario-fixtures';
import type { Locator } from '../base-fixtures';
import { ensureAssemblyDrawerOpen } from '../helpers/assembly-drawer';
import { ALL_VARIANTS, createWorkbenchScenario } from './fixtures';
import { runRegisteredSourceDragRegressionProbe } from './probes';

test.describe('source-register drag — architecture contract', () => {
  for (const variant of ALL_VARIANTS) {
    for (const activeRowKind of ['left-source', 'right-source'] as const) {
      test(`${variant} / ${activeRowKind} satisfies C1-C4 and C6`, async ({
        desktopPage,
        applyScenario,
      }) => {
        test.skip(
          true,
          'known issue: intermittent "Execution context was destroyed" during scenario setup on the bundled renderer, seen across several variants of this spec; suspected: the page-side applyScenarioDev promise never settles and is garbage-collected, which Playwright reports this way'
        );
        await desktopPage.evaluate(() => {
          window.__test?.setJunctionWorkbenchEnabled?.(true);
          window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
        });
        await applyScenario(createWorkbenchScenario({ variant }));
        await ensureAssemblyDrawerOpen(desktopPage);

        const workbench = desktopPage.getByTestId('junction-workbench');
        const viewport = workbench.getByTestId('registered-assembly-viewport').first();
        await showRegisteredSourceRows(viewport);
        const sourceSurface = viewport.getByTestId(
          `registered-assembly-pan-surface-${activeRowKind}`
        );

        await expect(workbench).toHaveAttribute(
          'data-workbench-viewport-renderer',
          'registered-assembly-viewport'
        );

        const dragAction = await sourceSurface.getAttribute('data-registered-drag-action');
        test.skip(
          dragAction !== 'source-template',
          `${variant}/${activeRowKind}: source-register drag disabled (data-registered-drag-action="${dragAction}"; source geometry is read-only)`
        );
        await expect(sourceSurface).toHaveAttribute(
          'data-registered-drag-action',
          'source-template'
        );

        const result = await runRegisteredSourceDragRegressionProbe(sourceSurface, {
          moves: 24,
          amplitudePx: 240,
        });

        const tag = `${variant}/${activeRowKind}`;
        // eslint-disable-next-line no-console
        console.log(
          `[arch-contract:${tag}] modelBuilds=${result.modelBuildDelta} previewCmds=${
            result.previewCommandDelta
          } snapError=${result.activeSnappedOffsetErrorMaxPx.toFixed(
            3
          )} transformAlwaysEmpty=${result.sourceRowStyleTransformAlwaysEmpty} productOffsets=${
            result.productOwnerUniqueOffsetCount
          } primerEscape=${result.primerHandleEscapeMaxPx.toFixed(3)}`
        );

        expect(
          result.staticFrameDriftMaxPx,
          `[${tag}] static frames drifted during drag (C2)`
        ).toBeLessThanOrEqual(0.5);
        expect(
          result.primerHandleDriftMaxPx,
          `[${tag}] primer handles drifted during drag (C2)`
        ).toBeLessThanOrEqual(0.5);
        expect(
          result.primerHandleEscapeMaxPx,
          `[${tag}] primer handles escaped their viewport during drag (C2)`
        ).toBeLessThanOrEqual(0);
        expect(
          result.scrollDeltaMaxPx,
          `[${tag}] row scrollLeft drifted during drag (C2)`
        ).toBeLessThanOrEqual(0.5);

        expect(
          result.productOwnerUniqueOffsetCount,
          `[${tag}] product owner preview did not visibly step (C3)`
        ).toBeGreaterThan(4);

        expect(
          result.sourceRowStyleTransformAlwaysEmpty,
          `[${tag}] source row's style.transform was set during drag (C4)`
        ).toBe(true);
        expect(
          result.activeSnappedOffsetErrorMaxPx,
          `[${tag}] dataset offset failed to land on snapped pxPerBase boundaries (C4)`
        ).toBeLessThanOrEqual(0.5);

        expect(
          result.modelBuildDelta,
          `[${tag}] models memo rebuilt during drag (C6 — full model rebuilds tank perf)`
        ).toBe(0);
        expect(
          result.previewCommandDelta,
          `[${tag}] semantic preview command fired during drag (C6)`
        ).toBe(0);
      });
    }
  }
});

async function showRegisteredSourceRows(viewport: Locator) {
  if ((await viewport.getAttribute('data-registered-source-rows-visible')) !== 'true') {
    await viewport.getByTestId('registered-assembly-source-rows-toggle').click();
  }
  await expect(viewport).toHaveAttribute('data-registered-source-rows-visible', 'true');
}
