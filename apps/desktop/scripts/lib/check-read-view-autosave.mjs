import assert from 'node:assert/strict';
import { copyFileSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect } from '@playwright/test';

export async function checkReadViewAutosave({ page, stage, workspace, receipt, read }) {
  assert.ok(read && /\.(ab1|abi)$/i.test(read), 'Pass a real instrument trace with --read');
  const source = join(workspace, basename(read));
  copyFileSync(read, source);
  const files = () =>
    readdirSync(workspace).filter((name) => name.endsWith('.dnaforge-track-view.json'));
  const capture = async (name, document) => {
    await page.screenshot({ path: join(stage, name + '.png') });
    receipt.steps.push({ name, document, files: files() });
  };
  const tabId = await page.evaluate(async (source) => {
    const { openSequenceFile } = await import('/src/features/sequence/openSequenceFile.ts');
    return openSequenceFile({ filePath: source, label: source.split('/').pop() });
  }, source);
  assert.ok(tabId, 'The original read must open');
  const openGain = async () => {
    const readRow = page
      .locator('[data-track-gutter-row][data-track-row-kind="data"]:visible')
      .first();
    await readRow.hover();
    await readRow.getByRole('button', { name: /^open settings for/i }).click();
  };
  const gain = page.getByRole('slider', { name: /gain for/i }).first();
  await openGain();
  await expect(gain).toBeVisible({ timeout: 60000 });
  assert.deepEqual(files(), []);
  await capture('01-opened-original');
  await gain.press('ArrowUp');
  await expect.poll(files, { timeout: 12000 }).toHaveLength(1);
  const [file] = files();
  assert.match(file, /^\d{4}-\d{2}-\d{2} \d{2}-\d{2}(?: \(\d+\))?\.dnaforge-track-view\.json$/);
  const path = join(workspace, file);
  const readDocument = () => JSON.parse(readFileSync(path, 'utf8'));
  const created = readDocument();
  assert.equal(created.name + '.dnaforge-track-view.json', file);
  const gainValue = (doc) =>
    Object.values(doc.sequenceView.layout.tracks).find(
      (track) => typeof track.settings?.gain === 'number'
    )?.settings.gain;
  assert.ok(gainValue(created) > 1, 'The dated file contains the committed gain');
  await capture('02-dated-view', created);
  await gain.press('ArrowUp');
  await expect.poll(() => gainValue(readDocument())).toBeGreaterThan(gainValue(created));
  const tab = page.getByTestId(`tab-${tabId}`);
  await expect(tab).toContainText(created.name);
  await tab.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename track view' }).click();
  const name = page.getByRole('textbox', { name: 'Track view name' });
  await name.fill('Clone A');
  await name.press('Enter');
  await expect.poll(() => readDocument().name).toBe('Clone A');
  const edited = readDocument();
  assert.equal(edited.id, created.id);
  assert.equal(edited.createdAt, created.createdAt);
  assert.ok(edited.updatedAt > created.updatedAt);
  assert.deepEqual(files(), [file]);
  await capture('03-same-file-edited', edited);
  const reopened = await page.evaluate(
    async ({ tabId, path }) => {
      const { useCanvasStore } = await import('/src/features/canvas/store.ts');
      const panel = Object.values(useCanvasStore.getState().panels).find((p) =>
        p.tabs.some((t) => t.id === tabId)
      );
      useCanvasStore.getState().closeTab(panel.id, tabId);
      const { openTrackView } = await import('/src/features/sequence/open-track-view.ts');
      return openTrackView(path);
    },
    { tabId, path }
  );
  assert.ok(reopened);
  await openGain();
  await expect(gain).toBeVisible({ timeout: 60000 });
  await expect(gain).toHaveAttribute(
    'aria-valuetext',
    new RegExp('^' + Number(gainValue(edited).toFixed(2)).toString().replace('.', '\\.') + '×')
  );
  await expect(page.getByRole('tab', { selected: true })).toContainText('Clone A');
  await capture('04-reopened-view', readDocument());
  assert.deepEqual(readDocument(), edited);
  receipt.workspace = workspace;
  receipt.saved = { path, id: edited.id };
}
