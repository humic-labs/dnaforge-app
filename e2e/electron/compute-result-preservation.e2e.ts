// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './electron-fixtures';

const PDB =
  'HEADER    LEGACY COMPUTE RESULT\nATOM      1  CA  MET A   1       0.000   0.000   0.000  1.00 90.00           C\nEND\n';
const GENBANK =
  'LOCUS       retained                  12 bp    DNA     linear   SYN 01-JAN-2026\n' +
  'DEFINITION  Retained legacy compute sequence.\n' +
  'ACCESSION   retained\nFEATURES             Location/Qualifiers\n' +
  'ORIGIN\n        1 atgacgatcgat\n//\n';

function inventory(directory: string, prefix = ''): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) Object.assign(result, inventory(path, relative));
    else if (entry.isFile())
      result[relative] = createHash('sha256').update(readFileSync(path)).digest('hex');
  }
  return result;
}

function row(page: Page, path: string) {
  return page
    .locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(path)}]`)
    .first();
}

async function revealJob(page: Page, root: string, folder: string) {
  if (!(await page.getByTestId('files-sidebar').isVisible()))
    await page.getByTestId('files-button').click();
  await expect(page.getByTestId('files-sidebar')).toBeVisible();
  for (const path of [join(root, 'compute'), join(root, 'compute', 'boltz'), folder]) {
    const item = row(page, path);
    await expect(item).toBeVisible();
    if ((await item.getAttribute('aria-expanded')) !== 'true') await item.click();
    await expect(item).toHaveAttribute('aria-expanded', 'true');
  }
}

async function sequenceBinding(page: Page, path: string) {
  return page.evaluate(async (source) => {
    const rows = await window.electronAPI.db.select<
      Array<{ entity_id: string; object_uuid: string | null; status: string }>
    >('SELECT entity_id, object_uuid, status FROM catalog_entity_files WHERE path = ?', [source]);
    return rows[0] ?? null;
  }, path);
}

test('deferred legacy compute results retain bytes, file visibility and saved identity after native restart', async ({
  page,
  relaunchElectron,
}, info) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const root = await page.evaluate(async () => {
    const workspace = await window.electronAPI.workspace.createEmptyWorkspace({
      name: 'Legacy compute preservation',
    });
    return workspace.rootPath;
  });
  const folder = join(root, 'compute', 'boltz', 'legacy-job');
  mkdirSync(join(folder, 'nested'), { recursive: true });
  mkdirSync(join(folder, 'empty'));
  const files = {
    'model.pdb': Buffer.from(PDB),
    'result.gb': Buffer.from(GENBANK),
    'scores.json': Buffer.from('{"ptm":0.8,"origin":"legacy"}'),
    'compute-job.json': Buffer.from(
      JSON.stringify({ schemaVersion: 1, provider: 'boltz', remoteId: 'legacy-job' })
    ),
    'large.txt': Buffer.from('x'.repeat(1024 * 1024 + 1)),
    'nested/evidence.bin': Buffer.from([4, 0, 5, 255]),
    '.source-note': Buffer.from('Preserve exact source bytes.'),
  };
  for (const [path, bytes] of Object.entries(files)) writeFileSync(join(folder, path), bytes);
  const before = inventory(folder);
  await page.evaluate(async (path) => {
    await window.__test.mountFolderInPlace(path);
    await window.__test.waitForWorkspaceReconcileIdle(path);
  }, root);
  const sourcePath = join(folder, 'result.gb');
  const binding = await sequenceBinding(page, sourcePath);
  expect(binding).toMatchObject({ status: 'current' });

  const openFiles = async (current: Page) => {
    await revealJob(current, root, folder);
    await expect(row(current, join(folder, 'large.txt'))).toBeVisible();
    const nested = row(current, join(folder, 'nested'));
    if ((await nested.getAttribute('aria-expanded')) !== 'true') await nested.click();
    await expect(row(current, join(folder, 'nested', 'evidence.bin'))).toBeVisible();
    await row(current, join(folder, 'model.pdb')).dblclick();
    await expect(current.getByTestId('structure-3d-panel').filter({ visible: true })).toBeVisible();
    await row(current, sourcePath).dblclick();
    await expect(current.getByTestId('sequence-loaded')).toBeVisible();
    expect(inventory(folder)).toEqual(before);
    expect(readdirSync(folder)).toContain('empty');
    await expect(
      current.getByText(/file integrity|could not migrate|migration failed/i)
    ).toHaveCount(0);
  };
  await openFiles(page);
  const restarted = await relaunchElectron(root);
  restarted.on('pageerror', (error) => errors.push(error.message));
  await restarted.evaluate(async (path) => {
    await window.__test.waitForWorkspaceReconcileIdle(path);
  }, root);
  await openFiles(restarted);
  expect(await sequenceBinding(restarted, sourcePath)).toEqual(binding);
  expect(inventory(folder)).toEqual(before);
  expect(readdirSync(root).filter((name) => /prediction|result\.dnaforge/.test(name))).toEqual([]);
  expect(errors).toEqual([]);
  await info.attach(
    'legacy-compute-preserved-inventory',
    jsonAttachment({ root, before, after: inventory(folder), binding }, 2)
  );
});
