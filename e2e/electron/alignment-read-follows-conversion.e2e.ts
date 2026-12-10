// @electron-lane linux
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test, expect } from './electron-fixtures';

interface ConversionTestWindow {
  electronAPI: {
    workspace: {
      createEmptyWorkspace(input: { name: string }): Promise<{ rootPath: string }>;
    };
  };
  __test: {
    mountFolderInPlace(root: string): Promise<void>;
    waitForWorkspaceReconcileIdle(root: string): Promise<void>;
  };
  __storeRefs?: { verificationStore?: unknown };
}

const FIXTURES_DIR = resolve(
  process.cwd(),
  'apps/desktop/src/features/alignment-manager/__tests__/__fixtures__/staleness-detection'
);
const REFERENCE_GENBANK = readFileSync(join(FIXTURES_DIR, 'reference.gb'), 'utf-8');
const REFERENCE_SEQUENCE = parseGenBankFull(REFERENCE_GENBANK).sequence.toUpperCase();
const QUERY_SEQUENCE = parseGenBankFull(
  readFileSync(join(FIXTURES_DIR, 'reference-with-substitutions.gb'), 'utf-8')
).sequence.toUpperCase();
const QUERY_FINGERPRINT = `seq-v1:dna:linear:sha256:${createHash('sha256').update(QUERY_SEQUENCE).digest('hex')}`;

test('a saved alignment re-runs after its plain reference and read both become packages', async ({
  page,
}) => {
  await page.waitForFunction(() => {
    const w = window as unknown as ConversionTestWindow;
    return (
      !!w.electronAPI?.workspace?.createEmptyWorkspace &&
      typeof w.__test?.mountFolderInPlace === 'function' &&
      !!w.__storeRefs?.verificationStore
    );
  });
  const projectRoot = await page.evaluate(async () => {
    const w = window as unknown as ConversionTestWindow;
    const project = await w.electronAPI.workspace.createEmptyWorkspace({
      name: 'Alignment read follows conversion',
    });
    return project.rootPath;
  });

  writeFileSync(join(projectRoot, 'reference.gb'), REFERENCE_GENBANK);
  writeFileSync(join(projectRoot, 'clone.fasta'), `>clone\n${QUERY_SEQUENCE}\n`);
  writeFileSync(
    join(projectRoot, 'reference.gb.waypoint.json'),
    JSON.stringify({
      type: 'alignment-history',
      version: '3.0',
      savedAt: '2026-10-27T00:00:00.000Z',
      reference: { name: 'reference.gb', checksum: 'sha256:recorded-before-conversion' },
      activeSessionId: 'session-clone',
      sessions: [
        {
          id: 'session-clone',
          name: 'Clone verification',
          createdAt: '2026-10-27T00:00:00.000Z',
          mode: 'one-per-clone',
          tracks: [
            {
              id: 'track-clone',
              queryPath: 'clone.fasta',
              queryFingerprint: QUERY_FINGERPRINT,
              label: 'clone',
              alignment: {
                alignedReference: REFERENCE_SEQUENCE,
                alignedQuery: QUERY_SEQUENCE,
                identity: 99,
                coverageStart: 1,
                coverageEnd: REFERENCE_SEQUENCE.length,
                algorithm: 'minimap2',
              },
              mutations: [],
              status: 'variants',
              alignedAt: '2026-10-27T00:00:00.000Z',
            },
          ],
        },
      ],
      viewPreferences: {},
    })
  );

  await page.evaluate(async (root) => {
    const w = window as unknown as ConversionTestWindow;
    await w.__test.mountFolderInPlace(root);
    await w.__test.waitForWorkspaceReconcileIdle(root);
  }, projectRoot);

  const readProduct = join(projectRoot, 'clone', 'clone.gb');
  await expect.poll(() => existsSync(readProduct), { timeout: 20_000 }).toBe(true);
  expect(existsSync(join(projectRoot, 'clone.fasta'))).toBe(false);
  expect(existsSync(join(projectRoot, 'reference', 'reference.gb'))).toBe(true);

  const consoleFailures: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      consoleFailures.push(`${message.type()}: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => consoleFailures.push(`pageerror: ${error.message}`));

  const pairwiseQueries: string[] = [];
  await page.route('**/operations/pairwise-session-alignment', async (route) => {
    const submission = route.request().postDataJSON() as { input?: { queries?: unknown[] } };
    for (const query of submission.input?.queries ?? []) {
      pairwiseQueries.push(JSON.stringify(query).toUpperCase());
    }
    await route.continue();
  });

  await page
    .locator(
      `[data-testid="file-tree-item"][data-entry-path="${join(projectRoot, 'reference', 'reference.gb')}"], [data-testid="file-tree-item"][data-entry-path="${join(projectRoot, 'reference')}"]`
    )
    .first()
    .dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('toolbar-alignments').click();
  const staleBanner = page
    .locator('[role="alert"]')
    .filter({ hasText: 'Reference sequence has changed' });
  await staleBanner.locator('button').filter({ hasText: 'Re-run all' }).click();

  await expect
    .poll(() => pairwiseQueries.length, {
      timeout: 60_000,
      message: `re-run should find the converted read by its bases; console: ${consoleFailures.join(' | ')}`,
    })
    .toBeGreaterThan(0);
  expect(pairwiseQueries.some((query) => query.includes(QUERY_SEQUENCE))).toBe(true);
  expect(existsSync(readProduct)).toBe(true);
  expect(readFileSync(readProduct, 'utf-8')).toMatch(/^LOCUS\s+clone\s/m);
});
