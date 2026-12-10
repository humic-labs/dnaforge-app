// @electron-lane linux
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { SEQUENCE_PACKAGE_FORMAT_VERSION } from '../../apps/desktop/src/db/sequence-package-contract';
import { BUILTIN_SEQUENCE_SCHEMA_SNAPSHOT } from '../../apps/desktop/src/shared/sequence-entity-schema';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { test, expect } from './electron-fixtures';

const PUBLIC_GENBANK_FIXTURE = join(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb');
const SNAPGENE_FIXTURE = join(__dirname, '../../test-fixtures/sequences/snapgene/sample-f.dna');

interface QuickLookReceiptSnapshot {
  sourcePath: string;
  sourceFileName: string;
  familyId: 'genbank' | 'snapgene';
  contentHash: string;
  packageRoot: string;
  productPath: string;
  records: Array<{
    recordId: string;
    ordinal: number;
    displayName: string;
    sequenceLength: number;
    circular: boolean;
    productPath: string;
  }>;
}

interface TabSnapshot {
  id: string;
  entityId: string;
  label: string;
  readOnly: boolean;
  isDirty: boolean;
  quickLookSource: QuickLookReceiptSnapshot | null;
  sequenceDocument: ManagedSequenceDocumentSnapshot | null;
}

interface ManagedSequenceDocumentSnapshot {
  kind: 'managed-sequence';
  packageId: string;
  packageRoot: string;
}

interface CanvasSnapshot {
  panels: Record<
    string,
    {
      tabs: Array<{
        id: string;
        entityId: string;
        label: string;
        readOnly?: boolean;
        isDirty?: boolean;
        quickLookSource?: QuickLookReceiptSnapshot;
        sequenceDocument?: ManagedSequenceDocumentSnapshot;
      }>;
    }
  >;
}

function hashFile(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseJsonRecord(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isRecord(parsed)) throw new Error(`Expected a JSON object at ${path}`);
  return parsed;
}

function downgradeQuickLookPackageToV4(packageRoot: string): void {
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const manifestPath = join(packageRoot, '..', '..', '..', 'quick-look.json');
  const marker = parseJsonRecord(markerPath);
  marker.formatVersion = 4;
  delete marker.entity;
  const v4Marker = JSON.stringify(marker, null, 2);
  writeFileSync(markerPath, v4Marker, 'utf8');

  const manifest = parseJsonRecord(manifestPath);
  if (!Array.isArray(manifest.records)) {
    throw new Error('Quick Look integrity manifest omitted its record list.');
  }
  const firstRecord = manifest.records[0];
  if (!isRecord(firstRecord) || !Array.isArray(firstRecord.files)) {
    throw new Error('Quick Look integrity manifest omitted its first package file list.');
  }
  const markerFile = firstRecord.files.find(
    (file) => isRecord(file) && file.relativePath === '.forge/plasmid.json'
  );
  if (!isRecord(markerFile)) {
    throw new Error('Quick Look integrity manifest omitted package metadata.');
  }
  markerFile.sha256 = createHash('sha256').update(v4Marker).digest('hex');
  writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
}

function sequencePackageProducts(root: string): string[] {
  const products: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name === '.forge') {
        const markerPath = join(path, 'plasmid.json');
        if (!existsSync(markerPath)) continue;
        const marker = JSON.parse(readFileSync(markerPath, 'utf8')) as {
          product?: { file?: string };
        };
        if (marker.product?.file) products.push(join(directory, marker.product.file));
        continue;
      }
      visit(path);
    }
  };
  visit(root);
  return products.sort();
}

async function quickLookTabForSource(page: Page, sourcePath: string): Promise<TabSnapshot | null> {
  return page.evaluate((externalPath) => {
    const canvas = (
      window as unknown as {
        __test?: { getCanvasStore?: () => CanvasSnapshot };
      }
    ).__test?.getCanvasStore?.();
    if (!canvas) return null;
    for (const panel of Object.values(canvas.panels)) {
      const tab = panel.tabs.find(
        (candidate) => candidate.quickLookSource?.sourcePath === externalPath
      );
      if (tab) {
        return {
          id: tab.id,
          entityId: tab.entityId,
          label: tab.label,
          readOnly: tab.readOnly === true,
          isDirty: tab.isDirty === true,
          quickLookSource: tab.quickLookSource ?? null,
          sequenceDocument: tab.sequenceDocument ?? null,
        };
      }
    }
    return null;
  }, sourcePath);
}

