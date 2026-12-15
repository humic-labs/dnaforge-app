// @electron-lane linux
import { basename } from 'node:path';
import {
  test as base,
  expect,
  fileTreeItemByName,
  resolveSequenceDocumentId,
} from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { largeSelectionCliWorkflow } from './helpers/large-selection-cli-workflow';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'large-selection-cli',
      fixture: 'mg1655Complete',
    });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('large annotated selection sends a compact reference to the CLI agent', async ({
  page,
  workspace,
}) => {
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
  const result = await largeSelectionCliWorkflow(page, documentId, async (name, assertion) => {
    await assertion();
    await test.info().attach(name, { body: await page.screenshot(), contentType: 'image/png' });
  });
  await test.info().attach('selection-reference', {
    body: JSON.stringify(result),
    contentType: 'application/json',
  });
});
