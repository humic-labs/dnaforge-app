// @electron-lane linux
import { basename } from 'node:path';
import { expect, fileTreeItemByName, test as electronTest } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';

const test = electronTest.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'pdf-zoom-shortcuts',
      fixture: 'paperProtocolPdf',
      additionalFiles: ['paperReferenceGraphPdf'],
    });
    await use(workspace);
    workspace.cleanup();
  },
});

test('standard zoom shortcuts resize only the focused PDF and retain the reading page', async ({
  page,
  electronApp,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const pdfPath = workspace.files[0];
  if (!pdfPath) throw new Error('PDF shortcut fixture was not materialized');
  await fileTreeItemByName(page, basename(pdfPath)).dblclick();
  let pdfTabId: string | null = null;
  await expect
    .poll(
      async () => {
        pdfTabId = await page.evaluate((name) => {
          const canvas = window.__canvasStore.getState();
          const panel = canvas.panels[canvas.focusedPanelId!];
          const active = panel?.tabs.find((tab) => tab.id === panel.activeTabId);
          return active?.type === 'pdf' && active.entityId.split(/[\\/]/).pop() === name
            ? active.id
            : null;
        }, basename(pdfPath));
        return pdfTabId;
      },
      { message: 'the double-clicked PDF must become the focused tab' }
    )
    .not.toBeNull();
  const pdf = page.locator(`[id="tab-content-${pdfTabId}"]`).getByTestId('pdf-tab');
  await expect(pdf).toBeVisible();
  await pdf.getByRole('button', { name: 'Next page', exact: true }).click();
  const currentPage = pdf.getByLabel('Current PDF page');
  await expect(currentPage).toHaveValue('2');
  const canvas = pdf.locator('[data-pdf-page="2"] canvas');
  await assertCanvasHasContentEventually(page, 'pdf-tab', {
    canvasSelector: '[data-pdf-page="2"] canvas',
    minNonBackground: 100,
  });
  const originalWidth = Number(await canvas.getAttribute('width'));
  const native = await electronApp.browserWindow(page);
  const originalWindowZoom = await native.evaluate((window) => window.webContents.getZoomFactor());
  await test.info().attach('pdf-before-keyboard-zoom', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  await page.keyboard.press('ControlOrMeta+=');
  await expect(pdf.getByText('120%', { exact: true })).toBeVisible();
  await expect
    .poll(async () => Number(await canvas.getAttribute('width')))
    .toBeGreaterThan(originalWidth);
  await page.keyboard.press('ControlOrMeta+Shift+=');
  await expect(pdf.getByText('140%', { exact: true })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+-');
  await expect(pdf.getByText('120%', { exact: true })).toBeVisible();

  const otherPath = workspace.files[1];
  if (!otherPath) throw new Error('Second PDF shortcut fixture was not materialized');
  await fileTreeItemByName(page, basename(otherPath)).dblclick();
  await expect
    .poll(
      () =>
        page.evaluate((name) => {
          const canvas = window.__canvasStore.getState();
          const panel = canvas.panels[canvas.focusedPanelId!];
          const active = panel?.tabs.find((tab) => tab.id === panel.activeTabId);
          return active?.type === 'pdf' && active.entityId.split(/[\\/]/).pop() === name;
        }, basename(otherPath)),
      { message: 'the second double-clicked PDF must open before the first is reselected' }
    )
    .toBe(true);
  await page.locator(`[role="tab"][data-tab-id="${pdfTabId}"]`).click();
  await page.keyboard.press('ControlOrMeta+0');
  await expect(page.locator(`[role="tab"][data-tab-id="${pdfTabId}"]`)).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(pdf.getByText('100%', { exact: true })).toBeVisible();
  await expect(currentPage).toHaveValue('2');
  await expect.poll(async () => Number(await canvas.getAttribute('width'))).toBe(originalWidth);
  await expect(pdf.locator('[data-pdf-page="2"]')).toBeInViewport({ ratio: 0.02 });
  await assertCanvasHasContentEventually(page, 'pdf-tab', {
    canvasSelector: '[data-pdf-page="2"] canvas',
    minNonBackground: 100,
  });

  for (let count = 0; count < 10; count += 1) await page.keyboard.press('ControlOrMeta+-');
  await expect(pdf.getByText('50%', { exact: true })).toBeVisible();
  await expect(pdf.getByRole('button', { name: 'Zoom out', exact: true })).toBeDisabled();
  for (let count = 0; count < 12; count += 1) await page.keyboard.press('ControlOrMeta+=');
  await expect(pdf.getByText('250%', { exact: true })).toBeVisible();
  await expect(pdf.getByRole('button', { name: 'Zoom in', exact: true })).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+0');
  await expect(pdf.getByText('100%', { exact: true })).toBeVisible();

  const otherTabId = await page.evaluate((path) => {
    const canvas = window.__canvasStore.getState();
    const panelId = canvas.focusedPanelId!;
    const right = canvas.splitPanel(panelId, 'vertical');
    const id = canvas.openTab(right, { type: 'pdf', entityId: path, label: 'Other PDF' });
    canvas.focusPanel(panelId);
    return id;
  }, otherPath);
  const otherPdf = page.locator(`[id="tab-content-${otherTabId}"]`).getByTestId('pdf-tab');
  await expect(otherPdf).toBeVisible();
  await pdf.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+=');
  await expect(pdf.getByText('140%', { exact: true })).toBeVisible();
  await expect(otherPdf.getByText('100%', { exact: true })).toBeVisible();
  await otherPdf.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+=');
  await expect(otherPdf.getByText('140%', { exact: true })).toBeVisible();
  await expect(pdf.getByText('140%', { exact: true })).toBeVisible();
  expect(await native.evaluate((window) => window.webContents.getZoomFactor())).toBe(
    originalWindowZoom
  );
  await expect(page.getByTestId('pdf-tab-error')).toHaveCount(0);
  await expect(page.getByTestId('pdf-page-error')).toHaveCount(0);
  expect(errors).toEqual([]);
  await test.info().attach('pdf-after-keyboard-zoom', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});
