// @electron-lane linux
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import type { SequenceDocumentRequest } from '../../apps/desktop/src/shared/sequence-document';
import { test, expect, openSequenceDocument } from './electron-fixtures';
import { mountedScenarioFolder } from './helpers/mounted-scenario-folder';
import { retainAndRestoreSaveRoot } from './helpers/retired-save-root';
import { jsonAttachment, pngAttachment } from '../helpers/test-attachments';

const inputBytes = readFileSync('test-fixtures/sequences/circular/pUC19.gb', 'utf8');
const inputSequence = parseGenBankFull(inputBytes);

function productPaths(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const path = join(root, entry.name);
    return entry.isDirectory()
      ? productPaths(path)
      : entry.isFile() && entry.name.endsWith('.gb')
        ? [path]
        : [];
  });
}

function commits(root: string): number {
  return Number(
    execFileSync(
      'git',
      ['--git-dir', join(root, '.git'), '--work-tree', root, 'rev-list', '--count', 'HEAD'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_DIR: undefined,
          GIT_WORK_TREE: undefined,
          GIT_INDEX_FILE: undefined,
        },
      }
    ).trim()
  );
}

async function managedDocument(page: Page) {
  const name = 'E2E4951 Discard recovery';
  await page.waitForFunction(
    () =>
      typeof window.electronAPI?.workspace?.createEmptyWorkspace === 'function' &&
      typeof window.electronAPI?.workspace?.importSequenceFromContent === 'function' &&
      Boolean(window.__test?.mountFolderInPlace)
  );
  const imported = await page.evaluate(
    async ({ name, content }) => {
      const api = window.electronAPI;
      const bridge = window.__test;
      if (!bridge?.mountFolderInPlace || !bridge.waitForWorkspaceReconcileIdle)
        throw new Error('Native workspace loader bridge is unavailable');
      const created = await api.workspace.createEmptyWorkspace({ name });
      await bridge.mountFolderInPlace(created.rootPath);
      const result = await api.workspace.importSequenceFromContent({
        targetRoot: created.rootPath,
        relativePath: 'source.gb',
        content,
        collisionPolicy: 'refuse',
      });
      if (result.kind !== 'imported' || result.packageProductPaths.length !== 1)
        throw new Error(`Native managed fixture import failed: ${JSON.stringify(result)}`);
      const path = result.packageProductPaths[0];
      if (!path) throw new Error('Native managed fixture product is missing');
      await bridge.waitForWorkspaceReconcileIdle(created.rootPath);
      return { root: created.rootPath, path };
    },
    { name, content: inputBytes }
  );
  await page.evaluate(async (root) => {
    const bridge = window.__test;
    if (!bridge?.reconcileWorkspaceRootForTest)
      throw new Error('Strict native workspace reconciliation is unavailable');
    await bridge.reconcileWorkspaceRootForTest(root);
    await bridge.waitForWorkspaceReconcileIdle(root);
  }, imported.root);
  const managedRoot = (await mountedScenarioFolder(page, name)).path;
  expect(managedRoot).toBe(imported.root);
  expect(managedRoot).toContain('/managed-workspaces/');
  const paths = productPaths(managedRoot).filter(
    (path) => parseGenBankFull(readFileSync(path, 'utf8')).sequence === inputSequence.sequence
  );
  expect(paths).toHaveLength(1);
  expect(paths[0]).toBe(imported.path);
  const document = await openSequenceDocument(page, paths[0]);
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) => window.electronAPI.fs.isSequenceDocumentAvailable(id),
          document.documentId
        ),
      { timeout: 30_000 }
    )
    .toBe(true);
  await expect(page.getByTestId('sequence-edit-button')).toBeEnabled({ timeout: 30_000 });
  return {
    ...document,
    path: paths[0],
    root: managedRoot,
    bytes: readFileSync(paths[0], 'utf8'),
    commits: commits(managedRoot),
  };
}

type HeldEdit = { held: number; rejected: number; release(): void; restore(): void };

