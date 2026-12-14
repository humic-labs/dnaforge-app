// @electron-lane linux
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const sequence = 'ACGTACGTACGTACGTACGTACGTACGTACGTACGTACGT';
const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'tabular-column-width-controls' });
    for (const [extension, delimiter] of [
      ['csv', ','],
      ['tsv', '\t'],
    ])
      writeFileSync(
        join(workspace.dir, `primers.${extension}`),
        `Name${delimiter}Sequence\nprimer-1${delimiter}${sequence}\n`
      );
    workspace.git('add .');
    workspace.git('commit -m "Seed primer table widths"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

for (const extension of ['csv', 'tsv']) {
  test(`@tripwire ${extension} column width controls drag, fit and survive restart without changing bytes`, async ({
    page,
    workspace,
    relaunchElectron,
  }) => {
    const filename = `primers.${extension}`;
    const before = readFileSync(join(workspace.dir, filename));
    const errors: string[] = [];
    const watch = (window: typeof page) => {
      window.on('pageerror', (error) => errors.push(error.message));
      window.on('console', (message) => {
        if (message.type() === 'error' && /table|file.?document|unhandled/i.test(message.text()))
          errors.push(message.text());
      });
      window.on('response', (response) => {
        if (response.status() >= 400 && /localhost|127\.0\.0\.1/.test(response.url()))
          errors.push(`${response.status()} ${response.url()}`);
      });
    };
    watch(page);
    const open = async (window: typeof page) => {
      await window
        .locator(`[data-testid="file-tree-item"][data-entry-name="${filename}"]`)
        .dblclick();
      await expect(window.getByTestId('tabular-file-viewer')).toBeVisible();
    };
    await open(page);
    const header = page.getByTestId('table-column-header-B');
    const handle = header.locator('[data-column-resize-handle]');
    await expect(handle).toBeVisible();
    await expect(page.getByTestId('table-grid').locator('[data-column-resize-handle]')).toHaveCount(
      2
    );
    await test.info().attach('csv-width-controls-before', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    const start = await header.boundingBox();
    const box = await handle.boundingBox();
    if (!box || !start) throw new Error('Resize boundary must be laid out');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(async () => Math.round((await header.boundingBox())?.width ?? 0))
      .toBe(Math.round(start.width + 80));
    await handle.dblclick();
    await expect
      .poll(async () => (await header.boundingBox())?.width ?? 0)
      .toBeGreaterThan(start.width + 80);
    const width = Math.round((await header.boundingBox())!.width);
    await expect(page.getByText(sequence, { exact: true })).toBeVisible();
    expect(readFileSync(join(workspace.dir, filename))).toEqual(before);
    await test.info().attach('csv-width-controls-after-fit', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    const reopened = await relaunchElectron();
    watch(reopened);
    await open(reopened);
    const restored = reopened.getByTestId('table-column-header-B');
    await expect(restored.locator('[data-column-resize-handle]')).toBeVisible();
    await expect
      .poll(async () => Math.round((await restored.boundingBox())?.width ?? 0))
      .toBe(width);
    await expect(reopened.getByText(sequence, { exact: true })).toBeVisible();
    expect(readFileSync(join(workspace.dir, filename))).toEqual(before);
    await test.info().attach('csv-width-controls-restarted', {
      body: await reopened.screenshot(),
      contentType: 'image/png',
    });
    await test.info().attach('csv-width-byte-preservation', {
      body: JSON.stringify({ filename, width, unchanged: true }),
      contentType: 'application/json',
    });
    expect(errors).toEqual([]);
  });
}