async function tabById(page: Page, tabId: string): Promise<TabSnapshot | null> {
  return page.evaluate((id) => {
    const canvas = (
      window as unknown as {
        __test?: { getCanvasStore?: () => CanvasSnapshot };
      }
    ).__test?.getCanvasStore?.();
    if (!canvas) return null;
    for (const panel of Object.values(canvas.panels)) {
      const tab = panel.tabs.find((candidate) => candidate.id === id);
      if (tab) {
        return {
          id: tab.id,
          entityId: tab.entityId,
          label: tab.label,
          readOnly: tab.readOnly === true,
          isDirty: tab.isDirty === true,
          quickLookSource: tab.quickLookSource ?? null,
          sequenceDocument: tab.sequenceDocument ?? null,
        };
      }
    }
    return null;
  }, tabId);
}

async function workspaceRoots(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __test?: { getWorkspaceRootPaths?: () => string[] };
        }
      ).__test?.getWorkspaceRootPaths?.() ?? []
  );
}

async function triggerUnclaimedDrop(page: Page, path: string): Promise<void> {
  await page.waitForFunction(
    () =>
      typeof (
        window as unknown as {
          __test?: { triggerUnclaimedFileDrop?: unknown };
        }
      ).__test?.triggerUnclaimedFileDrop === 'function',
    null,
    { timeout: 30_000 }
  );
  await page.evaluate(async (sourcePath) => {
    await (
      window as unknown as {
        __test: { triggerUnclaimedFileDrop: (paths: string[]) => Promise<void> };
      }
    ).__test.triggerUnclaimedFileDrop([sourcePath]);
  }, path);
}

function quickLookPreviewRow(page: Page) {
  return page.getByRole('group', { name: 'Read-only preview · Not imported' });
}

type OpenRevealProbe = { __handledOpenReveals?: number };

async function countHandledOpenReveals(page: Page): Promise<void> {
  await page.evaluate(() => {
    const probe = window as unknown as OpenRevealProbe;
    probe.__handledOpenReveals = 0;
    window.addEventListener('dnaforge:reveal-open-document', () => {
      probe.__handledOpenReveals = (probe.__handledOpenReveals ?? 0) + 1;
    });
  });
}

async function handledOpenReveals(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as OpenRevealProbe).__handledOpenReveals ?? 0);
}

async function assertSequenceCanvasPainted(page: Page): Promise<void> {
  await assertCanvasHasContentEventually(page, 'sequence-viewer-container', {
    canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
  });
}

