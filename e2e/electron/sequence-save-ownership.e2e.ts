// @electron-lane macos-gpu
import { copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { sequenceDisplayName } from '../../apps/desktop/src/shared/sequence-presentation';
import { parseSequencePackageDocument } from '../../apps/desktop/src/db/sequence-package';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import {
  currentFixtureSequenceBinding,
  enterFixtureSequenceEditMode,
} from './helpers/sequence-save-fixture';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';

const test = base.extend({
  workspace: async ({ browserName }, use) => {
    void browserName;
    const workspace = createTestWorkspace({ name: 'sequence-save-owner' });
    mkdirSync(join(workspace.dir, 'Nested'));
    copyFileSync(workspace.gbFile, join(workspace.dir, 'Nested', 'NestedSource.gb'));
    copyFileSync(workspace.gbFile, join(workspace.dir, 'OtherSource.gb'));
    workspace.git('add Nested OtherSource.gb');
    workspace.git('commit -m "Add sequence ownership fixtures"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

async function openAndEdit(page: Page, sourcePath: string): Promise<{ id: string; bases: string }> {
  const opened = await page.evaluate(
    async (path) => window.__test!.openFileAndGetDocument(path),
    sourcePath
  );
  if (!opened) throw new Error('Native source did not resolve a document');
  await expect(page.getByTestId('sequence-loaded')).toHaveAttribute(
    'data-document-id',
    opened.documentId
  );
  await enterFixtureSequenceEditMode(page, opened.documentId);
  await page
    .getByTestId('sequence-canvas-interactive')
    .click({ position: { x: 100, y: 50 }, force: true });
  await page.keyboard.type('AATT');
  const bases = await page.evaluate(
    (id) => window.__test!.getSequenceStore().getSequence(id)?.sequence,
    opened.documentId
  );
  if (!bases) throw new Error('No captured edited sequence');
  return { id: opened.documentId, bases };
}

async function saveAndCheck(
  page: Page,
  sourcePath: string,
  capture: { id: string; bases: string },
  gesture: 'click' | 'shortcut' = 'click'
): Promise<void> {
  if (gesture === 'shortcut') {
    await page.keyboard.press('ControlOrMeta+s');
    await expect
      .poll(() => page.evaluate((id) => window.__test!.getSequenceStore().isDirty(id), capture.id))
      .toBe(false);
  } else {
    await page.getByTestId('edit-mode-save-btn').click();
    await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
  }
  expect(parseGenBankFull(readFileSync(sourcePath, 'utf8')).sequence.toUpperCase()).toBe(
    capture.bases.toUpperCase()
  );
  expect(
    await page.evaluate((id) => window.__test!.getSequenceStore().isDirty(id), capture.id)
  ).toBe(false);
  await expect(page.getByTestId('sequence-history-recovery')).toHaveCount(0);
}

async function closeSequence(page: Page, fileName: string): Promise<void> {
  const label = await page.evaluate(() => {
    const canvas = window.__test!.getCanvasStore();
    const panel = canvas.focusedPanelId ? canvas.panels[canvas.focusedPanelId] : null;
    return panel?.tabs.find((tab) => tab.id === panel.activeTabId)?.label;
  });
  await page
    .getByRole('button', { name: `Close ${label ?? sequenceDisplayName(fileName)}`, exact: true })
    .click();
  await expect(page.getByTestId('sequence-loaded')).toHaveCount(0);
}

test('native keyboard Save keeps a nested source in its mounted project and reopens its exact identity', async ({
  page,
  workspace,
}) => {
  const source = resolveMigratedFixtureSequence(
    workspace.dir,
    join(workspace.dir, 'Nested', 'NestedSource.gb')
  );
  const capture = await openAndEdit(page, source);
  await saveAndCheck(page, source, capture, 'shortcut');
  await expect
    .poll(() =>
      execFileSync('git', ['show', `HEAD:${relative(workspace.dir, source)}`], {
        cwd: workspace.dir,
        encoding: 'utf8',
      })
    )
    .toBe(readFileSync(source, 'utf8'));
  await closeSequence(page, basename(source));
  await page.getByRole('treeitem', { name: 'Nested', exact: true }).click();
  await fileTreeItemByName(page, basename(source)).dblclick();
  await expect(page.getByTestId('sequence-loaded')).toHaveAttribute('data-document-id', capture.id);
  expect(
    await page.evaluate(
      (id) => window.__test!.getSequenceStore().getSequence(id)?.sequence,
      capture.id
    )
  ).toBe(capture.bases);
});

test('an explicitly mounted alias preserves native sequence identity and Save authority', async ({
  page,
  workspace,
}) => {
  const original = await page.evaluate(
    async (path) => window.__test!.openFileAndGetDocument(path),
    workspace.gbFile
  );
  if (!original) throw new Error('Original source did not open');
  await closeSequence(page, basename(workspace.gbFile));
  const alias = join(dirname(workspace.dir), `${basename(workspace.dir)}-alias`);
  symlinkSync(workspace.dir, alias, 'dir');
  try {
    await page.evaluate(async (root) => {
      const bridge = window.__test;
      if (!bridge?.mountFolderInPlace)
        throw new Error('The maintained workspace test bridge is unavailable.');
      await bridge.mountFolderInPlace(root);
    }, alias);
    const product = relative(workspace.dir, workspace.gbFile);
    const capture = await openAndEdit(page, join(alias, product));
    expect(capture.id).toBe(original.documentId);
    await saveAndCheck(page, workspace.gbFile, capture);
    expect(
      execFileSync('git', ['show', `HEAD:${product}`], {
        cwd: workspace.dir,
        encoding: 'utf8',
      })
    ).toBe(readFileSync(workspace.gbFile, 'utf8'));
  } finally {
    rmSync(alias, { force: true });
  }
});

test('a stale native source binding refuses both destinations and retains the captured draft for recovery', async ({
  page,
  workspace,
}, testInfo) => {
  const capture = await openAndEdit(page, workspace.gbFile);
  const other = resolveMigratedFixtureSequence(
    workspace.dir,
    join(workspace.dir, 'OtherSource.gb')
  );
  const before = readFileSync(workspace.gbFile, 'utf8');
  const otherBefore = readFileSync(other, 'utf8');
  const originalBinding = await currentFixtureSequenceBinding(
    page,
    workspace.dir,
    workspace.gbFile
  );
  const secondBinding = await currentFixtureSequenceBinding(page, workspace.dir, other);
  expect(originalBinding.entity_id).toBe(capture.id);
  expect(secondBinding.entity_id).not.toBe(capture.id);
  const bindingPaths = {
    id: capture.id,
    source: originalBinding.path,
    other: secondBinding.path,
    otherBinding: secondBinding.id,
    workspaceRoot: workspace.dir,
  };
  await page.evaluate(async ({ id, other, otherBinding, source, workspaceRoot }) => {
    const db = window.electronAPI.db;
    for (const [oldPath, newPath] of [
      [other, `${other}.stale-binding`],
      [source, other],
      [`${other}.stale-binding`, source],
    ]) {
      const result = await db.rebindCatalogFiles({ oldPath, newPath, workspaceRoot });
      if (result.updated !== 1 || result.missingOldPath)
        throw new Error('Native ownership fixture did not relocate one existing binding.');
    }
    const rows = await db.select<Array<{ id: string; entity_id: string; path: string }>>(
      'SELECT id,entity_id,path FROM catalog_entity_files WHERE entity_id=? OR id=?',
      [id, otherBinding]
    );
    if (
      rows.find((row) => row.entity_id === id)?.path !== other ||
      rows.find((row) => row.id === otherBinding)?.path !== source
    )
      throw new Error('Native ownership fixture did not preserve the swapped binding identities.');
  }, bindingPaths);
  await testInfo.attach('before-stale-binding-save', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('toast-error').filter({ hasText: "Couldn't save" })).toContainText(
    'The document location changed.'
  );
  await testInfo.attach('after-stale-binding-refusal', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(before);
  expect(readFileSync(other, 'utf8')).toBe(otherBefore);
  expect(
    await page.evaluate((id) => window.__test!.getSequenceStore().isDirty(id), capture.id)
  ).toBe(true);
  await page.evaluate(async ({ id, source, other, otherBinding, workspaceRoot }) => {
    const db = window.electronAPI.db;
    for (const [oldPath, newPath] of [
      [other, `${other}.stale-binding`],
      [source, other],
      [`${other}.stale-binding`, source],
    ]) {
      const result = await db.rebindCatalogFiles({ oldPath, newPath, workspaceRoot });
      if (result.updated !== 1 || result.missingOldPath)
        throw new Error('Native ownership fixture did not restore one existing binding.');
    }
    const rows = await db.select<Array<{ id: string; entity_id: string; path: string }>>(
      'SELECT id,entity_id,path FROM catalog_entity_files WHERE entity_id=? OR id=?',
      [id, otherBinding]
    );
    if (
      rows.find((row) => row.entity_id === id)?.path !== source ||
      rows.find((row) => row.id === otherBinding)?.path !== other
    )
      throw new Error('Native ownership fixture did not restore the original binding identities.');
  }, bindingPaths);
  await saveAndCheck(page, workspace.gbFile, capture);
});

test('ordinary Save publishes a regular managed package with its marker and immutable version before cold reopen', async ({
  page,
  relaunchElectron,
}) => {
  await page.evaluate(async () => {
    await window.__scenarios!.applyDevScenarioPreset('sequence-package-metadata');
  });
  const root = (await mountedScenarioFolder(page, 'sequence-metadata')).path;
  const packageRoot = join(root, 'sequences', 'pUC19-package');
  const source = join(packageRoot, 'physical-pUC19.gb');
  const marker = join(packageRoot, '.forge', 'plasmid.json');
  await page
    .getByTestId('sequence-metadata-drawer')
    .getByRole('button', { name: 'Close metadata' })
    .click();
  const capture = await openAndEdit(page, source);
  await saveAndCheck(page, source, capture);
  const published = parseSequencePackageDocument(readFileSync(marker, 'utf8'));
  expect(published.id).toBe(capture.id);
  expect(published.versionHistory.headId).toBeTruthy();
  const revision = published.versionHistory.revisions.find(
    (entry) => entry.id === published.versionHistory.headId
  )!;
  expect(
    parseGenBankFull(
      readFileSync(join(packageRoot, revision.productSnapshot.path), 'utf8')
    ).sequence.toUpperCase()
  ).toBe(capture.bases.toUpperCase());
  for (const path of [source, marker, join(packageRoot, revision.productSnapshot.path)]) {
    expect(
      execFileSync('git', ['show', `HEAD:${relative(root, path)}`], { cwd: root, encoding: 'utf8' })
    ).toBe(readFileSync(path, 'utf8'));
  }
  await closeSequence(page, basename(source));
  page = await relaunchElectron(root);
  const reopened = await page.evaluate(
    async (path) => window.__test!.openFileAndGetDocument(path),
    source
  );
  expect(reopened?.documentId).toBe(capture.id);
  await expect(page.getByTestId('sequence-loaded')).toHaveAttribute('data-document-id', capture.id);
  expect(
    (
      await page.evaluate(
        (id) => window.__test!.getSequenceStore().getSequence(id)?.sequence,
        capture.id
      )
    )?.toUpperCase()
  ).toBe(capture.bases.toUpperCase());
});
