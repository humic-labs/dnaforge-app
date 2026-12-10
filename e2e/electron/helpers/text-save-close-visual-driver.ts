import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, type ElectronApplication, type Page, type TestInfo } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import {
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../../apps/desktop/src/db/sequence-package';
import { userMessage } from '../../../packages/core/user-messages/src/index';
import { TextEditorTab } from '../../page-objects/components/TextEditorTab';
import { fileTreeItemByName, openSequenceDocument } from '../electron-fixtures';
import type { TestWorkspace } from '../fixtures/git-workspace';
import { createSequenceOnlyNcbiDatasetsReferenceFixture } from '../custom-reference-import/fixtures';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from '../custom-reference-import/native-open-dialog';
import { openRootAddPicker } from './explorer-add-picker';
import { mountedScenarioFolder } from './mounted-scenario-folder';
import type { VisualCapture } from './visual-capture';

export const TEXT_SAVE_CLOSE_CHANGES = [
  'text-close',
  'text-error-light',
  'text-error-dark',
  'text-recovery',
  'text-reopen',
  'table-close',
  'notebook-close',
  'track-close',
  'assembly-close',
  'embedded-assembly-close',
  'primer-close',
  'protein-close',
  'sequence-close',
] as const;

export type TextSaveCloseChange = (typeof TEXT_SAVE_CLOSE_CHANGES)[number];
type Driver = {
  page: Page;
  electronApp: ElectronApplication;
  workspace: TestWorkspace;
  testInfo: TestInfo;
  capture: VisualCapture;
};
type Gate = {
  originalWrite: typeof import('node:fs/promises').writeFile;
  originalRename: typeof import('node:fs/promises').rename;
  originalOpen: typeof import('node:fs/promises').open;
  pending: Map<number, () => void>;
  active: Set<Promise<unknown>>;
  calls: Array<{ target: string; finished: boolean }>;
};
type GateGlobal = typeof globalThis & { __p11NativeWriteGate?: Gate };

const TEXT_FILE = 'P11 notes.txt';
const ORIGINAL = 'P11 saved baseline.\n';
const A = 'P11 revision A.\n';
const B = 'P11 revision B is newer.\n';

async function installGate(
  app: ElectronApplication,
  match: { root: string; suffix: string; operation: 'write' | 'rename' | 'open' }
): Promise<void> {
  await app.evaluate((_electron, match) => {
    const global = globalThis as GateGlobal;
    if (global.__p11NativeWriteGate) throw new Error('P11 native gate already installed');
    const { createRequire, syncBuiltinESMExports } = process.getBuiltinModule('module');
    const files: Pick<typeof import('node:fs/promises'), 'writeFile' | 'rename' | 'open'> =
      createRequire(process.execPath)('node:fs/promises');
    const roots = [match.root, process.getBuiltinModule('fs').realpathSync(match.root)];
    const gate: Gate = {
      originalWrite: files.writeFile,
      originalRename: files.rename,
      originalOpen: files.open,
      pending: new Map(),
      active: new Set(),
      calls: [],
    };
    global.__p11NativeWriteGate = gate;
    const targets = (path: string) =>
      roots.some((root) => path.startsWith(`${root}/`)) &&
      (match.operation === 'open'
        ? path.slice(path.lastIndexOf('/') + 1).startsWith(`.${match.suffix}.dnaforge-tmp-`)
        : path.endsWith(match.suffix));
    const hold = async (path: string): Promise<number | null> => {
      if (!targets(path)) return null;
      const index = gate.calls.push({ target: path, finished: false }) - 1;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          gate.pending.delete(index);
          reject(new Error('P11_NATIVE_WRITE_GATE_TIMEOUT'));
        }, 60_000);
        gate.pending.set(index, () => {
          clearTimeout(timer);
          resolve();
        });
      });
      return index;
    };
    if (match.operation === 'write') {
      files.writeFile = async (...args) => {
        const run = (async () => {
          const index = await hold(String(args[0]));
          await gate.originalWrite(...args);
          if (index !== null) gate.calls[index].finished = true;
        })();
        gate.active.add(run);
        try {
          await run;
        } finally {
          gate.active.delete(run);
        }
      };
    } else if (match.operation === 'rename') {
      files.rename = async (...args) => {
        const run = (async () => {
          const index = await hold(String(args[1]));
          await gate.originalRename(...args);
          if (index !== null) gate.calls[index].finished = true;
        })();
        gate.active.add(run);
        try {
          await run;
        } finally {
          gate.active.delete(run);
        }
      };
    } else {
      files.open = async (...args: Parameters<typeof files.open>) => {
        const run = (async () => {
          const index = await hold(String(args[0]));
          const handle = await gate.originalOpen(...args);
          if (index !== null) gate.calls[index].finished = true;
          return handle;
        })();
        gate.active.add(run);
        try {
          return await run;
        } finally {
          gate.active.delete(run);
        }
      };
    }
    syncBuiltinESMExports();
  }, match);
}

