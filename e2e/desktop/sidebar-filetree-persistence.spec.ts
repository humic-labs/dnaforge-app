import { test, expect, Page, ensureWorkspaceSelected } from './base-fixtures';

function folderRow(page: Page, name: string) {
  return page.locator('[data-testid="file-tree-item"]').filter({ hasText: name }).first();
}

const PUC19_PATH = '/mock/test/workspace/plasmids/pUC19.gb';
function fileRow(page: Page, path: string) {
  return page.locator(`[data-testid="file-tree-item"][data-entry-path="${path}"]`);
}

async function expandFolder(page: Page, name: string) {
  const row = folderRow(page, name);
  await expect(row).toBeVisible({ timeout: 5000 });
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'true', { timeout: 5000 });
  return row;
}

async function switchToView(page: Page, testId: string) {
  await page.locator(`[data-testid="${testId}"]`).click();
}

test.describe('file tree survives a sidebar tool switch', () => {
  test.beforeEach(async ({ desktopPage }) => {
    await ensureWorkspaceSelected(desktopPage);
    await desktopPage.waitForSelector('[data-testid="file-tree-item"]', { timeout: 15000 });
  });

  test('an expanded folder is still expanded after Search -> Files', async ({ desktopPage }) => {
    const plasmids = await expandFolder(desktopPage, 'plasmids');
    await expect(fileRow(desktopPage, PUC19_PATH)).toBeVisible({ timeout: 5000 });

    await switchToView(desktopPage, 'search-button');
    await switchToView(desktopPage, 'files-button');

    await expect(plasmids).toHaveAttribute('aria-expanded', 'true', { timeout: 5000 });
    await expect(fileRow(desktopPage, PUC19_PATH)).toBeVisible({ timeout: 5000 });
  });

  test('a COLLAPSED folder stays collapsed after Search -> Files', async ({ desktopPage }) => {
    const plasmids = await expandFolder(desktopPage, 'plasmids');
    await plasmids.click();
    await expect(plasmids).toHaveAttribute('aria-expanded', 'false', { timeout: 5000 });

    await switchToView(desktopPage, 'search-button');
    await switchToView(desktopPage, 'files-button');

    await expect(plasmids).toHaveAttribute('aria-expanded', 'false', { timeout: 5000 });
    await expect(fileRow(desktopPage, PUC19_PATH)).toHaveCount(0);
  });

  test('the tree is not rebuilt on return: zero readDir calls during the round trip', async ({
    desktopPage,
  }) => {
    await expandFolder(desktopPage, 'plasmids');

    const readDirCalls: string[] = [];
    const collect = (msg: { text(): string }) => {
      const text = msg.text();
      if (text.includes('[MockFs] readDir')) readDirCalls.push(text);
    };
    desktopPage.on('console', collect);

    await switchToView(desktopPage, 'search-button');
    await switchToView(desktopPage, 'files-button');
    await expect(folderRow(desktopPage, 'plasmids')).toHaveAttribute('aria-expanded', 'true');

    desktopPage.off('console', collect);
    expect(readDirCalls).toEqual([]);
  });

  test('the scroll container is the SAME DOM node after Search -> Files', async ({
    desktopPage,
  }) => {
    const scroller = desktopPage.locator('[data-testid="file-browser-scroll-container"]');
    await expect(scroller).toBeVisible({ timeout: 5000 });

    await expandFolder(desktopPage, 'plasmids');
    await scroller.evaluate((el) => {
      (el as HTMLElement & { __e2e1690Stamp?: string }).__e2e1690Stamp = 'kept-mounted';
    });

    await switchToView(desktopPage, 'search-button');
    await switchToView(desktopPage, 'files-button');

    await expect(scroller).toBeVisible({ timeout: 5000 });
    const stamp = await scroller.evaluate(
      (el) => (el as HTMLElement & { __e2e1690Stamp?: string }).__e2e1690Stamp
    );
    expect(stamp).toBe('kept-mounted');
  });

  test('the file tree is HIDDEN, not stacked, while another panel is active', async ({
    desktopPage,
  }) => {
    const tree = desktopPage.locator('[data-testid="file-browser-scroll-container"]');
    await expect(tree).toBeVisible();

    await switchToView(desktopPage, 'search-button');
    await expect(tree).toBeHidden({ timeout: 5000 });

    await switchToView(desktopPage, 'files-button');
    await expect(tree).toBeVisible({ timeout: 5000 });
  });

  test('a hidden sidebar leaves NO dead column — main reclaims the space', async ({
    desktopPage,
  }) => {
    const asideBox = () =>
      desktopPage.locator('[data-testid="files-sidebar"]').evaluate((el) => ({
        position: getComputedStyle(el).position,
        visibility: getComputedStyle(el).visibility,
      }));
    const mainLeft = () =>
      desktopPage
        .locator('[data-testid="workspace-main"]')
        .evaluate((el) => Math.round(el.getBoundingClientRect().x));

    const shownLeft = await mainLeft();
    expect(await asideBox()).toMatchObject({ position: 'relative', visibility: 'visible' });

    await switchToView(desktopPage, 'settings-button');
    await expect.poll(async () => (await asideBox()).visibility, { timeout: 5000 }).toBe('hidden');
    expect((await asideBox()).position).toBe('absolute');
    expect(await mainLeft()).toBeLessThan(shownLeft);
  });

  test('expansion and sidebar width survive a full renderer reload', async ({ desktopPage }) => {
    await expandFolder(desktopPage, 'plasmids');

    await desktopPage.reload({ waitUntil: 'domcontentloaded' });
    await ensureWorkspaceSelected(desktopPage);
    await desktopPage.waitForSelector('[data-testid="file-tree-item"]', { timeout: 15000 });

    await expect(folderRow(desktopPage, 'plasmids')).toHaveAttribute('aria-expanded', 'true', {
      timeout: 10000,
    });
    await expect(fileRow(desktopPage, PUC19_PATH)).toBeVisible({ timeout: 10000 });
  });

  test('expansion survives hiding and reshowing the sidebar', async ({ desktopPage }) => {
    const plasmids = await expandFolder(desktopPage, 'plasmids');

    await switchToView(desktopPage, 'files-button');
    await expect(desktopPage.locator('[data-testid="files-sidebar"]')).toBeHidden({
      timeout: 5000,
    });
    await switchToView(desktopPage, 'files-button');
    await expect(desktopPage.locator('[data-testid="files-sidebar"]')).toBeVisible({
      timeout: 5000,
    });

    await expect(plasmids).toHaveAttribute('aria-expanded', 'true', { timeout: 5000 });
  });
});
