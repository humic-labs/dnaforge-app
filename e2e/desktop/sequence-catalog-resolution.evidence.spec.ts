import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { assertCanvasHasContent } from '../helpers/canvas-pixel-assertions';
import { withSequenceTab } from '../../apps/desktop/src/test/scenarios/canvas';
import { withSequenceFile } from '../../apps/desktop/src/test/scenarios/sequence-files';
import { withEmptyWorkspace } from '../../apps/desktop/src/test/scenarios/workspace-files';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { test, expect } from './scenario-fixtures';

const DOCUMENT_ID = 'fixture:sequence:e2e2775-puc19';
const SOURCE_PATH = '/workspace/E2E-2775-pUC19.gb';

function sequenceCatalogScenario(): AppScenario {
  const fileContent = readFileSync(
    join(process.cwd(), 'test-fixtures/sequences/circular/pUC19.gb'),
    'utf8'
  );
  const sequence = parseGenBankFull(fileContent);
  return withSequenceTab(
    withSequenceFile(withEmptyWorkspace({}), {
      documentId: DOCUMENT_ID,
      sourcePath: SOURCE_PATH,
      sequence,
      fileContent,
    }),
    { documentId: DOCUMENT_ID, sourcePath: SOURCE_PATH, label: 'pUC19.gb' }
  );
}

test('@evidence @tripwire registered sequence opens a loaded canvas in browser evidence', async ({
  desktopPage,
  applyScenario,
}) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];
  desktopPage.on('pageerror', (error) => pageErrors.push(error.message));
  desktopPage.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  desktopPage.on('requestfailed', (request) => {
    failedRequests.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText}`);
  });

  await applyScenario(sequenceCatalogScenario());

  await expect(desktopPage.getByTestId('sequence-loaded')).toBeVisible({ timeout: 10_000 });
  await expect(
    desktopPage.getByText('The sequence source is no longer available in this project.')
  ).toHaveCount(0);

  const state = await desktopPage.evaluate(
    async ({ documentId, sourcePath }) => {
      const bridge = window.__test;
      if (!bridge) throw new Error('Missing browser test bridge');
      const tabs = Object.values(bridge.getCanvasStore().panels).flatMap((panel) => panel.tabs);
      const tab = tabs.find(
        (candidate) => candidate.type === 'sequence' && candidate.entityId === documentId
      );
      const sequence = bridge.getSequenceStore().getSequence(documentId);
      return {
        resolvedDocumentId: await bridge.resolveSequenceDocumentIdForSource(sourcePath),
        sequenceLength: sequence?.sequence.length ?? 0,
        tabCount: tabs.filter((candidate) => candidate.type === 'sequence').length,
        tabEntityId: tab?.entityId ?? null,
        tabDocument: tab?.sequenceDocument ?? null,
      };
    },
    { documentId: DOCUMENT_ID, sourcePath: SOURCE_PATH }
  );

  expect(state.resolvedDocumentId).toBe(DOCUMENT_ID);
  expect(state.sequenceLength).toBe(2686);
  expect(state.tabCount).toBe(1);
  expect(state.tabEntityId).toBe(DOCUMENT_ID);
  expect(state.tabDocument).toEqual({ kind: 'catalog-sequence', entityId: DOCUMENT_ID });

  const viewerBox = await desktopPage.getByTestId('sequence-viewer-container').boundingBox();
  expect(viewerBox?.width ?? 0).toBeGreaterThan(200);
  expect(viewerBox?.height ?? 0).toBeGreaterThan(100);
  await assertCanvasHasContent(desktopPage, 'sequence-viewer-container');

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
  expect(failedRequests).toEqual([]);
});
