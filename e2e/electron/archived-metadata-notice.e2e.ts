// @electron-lane linux
import { test, expect } from './electron-fixtures';
import {
  readMetadataSetupOperation,
  setMetadataProjectAccess,
} from './helpers/metadata-project-access';

test('archived project metadata drawer shows the read-only archive notice', async ({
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
  const cases = [
    { access: 'reference', archived: false },
    { access: 'writable', archived: false },
    { access: 'writable', archived: true },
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
    if (archived) {
      const saved = await page.evaluate(async (path) => {
        const rows = await window.electronAPI.db.select<
          Array<{ access_mode: string; archived_at: number | null }>
        >('SELECT access_mode, archived_at FROM workspaces WHERE path = ?', [path]);
        return rows[0] ?? null;
      }, root);
      await test.info().attach('archived-project-row', {
        body: Buffer.from(JSON.stringify(saved)),
        contentType: 'application/json',
      });
      await test.info().attach('archived-drawer', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await expect(notice).toContainText('archive');
      await expect(drawer.getByRole('button', { name: 'Edit Description' })).toHaveCount(0);
    } else if (access === 'reference') {
      await expect(notice).toContainText('reference folder');
      await expect(drawer.getByRole('button', { name: 'Edit Description' })).toHaveCount(0);
    } else {
      await expect(notice).toHaveCount(0);
      await expect(drawer.getByRole('button', { name: 'Edit Description' })).toBeEnabled();
    }
  }
});
