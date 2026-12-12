import { copyFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, type Locator, type Page } from '@playwright/test';
import { createTestWorkspace, type TestWorkspace } from '../fixtures/git-workspace';
import { mountRendererWorkspace } from './renderer-workspace-mount';
import { resolveMigratedFixtureSequence } from './workspace-file-tree-readiness';

export async function waitForWorkspaceReconcileIdle(page: Page, workspaceRoot: string) {
  await page.evaluate(async (root) => {
    const wait = window.__test?.waitForWorkspaceReconcileIdle;
    if (!wait) throw new Error('The workspace reconcile bridge is unavailable.');
    await wait(root);
  }, workspaceRoot);
}

export async function dblclickOpenableFileTreeRow(row: Locator, timeout = 30_000) {
  await expect(row).toBeVisible({ timeout });
  await expect(row).not.toHaveAttribute('aria-expanded', { timeout });
  await expect(row).toHaveAttribute(
    'data-document-availability',
    /^(ready|needs-index|unchecked)$/u,
    { timeout }
  );
  await row.dblclick();
}

export async function mountWorkspaceSequence(
  page: Page,
  workspaceRoot: string,
  sourcePath: string
): Promise<string> {
  await mountRendererWorkspace(page, workspaceRoot);
  await waitForWorkspaceReconcileIdle(page, workspaceRoot);
  return resolveMigratedFixtureSequence(workspaceRoot, sourcePath);
}

export function createSequenceSourceWorkspace(sourcePath: string, name: string): TestWorkspace {
  const workspace = createTestWorkspace({ name, empty: true });
  workspace.gbFile = join(workspace.dir, basename(sourcePath));
  copyFileSync(sourcePath, workspace.gbFile);
  workspace.files.push(workspace.gbFile);
  return workspace;
}
