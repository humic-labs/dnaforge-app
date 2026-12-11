// @electron-lane linux
import { execFile } from 'node:child_process';
import { chmod, open, readFile, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import type { ElectronApplication, Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import {
  expect,
  fileTreeItemByName,
  finishElectronBrowserTrace,
  resolveSequenceDocumentId,
  test,
} from './electron-fixtures';
import {
  getDialogCallCount,
  getDialogResponseCount,
  getLastDialogOpts,
  interceptDialog,
  restoreDialog,
} from './helpers/dialog-intercept';
import { openVerifiedFileTreeDocument } from './helpers/file-tree-document';
import { updateIPC } from './helpers/update-ipc';
import type { InstalledMainTestGlobals } from '../../apps/desktop/src/main/test-bridge';

interface WorkspaceLeaseBridge {
  holdWorkspaceMutationLeaseForTest(workspaceRoot: string): Promise<void>;
  workspaceMutationWaiterCountForTest(workspaceRoot: string): number;
  releaseWorkspaceMutationLeaseForTest(): void;
}

async function metadataWritePermission(directory: string) {
  if (process.platform !== 'win32') {
    const { mode } = await stat(directory);
    return {
      deny: () => chmod(directory, 0o500),
      restore: () => chmod(directory, mode & 0o777),
    };
  }

  const powershell = process.env.DNAFORGE_TERMINAL_PWSH;
  if (!powershell) throw new Error('The native Windows runner must supply PowerShell');
  const execute = promisify(execFile);
  const runAcl = async (command: string, descriptor?: string) => {
    const { stdout } = await execute(
      powershell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
        $ErrorActionPreference = 'Stop'
        $target = $env:DNAFORGE_UPDATER_TEST_METADATA
        $acl = Get-Acl -LiteralPath $target
        ${command}
      `,
      ],
      {
        env: {
          ...process.env,
          DNAFORGE_UPDATER_TEST_METADATA: directory,
          DNAFORGE_UPDATER_TEST_DACL: descriptor,
        },
      }
    );
    return stdout.trim();
  };
  const descriptor = await runAcl('$acl.GetSecurityDescriptorSddlForm("Access")');
  if (!descriptor) throw new Error('The notebook metadata directory has no saved access rules');
  return {
    deny: () =>
      runAcl(`
        $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
        $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($sid, 'CreateFiles', 'Deny')
        $acl.AddAccessRule($rule)
        Set-Acl -LiteralPath $target -AclObject $acl
      `),
    restore: () =>
      runAcl(
        `
        $acl.SetSecurityDescriptorSddlForm($env:DNAFORGE_UPDATER_TEST_DACL, 'Access')
        Set-Acl -LiteralPath $target -AclObject $acl
      `,
        descriptor
      ),
  };
}

async function probeMetadataWrite(path: string) {
  const file = await open(path, 'wx');
  await file.close();
  await unlink(path);
}

async function createNotebook(page: Page, workspaceRoot: string, title: string) {
  await page
    .getByRole('button', { name: `Create in ${basename(workspaceRoot)}`, exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Notebook Entry', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Notebook Entry actions', exact: true })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  const name = page.getByTestId('file-tree-rename-input');
  await name.fill(title);
  await name.press('Enter');
  await expect(name).toHaveCount(0);

  const editor = page.getByTestId('notebook-editor-body').locator('[contenteditable="true"]');
  await expect(editor).toBeVisible();
  const { markdownPath } = notebookPackagePaths(join(workspaceRoot, title));
  return { editor, markdownPath };
}

async function stageUpdate(electronApp: ElectronApplication, page: Page) {
  const handoffPath = test.info().outputPath('installer-handoff.txt');
  await electronApp.evaluate(({ app }, path) => {
    const fs = process.getBuiltinModule('node:fs');
    const bridge = (globalThis as unknown as InstalledMainTestGlobals).__waypointTest;
    process.env.WAYPOINT_TEST = '0';
    bridge.stubQuitAndInstall(() => {
      fs.appendFileSync(path, 'installer handoff\n');
      app.quit();
    });
  }, handoffPath);
  await updateIPC.sendDownloaded(electronApp, '99.0.0');
  const restart = page
    .getByTestId('toast-info')
    .filter({ hasText: /Update.*ready/i })
    .getByRole('button', { name: 'Restart now' });
  return { handoffPath, restart };
}

async function expectCleanUpdateExit(
  electronApp: ElectronApplication,
  handoffPath: string,
  requestRestart: () => Promise<void>
): Promise<void> {
  const child = electronApp.process();
  await finishElectronBrowserTrace(electronApp, true);
  await Promise.all([electronApp.waitForEvent('close', { timeout: 30_000 }), requestRestart()]);
  expect(child.exitCode).toBe(0);
  expect(child.signalCode).toBeNull();
  expect(await readFile(handoffPath, 'utf8')).toBe('installer handoff\n');
}

test('updater cancellation keeps a dirty notebook editable and Save and Restart persists it', async ({
  electronApp,
  page,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(120_000);
  const title = 'Updater notebook recovery';
  const draft = 'Unsaved notebook draft before the update.';
  const saved = 'Notebook edit made after cancelling the update.';
  const { editor, markdownPath } = await createNotebook(page, workspace.dir, title);
  const initialMarkdown = await readFile(markdownPath, 'utf8');
  await editor.fill(draft);
  await expect(editor).toHaveText(draft);
  expect(await readFile(markdownPath, 'utf8')).toBe(initialMarkdown);

  const child = electronApp.process();
  const { handoffPath, restart } = await stageUpdate(electronApp, page);
  await interceptDialog(electronApp, 0);
  await restart.click();
  await expect.poll(() => getDialogResponseCount(electronApp)).toBe(1);
  expect(await getLastDialogOpts(electronApp)).toMatchObject({
    buttons: ['Cancel', 'Restart Without Saving', 'Save and Restart'],
    defaultId: 2,
    cancelId: 0,
  });
  await expect(restart).toBeVisible();
  expect(await getDialogCallCount(electronApp)).toBe(1);
  expect(child.exitCode).toBeNull();
  await expect(readFile(handoffPath)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(markdownPath, 'utf8')).toBe(initialMarkdown);
  await expect(editor).toHaveText(draft);
  await editor.fill(saved);
  await expect(editor).toHaveText(saved);
  expect(await readFile(markdownPath, 'utf8')).toBe(initialMarkdown);
  await test.info().attach('editable-after-cancel', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  await restoreDialog(electronApp);
  await interceptDialog(electronApp, 2);
  await expectCleanUpdateExit(electronApp, handoffPath, () => restart.click());
  const savedMarkdown = await readFile(markdownPath, 'utf8');
  expect(savedMarkdown).toContain(saved);
  expect(savedMarkdown).not.toContain(draft);

  const reopened = await relaunchElectron();
  await reopened.getByRole('treeitem', { name: title, exact: true }).dblclick();
  const reopenedEditor = reopened
    .getByTestId('notebook-editor-body')
    .locator('[contenteditable="true"]');
  await expect(reopenedEditor).toHaveText(saved);
  await expect(reopened.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
  await test.info().attach('saved-notebook-after-restart', {
    body: await reopened.screenshot(),
    contentType: 'image/png',
  });
});

test('updater Restart Without Saving discards only the dirty notebook draft', async ({
  electronApp,
  page,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(120_000);
  const title = 'Updater notebook discard';
  const saved = 'Notebook text saved before the update.';
  const draft = 'Unsaved notebook text to discard.';
  const { editor, markdownPath } = await createNotebook(page, workspace.dir, title);
  await editor.fill(saved);
  await page.getByRole('button', { name: 'Save now', exact: true }).click();
  await expect.poll(() => readFile(markdownPath, 'utf8')).toContain(saved);
  await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
  const savedMarkdown = await readFile(markdownPath, 'utf8');

  await editor.fill(draft);
  await expect(editor).toHaveText(draft);
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  expect(await readFile(markdownPath, 'utf8')).toBe(savedMarkdown);
  const { handoffPath, restart } = await stageUpdate(electronApp, page);
  await expect(restart).toBeVisible();
  await test.info().attach('dirty-notebook-before-discard', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  await interceptDialog(electronApp, 1);
  await expectCleanUpdateExit(electronApp, handoffPath, () => restart.click());
  expect(await readFile(markdownPath, 'utf8')).toBe(savedMarkdown);

  const reopened = await relaunchElectron();
  await reopened.getByRole('treeitem', { name: title, exact: true }).dblclick();
  const reopenedEditor = reopened
    .getByTestId('notebook-editor-body')
    .locator('[contenteditable="true"]');
  await expect(reopenedEditor).toHaveText(saved);
  await expect(reopened.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
  expect(await readFile(markdownPath, 'utf8')).toBe(savedMarkdown);
  await test.info().attach('saved-notebook-after-discard', {
    body: await reopened.screenshot(),
    contentType: 'image/png',
  });
});

test('updater Save and Restart waits for the notebook workspace write lease', async ({
  electronApp,
  page,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(120_000);
  const title = 'Updater notebook write lease';
  const draft = 'Notebook edit waiting for the workspace write lease.';
  const { editor, markdownPath } = await createNotebook(page, workspace.dir, title);
  const initialMarkdown = await readFile(markdownPath, 'utf8');
  await editor.fill(draft);
  await expect(editor).toHaveText(draft);
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  const { handoffPath, restart } = await stageUpdate(electronApp, page);
  await interceptDialog(electronApp, 2);

  const child = electronApp.process();
  await expectCleanUpdateExit(electronApp, handoffPath, async () => {
    const baselineWaiters = await electronApp.evaluate(async (_electron, root) => {
      const bridge = (globalThis as unknown as { __waypointTest: WorkspaceLeaseBridge })
        .__waypointTest;
      await bridge.holdWorkspaceMutationLeaseForTest(root);
      return bridge.workspaceMutationWaiterCountForTest(root);
    }, workspace.dir);
    try {
      await restart.click();
      await expect.poll(() => getDialogResponseCount(electronApp)).toBe(1);
      let queuedWaiters = baselineWaiters;
      await expect
        .poll(async () => {
          queuedWaiters = await electronApp.evaluate((_electron, root) => {
            const bridge = (globalThis as unknown as { __waypointTest: WorkspaceLeaseBridge })
              .__waypointTest;
            return bridge.workspaceMutationWaiterCountForTest(root);
          }, workspace.dir);
          return queuedWaiters;
        })
        .toBeGreaterThan(baselineWaiters);
      expect(child.exitCode).toBeNull();
      await expect(readFile(handoffPath)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(markdownPath, 'utf8')).toBe(initialMarkdown);
      await expect(editor).toHaveText(draft);
      await test.info().attach('workspace-write-lease', {
        body: JSON.stringify({ baselineWaiters, queuedWaiters }),
        contentType: 'application/json',
      });
      await test.info().attach('notebook-save-waiting-for-lease', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        await electronApp.evaluate(() => {
          const bridge = (globalThis as unknown as { __waypointTest: WorkspaceLeaseBridge })
            .__waypointTest;
          bridge.releaseWorkspaceMutationLeaseForTest();
        });
      }
    }
  });
  await expect.poll(() => readFile(markdownPath, 'utf8')).toContain(draft);
  const reopened = await relaunchElectron();
  await reopened.getByRole('treeitem', { name: title, exact: true }).dblclick();
  const reopenedEditor = reopened
    .getByTestId('notebook-editor-body')
    .locator('[contenteditable="true"]');
  await expect(reopenedEditor).toHaveText(draft);
  await expect(reopened.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
  await test.info().attach('notebook-saved-after-lease-release', {
    body: await reopened.screenshot(),
    contentType: 'image/png',
  });
});

test('updater Save and Restart keeps the notebook draft when saving fails', async ({
  electronApp,
  page,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(120_000);
  const title = 'Updater notebook write failure';
  const draft = 'Notebook draft retained after a denied write.';
  const { editor, markdownPath } = await createNotebook(page, workspace.dir, title);
  const metadataDirectory = join(dirname(markdownPath), '.forge');
  const permission = await metadataWritePermission(metadataDirectory);
  const probePath = join(metadataDirectory, '.updater-write-probe');
  const initialMarkdown = await readFile(markdownPath, 'utf8');
  const dirtyNotice = page.getByText('Unsaved changes', { exact: true });
  const { handoffPath, restart } = await stageUpdate(electronApp, page);
  await interceptDialog(electronApp, 2);
  await electronApp.evaluate(({ dialog }) => {
    dialog.showMessageBox = new Proxy(dialog.showMessageBox, {
      async apply(showMessageBox, receiver, args: unknown[]) {
        const options = args.at(-1);
        const response: unknown = await Reflect.apply(showMessageBox, receiver, args);
        if (
          typeof options === 'object' &&
          options !== null &&
          'title' in options &&
          options.title === 'Some Changes Were Not Saved'
        ) {
          return { response: 0, checkboxChecked: false };
        }
        return response;
      },
    });
  });

  const child = electronApp.process();
  await probeMetadataWrite(probePath);
  try {
    await permission.deny();
    await expect(probeMetadataWrite(probePath)).rejects.toMatchObject({
      code: expect.stringMatching(/^(EACCES|EPERM)$/),
      syscall: 'open',
      path: probePath,
    });
    await editor.fill(draft);
    await expect(editor).toHaveText(draft);
    await expect(dirtyNotice).toBeVisible();
    await expect
      .poll(
        async () => {
          const documents = await page.evaluate(() => window.electronAPI.fs.listDirtyDocuments());
          return documents.find(
            (document) =>
              document.kind === 'notebook' && relative(dirname(markdownPath), document.path) === ''
          );
        },
        { message: 'the exact notebook must have a native dirty draft before restart' }
      )
      .toMatchObject({ dirty: true, readOnly: false, inspectionRequired: false });
    expect(await readFile(markdownPath, 'utf8')).toBe(initialMarkdown);
    await restart.click();
    await expect.poll(() => getDialogResponseCount(electronApp)).toBe(2);
    expect(await getLastDialogOpts(electronApp)).toMatchObject({
      title: 'Some Changes Were Not Saved',
      buttons: ['Cancel', 'Restart Without Saving'],
      defaultId: 0,
      cancelId: 0,
    });
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBeNull();
    await expect(readFile(handoffPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(markdownPath, 'utf8')).toBe(initialMarkdown);
    await expect(editor).toBeEditable();
    await expect(editor).toHaveText(draft);
    await expect(dirtyNotice).toBeVisible();
    await test.info().attach('notebook-draft-after-failed-restart-save', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  } finally {
    await permission.restore();
  }

  await probeMetadataWrite(probePath);
  await expectCleanUpdateExit(electronApp, handoffPath, () => restart.click());
  await expect.poll(() => readFile(markdownPath, 'utf8')).toContain(draft);
  const reopened = await relaunchElectron();
  await reopened.getByRole('treeitem', { name: title, exact: true }).dblclick();
  const reopenedEditor = reopened
    .getByTestId('notebook-editor-body')
    .locator('[contenteditable="true"]');
  await expect(reopenedEditor).toHaveText(draft);
  await expect(reopened.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
  await test.info().attach('notebook-reopened-after-retry', {
    body: await reopened.screenshot(),
    contentType: 'image/png',
  });
});

test('updater Cancel preserves an unsaved sequence edit and Save and Restart reopens it', async ({
  electronApp,
  page,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(120_000);
  const name = basename(workspace.gbFile);
  const original = await readFile(workspace.gbFile, 'utf8');
  const expected = parseGenBankFull(original).sequence.slice(1);
  await openVerifiedFileTreeDocument(fileTreeItemByName(page, name));
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
  const readDocument = (view: Page, id: string) =>
    view.evaluate((id) => {
      const store = window.__test?.getSequenceStore();
      return { sequence: store?.sequences[id]?.sequence, dirty: Boolean(store?.dirtyPaths[id]) };
    }, id);

  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.keyboard.press('Home');
  await page.keyboard.press('Delete');
  await expect
    .poll(() => readDocument(page, documentId))
    .toEqual({
      sequence: expected,
      dirty: true,
    });
  expect(await readFile(workspace.gbFile, 'utf8')).toBe(original);

  const child = electronApp.process();
  const { handoffPath, restart } = await stageUpdate(electronApp, page);
  await interceptDialog(electronApp, 0);
  await restart.click();
  await expect.poll(() => getDialogResponseCount(electronApp)).toBe(1);
  expect(await getLastDialogOpts(electronApp)).toMatchObject({
    buttons: ['Cancel', 'Restart Without Saving', 'Save and Restart'],
    defaultId: 2,
    cancelId: 0,
  });
  await expect(restart).toBeVisible();
  expect(child.exitCode).toBeNull();
  await expect(readFile(handoffPath)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(workspace.gbFile, 'utf8')).toBe(original);
  expect(await readDocument(page, documentId)).toEqual({ sequence: expected, dirty: true });

  await restoreDialog(electronApp);
  await interceptDialog(electronApp, 2);
  await expectCleanUpdateExit(electronApp, handoffPath, async () => {
    const baselineWaiters = await electronApp.evaluate(async (_electron, root) => {
      const bridge = (globalThis as unknown as { __waypointTest: WorkspaceLeaseBridge })
        .__waypointTest;
      await bridge.holdWorkspaceMutationLeaseForTest(root);
      return bridge.workspaceMutationWaiterCountForTest(root);
    }, workspace.dir);
    try {
      await restart.click();
      await expect.poll(() => getDialogResponseCount(electronApp)).toBe(1);
      await expect
        .poll(() =>
          electronApp.evaluate((_electron, root) => {
            const bridge = (globalThis as unknown as { __waypointTest: WorkspaceLeaseBridge })
              .__waypointTest;
            return bridge.workspaceMutationWaiterCountForTest(root);
          }, workspace.dir)
        )
        .toBeGreaterThan(baselineWaiters);
      expect(child.exitCode).toBeNull();
      expect(child.signalCode).toBeNull();
      await expect(readFile(handoffPath)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(workspace.gbFile, 'utf8')).toBe(original);
      expect(await readDocument(page, documentId)).toEqual({ sequence: expected, dirty: true });
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        await electronApp.evaluate(() => {
          const bridge = (globalThis as unknown as { __waypointTest: WorkspaceLeaseBridge })
            .__waypointTest;
          bridge.releaseWorkspaceMutationLeaseForTest();
        });
      }
    }
  });
  expect(parseGenBankFull(await readFile(workspace.gbFile, 'utf8')).sequence).toBe(expected);

  const reopened = await relaunchElectron();
  await openVerifiedFileTreeDocument(fileTreeItemByName(reopened, name));
  await expect(reopened.getByTestId('sequence-viewer-container')).toBeVisible();
  const reopenedId = await resolveSequenceDocumentId(reopened, workspace.gbFile, 'registered');
  await expect
    .poll(() => readDocument(reopened, reopenedId))
    .toEqual({
      sequence: expected,
      dirty: false,
    });
});

test('updater Restart Without Saving reopens the original sequence without the discarded edit', async ({
  electronApp,
  page,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(120_000);
  const name = basename(workspace.gbFile);
  const original = await readFile(workspace.gbFile);
  const originalSequence = parseGenBankFull(original.toString('utf8')).sequence;
  const readDocument = (view: Page, id: string) =>
    view.evaluate((id) => {
      const store = window.__test?.getSequenceStore();
      return { sequence: store?.sequences[id]?.sequence, dirty: Boolean(store?.dirtyPaths[id]) };
    }, id);

  await openVerifiedFileTreeDocument(fileTreeItemByName(page, name));
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
  await expect
    .poll(() => readDocument(page, documentId))
    .toEqual({
      sequence: originalSequence,
      dirty: false,
    });

  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page.keyboard.press('Home');
  await page.keyboard.press('Delete');
  await expect
    .poll(() => readDocument(page, documentId))
    .toEqual({
      sequence: originalSequence.slice(1),
      dirty: true,
    });
  expect(await readFile(workspace.gbFile)).toEqual(original);

  const { handoffPath, restart } = await stageUpdate(electronApp, page);
  await interceptDialog(electronApp, 1);
  await expectCleanUpdateExit(electronApp, handoffPath, () => restart.click());
  expect(await readFile(workspace.gbFile)).toEqual(original);

  const reopened = await relaunchElectron();
  await openVerifiedFileTreeDocument(fileTreeItemByName(reopened, name));
  await expect(reopened.getByTestId('sequence-viewer-container')).toBeVisible();
  const reopenedId = await resolveSequenceDocumentId(reopened, workspace.gbFile, 'registered');
  await expect
    .poll(() => readDocument(reopened, reopenedId))
    .toEqual({
      sequence: originalSequence,
      dirty: false,
    });
  expect(await readFile(workspace.gbFile)).toEqual(original);
});