async function gateState(app: ElectronApplication) {
  return app.evaluate(() => {
    const gate = (globalThis as GateGlobal).__p11NativeWriteGate;
    if (!gate) throw new Error('P11 native gate is not installed');
    return { calls: gate.calls, pending: [...gate.pending.keys()] };
  });
}

async function gateSnapshot(app: ElectronApplication) {
  return app.evaluate(() => {
    const gate = (globalThis as GateGlobal).__p11NativeWriteGate;
    return gate ? { calls: gate.calls, pending: [...gate.pending.keys()] } : null;
  });
}

async function waitForWrite(app: ElectronApplication, index: number): Promise<void> {
  await expect.poll(async () => (await gateState(app)).pending).toContain(index);
}

async function releaseWrite(app: ElectronApplication, index: number): Promise<void> {
  await app.evaluate((_electron, index) => {
    const gate = (globalThis as GateGlobal).__p11NativeWriteGate;
    const release = gate?.pending.get(index);
    if (!gate || !release) throw new Error(`P11 write ${index} is not held`);
    gate.pending.delete(index);
    release();
  }, index);
}

async function restoreGate(app: ElectronApplication): Promise<void> {
  await app.evaluate(async () => {
    const global = globalThis as GateGlobal;
    const gate = global.__p11NativeWriteGate;
    if (!gate) return;
    const { createRequire, syncBuiltinESMExports } = process.getBuiltinModule('module');
    const files: Pick<typeof import('node:fs/promises'), 'writeFile' | 'rename' | 'open'> =
      createRequire(process.execPath)('node:fs/promises');
    files.writeFile = gate.originalWrite;
    files.rename = gate.originalRename;
    files.open = gate.originalOpen;
    syncBuiltinESMExports();
    for (const release of gate.pending.values()) release();
    gate.pending.clear();
    await Promise.allSettled([...gate.active]);
    delete global.__p11NativeWriteGate;
  });
}

async function prepareView(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByTestId('settings-button').click();
  await page.getByTestId('settings-nav-appearance').click();
  await page.getByTestId(`theme-toggle-${theme}`).click();
  await expect
    .poll(() => page.locator('html').evaluate((node) => node.classList.contains('dark')))
    .toBe(theme === 'dark');
  await page.getByTestId('files-button').click();
  await page.evaluate(() => {
    const bridge = window.__test;
    if (!bridge) throw new Error('P11 test bridge is unavailable');
    bridge.closeAllTabs();
  });
}

async function activeTab(page: Page): Promise<string> {
  const tab = page.locator('[role="tab"][data-tab-id][aria-selected="true"]');
  await expect(tab).toHaveCount(1);
  const id = await tab.getAttribute('data-tab-id');
  if (!id) throw new Error('P11 active tab has no identity');
  return id;
}

async function requestClose(page: Page): Promise<void> {
  const id = await activeTab(page);
  await page.getByTestId(`tab-close-${id}`).click();
}

const closeDialog = (page: Page) =>
  page.getByRole('dialog', { name: 'Do you want to save changes?' });

async function openText(page: Page): Promise<TextEditorTab> {
  await fileTreeItemByName(page, TEXT_FILE).dblclick();
  const editor = new TextEditorTab(page);
  await editor.waitForLoad(15_000);
  return editor;
}

async function observe(driver: Driver, change: TextSaveCloseChange, values: object): Promise<void> {
  await driver.testInfo.attach(`p11-${change}-observations`, {
    body: JSON.stringify(values, null, 2),
    contentType: 'application/json',
  });
}

async function pendingText(
  driver: Driver
): Promise<{ editor: TextEditorTab; path: string; tabId: string }> {
  const { page, electronApp, workspace } = driver;
  const path = join(workspace.dir, TEXT_FILE);
  const editor = await openText(page);
  const tabId = await activeTab(page);
  await installGate(electronApp, { root: workspace.dir, suffix: TEXT_FILE, operation: 'open' });
  await editor.setContent(A);
  await editor.saveWithKeyboard();
  await waitForWrite(electronApp, 0);
  await editor.setContent(B);
  await editor.expectModified();
  expect(readFileSync(path, 'utf8')).toBe(ORIGINAL);
  return { editor, path, tabId };
}

const textSaveFailed = (page: Page) =>
  page.locator('[data-toast-definition="text-viewer-tab-save-failed"]');

