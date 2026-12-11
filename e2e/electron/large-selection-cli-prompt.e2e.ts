// @electron-lane linux
import { basename } from 'node:path';
import {
  expect,
  fileTreeItemByName,
  resolveSequenceDocumentId,
  testWithWorkspace,
} from './electron-fixtures';
import { largeSelectionCliWorkflow } from './helpers/large-selection-cli-workflow';

const test = testWithWorkspace({
  name: 'large-selection-cli',
  fixture: 'mg1655Complete',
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
