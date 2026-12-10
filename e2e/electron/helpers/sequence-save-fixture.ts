import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import {
  isSequencePackageFileKind,
  parseSequencePackageDocument,
  sequencePackageMetaPaths,
} from '../../../apps/desktop/src/db/sequence-package';
import type { CatalogFileBindingRow } from '../../../apps/desktop/src/shared/catalog-binding';
import { workspaceFileTreeReadinessEntry } from './workspace-file-tree-readiness';

export async function enterFixtureSequenceEditMode(page: Page, documentId: string) {
  await page.waitForFunction((id) => {
    const store = window.__test!.getSequenceStore();
    return !store.isLoading(id) && Boolean(store.drafts[id]);
  }, documentId);
  const edit = page.getByTestId('sequence-edit-button');
  await expect(edit).toHaveAttribute('aria-busy', 'false');
  await edit.click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
}

export async function currentFixtureSequenceBinding(
  page: Page,
  workspaceRoot: string,
  productPath: string
) {
  workspaceFileTreeReadinessEntry(workspaceRoot, productPath);
  const packageRoot = dirname(productPath);
  const markerPath = sequencePackageMetaPaths(packageRoot).find(existsSync);
  const document = markerPath
    ? parseSequencePackageDocument(readFileSync(markerPath, 'utf8'))
    : null;
  if (document && join(packageRoot, document.product.file) !== productPath)
    throw new Error('The fixture path is not the product declared by its package.');
  const current = await page.evaluate(
    ({ workspaceRoot, path, markerPath }) =>
      window.electronAPI.db.select<CatalogFileBindingRow[]>(
        `SELECT f.* FROM catalog_entity_files f JOIN workspaces w ON w.id=f.workspace_id
       WHERE w.path=? AND f.status='current' AND f.path IN (?,?)`,
        [workspaceRoot, path, markerPath]
      ),
    { workspaceRoot, path: markerPath ? packageRoot : productPath, markerPath: markerPath ?? null }
  );
  if (current.length !== 1 || !current[0])
    throw new Error('The fixture product must have one current binding in the mounted workspace.');
  const binding = current[0];
  if (
    document &&
    (binding.entity_id !== document.id || !isSequencePackageFileKind(binding.file_kind))
  )
    throw new Error('The fixture catalog binding does not identify its package.');
  return binding;
}
