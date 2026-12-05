import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { expect as baseExpect } from '@playwright/test';
import { runTableJourney } from './lib/native-table-journey.mjs';

const expect = baseExpect.configure({ timeout: 60_000 });

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    source: { type: 'string' },
    mode: { type: 'string' },
    prepared: { type: 'string' },
  },
});
assert.ok(values.out, 'Use --out with a new durable evidence directory');
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
assert.ok(values.source, 'Use --source with a passing references receipt');
assert.ok(['prepare', 'verify'].includes(values.mode), 'Use --mode prepare or verify');
const source = JSON.parse(readFileSync(resolve(values.source), 'utf8'));
assert.equal(source.status, 'passed');
const workspaceRoot = source.workspaceRoot;

const receipt = await runTableJourney(
  { out, workspaceRoot, pageTimeout: 15_000 },
  checkTableReferenceRestart
);
console.log(
  `TABLE_REFERENCES_RESTART_${receipt.status.toUpperCase()} ${join(out, 'receipt.json')}`
);
if (receipt.error) console.error(receipt.error);

async function checkTableReferenceRestart({ page, capture, receipt }) {
  if (values.mode === 'verify') {
    assert.ok(values.prepared, 'Use --prepared with the pre-restart receipt');
    const prepared = JSON.parse(readFileSync(resolve(values.prepared), 'utf8'));
    assert.equal(prepared.status, 'passed');
    assert.notEqual(
      receipt.runtime.pid,
      prepared.runtime.pid,
      'Verification requires a new native process'
    );
    receipt.previousPid = prepared.runtime.pid;
  }
  const tabs = await page.evaluate(() =>
    Object.values(window.__test.getCanvasStore().panels).flatMap((panel) => panel.tabs)
  );
  const targetTab = tabs.find((tab) => tab.type === 'page' && tab.entityId === source.targetId);
  assert.ok(targetTab, 'The notebook with saved references must survive native restart');
  await page.getByTestId(`tab-${targetTab.id}`).click();
  const target = page.locator(`[data-page-id=${JSON.stringify(source.targetId)}]`);
  const live = target.locator(
    `[data-table-document=${JSON.stringify(source.currentKey)}][data-table-presentation="embed"]`
  );
  const pin = target.locator(
    `[data-table-document=${JSON.stringify(source.pinnedKey)}][data-table-presentation="embed"]`
  );
  const link = target.locator(
    `[data-table-document=${JSON.stringify(source.currentKey)}][data-table-presentation="link"]`
  );
  await expect(live.locator('[data-cell-position="0,1"]')).toHaveText(source.expectedLive);
  await expect(live.getByTestId('table-grid')).not.toHaveAttribute('data-read-only', 'true');
  await expect(pin.locator('[data-cell-position="0,1"]')).toHaveText(source.expectedPinned);
  await expect(pin.getByTestId('table-grid')).toHaveAttribute('data-read-only', 'true');
  await expect(link.getByRole('button', { name: 'Open table', exact: true })).toBeVisible();
  const snapshot = await page.evaluate(
    (documentId) =>
      window.electronAPI.notebook.execute({ documentId, operation: { kind: 'inspect-copy' } }),
    source.targetId
  );
  assert.equal(snapshot.dirty, false);
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.copy.content)), source.target.copy.content);
  const movedHead = readFileSync(join(source.movedRoot, '.forge', 'table.json'), 'utf8');
  assert.equal(
    movedHead,
    readFileSync(join(dirname(resolve(values.source)), 'moved-saved-head.json'), 'utf8')
  );
  const current = await page.evaluate(
    async (reference) =>
      (await import('/src/platform/index.ts'))
        .platform()
        .fs.tableDocument({ kind: 'resolve', reference }),
    source.reference
  );
  const pinned = await page.evaluate(
    async (reference) =>
      (await import('/src/platform/index.ts'))
        .platform()
        .fs.tableDocument({ kind: 'resolve', reference }),
    source.pinnedReference
  );
  assert.equal(current.kind, 'resolved');
  assert.equal(current.table.owner.path, join(source.movedRoot, '.forge', 'table.json'));
  assert.equal(pinned.kind, 'resolved');
  assert.equal(pinned.table.readOnly, true);
  assert.equal(pinned.table.owner.snapshot.data.cells[0][1].value, source.expectedPinned);
  receipt.current = current;
  receipt.pinned = pinned;
  receipt.notebook = snapshot;
  receipt.mode = values.mode;
  await capture(`${values.mode}-moved-live-pin-restored`);
  assert.deepEqual(receipt.pageErrors, []);
  assert.deepEqual(receipt.consoleErrors, []);
}
