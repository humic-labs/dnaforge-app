// @electron-lane linux
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { ElectronApplication, Locator, Page } from '@playwright/test';

import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

async function mockNextOpenDialog(
  electronApp: ElectronApplication,
  selectedPath: string
): Promise<void> {
  await electronApp.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
  }, selectedPath);
}

function fileTreeItemByPath(page: Page, path: string): Locator {
  const cssPath = path.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return page.locator(`[data-testid="file-tree-item"][data-entry-path="${cssPath}"]`);
}

async function expectPathExists(path: string, expected: boolean): Promise<void> {
  await expect.poll(() => existsSync(path), { timeout: 10000 }).toBe(expected);
}

async function intersectsViewport(item: Locator, container: Locator): Promise<boolean> {
  const ib = await item.boundingBox();
  const cb = await container.boundingBox();
  if (!ib || !cb) return false;
  return ib.y < cb.y + cb.height && ib.y + ib.height > cb.y;
}

const moveToTest = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'file-move-picker' });
    writeFileSync(join(ws.dir, 'move-me.txt'), 'move me\n');
    mkdirSync(join(ws.dir, 'target-box'));
    ws.git('add .');
    ws.git('commit -m "move picker fixtures"');
    await use(ws);
    ws.cleanup();
  },
});

moveToTest.describe('File move — "Move to…" picker', () => {
  moveToTest(
    'moves the file into the folder chosen via the native picker',
    async ({ page, electronApp, workspace }) => {
      const source = join(workspace.dir, 'move-me.txt');
      const dest = join(workspace.dir, 'target-box', 'move-me.txt');
      await expect(fileTreeItemByPath(page, source)).toBeVisible({ timeout: 15000 });

      await mockNextOpenDialog(electronApp, join(workspace.dir, 'target-box'));

      await page.evaluate(() => {
        const w = window as unknown as {
          __sawLoadingFlicker?: boolean;
          __loadingFlickerObserver?: MutationObserver;
        };
        w.__sawLoadingFlicker = false;
        const container = document.querySelector('[data-testid="file-browser-scroll-container"]');
        if (!container) return;
        const obs = new MutationObserver((mutations) => {
          for (const m of mutations) {
            for (const node of Array.from(m.addedNodes)) {
              if ((node.textContent ?? '').includes('Loading...')) w.__sawLoadingFlicker = true;
            }
          }
        });
        obs.observe(container, { childList: true, subtree: true });
        w.__loadingFlickerObserver = obs;
      });

      await fileTreeItemByPath(page, source).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Move to…' }).click();

      await expectPathExists(dest, true);
      await expectPathExists(source, false);

      await fileTreeItemByPath(page, join(workspace.dir, 'target-box')).click();
      await expect(fileTreeItemByPath(page, dest)).toBeVisible({ timeout: 10000 });

      const sawFlicker = await page.evaluate(() => {
        const w = window as unknown as {
          __sawLoadingFlicker?: boolean;
          __loadingFlickerObserver?: MutationObserver;
        };
        w.__loadingFlickerObserver?.disconnect();
        return w.__sawLoadingFlicker ?? false;
      });
      expect(
        sawFlicker,
        'the file tree must not flash a full-replace "Loading…" spinner during a move'
      ).toBe(false);
    }
  );
});

const dragTest = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'file-move-drag' });
    mkdirSync(join(ws.dir, 'aaa-drag-me'));
    writeFileSync(join(ws.dir, 'aaa-drag-me', 'payload.txt'), 'payload\n');
    for (let i = 0; i < 80; i += 1) {
      mkdirSync(join(ws.dir, `filler-${String(i).padStart(2, '0')}`));
    }
    mkdirSync(join(ws.dir, 'zzzz-dest'));
    ws.git('add .');
    ws.git('commit -m "move drag fixtures"');
    await use(ws);
    ws.cleanup();
  },
});