async function textClose(driver: Driver, recovery: boolean): Promise<void> {
  const { page, electronApp, capture } = driver;
  const { path, tabId } = await pendingText(driver);
  try {
    if (recovery) {
      await expect.poll(() => retainedDraft(driver, path)).toMatchObject({ content: B });
    }
    await requestClose(page);
    await expect(closeDialog(page)).toBeVisible();
    await closeDialog(page).getByRole('button', { name: 'Save', exact: true }).click();
    await releaseWrite(electronApp, 0);
    await expect.poll(() => readFileSync(path, 'utf8')).toBe(A);
    await waitForWrite(electronApp, 1);
    await expect(page.getByTestId(`tab-${tabId}`)).toBeVisible();
    if (!recovery) {
      await capture(page, 'text-close', 'A has reached disk after requesting close with newer B');
      const held = await gateState(electronApp);
      await observe(driver, 'text-close', {
        stage: 'after-A-before-B',
        disk: readFileSync(path, 'utf8'),
        nativeWrites: held,
        tabPresent: (await page.getByTestId(`tab-${tabId}`).count()) > 0,
      });
      expect(held.calls).toHaveLength(2);
      expect(held.pending).toEqual([1]);
      await releaseWrite(electronApp, 1);
      await expect.poll(() => readFileSync(path, 'utf8')).toBe(B);
      await expect(page.getByTestId(`tab-${tabId}`)).toHaveCount(0);
      const settled = await gateState(electronApp);
      await observe(driver, 'text-close', {
        stage: 'after-close-completion',
        disk: readFileSync(path, 'utf8'),
        tabCount: await page.getByTestId(`tab-${tabId}`).count(),
        nativeWrites: settled,
        recoveryRecord: await retainedDraft(driver, path),
      });
      expect(settled.calls).toHaveLength(2);
      expect(settled.pending).toEqual([]);
      expect(basename(settled.calls[1].target)).toContain(`.${TEXT_FILE}.dnaforge-tmp-`);
      await expect.poll(() => retainedDraft(driver, path)).toBeNull();
      expect(settled.calls.every((call) => call.finished)).toBe(true);
      await expect(textSaveFailed(page)).toHaveCount(0);
      return;
    }
    await page.reload();
    await expect(page.getByTestId('files-button')).toBeVisible({ timeout: 30_000 });
    if (!(await page.getByTestId('text-viewer-tab').isVisible()))
      await fileTreeItemByName(page, TEXT_FILE).dblclick();
    const offer = page.getByText(
      `${TEXT_FILE} has unsaved changes from a window that closed unexpectedly`
    );
    const reopened = new TextEditorTab(page);
    await expect.poll(() => reopened.getContent(), { timeout: 15_000 }).toBe(B);
    await reopened.expectModified();
    await expect(offer).toHaveCount(0);
    await capture(
      page,
      'text-recovery',
      'Fresh renderer session after A persisted while B was intended'
    );
    await observe(driver, 'text-recovery', {
      disk: readFileSync(path, 'utf8'),
      draft: await retainedDraft(driver, path),
      offered: await offer.count(),
      nativeWrites: await gateState(electronApp),
    });
    expect(readFileSync(path, 'utf8')).toBe(A);
    await releaseWrite(electronApp, 1);
    await expect.poll(() => readFileSync(path, 'utf8')).toBe(B);
    await expect.poll(() => reopened.getContent()).toBe(B);
  } finally {
    await restoreGate(electronApp);
  }
}

async function retainedDraft(driver: Driver, path: string): Promise<{ content: unknown } | null> {
  const userData = await driver.electronApp.evaluate(({ app }) => app.getPath('userData'));
  const file = join(
    userData,
    'file-document-drafts',
    `${createHash('sha256').update(realpathSync(path)).digest('hex')}.json`
  );
  if (!existsSync(file)) return null;
  const record = JSON.parse(readFileSync(file, 'utf8')) as { dirty?: unknown; content?: unknown };
  return record.dirty === true ? { content: record.content } : null;
}

async function textFailure(driver: Driver, change: TextSaveCloseChange): Promise<void> {
  const { page, electronApp, capture } = driver;
  const { editor, path } = await pendingText(driver);
  const mode = statSync(path).mode;
  try {
    await releaseWrite(electronApp, 0);
    await expect.poll(() => readFileSync(path, 'utf8')).toBe(A);
    await waitForWrite(electronApp, 1);
    await expect(
      editor.container.getByRole('button', { name: 'Saving...', exact: true })
    ).toBeDisabled();
    chmodSync(path, 0o400);
    await releaseWrite(electronApp, 1);
    await expect(page.getByTestId('text-editor')).toBeVisible();
    await expect(
      page
        .getByTestId('toast-error')
        .and(textSaveFailed(page))
        .filter({ hasText: userMessage('failure.failed-to-save-file') })
    ).toBeVisible();
    expect(await editor.getContent()).toBe(B);
    expect((await gateState(electronApp)).calls).toHaveLength(2);
    expect(readFileSync(path, 'utf8')).toBe(A);
    await capture(page, change, 'The follow-up B save failed on a read-only native file');
    await observe(driver, change, {
      disk: readFileSync(path, 'utf8'),
      draft: await retainedDraft(driver, path),
      nativeWrites: await gateState(electronApp),
    });
  } finally {
    chmodSync(path, mode);
    await restoreGate(electronApp);
  }
}

