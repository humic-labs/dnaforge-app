import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { expect as baseExpect } from '@playwright/test';
import { runTableJourney } from './lib/native-table-journey.mjs';

const expect = baseExpect.configure({ timeout: 60_000 });

const { values } = parseArgs({ options: { out: { type: 'string' } } });
assert.ok(values.out, 'Use --out with a new durable evidence directory');
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
const workspaceRoot = join(out, 'workspace');
mkdirSync(workspaceRoot, { recursive: true });

const receipt = await runTableJourney({ out, workspaceRoot }, checkTableFiles);
console.log(`TABLE_FILES_${receipt.status.toUpperCase()} ${join(out, 'receipt.json')}`);
if (receipt.error) console.error(receipt.error);

async function checkTableFiles({ page, capture, receipt, modifier }) {
  await page.evaluate((path) => window.__test.mountFolderInPlace(path), workspaceRoot);
  const title = 'Referenceable table acceptance';
  const packageRoot = join(workspaceRoot, title);
  const headPath = join(packageRoot, '.forge', 'table.json');
  receipt.packageRoot = packageRoot;
  receipt.headPath = headPath;
  const project = page.locator(`[data-workspace-root-path=${JSON.stringify(workspaceRoot)}]`);
  if (!(await project.isVisible())) await page.getByTestId('files-button').click();
  const entry = project.locator(`[data-entry-path=${JSON.stringify(workspaceRoot)}]`);
  await expect(entry).toBeVisible();
  if ((await entry.getAttribute('aria-expanded')) === 'false') await entry.click();
  await capture('files-before-table');
  const previousTabs = await page.evaluate(() =>
    Object.values(window.__test.getCanvasStore().panels).flatMap((panel) =>
      panel.tabs.map((tab) => tab.id)
    )
  );
  await entry.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New…', exact: true }).hover();
  await page
    .getByTestId('explorer-add-picker')
    .getByRole('menuitem', { name: 'Table', exact: true })
    .click();
  await page
    .getByRole('menu', { name: 'Table actions', exact: true })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  const name = project.getByTestId('file-tree-rename-input');
  await expect(name).toBeFocused();
  await name.fill(title);
  await name.press('Enter');
  await expect(name).toHaveCount(0);
  await expect
    .poll(async () =>
      page.evaluate(
        (previous) =>
          Object.values(window.__test.getCanvasStore().panels)
            .flatMap((panel) => panel.tabs)
            .some(
              (tab) =>
                tab.type === 'table' &&
                !previous.includes(tab.id) &&
                tab.tableDocument?.backing.kind === 'rich-file'
            ),
        previousTabs
      )
    )
    .toBe(true);
  const createdTab = await page.evaluate(
    (previous) =>
      Object.values(window.__test.getCanvasStore().panels)
        .flatMap((panel) => panel.tabs)
        .find((tab) => tab.type === 'table' && !previous.includes(tab.id)),
    previousTabs
  );
  assert.ok(createdTab, 'A new independent table tab must exist');
  receipt.tab = createdTab;
  const grid = page
    .getByTestId(`tab-content-container-${createdTab.entityId}`)
    .getByTestId('table-grid');
  await expect(grid).toHaveCount(1);
  await expect(grid).not.toHaveAttribute('data-read-only', 'true');
  const inspect = () =>
    page.evaluate(
      async (path) =>
        (await import('/src/platform/index.ts')).platform().fs.fileDocument({
          target: { path },
          projection: 'document',
          operation: { kind: 'inspect' },
        }),
      headPath
    );
  await expect.poll(async () => (await inspect()).ready).toBe(true);
  const baseline = await inspect();
  receipt.before = baseline;
  assert.equal(baseline.tableDocument.status, 'active');
  const originalHeadBytes = readFileSync(headPath, 'utf8');
  const originalHead = JSON.parse(originalHeadBytes);
  writeFileSync(join(out, 'created-head.json'), originalHeadBytes);
  await capture('created-table-open', { tableId: originalHead.id });
  const cell = grid.locator('[data-cell-position="0,0"]');
  await cell.dblclick();
  await cell.locator('input').fill('durable-referenceable-table');
  await page.keyboard.press('Enter');
  await expect(cell).toHaveText('durable-referenceable-table');
  await expect.poll(async () => (await inspect()).dirty).toBe(true);
  await page.keyboard.press(`${modifier}+S`);
  await expect
    .poll(async () => {
      const snapshot = await inspect();
      return (
        !snapshot.dirty &&
        !snapshot.saving &&
        JSON.parse(snapshot.content).snapshot.data.cells[0][0].value
      );
    })
    .toBe('durable-referenceable-table');
  const saved = await inspect();
  receipt.saved = saved;
  const savedBytes = readFileSync(headPath, 'utf8');
  const head = JSON.parse(savedBytes);
  assert.equal(head.id, originalHead.id);
  assert.equal(head.snapshot.data.cells[0][0].value, 'durable-referenceable-table');
  const immutable = readFileSync(
    join(packageRoot, '.forge', 'table-revisions', `${head.snapshotSha256}.json`),
    'utf8'
  );
  assert.deepEqual(JSON.parse(immutable), head.snapshot);
  assert.equal(createHash('sha256').update(immutable).digest('hex'), head.snapshotSha256);
  writeFileSync(join(out, 'saved-head.json'), savedBytes);
  writeFileSync(join(out, 'saved-snapshot.json'), immutable);
  await capture('table-saved', {
    documentId: saved.documentId,
    tableId: head.id,
    snapshotSha256: head.snapshotSha256,
  });
  await page.getByTestId(`tab-close-${createdTab.id}`).click();
  await expect(page.getByTestId(`tab-close-${createdTab.id}`)).toHaveCount(0);
  const tableEntry = project.locator(`[data-entry-path=${JSON.stringify(packageRoot)}]`);
  await expect(tableEntry).toBeVisible();
  await tableEntry.dblclick();
  await expect(grid).toHaveCount(1);
  await expect(grid.locator('[data-cell-position="0,0"]')).toHaveText(
    'durable-referenceable-table'
  );
  await expect(grid).not.toHaveAttribute('data-read-only', 'true');
  assert.equal((await inspect()).documentId, saved.documentId);
  assert.equal(readFileSync(headPath, 'utf8'), savedBytes);
  await capture('table-reopened-from-files');
  assert.deepEqual(receipt.pageErrors, []);
  assert.deepEqual(receipt.consoleErrors, []);
}
