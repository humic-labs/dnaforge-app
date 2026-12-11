// @electron-lane linux
import { jsonAttachment, pngAttachment } from '../helpers/test-attachments';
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
    await test.info().attach(name, pngAttachment(await page.screenshot()));
  });
  await test.info().attach('selection-reference', jsonAttachment(result));
});