async function assertSequenceEditingUnavailable(page: Page): Promise<void> {
  await expect(page.getByTestId('sequence-edit-button')).toHaveCount(0);
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await canvas.click({ position: { x: 200, y: 50 }, button: 'right', force: true });
  await expect(page.getByText('Edit Sequence', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
}

async function editAndSaveSequence(page: Page, bases: string): Promise<void> {
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible({ timeout: 5_000 });
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.keyboard.type(bases);
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0, { timeout: 10_000 });
}

test('cold file-open launch opens a persistent read-only package without a workspace, then promotes the same tab', async ({
  coldFileOpenElectronApp,
  workspace,
}) => {
  const sourceBytes = readFileSync(workspace.gbFile);
  const sourceHash = hashFile(workspace.gbFile);
  const page = await coldFileOpenElectronApp.firstWindow();
  await page.waitForLoadState('domcontentloaded');

  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 30_000 });
  await expect(quickLookPreviewRow(page)).toContainText('Preview');
  await expect(page.getByTestId('sequence-info-path')).toHaveText(basename(workspace.gbFile));
  await expect(page.getByTestId('quick-look-import-button')).toHaveText('Import to Edit');
  await assertSequenceCanvasPainted(page);
  await expect
    .poll(() => quickLookTabForSource(page, workspace.gbFile), { timeout: 30_000 })
    .not.toBeNull();

  const quickLook = await quickLookTabForSource(page, workspace.gbFile);
  expect(quickLook).not.toBeNull();
  if (!quickLook?.quickLookSource)
    throw new Error('Quick Look receipt was not attached to the tab.');
  const receipt = quickLook.quickLookSource;
  const userDataRoot = await coldFileOpenElectronApp.evaluate(({ app }) => app.getPath('userData'));

  expect(quickLook.readOnly).toBe(true);
  expect(receipt.familyId).toBe('genbank');
  expect(receipt.contentHash).toBe(sourceHash);
  expect(receipt.packageRoot.startsWith(join(userDataRoot, 'quick-look-packages'))).toBe(true);
  expect(readFileSync(receipt.productPath)).toEqual(sourceBytes);
  expect(existsSync(join(receipt.packageRoot, '.forge', 'plasmid.json'))).toBe(true);
  expect(hashFile(workspace.gbFile)).toBe(sourceHash);
  expect((await workspaceRoots(page)).some((root) => root.includes('/managed-workspaces/'))).toBe(
    false
  );

  await countHandledOpenReveals(page);
  await coldFileOpenElectronApp.evaluate(({ app }, filePath) => {
    app.emit('open-file', { preventDefault() {} }, filePath);
    app.emit('open-file', { preventDefault() {} }, filePath);
  }, workspace.gbFile);
  await expect.poll(() => handledOpenReveals(page), { timeout: 30_000 }).toBe(2);
  await expect
    .poll(() => quickLookTabForSource(page, workspace.gbFile))
    .toMatchObject({
      id: quickLook.id,
      entityId: quickLook.sequenceDocument?.packageId,
    });

  await assertSequenceEditingUnavailable(page);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
  await expect
    .poll(() => quickLookTabForSource(page, workspace.gbFile))
    .toMatchObject({
      readOnly: true,
      isDirty: false,
    });
  expect(readFileSync(receipt.productPath)).toEqual(sourceBytes);
  expect(hashFile(workspace.gbFile)).toBe(sourceHash);

  const changedExternalBytes = Buffer.concat([sourceBytes, Buffer.from('\n')]);
  writeFileSync(workspace.gbFile, changedExternalBytes);
  expect(readFileSync(workspace.gbFile)).toEqual(changedExternalBytes);

  await page.getByTestId('quick-look-import-button').click();
  const dialog = page.getByTestId('quick-look-import-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('dest-new-workspace').click();
  await dialog.getByTestId('quick-look-import-confirm').click();
  await expect(quickLookPreviewRow(page)).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('toast-success').last()).toContainText(
    'Imported “pUC19.gb” to edit'
  );

  const promoted = await tabById(page, quickLook.id);
  expect(promoted).not.toBeNull();
  if (!promoted) throw new Error('Promoted tab disappeared.');
  expect(promoted.id).toBe(quickLook.id);
  expect(promoted.readOnly).toBe(false);
  expect(promoted.quickLookSource).toBeNull();
  expect(promoted.sequenceDocument?.kind).toBe('managed-sequence');
  if (!promoted.sequenceDocument) throw new Error('Promoted tab lost its managed package ref.');
  expect(promoted.entityId).toBe(promoted.sequenceDocument.packageId);
  expect(promoted.entityId).not.toBe(quickLook.entityId);
  expect(promoted.sequenceDocument.packageRoot).not.toBe(receipt.packageRoot);
  const promotedProducts = sequencePackageProducts(promoted.sequenceDocument.packageRoot);
  expect(promotedProducts).toHaveLength(1);
  expect(readFileSync(promotedProducts[0])).toEqual(sourceBytes);
  expect(existsSync(join(promoted.sequenceDocument.packageRoot, '.forge', 'plasmid.json'))).toBe(
    true
  );
  expect(
    (await workspaceRoots(page)).some((root) =>
      promoted.sequenceDocument?.packageRoot.startsWith(root)
    )
  ).toBe(true);
  expect(readFileSync(workspace.gbFile)).toEqual(changedExternalBytes);

  const promotedHashBeforeEdit = hashFile(promotedProducts[0]);
  await editAndSaveSequence(page, 'GGGGG');
  await expect
    .poll(() => hashFile(promotedProducts[0]), { timeout: 10_000 })
    .not.toBe(promotedHashBeforeEdit);
  expect(readFileSync(receipt.productPath)).toEqual(sourceBytes);
  expect(readFileSync(workspace.gbFile)).toEqual(changedExternalBytes);
});

