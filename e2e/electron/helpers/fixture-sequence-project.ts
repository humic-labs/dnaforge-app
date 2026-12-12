import { copyFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { createTestWorkspace, type TestWorkspace } from '../fixtures/git-workspace';
import { mountRendererWorkspace } from './renderer-workspace-mount';
import { resolveMigratedFixtureSequence } from './workspace-file-tree-readiness';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';

export function createFixtureSequenceProject(
  name: string,
  sources: readonly string[]
): TestWorkspace {
  const project = createTestWorkspace({ name, empty: true });
  try {
    for (const source of sources) copyFileSync(source, join(project.dir, basename(source)));
    project.git('add .');
    project.git('commit -m "Add fixture sequences"');
    return project;
  } catch (error) {
    project.cleanup();
    throw error;
  }
}

export async function mountFixtureSequenceProject(page: Page, root: string): Promise<void> {
  await mountRendererWorkspace(page, root);
  await page.evaluate(
    (path) => (window as unknown as DesktopTestWindow).__test.waitForWorkspaceReconcileIdle(path),
    root
  );
}

export function fixtureSequenceProjectPath(root: string, source: string): string {
  return resolveMigratedFixtureSequence(root, join(root, basename(source)));
}

export async function fixtureSequenceDocumentId(page: Page, path: string): Promise<string> {
  let documentId: string | null = null;
  await expect
    .poll(
      async () => {
        documentId = await page.evaluate(
          (source) =>
            (window as unknown as DesktopTestWindow).__test.resolveSequenceDocumentIdForSource(
              source
            ) as Promise<string | null>,
          path
        );
        return documentId;
      },
      { timeout: 15_000, message: `project sequence never registered: ${path}` }
    )
    .not.toBeNull();
  return documentId!;
}
