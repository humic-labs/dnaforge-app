import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { test, expect } from './scenario-fixtures';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { withSequenceFile } from '../../apps/desktop/src/test/scenarios/sequence-files';
import { withSequenceTab } from '../../apps/desktop/src/test/scenarios/canvas';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';

const REPO_ROOT = resolve(__dirname, '../..');
const FIXTURE_PATH = join(REPO_ROOT, 'test-fixtures/sequences/circular/pUC19.gb');
const DOCUMENT_ID = 'fixture:sequence:tracks-view-puc19';

function loadPuc19() {
  const text = readFileSync(FIXTURE_PATH, 'utf-8');
  return parseGenBankFull(text);
}

test('sequences open in Wrap without a layout picker', async ({ desktopPage, applyScenario }) => {
  const sequence = loadPuc19();
  const mockPath = '/workspace/pUC19.gb';
  const scenario: AppScenario = withSequenceTab(
    withSequenceFile(
      {},
      {
        documentId: DOCUMENT_ID,
        sourcePath: mockPath,
        sequence,
      }
    ),
    { documentId: DOCUMENT_ID, sourcePath: mockPath, label: 'pUC19.gb' }
  );
  await applyScenario(scenario);

  await expect(desktopPage.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
  await expect(desktopPage.getByTestId('sequence-view-mode-toggle')).toHaveCount(0);
  await expect(desktopPage.getByTestId('sequence-viewer-container')).toHaveAttribute(
    'data-sequence-view-mode',
    '2d'
  );
  await expect(desktopPage.getByTestId('sequence-canvas-interactive')).toBeVisible();
  await expect(desktopPage.getByTestId('sequence-viewer-1d')).toHaveCount(0);
});
