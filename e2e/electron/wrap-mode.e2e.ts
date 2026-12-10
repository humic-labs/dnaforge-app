// @electron-lane linux
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { basename } from 'path';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';

test('Wrap is the sequence layout in real Electron without a picker', async ({
  page,
  workspace,
}) => {
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });

  await expect(page.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
  await expect(page.getByTestId('sequence-view-mode-toggle')).toHaveCount(0);
  await expect(page.getByTestId('sequence-viewer-container')).toHaveAttribute(
    'data-sequence-view-mode',
    '2d'
  );
  await assertCanvasHasContentEventually(page, 'sequence-viewer-container', {
    canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
    minNonBackground: 500,
  });
  await expect(page.getByTestId('sequence-viewer-1d')).toHaveCount(0);
});
