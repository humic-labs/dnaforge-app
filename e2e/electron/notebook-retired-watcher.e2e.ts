// @electron-lane linux
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { serializeNotebookMarkdown } from '../../apps/desktop/src/db/notebook-markdown-codec';
import {
  buildNotebookPackageMetadata,
  notebookPackagePaths,
  serializeNotebookPackageMetadata,
} from '../../apps/desktop/src/db/notebook-package';
import {
  expect,
  nativeWorkflowPrivacy,
  test as base,
  workflowConsent,
} from './helpers/native-workflow-telemetry';
import { closeAndVerifyExited } from './electron-fixtures';

const NOTEBOOK_NAME = 'Watcher notebook';
const NOTEBOOK_ID = '29f609b8-1d04-4c9a-b4f1-93cd67b77eb9';

function writeNotebookRevision(packageRoot: string, text: string): string {
  const revision = serializeNotebookMarkdown({
    identity: { id: NOTEBOOK_ID, title: NOTEBOOK_NAME, formatVersion: 2 },
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
  });
  for (const payload of revision.payloads) {
    const payloadPath = join(packageRoot, payload.relativePath);
    mkdirSync(dirname(payloadPath), { recursive: true });
    atomicExternalEdit(payloadPath, payload.content);
  }
  atomicExternalEdit(notebookPackagePaths(packageRoot).markdownPath, revision.markdown);
  return revision.markdown;
}

const test = base.extend({
  workspace: async ({ workspace }, use) => {
    const paths = notebookPackagePaths(join(workspace.dir, NOTEBOOK_NAME));
    const metadata = buildNotebookPackageMetadata({
      id: NOTEBOOK_ID,
      title: NOTEBOOK_NAME,
      markdownFileName: `${NOTEBOOK_NAME}.md`,
    });
    mkdirSync(paths.metaDir, { recursive: true });
    writeFileSync(paths.metaPath, serializeNotebookPackageMetadata(metadata), 'utf8');
    writeNotebookRevision(paths.root, 'Initial notebook revision');
    workspace.git('add .');
    workspace.git('commit -m "Add native watcher notebook fixture"');
    await use(workspace);
  },
});

function atomicExternalEdit(path: string, next: string): void {
  const temporary = `${path}.external-edit`;
  writeFileSync(temporary, next, 'utf8');
  renameSync(temporary, path);
}

async function reconcileWorkspaceAndWait(page: Page, workspaceRoot: string): Promise<void> {
  await page.evaluate((root) => {
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        window.removeEventListener('waypoint:workspace-reconciled', onReconciled);
        window.clearTimeout(timeout);
      };
      const onReconciled = (event: Event) => {
        if ((event as CustomEvent).detail?.workspaceRoot !== root) return;
        cleanup();
        resolve();
      };
      const timeout = window.setTimeout(() => {
        cleanup();
        reject(new Error(`Workspace reconcile did not complete for ${root}`));
      }, 30_000);
      window.addEventListener('waypoint:workspace-reconciled', onReconciled);
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', {
          detail: { workspaceRoot: root },
        })
      );
    });
  }, workspaceRoot);
}

test('a retired notebook read failure cannot displace the reconciled notebook', async ({
  page,
  electronApp,
  workspace,
  workflowCollector,
}, info) => {
  test.setTimeout(120_000);
  const { root, markdownPath } = notebookPackagePaths(join(workspace.dir, NOTEBOOK_NAME));
  const file = page
    .getByTestId('file-tree-item')
    .and(page.locator(`[data-entry-name="${NOTEBOOK_NAME}"]`));
  await expect(file).toBeVisible({ timeout: 30_000 });
  await file.dblclick();
  const editor = page.locator('.ProseMirror');
  await expect(editor).toContainText('Initial notebook revision');
  writeNotebookRevision(root, 'Watched notebook revision');
  await expect(editor).toContainText('Watched notebook revision');
  await workflowConsent(page);
  await editor.click();
  await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === '$snapshot' &&
      Array.isArray(event.properties?.$snapshot_data) &&
      event.properties.$snapshot_data.length > 0,
    { timeoutMs: 15_000 }
  );
  const key = 'notebook-retired-read-proof';

  await electronApp.evaluate(
    ({ BrowserWindow, ipcMain }, { path, key }) => {
      const read = 'fs:readTextFile';
      type Handler = (...args: unknown[]) => Promise<unknown>;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const originalRead = handlers.get(read);
      if (!originalRead) throw new Error('Notebook file IPC is unavailable');
      const gate = Promise.withResolvers<void>();
      const state = { held: false, delivered: false, reread: false };
      ipcMain.removeHandler(read);
      ipcMain.handle(read, async (...args) => {
        if (args[1] !== path) return originalRead(...args);
        if (state.held) {
          const result = await originalRead(...args);
          if (!state.delivered) state.reread = true;
          return result;
        }
        state.held = true;
        await gate.promise;
        state.delivered = true;
        throw new Error('Synthetic retired notebook read failure');
      });
      Reflect.set(globalThis, key, {
        state,
        release: gate.resolve,
        dispose: () => {
          gate.resolve();
          ipcMain.removeHandler(read);
          ipcMain.handle(read, originalRead);
          Reflect.deleteProperty(globalThis, key);
        },
      });
      BrowserWindow.getAllWindows()[0].webContents.send('file-changed', path);
    },
    { path: markdownPath, key }
  );

  const readBoundary = () =>
    electronApp.evaluate(
      (_electron, key): { held: boolean; delivered: boolean; reread: boolean } =>
        Reflect.get(globalThis, key).state,
      key
    );
  let cursor: number;
  try {
    await expect.poll(readBoundary).toMatchObject({ held: true, delivered: false });
    const current = writeNotebookRevision(root, 'Reconciled notebook revision');
    await reconcileWorkspaceAndWait(page, workspace.dir);
    await expect.poll(readBoundary).toMatchObject({ held: true, delivered: false, reread: true });
    await expect(editor).toContainText('Reconciled notebook revision');
    expect(await readBoundary()).toMatchObject({ held: true, delivered: false });
    cursor = workflowCollector.cursor();

    await electronApp.evaluate((_electron, key) => Reflect.get(globalThis, key).release(), key);
    await expect.poll(readBoundary).toMatchObject({ delivered: true });
    await info.attach('notebook-retired-read-boundary', {
      body: Buffer.from(JSON.stringify(await readBoundary())),
      contentType: 'application/json',
    });
    await expect(page.getByTestId('notebook-external-reload-error')).toHaveCount(0);
    await expect(editor).toContainText('Reconciled notebook revision');
    expect(readFileSync(markdownPath, 'utf8')).toBe(current);
    await nativeWorkflowPrivacy(workflowCollector, [
      workspace.dir,
      markdownPath,
      'Synthetic retired notebook read failure',
      'Reconciled notebook revision',
    ]);
  } finally {
    await electronApp.evaluate((_electron, key) => Reflect.get(globalThis, key).dispose(), key);
  }
  await closeAndVerifyExited(electronApp);
  await workflowCollector.expectNoEvent(
    (event) => event.event === 'notebook_external_reload_result',
    { after: cursor, quietMs: 2_000 }
  );
});
