// @electron-lane linux
import { pngAttachment } from '../helpers/test-attachments';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import {
  readMetadataSetupOperation,
  setMetadataProjectAccess,
} from './helpers/metadata-project-access';

test('native project access setup survives collection while its reply is pending', async ({
  page,
  electronApp,
}) => {
  await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
  const root = await page.evaluate(async () => {
    const scenarios = window.__scenarios;
    if (!scenarios) throw new Error('The native scenario bridge is unavailable.');
    await scenarios.applyDevScenarioPreset('sequence-package-metadata');
    return window.__workspaceStore
      .getState()
      .folders.find((folder) => folder.name === 'sequence-metadata')?.path;
  });
  if (!root) throw new Error('The native sequence metadata project did not mount.');
  const drawer = page.getByTestId('sequence-metadata-drawer');
  await expect(drawer).toBeVisible();
  const packageRoot = join(root, 'sequences', 'pUC19-package');
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const productPath = join(packageRoot, 'physical-pUC19.gb');
  const marker = readFileSync(markerPath, 'utf8');
  const product = readFileSync(productPath, 'utf8');
  const cases = [
    { access: 'reference', archived: false },
    { access: 'writable', archived: false },
    { access: 'writable', archived: true },
    { access: 'writable', archived: false },
    { access: 'reference', archived: false },
    { access: 'writable', archived: false },
  ] as const;
  for (const { access, archived } of cases) {
    const pending = setMetadataProjectAccess(
      electronApp,
      page,
      root,
      access,
      archived,
      async (operationId) => {
        const expected = { state: 'pending', nativeReplyPending: true, retainedPromise: true };
        expect(await readMetadataSetupOperation(page, operationId)).toEqual(expected);
        await page.requestGC();
        expect(await readMetadataSetupOperation(page, operationId)).toEqual(expected);
      }
    );
    void pending.catch(() => undefined);
    await pending;
    const notice = drawer.getByTestId('sequence-metadata-read-only');
    const saved = await page.evaluate(async (path) => {
      const rows = await window.electronAPI.db.select<
        Array<{ access_mode: string; archived_at: number | null }>
      >('SELECT access_mode, archived_at FROM workspaces WHERE path = ?', [path]);
      return rows[0] ?? null;
    }, root);
    if (archived) {
      await test.info().attach('archived-project-row', {
        body: Buffer.from(JSON.stringify(saved)),
        contentType: 'application/json',
      });
      await test.info().attach('archived-drawer', pngAttachment(await page.screenshot()));
    }
    if (archived || access === 'reference') {
      await expect(notice).toContainText(archived ? 'archive' : 'reference folder');
      await expect(drawer.getByRole('button', { name: 'Edit Description' })).toHaveCount(0);
    } else {
      await expect(notice).toHaveCount(0);
      await expect(drawer.getByRole('button', { name: 'Edit Description' })).toBeEnabled();
    }
    expect(saved?.access_mode).toBe(access);
    expect(saved?.archived_at === null).toBe(!archived);
    expect(readFileSync(markerPath, 'utf8')).toBe(marker);
    expect(readFileSync(productPath, 'utf8')).toBe(product);
  }
});
