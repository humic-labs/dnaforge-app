import { test, expect, ensureWorkspaceSelected } from './base-fixtures';

test('@evidence keeps an unavailable assembly save visible without a popup', async ({
  desktopPage,
}) => {
  await ensureWorkspaceSelected(desktopPage);
  const id = await desktopPage.evaluate(() => {
    const store = window.__test!.getDesignStore();
    const id = store.createDesign('Recovery status');
    window.__test!.getCanvasStore().openWithSmartPlacement('design', id, 'Recovery status');
    return id;
  });
  await expect(desktopPage.getByTestId('design-save-status')).toHaveCount(1);
  await expect(desktopPage.getByTestId('design-save-status')).toContainText('Saving delayed');
  await desktopPage.getByTestId('design-save-status').locator('summary').click();
  await expect(desktopPage.getByTestId('design-save-status')).toContainText(
    'recoverable on this device'
  );
  await expect(desktopPage.getByRole('dialog')).toHaveCount(0);
  const saved = await desktopPage.evaluate(
    (id) => JSON.parse(localStorage.getItem(`waypoint-design-recovery-v1:${id}`)!),
    id
  );
  expect(saved).toMatchObject({
    pending: true,
    durable: true,
    design: { id, name: 'Recovery status' },
  });
});
