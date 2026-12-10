// @electron-lane linux
import { basename } from 'path';

import { expect, test as base, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'gbff-file-browser', fixture: 'yeastChrIVGbff' });
    await use(ws);
    ws.cleanup();
  },
});

test('double-clicking a real .gbff file opens the sequence path, not the text-size guard', async ({
  page,
  workspace,
}) => {
  const fileName = basename(workspace.gbFile);

  await fileTreeItemByName(page, fileName).dblclick();

  await expect(page.getByText(/File too large to display/i)).toHaveCount(0);
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 30000 });
});