async function textReopen(driver: Driver): Promise<void> {
  const { page, electronApp, capture } = driver;
  const { path } = await pendingText(driver);
  try {
    await requestClose(page);
    await closeDialog(page).getByRole('button', { name: "Don't Save", exact: true }).click();
    await expect(page.getByTestId('text-viewer-tab')).toHaveCount(0);
    await fileTreeItemByName(page, TEXT_FILE).dblclick();
    await expect(page.getByText('Loading file...')).toBeVisible();
    expect(readFileSync(path, 'utf8')).toBe(ORIGINAL);
    await capture(page, 'text-reopen', 'Reopened text tab while its retired A write is held');
    await observe(driver, 'text-reopen', {
      disk: readFileSync(path, 'utf8'),
      nativeWrites: await gateState(electronApp),
    });
    await releaseWrite(electronApp, 0);
    await expect.poll(() => readFileSync(path, 'utf8')).toBe(A);
    await expect.poll(() => new TextEditorTab(page).getContent()).toBe(A);
  } finally {
    await restoreGate(electronApp);
  }
}

async function captureClose(driver: Driver, change: TextSaveCloseChange): Promise<void> {
  await requestClose(driver.page);
  await expect(closeDialog(driver.page)).toBeVisible();
  await driver.capture(driver.page, change, 'Unsaved editor close confirmation');
  await observe(driver, change, { dialog: await closeDialog(driver.page).innerText() });
}

async function tableClose(driver: Driver): Promise<void> {
  const { page, workspace } = driver;
  await fileTreeItemByName(page, 'P11 samples.csv').dblclick();
  await expect(page.getByTestId('table-grid')).toBeVisible();
  await page.getByTestId('table-column-label-0').dblclick();
  await page.getByTestId('table-column-label-input-0').fill('sample_id');
  await page.getByTestId('table-column-label-input-0').press('Enter');
  await captureClose(driver, 'table-close');
  await closeDialog(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('table-grid')).toHaveCount(0);
  expect(readFileSync(join(workspace.dir, 'P11 samples.csv'), 'utf8')).toContain('sample_id');
}

async function notebookClose(driver: Driver): Promise<void> {
  const { page, electronApp, workspace } = driver;
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'Notebook Entry', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Notebook Entry actions' })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  const name = page.locator('[data-testid="file-tree-item"] input');
  await expect(name).toHaveValue('Untitled');
  await name.fill('P11 notebook');
  await name.press('Enter');
  const editor = page.locator('.ProseMirror[contenteditable="true"]');
  await expect(editor).toBeVisible();
  await installGate(electronApp, { root: workspace.dir, suffix: '.md', operation: 'rename' });
  try {
    await editor.fill('P11 notebook revision B.');
    await page.keyboard.press('ControlOrMeta+s');
    await waitForWrite(electronApp, 0);
    await captureClose(driver, 'notebook-close');
    await closeDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await releaseWrite(electronApp, 0);
    await expect.poll(async () => (await gateState(electronApp)).calls[0]?.finished).toBe(true);
  } finally {
    await restoreGate(electronApp);
  }
}

async function creationClose(driver: Driver, kind: 'primer' | 'protein'): Promise<void> {
  const { page, workspace } = driver;
  const label = kind === 'primer' ? 'DNA oligos' : 'Proteins';
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: label, exact: true }).click();
  await page
    .getByRole('menu', { name: `${label} actions` })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  if (kind === 'primer') {
    const form = page.getByTestId('primer-creation-form');
    await expect(form).toBeVisible();
    await form.getByTestId('primer-tm-model-inline').click();
    await page.getByTestId('primer-tm-model-inline-option-local').click();
    await form.getByTestId('primer-name-input').fill('P11 primer');
    await page.getByTestId('primer-sequence-input').fill('ACGTTGCAAGTCCTGATCGA');
  } else {
    await page.getByTestId('protein-draft-name').fill('P11 protein');
    await page.getByTestId('protein-draft-sequence').fill('MPEPTIDE');
  }
  await captureClose(driver, `${kind}-close`);
  await closeDialog(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(closeDialog(page)).toHaveCount(0);
  await expect(
    page.getByTestId(kind === 'primer' ? 'primer-creation-form' : 'protein-creation-tab')
  ).toHaveCount(0);
}

