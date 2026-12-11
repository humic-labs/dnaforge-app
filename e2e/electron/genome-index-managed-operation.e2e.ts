// @electron-lane macos-gpu
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { expect, test as electronTest } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';

const repoRoot = resolve(__dirname, '../..');
const originalIndexerPath = process.env.DNA_INDEXER_PATH;
const originalRealIndexer = process.env.E2E131_REAL_INDEXER;
const helperSuffix =
  process.platform === 'darwin' && process.arch === 'arm64'
    ? 'aarch64-apple-darwin'
    : process.platform === 'darwin' && process.arch === 'x64'
      ? 'x86_64-apple-darwin'
      : process.platform === 'linux' && process.arch === 'arm64'
        ? 'aarch64-unknown-linux-musl'
        : process.platform === 'linux' && process.arch === 'x64'
          ? 'x86_64-unknown-linux-musl'
          : null;
const bundledIndexer = helperSuffix
  ? join(repoRoot, 'apps', 'desktop', 'resources', 'helpers', `dna-indexer-${helperSuffix}`)
  : '';
const targetIndexer = join(
  repoRoot,
  'target',
  'release',
  process.platform === 'win32' ? 'dna-indexer.exe' : 'dna-indexer'
);
const configuredIndexer =
  originalIndexerPath && existsSync(originalIndexerPath) ? originalIndexerPath : null;
const inheritedRealIndexer =
  originalRealIndexer && existsSync(originalRealIndexer) ? originalRealIndexer : null;
const realIndexer = inheritedRealIndexer
  ? inheritedRealIndexer
  : configuredIndexer
    ? configuredIndexer
    : existsSync(bundledIndexer)
      ? bundledIndexer
      : existsSync(targetIndexer)
        ? targetIndexer
        : null;
const test = electronTest.extend<{ indexerProbe: string }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires explicit fixture dependencies.
  indexerProbe: async ({}, use) => {
    if (!realIndexer) throw new Error('A built dna-indexer helper is required.');
    const root = mkdtempSync(join(tmpdir(), 'managed-genome-index-'));
    try {
      symlinkSync(resolve(realIndexer), join(root, 'real-indexer'));
      writeFileSync(
        join(root, 'dna-indexer'),
        `#!/bin/sh
set -eu
root="$(dirname "$0")"
if [ "\${1:-}" = ingest-gff3 ]; then
  echo $$ > "$root/indexer.pid"
  echo started >> "$root/started.log"
  kill -STOP $$
fi
exec "$root/real-indexer" "$@"
`,
        { mode: 0o755 }
      );
      await use(root);
    } finally {
      const pid = indexerPid(root);
      if (pid !== null && signalIndexer(pid, 0)) signalIndexer(pid, 'SIGKILL');
      rmSync(root, { recursive: true, force: true });
    }
  },
  electronLaunchConfig: async ({ indexerProbe }, use) => {
    await use({ dnaIndexerPath: join(indexerProbe, 'dna-indexer') });
  },
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'managed-genome-index' });
    const sourcePath = join(workspace.dir, 'slow.gff3');
    const fastaPath = join(workspace.dir, 'slow.fa');
    writeFileSync(fastaPath, `>chr1\n${'A'.repeat(2_000)}\n`, 'utf8');
    writeFileSync(
      sourcePath,
      [
        '##gff-version 3',
        '##sequence-region chr1 1 2000',
        'chr1\tDNAForge\tgene\t10\t100\t.\t+\t.\tID=gene-1;Name=Example',
        '',
      ].join('\n'),
      'utf8'
    );
    workspace.files.push(sourcePath, fastaPath);
    workspace.git('add .');
    workspace.git('commit -m "Add controlled genome source"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test.use({ sidecarOwnership: 'electron' });

function indexerPid(root: string): number | null {
  const pidPath = join(root, 'indexer.pid');
  if (!existsSync(pidPath)) return null;
  const pid = Number(readFileSync(pidPath, 'utf8').trim());
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

function signalIndexer(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

function releaseControlledIndexer(root: string): void {
  const pid = indexerPid(root);
  if (pid !== null) signalIndexer(pid, 'SIGCONT');
}

test.skip(process.platform === 'win32', 'The controlled indexer wrapper is POSIX-only.');
test.skip(!realIndexer, 'A built dna-indexer helper is required for the managed operation proof.');

test('closing and reopening an indexing tab rejoins one durable Jobs operation', async ({
  electronApp,
  page,
  indexerProbe,
}) => {
  const startedPath = join(indexerProbe, 'started.log');
  test.setTimeout(120_000);
  const sourceName = 'slow.gff3';
  const source = page.locator(
    `[data-testid="file-tree-item"][data-entry-path$=${JSON.stringify(`/${sourceName}`)}]`
  );
  await expect(source).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(
      () =>
        electronApp.evaluate(
          () =>
            (
              globalThis as unknown as {
                __waypointTest: { getSidecarSessionState(): { state: string } };
              }
            ).__waypointTest.getSidecarSessionState().state
        ),
      { timeout: 45_000 }
    )
    .toBe('ready');

  try {
    await source.dblclick();
    await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => existsSync(startedPath), { timeout: 30_000 }).toBe(true);

    await page.getByTestId('jobs-button').click();
    const jobs = page.getByTestId('jobs-sidebar');
    await expect(jobs).toBeVisible();
    const indexRows = jobs.locator('[data-testid^="job-row-"]').filter({ hasText: 'Index genome' });
    await expect(indexRows).toHaveCount(1);
    await expect(indexRows.first()).toContainText(/Queued|Running/);

    const tab = page.locator('[role="tab"][data-tab-id]').filter({ hasText: 'slow' });
    const tabId = await tab.getAttribute('data-tab-id');
    if (!tabId) throw new Error('The pending indexed-genome tab has no stable tab identity.');
    await tab.hover();
    await page.getByTestId(`tab-close-${tabId}`).click();
    await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);
    await expect(indexRows).toHaveCount(1);

    await page.getByTestId('files-button').click();
    await expect(source).toBeVisible();
    await source.dblclick();
    await expect(page.getByTestId('indexed-genome-tab')).toBeVisible();
    await page.getByTestId('jobs-button').click();
    await expect(indexRows).toHaveCount(1);

    releaseControlledIndexer(indexerProbe);
    await expect
      .poll(
        () => {
          const pid = indexerPid(indexerProbe);
          return pid !== null && signalIndexer(pid, 0);
        },
        { timeout: 15_000 }
      )
      .toBe(false);
    await expect(indexRows.first()).toContainText(/Completed|Failed|Canceled|Interrupted/, {
      timeout: 60_000,
    });
    const terminalRowText = await indexRows.first().innerText();
    expect(terminalRowText).toContain('Completed');
    await expect(page.getByTestId('indexed-genome-loading')).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByTestId('indexed-genome-identity')).toContainText('slow');
    expect(readFileSync(startedPath, 'utf8').trim().split('\n')).toEqual(['started']);
  } finally {
    releaseControlledIndexer(indexerProbe);
  }
});
