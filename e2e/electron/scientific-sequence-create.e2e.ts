// @electron-lane linux
import { waitForScientificSequenceIdentity } from './helpers/scientific-sequence-identity';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { scientificIdentityPath } from '../../packages/core/scientific-objects/src/workspace';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import {
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';
import { SEQUENCE_PACKAGE_FORMAT_VERSION } from '../../apps/desktop/src/db/sequence-package-contract';
import { expect, fileTreeItemByName } from './electron-fixtures';
import { standaloneGenBankTest as test } from './fixtures/standalone-genbank';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { userMessage } from '../../packages/core/user-messages/src';

test('ordinary Add and Create sequence accepts its exact format-6 package and reopens accepted bytes over a working edit', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const errors: string[] = [];
  const observe = (window: typeof page) => {
    window.on('pageerror', (error) => errors.push(error.message));
    window.on('console', (message) => {
      if (message.type() === 'error' && /scientific|sequence|reconcile/iu.test(message.text()))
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
        operationId: 'enroll-sequence-create',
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
  const name = 'Heat recovery rescue draft';
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
  const create = page
    .getByRole('menu', { name: 'DNA sequences actions' })
    .getByRole('menuitem', { name: 'Create', exact: true });
  await create.focus();
  await create.press('Enter');
  const input = page.getByTestId('file-tree-rename-input');
  await expect(input).toHaveValue('Untitled DNA sequence');
  await input.fill(name);
  await input.press('Enter');
  await expect(input).toHaveCount(0, { timeout: 20_000 });
  const paths = sequencePackagePaths(join(workspace.dir, name), { productFile: `${name}.gb` });
  const original = readFileSync(paths.productPath, 'utf8');
  const metadata = parseSequencePackageDocument(readFileSync(paths.metaPath, 'utf8'));
  expect(metadata).toMatchObject({
    formatVersion: SEQUENCE_PACKAGE_FORMAT_VERSION,
    name,
    product: { file: `${name}.gb` },
  });
  expect(metadata.assembly).toBeUndefined();
  const current = await page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity },
  });
  expect(current.head).not.toBe(enrolled.currentHead);
  const sequence = current.entries.find((entry) => entry.resourceId === metadata.id);
  expect(sequence).toBeDefined();
  if (!sequence) throw new Error('The new managed sequence has no accepted identity.');
  expect(sequence.path).toBe(`${name}/${name}.gb`);
  expect(sequence.document).toMatchObject({ kind: 'sequence', bases: '' });
  const exact = await page.evaluate((input) => window.electronAPI.scientificObjects.read(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity, resourceId: metadata.id },
  });
  expect(exact?.representation?.text).toBe(original);
  expect(workspace.git(`show HEAD:${scientificIdentityPath}`)).toContain(metadata.id);
  expect(workspace.git('status --porcelain')).toBe('');
  const binding = await page.evaluate(
    (path) =>
      window.electronAPI.db.select<{ entity_id: string }>(
        "SELECT entity_id FROM catalog_entity_files WHERE path = ? AND status = 'current'",
        [path]
      ),
    paths.root
  );
  expect(binding).toEqual([expect.objectContaining({ entity_id: metadata.id })]);
  writeFileSync(paths.productPath, 'external unsubmitted sequence edit\n');
  const reopened = await relaunchElectron();
  observe(reopened);
  await fileTreeItemByName(reopened, name).dblclick();
  await expect(reopened.getByTestId('sequence-viewer-container')).toBeVisible();
  await expect
    .poll(() =>
      reopened.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id]?.sequence,
        metadata.id
      )
    )
    .toBe('');
  expect(
    await reopened.evaluate(
      (id) => window.__test!.getSequenceStore().acceptedRevisions[id]?.resourceRevisionId,
      metadata.id
    )
  ).toBe(sequence.revisionId);
  expect(readFileSync(paths.productPath, 'utf8')).toBe('external unsubmitted sequence edit\n');
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(source);
  expect(errors).toEqual([]);
});