async function centerOf(loc: Locator): Promise<{ x: number; y: number }> {
  const b = await loc.boundingBox();
  if (!b) throw new Error('file-move: layout box unavailable');
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

async function beginDrag(page: Page, item: Locator): Promise<void> {
  const c = await centerOf(item);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(c.x, c.y + 12);
}

async function hoverCenter(page: Page, target: Locator): Promise<void> {
  const c = await centerOf(target);
  await page.mouse.move(c.x, c.y);
}

async function expandFolder(page: Page, path: string): Promise<void> {
  const row = fileTreeItemByPath(page, path);
  await expect(row).toBeVisible({ timeout: 15000 });
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true');
}

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'file-move-resolve' });
    mkdirSync(join(ws.dir, 'from'));
    writeFileSync(join(ws.dir, 'from', 'item.txt'), 'item\n');
    writeFileSync(join(ws.dir, 'from', 'sibling.txt'), 'sibling\n');
    mkdirSync(join(ws.dir, 'from', 'dragfolder'));
    writeFileSync(join(ws.dir, 'from', 'dragfolder', 'inside.txt'), 'inside\n');
    mkdirSync(join(ws.dir, 'to'));
    writeFileSync(join(ws.dir, 'to', 'marker.txt'), 'marker\n');
    writeFileSync(join(ws.dir, 'to', 'also.txt'), 'also\n');
    mkdirSync(join(ws.dir, 'dup-src'));
    writeFileSync(join(ws.dir, 'dup-src', 'report.txt'), 'src\n');
    mkdirSync(join(ws.dir, 'dup-dst'));
    writeFileSync(join(ws.dir, 'dup-dst', 'report.txt'), 'dst\n');
    mkdirSync(join(ws.dir, 'selfparent', 'child'), { recursive: true });
    writeFileSync(join(ws.dir, 'selfparent', 'child', 'keep.txt'), 'keep\n');
    ws.git('add .');
    ws.git('commit -m "resolve fixtures"');
    await use(ws);
    ws.cleanup();
  },
});

