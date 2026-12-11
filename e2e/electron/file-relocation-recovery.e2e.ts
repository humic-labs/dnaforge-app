// @electron-lane linux
import { fileTreeItemByPath } from './helpers/project-files';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { decodeSequenceDocument } from '@waypoint/sequence-utils';
import { test, expect } from './electron-fixtures';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import { parseSequencePackageDocument } from '../../apps/desktop/src/db/sequence-package';

const row = (page: Page, path: string) => fileTreeItemByPath(page, path).first();
async function prepare(page: Page) {
  await page.evaluate(async () =>
    window.__scenarios!.applyDevScenarioPreset('sequence-package-metadata')
  );
  const root = (await mountedScenarioFolder(page, 'sequence-metadata')).path;
  const packageRoot = join(root, 'sequences', 'pUC19-package');
  const source = join(packageRoot, 'physical-pUC19.gb');
  const document = parseSequencePackageDocument(
    readFileSync(join(packageRoot, '.forge/plasmid.json'), 'utf8')
  );
  await page
    .getByTestId('sequence-metadata-drawer')
    .getByRole('button', { name: 'Close metadata' })
    .click();
  const label = await page.evaluate(() => {
    const canvas = window.__test!.getCanvasStore();
    const panel = canvas.focusedPanelId ? canvas.panels[canvas.focusedPanelId] : null;
    return panel?.tabs.find((tab) => tab.id === panel.activeTabId)?.label;
  });
  if (label) await page.getByRole('button', { name: `Close ${label}`, exact: true }).click();
  await expect(page.getByTestId('sequence-loaded')).toHaveCount(0);
  await expect(row(page, packageRoot)).toBeVisible();
  return { root, packageRoot, source, document };
}
async function moveWithPicker(page: Page, path: string) {
  await row(page, path).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to…', exact: true }).click();
}

