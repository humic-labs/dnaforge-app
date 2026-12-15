// @electron-lane linux

import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { readLimsEntityAndHistorySnapshot } from './helpers/lims-audit-oracle';
import { collectLimsRuntimeFailures } from './lims-shared';

test('a saved Registry strain survives 100 actual projection ticks with unchanged identity, home and history', async ({
  page,
  workspace,
  electronApp,
}) => {
  test.setTimeout(120_000);
  const failures = collectLimsRuntimeFailures(page);
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'Strains' }).click();
  await page
    .getByRole('menu', { name: 'Strains actions' })
    .getByRole('menuitem', { name: 'Create' })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Create strain' });
  await dialog.getByRole('button', { name: basename(workspace.dir) }).click();
  await dialog.getByTestId('strain-name-input').fill('Projection replay strain');
  await dialog.getByTestId('strain-field-genotypeCanonical').fill('recA1 endA1');
  await test
    .info()
    .attach('create-action', { body: await page.screenshot(), contentType: 'image/png' });
  await dialog.getByRole('button', { name: 'Create strain' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('lims-registry-preview')).toContainText('Projection replay strain');
  const files = readdirSync(workspace.dir).filter((name) => name.endsWith('.entity.json'));
  expect(files).toHaveLength(1);
  const path = join(workspace.dir, files[0]);
  const bytes = readFileSync(path);
  const artifact = JSON.parse(bytes.toString()) as { id: string };
  const before = await readLimsEntityAndHistorySnapshot(electronApp, [artifact.id]);
  expect(before.rows).toHaveLength(1);
  expect(before.rows[0].workspace_id).toBeTruthy();
  const replay = await page.evaluate(async (root) => {
    const started = Date.now();
    for (let tick = 0; tick < 100; tick += 1)
      await window.__test.reconcileWorkspaceRootForTest(root);
    return { ticks: 100, elapsedMs: Date.now() - started };
  }, workspace.dir);
  const after = await readLimsEntityAndHistorySnapshot(electronApp, [artifact.id]);
  expect(after).toEqual(before);
  expect(readFileSync(path)).toEqual(bytes);
  expect(readdirSync(workspace.dir).filter((name) => name.endsWith('.entity.json'))).toEqual(files);
  await expect(page.getByTestId('lims-registry-preview')).toContainText('Projection replay strain');
  expect(failures).toEqual([]);
  await test.info().attach('projection-replay', {
    body: JSON.stringify({ replay, before, after, failures }),
    contentType: 'application/json',
  });
  await test
    .info()
    .attach('registry-result', { body: await page.screenshot(), contentType: 'image/png' });
});
