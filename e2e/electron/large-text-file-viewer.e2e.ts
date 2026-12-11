// @electron-lane linux
import { readFileSync, statSync, writeFileSync } from 'fs';
import { join } from 'path';
import type { Page } from '@playwright/test';

import { expect, fileTreeItemByName, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const READ_BASES = 'ACGT'.repeat(25);
const TEN_MB = 10 * 1024 * 1024;

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'large-text-file-viewer' });
    const reads = makeFastqAtLeastBytes(TEN_MB);
    writeFileSync(join(ws.dir, 'reads.txt'), reads, 'utf-8');
    writeFileSync(join(ws.dir, 'reads.fastq'), reads, 'utf-8');
    ws.git('add reads.txt reads.fastq');
    ws.git('commit -m "Add large text and FASTQ fixtures"');
    await use(ws);
    ws.cleanup();
  },
});

function makeFastqAtLeastBytes(targetBytes: number): string {
  const quality = 'I'.repeat(READ_BASES.length);
  const chunks: string[] = [];
  let size = 0;
  for (let i = 0; size < targetBytes; i++) {
    const record = `@read_${String(i).padStart(6, '0')}\n${READ_BASES}\n+\n${quality}\n`;
    chunks.push(record);
    size += Buffer.byteLength(record, 'utf-8');
  }
  return chunks.join('');
}

function recordFailures(page: Page): string[] {
  const failures: string[] = [];
  page.on('pageerror', (err) => failures.push(`pageerror: ${err.message}`));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /\[TextViewerTab\]|CodeMirror|Unhandled/i.test(message.text())
    ) {
      failures.push(`${message.type()}: ${message.text()}`);
    }
  });
  return failures;
}

async function openFromTree(page: Page, filename: string) {
  const item = fileTreeItemByName(page, filename);
  await expect(item).toBeVisible({ timeout: 15000 });
  await item.dblclick();
}

test('roughly 10 MB text file opens as a large text preview, not a failed or fully editable editor', async ({
  page,
}) => {
  const failures = recordFailures(page);

  await openFromTree(page, 'reads.txt');

  const preview = page.getByTestId('large-text-preview');
  await expect(preview).toBeVisible({ timeout: 30000 });
  await expect(preview.getByText('reads.txt')).toBeVisible();
  await expect(page.getByText(/10\.\d MB/)).toBeVisible();
  await expect(page.getByText(/@read_000000/)).toBeVisible();

  await expect(page.getByText(/File too large to display/i)).toHaveCount(0);
  await expect(page.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(0);
  expect(failures).toEqual([]);
});

test('roughly 10 MB FASTQ opens its first read in the sequence viewer, not a failed or fully editable editor', async ({
  page,
  workspace,
}) => {
  const failures = recordFailures(page);
  const fastqPath = join(workspace.dir, 'reads.fastq');
  const original = readFileSync(fastqPath);
  expect(statSync(fastqPath).size).toBeGreaterThanOrEqual(TEN_MB);

  await openFromTree(page, 'reads.fastq');

  const source = page.getByTestId('sequence-text-tab');
  await expect(source).toBeVisible({ timeout: 30000 });
  await expect(source.getByText(/Read-only/)).toBeVisible();
  await expect(
    source.getByTestId('sequence-text-viewport').getByText('@read_000000', { exact: true })
  ).toBeVisible();
  await expect(page.getByTestId('large-text-preview')).toHaveCount(0);
  await expect(page.getByTestId('sequence-loaded')).toHaveCount(0);
  const opened = await page.evaluate(
    (path) =>
      Object.values(window.__test!.getCanvasStore().panels)
        .flatMap((panel) => panel.tabs)
        .filter((candidate) => candidate.entityId === path)
        .map((candidate) => candidate.type),
    fastqPath
  );
  expect(opened).toEqual(['text']);

  await expect(page.getByText(/File too large to display/i)).toHaveCount(0);
  await expect(page.locator('[data-testid="text-editor"] .cm-editor')).toHaveCount(0);
  expect(readFileSync(fastqPath)).toEqual(original);
  expect(failures).toEqual([]);
});