test('multi-record GenBank Quick Look selects every record and imports the complete package set', async ({
  workspace,
  noWorkspaceElectronApp,
}) => {
  const publicRecord = readFileSync(PUBLIC_GENBANK_FIXTURE, 'utf8');
  const secondRecord = publicRecord.replace(
    /^LOCUS(\s+)\S+/mu,
    (_locus, spacing: string) => `LOCUS${spacing}sequence-second`
  );
  const sourcePath = join(workspace.dir, 'two-record-assembly.gbk');
  writeFileSync(sourcePath, `${publicRecord.trimEnd()}\n${secondRecord.trimEnd()}\n`);
  const sourceHash = hashFile(sourcePath);
  const page = await noWorkspaceElectronApp.firstWindow();
  await page.waitForLoadState('domcontentloaded');

  await noWorkspaceElectronApp.evaluate(({ app }, filePath) => {
    app.emit('open-file', { preventDefault() {} }, filePath);
  }, sourcePath);

  const selector = page.getByTestId('quick-look-record-selector');
  await expect(selector).toBeVisible({ timeout: 30_000 });
  await expect(selector.locator('option')).toHaveCount(2);
  await expect(page.getByTestId('sequence-info-path')).toHaveText('two-record-assembly.gbk');
  const initialTab = await quickLookTabForSource(page, sourcePath);
  expect(initialTab?.quickLookSource?.records).toHaveLength(2);
  if (!initialTab?.quickLookSource) throw new Error('Multi-record receipt was not attached.');
  const [first, second] = initialTab.quickLookSource.records;
  await expect(selector).toHaveValue(first.recordId);

  await selector.selectOption(second.recordId);
  await expect(selector).toHaveValue(second.recordId);
  await expect(selector.locator('option:checked')).toContainText('sequence-second');
  await expect(page.getByTestId('sequence-info-path')).toHaveText('two-record-assembly.gbk');
  const secondPackage = JSON.parse(
    readFileSync(join(dirname(second.productPath), '.forge', 'plasmid.json'), 'utf8')
  ) as { id: string };
  await expect
    .poll(() => tabById(page, initialTab.id))
    .toMatchObject({ id: initialTab.id, entityId: secondPackage.id, readOnly: true });
  await assertSequenceCanvasPainted(page);

  await page.getByTestId('quick-look-import-button').click();
  const dialog = page.getByTestId('quick-look-import-dialog');
  await expect(dialog).toContainText('2 editable sequence packages');
  await dialog.getByTestId('dest-new-workspace').click();
  await dialog.getByTestId('quick-look-import-confirm').click();
  await expect(page.getByTestId('toast-success').last()).toContainText(
    'Imported all 2 records from “two-record-assembly.gbk” to edit',
    { timeout: 30_000 }
  );

  const promoted = await tabById(page, initialTab.id);
  expect(promoted).toMatchObject({ id: initialTab.id, readOnly: false, quickLookSource: null });
  if (!promoted) throw new Error('Promoted multi-record tab disappeared.');
  if (!promoted.sequenceDocument) throw new Error('Promoted tab lost its managed package ref.');
  const selectedProducts = sequencePackageProducts(promoted.sequenceDocument.packageRoot);
  expect(selectedProducts).toHaveLength(1);
  expect(readFileSync(selectedProducts[0], 'utf8')).toContain('sequence-second');
  const promotedWorkspaceRoot = (await workspaceRoots(page)).find((root) =>
    promoted.sequenceDocument?.packageRoot.startsWith(root)
  );
  if (!promotedWorkspaceRoot) throw new Error('Promoted package set workspace was not mounted.');
  const products = sequencePackageProducts(promotedWorkspaceRoot);
  expect(products).toHaveLength(2);
  expect(products).toContain(selectedProducts[0]);
  const preservedOriginal = products
    .map((product) => join(dirname(product), 'contents', basename(sourcePath)))
    .find((candidate) => existsSync(candidate));
  expect(preservedOriginal).toBeDefined();
  if (!preservedOriginal) throw new Error('Complete original GenBank source was not retained.');
  expect(hashFile(preservedOriginal)).toBe(sourceHash);
  expect(hashFile(sourcePath)).toBe(sourceHash);
});

