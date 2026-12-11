// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import type { Page } from '@playwright/test';
import { setWorkspaceSyncRoleFixture } from './helpers/native-fixture-sql';

async function publishActualStatus(page: Page, uuid: string) {
  return page.evaluate(
    (workspaceUuid) =>
      new Promise<{
        sequence: number;
        role: string | null;
      }>((resolve) => {
        const release: { stop?: () => void } = {};
        let delivered = false;
        const unsubscribe = window.electronAPI.cloudSync.subscribeStatus(workspaceUuid, (event) => {
          delivered = true;
          release.stop?.();
          resolve({ sequence: event.sequence, role: event.status.accessRole });
        });
        release.stop = unsubscribe;
        if (delivered) unsubscribe();
      }),
    uuid
  );
}

test('live viewer UI follows native role promotion and demotion without reopening a sequence', async ({
  page,
  electronApp,
}, info) => {
  await page.waitForFunction(() => {
    const scenarios: unknown = Reflect.get(window, '__scenarios');
    return (
      typeof scenarios === 'object' &&
      scenarios !== null &&
      'applyDevScenarioPreset' in scenarios &&
      typeof scenarios.applyDevScenarioPreset === 'function'
    );
  });
  const root = await page.evaluate(async () => {
    const scenarios: unknown = Reflect.get(window, '__scenarios');
    if (
      typeof scenarios !== 'object' ||
      scenarios === null ||
      !('applyDevScenarioPreset' in scenarios) ||
      typeof scenarios.applyDevScenarioPreset !== 'function'
    ) {
      throw new Error('Native product scenario factory is unavailable');
    }
    await scenarios.applyDevScenarioPreset('sequence-package-metadata');
    const folders = window.__workspaceStore
      .getState()
      .folders.filter((folder) => folder.name === 'sequence-metadata');
    if (folders.length !== 1) throw new Error('Expected exactly one owned metadata project');
    return folders[0].path;
  });
  const [owner] = await page.evaluate(
    (path) =>
      window.electronAPI.db.select<Array<{ id: number; repo_uuid: string | null }>>(
        'SELECT id, repo_uuid FROM workspaces WHERE path = ?',
        [path]
      ),
    root
  );
  if (!owner?.repo_uuid) throw new Error('Product project has no canonical UUID');
  const uuid = owner.repo_uuid;
  const packageRoot = join(root, 'sequences', 'pUC19-package');
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const productPath = join(packageRoot, 'physical-pUC19.gb');
  const marker = readFileSync(markerPath, 'utf8');
  const product = readFileSync(productPath, 'utf8');
  const create = page.locator(
    `[data-testid="project-root-create-button"][data-project-path=${JSON.stringify(root)}]`
  );
  const drawer = page.getByTestId('sequence-metadata-drawer');
  await expect(drawer).toBeVisible();
  const rename = drawer.getByTestId('sequence-metadata-rename-button');
  await expect(rename).toBeEnabled();
  const selectedTab = await page.getByRole('tab', { selected: true }).getAttribute('data-tab-id');
  expect(selectedTab).toBeTruthy();
  const receipts: Array<{ sequence: number; role: string | null }> = [];
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceId: owner.id,
    role: 'viewer',
    ownerAccountId: 'synthetic-viewer',
    sharedWithOthers: true,
  });
  try {
    await page.evaluate(() => window.__workspaceStore.getState().bumpFileTreeRefresh());
    receipts.push(await publishActualStatus(page, uuid));
    await expect(rename).toHaveCount(0);
    await expect(drawer.getByTestId('sequence-metadata-name')).toHaveText('pUC19 sequence');
    await expect(create).toHaveCount(0);
    await expect(drawer.getByTestId('sequence-metadata-read-only')).toContainText('view-only');
    await expect(page.getByTestId('sequence-edit-button')).toHaveCount(0);
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    expect(readFileSync(markerPath, 'utf8')).toBe(marker);
    expect(readFileSync(productPath, 'utf8')).toBe(product);
    await setWorkspaceSyncRoleFixture(electronApp, { workspaceId: owner.id, role: 'editor' });
    receipts.push(await publishActualStatus(page, uuid));
    await expect(rename).toBeEnabled();
    await expect(create).toBeVisible();
    await expect(page.getByTestId('sequence-edit-button')).toBeVisible();
    await drawer.getByRole('button', { name: 'Edit Topology', exact: true }).click();
    await page.getByRole('option', { name: 'Linear', exact: true }).click();
    const updateEntity = drawer.getByTestId('sequence-metadata-save');
    await expect(updateEntity).toBeEnabled();
    await rename.click();
    const name = drawer.getByTestId('sequence-metadata-name');
    await expect(name).toBeEditable();
    await name.fill('Retained unsaved viewer transition');
    await setWorkspaceSyncRoleFixture(electronApp, { workspaceId: owner.id, role: 'viewer' });
    receipts.push(await publishActualStatus(page, uuid));
    const nameError = drawer.getByRole('group', { name: 'Name save error' });
    await expect(nameError).toContainText('Editing is unavailable for this record.');
    await expect(nameError.getByRole('button', { name: 'Retry Name', exact: true })).toBeDisabled();
    await expect(rename).toBeDisabled();
    await expect(create).toHaveCount(0);
    await expect(rename).toContainText('Retained unsaved viewer transition');
    await expect(updateEntity).toBeDisabled();
    await expect(drawer.getByRole('button', { name: 'Edit Topology', exact: true })).toHaveText(
      'Linear'
    );
    expect(readFileSync(markerPath, 'utf8')).toBe(marker);
    expect(readFileSync(productPath, 'utf8')).toBe(product);
    expect(await page.getByRole('tab', { selected: true }).getAttribute('data-tab-id')).toBe(
      selectedTab
    );
    await info.attach(
      'live-viewer-ui.json',
      jsonAttachment({
        scope:
          'Actual own-profile SQLite role projection, main status publisher, preload event handoff and open native Sequence/Metadata UI; no external Cloud authorization or complete write enforcement claim',
        workspaceUuid: uuid,
        receipts,
        unchangedMarker: true,
        unchangedProduct: true,
        retainedDraft: true,
        retainedEntityTopologyDraft: true,
        sameOpenTab: true,
      })
    );
  } finally {
    await setWorkspaceSyncRoleFixture(electronApp, { workspaceId: owner.id, role: null });
    await publishActualStatus(page, uuid);
  }
});
