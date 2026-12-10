// @electron-lane linux
import { basename } from 'path';

import { expect, testWithWorkspace, fileTreeItemByName } from './electron-fixtures';

const test = testWithWorkspace({ name: 'gbff-file-browser', fixture: 'yeastChrIVGbff' });

test('double-clicking a real .gbff file opens the sequence path, not the text-size guard', async ({
  page,
  workspace,
}) => {
  const fileName = basename(workspace.gbFile);

  await fileTreeItemByName(page, fileName).dblclick();

  await expect(page.getByText(/File too large to display/i)).toHaveCount(0);
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 30000 });
});