async function assemblyClose(driver: Driver): Promise<void> {
  const { page, workspace } = driver;
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'Assembly', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Assembly actions', exact: true })
    .getByRole('menuitem', { name: 'Blank assembly', exact: true })
    .click();
  await page.getByTestId('design-rename-button').click();
  await page.getByTestId('design-name-input').fill('P11 assembly');
  await page.getByTestId('design-name-input').press('Enter');
  const tabId = await activeTab(page);
  const designId = await page.evaluate(() => window.__test?.getDesignStore().activeDesignId);
  if (!designId) throw new Error('P11 assembly draft has no design identity');
  await captureClose(driver, 'assembly-close');
  await closeDialog(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(closeDialog(page)).toHaveCount(0);
  await expect(page.getByTestId(`tab-${tabId}`)).toHaveCount(0);
  const publishedPaths = () =>
    page.evaluate(async (id) => {
      const files = await window.electronAPI.db.select<Array<{ path: string }>>(
        "SELECT path FROM catalog_entity_files WHERE entity_id = ? AND status = 'current'",
        [id]
      );
      return files.map((file) => file.path);
    }, designId);
  await expect.poll(publishedPaths).toHaveLength(1);
  const [artifactPath] = await publishedPaths();
  expect(artifactPath.startsWith(`${workspace.dir}/`)).toBe(true);
  await expect
    .poll(() => (existsSync(artifactPath) ? JSON.parse(readFileSync(artifactPath, 'utf8')) : null))
    .toMatchObject({
      schema: 'waypoint.design.v1',
      id: designId,
      name: 'P11 assembly',
      design: { id: designId, name: 'P11 assembly' },
    });
  await observe(driver, 'assembly-close', { artifactPath, designId, closedTabId: tabId });
}

async function embeddedAssemblyClose(driver: Driver): Promise<void> {
  const { page, electronApp } = driver;
  await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
  const originalDesignId = await page.evaluate(async () => {
    await window.__scenarios.applyDevScenarioPreset(
      'real-assembly-gibson-pcr-pcr-spacer-finalization'
    );
    return window.__test?.getDesignStore().activeDesignId;
  });
  if (!originalDesignId) throw new Error('P11 finalization fixture has no design identity');
  const scenarioRoot = (await mountedScenarioFolder(page, 'real-fixtures')).path;
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', scenarioRoot, ...args], { encoding: 'utf8' }).trim();
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test?.hasPendingDesignArtifactMirror(id), originalDesignId)
    )
    .toBe(false);
  await expect.poll(() => git('status', '--porcelain')).toBe('');
  const initialCommit = git('rev-parse', 'HEAD');
  await expect(page.getByTestId('finalize-accepted-assembly')).toBeEnabled({ timeout: 30_000 });
  await page.getByTestId('finalize-accepted-assembly').click();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => git('rev-list', '--count', `${initialCommit}..HEAD`)).toBe('1');
  await expect.poll(() => git('status', '--porcelain')).toBe('');
  const finalizedDocument = await page.evaluate(() => {
    const canvas = window.__test?.getCanvasStore();
    const panel = canvas?.panels[canvas.focusedPanelId];
    const tab = panel?.tabs.find((candidate) => candidate.id === panel.activeTabId);
    if (tab?.sequenceDocument?.kind !== 'managed-sequence')
      throw new Error('P11 finalization did not open its managed package');
    return { tabId: tab.id, ref: tab.sequenceDocument };
  });
  const metaPath = sequencePackagePaths(finalizedDocument.ref.packageRoot).metaPath;
  const finalizedMetaBytes = readFileSync(metaPath);
  const finalizedPackage = parseSequencePackageDocument(finalizedMetaBytes.toString('utf8'));
  const acceptedVersionId = finalizedPackage.assembly?.accepted?.acceptedAssemblyVersionId;
  if (typeof acceptedVersionId !== 'string')
    throw new Error('P11 finalized package has no accepted assembly version');
  expect(finalizedPackage.id).toBe(finalizedDocument.ref.packageId);
  const { productPath } = sequencePackagePaths(finalizedDocument.ref.packageRoot, {
    productFile: finalizedPackage.product.file,
  });
  const finalizedProductBytes = readFileSync(productPath);
  const catalogBindings = () =>
    page.evaluate(
      (root) =>
        window.electronAPI.db.select<
          Array<{
            entity_id: string;
            path: string;
            status: string;
            file_kind: string;
            object_uuid: string | null;
          }>
        >(
          'SELECT entity_id, path, status, file_kind, object_uuid FROM catalog_entity_files WHERE path = ? ORDER BY entity_id',
          [root]
        ),
      finalizedDocument.ref.packageRoot
    );
  const bindingsBeforeReload = await catalogBindings();
  await requestClose(page);
  await expect(page.getByTestId(`tab-${finalizedDocument.tabId}`)).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible({ timeout: 30_000 });
  await observe(driver, 'embedded-assembly-close', {
    stage: 'after-renderer-reload',
    scenarioRoot,
    bindingsBeforeReload,
    state: await page.evaluate(() => ({
      mountFolderInPlace: typeof window.__test?.mountFolderInPlace,
      openFileAndGetDocument: typeof window.__test?.openFileAndGetDocument,
      roots: window.__workspaceStore.getState().folders.map((folder) => folder.path),
    })),
  });
  await page.waitForFunction(
    () =>
      typeof window.__test?.mountFolderInPlace === 'function' &&
      typeof window.__test?.openFileAndGetDocument === 'function'
  );
  await page.evaluate(async (root) => {
    const bridge = window.__test;
    if (!bridge) throw new Error('P11 test bridge is unavailable after reload');
    await bridge.mountFolderInPlace(root);
  }, scenarioRoot);
  await observe(driver, 'embedded-assembly-close', {
    stage: 'after-project-remount',
    scenarioRoot,
    roots: await page.evaluate(() =>
      window.__workspaceStore.getState().folders.map((folder) => folder.path)
    ),
    bindings: await catalogBindings(),
  });
  await page.waitForFunction(
    (root) => window.__workspaceStore.getState().folders.some((folder) => folder.path === root),
    scenarioRoot
  );
  await expect
    .poll(async () => (await catalogBindings()).filter((binding) => binding.status === 'current'))
    .toEqual([
      expect.objectContaining({
        entity_id: finalizedPackage.id,
        path: finalizedDocument.ref.packageRoot,
        status: 'current',
        file_kind: 'waypoint-sequence',
      }),
    ]);
  const bindingsAfterMount = await catalogBindings();
  const reopened = await openSequenceDocument(page, productPath);
  expect(reopened.documentId).toBe(finalizedPackage.id);
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  expect(await catalogBindings()).toEqual(bindingsAfterMount);
  expect(readFileSync(metaPath)).toEqual(finalizedMetaBytes);
  expect(readFileSync(productPath)).toEqual(finalizedProductBytes);
  await observe(driver, 'embedded-assembly-close', {
    stage: 'cold-file-entry',
    packageId: finalizedPackage.id,
    packageRoot: finalizedDocument.ref.packageRoot,
    acceptedVersionId,
    productPath,
    bindingsBeforeReload,
    bindingsAfterMount,
  });
  await page.getByTestId('toolbar-metadata').click();
  const assemblyHistory = page.getByTestId('sequence-assembly-history');
  await expect(assemblyHistory).toBeVisible();
  await assemblyHistory.getByTestId('metadata-edit-assembly').click();
  try {
    await expect(page.getByTestId('assembly-return-to-sequence')).toBeVisible();
  } catch (error) {
    await observe(driver, 'embedded-assembly-close', {
      stage: 'open-package-working-copy',
      visibleText: await page.locator('body').innerText(),
      state: await page.evaluate(() => {
        const bridge = window.__test;
        if (!bridge) throw new Error('P11 test bridge is unavailable');
        const canvas = bridge.getCanvasStore();
        const panel = canvas.panels[canvas.focusedPanelId];
        const tab = panel.tabs.find((candidate) => candidate.id === panel.activeTabId);
        return { tab, sequenceDirty: tab ? bridge.getSequenceStore().isDirty(tab.entityId) : null };
      }),
    });
    await driver.testInfo.attach('p11-embedded-assembly-entry-failure', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    throw error;
  }
  const packageRoot = await page.evaluate(() => {
    const bridge = window.__test;
    if (!bridge) throw new Error('P11 test bridge is unavailable');
    const state = bridge.getCanvasStore();
    const panel = state.panels[state.focusedPanelId];
    const tab = panel.tabs.find((tab) => tab.id === panel.activeTabId);
    if (tab?.sequenceDocument?.kind !== 'managed-sequence' || !tab.assemblyEditDesignId)
      throw new Error('P11 package working copy was not opened by the product');
    return tab.sequenceDocument.packageRoot;
  });
  expect(packageRoot).toBe(finalizedDocument.ref.packageRoot);
  const workingCopy = await page.evaluate(() => {
    const bridge = window.__test;
    if (!bridge) throw new Error('P11 test bridge is unavailable');
    const canvas = bridge.getCanvasStore();
    const panel = canvas.panels[canvas.focusedPanelId];
    const tab = panel.tabs.find((candidate) => candidate.id === panel.activeTabId);
    if (!tab?.assemblyEditDesignId) throw new Error('P11 embedded assembly is unavailable');
    const design = bridge.getDesignStore().designs[tab.assemblyEditDesignId];
    return {
      tabId: tab.id,
      documentId: tab.entityId,
      designId: tab.assemblyEditDesignId,
      constructId: design?.constructId,
      parentAcceptedAssemblyVersionId: design?.parentAcceptedAssemblyVersionId,
    };
  });
  expect(workingCopy).toMatchObject({
    documentId: finalizedPackage.id,
    constructId: finalizedPackage.id,
    parentAcceptedAssemblyVersionId: acceptedVersionId,
  });
  const workingCopyMetaBytes = readFileSync(metaPath);
  expect(parseSequencePackageDocument(workingCopyMetaBytes.toString('utf8'))).toMatchObject({
    id: finalizedPackage.id,
    product: finalizedPackage.product,
    assembly: finalizedPackage.assembly,
  });
  await installGate(electronApp, {
    root: packageRoot,
    suffix: 'assembly-working-copy.wpdesign.json',
    operation: 'rename',
  });
  const observeWorkingCopy = async (stage: string, path: string): Promise<void> => {
    await observe(driver, 'embedded-assembly-close', {
      stage,
      workingCopyBytes: existsSync(path) ? readFileSync(path, 'utf8') : null,
      markerUnchanged: existsSync(metaPath) && readFileSync(metaPath).equals(workingCopyMetaBytes),
      productUnchanged:
        existsSync(productPath) && readFileSync(productPath).equals(finalizedProductBytes),
      nativeWrites: await gateSnapshot(electronApp),
      owner: await page.evaluate(({ tabId, designId }) => {
        const bridge = window.__test;
        if (!bridge) throw new Error('P11 test bridge is unavailable');
        const tab = Object.values(bridge.getCanvasStore().panels)
          .flatMap((panel) => panel.tabs)
          .find((candidate) => candidate.id === tabId);
        return {
          tab: tab
            ? {
                id: tab.id,
                entityId: tab.entityId,
                assemblyEditDesignId: tab.assemblyEditDesignId,
                isDirty: tab.isDirty,
              }
            : null,
          designName: bridge.getDesignStore().designs[designId]?.name,
          mirrorPending: bridge.hasPendingDesignArtifactMirror(designId),
        };
      }, workingCopy),
    });
  };
  try {
    await page.getByTestId('design-rename-button').click();
    await page.getByTestId('design-name-input').fill('P11 unfinished assembly');
    await page.getByTestId('design-name-input').press('Enter');
    await waitForWrite(electronApp, 0);
    const workingCopyPath = (await gateState(electronApp)).calls[0].target;
    await captureClose(driver, 'embedded-assembly-close');
    await expect(
      closeDialog(page).getByRole('button', { name: "Don't Save", exact: true })
    ).toHaveCount(0);
    try {
      await closeDialog(page).getByRole('button', { name: 'Save', exact: true }).click();
      await expect(closeDialog(page)).toHaveCount(0);
      await expect(page.getByTestId('assembly-return-to-sequence')).toBeVisible();
      const held = await gateState(electronApp);
      expect(held.pending).toContain(0);
      expect(held.calls[0].finished).toBe(false);
      expect(held.calls).toHaveLength(1);
      expect(
        await page.evaluate(
          (id) => window.__test?.hasPendingDesignArtifactMirror(id),
          workingCopy.designId
        )
      ).toBe(true);
      await observe(driver, 'embedded-assembly-close', {
        stage: 'before-release',
        nativeWrites: held,
      });
      await observeWorkingCopy('pending-save', workingCopyPath);
      await restoreGate(electronApp);
      await expect(page.getByTestId('assembly-return-to-sequence')).toHaveCount(0);
      expect(JSON.parse(readFileSync(workingCopyPath, 'utf8'))).toMatchObject({
        design: {
          constructId: finalizedPackage.id,
          parentAcceptedAssemblyVersionId: acceptedVersionId,
          name: 'P11 unfinished assembly',
        },
      });
      expect(readFileSync(metaPath)).toEqual(workingCopyMetaBytes);
      expect(readFileSync(productPath)).toEqual(finalizedProductBytes);
      await expect
        .poll(() =>
          page.evaluate(
            (id) => window.__test?.hasPendingDesignArtifactMirror(id),
            workingCopy.designId
          )
        )
        .toBe(false);
      await expect(
        page.locator('[data-toast-definition="assembly-working-copy-save-failed"]')
      ).toHaveCount(0);
      await observeWorkingCopy('saved', workingCopyPath);
    } catch (error) {
      await observeWorkingCopy('save-failed', workingCopyPath);
      await observe(driver, 'embedded-assembly-close', {
        stage: 'save-failed-ui',
        visibleText: await page.locator('body').innerText(),
      });
      await driver.testInfo.attach('p11-embedded-assembly-save-failure', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      throw error;
    }
  } finally {
    await restoreGate(electronApp);
  }
}

async function sequenceClose(driver: Driver): Promise<void> {
  const { page, workspace } = driver;
  const { documentId } = await openSequenceDocument(page, workspace.gbFile);
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await page.getByTestId('sequence-edit-button').click();
  await page.getByTestId('sequence-renderer-visibility-sequence').click();
  const canvas = page
    .getByTestId('sequence-viewer-container')
    .getByTestId('sequence-canvas-main')
    .first();
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute('data-render-status', 'ready');
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.evaluate((id) => {
    const bridge = window.__test;
    if (!bridge) throw new Error('P11 test bridge is unavailable');
    bridge.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
  }, documentId);
  await page.keyboard.type('T');
  await expect
    .poll(() => page.evaluate((id) => window.__test?.getSequenceStore().isDirty(id), documentId))
    .toBe(true);
  const before = parseGenBankFull(readFileSync(workspace.gbFile, 'utf8')).sequence;
  await requestClose(page);
  await expect(closeDialog(page)).toBeVisible();
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute('data-render-status', 'ready');
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
  await driver.capture(page, 'sequence-close', 'Unsaved editor close confirmation');
  await observe(driver, 'sequence-close', { dialog: await closeDialog(page).innerText() });
  await closeDialog(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByTestId('sequence-loaded')).toHaveCount(0);
  expect(parseGenBankFull(readFileSync(workspace.gbFile, 'utf8')).sequence).toHaveLength(
    before.length + 1
  );
}

async function trackClose(driver: Driver): Promise<void> {
  const { page, electronApp, workspace, capture } = driver;
  const reference = createSequenceOnlyNcbiDatasetsReferenceFixture(workspace.dir);
  await installOpenDialogQueue(electronApp, [[reference.zipPath]]);
  try {
    await page.getByTestId('reference-picker-open').click();
    await page.getByTestId('reference-import-custom').click();
    await page.getByTestId('reference-import-browse').click();
    await expect(page.getByTestId('indexed-genome-tab')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByRole('button', { name: 'Save view', exact: true })).toBeVisible();
    await requestClose(page);
    await expect(closeDialog(page)).toBeVisible();
    await closeDialog(page).getByRole('button', { name: 'Save', exact: true }).click();
    const naming = page.getByTestId('track-view-save-dialog');
    await expect(naming).toBeVisible();
    await naming.getByRole('textbox', { name: 'Track view name' }).fill('P11 Track view');
    await capture(page, 'track-close', 'Save and Close requests the first Track view name');
    await naming.getByRole('button', { name: 'Save Track view', exact: true }).click();
    await expect(naming).toHaveCount(0);
    const views = await page.evaluate(() => window.electronAPI.trackViews.list());
    expect(views.errors).toEqual([]);
    expect(views.views.some((view) => view.document.name === 'P11 Track view')).toBe(true);
    await observe(driver, 'track-close', {
      savedNames: views.views.map((view) => view.document.name),
    });
  } finally {
    await restoreOpenDialog(electronApp);
  }
}

export async function captureTextSaveCloseChange(
  driver: Driver,
  change: TextSaveCloseChange
): Promise<void> {
  await prepareView(driver.page, change === 'text-error-dark' ? 'dark' : 'light');
  try {
    switch (change) {
      case 'text-close':
        return await textClose(driver, false);
      case 'text-recovery':
        return await textClose(driver, true);
      case 'text-error-light':
      case 'text-error-dark':
        return await textFailure(driver, change);
      case 'text-reopen':
        return await textReopen(driver);
      case 'table-close':
        return await tableClose(driver);
      case 'notebook-close':
        return await notebookClose(driver);
      case 'track-close':
        return await trackClose(driver);
      case 'assembly-close':
        return await assemblyClose(driver);
      case 'embedded-assembly-close':
        return await embeddedAssemblyClose(driver);
      case 'primer-close':
        return await creationClose(driver, 'primer');
      case 'protein-close':
        return await creationClose(driver, 'protein');
      case 'sequence-close':
        return await sequenceClose(driver);
    }
  } finally {
    await restoreGate(driver.electronApp);
  }
}