test('protected v4 Quick Look migrates across a cold relaunch without its source and still promotes', async ({
  electronApp,
  page,
  relaunchElectron,
}) => {
  const sourceRoot = mkdtempSync(join(homedir(), '.waypoint-test', 'associated-files-'));
  const sourcePath = join(sourceRoot, basename(PUBLIC_GENBANK_FIXTURE));
  writeFileSync(sourcePath, readFileSync(PUBLIC_GENBANK_FIXTURE));
  try {
    const sourceHash = hashFile(sourcePath);
    await electronApp.evaluate(({ app }, filePath) => {
      app.emit('open-file', { preventDefault() {} }, filePath);
    }, sourcePath);
    await expect(quickLookPreviewRow(page)).toContainText('Preview', { timeout: 30_000 });
    const originalTab = await quickLookTabForSource(page, sourcePath);
    expect(originalTab?.quickLookSource).not.toBeNull();
    if (!originalTab?.quickLookSource) throw new Error('Quick Look receipt was not persisted.');
    const originalProductPath = originalTab.quickLookSource.productPath;
    expect(existsSync(originalProductPath)).toBe(true);
    const originalProductBytes = readFileSync(originalProductPath);
    downgradeQuickLookPackageToV4(originalTab.quickLookSource.packageRoot);
    rmSync(sourcePath);

    const restartedPage = await relaunchElectron();
    await expect(quickLookPreviewRow(restartedPage)).toContainText('Preview', { timeout: 30_000 });
    await expect(restartedPage.getByTestId('sequence-info-path')).toHaveText(basename(sourcePath));
    await assertSequenceCanvasPainted(restartedPage);
    const restoredTab = await quickLookTabForSource(restartedPage, sourcePath);
    expect(restoredTab).toMatchObject({
      id: originalTab.id,
      entityId: originalTab.sequenceDocument?.packageId,
      readOnly: true,
      isDirty: false,
    });
    expect(restoredTab?.quickLookSource?.contentHash).toBe(sourceHash);
    expect(existsSync(sourcePath)).toBe(false);
    const migratedMarker = parseJsonRecord(
      join(originalTab.quickLookSource.packageRoot, '.forge', 'plasmid.json')
    );
    expect(migratedMarker.formatVersion).toBe(SEQUENCE_PACKAGE_FORMAT_VERSION);
    expect(migratedMarker.entity).toMatchObject({
      schema: {
        schemaId: BUILTIN_SEQUENCE_SCHEMA_SNAPSHOT.schemaId,
        schemaRevisionId: BUILTIN_SEQUENCE_SCHEMA_SNAPSHOT.schemaRevisionId,
        version: BUILTIN_SEQUENCE_SCHEMA_SNAPSHOT.version,
      },
    });
    expect(readFileSync(originalProductPath)).toEqual(originalProductBytes);

    await restartedPage.getByTestId('quick-look-import-button').click();
    const dialog = restartedPage.getByTestId('quick-look-import-dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-folder-path]').first().click();
    await dialog.getByTestId('quick-look-import-confirm').click();
    await expect(quickLookPreviewRow(restartedPage)).toHaveCount(0, { timeout: 30_000 });
    const promoted = await tabById(restartedPage, originalTab.id);
    expect(promoted).toMatchObject({
      id: originalTab.id,
      readOnly: false,
      quickLookSource: null,
    });
    if (!promoted?.sequenceDocument) {
      throw new Error('Migrated Quick Look promotion lost its managed package ref.');
    }
    const promotedProducts = sequencePackageProducts(promoted.sequenceDocument.packageRoot);
    expect(promotedProducts).toHaveLength(1);
    expect(readFileSync(promotedProducts[0])).toEqual(originalProductBytes);
    expect(existsSync(sourcePath)).toBe(false);
  } finally {
    rmSync(sourceRoot, { recursive: true, force: true });
  }
});