test('ordinary inline sequence creation retries real blocked delivery with the identical accepted package and creation identity', async ({
  page,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /scientific|sequence|reconcile/iu.test(message.text()) &&
      !/EACCES|permission denied/iu.test(message.text())
    )
      errors.push(message.text());
  });
  const blockedDir = join(workspace.dir, 'blocked-sequence-publication');
  await page
    .getByRole('tree', { name: 'Project files' })
    .locator(`[data-entry-path="${workspace.dir}"]`)
    .first()
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New Folder', exact: true }).click();
  const folderInput = page.getByTestId('file-tree-rename-input');
  await expect(folderInput).toHaveValue('New Folder');
  await folderInput.fill(basename(blockedDir));
  await folderInput.press('Enter');
  await expect(folderInput).toHaveCount(0);
  const row = await page.evaluate(
    async ({ root, path }) => {
      const owner = (
        await window.electronAPI.db.select<{ id: number; repo_uuid: string | null }>(
          'SELECT id, repo_uuid FROM workspaces WHERE path = ?',
          [root]
        )
      )[0];
      const source = (
        await window.electronAPI.db.select<{ entity_id: string }>(
          "SELECT entity_id FROM catalog_entity_files WHERE path = ? AND status = 'current'",
          [path]
        )
      )[0];
      return { ...owner, sequenceId: source.entity_id };
    },
    { root: workspace.dir, path: workspace.gbFile }
  );
  const identity = parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
  const source = readFileSync(workspace.gbFile, 'utf8');
  const enrolled = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        operationId: 'enroll-inline-sequence-retry',
        expectedHead: null,
        source: {
          kind: 'documents' as const,
          entries: [
            {
              resourceId: row.sequenceId,
              path: basename(workspace.gbFile),
              representation: { format: 'genbank-v1', text: source },
            },
          ],
        },
      },
    }
  );
  expect(enrolled.delivery).toMatchObject({ kind: 'complete' });
  chmodSync(blockedDir, 0o555);
  try {
    const name = 'Heat recovery retry draft';
    const picker = await openRootAddPicker(page, blockedDir);
    await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
    const create = page
      .getByRole('menu', { name: 'DNA sequences actions' })
      .getByRole('menuitem', { name: 'Create', exact: true });
    await create.focus();
    await create.press('Enter');
    const input = page.getByTestId('file-tree-rename-input');
    await expect(input).toHaveValue('Untitled DNA sequence');
    await input.fill(name);
    await input.press('Enter');
    await expect(page.getByText(userMessage('document.saveRefreshPending')).first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText(userMessage('failure.failed-to-create-dna-sequence'))).toHaveCount(
      0
    );
    await expect(input).toHaveValue(name);
    const pending = await page.evaluate(
      (input) => window.electronAPI.scientificObjects.list(input),
      { workspaceRoot: workspace.dir, request: { workspace: identity } }
    );
    const creations = pending.entries.filter(
      (entry) => entry.document.kind === 'sequence' && entry.resourceId !== row.sequenceId
    );
    expect(creations).toHaveLength(1);
    expect(pending.head).not.toBe(enrolled.currentHead);
    const sequence = creations[0];
    const paths = sequencePackagePaths(join(blockedDir, name), { productFile: `${name}.gb` });
    expect(existsSync(paths.productPath)).toBe(false);
    expect(existsSync(paths.metaPath)).toBe(false);
    const exact = await page.evaluate((input) => window.electronAPI.scientificObjects.read(input), {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        resourceId: sequence.resourceId,
        revisionId: sequence.revisionId,
      },
    });
    chmodSync(blockedDir, 0o755);
    await input.press('Enter');
    await expect(input).toHaveCount(0, { timeout: 20_000 });
    const completed = await page.evaluate(
      (input) => window.electronAPI.scientificObjects.list(input),
      { workspaceRoot: workspace.dir, request: { workspace: identity } }
    );
    expect(completed.head).toBe(pending.head);
    expect(
      completed.entries.filter(
        (entry) => entry.document.kind === 'sequence' && entry.resourceId !== row.sequenceId
      )
    ).toEqual(creations);
    expect(readFileSync(paths.productPath, 'utf8')).toBe(exact?.representation?.text);
    expect(parseSequencePackageDocument(readFileSync(paths.metaPath, 'utf8'))).toMatchObject({
      id: sequence.resourceId,
      formatVersion: SEQUENCE_PACKAGE_FORMAT_VERSION,
      name,
    });
    expect(workspace.git(`log -1 --format=%s -- ${scientificIdentityPath}`)).toBe(
      `Add sequence ${name}`
    );
    expect(workspace.git('status --porcelain')).toBe('');
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(source);
    expect(errors).toEqual([]);
  } finally {
    chmodSync(blockedDir, 0o755);
  }
});
