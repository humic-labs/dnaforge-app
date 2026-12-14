import type { Page } from '@playwright/test';
import { dirname } from 'node:path';
import { findContainingPathBoundary } from '../../../apps/desktop/src/shared/path-boundary';
import { mountRendererWorkspace } from './renderer-workspace-mount';
import { waitForPackagedSequence } from './workspace-file-tree-readiness';

export async function mountedFixtureSequencePath(page: Page, sourcePath: string): Promise<string> {
  const roots = await page.evaluate(() => window.__test?.getWorkspaceRootPaths?.() ?? []);
  if (
    findContainingPathBoundary(
      roots.map((path) => ({ path })),
      sourcePath
    )
  )
    return sourcePath;
  const root = dirname(sourcePath);
  await mountRendererWorkspace(page, root);
  await page.evaluate((path) => window.__test?.waitForWorkspaceReconcileIdle?.(path), root);
  return (await waitForPackagedSequence(root, sourcePath)).product;
}
