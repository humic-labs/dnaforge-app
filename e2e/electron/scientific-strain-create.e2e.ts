// @electron-lane linux
import { waitForScientificSequenceIdentity } from './helpers/scientific-sequence-identity';
import { readLimsEntityProjectionById } from './helpers/lims-audit-oracle';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { scientificIdentityPath } from '../../packages/core/scientific-objects/src/workspace';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import { expect } from './electron-fixtures';
import { standaloneGenBankTest as test } from './fixtures/standalone-genbank';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { openLimsRegistry, expandLimsRegistry } from './lims-shared';

test('ordinary Add and Create strain accepts the declared genotype before delivery and reopens accepted Registry data over a working edit', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const errors: string[] = [];
  const observe = (window: typeof page) => {
    window.on('pageerror', (error) => errors.push(error.message));
    window.on('console', (message) => {
      if (message.type() === 'error' && /scientific|strain|reconcile/iu.test(message.text()))
        errors.push(message.text());
    });
  };
  observe(page);
  const row = await waitForScientificSequenceIdentity(page, workspace.dir, workspace.gbFile);
  const identity = parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
  const source = readFileSync(workspace.gbFile, 'utf8');
  const enrolled = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        operationId: 'enroll-strain-create',
        expectedHead: null,
        source: {
          kind: 'documents' as const,
          entries: [
            {
              resourceId: row.documentId,
              path: basename(workspace.gbFile),
              representation: { format: 'genbank-v1', text: source },
            },
          ],
        },
      },
    }
  );
  expect(enrolled.delivery).toMatchObject({ kind: 'complete' });
  const name = 'BY4741 planning background';
  const genotype = 'MATa his3Δ1 leu2Δ0 met15Δ0 ura3Δ0';
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'Strains', exact: true }).click();
  const create = page
    .getByRole('menu', { name: 'Strains actions' })
    .getByRole('menuitem', { name: 'Create', exact: true });
  await create.focus();
  await create.press('Enter');
  const form = page.getByTestId('strain-creation-form');
  await form.getByTestId('strain-name-input').fill(name);
  await form.getByTestId('strain-field-genotypeCanonical').fill(genotype);
  await form.getByRole('button', { name: 'Create strain', exact: true }).click();
  await expect(form).toHaveCount(0, { timeout: 20_000 });
  const current = await page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity },
  });
  expect(current.head).not.toBe(enrolled.currentHead);
  const strain = current.entries.find((entry) => entry.document.kind === 'strain');
  if (!strain) throw new Error('The created strain has no accepted identity.');
  const path = join(workspace.dir, strain.path);
  const original = readFileSync(path, 'utf8');
  expect(JSON.parse(original)).toMatchObject({
    id: strain.resourceId,
    kind: 'strain',
    name,
    fields: { genotypeCanonical: genotype },
    source: { type: 'manual', values: {} },
  });
  const accepted = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.read(input),
    {
      workspaceRoot: workspace.dir,
      request: { workspace: identity, resourceId: strain.resourceId },
    }
  );
  expect(accepted?.representation?.text).toBe(original);
  expect(workspace.git(`log -1 --format=%s -- ${scientificIdentityPath}`)).toBe(
    `Add strain ${name}`
  );
  expect(workspace.git('status --porcelain')).toBe('');
  writeFileSync(path, 'external unsubmitted strain edit\n');
  const { app: reopenedApp, page: reopened } = await relaunchElectron(undefined, 'window');
  observe(reopened);
  await openLimsRegistry(reopened);
  await expandLimsRegistry(reopened);
  await reopened.getByTestId('lims-registry-search').fill(name);
  await expect(reopened.getByTestId(`lims-registry-row-${strain.resourceId}`)).toContainText(name);
  const registry = await readLimsEntityProjectionById(reopenedApp, strain.resourceId);
  expect(registry).toHaveLength(1);
  expect(registry[0].name).toBe(name);
  expect(JSON.parse(registry[0].fields)).toMatchObject({ genotypeCanonical: genotype });
  expect(readFileSync(path, 'utf8')).toBe('external unsubmitted strain edit\n');
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(source);
  expect(errors).toEqual([]);
});
