// @electron-lane linux
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { parseGenBankFull, type Annotation } from '@waypoint/sequence-utils';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';
import {
  test as electronTest,
  expect,
  fileTreeItemByName,
  resolveSequenceDocumentId,
} from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { declareStandaloneGenBank } from './fixtures/standalone-genbank';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = electronTest.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'sequence-editing-model',
      additionalFiles: ['linearSfgfpCds'],
    });
    await use(workspace);
    workspace.cleanup();
  },
});

const fileHistoryTest = test.extend({
  workspace: async ({ workspace }, use) => {
    declareStandaloneGenBank(workspace, basename(workspace.gbFile));
    workspace.git('add -- .forge/catalog.json');
    workspace.git('commit -m "Declare standalone sequence file"');
    await use(workspace);
  },
});

type StoreSnapshot = {
  sequence: string;
  annotations: Array<{ name: string; start: number; end: number }>;
  dirty: boolean;
  version: number;
  insertedRanges: Array<{ start: number; end: number }>;
  historyLength: number;
};

const MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

async function openSequence(page: Page, path: string): Promise<string> {
  await fileTreeItemByName(page, basename(path)).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 15_000 });
  const documentId = await resolveSequenceDocumentId(page, path, 'registered');
  await page.waitForFunction(
    (id) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const store = (window as unknown as DesktopTestWindow).__test.getSequenceStore();
      return Boolean(store.sequences[id]) && Boolean(store.drafts[id]);
    },
    documentId,
    { timeout: 15_000 }
  );
  return documentId;
}

function snapshot(page: Page, documentId: string): Promise<StoreSnapshot> {
  return page.evaluate((id) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const store = (window as unknown as DesktopTestWindow).__test.getSequenceStore();
    const working = store.sequences[id];
    const draft = store.drafts[id];
    return {
      sequence: working.sequence as string,
      annotations: (working.annotations as Annotation[]).map((a) => ({
        name: a.name,
        start: a.start,
        end: a.end,
      })),
      dirty: store.dirtyPaths[id] === true,
      version: store.sequenceVersions[id] as number,
      insertedRanges: draft.insertedRanges as Array<{ start: number; end: number }>,
      historyLength: draft.history.length as number,
    };
  }, documentId);
}

async function waitForClean(page: Page, documentId: string): Promise<void> {
  await expect
    .poll(async () => (await snapshot(page, documentId)).dirty, { timeout: 10_000 })
    .toBe(false);
}

async function enterEditMode(page: Page): Promise<void> {
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible({ timeout: 5_000 });
}

async function typeAt(page: Page, documentId: string, position: number, bases: string) {
  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  await canvas.click({ position: { x: 100, y: 50 }, force: true });

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.evaluate(
    ({ id, cursor }) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as unknown as DesktopTestWindow).__test
        .getSequenceStore()
        .dispatchEdit(id, { type: 'SET_CURSOR', position: cursor }),
    { id: documentId, cursor: position }
  );
  await page.keyboard.type(bases);
}

async function triggerCloseActiveTab(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu();
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
      for (const item of items) {
        if (item.label === 'Close Tab') return item;
        const sub = item.submenu?.items;
        if (sub) {
          const hit = find(sub);
          if (hit) return hit;
        }
      }
      return null;
    };
    const item = find(menu?.items ?? []);
    if (!item) throw new Error('Menu item not found: Close Tab');
    item.click();
  });
}

function pickTarget(annotations: StoreSnapshot['annotations'], sequenceLength: number) {
  const index = annotations.findIndex(
    (a) => a.start < a.end && a.end - a.start >= 20 && a.end < sequenceLength
  );
  if (index < 0) throw new Error('Fixture has no contiguous annotation to edit inside');
  return { index, ...annotations[index] };
}

