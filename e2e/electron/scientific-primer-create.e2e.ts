// @electron-lane linux
import { waitForScientificSequenceIdentity } from './helpers/scientific-sequence-identity';
import { readLimsEntityProjectionById } from './helpers/lims-audit-oracle';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { scientificIdentityPath } from '../../packages/core/scientific-objects/src/workspace';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import { expect, fileTreeItemByName } from './electron-fixtures';
import { standaloneGenBankTest as test } from './fixtures/standalone-genbank';
import { openRootAddPicker } from './helpers/explorer-add-picker';

test('ordinary Add and Save accepts an exact modified RNA oligo before publication and reopens the same identity', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const errors: string[] = [];
  const observe = (window: typeof page) => {
    window.on('pageerror', (error) => errors.push(error.message));
    window.on('console', (message) => {
      if (message.type() === 'error' && /scientific|primer|reconcile/iu.test(message.text()))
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
        operationId: 'enroll-primer-create',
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
  const before = await page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity },
  });
  const name = 'Modified RNA screening oligo';
  const notation = '/5Phos/rArCrGrUrArCrGrUrArCrGrU/3SpC3/';
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'RNA oligos', exact: true }).click();
  const create = page
    .getByRole('menu', { name: 'RNA oligos actions' })
    .getByRole('menuitem', { name: 'Create', exact: true });
  await create.focus();
  await create.press('Enter');
  const form = page.getByTestId('primer-creation-tab');
  await expect(form.getByTestId('primer-order-type')).toHaveText('RNA Oligo');
  await form.getByTestId('primer-name-input').fill(name);
  await form.getByTestId('primer-sequence-input').fill(notation);
  await form.getByRole('button', { name: 'Save Primer', exact: true }).click();
  await expect(form).toHaveCount(0, { timeout: 20_000 });
  const current = await page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity },
  });
  expect(current.head).not.toBe(before.head);
  const primer = current.entries.find((entry) => entry.document.kind === 'primer');
  expect(primer).toBeDefined();
  if (!primer) throw new Error('The created oligo has no accepted identity.');
  expect(current.entries.find((entry) => entry.resourceId === row.documentId)?.revisionId).toBe(
    before.entries[0].revisionId
  );
  const path = join(workspace.dir, primer.path);
  const artifact = JSON.parse(readFileSync(path, 'utf8'));
  expect(artifact).toMatchObject({
    id: primer.resourceId,
    artifactRevision: 1,
    name,
    sequence: { bases: 'ACGUACGUACGU' },
    oligo: { orderType: 'rna', notation },
  });
  const snapshot = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.read(input),
    {
      workspaceRoot: workspace.dir,
      request: { workspace: identity, resourceId: primer.resourceId },
    }
  );
  expect(snapshot?.representation?.text).toBe(readFileSync(path, 'utf8'));
  const catalog = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.catalog(input),
    { workspaceRoot: workspace.dir, request: { workspace: identity } }
  );
  expect(catalog.head).toBe(current.head);
  expect(catalog.entries.find((entry) => entry.resourceId === primer.resourceId)?.revisionId).toBe(
    primer.revisionId
  );
  for (const entry of catalog.entries)
    expect(Object.keys(entry).sort()).toEqual([
      'lastPath',
      'path',
      'resourceId',
      'revisionId',
      'tombstone',
    ]);
  expect(
    execFileSync('git', ['log', '-1', '--format=%s'], { cwd: workspace.dir, encoding: 'utf8' })
  ).toContain(`Add primer ${name}`);
  expect(
    execFileSync('git', ['show', `HEAD:${scientificIdentityPath}`], {
      cwd: workspace.dir,
      encoding: 'utf8',
    })
  ).toContain(primer.resourceId);
  const { app: reopenedApp, page: reopened } = await relaunchElectron(undefined, 'window');
  observe(reopened);
  await fileTreeItemByName(reopened, basename(path)).dblclick();
  await expect(
    reopened
      .getByTestId('primer-creation-tab')
      .getByRole('button', { name: 'Edit Name', exact: true })
  ).toHaveText(name);
  await expect(reopened.getByTestId('primer-sequence-input')).toHaveAttribute(
    'data-oligo-notation',
    notation
  );
  const registry = await readLimsEntityProjectionById(reopenedApp, primer.resourceId).then((rows) =>
    rows.map(({ id, name }) => ({ id, name }))
  );
  expect(registry).toEqual([expect.objectContaining({ id: primer.resourceId, name })]);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(source);
  expect(errors).toEqual([]);
});
