import { expect } from '@playwright/test';
import { relative, sep } from 'node:path';
import type { TestWorkspace } from '../fixtures/git-workspace';

export function projectRelativePath(workspace: Pick<TestWorkspace, 'dir'>, path: string): string {
  return relative(workspace.dir, path).split(sep).join('/');
}

export async function settledProjectHead(
  workspace: Pick<TestWorkspace, 'dir' | 'git'>,
  trackedPath: string
): Promise<string> {
  const path = projectRelativePath(workspace, trackedPath);
  let previous = '';
  await expect
    .poll(
      () => {
        const head = workspace.git('rev-parse HEAD');
        const settled =
          workspace.git(`log -1 --format=%H -- "${path}"`) !== '' &&
          workspace.git(`status --porcelain -- "${path}"`) === '' &&
          head === previous;
        previous = head;
        return settled;
      },
      { timeout: 30_000, message: `automatic project commit never settled for ${path}` }
    )
    .toBe(true);
  return previous;
}
