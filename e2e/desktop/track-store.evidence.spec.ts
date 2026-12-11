import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test, expect } from './scenario-fixtures';
import { withSequenceFile } from '../../apps/desktop/src/test/scenarios/sequence-files';
import { withSequenceTab } from '../../apps/desktop/src/test/scenarios/canvas';

const REPO_ROOT = resolve(__dirname, '../..');
const FIXTURE_PATH = join(REPO_ROOT, 'test-fixtures/sequences/circular/pUC19.gb');
const DOCUMENT_ID = 'fixture:sequence:track-store-evidence-puc19';
const STORE_MESSAGE = /track ?store|annotation ?catalog/i;

test('@evidence track-store — a sequence opens without a track store in the browser build', async ({
  desktopPage,
  applyScenario,
}) => {
  const storeProblems: string[] = [];
  desktopPage.on('console', (message) => {
    if (message.type() === 'error' && STORE_MESSAGE.test(message.text())) {
      storeProblems.push(message.text());
    }
  });
  desktopPage.on('pageerror', (error) => {
    if (STORE_MESSAGE.test(error.message)) storeProblems.push(error.message);
  });

  const mockPath = '/workspace/pUC19.gb';
  await applyScenario(
    withSequenceTab(
      withSequenceFile(
        {},
        {
          documentId: DOCUMENT_ID,
          sourcePath: mockPath,
          sequence: parseGenBankFull(readFileSync(FIXTURE_PATH, 'utf-8')),
        }
      ),
      { documentId: DOCUMENT_ID, sourcePath: mockPath, label: 'pUC19.gb' }
    )
  );

  await expect(desktopPage.getByTestId('sequence-wrap-mode')).toBeVisible({
    timeout: 10000,
  });
  await expect(desktopPage.getByTestId('annotation-tracks-toggle')).toHaveCount(0);
  expect(storeProblems).toEqual([]);
});