test.describe('File move — destination resolution + group highlight', () => {
  test('dropping onto a folder ROW highlights the whole group (folder + its files), cues the destination, and moves into it', async ({
    page,
    workspace,
  }) => {
    const item = join(workspace.dir, 'from', 'item.txt');
    const toDir = join(workspace.dir, 'to');
    await expandFolder(page, join(workspace.dir, 'from'));
    await expandFolder(page, toDir);

    const itemRow = fileTreeItemByPath(page, item);
    const toRow = fileTreeItemByPath(page, toDir);
    const marker = fileTreeItemByPath(page, join(toDir, 'marker.txt'));
    const also = fileTreeItemByPath(page, join(toDir, 'also.txt'));
    await expect(marker).toBeVisible({ timeout: 15000 });

    await beginDrag(page, itemRow);
    await hoverCenter(page, toRow);

    await expect(toRow).toHaveAttribute('data-drop-active', 'true');
    await expect(marker).toHaveAttribute('data-drop-active', 'true');
    await expect(also).toHaveAttribute('data-drop-active', 'true');
    await expect(fileTreeItemByPath(page, join(workspace.dir, 'from'))).not.toHaveAttribute(
      'data-drop-active',
      'true'
    );
    await expect(page.getByTestId('file-drag-preview')).toContainText('to');

    await page.mouse.up();
    await expectPathExists(join(toDir, 'item.txt'), true);
    await expectPathExists(item, false);
  });

  test("dropping onto a FILE resolves to that file's parent folder and highlights the same group", async ({
    page,
    workspace,
  }) => {
    const item = join(workspace.dir, 'from', 'item.txt');
    const toDir = join(workspace.dir, 'to');
    await expandFolder(page, join(workspace.dir, 'from'));
    await expandFolder(page, toDir);

    const itemRow = fileTreeItemByPath(page, item);
    const toRow = fileTreeItemByPath(page, toDir);
    const marker = fileTreeItemByPath(page, join(toDir, 'marker.txt'));
    await expect(marker).toBeVisible({ timeout: 15000 });

    await beginDrag(page, itemRow);
    await hoverCenter(page, marker);

    await expect(toRow).toHaveAttribute('data-drop-active', 'true');
    await expect(marker).toHaveAttribute('data-drop-active', 'true');

    await page.mouse.up();
    await expectPathExists(join(toDir, 'item.txt'), true);
    await expectPathExists(item, false);
  });

  test('dropping onto the project-root header moves the item to the root', async ({
    page,
    workspace,
  }) => {
    const item = join(workspace.dir, 'from', 'item.txt');
    await expandFolder(page, join(workspace.dir, 'from'));
    const itemRow = fileTreeItemByPath(page, item);
    const rootHeader = page.locator(`button[role="treeitem"][data-entry-path="${workspace.dir}"]`);
    await expect(rootHeader).toBeVisible({ timeout: 15000 });

    await beginDrag(page, itemRow);
    await hoverCenter(page, rootHeader);
    await expect(rootHeader).toHaveAttribute('data-drop-active', 'true');

    await page.mouse.up();
    await expectPathExists(join(workspace.dir, 'item.txt'), true);
    await expectPathExists(item, false);
  });

  test('dropping onto empty space moves the item to the project root', async ({
    page,
    workspace,
  }) => {
    const item = join(workspace.dir, 'from', 'item.txt');
    await expandFolder(page, join(workspace.dir, 'from'));
    const itemRow = fileTreeItemByPath(page, item);
    await expect(itemRow).toBeVisible({ timeout: 15000 });

    const scroll = page.locator('[data-testid="file-browser-scroll-container"]');
    const sb = await scroll.boundingBox();
    const rootHeader = page.locator(`button[role="treeitem"][data-entry-path="${workspace.dir}"]`);
    if (!sb) throw new Error('file-move: scroll box unavailable');

    const emptyX = sb.x + sb.width / 2;
    const emptyY = sb.y + sb.height - 4;
    const isEmpty = await page.evaluate(
      ({ x, y }) => !document.elementFromPoint(x, y)?.closest('[data-testid="file-tree-item"]'),
      { x: emptyX, y: emptyY }
    );
    expect(isEmpty, 'drop point must be empty space below the tree rows').toBe(true);

    await beginDrag(page, itemRow);
    await page.mouse.move(emptyX, emptyY);
    await expect(rootHeader).toHaveAttribute('data-drop-active', 'true');

    await page.mouse.up();
    await expectPathExists(join(workspace.dir, 'item.txt'), true);
    await expectPathExists(item, false);
  });

  test('drops onto a COLLAPSED folder still highlight its row and move into it', async ({
    page,
    workspace,
  }) => {
    const item = join(workspace.dir, 'from', 'item.txt');
    const toDir = join(workspace.dir, 'to');
    await expandFolder(page, join(workspace.dir, 'from'));

    const itemRow = fileTreeItemByPath(page, item);
    const toRow = fileTreeItemByPath(page, toDir);
    await expect(toRow).toHaveAttribute('aria-expanded', 'false');

    await beginDrag(page, itemRow);
    await hoverCenter(page, toRow);
    await expect(toRow).toHaveAttribute('data-drop-active', 'true');

    await page.mouse.up();
    await expectPathExists(join(toDir, 'item.txt'), true);
    await expectPathExists(item, false);
  });

  test('drags a FOLDER into another folder', async ({ page, workspace }) => {
    await expandFolder(page, join(workspace.dir, 'from'));
    await expandFolder(page, join(workspace.dir, 'to'));
    const dragFolder = fileTreeItemByPath(page, join(workspace.dir, 'from', 'dragfolder'));
    const toRow = fileTreeItemByPath(page, join(workspace.dir, 'to'));
    await expect(dragFolder).toBeVisible({ timeout: 15000 });

    await beginDrag(page, dragFolder);
    await hoverCenter(page, toRow);
    await expect(toRow).toHaveAttribute('data-drop-active', 'true');

    await page.mouse.up();
    await expectPathExists(join(workspace.dir, 'to', 'dragfolder'), true);
    await expectPathExists(join(workspace.dir, 'from', 'dragfolder'), false);
  });

  test('rejects a no-op move and clears the highlight when dragging back into the source folder', async ({
    page,
    workspace,
  }) => {
    const item = join(workspace.dir, 'from', 'item.txt');
    await expandFolder(page, join(workspace.dir, 'from'));
    await expandFolder(page, join(workspace.dir, 'to'));

    const itemRow = fileTreeItemByPath(page, item);
    const sibling = fileTreeItemByPath(page, join(workspace.dir, 'from', 'sibling.txt'));
    const toRow = fileTreeItemByPath(page, join(workspace.dir, 'to'));

    await beginDrag(page, itemRow);
    await hoverCenter(page, toRow);
    await expect(toRow).toHaveAttribute('data-drop-active', 'true');

    await hoverCenter(page, sibling);
    await expect(toRow).not.toHaveAttribute('data-drop-active', 'true');
    await expect(sibling).not.toHaveAttribute('data-drop-active', 'true');

    await page.mouse.up();
    await expectPathExists(item, true);
  });

  test('rejects moving a folder into its own descendant', async ({ page, workspace }) => {
    const selfparent = join(workspace.dir, 'selfparent');
    const child = join(selfparent, 'child');
    await expandFolder(page, selfparent);

    const parentRow = fileTreeItemByPath(page, selfparent);
    const childRow = fileTreeItemByPath(page, child);
    await expect(childRow).toBeVisible({ timeout: 15000 });

    await beginDrag(page, parentRow);
    await hoverCenter(page, childRow);
    await expect(childRow).not.toHaveAttribute('data-drop-active', 'true');

    await page.mouse.up();
    await expectPathExists(selfparent, true);
    await expectPathExists(join(child, 'selfparent'), false);
  });

  test('refuses a move that would overwrite a same-named item (no silent overwrite)', async ({
    page,
    workspace,
  }) => {
    const report = join(workspace.dir, 'dup-src', 'report.txt');
    const dupDst = join(workspace.dir, 'dup-dst');
    await expandFolder(page, join(workspace.dir, 'dup-src'));

    const reportRow = fileTreeItemByPath(page, report);
    const dupDstRow = fileTreeItemByPath(page, dupDst);
    await expect(reportRow).toBeVisible({ timeout: 15000 });

    await beginDrag(page, reportRow);
    await hoverCenter(page, dupDstRow);
    await expect(dupDstRow).toHaveAttribute('data-drop-active', 'true');

    await page.mouse.up();
    await expect(
      page.getByText('The destination is occupied. Choose another folder or name.', {
        exact: true,
      })
    ).toBeVisible({ timeout: 10000 });
    await expectPathExists(report, true);
    await expectPathExists(join(dupDst, 'report.txt'), true);
    expect(readFileSync(report, 'utf-8')).toBe('src\n');
    expect(readFileSync(join(dupDst, 'report.txt'), 'utf-8')).toBe('dst\n');
  });
});

