import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureWorkspaceSelected, expect, test, type Page } from './base-fixtures';
import { scrollWrapToPosition, wrapNucleotidePoint } from '../helpers/wrap-viewer';

const sourcePath = '/mock/test/workspace/e2e3153-primer-template.gb';
const content = readFileSync(
  join(process.cwd(), 'test-fixtures/sequences/circular/pUC19.gb'),
  'utf8'
);

async function openPrimerPane(page: Page) {
  await ensureWorkspaceSelected(page);
  const documentId = await page.evaluate(
    async ({ sourcePath, content }) => {
      window.__mockUtils!.setMockFileContent(sourcePath, content);
      const opened = await window.__test!.openFileAndGetDocument(sourcePath);
      if (!opened) throw new Error('Primer template did not open');
      return opened.documentId;
    },
    { sourcePath, content }
  );
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible();
  await scrollWrapToPosition(page, 400);
  await page.waitForFunction((id) => !!window.__test?.sequenceSelection?.[id], documentId);
  await page.evaluate((id) => {
    window.__test!.sequenceSelection[id].setSelection({ kind: 'range', start: 385, end: 413 });
  }, documentId);
  const position = await wrapNucleotidePoint(page, 400);
  await page.getByTestId('sequence-canvas-interactive').click({ button: 'right', position });
  await page
    .getByRole('menuitem', { name: 'Create Forward Primer →', exact: true })
    .dispatchEvent('mousedown');
  await expect(page.getByTestId('primer-creation-form')).toBeVisible();
}

test('@evidence primer controls stay inside their allocated space as the pane resizes', async ({
  desktopPage: page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openPrimerPane(page);
  const handle = page.getByTestId('drawer-drag-handle');

  for (const width of [250, 550]) {
    const box = await handle.boundingBox();
    if (!box) throw new Error('Primer resize handle is missing');
    const currentWidth = await handle.evaluate(
      (element) => element.parentElement!.getBoundingClientRect().width
    );
    await page.mouse.move(box.x + box.width / 2, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + currentWidth - width, box.y + 40, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(() =>
        handle.evaluate((element) => element.parentElement!.getBoundingClientRect().width)
      )
      .toBe(width);

    const geometry = await page.getByTestId('primer-length-input').evaluate((input) => {
      const field = input.parentElement!;
      const cell = field.parentElement!.getBoundingClientRect();
      const controls = Array.from(field.querySelectorAll('input, button')).map((element) =>
        element.getBoundingClientRect()
      );
      const form = document.querySelector<HTMLElement>('[data-testid="primer-creation-form"]')!;
      return {
        cellLeft: cell.left,
        cellRight: cell.right,
        controlsLeft: Math.min(...controls.map((rect) => rect.left)),
        controlsRight: Math.max(...controls.map((rect) => rect.right)),
        formWidth: form.clientWidth,
        contentWidth: form.scrollWidth,
      };
    });
    expect(geometry.controlsLeft).toBeGreaterThanOrEqual(geometry.cellLeft);
    expect(geometry.controlsRight).toBeLessThanOrEqual(geometry.cellRight);
    expect(geometry.contentWidth).toBeLessThanOrEqual(geometry.formWidth);
  }

  const input = page.getByTestId('primer-length-input');
  await input.fill('40');
  await input.press('Enter');
  await expect(input).toHaveValue('40');
  await expect(page.getByText('Exact match to template', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Add schema field')).toHaveCount(0);
  await page.getByLabel('Vendor', { exact: true }).fill('IDT');
  await expect(page.getByLabel('Vendor', { exact: true })).toHaveValue('IDT');
  await expect(page.getByLabel('Notes', { exact: true })).toHaveValue('');
  expect(errors).toEqual([]);
});
