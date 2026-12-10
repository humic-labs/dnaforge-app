// @electron-lane linux
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';

test('damaged .dnas recovers a preserved copy with explicit unknown bases and reopens', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const original = readFileSync(
    join(
      __dirname,
      '../../test-fixtures/loose-sequences/S288C_YPRWdelta20_YPRWdelta20_genomic.dnas'
    )
  );
  const expected = original.toString('utf8').split('\n').slice(1).join('').replace('`', 'N');
  await page.waitForFunction(() => !!window.__test?.mountFolderInPlace);
  const root = await page.evaluate(async () => {
    const project = await window.electronAPI.workspace.createEmptyWorkspace({
      name: 'Damaged sequence recovery',
    });
    window.__test.closeAllTabs();
    return project.rootPath;
  });
  const source = join(root, 'damaged.dnas');
  writeFileSync(source, original);
  await page.evaluate(async (path) => {
    await window.__test.mountFolderInPlace(path);
    await window.__test.waitForWorkspaceReconcileIdle(path);
  }, root);
  await page
    .locator(`[data-testid="file-tree-item"][data-entry-path="${source}"]`)
    .first()
    .dblclick();
  await expect(page.getByTestId('sequence-error')).toContainText('Invalid sequence character');
  const recover = page.getByTestId('loose-sequence-package-recover');
  await expect(recover).toBeVisible();
  await expect(page.getByTestId('loose-sequence-package-notice')).toContainText('N');
  await testInfo.attach('before-recovery', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await recover.click();
  const pkg = join(root, 'damaged recovered');
  await expect.poll(() => existsSync(join(pkg, '.forge/plasmid.json'))).toBe(true);
  const meta = JSON.parse(readFileSync(join(pkg, '.forge/plasmid.json'), 'utf8'));
  expect(readFileSync(source)).toEqual(original);
  const evidence = meta.members.find(
    (member: { role: string }) => member.role === 'evidence-input'
  );
  expect(readFileSync(join(pkg, evidence.path))).toEqual(original);
  expect(readFileSync(join(pkg, meta.product.file), 'utf8')).toContain('Recovered unknown base');
  const readOpened = () =>
    page.evaluate(() => {
      const panels = window.__test.getCanvasStore().panels;
      const tabs = Object.values(panels).flatMap((panel) => panel.tabs);
      const tab = tabs.find((candidate) => candidate.type === 'sequence');
      return tab
        ? window.__test.getSequenceStore().getSequence(tab.entityId)?.sequence?.toUpperCase()
        : null;
    });
  await expect.poll(readOpened).toBe(expected);
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await expect(page.getByTestId('sequence-error')).toHaveCount(0);
  await assertCanvasHasContentEventually(page, 'sequence-viewer-container', {
    minNonBackground: 100,
  });
  await page.evaluate(() => window.__test.closeAllTabs());
  await page.locator(`[data-testid="file-tree-item"][data-entry-path="${pkg}"]`).first().dblclick();
  await expect.poll(readOpened).toBe(expected);
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await expect(page.getByTestId('sequence-error')).toHaveCount(0);
  expect(readFileSync(source)).toEqual(original);
  expect(errors).toEqual([]);
  await testInfo.attach('after-reopen', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await testInfo.attach('recovery-state', {
    body: JSON.stringify({ expected, meta, errors }),
    contentType: 'application/json',
  });
});