test('Quick Look reports an open failure when package metadata becomes unreadable', async ({
  electronApp,
  page,
  workspace,
}) => {
  const sourceRoot = mkdtempSync(join(homedir(), '.waypoint-test', 'associated-files-'));
  const sourcePath = join(sourceRoot, 'unreadable-package.gb');
  writeFileSync(sourcePath, readFileSync(PUBLIC_GENBANK_FIXTURE));
  const sourceHash = hashFile(sourcePath);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const tabCount = await page.locator('[role="tab"][data-tab-id]').count();

  try {
    await electronApp.evaluate(({ ipcMain }) => {
      type Handler = (...args: unknown[]) => Promise<{ sequence?: { packageRoot: string } }>;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const channel = 'fileAssociations:openPreview';
      const original = handlers.get(channel);
      if (!original) throw new Error('External preview open handler is missing.');
      handlers.set(channel, async (...args) => {
        handlers.set(channel, original);
        const receipt = await original(...args);
        const packageRoot = receipt.sequence?.packageRoot;
        if (packageRoot) {
          const fs = process.getBuiltinModule('node:fs');
          const path = process.getBuiltinModule('node:path');
          fs.writeFileSync(path.join(packageRoot, '.forge', 'plasmid.json'), '{');
          (globalThis as { corruptQuickLookPackageRoot?: string }).corruptQuickLookPackageRoot =
            packageRoot;
        }
        return receipt;
      });
    });

    await triggerUnclaimedDrop(page, sourcePath);
    const packageRoot = await electronApp.evaluate(
      () => (globalThis as { corruptQuickLookPackageRoot?: string }).corruptQuickLookPackageRoot
    );
    expect(packageRoot).toBeTruthy();
    expect(readFileSync(join(packageRoot!, '.forge', 'plasmid.json'), 'utf8')).toBe('{');
    await expect(page.getByTestId('toast-error').last()).toContainText(
      `Could not open “${basename(sourcePath)}”`
    );
    expect(await quickLookTabForSource(page, sourcePath)).toBeNull();
    await expect(page.locator('[role="tab"][data-tab-id]')).toHaveCount(tabCount);
    expect(hashFile(sourcePath)).toBe(sourceHash);
    expect(existsSync(join(workspace.dir, 'unreadable-package'))).toBe(false);
    expect(pageErrors).toEqual([]);
  } finally {
    rmSync(sourceRoot, { recursive: true, force: true });
  }
});

test('injected warm second-instance event and post-path-recovery drop controller share Quick Look, deduplicate, promote, and reject unsafe input', async ({
  electronApp,
  page,
  workspace,
}) => {
  const sourceRoot = mkdtempSync(join(homedir(), '.waypoint-test', 'associated-files-'));
  const validPath = join(sourceRoot, 'warm-associated.gb');
  const malformedPath = join(sourceRoot, 'malformed-associated.gb');
  const oversizedPath = join(sourceRoot, 'oversized-associated.gb');
  const validBytes = readFileSync(PUBLIC_GENBANK_FIXTURE);
  writeFileSync(validPath, validBytes);
  writeFileSync(malformedPath, 'this is not GenBank\n');
  const oversizedHandle = openSync(oversizedPath, 'w');
  ftruncateSync(oversizedHandle, 20 * 1024 * 1024);
  closeSync(oversizedHandle);
  const validHash = hashFile(validPath);

  try {
    await electronApp.evaluate(
      ({ app }, activation) => {
        app.emit(
          'second-instance',
          {},
          [process.execPath, activation.filePath],
          activation.workingDirectory
        );
      },
      { filePath: validPath, workingDirectory: dirname(validPath) }
    );
    await expect(quickLookPreviewRow(page)).toContainText('Preview', { timeout: 30_000 });
    await assertSequenceCanvasPainted(page);
    const quickLook = await quickLookTabForSource(page, validPath);
    expect(quickLook).not.toBeNull();
    if (!quickLook?.quickLookSource) throw new Error('Drop did not create a Quick Look tab.');
    expect(quickLook.quickLookSource.contentHash).toBe(validHash);
    expect(readFileSync(quickLook.quickLookSource.productPath)).toEqual(validBytes);
    expect(hashFile(validPath)).toBe(validHash);
    expect(existsSync(join(workspace.dir, 'warm-associated', 'warm-associated.gb'))).toBe(false);

    await triggerUnclaimedDrop(page, validPath);
    await triggerUnclaimedDrop(page, validPath);
    await triggerUnclaimedDrop(page, validPath);
    await expect
      .poll(() => quickLookTabForSource(page, validPath))
      .toMatchObject({
        id: quickLook.id,
        entityId: quickLook.sequenceDocument?.packageId,
      });

    const importButton = page.getByTestId('quick-look-import-button');
    await expect(importButton).toBeVisible();
    await expect(importButton).toBeEnabled();
    await importButton.focus();
    await expect(importButton).toBeFocused();
    await importButton.press('Enter');
    const dialog = page.getByTestId('quick-look-import-dialog');
    await expect(dialog).toBeVisible();
    await dialog.locator('[data-folder-path]').first().click();
    await dialog.getByTestId('quick-look-import-confirm').click();
    await expect(quickLookPreviewRow(page)).toHaveCount(0, { timeout: 30_000 });

    const promoted = await tabById(page, quickLook.id);
    expect(promoted).not.toBeNull();
    if (!promoted) throw new Error('Drop-promoted tab disappeared.');
    expect(promoted.id).toBe(quickLook.id);
    expect(promoted.readOnly).toBe(false);
    expect(promoted.quickLookSource).toBeNull();
    if (!promoted.sequenceDocument) throw new Error('Promoted tab lost its managed package ref.');
    expect(promoted.entityId).toBe(promoted.sequenceDocument.packageId);
    expect(promoted.sequenceDocument.packageRoot.startsWith(workspace.dir)).toBe(true);
    expect(existsSync(join(promoted.sequenceDocument.packageRoot, '.forge', 'plasmid.json'))).toBe(
      true
    );
    expect(hashFile(validPath)).toBe(validHash);

    await triggerUnclaimedDrop(page, malformedPath);
    await expect(page.getByTestId('toast-error').last()).toContainText(
      `Could not open “${basename(malformedPath)}”`,
      { timeout: 20_000 }
    );
    expect(await quickLookTabForSource(page, malformedPath)).toBeNull();
    expect(existsSync(join(workspace.dir, 'malformed-associated'))).toBe(false);

    const userDataRoot = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    const quickLookStoreRoot = join(userDataRoot, 'quick-look-packages');
    const generationCountBefore = readdirSync(quickLookStoreRoot).filter(
      (entry) => !entry.startsWith('.staging-')
    ).length;
    await triggerUnclaimedDrop(page, oversizedPath);
    await expect(page.getByTestId('toast-error').last()).toContainText(
      `Could not open “${basename(oversizedPath)}”`,
      { timeout: 20_000 }
    );
    await expect(page.getByTestId('toast-error').last()).toContainText('too large for Quick Look');
    expect(await quickLookTabForSource(page, oversizedPath)).toBeNull();
    expect(statSync(oversizedPath).size).toBe(20 * 1024 * 1024);
    expect(
      readdirSync(quickLookStoreRoot).filter((entry) => !entry.startsWith('.staging-')).length
    ).toBe(generationCountBefore);
  } finally {
    rmSync(sourceRoot, { recursive: true, force: true });
  }
});

