import { test, expect } from '../scenario-fixtures';
import { ensureAssemblyDrawerOpen } from '../helpers/assembly-drawer';
import { createWorkbenchScenario } from './fixtures';
import { runRegisteredSourceDragRegressionProbe } from './probes';

const dragRegressionTest = process.env.JUNCTION_DRAG_REGRESSION === '1' ? test : test.skip;

test.describe('junction workbench drag regression', () => {
  dragRegressionTest(
    'registered source drag regression probe proves compositor-only motion under stress @perf',
    async ({ desktopPage, applyScenario }) => {
      await desktopPage.evaluate(() => {
        window.__test?.setJunctionWorkbenchEnabled?.(true);
        window.__test?.setJunctionWorkbenchViewportVariant?.('registered-assembly-viewport');
      });
      await applyScenario(createWorkbenchScenario({ stressSourceContext: true }));
      await ensureAssemblyDrawerOpen(desktopPage);

      const workbench = desktopPage.getByTestId('junction-workbench');
      const viewport = workbench.getByTestId('registered-assembly-viewport').first();
      await viewport.getByTestId('registered-assembly-source-rows-toggle').click();
      await expect(viewport).toHaveAttribute('data-registered-source-rows-visible', 'true');
      const sourceSurface = viewport.getByTestId('registered-assembly-pan-surface-left-source');
      await expect(workbench).toHaveAttribute(
        'data-workbench-viewport-renderer',
        'registered-assembly-viewport'
      );
      await expect(sourceSurface).toHaveAttribute('data-registered-drag-action', 'source-template');

      const result = await runRegisteredSourceDragRegressionProbe(sourceSurface, {
        moves: 120,
        amplitudePx: 240,
      });
      console.log(
        `[registered-source-drag-regression] moves=${result.moveCount} dispatchP95=${result.dispatchP95Ms.toFixed(
          3
        )}ms frameP95=${result.frameIntervalP95Ms.toFixed(
          2
        )}ms modelBuildDelta=${result.modelBuildDelta} previewDelta=${
          result.previewCommandDelta
        } scrollDelta=${result.scrollDeltaMaxPx.toFixed(
          3
        )}px activeSnappedOffsetError=${result.activeSnappedOffsetErrorMaxPx.toFixed(
          3
        )}px transformAlwaysEmpty=${result.sourceRowStyleTransformAlwaysEmpty} legacyActiveTransformError=${result.activeTransformErrorMaxPx.toFixed(
          3
        )}px staticFrameDrift=${result.staticFrameDriftMaxPx.toFixed(
          3
        )}px primerHandleDrift=${result.primerHandleDriftMaxPx.toFixed(
          3
        )}px primerEscape=${result.primerHandleEscapeMaxPx.toFixed(
          3
        )}px productSnapError=${result.productOwnerSnapErrorMaxPx.toFixed(
          3
        )}px productOffsets=${result.productOwnerUniqueOffsetCount} longtasks=${
          result.longtaskCount
        }`
      );

      expect(
        result.modelBuildDelta,
        'source drag must not rebuild models while pointer is down'
      ).toBe(0);
      expect(
        result.previewCommandDelta,
        'source drag must not run semantic preview commands while pointer is down'
      ).toBe(0);
      expect(
        result.scrollDeltaMaxPx,
        'registered row scrollLeft must stay frozen'
      ).toBeLessThanOrEqual(0.5);
      expect(
        result.sourceRowStyleTransformAlwaysEmpty,
        'source row must not use continuous CSS transform during source-register drag'
      ).toBe(true);
      expect(
        result.activeSnappedOffsetErrorMaxPx,
        'source-register dataset offset must stay on snapped bp boundaries'
      ).toBeLessThanOrEqual(0.5);
      expect(
        result.staticFrameDriftMaxPx,
        'row frames and non-active surfaces must not drift during drag'
      ).toBeLessThanOrEqual(0.5);
      expect(
        result.primerHandleDriftMaxPx,
        'primer handles must not be reprojected while source template drag is active'
      ).toBeLessThanOrEqual(0.5);
      expect(
        result.primerHandleEscapeMaxPx,
        'primer handles must stay inside their registered viewport while dragging source template'
      ).toBeLessThanOrEqual(0);
      expect(
        result.productOwnerSnapErrorMaxPx,
        'product owner preview must update in exact one-base snapped intervals'
      ).toBeLessThanOrEqual(0.5);
      expect(
        result.productOwnerUniqueOffsetCount,
        'product owner preview must visibly step through snapped product states'
      ).toBeGreaterThan(4);
      expect(result.dispatchP95Ms, 'pointermove dispatch must stay cheap').toBeLessThanOrEqual(2);
      expect(result.frameIntervalP95Ms, 'RAF cadence should meet 60fps budget').toBeLessThanOrEqual(
        17.5
      );
      expect(result.longtaskCount, 'drag must not create main-thread long tasks').toBe(0);
    }
  );
});