test('Discard recovers a failed native edit without replaying it into the next saved edit', async ({
  noWorkspacePage: page,
  noWorkspaceElectronApp: app,
}, info) => {
  test.setTimeout(120_000);
  const document = await managedDocument(page);
  const retiredRoot = `${document.root}-e2e4951-${randomUUID()}`;
  const retiredPath = join(retiredRoot, relative(document.root, document.path));
  expect(lstatSync(retiredRoot, { throwIfNoEntry: false })).toBeUndefined();
  await app.evaluate(({ ipcMain }, id) => {
    type Handler = (
      event: Electron.IpcMainInvokeEvent,
      request: SequenceDocumentRequest
    ) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const original = handlers.get('fs:sequenceDocument');
    if (!original) throw new Error('Missing real native sequence handler');
    let done!: () => void;
    let released = false;
    const gate = new Promise<void>((resolve) => {
      done = resolve;
    });
    const state: HeldEdit = {
      held: 0,
      rejected: 0,
      release: () => {
        released = true;
        done();
      },
      restore: () => {
        handlers.set('fs:sequenceDocument', original);
      },
    };
    (globalThis as unknown as { __E2E4951: HeldEdit }).__E2E4951 = state;
    handlers.set('fs:sequenceDocument', async (event, request) => {
      const insertion =
        request.documentId === id &&
        request.operation.kind === 'client-command' &&
        request.operation.command.method === 'dispatchEdit' &&
        request.operation.command.action.type === 'INSERT';
      if (insertion && !released) {
        state.held++;
        await gate;
      }
      try {
        return await original(event, request);
      } catch (error) {
        if (insertion) state.rejected++;
        throw error;
      }
    });
  }, document.documentId);

  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.keyboard.press('Home');
  await page.keyboard.type('A');
  await expect
    .poll(() =>
      app.evaluate(() => (globalThis as unknown as { __E2E4951: HeldEdit }).__E2E4951.held)
    )
    .toBeGreaterThan(0);
  let retired = false;
  try {
    renameSync(document.root, retiredRoot);
    retired = true;
    await app.evaluate(() =>
      (globalThis as unknown as { __E2E4951: HeldEdit }).__E2E4951.release()
    );
    await expect
      .poll(() =>
        app.evaluate(() => (globalThis as unknown as { __E2E4951: HeldEdit }).__E2E4951.rejected)
      )
      .toBeGreaterThan(0);
    await page.getByTestId('edit-mode-save-btn').click();
    await expect(page.getByText(/Couldn't save .*Your changes are still open\./)).toBeVisible();
    await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
    expect(
      await page.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id].sequence,
        document.documentId
      )
    ).toBe(`A${inputSequence.sequence}`);
    expect(existsSync(document.root)).toBe(false);
    expect(readFileSync(retiredPath, 'utf8')).toBe(document.bytes);
    expect(commits(retiredRoot)).toBe(document.commits);
  } finally {
    await app.evaluate(() =>
      (globalThis as unknown as { __E2E4951: HeldEdit }).__E2E4951.release()
    );
    if (retired) {
      const failures = await retainAndRestoreSaveRoot({
        root: document.root,
        retiredRoot,
        retainEvidence: async () => {
          await info.attach(
            'failed-edit-root-custody',
            jsonAttachment({
              rootAbsent: !existsSync(document.root),
              originalBytesPreserved: readFileSync(retiredPath, 'utf8') === document.bytes,
              commits: commits(retiredRoot),
            })
          );
        },
      });
      if (failures.length)
        throw new AggregateError(failures, 'Failed to restore owned sequence root');
    }
    await app.evaluate(() =>
      (globalThis as unknown as { __E2E4951: HeldEdit }).__E2E4951.restore()
    );
  }

  await page.getByTestId('edit-mode-discard-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(
        (id) => ({
          bases: window.__test!.getSequenceStore().sequences[id].sequence,
          dirty: Boolean(window.__test!.getSequenceStore().dirtyPaths[id]),
        }),
        document.documentId
      )
    )
    .toEqual({ bases: inputSequence.sequence, dirty: false });
  expect(readFileSync(document.path, 'utf8')).toBe(document.bytes);
  expect(commits(document.root)).toBe(document.commits);
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await expect(page.getByTestId('edit-mode-discard-btn')).toBeEnabled();
  await page.keyboard.press('Home');
  await page.keyboard.type('G');
  const expected = `G${inputSequence.sequence}`;
  await expect
    .poll(() =>
      page.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id].sequence,
        document.documentId
      )
    )
    .toBe(expected);
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  expect(parseGenBankFull(readFileSync(document.path, 'utf8')).sequence).toBe(expected);
  expect(commits(document.root)).toBe(document.commits + 1);
  await page.reload();
  await page.waitForFunction(
    () =>
      typeof window.__test?.mountFolderInPlace === 'function' &&
      typeof window.__test?.waitForWorkspaceReconcileIdle === 'function'
  );
  await page.evaluate(async (root) => {
    await window.__test!.mountFolderInPlace(root);
    await window.__test!.waitForWorkspaceReconcileIdle(root);
  }, document.root);
  await openSequenceDocument(page, document.path);
  await expect
    .poll(() =>
      page.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id]?.sequence,
        document.documentId
      )
    )
    .toBe(expected);
  await info.attach('discard-recovered-and-saved', pngAttachment(await page.screenshot()));
});
