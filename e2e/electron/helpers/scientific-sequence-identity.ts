import { expect, type Page } from '@playwright/test';
import { sequenceFixtureCatalogPath } from './workspace-file-tree-readiness';

export async function waitForScientificSequenceIdentity(
  page: Page,
  root: string,
  path: string
): Promise<{ id: number; repo_uuid: string | null; documentId: string }> {
  const readIdentity = () =>
    page.evaluate(
      async ({ root, path }) => {
        const workspace = (
          await window.electronAPI.db.select<{ id: number; repo_uuid: string | null }>(
            'SELECT id, repo_uuid FROM workspaces WHERE path = ?',
            [root]
          )
        )[0];
        const file = (
          await window.electronAPI.db.select<{ entity_id: string }>(
            "SELECT entity_id FROM catalog_entity_files WHERE path = ? AND status = 'current'",
            [path]
          )
        )[0];
        return workspace && file ? { ...workspace, documentId: file.entity_id } : null;
      },
      { root, path: sequenceFixtureCatalogPath(root, path) }
    );
  await expect.poll(async () => (await readIdentity())?.documentId).toBeTruthy();
  const identity = await readIdentity();
  if (!identity?.documentId) throw new Error('Scientific sequence catalog identity was lost.');
  return identity;
}
