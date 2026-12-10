// @electron-lane linux
import { copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test, expect } from './electron-fixtures';
import { assertNonWrappedCdsConnector } from './helpers/cds-connector-workflow.mjs';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

for (const shape of ['linear', 'circular'] as const) {
  test(`${shape} map keeps a thin CDS connector above the amino acids`, async ({
    page,
    workspace,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && /codon|sequence|renderer|alignment/i.test(message.text()))
        errors.push(message.text());
    });
    await page.waitForFunction(
      () => typeof (window as unknown as DesktopTestWindow).__test?.openSequenceTab === 'function'
    );
    const path =
      shape === 'linear' ? join(workspace.dir, 'cds-connector-reference.gb') : workspace.gbFile;
    if (shape === 'linear')
      copyFileSync(
        resolve(__dirname, '../../test-fixtures/alignments/cds-mutation-gallery/reference.gb'),
        path
      );
    const tab = await page.evaluate(async (path) => {
      const runtime = window as unknown as DesktopTestWindow;
      runtime.__webglExposeForTests = true;
      return runtime.__test.openSequenceTab(path);
    }, path);
    expect(tab).toBeTruthy();
    await expect(page.getByTestId('sequence-minimap')).toBeVisible();
    await page.waitForFunction(
      () =>
        !!(
          window as unknown as DesktopTestWindow
        ).__webglRendererByProduct?.sequence?.getCurrentPathMapper()
    );
    await page.getByTestId('map-pane-zoom-slider').press('End');
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    );
    const featureName = await page.evaluate(() => {
      const runtime = window as unknown as DesktopTestWindow;
      const renderer = runtime.__webglRendererByProduct.sequence;
      const state = renderer.getState();
      const feature = renderer.genome.features.find(
        (feature: any) =>
          feature.type === 'CDS' && feature.end - feature.start > 50 && feature.direction !== 'none'
      );
      if (!feature) throw Error('The real fixture needs a coding feature');
      renderer.setViewCenterBp((feature.start + feature.end) / 2, state);
      runtime.__webglRenderNowForTests();
      return feature.displayName;
    });
    await test.info().attach(`${shape}-before-connector`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    const result = await assertNonWrappedCdsConnector(page, {
      product: 'sequence',
      canvasTestId: 'sequence-minimap',
      featureName,
    });
    await test.info().attach(`${shape}-cds-connector`, {
      body: JSON.stringify(result),
      contentType: 'application/json',
    });
    expect(errors).toEqual([]);
  });
}
