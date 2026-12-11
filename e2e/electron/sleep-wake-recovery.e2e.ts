// @electron-lane linux
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { expect, fileTreeItemByName } from './electron-fixtures';
import { standaloneGenBankTest as test } from './fixtures/standalone-genbank';
import { exerciseRendererSleepWake } from './helpers/renderer-wake-probe';

const INSERTED_BASES = 'GATTACA';

test('sleep and wake preserve the live renderer and unsaved sequence edits without a restart warning', async ({
  electronApp,
  page,
  workspace,
}) => {
  const original = readFileSync(workspace.gbFile, 'utf8');
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const lengthLabel = page.getByTestId('sequence-info-bar').getByText(/^\d[\d,]* bp$/u);
  const shownLength = async () => Number((await lengthLabel.textContent())?.replace(/\D/gu, ''));
  await expect(lengthLabel).toBeVisible();
  const originalLength = await shownLength();

  await page.getByRole('button', { name: 'Edit sequence' }).click();
  const editingBar = page.getByTestId('edit-mode-bar');
  await expect(editingBar).toBeVisible();
  await page
    .getByTestId('sequence-canvas-interactive')
    .click({ position: { x: 100, y: 50 }, force: true });
  await page.keyboard.type(INSERTED_BASES);
  await expect.poll(shownLength).toBe(originalLength + INSERTED_BASES.length);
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
  await expect(editingBar).toBeVisible();
  expect(await shownLength()).toBe(originalLength + INSERTED_BASES.length);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(original);
  expect(errors).toEqual([]);
  expect(failedResponses).toEqual([]);
});
