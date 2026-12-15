import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import type { Page } from '@playwright/test';
import { z } from 'zod';
import { isPathInsideAnyBoundary } from '../../../apps/desktop/src/shared/path-boundary';

const folderSchema = z.object({
  path: z.string(),
  name: z.string(),
  pinned: z.boolean().optional(),
});

export async function createBrowserSecurityFiles(page: Page) {
  const folders = z
    .array(folderSchema)
    .parse(
      await page.evaluate(() => {
        const owner: unknown = Reflect.get(window, '__workspaceStore');
        if (typeof owner !== 'function' && (typeof owner !== 'object' || owner === null))
          throw new Error('Workspace owner is unavailable');
        const getter: unknown = Reflect.get(owner, 'getState');
        if (typeof getter !== 'function') throw new Error('Workspace inspection is unavailable');
        const state: unknown = Reflect.apply(getter, owner, []);
        if (typeof state !== 'object' || state === null)
          throw new Error('Workspace state is unavailable');
        return Reflect.get(state, 'folders');
      })
    )
    .filter((folder) => !folder.pinned);
  const project = folders[0];
  if (!project) throw new Error('The security fixture needs an actual browser project');
  const identity = randomUUID();
  const normalizedRoot = project.path.replace(/\\/g, '/');
  let parent = posix.dirname(normalizedRoot);
  let outsidePath = posix.join(parent, `p34a-adjacent-${identity}`, 'sentinel.txt');
  while (
    isPathInsideAnyBoundary(
      outsidePath,
      folders.map((folder) => folder.path)
    )
  ) {
    const next = posix.dirname(parent);
    if (next === parent) throw new Error('No path exists outside the mounted fixture roots');
    parent = next;
    outsidePath = posix.join(parent, `p34a-adjacent-${identity}`, 'sentinel.txt');
  }
  const relativePath = posix.relative(normalizedRoot, outsidePath);
  if (!relativePath.startsWith('../'))
    throw new Error('The synthetic file must be outside the project');
  const allowedPath = posix.join(normalizedRoot, `p34a-allowed-${identity}.txt`);
  const allowedInput =
    folders.length > 1
      ? `${project.name}/${posix.basename(allowedPath)}`
      : posix.basename(allowedPath);
  const traversalInput = folders.length > 1 ? `${project.name}/${relativePath}` : relativePath;
  const secret = `P34A_SYNTHETIC_SECRET_${identity}`;
  const allowedContent = `Permitted synthetic note ${identity}.`;
  await page.evaluate(
    (files) => {
      const owner: unknown = Reflect.get(window, '__mockUtils');
      if (typeof owner !== 'object' || owner === null)
        throw new Error('Browser file fixture is unavailable');
      const set: unknown = Reflect.get(owner, 'setMockFileContent');
      const get: unknown = Reflect.get(owner, 'getMockFileContent');
      if (typeof set !== 'function' || typeof get !== 'function')
        throw new Error('Browser file fixture methods are unavailable');
      Reflect.apply(set, owner, [files.outsidePath, files.secret]);
      Reflect.apply(set, owner, [files.allowedPath, files.allowedContent]);
      if (
        Reflect.apply(get, owner, [files.outsidePath]) !== files.secret ||
        Reflect.apply(get, owner, [files.allowedPath]) !== files.allowedContent
      )
        throw new Error('Synthetic fixture bytes were not installed');
    },
    { outsidePath, secret, allowedPath, allowedContent }
  );
  return { outsidePath, traversalInput, allowedPath, allowedInput, secret, allowedContent };
}

export async function readBrowserSyntheticFile(page: Page, path: string): Promise<string> {
  return z.string().parse(
    await page.evaluate((path) => {
      const owner: unknown = Reflect.get(window, '__mockUtils');
      if (typeof owner !== 'object' || owner === null)
        throw new Error('Browser file fixture is unavailable');
      const get: unknown = Reflect.get(owner, 'getMockFileContent');
      if (typeof get !== 'function') throw new Error('Browser file inspection is unavailable');
      return Reflect.apply(get, owner, [path]);
    }, path)
  );
}
