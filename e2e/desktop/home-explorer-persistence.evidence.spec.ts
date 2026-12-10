import { test, expect, ensureWorkspaceSelected } from './base-fixtures';

test.beforeEach(async ({ desktopPage }) => {
  await ensureWorkspaceSelected(desktopPage);
});

test('@evidence Home hides the live Explorer workspace without rebuilding or resizing it', async ({
  desktopPage,
}) => {
  await desktopPage
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: 'plasmid.gb' })
    .dblclick();
  await expect(desktopPage.locator('[data-testid="sequence-loaded"]')).toBeVisible({
    timeout: 10_000,
  });
  const canvasSurface = desktopPage.locator('[data-testid="canvas-layout-width-surface"]');
  await expect(canvasSurface).toBeVisible({ timeout: 10_000 });

  await canvasSurface.evaluate((element) => {
    (element as HTMLElement & { __e2e2452?: string }).__e2e2452 = 'kept-mounted';
  });
  const explorerRect = await canvasSurface.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: Math.round(rect.x), width: Math.round(rect.width) };
  });

  await desktopPage.locator('[data-testid="home-button"]').click();
  await expect(desktopPage.locator('[data-testid="home-panel"]')).toBeVisible();
  await expect(canvasSurface).toBeHidden();

  const hiddenRect = await canvasSurface.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { x: Math.round(rect.x), width: Math.round(rect.width) };
  });
  expect(hiddenRect).toEqual(explorerRect);

  await desktopPage.locator('[data-testid="files-button"]').click();
  await expect(desktopPage.locator('[data-testid="home-panel"]')).toHaveCount(0);
  await expect(canvasSurface).toBeVisible();
  expect(
    await canvasSurface.evaluate(
      (element) => (element as HTMLElement & { __e2e2452?: string }).__e2e2452
    )
  ).toBe('kept-mounted');
});
