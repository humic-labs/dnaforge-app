// @electron-lane linux
import {
  openNativeSaveDocument,
  documentState,
  expectPendingSaveFeedback,
} from './helpers/native-save-document';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test, expect, type Page } from './electron-fixtures';
import { withSequenceSaveReviewFault } from './helpers/sequence-save-review-fault';

const content = readFileSync('test-fixtures/sequences/circular/pUC19.gb', 'utf8');
const sequence = parseGenBankFull(content);
const projectName = 'Native Save feedback';

function openManagedDocument(page: Page) {
  return openNativeSaveDocument(page, {
    root: '/mock/test/workspace/native-save-feedback',
    projectName,
    scenarioPrefix: 'native-save-feedback',
    content,
    sequence,
  });
}

async function editPrefix(page: Page, documentId: string) {
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.keyboard.press('Home');
  await page.keyboard.type('AT');
  const expected = `AT${sequence.sequence}`;
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test?.getSequenceStore().sequences[id]?.sequence, documentId)
    )
    .toBe(expected);
  return expected;
}

test('native Save keeps the edit bar visible and disabled until its in-flight write settles', async ({
  page,
  electronApp,
}) => {
  const document = await openManagedDocument(page);
  const expected = await editPrefix(page, document.documentId);
  await expectPendingSaveFeedback(page, electronApp, document, expected);
});

test('native Save reports a written but unverified file and keeps its draft open', async ({
  page,
  electronApp,
}) => {
  const document = await openManagedDocument(page);
  const expected = await editPrefix(page, document.documentId);
  await withSequenceSaveReviewFault(
    page,
    electronApp,
    { documentId: document.documentId, sourcePath: document.path, kind: 'write-receipt' },
    async () => {
      await page.getByTestId('edit-mode-save-btn').click();
      await expect(
        page.getByText(
          `${basename(document.path)} was written, but Save could not verify it. Your changes remain open. Try Save again.`,
          { exact: true }
        )
      ).toBeVisible();
      expect(parseGenBankFull(readFileSync(document.path, 'utf8')).sequence).toBe(expected);
      expect(document.commits()).toBe(document.originalCommits);
      expect(await documentState(page, document.documentId)).toEqual({
        sequence: expected,
        dirty: true,
      });
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
    }
  );
});
