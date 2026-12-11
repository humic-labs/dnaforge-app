// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, fileTreeItemByName } from './electron-fixtures';

async function draftName(page: Page, id: string): Promise<string | undefined> {
  return page.evaluate((id) => window.__test!.getDesignStore().designs[id]?.name, id);
}

test('closing an assembly whose save is failing asks first and discarding restores the saved version across file-tree reopening and Electron restart', async ({
  page,
  workspace,
  relaunchElectron,
  electronApp,
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.evaluate(async (workspaceRoot) => {
    await window.__test!.createAssemblyArtifact({
      workspaceRoot,
      parentPath: workspaceRoot,
      artifactTitle: 'Recovery A',
      artifactFileName: 'Recovery A.wpdesign.json',
    });
  }, workspace.dir);
  const path = join(workspace.dir, 'Recovery A.wpdesign.json');
  const id = await page.evaluate(() => window.__test!.getDesignStore().activeDesignId!);
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  await expect.poll(() => JSON.parse(readFileSync(path, 'utf8')).design?.name).toBe('Recovery A');
  await expect
    .poll(() => page.evaluate((id) => window.__test!.hasPendingDesignArtifactMirror(id), id))
    .toBe(false);
  const baselineToasts = await page.locator('[data-testid="toast"]').count();
  const mode = statSync(workspace.dir).mode;
  chmodSync(workspace.dir, 0o500);
  try {
    await page.getByTestId('design-rename-button').click();
    await page.getByTestId('design-name-input').fill('Recovery B');
    await page.getByTestId('design-name-input').press('Enter');
    await expect(page.getByTestId('design-save-status')).toHaveText(/Saving delayed/);
    expect(JSON.parse(readFileSync(path, 'utf8')).design.name).toBe('Recovery A');
    expect(await draftName(page, id)).toBe('Recovery B');
    const tab = page.getByRole('tab', { name: /Recovery B/ });
    const dialog = page.getByRole('dialog');

    await tab.getByRole('button', { name: /Close/ }).click();
    await expect(dialog).toContainText('Do you want to save changes?');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(tab).toBeVisible();
    await expect(page.getByTestId('design-save-status')).toHaveCount(1);
    expect(await draftName(page, id)).toBe('Recovery B');
    expect(JSON.parse(readFileSync(path, 'utf8')).design.name).toBe('Recovery A');

    await tab.getByRole('button', { name: /Close/ }).click();
    await expect(dialog).toContainText('Do you want to save changes?');
    await dialog.getByRole('button', { name: "Don't Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(tab).toHaveCount(0);
    await expect.poll(() => draftName(page, id)).toBe('Recovery A');
    await expect
      .poll(() => page.evaluate((id) => window.__test!.hasPendingDesignArtifactMirror(id), id))
      .toBe(false);

    await fileTreeItemByName(page, 'Recovery A.wpdesign.json').dblclick();
    await expect.poll(() => draftName(page, id)).toBe('Recovery A');
    await expect(page.getByRole('tab', { name: /Recovery A/ })).toBeVisible();
    await expect(page.getByTestId('design-save-status')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await page.locator('[data-testid="toast"]').count()).toBe(baselineToasts);
    expect(
      await electronApp.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              __waypointTest: { getDirtyState: () => { hasDirtyWork: boolean } };
            }
          ).__waypointTest.getDirtyState().hasDirtyWork
      )
    ).toBe(false);

    const restarted = await relaunchElectron();
    restarted.on('pageerror', (error) => errors.push(error.message));
    await expect.poll(() => draftName(restarted, id)).toBe('Recovery A');
    expect(JSON.parse(readFileSync(path, 'utf8')).design.name).toBe('Recovery A');
    chmodSync(workspace.dir, mode);
    await restarted.evaluate(() =>
      window.dispatchEvent(new Event('waypoint:workspace-files-changed'))
    );
    await expect
      .poll(() => restarted.evaluate((id) => window.__test!.hasPendingDesignArtifactMirror(id), id))
      .toBe(false);
    expect(JSON.parse(readFileSync(path, 'utf8')).design.name).toBe('Recovery A');
    await expect(restarted.getByTestId('design-save-status')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    chmodSync(workspace.dir, mode);
  }
});

async function createDraft(page: Page, workspaceRoot: string, name: string) {
  await page.evaluate(
    async ({ workspaceRoot, name }) => {
      await window.__test!.createAssemblyArtifact({
        workspaceRoot,
        parentPath: workspaceRoot,
        artifactTitle: name,
        artifactFileName: `${name}.wpdesign.json`,
      });
    },
    { workspaceRoot, name }
  );
  const path = join(workspaceRoot, `${name}.wpdesign.json`);
  const id = await page.evaluate(() => window.__test!.getDesignStore().activeDesignId!);
  await expect.poll(() => JSON.parse(readFileSync(path, 'utf8')).design?.name).toBe(name);
  await expect
    .poll(() => page.evaluate((id) => window.__test!.hasPendingDesignArtifactMirror(id), id))
    .toBe(false);
  return { path, id };
}

async function renameDraft(page: Page, name: string) {
  await page.getByTestId('design-rename-button').click();
  await page.getByTestId('design-name-input').fill(name);
  await page.getByTestId('design-name-input').press('Enter');
}

test('published assembly Save shortcut drains a failed mirror and survives a cold process reopen', async ({
  page,
  workspace,
  electronApp,
  relaunchElectron,
}, testInfo) => {
  const { path, id } = await createDraft(page, workspace.dir, 'Explicit Save A');
  const mode = statSync(workspace.dir).mode;
  const initialProcess = electronApp.process();
  try {
    chmodSync(workspace.dir, 0o500);
    await renameDraft(page, 'Explicit Save B');
    await expect(page.getByTestId('design-save-status')).toContainText('Saving delayed');
    expect(JSON.parse(readFileSync(path, 'utf8')).design.name).toBe('Explicit Save A');
    const tabId = await page.evaluate((id) => {
      const tabs = Object.values(window.__test!.getCanvasStore().panels).flatMap(
        (panel) => panel.tabs
      );
      return tabs.find((tab) => tab.type === 'design' && tab.entityId === id)?.id;
    }, id);
    expect(tabId).toBeTruthy();
    const commandState = () =>
      page.evaluate(() => {
        const debug: unknown = Reflect.get(window, '__waypointCommandDebug');
        if (typeof debug !== 'function') throw new Error('The command registry is unavailable.');
        return debug() as {
          lastCommand: { command: string; handled: boolean; blocked: boolean } | null;
          keyboardEventCount: number;
          lastKeyboardEvent: { key: string; matchedCommand: string | null } | null;
        };
      });
    const beforeSave = await commandState();
    expect(beforeSave.keyboardEventCount).toEqual(expect.any(Number));
    expect(
      await page.evaluate(() => {
        const canvas = window.__test!.getCanvasStore();
        return canvas.panels[canvas.focusedPanelId]?.activeTabId;
      })
    ).toBe(tabId);
    chmodSync(workspace.dir, mode);
    await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+s`);
    await expect
      .poll(() => commandState())
      .toMatchObject({
        lastKeyboardEvent: { key: 's', matchedCommand: 'file.save' },
        lastCommand: { command: 'file.save', handled: true, blocked: false },
      });
    expect((await commandState()).keyboardEventCount).toBeGreaterThan(
      beforeSave.keyboardEventCount
    );
    await expect
      .poll(() =>
        page.evaluate((tabId) => {
          const tab = Object.values(window.__test!.getCanvasStore().panels)
            .flatMap((panel) => panel.tabs)
            .find((candidate) => candidate.id === tabId);
          return tab ? Boolean(tab.isDirty) : null;
        }, tabId)
      )
      .toBe(false);
    await expect(
      page.locator('[data-toast-definition="assembly-working-copy-save-failed"]')
    ).toHaveCount(0);
    await expect
      .poll(() => JSON.parse(readFileSync(path, 'utf8')).design.name)
      .toBe('Explicit Save B');
    await expect
      .poll(() => page.evaluate((id) => window.__test!.hasPendingDesignArtifactMirror(id), id))
      .toBe(false);
    const savedBytes = readFileSync(path, 'utf8');
    const restarted = await relaunchElectron();
    expect(initialProcess.exitCode).toBe(0);
    expect(initialProcess.signalCode).toBe(null);
    await expect.poll(() => draftName(restarted, id)).toBe('Explicit Save B');
    expect(readFileSync(path, 'utf8')).toBe(savedBytes);
    await expect(restarted.getByRole('tab', { name: /Explicit Save B/ })).toBeVisible();
    await testInfo.attach(
      'explicit-assembly-save',
      jsonAttachment({
        designId: id,
        initialPid: initialProcess.pid,
        initialExitCode: initialProcess.exitCode,
        savedBytesUnchangedAfterColdReopen: true,
        inferenceRequestedByTest: false,
      })
    );
  } finally {
    chmodSync(workspace.dir, mode);
  }
});

test('independent file edits require a content decision and keep the other version', async ({
  page,
  workspace,
}) => {
  const { path, id } = await createDraft(page, workspace.dir, 'Conflict A');
  const baseline = JSON.parse(readFileSync(path, 'utf8'));
  const mode = statSync(workspace.dir).mode;
  chmodSync(workspace.dir, 0o500);
  try {
    await renameDraft(page, 'My changes');
    await expect(page.getByTestId('design-save-status')).toContainText('Saving delayed');

    writeFileSync(
      path,
      JSON.stringify({
        ...baseline,
        name: 'Other changes',
        design: { ...baseline.design, name: 'Other changes' },
      })
    );
    await page.evaluate(() => window.dispatchEvent(new Event('waypoint:workspace-files-changed')));
    await page.getByTestId('design-save-status').locator('summary').click();
    await expect(page.getByTestId('design-save-status')).toContainText('changed elsewhere', {
      timeout: 15_000,
    });
    expect(await draftName(page, id)).toBe('My changes');
    expect(JSON.parse(readFileSync(path, 'utf8')).design.name).toBe('Other changes');
    chmodSync(workspace.dir, mode);
    await page.getByRole('button', { name: 'Keep my edits', exact: true }).click();
    await expect.poll(() => JSON.parse(readFileSync(path, 'utf8')).design.name).toBe('My changes');
    await expect(page.getByTestId('design-save-status')).toHaveCount(0);
    await expect(page.getByTestId('design-kept-versions')).toContainText('Other changes');
    expect(
      await page.evaluate(
        (id) =>
          JSON.parse(localStorage.getItem(`waypoint-design-recovery-v1:${id}`)!).alternatives[0]
            .name,
        id
      )
    ).toBe('Other changes');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally {
    chmodSync(workspace.dir, mode);
  }
});

test('failed local recovery shows one unsaved status without throwing away the in-memory edit', async ({
  page,
  workspace,
  electronApp,
}) => {
  const { path, id } = await createDraft(page, workspace.dir, 'Memory A');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const mode = statSync(workspace.dir).mode;
  chmodSync(workspace.dir, 0o500);
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    const recoveryProbe = window as typeof window & { failedRecoveryWrites: number };
    recoveryProbe.failedRecoveryWrites = 0;
    (window as typeof window & { restoreRecoveryStorage: () => void }).restoreRecoveryStorage =
      () => {
        Storage.prototype.setItem = original;
      };
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('waypoint-design-recovery-v1:') || key === 'waypoint-designs') {
        if (key.startsWith('waypoint-design-recovery-v1:')) recoveryProbe.failedRecoveryWrites += 1;
        throw new DOMException('Injected quota failure', 'QuotaExceededError');
      }
      return original.call(this, key, value);
    };
  });
  try {
    await renameDraft(page, 'Memory B');
    await expect(page.getByTestId('design-save-status')).toContainText('Not saved');
    await page.getByTestId('design-rename-button').click();
    await page.getByTestId('design-name-input').fill('Still editing');
    const failedWrites = await page.evaluate(
      () => (window as typeof window & { failedRecoveryWrites: number }).failedRecoveryWrites
    );
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as typeof window & { failedRecoveryWrites: number }).failedRecoveryWrites
        )
      )
      .toBeGreaterThanOrEqual(failedWrites + 2);
    await expect(page.getByTestId('design-name-input')).toBeFocused();
    await expect(page.getByTestId('design-save-status')).toHaveCount(1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await draftName(page, id)).toBe('Memory B');
    expect(
      await electronApp.evaluate(
        () =>
          (
            globalThis as typeof globalThis & {
              __waypointTest: { getDirtyState: () => { hasDirtyWork: boolean } };
            }
          ).__waypointTest.getDirtyState().hasDirtyWork
      )
    ).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8')).design.name).toBe('Memory A');
    await page.getByTestId('design-name-input').press('Escape');
    await page.evaluate(() =>
      (window as typeof window & { restoreRecoveryStorage: () => void }).restoreRecoveryStorage()
    );
    chmodSync(workspace.dir, mode);
    await expect
      .poll(() => JSON.parse(readFileSync(path, 'utf8')).design.name, { timeout: 20_000 })
      .toBe('Memory B');
    await expect(page.getByTestId('design-save-status')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    chmodSync(workspace.dir, mode);
    await page.evaluate(() =>
      (window as typeof window & { restoreRecoveryStorage: () => void }).restoreRecoveryStorage()
    );
  }
});
