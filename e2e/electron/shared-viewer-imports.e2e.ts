// @electron-lane linux
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { setWorkspaceSyncRoleFixture } from './helpers/native-fixture-sql';
import { jsonAttachment } from '../helpers/test-attachments';

const DNA = '>blocked-native\nACGTACGTACGTACGT\n';

test('native content imports enforce a mirrored viewer role with sync disabled', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  const fixtureParent = join(homedir(), '.waypoint-test');
  mkdirSync(fixtureParent, { recursive: true });
  const fixtures = mkdtempSync(join(fixtureParent, 'viewer-import-authority-'));
  try {
    const sourcePath = join(fixtures, 'blocked.fna');
    const sourceFolder = join(fixtures, 'incoming-folder');
    writeFileSync(sourcePath, DNA);
    mkdirSync(sourceFolder);
    writeFileSync(join(sourceFolder, 'notes.txt'), 'folder content');
    const managed = await page.evaluate(
      (sourcePath) => window.electronAPI.workspace.importManaged({ sourcePath }),
      workspace.dir
    );
    const targetRoot = join(managed.repoPath, 'viewer-destination');
    mkdirSync(targetRoot);
    await setWorkspaceSyncRoleFixture(electronApp, {
      workspaceRoot: managed.repoPath,
      role: 'viewer',
      sharedWithOthers: true,
    });
    const beforeHead = execFileSync('git', ['-C', managed.repoPath, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).trim();
    const result = await page.evaluate(
      async ({ sourcePath, sourceFolder, targetRoot, content }) => {
        const api = window.electronAPI.workspace;
        const capture = async (operation: () => Promise<unknown>) => {
          try {
            return { kind: 'returned', value: await operation() };
          } catch (error) {
            return { kind: 'refused', message: String(error) };
          }
        };
        return {
          file: await capture(() => api.importFile({ sourcePath, targetRoot })),
          content: await capture(() =>
            api.importFileFromContent({ targetRoot, fileName: 'blocked.fna', content })
          ),
          folder: await capture(() => api.importFolder({ sourcePath: sourceFolder, targetRoot })),
          sequence: await api.importSequenceFromContent({
            targetRoot,
            relativePath: 'blocked.fna',
            content,
            collisionPolicy: 'refuse',
          }),
        };
      },
      { sourcePath, sourceFolder, targetRoot, content: DNA }
    );
    for (const attempt of [result.file, result.content, result.folder]) {
      expect(attempt).toMatchObject({
        kind: 'refused',
        message: expect.stringContaining('This shared project is view only.'),
      });
    }
    expect(result.sequence).toMatchObject({
      kind: 'refused',
      code: 'IMPORT_INVALID_DESTINATION',
      stateChanged: false,
      error: expect.stringContaining('This shared project is view only.'),
    });
    expect(readdirSync(targetRoot)).toEqual([]);
    expect(
      execFileSync('git', ['-C', managed.repoPath, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).trim()
    ).toBe(beforeHead);
    const afterRefusal = await page.evaluate(
      async ({ repoPath, destination }) => {
        const db = window.electronAPI.db;
        return {
          binding: await db.select(
            'SELECT access_role, enabled FROM workspace_sync_bindings WHERE workspace_id = (SELECT id FROM workspaces WHERE path = ?)',
            [repoPath]
          ),
          files: await db.select('SELECT path FROM catalog_entity_files WHERE path LIKE ?', [
            `${destination}/%`,
          ]),
        };
      },
      { repoPath: managed.repoPath, destination: targetRoot }
    );
    expect(afterRefusal.binding).toEqual([{ access_role: 'viewer', enabled: 0 }]);
    expect(afterRefusal.files).toEqual([]);
    await setWorkspaceSyncRoleFixture(electronApp, {
      workspaceRoot: managed.repoPath,
      role: 'editor',
    });
    const accepted = await page.evaluate(
      ({ sourcePath, targetRoot }) =>
        window.electronAPI.workspace.importFile({ sourcePath, targetRoot }),
      { sourcePath, targetRoot }
    );
    expect(accepted.committed).toBe(true);
    expect(existsSync(accepted.destPath)).toBe(true);
    expect(
      execFileSync('git', ['-C', managed.repoPath, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).trim()
    ).not.toBe(beforeHead);
    await info.attach(
      'viewer-import-admission',
      jsonAttachment(
        {
          result,
          afterRefusal,
          promotedImport: accepted,
          authority:
            'synthetic persisted role fixture; actual native IPC and import owner; no server authorization or release claim',
        },
        2
      )
    );
  } finally {
    rmSync(fixtures, { recursive: true, force: true });
  }
});
