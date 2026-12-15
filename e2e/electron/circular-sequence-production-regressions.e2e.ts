// @electron-lane macos-gpu
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { test, expect } from './electron-fixtures';
import {
  assertClippedIstA,
  exerciseCircularResizeTransitions,
  setMapZoomPercent,
} from './helpers/circular-production-geometry';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

test('sequence package context opening retains its document and circular renderer geometry', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  const source = join(__dirname, '../../test-fixtures/circular-rendering/BN000925.1.gb');
  const root = await page.evaluate(async (sourcePath) => {
    const project = await window.electronAPI.workspace.importManaged({ sourcePath });
    await window.__test!.openWorkspaceFolder(project.repoPath);
    await window.__test!.waitForWorkspaceReconcileIdle(project.repoPath);
    return project.repoPath;
  }, workspace.dir);
  await page.evaluate(() => {
    (window as unknown as { __webglExposeForTests: boolean }).__webglExposeForTests = true;
  });
  await installOpenDialogQueue(electronApp, [[source]]);
  try {
    const picker = await openRootAddPicker(page, root);
    await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
    await page
      .getByRole('menu', { name: 'DNA sequences actions' })
      .getByRole('menuitem', { name: 'Import', exact: true })
      .click();
    const wizard = page.getByTestId('import-wizard');
    await expect(wizard).toBeVisible();
    await wizard.getByTestId('import-confirm').click();
    await expect(wizard).toHaveCount(0);
    const entry = join(root, 'BN000925.1');
    const row = page.locator(`[data-testid="file-tree-item"][data-entry-path="${entry}"]`).first();
    await expect(row).toBeVisible();
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open', exact: true }).click();
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    await expect(page.getByText('Failed to load file', { exact: true })).toHaveCount(0);
    await page.getByTestId('sequence-map-placement-horizontal').click();
    await expect(page.locator('[data-sequence-map-surface="map"]')).toBeVisible();
    await expect(page.locator('[data-sequence-map-surface="sequence"]')).toBeVisible();
    await page.waitForFunction(() =>
      Boolean((window as unknown as { __webglReady?: boolean }).__webglReady)
    );
    await expect
      .poll(() =>
        page.evaluate(() => {
          const w = window as unknown as {
            __test: { workspaceViewer: { getWebglCameraRestoreStatus(): { phase: string } } };
          };
          return w.__test.workspaceViewer.getWebglCameraRestoreStatus().phase;
        })
      )
      .not.toBe('running');
    await setMapZoomPercent(page, 3);
    await page.evaluate(() => {
      const w = window as unknown as {
        __webglState: Record<string, unknown>;
        __webglRenderer: { setViewCenterBp(bp: number, state: Record<string, unknown>): void };
        __webglFireCameraChange(reason: string): void;
        __webglRequestRender(): void;
        __webglRenderNowForTests(): void;
      };
      w.__webglRenderer.setViewCenterBp(36800, w.__webglState);
      w.__webglFireCameraChange('zoom');
      w.__webglRequestRender();
      w.__webglRenderNowForTests();
    });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const w = window as unknown as {
            __webglState: Record<string, unknown>;
            __webglRenderer: { getViewCenterBp(state: Record<string, unknown>): number };
          };
          return Math.round(w.__webglRenderer.getViewCenterBp(w.__webglState));
        })
      )
      .toBe(36800);
    const hover = await page.evaluate(() => {
      const w = window as unknown as {
        __webglGenome: { features: Array<{ id: number; type: string; displayName: string }> };
        __webglRenderer: {
          annotationOverlay: { getFeatureRenderOffset(feature: unknown): number };
          getCurrentPathMapper(): {
            featureLabelPosAt(bp: number, offset: number): { x: number; y: number };
          };
        };
      };
      const feature = w.__webglGenome.features.find(
        (feature) => feature.type === 'CDS' && feature.displayName === 'upf35.8'
      );
      if (!feature) throw new Error('The actual upf35.8 coding feature is missing');
      const point = w.__webglRenderer
        .getCurrentPathMapper()
        .featureLabelPosAt(
          36800,
          w.__webglRenderer.annotationOverlay.getFeatureRenderOffset(feature)
        );
      return { ...point, featureId: feature.id };
    });
    const canvas = await page.locator('[data-testid="sequence-minimap"] canvas').boundingBox();
    if (!canvas) throw new Error('The native map canvas is missing');
    const dimensions = await page.evaluate(() => {
      const state = (window as unknown as { __webglState: { width: number; height: number } })
        .__webglState;
      return { width: state.width, height: state.height };
    });
    writeFileSync(
      testInfo.outputPath('hover-point.json'),
      JSON.stringify({ hover, canvas, dimensions }, null, 2)
    );
    await page.mouse.move(
      canvas.x + (hover.x * canvas.width) / dimensions.width,
      canvas.y + (hover.y * canvas.height) / dimensions.height
    );
    await page.screenshot({ path: testInfo.outputPath('before-hover-oracle.png') });
    const hitProbe = await page.evaluate(({ x, y }) => {
      const w = window as unknown as {
        __webglState: Record<string, unknown>;
        __webglRenderer: {
          app: { canvas: HTMLCanvasElement };
          getCurrentPathMapper(): unknown;
          getOverlayRegistry(): {
            hitTestAll(x: number, y: number, path: unknown, state: unknown): unknown;
          };
          getRendererDebugSnapshot(): unknown;
        };
      };
      return {
        canvasOwner:
          w.__webglRenderer.app.canvas ===
          document.querySelector('[data-testid="sequence-minimap"] canvas'),
        hit: w.__webglRenderer
          .getOverlayRegistry()
          .hitTestAll(x, y, w.__webglRenderer.getCurrentPathMapper(), w.__webglState),
        state: w.__webglState,
        debug: w.__webglRenderer.getRendererDebugSnapshot(),
      };
    }, hover);
    writeFileSync(testInfo.outputPath('hit-probe.json'), JSON.stringify(hitProbe, null, 2));
    expect(hitProbe.canvasOwner).toBe(true);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __webglState: { hoveredId: number | null } }).__webglState
              .hoveredId
        )
      )
      .toBe(hover.featureId);
    await assertClippedIstA(page);
    const probe = await page.evaluate(() => {
      const w = window as unknown as {
        __webglState: Record<string, unknown>;
        __webglGenome: {
          features?: Array<{
            id: number;
            start: number;
            end: number;
            displayName: string;
            type: string;
          }>;
        };
        __webglRenderer: {
          getRendererDebugSnapshot(): unknown;
          getMaxZoom?(state: Record<string, unknown>): number;
        };
      };
      return {
        state: w.__webglState,
        features: w.__webglGenome.features?.filter(
          (feature) => feature.start < 38000 && feature.end > 35000
        ),
        maxZoom: w.__webglRenderer.getMaxZoom?.(w.__webglState),
        debug: w.__webglRenderer.getRendererDebugSnapshot(),
        inputs: Array.from(document.querySelectorAll('input')).map((input) => ({
          type: input.type,
          value: input.value,
          min: input.min,
          max: input.max,
          label: input.getAttribute('aria-label'),
          testId: input.getAttribute('data-testid'),
        })),
      };
    });
    writeFileSync(
      testInfo.outputPath('initial-circular-production-probe.json'),
      JSON.stringify(probe, null, 2)
    );
    await testInfo.attach('initial-circular-production-probe', {
      body: Buffer.from(JSON.stringify(probe, null, 2)),
      contentType: 'application/json',
    });
    await page.screenshot({ path: testInfo.outputPath('initial-circular-production-probe.png') });

    await setMapZoomPercent(page, 0.3);
    const splice = await page.evaluate(() => {
      const w = window as unknown as {
        __webglState: { width: number; height: number; hoveredId: number | null };
        __webglRenderer: {
          app: { canvas: HTMLCanvasElement };
          setViewCenterBp(bp: number, state: unknown): void;
          getCurrentPathMapper(): {
            inputs: { layout: { cdsChevronOffset: number; cdsLaneStep: number } };
            featureLabelPosAt(bp: number, offset: number): { x: number; y: number };
          };
          annotationOverlay: { getFeatureRenderOffset(feature: unknown): number };
        };
        __webglGenome: {
          features: Array<{ id: number; type: string; displayName: string; cdsLane?: number }>;
        };
        __webglFireCameraChange(reason: string): void;
        __webglRequestRender(): void;
        __webglRenderNowForTests(): void;
      };
      const renderer = w.__webglRenderer;
      renderer.setViewCenterBp(36800, w.__webglState);
      w.__webglFireCameraChange('zoom');
      w.__webglRequestRender();
      w.__webglRenderNowForTests();
      const feature = w.__webglGenome.features.find(
        (feature) => feature.type === 'CDS' && feature.displayName === 'upf35.8'
      );
      if (!feature) throw new Error('The spliced production feature is missing');
      const path = renderer.getCurrentPathMapper();
      const layout = path.inputs.layout;
      const codonOffset = layout.cdsChevronOffset - (feature.cdsLane ?? 0) * layout.cdsLaneStep;
      const a = path.featureLabelPosAt(36208 - 0.5, codonOffset);
      const b = path.featureLabelPosAt(38343 - 0.5, codonOffset);
      const point = path.featureLabelPosAt(
        36000,
        renderer.annotationOverlay.getFeatureRenderOffset(feature)
      );
      const rect = renderer.app.canvas.getBoundingClientRect();
      return {
        featureId: feature.id,
        chord: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        mouse: {
          x: rect.left + (point.x * rect.width) / w.__webglState.width,
          y: rect.top + (point.y * rect.height) / w.__webglState.height,
        },
      };
    });
    await page.mouse.move(splice.mouse.x, splice.mouse.y);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __webglState: { hoveredId: number | null } }).__webglState
              .hoveredId
        )
      )
      .toBe(splice.featureId);
    const contours = await page.evaluate((featureId) => {
      const w = window as unknown as {
        __webglRenderer: {
          getRendererDebugSnapshot(): {
            annotationOverlay: {
              interactionContours: Array<{ featureId: number; points: number[] }>;
            };
          };
        };
      };
      return w.__webglRenderer
        .getRendererDebugSnapshot()
        .annotationOverlay.interactionContours.filter((contour) => contour.featureId === featureId);
    }, splice.featureId);
    writeFileSync(
      testInfo.outputPath('spliced-contours.json'),
      JSON.stringify({ splice, contours }, null, 2)
    );
    await page.screenshot({ path: testInfo.outputPath('spliced-hover.png') });
    expect(contours.length).toBeGreaterThan(1);
    for (const contour of contours) expect(insidePolygon(contour.points, splice.chord)).toBe(false);
    const resizing = await exerciseCircularResizeTransitions(page);
    writeFileSync(
      testInfo.outputPath('resize-transitions.json'),
      JSON.stringify(resizing, null, 2)
    );
    await page.screenshot({ path: testInfo.outputPath('after-resize-transitions.png') });
  } finally {
    await restoreOpenDialog(electronApp);
  }
});

function insidePolygon(points: number[], point: { x: number; y: number }): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
    const a = { x: points[i], y: points[i + 1] };
    const b = { x: points[j], y: points[j + 1] };
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    )
      inside = !inside;
  }
  return inside;
}

test('a completed download reports native preparation failure and recovers to restart-ready', async ({
  electronApp,
  page,
}) => {
  await electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) throw new Error('The native application window is missing');
    win.webContents.send('update:error', {
      message: 'Native update preparation timed out.',
      stage: 'download',
      operation: 'native-preparation',
      isManual: false,
    });
  });
  const warning = page.getByTestId('toast-warning').filter({
    hasText: 'The downloaded update could not be prepared.',
  });
  await expect(warning).toBeVisible();
  await expect(warning.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await expect(page.getByText('Update download was interrupted.', { exact: true })).toHaveCount(0);
  await electronApp.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('update:downloaded', { version: '0.9.17' });
  });
  await expect(warning).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Restart now', exact: true })).toBeVisible();
});
