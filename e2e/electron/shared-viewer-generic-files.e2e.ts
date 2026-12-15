// @electron-lane linux
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import { test, expect } from './electron-fixtures';
import { setWorkspaceSyncRoleFixture } from './helpers/native-fixture-sql';

const kinds = ['writeTextFile', 'writeTextFileAtomic', 'mkdir', 'rename', 'move'] as const;

test('native generic file mutations refuse viewers and accept the same input after promotion', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  const managed = await page.evaluate(
    (sourcePath) => window.electronAPI.workspace.importManaged({ sourcePath }),
    workspace.dir
  );
  const destination = join(managed.repoPath, 'generic-move-destination');
  mkdirSync(destination);
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceRoot: managed.repoPath,
    role: 'viewer',
    sharedWithOthers: true,
  });
  const rows = await page.evaluate(
    (root) =>
      window.electronAPI.db.select<Array<{ access_role: string }>>(
        `SELECT b.access_role FROM workspace_sync_bindings b
       JOIN workspaces w ON w.id=b.workspace_id WHERE w.path=?`,
        [root]
      ),
    managed.repoPath
  );
  expect(rows).toEqual([{ access_role: 'viewer' }]);
  const receipts: Array<{ operation: (typeof kinds)[number]; denied: unknown; accepted: unknown }> =
    [];
  for (const kind of kinds) {
    const path = join(managed.repoPath, `generic-${kind}.txt`);
    const directory = join(managed.repoPath, `generic-${kind}-new-folder`);
    writeFileSync(path, 'original');
    const input = { kind, path, destination, directory };
    const invoke = () =>
      page.evaluate(async (input) => {
        try {
          const fs = window.electronAPI.fs;
          switch (input.kind) {
            case 'writeTextFile':
              await fs.writeTextFile(input.path, 'changed');
              break;
            case 'writeTextFileAtomic':
              await fs.writeTextFileAtomic({ path: input.path, content: 'changed' });
              break;
            case 'mkdir':
              await fs.mkdir(input.directory);
              break;
            case 'rename':
              await fs.rename(input.path, `${input.path}.renamed`);
              break;
            case 'move':
              await fs.move(input.path, input.destination);
              break;
          }
          return { kind: 'accepted' };
        } catch (error) {
          return { kind: 'refused', message: String(error) };
        }
      }, input);
    const denied = await invoke();
    expect(denied).toMatchObject({
      kind: 'refused',
      message: expect.stringContaining('This shared project is view only.'),
    });
    expect(readFileSync(path, 'utf8')).toBe('original');
    expect(existsSync(`${path}.renamed`)).toBe(false);
    expect(existsSync(join(destination, basename(path)))).toBe(false);
    expect(existsSync(directory)).toBe(false);
    await setWorkspaceSyncRoleFixture(electronApp, {
      workspaceRoot: managed.repoPath,
      role: 'editor',
    });
    const accepted = await invoke();
    expect(accepted).toEqual({ kind: 'accepted' });
    if (kind === 'mkdir') expect(existsSync(directory)).toBe(true);
    else if (kind === 'rename') {
      expect(readFileSync(`${path}.renamed`, 'utf8')).toBe('original');
      expect(existsSync(path)).toBe(false);
    } else if (kind === 'move') {
      expect(readFileSync(join(destination, basename(path)), 'utf8')).toBe('original');
      expect(existsSync(path)).toBe(false);
    } else expect(readFileSync(path, 'utf8')).toBe('changed');
    receipts.push({ operation: kind, denied, accepted });
    await setWorkspaceSyncRoleFixture(electronApp, {
      workspaceRoot: managed.repoPath,
      role: 'viewer',
    });
  }
  await info.attach('generic-file-role-authority', {
    body: Buffer.from(JSON.stringify(receipts)),
    contentType: 'application/json',
  });
});