dragTest.describe('File move — drag onto folder', () => {
  dragTest(
    'autoscrolls to reveal an out-of-view target folder, then moves the dragged item into it',
    async ({ page, workspace }) => {
      const source = join(workspace.dir, 'aaa-drag-me');
      const destFolder = join(workspace.dir, 'zzzz-dest');
      const moved = join(destFolder, 'aaa-drag-me');

      const dragItem = fileTreeItemByPath(page, source);
      await expect(dragItem).toBeVisible({ timeout: 15000 });

      const scroll = page.locator('[data-testid="file-browser-scroll-container"]');
      await expect(scroll).toBeVisible({ timeout: 15000 });

      const overflows = await scroll.evaluate(
        (el) => (el as HTMLElement).scrollHeight > (el as HTMLElement).clientHeight + 4
      );
      expect(overflows, 'file tree must overflow for the autoscroll test').toBe(true);

      const dest = fileTreeItemByPath(page, destFolder);
      expect(await intersectsViewport(dest, scroll)).toBe(false);
      const scrollTopBefore = await scroll.evaluate((el) => (el as HTMLElement).scrollTop);

      const dragBox = await dragItem.boundingBox();
      const scrollBox = await scroll.boundingBox();
      if (!dragBox || !scrollBox)
        throw new Error('file-move: drag/scroll layout boxes unavailable');

      const cx = dragBox.x + dragBox.width / 2;
      await page.mouse.move(cx, dragBox.y + dragBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(cx, dragBox.y + dragBox.height / 2 + 12);

      await page.mouse.move(cx, scrollBox.y + scrollBox.height - 6);

      await expect
        .poll(() => scroll.evaluate((el) => (el as HTMLElement).scrollTop), { timeout: 10000 })
        .toBeGreaterThan(scrollTopBefore + 10);

      await page.mouse.move(scrollBox.x + scrollBox.width / 2, scrollBox.y + scrollBox.height / 2);
      await scroll.evaluate((el) => {
        (el as HTMLElement).scrollTop = (el as HTMLElement).scrollHeight;
      });
      await expect.poll(() => intersectsViewport(dest, scroll), { timeout: 10000 }).toBe(true);

      const destBox = await dest.boundingBox();
      const cb = await scroll.boundingBox();
      if (!destBox || !cb) throw new Error('file-move: destination layout box unavailable');
      const visibleTop = Math.max(destBox.y, cb.y);
      const visibleBottom = Math.min(destBox.y + destBox.height, cb.y + cb.height);
      await page.mouse.move(destBox.x + destBox.width / 2, (visibleTop + visibleBottom) / 2);
      await expect(dest).toHaveAttribute('data-drop-active', 'true');
      await expect(page.getByTestId('file-drag-preview')).toContainText('zzzz-dest');
      await page.mouse.up();

      await expectPathExists(moved, true);
      await expectPathExists(source, false);
    }
  );
});
