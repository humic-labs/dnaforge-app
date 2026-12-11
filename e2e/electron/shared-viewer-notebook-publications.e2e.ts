// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { setWorkspaceSyncRoleFixture } from './helpers/native-fixture-sql';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';

const content = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

test('native Notebook publication and rename preparation refuse viewers while reads remain available', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  test.setTimeout(120_000);
  const managed = await page.evaluate(
    (sourcePath) => window.electronAPI.workspace.importManaged({ sourcePath }),
    workspace.dir
  );
  const packageRoot = join(managed.repoPath, 'Permission notebook');
  const id = randomUUID();
  const seeded = await page.evaluate(
    (input) => window.electronAPI.fs.publishNotebookPackageV2InMain(input),
    {
      workspaceRoot: managed.repoPath,
      packageRoot,
      id,
      title: 'Permission notebook',
      content: content('original body'),
      sourceShape: 'new-package' as const,
    }
  );
  const paths = notebookPackagePaths(packageRoot);
  const beforeMetadata = readFileSync(paths.metaPath, 'utf8');
  const beforeMarkdown = readFileSync(paths.markdownPath, 'utf8');
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceRoot: managed.repoPath,
    role: 'viewer',
    sharedWithOthers: true,
  });
  const role = (access: 'viewer' | 'editor') =>
    setWorkspaceSyncRoleFixture(electronApp, { workspaceRoot: managed.repoPath, role: access });
  const save = {
    workspaceRoot: managed.repoPath,
    packageRoot,
    id,
    title: 'Permission notebook',
    content: content('promoted body'),
    sourceShape: 'v2-package' as const,
    existingMetadataRaw: beforeMetadata,
    expectedCanonicalFingerprint: seeded.canonicalFingerprint,
    expectedProjectionContent: content('original body'),
  };
  const deniedSave = await page.evaluate(async (input) => {
    try {
      return {
        kind: 'accepted',
        value: await window.electronAPI.fs.publishNotebookPackageV2InMain(input),
      };
    } catch (error) {
      return { kind: 'refused', message: String(error) };
    }
  }, save);
  expect(deniedSave).toMatchObject({
    kind: 'refused',
    message: expect.stringContaining('This shared project is view only.'),
  });
  expect(readFileSync(paths.metaPath, 'utf8')).toBe(beforeMetadata);
  expect(readFileSync(paths.markdownPath, 'utf8')).toBe(beforeMarkdown);
  expect(
    await page.evaluate(
      (input) => window.electronAPI.fs.migrateNotebookPackageAtPathInMain(input),
      { workspaceRoot: managed.repoPath, packageRoot }
    )
  ).toBeNull();
  expect(
    await page.evaluate(
      (input) => window.electronAPI.fs.recoverNotebookPackageRenameIfNeededInMain(input),
      { workspaceRoot: managed.repoPath, packageRoot }
    )
  ).toBeNull();
  expect(readFileSync(paths.markdownPath, 'utf8')).toBe(beforeMarkdown);
  await role('editor');
  const acceptedSave = await page.evaluate(
    (input) => window.electronAPI.fs.publishNotebookPackageV2InMain(input),
    save
  );
  expect(acceptedSave.changed).toBe(true);
  expect(readFileSync(paths.markdownPath, 'utf8')).toContain('promoted body');
  await role('viewer');
  const rename = {
    workspaceRoot: managed.repoPath,
    packageRoot,
    nextPackageRoot: join(managed.repoPath, 'Renamed notebook'),
    title: 'Renamed notebook',
    expectedCanonicalFingerprint: acceptedSave.canonicalFingerprint,
  };
  const deniedRename = await page.evaluate(async (input) => {
    try {
      await window.electronAPI.fs.prepareNotebookPackageRenameInMain(input);
      return { kind: 'accepted' };
    } catch (error) {
      return { kind: 'refused', message: String(error) };
    }
  }, rename);
  expect(deniedRename).toMatchObject({
    kind: 'refused',
    message: expect.stringContaining('This shared project is view only.'),
  });
  expect(existsSync(paths.renameJournalPath)).toBe(false);
  expect(readFileSync(paths.markdownPath, 'utf8')).toContain('promoted body');
  await role('editor');
  await page.evaluate(
    (input) => window.electronAPI.fs.prepareNotebookPackageRenameInMain(input),
    rename
  );
  expect(JSON.parse(readFileSync(paths.renameJournalPath, 'utf8'))).toMatchObject({
    state: 'prepared',
    title: 'Renamed notebook',
  });
  await info.attach(
    'viewer-notebook-publication-authority',
    jsonAttachment(
      {
        deniedSave,
        deniedRename,
        acceptedSave,
        scope:
          'synthetic persisted roles; actual native Notebook publishers and rename preparation; migration/recovery reads preserved; no full move, Cloud authorization or release claim',
      },
      2
    )
  );
});