test('native shell mutations refuse viewers while Git history remains readable', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  const managed = await page.evaluate(
    (sourcePath) => window.electronAPI.workspace.importManaged({ sourcePath }),
    workspace.dir
  );
  const filename = 'shell-tracked-authority.txt';
  const path = join(managed.repoPath, filename);
  const trashPath = join(managed.repoPath, 'shell-trash-authority.txt');
  const git = (args: string[]) =>
    page.evaluate(({ root, args }) => window.electronAPI.shell.execute('git', args, root), {
      root: managed.repoPath,
      args,
    });
  writeFileSync(path, 'committed original');
  expect((await git(['add', '--', filename])).code).toBe(0);
  expect((await git(['commit', '-m', 'Fixture baseline', '--', filename])).code).toBe(0);
  writeFileSync(path, 'staged editor draft');
  expect((await git(['add', '--', filename])).code).toBe(0);
  writeFileSync(path, 'uncommitted local draft');
  writeFileSync(trashPath, 'preserved until editor promotion');
  const beforeHead = await git(['log', '--format=%H', '-1']);
  expect(beforeHead.code).toBe(0);
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceRoot: managed.repoPath,
    role: 'viewer',
    sharedWithOthers: true,
  });
  const binding = await page.evaluate(
    (root) =>
      window.electronAPI.db.select<Array<{ access_role: string }>>(
        `SELECT b.access_role FROM workspace_sync_bindings b JOIN workspaces w ON w.id=b.workspace_id WHERE w.path=?`,
        [root]
      ),
    managed.repoPath
  );
  expect(binding).toEqual([{ access_role: 'viewer' }]);
  const commands = [
    ['init'],
    ['config', 'user.name', 'Fixture editor'],
    ['checkout', '--', filename],
    ['add', '--', filename],
    ['commit', '-m', 'Fixture editor change'],
  ];
  const invoke = (args: string[] | null) =>
    page.evaluate(
      async ({ root, trashPath, args }) => {
        try {
          const value = args
            ? await window.electronAPI.shell.execute('git', args, root)
            : await window.electronAPI.shell.trashItem(trashPath);
          return { kind: 'accepted', value };
        } catch (error) {
          return { kind: 'refused', message: String(error) };
        }
      },
      { root: managed.repoPath, trashPath, args }
    );
  const denials: Array<{ args: string[] | null; denied: Awaited<ReturnType<typeof invoke>> }> = [];
  for (const args of [...commands, null]) {
    const denied = await invoke(args);
    expect(denied).toMatchObject({
      kind: 'refused',
      message: expect.stringContaining('This shared project is view only.'),
    });
    expect(readFileSync(path, 'utf8')).toBe('uncommitted local draft');
    expect(readFileSync(trashPath, 'utf8')).toBe('preserved until editor promotion');
    denials.push({ args, denied });
  }
  const viewerHead = await git(['log', '--format=%H', '-1']);
  expect(viewerHead).toEqual(beforeHead);
  const viewerStatus = await git(['status', '--porcelain']);
  expect(viewerStatus.code).toBe(0);
  expect(viewerStatus.stdout).toContain(filename);
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceRoot: managed.repoPath,
    role: 'editor',
  });
  for (const args of commands)
    expect(await invoke(args)).toMatchObject({ kind: 'accepted', value: { code: 0 } });
  expect(readFileSync(path, 'utf8')).toBe('staged editor draft');
  const afterHead = await git(['log', '--format=%H', '-1']);
  expect(afterHead.code).toBe(0);
  expect(afterHead.stdout).not.toBe(beforeHead.stdout);
  expect(await invoke(null)).toMatchObject({ kind: 'accepted' });
  expect(existsSync(trashPath)).toBe(false);
  await info.attach('shell-role-authority', {
    body: Buffer.from(JSON.stringify({ denials, beforeHead, viewerHead, afterHead })),
    contentType: 'application/json',
  });
});

test('native workspace text CAS refuses viewers and accepts unchanged input after promotion', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  const managed = await page.evaluate(
    (sourcePath) => window.electronAPI.workspace.importManaged({ sourcePath }),
    workspace.dir
  );
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceRoot: managed.repoPath,
    role: 'viewer',
    sharedWithOthers: true,
  });
  const receipts: Array<{ mode: 'create' | 'replace'; denied: unknown; accepted: unknown }> = [];
  for (const mode of ['create', 'replace'] as const) {
    const path = join(managed.repoPath, `workspace-cas-${mode}.txt`);
    if (mode === 'replace') writeFileSync(path, 'original');
    const input = {
      workspaceRoot: managed.repoPath,
      path,
      mode,
      content: 'changed',
      ...(mode === 'replace'
        ? { expectedContentHash: createHash('sha256').update('original').digest('hex') }
        : {}),
      artifactNoun: 'text artifact',
    };
    const invoke = () =>
      page.evaluate(async (input) => {
        try {
          return {
            kind: 'accepted',
            value: await window.electronAPI.fs.writeWorkspaceTextFileAtomic(input),
          };
        } catch (error) {
          return { kind: 'refused', message: String(error) };
        }
      }, input);
    const denied = await invoke();
    expect(denied).toMatchObject({
      kind: 'refused',
      message: expect.stringContaining('This shared project is view only.'),
    });
    if (mode === 'replace') expect(readFileSync(path, 'utf8')).toBe('original');
    else expect(existsSync(path)).toBe(false);
    await setWorkspaceSyncRoleFixture(electronApp, {
      workspaceRoot: managed.repoPath,
      role: 'editor',
    });
    const accepted = await invoke();
    expect(accepted).toMatchObject({
      kind: 'accepted',
      value: { path, contentHash: createHash('sha256').update('changed').digest('hex') },
    });
    expect(readFileSync(path, 'utf8')).toBe('changed');
    receipts.push({ mode, denied, accepted });
    await setWorkspaceSyncRoleFixture(electronApp, {
      workspaceRoot: managed.repoPath,
      role: 'viewer',
    });
  }
  await info.attach('workspace-text-cas-role-authority', {
    body: Buffer.from(JSON.stringify(receipts)),
    contentType: 'application/json',
  });
});
