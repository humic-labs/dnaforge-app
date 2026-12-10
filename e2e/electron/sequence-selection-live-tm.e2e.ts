// @electron-lane linux
import { basename } from 'node:path';
import {
  test as base,
  expect,
  fileTreeItemByName,
  resolveSequenceDocumentId,
} from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { scrollWrapToPosition, wrapNucleotidePoints } from '../helpers/wrap-viewer';
import { calculateTmNN } from '../../apps/desktop/src/features/design/algorithms/tm-calculator';

const test = base.extend<{ workspace: TestWorkspace }>({
  workspace: async ({ browserName: _browserName }, use) => {
    const workspace = createTestWorkspace({
      name: 'sequence-selection-live-tm',
      fixture: 'linearSfgfpCds',
    });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('selection Tm updates while the mouse stays down through extension, shrink and reverse drag', async ({
  page,
  workspace,
}) => {
  await page.evaluate(() => Reflect.set(window, '__canvasDrawnRowDiagnostics', true));
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
  await page.getByTestId('sequence-renderer-visibility-sequence').click();
  await expect(page.getByTestId('sequence-wrap-mode')).toBeVisible();
  await scrollWrapToPosition(page, 30);
  const sequence = await page.evaluate(
    (id) => window.__test!.getSequenceStore().sequences[id].sequence,
    documentId
  );
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const positions = [30, 45, 55, 38, 18];
  const points = await wrapNucleotidePoints(page, positions);
  const box = await page.getByTestId('sequence-canvas-interactive').boundingBox();
  if (!box) throw new Error('Sequence canvas has no visible bounds');
  const point = (index: number) => ({ x: box.x + points[index].x, y: box.y + points[index].y });
  const readSelection = () =>
    page.evaluate((id) => window.__test!.sequenceSelection[id].getSelection(), documentId);
  const screenshots: Array<{ name: string; body: Buffer }> = [];
  const readouts: Array<{ start: number; end: number; length: number; tm: string | null }> = [];

  await page.mouse.move(point(0).x, point(0).y);
  await page.mouse.down();
  try {
    for (let index = 1; index < positions.length; index++) {
      await page.mouse.move(point(index).x, point(index).y, { steps: 6 });
      const start = Math.min(positions[0], positions[index]) - 1;
      const end =
        Math.max(positions[0], positions[index]) - (positions[index] < positions[0] ? 2 : 1);
      const bases = sequence.slice(start, end + 1);
      const expectedTm = `${Math.round(calculateTmNN(bases, { primerConc: 500 }))}°C`;
      await expect(page.getByTestId('selection-tm')).toHaveText(expectedTm);
      await expect(page.getByTestId('selection-length')).toHaveText(`${bases.length} bp`);
      expect((await readSelection()).kind).not.toBe('range');
      expect(await page.getByTestId('sequence-error').count()).toBe(0);
      readouts.push({
        start,
        end,
        length: bases.length,
        tm: await page.getByTestId('selection-tm').textContent(),
      });
      screenshots.push({ name: `held-drag-${index}`, body: await page.screenshot() });
    }
  } finally {
    await page.mouse.up();
    for (const screenshot of screenshots) {
      await test
        .info()
        .attach(screenshot.name, { body: screenshot.body, contentType: 'image/png' });
    }
    await test.info().attach('held-drag-readouts', {
      body: JSON.stringify(readouts, null, 2),
      contentType: 'application/json',
    });
  }

  await expect.poll(readSelection).toMatchObject({ kind: 'range', start: 17, end: 28 });
  await expect(page.getByTestId('selection-length')).toHaveText('12 bp');
  await expect(page.getByTestId('selection-tm')).toHaveText(
    `${Math.round(calculateTmNN(sequence.slice(17, 29), { primerConc: 500 }))}°C`
  );
  expect(errors).toEqual([]);
  await test
    .info()
    .attach('released-selection', { body: await page.screenshot(), contentType: 'image/png' });
});
