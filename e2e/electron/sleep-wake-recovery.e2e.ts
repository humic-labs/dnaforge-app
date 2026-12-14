// @electron-lane linux
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { expect, fileTreeItemByName } from './electron-fixtures';
import { standaloneGenBankTest as test } from './fixtures/standalone-genbank';
import { exerciseRendererSleepWake } from './helpers/renderer-wake-probe';

test('sleep and wake preserve the live renderer and unsaved sequence edits without a restart warning', async ({
  electronApp,
  page,
  workspace,
}) => {
  const original = readFileSync(workspace.gbFile, 'utf8');
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const documentId = await page.evaluate((path) => {
    const api = window.__test;
    if (!api) throw new Error('Renderer test bridge is missing');
    return api.resolveSequenceDocumentIdForSource(path);
  }, workspace.gbFile);
  if (!documentId) throw new Error('Opened sequence has no logical document ID');
  await page.waitForFunction(
    (id) => Boolean(window.__test?.getSequenceStore().drafts[id]),
    documentId
  );
  const edited = await page.evaluate((id) => {
    const store = window.__test?.getSequenceStore();
    if (!store) throw new Error('Sequence store is missing');
    const before = store.sequences[id].sequence;
    store.dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
    store.dispatchEdit(id, { type: 'INSERT', text: 'GATTACA' });
    return 'GATTACA' + before;
  }, documentId);
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test?.getSequenceStore().sequences[id].sequence, documentId)
    )
    .toBe(edited);
  const errors: string[] = [];
  const failedResponses: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.url()}`);
  });

  const result = await electronApp.evaluate(exerciseRendererSleepWake);

  expect(result.dialogs).toEqual([]);
  expect(result.loads).toBe(0);
  expect(result.finalPid).toBe(result.pid);
  expect(result.answers).toBeGreaterThanOrEqual(2);
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  expect(
    await page.evaluate(
      (id) => window.__test?.getSequenceStore().sequences[id].sequence,
      documentId
    )
  ).toBe(edited);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(original);
  expect(errors).toEqual([]);
  expect(failedResponses).toEqual([]);
});