test.describe('Sequence editing model', () => {
  fileHistoryTest(
    'Git HEAD worker compares edits and refreshes the committed baseline after save',
    async ({ page, workspace }) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const documentId = await openSequence(page, workspace.gbFile);
      const before = await snapshot(page, documentId);
      await enterEditMode(page);
      await typeAt(page, documentId, 0, 'AA');
      await page.getByTestId('toolbar-git-history').click();
      await expect(page.getByText('Changes (1)', { exact: true })).toBeVisible();
      await expect(page.getByText('+2', { exact: true })).toBeVisible();
      await expect(page.getByText('INS', { exact: true })).toBeVisible();

      await page.getByTestId('edit-mode-save-btn').click();
      await waitForClean(page, documentId);
      await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible();
      expect(parseGenBankFull(readFileSync(workspace.gbFile, 'utf8')).sequence).toBe(
        'AA' + before.sequence
      );
      await expect(page.getByText('No changes to commit', { exact: true })).toBeVisible();
      await expect(page.getByText(/^Changes \(\d+\)$/)).toHaveCount(0);

      await enterEditMode(page);
      await typeAt(page, documentId, 0, 'TT');
      await expect(page.getByText('Changes (1)', { exact: true })).toBeVisible();
      await expect(page.getByText('+2', { exact: true })).toBeVisible();
      await expect(page.getByText('+4', { exact: true })).toHaveCount(0);
      expect((await snapshot(page, documentId)).sequence).toBe('TTAA' + before.sequence);
      await expect(page.getByTestId('toast-error')).toHaveCount(0);
      expect(errors).toEqual([]);
    }
  );

  test('insert inside an annotation, undo/redo, rename, save, reopen: one working revision', async ({
    page,
    workspace,
    electronApp,
  }) => {
    test.setTimeout(120_000);
    const path = workspace.gbFile;
    const diskBefore = readFileSync(path, 'utf8');
    const documentId = await openSequence(page, path);
    const before = await snapshot(page, documentId);
    const target = pickTarget(before.annotations, before.sequence.length);

    const cursor = target.start - 1 + 5;
    const shifted = (position: number) => (position > cursor ? position + 2 : position);
    const after = before.annotations.filter((a) => a.start > target.end);

    await enterEditMode(page);
    await typeAt(page, documentId, cursor, 'TT');

    const inserted = await snapshot(page, documentId);
    expect(inserted.sequence).toBe(
      before.sequence.slice(0, cursor) + 'TT' + before.sequence.slice(cursor)
    );
    expect(inserted.annotations[target.index]).toEqual({
      name: target.name,
      start: target.start,
      end: target.end + 2,
    });
    for (const a of after) {
      expect(
        inserted.annotations.find((b) => b.name === a.name && b.start === a.start + 2)
      ).toEqual({ name: a.name, start: a.start + 2, end: shifted(a.end) });
    }
    expect(inserted.dirty).toBe(true);
    expect(inserted.insertedRanges).toEqual([{ start: cursor, end: cursor + 2 }]);

    expect(readFileSync(path, 'utf8')).toBe(diskBefore);

    await page.keyboard.press(`${MODIFIER}+z`);
    await page.keyboard.press(`${MODIFIER}+z`);
    const undone = await snapshot(page, documentId);
    expect(undone.sequence).toBe(before.sequence);
    expect(undone.annotations[target.index]).toEqual({
      name: target.name,
      start: target.start,
      end: target.end,
    });
    expect(undone.insertedRanges).toEqual([]);

    await page.keyboard.press(`${MODIFIER}+Shift+z`);
    await page.keyboard.press(`${MODIFIER}+Shift+z`);
    const redone = await snapshot(page, documentId);
    expect(redone.sequence).toBe(inserted.sequence);
    expect(redone.annotations[target.index]).toEqual(inserted.annotations[target.index]);

    await page.evaluate(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (a) => (window as unknown as DesktopTestWindow).__test.editAnnotationFromViewer(a),
      { name: target.name, start: target.start, end: target.end + 2 }
    );
    await expect(page.getByTestId('annotation-edit-form')).toBeVisible({ timeout: 5_000 });
    const nameInput = page.getByTestId('edit-name-input');
    await nameInput.clear();
    await nameInput.fill('E2E2717_RENAMED');
    await page.getByTestId('edit-save-button').click();

    await expect
      .poll(() => workspace.readFile().includes('E2E2717_RENAMED'), { timeout: 10_000 })
      .toBe(true);
    await waitForClean(page, documentId);
    const renamed = await snapshot(page, documentId);
    expect(renamed.annotations[target.index]).toEqual({
      name: 'E2E2717_RENAMED',
      start: target.start,
      end: target.end + 2,
    });
    expect(renamed.sequence).toBe(inserted.sequence);
    expect(renamed.dirty).toBe(false);

    expect(renamed.insertedRanges).toEqual([]);
    expect(renamed.historyLength).toBe(1);
    const onDisk = parseGenBankFull(readFileSync(path, 'utf8'));
    expect(onDisk.sequence).toBe(inserted.sequence);
    expect(onDisk.annotations.find((a) => a.name === 'E2E2717_RENAMED')).toMatchObject({
      start: target.start,
      end: target.end + 2,
    });

    await typeAt(page, documentId, 0, 'AA');
    expect((await snapshot(page, documentId)).dirty).toBe(true);
    await page.getByTestId('edit-mode-save-btn').click();
    await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible({ timeout: 10_000 });
    await waitForClean(page, documentId);
    const saved = await snapshot(page, documentId);
    expect(saved.sequence).toBe('AA' + inserted.sequence);
    expect(saved.dirty).toBe(false);
    expect(saved.annotations[target.index]).toEqual({
      name: 'E2E2717_RENAMED',
      start: target.start + 2,
      end: target.end + 4,
    });

    await triggerCloseActiveTab(electronApp);
    await expect(page.getByTestId('sequence-viewer-container')).not.toBeVisible({
      timeout: 10_000,
    });
    const reopenedId = await openSequence(page, path);
    const reopened = await snapshot(page, reopenedId);
    expect(reopened.sequence).toBe('AA' + inserted.sequence);
    expect(reopened.annotations[target.index]).toEqual({
      name: 'E2E2717_RENAMED',
      start: target.start + 2,
      end: target.end + 4,
    });
    expect(reopened.dirty).toBe(false);
    const reopenedDisk = parseGenBankFull(readFileSync(path, 'utf8'));
    expect(reopenedDisk.sequence).toBe(reopened.sequence);
  });

  test('Discard and close-without-saving return to the saved content, also after reopen', async ({
    page,
    workspace,
    electronApp,
  }) => {
    test.setTimeout(120_000);
    const path = workspace.gbFile;
    const diskBefore = readFileSync(path, 'utf8');
    const documentId = await openSequence(page, path);
    const before = await snapshot(page, documentId);

    await enterEditMode(page);
    await typeAt(page, documentId, 0, 'GGG');
    expect((await snapshot(page, documentId)).sequence).toBe('GGG' + before.sequence);

    await page.getByTestId('edit-mode-discard-btn').click();
    await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible({ timeout: 5_000 });
    const discarded = await snapshot(page, documentId);
    expect(discarded.sequence).toBe(before.sequence);
    expect(discarded.annotations).toEqual(before.annotations);
    expect(discarded.dirty).toBe(false);
    expect(discarded.insertedRanges).toEqual([]);

    await enterEditMode(page);
    await typeAt(page, documentId, 0, 'CCC');
    expect((await snapshot(page, documentId)).dirty).toBe(true);
    await triggerCloseActiveTab(electronApp);
    await page.locator('button:has-text("Don\'t Save")').click();
    await expect(page.getByTestId('sequence-viewer-container')).not.toBeVisible({
      timeout: 10_000,
    });
    expect(readFileSync(path, 'utf8')).toBe(diskBefore);

    const reopenedId = await openSequence(page, path);
    const reopened = await snapshot(page, reopenedId);
    expect(reopened.sequence).toBe(before.sequence);
    expect(reopened.annotations).toEqual(before.annotations);
    expect(reopened.dirty).toBe(false);
    await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible();
  });

  test('switching tabs mid-edit keeps the pending bases and resumes edit mode', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const path = workspace.gbFile;
    const otherPath = workspace.files
      .map((file) => resolveMigratedFixtureSequence(workspace.dir, file))
      .find((file) => file !== path);
    if (!otherPath) throw new Error('Fixture workspace is missing its second sequence');
    const documentId = await openSequence(page, path);
    const before = await snapshot(page, documentId);

    await enterEditMode(page);
    await typeAt(page, documentId, 0, 'TTT');
    expect((await snapshot(page, documentId)).sequence).toBe('TTT' + before.sequence);

    await openSequence(page, otherPath);
    const parked = await snapshot(page, documentId);
    expect(parked.sequence).toBe('TTT' + before.sequence);
    expect(parked.dirty).toBe(true);
    expect(parked.insertedRanges).toEqual([{ start: 0, end: 3 }]);

    await fileTreeItemByName(page, basename(path)).dblclick();
    await expect(page.getByTestId('edit-mode-bar')).toBeVisible({ timeout: 15_000 });
    const resumed = await snapshot(page, documentId);
    expect(resumed.sequence).toBe('TTT' + before.sequence);
    expect(resumed.insertedRanges).toEqual([{ start: 0, end: 3 }]);

    expect(parseGenBankFull(workspace.readFile()).sequence).toBe(before.sequence);
  });

  test("closing an inactive dirty tab with Don't Save drops the draft with no tab mounted", async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const path = workspace.gbFile;
    const otherPath = workspace.files
      .map((file) => resolveMigratedFixtureSequence(workspace.dir, file))
      .find((file) => file !== path);
    if (!otherPath) throw new Error('Fixture workspace is missing its second sequence');
    const diskBefore = readFileSync(path, 'utf8');
    const documentId = await openSequence(page, path);
    const tabId = await page
      .locator('[role="tab"][data-tab-id][aria-selected="true"]')
      .getAttribute('data-tab-id');
    expect(tabId).toBeTruthy();
    const closeButton = page.getByTestId(`tab-close-${tabId}`);
    const before = await snapshot(page, documentId);

    await enterEditMode(page);
    await typeAt(page, documentId, 0, 'CCC');
    expect((await snapshot(page, documentId)).dirty).toBe(true);

    await openSequence(page, otherPath);
    expect((await snapshot(page, documentId)).sequence).toBe('CCC' + before.sequence);

    await closeButton.click();
    await page.locator('button:has-text("Don\'t Save")').click();
    await expect(closeButton).toHaveCount(0, { timeout: 10_000 });

    await expect
      .poll(
        () =>
          page.evaluate(
            ({ id, saved }) => {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const store = (window as unknown as DesktopTestWindow).__test.getSequenceStore();
              const working = store.sequences[id];
              if (!working) return 'gone';
              if (store.dirtyPaths[id] === true) return 'dirty';
              return working.sequence === saved ? 'saved' : 'other';
            },
            { id: documentId, saved: before.sequence }
          ),
        { timeout: 10_000 }
      )
      .toMatch(/^(gone|saved)$/);
    expect(readFileSync(path, 'utf8')).toBe(diskBefore);

    const reopenedId = await openSequence(page, path);
    const reopened = await snapshot(page, reopenedId);
    expect(reopened.sequence).toBe(before.sequence);
    expect(reopened.annotations).toEqual(before.annotations);
    expect(reopened.dirty).toBe(false);
    await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible();
  });
});