test('SnapGene Quick Look opens an ordinary GenBank product while preserving the exact binary', async ({
  page,
}) => {
  const sourceRoot = mkdtempSync(join(homedir(), '.waypoint-test', 'snapgene-associated-'));
  const sourcePath = join(sourceRoot, 'sample-f.dna');
  const sourceBytes = readFileSync(SNAPGENE_FIXTURE);
  writeFileSync(sourcePath, sourceBytes);
  const sourceHash = hashFile(sourcePath);

  try {
    await triggerUnclaimedDrop(page, sourcePath);
    await expect(quickLookPreviewRow(page)).toContainText('Preview', { timeout: 30_000 });
    await assertSequenceCanvasPainted(page);
    const quickLook = await quickLookTabForSource(page, sourcePath);
    expect(quickLook).not.toBeNull();
    if (!quickLook?.quickLookSource) throw new Error('SnapGene receipt was not attached.');
    const receipt = quickLook.quickLookSource;

    expect(receipt.familyId).toBe('snapgene');
    expect(receipt.productPath.endsWith('.gb')).toBe(true);
    expect(receipt.contentHash).toBe(sourceHash);
    expect(existsSync(join(receipt.packageRoot, '.forge', 'plasmid.json'))).toBe(true);
    expect(readFileSync(join(receipt.packageRoot, 'contents', 'sample-f.dna'))).toEqual(
      sourceBytes
    );
    expect(hashFile(sourcePath)).toBe(sourceHash);

    await page.getByTestId('quick-look-import-button').click();
    const dialog = page.getByTestId('quick-look-import-dialog');
    await dialog.getByTestId('dest-new-workspace').click();
    await dialog.getByTestId('quick-look-import-confirm').click();
    await expect(quickLookPreviewRow(page)).toHaveCount(0, { timeout: 30_000 });
    const promoted = await tabById(page, quickLook.id);
    expect(promoted).not.toBeNull();
    if (!promoted) throw new Error('Promoted SnapGene tab disappeared.');
    expect(promoted.readOnly).toBe(false);
    expect(promoted.quickLookSource).toBeNull();
    if (!promoted.sequenceDocument) throw new Error('Promoted tab lost its managed package ref.');
    expect(
      readFileSync(join(promoted.sequenceDocument.packageRoot, 'contents', 'sample-f.dna'))
    ).toEqual(sourceBytes);
    expect(hashFile(sourcePath)).toBe(sourceHash);
  } finally {
    rmSync(sourceRoot, { recursive: true, force: true });
  }
});
