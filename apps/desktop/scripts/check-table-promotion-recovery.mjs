import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { expect as baseExpect } from '@playwright/test';
import { runTableJourney, tableBlocks } from './lib/native-table-journey.mjs';

const expect = baseExpect.configure({ timeout: 60_000 });

const { values } = parseArgs({
  options: { out: { type: 'string' }, mode: { type: 'string' }, source: { type: 'string' } },
});
assert.ok(values.out, 'Use --out with a new durable evidence directory');
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
assert.ok(['prepare', 'verify'].includes(values.mode), 'Use --mode prepare or verify');
const prior = values.source ? JSON.parse(readFileSync(resolve(values.source), 'utf8')) : null;
if (values.mode === 'verify') assert.equal(prior?.status, 'passed');
const workspaceRoot = prior?.workspaceRoot ?? join(out, 'workspace');
mkdirSync(workspaceRoot, { recursive: true });

const receipt = await runTableJourney(
  { out, workspaceRoot, pageTimeout: 15_000 },
  checkTablePromotionRecovery
);
console.log(
  `TABLE_PROMOTION_RECOVERY_${receipt.status.toUpperCase()} ${join(out, 'receipt.json')}`
);
if (receipt.error) console.error(receipt.error);

async function checkTablePromotionRecovery({ page, capture, receipt, modifier }) {
  if (values.mode === 'prepare') {
    await page.evaluate((path) => window.__test.mountFolderInPlace(path), workspaceRoot);
    const pageId = await page.evaluate(async (workspaceRoot) => {
      const before = new Set(Object.keys(window.__test.getPageStore().pages));
      await window.__test.createNotebookArtifact({
        workspaceRoot,
        parentPath: workspaceRoot,
        artifactTitle: 'Independent table acceptance',
        artifactFileName: 'Independent table acceptance',
      });
      const created = Object.keys(window.__test.getPageStore().pages).filter(
        (id) => !before.has(id)
      );
      if (created.length !== 1) throw new Error('Expected exactly one new notebook');
      return created[0];
    }, workspaceRoot);
    receipt.pageId = pageId;
    const inspect = () =>
      page.evaluate(
        (documentId) =>
          window.electronAPI.notebook.execute({
            documentId,
            operation: { kind: 'inspect-copy' },
          }),
        pageId
      );
    const notebook = page.locator(`[data-page-id=${JSON.stringify(pageId)}]`);
    const editor = notebook.locator('.tiptap[contenteditable="true"]');
    await expect(editor).toBeVisible();
    await editor.focus();
    await page.keyboard.type('/table');
    await expect(
      page.locator('[data-tippy-root]').getByRole('button', { name: /Table$/ })
    ).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(notebook.getByLabel('rows', { exact: true })).toBeFocused();
    await page.keyboard.type('3');
    await page.keyboard.press('Tab');
    await expect(notebook.getByLabel('cols', { exact: true })).toBeFocused();
    await page.keyboard.type('3');
    await page.keyboard.press('Enter');
    const sourceGrid = notebook.getByTestId('table-grid');
    await expect(sourceGrid.getByLabel('Table keyboard navigation', { exact: true })).toBeFocused();
    await page.keyboard.type('baseline-retained');
    await page.keyboard.press('Enter');
    await page.keyboard.press(`${modifier}+S`);
    await expect
      .poll(async () => {
        const snapshot = await inspect();
        return (
          !snapshot.dirty &&
          !snapshot.saving &&
          tableBlocks(snapshot.copy.content)[0]?.data.cells?.[0]?.[0]?.value
        );
      })
      .toBe('baseline-retained');
    const baseline = await inspect();
    receipt.before = baseline;
    await capture('saved-inline-table', { table: tableBlocks(baseline.copy.content)[0] });

    const title = 'Recoverable table acceptance';
    const packageRoot = join(workspaceRoot, title);
    mkdirSync(packageRoot);
    chmodSync(packageRoot, 0o555);
    try {
      const staleRecovery = page.locator(
        '[data-toast-definition="unsaved-draft-recovery-available"]'
      );
      receipt.dismissedExistingRecoveryNotices = [];
      const noticeCount = await staleRecovery.count();
      assert.ok(noticeCount <= 20, 'Unexpected number of existing recovery notices');
      for (let remaining = noticeCount; remaining > 0; remaining -= 1) {
        const notice = staleRecovery.last();
        receipt.dismissedExistingRecoveryNotices.push(await notice.innerText());
        await notice.getByRole('button', { name: 'Dismiss notification', exact: true }).click();
        await expect(staleRecovery).toHaveCount(remaining - 1);
      }
      await notebook.hover({ position: { x: 16, y: 16 } });
      await notebook.getByRole('button', { name: 'Save as table file…', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Save as table file', exact: true });
      await dialog.getByLabel('Table name', { exact: true }).fill(title);
      await dialog.getByRole('button', { name: 'Save as table file', exact: true }).click();
      await expect(dialog.getByRole('alert')).toBeVisible();
      receipt.expectedFailure = await dialog.getByRole('alert').innerText();
      assert.ok(receipt.expectedFailure.length);
      await expect
        .poll(() => receipt.consoleErrors.some((line) => line.includes('Table extraction failed')))
        .toBe(true);
      const current = await inspect();
      assert.equal(current.dirty, false);
      assert.deepEqual(tableBlocks(current.copy.content), tableBlocks(baseline.copy.content));
      assert.equal(existsSync(join(packageRoot, '.forge', 'table.json')), false);
      const intents = readdirSync(join(workspaceRoot, '.forge', 'table-transitions')).filter(
        (name) => name.endsWith('.json')
      );
      assert.equal(intents.length, 1);
      const intentBytes = readFileSync(
        join(workspaceRoot, '.forge', 'table-transitions', intents[0]),
        'utf8'
      );
      const intent = JSON.parse(intentBytes);
      receipt.promotionId = intent.promotionId;
      receipt.tableId = intent.tableId;
      receipt.packageRoot = packageRoot;
      receipt.pageId = pageId;
      receipt.before = current;
      receipt.intentFile = intents[0];
      writeFileSync(join(out, 'durable-intent.json'), intentBytes);
      await capture('write-failure-visible-source-retained', {
        message: receipt.expectedFailure,
        promotionId: intent.promotionId,
      });
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    } finally {
      chmodSync(packageRoot, 0o755);
      receipt.permissionRestored = true;
    }
  } else {
    assert.notEqual(
      receipt.runtime.pid,
      prior.runtime.pid,
      'Recovery requires a new native process'
    );
    receipt.previousPid = prior.runtime.pid;
    const tabs = await page.evaluate(() =>
      Object.values(window.__test.getCanvasStore().panels).flatMap((panel) => panel.tabs)
    );
    const sourceTab = tabs.find((tab) => tab.type === 'page' && tab.entityId === prior.pageId);
    assert.ok(sourceTab, 'The source notebook must restore after restart');
    await page.getByTestId(`tab-${sourceTab.id}`).click();
    const notebook = page.locator(`[data-page-id=${JSON.stringify(prior.pageId)}]`);
    const inspect = () =>
      page.evaluate(
        (documentId) =>
          window.electronAPI.notebook.execute({ documentId, operation: { kind: 'inspect-copy' } }),
        prior.pageId
      );
    assert.deepEqual(
      tableBlocks((await inspect()).copy.content),
      tableBlocks(prior.before.copy.content)
    );
    const finish = notebook.getByRole('button', { name: 'Finish saving table', exact: true });
    await expect(finish).toBeVisible();
    await capture('restart-discovered-recoverable-table');
    await finish.click();
    const refs = (node) => [
      ...(node.type === 'embed' && node.attrs?.type === 'table-reference'
        ? [node.attrs.data.reference]
        : []),
      ...(node.content ?? []).flatMap(refs),
    ];
    await expect.poll(async () => refs((await inspect()).copy.content).length).toBe(1);
    const source = await inspect();
    assert.equal(source.dirty, false);
    const reference = refs(source.copy.content)[0];
    assert.equal(reference.documentId, prior.tableId);
    const headBytes = readFileSync(join(prior.packageRoot, '.forge', 'table.json'), 'utf8');
    const head = JSON.parse(headBytes);
    assert.equal(head.id, prior.tableId);
    assert.equal(head.status, 'active');
    assert.equal(head.snapshot.data.cells[0][0].value, 'baseline-retained');
    const durableBytes = readFileSync(
      join(workspaceRoot, '.forge', 'table-transitions', prior.intentFile),
      'utf8'
    );
    assert.equal(
      durableBytes,
      readFileSync(join(dirname(resolve(values.source)), 'durable-intent.json'), 'utf8')
    );
    const list = await page.evaluate(
      async (workspaceRoot) =>
        (await import('/src/platform/index.ts'))
          .platform()
          .fs.tableDocument({ kind: 'list-promotions', workspaceRoot }),
      workspaceRoot
    );
    assert.deepEqual(list, { kind: 'promotions', promotions: [] });
    receipt.reference = reference;
    receipt.source = source;
    receipt.tableId = head.id;
    receipt.promotionId = prior.promotionId;
    writeFileSync(join(out, 'recovered-head.json'), headBytes);
    await capture('recovered-same-table-after-native-restart');
  }
  assert.deepEqual(receipt.pageErrors, []);
  if (values.mode === 'verify') assert.deepEqual(receipt.consoleErrors, []);
  receipt.mode = values.mode;
}
