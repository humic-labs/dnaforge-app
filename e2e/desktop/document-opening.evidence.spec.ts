import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './evidence-fixtures';

test('common document opening retains sequence identity on repeat @evidence', async ({
  desktopPage: page,
  evidenceScreenshotDir,
}) => {
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  const fixturePath = '/mock/test/workspace/e2e2690-pUC19.gb';
  const content = readFileSync(
    join(process.cwd(), 'test-fixtures/sequences/circular/pUC19.gb'),
    'utf8'
  );
  await page.evaluate(
    ({ path, content }) => {
      if (!window.__mockUtils?.setMockFileContent)
        throw new Error('Missing browser file fixture bridge');
      window.__mockUtils.setMockFileContent(path, content);
      window.__test!.closeAllTabs();
    },
    { path: fixturePath, content }
  );
  const first = await page.evaluate(
    (path) => window.__test!.openFileAndGetDocument(path),
    fixturePath
  );
  expect(first).not.toBeNull();
  if (!first) throw new Error('Sequence was not presented');
  expect(first.documentId).not.toBe(fixturePath);
  await expect
    .poll(() =>
      page.evaluate(
        (id) => window.__test!.getSequenceStore().getSequence(id)?.sequence.length ?? 0,
        first.documentId
      )
    )
    .toBe(2686);
  const second = await page.evaluate(
    (path) => window.__test!.openFileAndGetDocument(path),
    fixturePath
  );
  expect(second).toEqual(first);
  await expect(page.locator('[role="tab"][data-tab-type="sequence"]')).toHaveCount(1);
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible();
  expect(failures).toEqual([]);
  await page.screenshot({ path: join(evidenceScreenshotDir, 'document-opening.png') });
});
