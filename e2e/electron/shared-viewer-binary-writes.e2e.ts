// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { setWorkspaceSyncRoleFixture } from './helpers/native-fixture-sql';

test('native binary file publication refuses viewers and honors offline promotion', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  const managed = await page.evaluate(
    (sourcePath) => window.electronAPI.workspace.importManaged({ sourcePath }),
    workspace.dir
  );
  const path = join(managed.repoPath, 'binary-input', 'sample.bin');
  const bytes = [0, 1, 2, 127, 128, 255];
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceRoot: managed.repoPath,
    role: 'viewer',
    sharedWithOthers: true,
  });
  const before = readdirSync(managed.repoPath).sort();
  const attempt = () =>
    page.evaluate(
      async ({ root, path, bytes }) => {
        try {
          return {
            kind: 'accepted',
            value: await window.electronAPI.fs.writeWorkspaceBinaryFileAtomic({
              workspaceRoot: root,
              path,
              content: new Uint8Array(bytes),
              artifactNoun: 'binary input',
            }),
          };
        } catch (error) {
          return { kind: 'refused', message: String(error) };
        }
      },
      { root: managed.repoPath, path, bytes }
    );
  const denied = await attempt();
  expect(denied).toMatchObject({
    kind: 'refused',
    message: expect.stringContaining('This shared project is view only.'),
  });
  expect(readdirSync(managed.repoPath).sort()).toEqual(before);
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceRoot: managed.repoPath,
    role: 'editor',
  });
  const accepted = await attempt();
  expect(accepted).toMatchObject({ kind: 'accepted', value: { path } });
  expect(readFileSync(path)).toEqual(Buffer.from(bytes));
  await info.attach(
    'binary-file-permission',
    jsonAttachment({
      denied,
      accepted,
      scope:
        'synthetic persisted role; actual native binary IPC and file publisher; no Cloud authorization or release claim',
    })
  );
});
