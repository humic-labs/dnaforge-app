import { copyFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Page } from '@playwright/test';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';
import { createTestWorkspace, type TestWorkspace } from '../fixtures/git-workspace';
import { mountRendererWorkspace } from './renderer-workspace-mount';
import { resolveMigratedFixtureSequence } from './workspace-file-tree-readiness';

const stagedProjects: TestWorkspace[] = [];

export async function stageSequenceFixtureInProject(
  page: Page,
  sourcePath: string
): Promise<string> {
  const project = createTestWorkspace({ name: 'sequence-fixture', empty: true });
  stagedProjects.push(project);
  const stagedPath = join(project.dir, basename(sourcePath));
  copyFileSync(sourcePath, stagedPath);
  project.git('add -A');
  project.git('commit -m "Add sequence fixture"');
  await mountRendererWorkspace(page, project.dir);
  await page.evaluate(async (root) => {
    await (window as unknown as DesktopTestWindow).__test.waitForWorkspaceReconcileIdle(root);
  }, project.dir);
  return resolveMigratedFixtureSequence(project.dir, stagedPath);
}

export function releaseSequenceFixtureProjects(): void {
  for (const project of stagedProjects.splice(0)) project.cleanup();
}