test('native picker relocation retains a managed package identity and exact bytes through cold reopen', async ({
  page,
  electronApp,
  relaunchElectron,
}) => {
  const prepared = await prepare(page);
  const bytes = readFileSync(prepared.source);
  const marker = readFileSync(join(prepared.packageRoot, '.forge/plasmid.json'));
  const destination = join(prepared.root, 'pUC19-package');
  await installOpenDialogQueue(electronApp, [[prepared.root]]);
  await moveWithPicker(page, prepared.packageRoot);
  await expect.poll(() => existsSync(destination)).toBe(true);
  expect(existsSync(prepared.packageRoot)).toBe(false);
  expect(readFileSync(join(destination, 'physical-pUC19.gb'))).toEqual(bytes);
  expect(readFileSync(join(destination, '.forge/plasmid.json'))).toEqual(marker);
  await expect(row(page, destination)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry move update' })).toHaveCount(0);
  await restoreOpenDialog(electronApp);
  page = await relaunchElectron(prepared.root);
  const opened = await page.evaluate(
    async (path) => window.__test!.openFileAndGetDocument(path),
    join(destination, 'physical-pUC19.gb')
  );
  expect(opened?.documentId).toBe(prepared.document.id);
  await expect(page.getByTestId('sequence-loaded')).toHaveAttribute(
    'data-document-id',
    prepared.document.id
  );
  expect(readFileSync(join(destination, 'physical-pUC19.gb'))).toEqual(bytes);
});

test('native move retains settled package and LIMS references after a real export write denial; retry writes no new audit', async ({
  page,
  electronApp,
}) => {
  const prepared = await prepare(page);
  const bytes = readFileSync(prepared.source);
  const hash = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const decoded = decodeSequenceDocument(bytes.toString('utf8'), {
    path: prepared.source,
  }).sequence;
  const seeded = await page.evaluate(
    async (input) => {
      const rows = await window.electronAPI.db.select<{ id: number }>(
        'SELECT s.id FROM sequences s JOIN indexed_files f ON f.id=s.file_id WHERE f.path=?',
        [input.targetFilePath]
      );
      if (rows.length !== 1) throw new Error('Expected one indexed native sequence owner');
      return (
        window as unknown as {
          __test: {
            seedBoundPrimerArtifact(seed: typeof input & { bindingSequenceId: number }): Promise<{
              primerId: string;
              artifactPath: string;
            }>;
          };
        }
      ).__test.seedBoundPrimerArtifact({ ...input, bindingSequenceId: rows[0].id });
    },
    {
      workspaceRoot: prepared.root,
      name: 'Move_reference',
      sequence: decoded.sequence.slice(0, 20).toUpperCase(),
      targetDocumentId: prepared.document.id,
      targetFilePath: prepared.source,
      targetLength: decoded.sequence.length,
      targetTopology: decoded.circular ? ('circular' as const) : ('linear' as const),
      bindingStart: 0,
      bindingEnd: 20,
      bindingStrand: 1 as const,
    }
  );
  const primerPath = seeded.artifactPath;
  const primerBytes = readFileSync(primerPath);
  const primer = JSON.parse(primerBytes.toString('utf8'));
  expect(primer).toMatchObject({
    schema: 'dnaforge.primer',
    schemaVersion: 3,
    bindings: [{ target: { documentId: prepared.document.id } }],
  });
  const id = await page.evaluate(
    async ({ path, hash, root }) => {
      const owners = await window.electronAPI.db.select<{ id: number }>(
        'SELECT id FROM workspaces WHERE path=? AND archived_at IS NULL AND trashed_at IS NULL',
        [root]
      );
      if (owners.length !== 1) throw new Error('Expected one native workspace owner');
      const entity = await window.electronAPI.lims.registerEntity({
        id: crypto.randomUUID(),
        kind: 'plasmid',
        name: 'Relocation recovery fixture',
        workspaceId: owners[0].id,
        fields: {
          sequence: {
            mode: 'file',
            relPath: path,
            topology: 'circular',
            length: 2686,
            contentHash: hash,
            sourceFormat: 'gb',
          },
        },
      });
      return entity.id;
    },
    { path: prepared.source, hash, root: prepared.root }
  );
  const exportManifest = join(prepared.root, '.waypoint/lims/manifest.json');
  expect(existsSync(exportManifest)).toBe(true);
  chmodSync(exportManifest, 0o400);
  const destination = join(prepared.root, 'pUC19-package');
  try {
    await installOpenDialogQueue(electronApp, [[prepared.root]]);
    await moveWithPicker(page, prepared.packageRoot);
    const retry = page.getByRole('button', { name: 'Retry move update', exact: true });
    await expect(retry).toBeVisible();
    expect(existsSync(prepared.packageRoot)).toBe(false);
    expect(readFileSync(join(destination, 'physical-pUC19.gb'))).toEqual(bytes);
    const state = async () =>
      page.evaluate(
        async (id) => ({
          entities: await window.electronAPI.lims.queryEntities({ kind: 'plasmid' }),
          audit: await window.electronAPI.db.select(
            'SELECT event_seq FROM lims_audit ORDER BY event_seq'
          ),
          bindings: await window.electronAPI.db.select(
            'SELECT id,primer_id,sequence_id,binding_start,binding_end,strand FROM primer_bindings ORDER BY id'
          ),
          id,
        }),
        id
      );
    const settled = await state();
    expect(
      settled.bindings.filter((binding) => binding.primer_id === seeded.primerId)
    ).toHaveLength(1);
    const entity = settled.entities.find((entry) => entry.id === id);
    expect(entity?.fields.sequence).toMatchObject({
      relPath: join(destination, 'physical-pUC19.gb'),
    });
    expect(readFileSync(primerPath)).toEqual(primerBytes);
    const settledPrimer = readFileSync(primerPath);
    chmodSync(exportManifest, 0o600);
    await retry.click();
    await expect(retry).toHaveCount(0);
    await expect
      .poll(async () => ({
        root: (await mountedScenarioFolder(page, 'sequence-metadata')).path,
        pending: await page.getByRole('status').filter({ hasText: 'File moved.' }).count(),
      }))
      .toEqual({ root: prepared.root, pending: 0 });
    const recovered = await state();
    expect(recovered.audit).toEqual(settled.audit);
    expect(recovered.bindings).toEqual(settled.bindings);
    expect(readFileSync(primerPath)).toEqual(settledPrimer);
    expect(recovered.entities.filter((entry) => entry.id === id)).toHaveLength(1);
    expect(readFileSync(join(destination, 'physical-pUC19.gb'))).toEqual(bytes);
    const opened = await page.evaluate(
      async (path) => window.__test!.openFileAndGetDocument(path),
      join(destination, 'physical-pUC19.gb')
    );
    expect(opened?.documentId).toBe(prepared.document.id);
    expect(JSON.parse(readFileSync(primerPath, 'utf8')).bindings[0].target.documentId).toBe(
      opened?.documentId
    );
    await expect(page.getByTestId('sequence-loaded')).toHaveAttribute(
      'data-document-id',
      prepared.document.id
    );
  } finally {
    chmodSync(exportManifest, 0o600);
    await restoreOpenDialog(electronApp);
  }
});

test('native picker refuses cross-project relocation with a bounded hint and unchanged package bytes', async ({
  page,
  electronApp,
  workspace,
}) => {
  const prepared = await prepare(page);
  const source = readFileSync(prepared.source);
  const marker = readFileSync(join(prepared.packageRoot, '.forge/plasmid.json'));
  await installOpenDialogQueue(electronApp, [[workspace.dir]]);
  await moveWithPicker(page, prepared.packageRoot);
  await expect(
    page.getByText(
      'Move this file inside its owning project. Moving between projects is not supported.',
      { exact: true }
    )
  ).toBeVisible();
  expect(readFileSync(prepared.source)).toEqual(source);
  expect(readFileSync(join(prepared.packageRoot, '.forge/plasmid.json'))).toEqual(marker);
  expect(existsSync(join(workspace.dir, 'pUC19-package'))).toBe(false);
  await restoreOpenDialog(electronApp);
});
