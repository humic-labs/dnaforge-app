// @electron-lane linux
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectPageErrors, test, expect, type Page } from './electron-fixtures';
import { jsonAttachment, pngAttachment } from '../helpers/test-attachments';
import { waitForWorkspaceReconciliation } from './helpers/renderer-workspace-mount';

function inventory(directory: string, prefix = ''): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      result[`${path}/`] = 'directory';
      Object.assign(result, inventory(join(directory, entry.name), path));
    } else
      result[path] = createHash('sha256')
        .update(readFileSync(join(directory, entry.name)))
        .digest('hex');
  }
  return result;
}

function row(page: Page, path: string) {
  return page
    .locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(path)}]`)
    .first();
}

async function expand(page: Page, path: string) {
  const item = row(page, path);
  await expect(item).toBeVisible();
  if ((await item.getAttribute('aria-expanded')) !== 'true') await item.click();
}

test('recovering a legacy job preserves every original member and opens stable converted results after restart', async ({
  page,
  relaunchElectron,
}, info) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  const root = await page.evaluate(
    async () =>
      (
        await window.electronAPI.workspace.createEmptyWorkspace({
          name: 'Recover legacy compute results',
        })
      ).rootPath
  );
  const source = join(root, 'compute/boltz/legacy-recovery');
  mkdirSync(join(source, 'nested'), { recursive: true });
  mkdirSync(join(source, 'empty'));
  const contents = {
    'model.pdb': Buffer.from(
      'HEADER    LEGACY COMPUTE RESULT\nATOM      1  CA  MET A   1       0.000   0.000   0.000  1.00 90.00           C\nEND\n'
    ),
    'result.gb': Buffer.from(
      'LOCUS       retained                  12 bp    DNA     linear   SYN 01-JAN-2026\nDEFINITION  Retained legacy compute sequence.\nACCESSION   retained\nFEATURES             Location/Qualifiers\nORIGIN\n        1 atgacgatcgat\n//\n'
    ),
    'nested/evidence.bin': Buffer.from([255, 0, 128]),
    '.original-receipt': Buffer.from('retain every member'),
    'large.txt': Buffer.alloc(1024 * 1024 + 1, 120),
  };
  for (const [path, bytes] of Object.entries(contents)) writeFileSync(join(source, path), bytes);
  const before = inventory(source);
  const jobId = await page.evaluate(
    async ({ root, source }) => {
      await window.__test.mountFolderInPlace(root);
      await window.__test.waitForWorkspaceReconcileIdle(root);
      const job = await window.electronAPI.compute.recordJobIntent({
        provider: 'boltz',
        toolId: 'boltz-2',
        label: 'Legacy recovery',
        settings: { recoveryFixture: true },
        costEstimate: null,
        costEstimateUnit: null,
        workspaceRoot: root,
        termsSnapshot: null,
      });
      await window.electronAPI.compute.markJobSubmitted(job.id, 'legacy-recovery');
      await window.electronAPI.compute.markJobImported(
        job.id,
        [`${source}/model.pdb`, `${source}/result.gb`],
        {
          receipt: { original: 'retained' },
          outputs: [{ name: 'scores', content: 'original preview' }],
        }
      );
      return job.id;
    },
    { root, source }
  );
  await page.getByTestId('settings-button').click();
  await page.getByTestId('settings-nav-integrations').click();
  const job = page.getByTestId(`compute-job-${jobId}`);
  await expect(job).toBeVisible();
  await info.attach('before-recovery', pngAttachment(await page.screenshot()));
  await job.getByTestId('compute-job-recover').click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Recovered results are available in Files' })
  ).toBeVisible();
  expect(inventory(source)).toEqual(before);
  const recovered = await page.evaluate(async (id) => {
    const jobs = await window.electronAPI.compute.listJobs();
    const job = jobs.find((item) => item.id === id);
    if (!job) throw new Error('Recovered job disappeared');
    return job.importedPaths;
  }, jobId);
  const structure = recovered.find((path) => path.endsWith('/model.pdb'));
  const sequence = recovered.find((path) => path.endsWith('.gb'));
  expect(structure, 'the cataloged structure keeps its identity as the original file').toBeTruthy();
  expect(sequence).toBeTruthy();
  expect(recovered.some((path) => path.endsWith('.dnaforge-molecular.json'))).toBe(false);
  const targetRoot = join(root, recovered[0].slice(root.length + 1).split('/')[0]);
  const settled = inventory(targetRoot);
  const openResults = async (current: Page) => {
    if (!(await current.getByTestId('files-sidebar').isVisible()))
      await current.getByTestId('files-button').click();
    await expand(current, targetRoot);
    await expect(row(current, join(targetRoot, 'large.txt'))).toBeVisible();
    await expand(current, join(targetRoot, 'nested'));
    await expect(row(current, join(targetRoot, 'nested/evidence.bin'))).toBeVisible();
    await row(current, structure!).dblclick();
    await expect(current.getByTestId('structure-3d-panel').filter({ visible: true })).toBeVisible();
    const relative = sequence!.slice(targetRoot.length + 1).split('/');
    let path = targetRoot;
    for (const part of relative.slice(0, -1)) {
      path = join(path, part);
      await expand(current, path);
    }
    const sourceItem = row(current, sequence!);
    if (await sourceItem.isVisible()) await sourceItem.dblclick();
    else await row(current, path).dblclick();
    await expect(current.getByTestId('sequence-loaded')).toBeVisible();
    await expect(
      current.getByText(/file integrity|document conflict|could not migrate/i)
    ).toHaveCount(0);
  };
  await openResults(page);
  await info.attach('after-recovery', pngAttachment(await page.screenshot()));
  const restarted = await relaunchElectron(root);
  restarted.on('pageerror', (error) => errors.push(error.message));
  await restarted.evaluate(waitForWorkspaceReconciliation, root);
  await openResults(restarted);
  expect(inventory(source)).toEqual(before);
  expect(inventory(targetRoot)).toEqual(settled);
  expect(errors).toEqual([]);
  await info.attach(
    'preserved-members',
    jsonAttachment({ before, after: inventory(source), recovered, settled })
  );
});
