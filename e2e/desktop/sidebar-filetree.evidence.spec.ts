import { test, expect, type Page, ensureWorkspaceSelected } from './base-fixtures';

function folderRow(page: Page, name: string) {
  return page.locator('[data-testid="file-tree-item"]').filter({ hasText: name }).first();
}

async function switchToView(page: Page, testId: string) {
  await page.locator(`[data-testid="${testId}"]`).click();
}

test.beforeEach(async ({ desktopPage }) => {
  await ensureWorkspaceSelected(desktopPage);
  await desktopPage.waitForSelector('[data-testid="file-tree-item"]', { timeout: 15000 });
});

test('@evidence expanded folders survive a sidebar tool switch with ZERO directory re-reads', async ({
  desktopPage,
}) => {
  const plasmids = folderRow(desktopPage, 'plasmids');
  await expect(plasmids).toHaveAttribute('aria-expanded', 'false');
  await plasmids.click();
  await expect(plasmids).toHaveAttribute('aria-expanded', 'true', { timeout: 5000 });
  await expect(folderRow(desktopPage, 'pUC19.gb')).toBeVisible({ timeout: 5000 });

  const readDirCalls: string[] = [];
  const collect = (msg: { text(): string }) => {
    if (msg.text().includes('[MockFs] readDir')) readDirCalls.push(msg.text());
  };
  desktopPage.on('console', collect);

  await switchToView(desktopPage, 'search-button');
  await switchToView(desktopPage, 'files-button');

  await expect(plasmids).toHaveAttribute('aria-expanded', 'true', { timeout: 5000 });
  await expect(folderRow(desktopPage, 'pUC19.gb')).toBeVisible({ timeout: 5000 });

  desktopPage.off('console', collect);
  expect(readDirCalls).toEqual([]);
});

test('@evidence a COLLAPSED folder stays collapsed across the same round trip', async ({
  desktopPage,
}) => {
  const plasmids = folderRow(desktopPage, 'plasmids');
  await plasmids.click();
  await expect(plasmids).toHaveAttribute('aria-expanded', 'true', { timeout: 5000 });
  await plasmids.click();
  await expect(plasmids).toHaveAttribute('aria-expanded', 'false', { timeout: 5000 });

  await switchToView(desktopPage, 'search-button');
  await switchToView(desktopPage, 'files-button');

  await expect(plasmids).toHaveAttribute('aria-expanded', 'false', { timeout: 5000 });
  await expect(folderRow(desktopPage, 'pUC19.gb')).toHaveCount(0);
});

test('@evidence expansion survives a full renderer reload (persistence path)', async ({
  desktopPage,
}) => {
  const plasmids = folderRow(desktopPage, 'plasmids');
  await plasmids.click();
  await expect(plasmids).toHaveAttribute('aria-expanded', 'true', { timeout: 5000 });

  await desktopPage.reload({ waitUntil: 'domcontentloaded' });
  await ensureWorkspaceSelected(desktopPage);
  await desktopPage.waitForSelector('[data-testid="file-tree-item"]', { timeout: 15000 });

  await expect(folderRow(desktopPage, 'plasmids')).toHaveAttribute('aria-expanded', 'true', {
    timeout: 10000,
  });
  await expect(folderRow(desktopPage, 'pUC19.gb')).toBeVisible({ timeout: 10000 });
});

test('@evidence a hidden sidebar leaves no dead column and does not stack panels', async ({
  desktopPage,
}) => {
  const tree = desktopPage.locator('[data-testid="file-browser-scroll-container"]');
  const sidebar = desktopPage.locator('[data-testid="files-sidebar"]');
  const mainLeft = async () =>
    Math.round(
      (await desktopPage.locator('[data-testid="workspace-main"]').boundingBox())?.x ?? Number.NaN
    );

  await expect(tree).toBeVisible();
  const sidebarWidth = Math.round((await sidebar.boundingBox())?.width ?? 0);
  expect(sidebarWidth).toBeGreaterThan(0);
  const leftWithSidebar = await mainLeft();

  await switchToView(desktopPage, 'search-button');
  await expect(tree).toBeHidden({ timeout: 5000 });

  await switchToView(desktopPage, 'settings-button');
  await expect(sidebar).toBeHidden({ timeout: 5000 });
  await expect
    .poll(async () => leftWithSidebar - (await mainLeft()), { timeout: 10000 })
    .toBeGreaterThanOrEqual(sidebarWidth);
});
