// @electron-lane linux
import { test, expect } from './electron-fixtures';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mountWorkspaceFolder, readWorkspaceRoots } from './helpers/renderer-workspace-mount';

function makeHomeTempDir(prefix: string): string {
  const base = join(homedir(), '.waypoint-test');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, prefix));
}


test('mount-in-place opens the REAL folder (no managed copy) and leaves the original file in place', async ({
  page,
}) => {
  const folder = makeHomeTempDir('mip-');
  const originalFile = join(folder, 'design.gb');
  writeFileSync(originalFile, 'LOCUS original\n');

  await page.evaluate(mountWorkspaceFolder, folder);

  const roots = await page.evaluate(readWorkspaceRoots);
  expect(roots).toContain(folder);
  expect(roots.some((r) => r.includes('managed-workspaces'))).toBe(false);

  expect(existsSync(originalFile)).toBe(true);
});

test('create-empty makes a new app-writable, content-empty MANAGED root (unified into)', async ({
  page,
}) => {
  const before = await page.evaluate(readWorkspaceRoots);

  await page.evaluate(async () => {
    const bridge = (window as unknown as { __test: { createEmptyWorkspace: () => Promise<void> } })
      .__test;
    await bridge.createEmptyWorkspace();
  });

  const after = await page.evaluate(readWorkspaceRoots);
  const newRoots = after.filter((r) => !before.includes(r));
  expect(newRoots.length).toBe(1);
  const emptyRoot = newRoots[0];
  expect(emptyRoot).toContain('managed-workspaces');
  expect(existsSync(emptyRoot)).toBe(true);
  expect(existsSync(join(emptyRoot, '.git')), 'managed repo has a .git').toBe(true);
  const userContent = readdirSync(emptyRoot).filter(
    (name) => name !== '.git' && name !== '.dnaforge-workspace.json'
  );
  expect(userContent, `expected no copied user content, found: ${userContent.join(', ')}`).toEqual(
    []
  );
});
