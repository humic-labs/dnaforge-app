// @electron-lane linux
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test, expect } from './electron-fixtures';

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

interface SequenceTabSnapshot {
  id: string;
  entityId: string;
  readOnly?: boolean;
  quickLookSource?: {
    sourcePath: string;
    packageRoot: string;
    productPath: string;
  };
  sequenceDocument?: { kind: string; packageRoot: string; packageId: string };
}

async function tabs(page: Page): Promise<SequenceTabSnapshot[]> {
  return page.evaluate(() => {
    const canvas = window.__test!.getCanvasStore() as {
      panels: Record<string, { tabs: SequenceTabSnapshot[] }>;
    };
    return Object.values(canvas.panels).flatMap((panel) => panel.tabs);
  });
}

function treeHashes(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile())
        result[relative(root, path)] = createHash('sha256')
          .update(readFileSync(path))
          .digest('hex');
    }
  };
  walk(root);
  return result;
}

type HeldRoots = {
  held: number;
  unavailable: number;
  snapshotRequests: number;
  root?: string;
  promotedId?: string;
  retirements: number;
  restorations: number;
  release(): Promise<void>;
  restore(): Promise<void>;
};

test('Quick Look promotion waits for native readiness and saves every immediately typed base', async ({
  coldFileOpenElectronApp: app,
  workspace,
}, info) => {
  test.setTimeout(120_000);
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await expect(page.getByTestId('quick-look-import-button')).toBeVisible();
  const original = (await tabs(page)).find(
    (tab) => tab.quickLookSource?.sourcePath === workspace.gbFile
  );
  expect(original?.quickLookSource).toBeTruthy();
  if (!original?.quickLookSource) throw new Error('Missing genuine Quick Look source receipt');
  const sourceBytes = readFileSync(workspace.gbFile);
  const quickLookBytes = readFileSync(original.quickLookSource.productPath);
  const originalTree = treeHashes(original.quickLookSource.packageRoot);
  const bases = parseGenBankFull(quickLookBytes.toString('utf8')).sequence;
  await app.evaluate(async ({ app, ipcMain }) => {
    const fs = process.getBuiltinModule('node:fs/promises') as typeof import('node:fs/promises');
    const path = process.getBuiltinModule('node:path') as typeof import('node:path');
    const crypto = process.getBuiltinModule('node:crypto') as typeof import('node:crypto');
    type Event = Electron.IpcMainInvokeEvent;
    type AvailableHandler = (event: Event, id: string) => boolean | Promise<boolean>;
    type PromotionHandler = (
      event: Event,
      request: unknown
    ) => Promise<{ workspaceRoot: string; destPath: string; records?: { destPath: string }[] }>;
    type DocumentHandler = (event: Event, request: { documentId: string }) => unknown;
    const availableHandlers = (
      ipcMain as unknown as {
        _invokeHandlers: Map<string, AvailableHandler>;
      }
    )._invokeHandlers;
    const promotionHandlers = (
      ipcMain as unknown as {
        _invokeHandlers: Map<string, PromotionHandler>;
      }
    )._invokeHandlers;
    const documentHandlers = (
      ipcMain as unknown as {
        _invokeHandlers: Map<string, DocumentHandler>;
      }
    )._invokeHandlers;
    const availableChannel = 'fs:isSequenceDocumentAvailable';
    const promotionChannel = 'fileAssociations:savePreview';
    const documentChannel = 'fs:sequenceDocument';
    const available = availableHandlers.get(availableChannel);
    const promote = promotionHandlers.get(promotionChannel);
    const execute = documentHandlers.get(documentChannel);
    if (!available || !promote || !execute)
      throw new Error('The real Quick Look/native document handlers are unavailable');
    let released = false;
    let tail: Promise<unknown> = Promise.resolve();
    const state: HeldRoots = {
      held: 0,
      unavailable: 0,
      snapshotRequests: 0,
      retirements: 0,
      restorations: 0,
      release: async () => {
        released = true;
        await tail;
      },
      restore: async () => {
        released = true;
        await tail;
        availableHandlers.set(availableChannel, available);
        promotionHandlers.set(promotionChannel, promote);
        documentHandlers.set(documentChannel, execute);
      },
    };
    (globalThis as unknown as { __E2E4952: HeldRoots }).__E2E4952 = state;
    promotionHandlers.set(promotionChannel, async (event, request) => {
      const result = await promote(event, request);
      const root = await fs.realpath(result.workspaceRoot);
      const managed = await fs.realpath(path.join(app.getPath('userData'), 'managed-workspaces'));
      const relative = path.relative(managed, root);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative))
        throw new Error('The promotion did not create an owned managed project');
      let folder = await fs.realpath(
        path.dirname(result.records?.[0]?.destPath ?? result.destPath)
      );
      while (!state.promotedId) {
        const marker = await fs
          .readFile(path.join(folder, '.forge', 'plasmid.json'), 'utf8')
          .catch(() => null);
        if (marker) state.promotedId = (JSON.parse(marker) as { id: string }).id;
        else if (folder === root || path.relative(root, folder).startsWith('..'))
          throw new Error('The promotion did not publish a sequence package');
        else folder = path.dirname(folder);
      }
      state.root = root;
      return result;
    });
    documentHandlers.set(documentChannel, (event, request) => {
      if (!released && request.documentId === state.promotedId) state.snapshotRequests++;
      return execute(event, request);
    });
    availableHandlers.set(availableChannel, async (event, id) => {
      if (id !== state.promotedId || released || !state.root) return available(event, id);
      state.held++;
      const operation = tail.then(async () => {
        if (released) return available(event, id);
        if (!state.root) throw new Error('The managed promotion has not completed');
        const initiallyAvailable = await available(event, id);
        if (!initiallyAvailable) {
          state.unavailable++;
          return initiallyAvailable;
        }
        const retired = `${state.root}-e2e4952-${crypto.randomUUID()}`;
        await fs.rename(state.root, retired);
        state.retirements++;
        try {
          const result = await available(event, id);
          if (result) throw new Error('A genuinely absent owning project remained available');
          state.unavailable++;
          return result;
        } finally {
          await fs.rename(retired, state.root);
          state.restorations++;
        }
      });
      tail = operation.then(
        () => undefined,
        () => undefined
      );
      return operation;
    });
  });
  let promotedId = '';
  try {
    await page.getByTestId('quick-look-import-button').click();
    const dialog = page.getByTestId('quick-look-import-dialog');
    await dialog.getByTestId('dest-new-workspace').click();
    await dialog.getByTestId('quick-look-import-confirm').click();
    await expect
      .poll(() =>
        app.evaluate(() => (globalThis as unknown as { __E2E4952: HeldRoots }).__E2E4952.held)
      )
      .toBeGreaterThan(0);
    await expect
      .poll(async () => {
        const promoted = (await tabs(page)).find((tab) => tab.id === original.id);
        return Boolean(
          promoted?.sequenceDocument?.kind === 'managed-sequence' &&
          promoted.readOnly === false &&
          !promoted.quickLookSource
        );
      })
      .toBe(true);
    promotedId =
      (await app.evaluate(
        () => (globalThis as unknown as { __E2E4952: HeldRoots }).__E2E4952.promotedId
      )) ?? '';
    if (!promotedId) throw new Error('Missing the promoted package identity');
    expect(promotedId).not.toBe(original.entityId);
    await expect
      .poll(() =>
        app.evaluate(
          () => (globalThis as unknown as { __E2E4952: HeldRoots }).__E2E4952.unavailable
        )
      )
      .toBeGreaterThan(0);
    await expect
      .poll(() =>
        page.evaluate((id) => {
          const state = window.__test!.getSequenceStore();
          return {
            loading: state.isLoading(id),
            bases: state.sequences[id]?.sequence,
          };
        }, promotedId)
      )
      .toEqual({ loading: false, bases });
    const native = await app.evaluate(() => {
      const state = (globalThis as unknown as { __E2E4952: HeldRoots }).__E2E4952;
      return {
        root: state.root,
        unavailable: state.unavailable,
        snapshotRequests: state.snapshotRequests,
        retirements: state.retirements,
        restorations: state.restorations,
      };
    });
    expect(native.root).toContain('/managed-workspaces/');
    expect(native.unavailable).toBeGreaterThan(0);
    expect(native.snapshotRequests).toBe(0);
    expect(native.retirements).toBe(native.restorations);
    await info.attach('genuine-native-unavailability-after-loading-settled', {
      body: JSON.stringify(native),
      contentType: 'application/json',
    });
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await expect
      .poll(async () => {
        const edit = page.getByTestId('sequence-edit-button');
        return !(await edit.isVisible()) || (await edit.isDisabled());
      })
      .toBe(true);
    expect((await tabs(page)).find((tab) => tab.id === original.id)?.entityId).toBe(promotedId);
    await page.getByTestId('sequence-canvas-interactive').click({ position: { x: 100, y: 50 } });
    await page.keyboard.type('T');
    await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
    expect(
      await page.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id].sequence,
        promotedId
      )
    ).toBe(bases);
    await info.attach('promotion-awaiting-native-readiness', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  } finally {
    await app.evaluate(() =>
      (globalThis as unknown as { __E2E4952: HeldRoots }).__E2E4952.release()
    );
  }
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate((id) => window.electronAPI.fs.isSequenceDocumentAvailable(id), promotedId)
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.evaluate((id) => {
        const state = window.__test!.getSequenceStore();
        return {
          loading: state.isLoading(id),
          bases: state.sequences[id]?.sequence,
        };
      }, promotedId)
    )
    .toEqual({ loading: false, bases });
  await expect(page.getByTestId('sequence-edit-button')).toBeEnabled();
  const promoted = (await tabs(page)).find((tab) => tab.id === original.id);
  expect(promoted?.entityId).toBe(promotedId);
  expect(promoted?.sequenceDocument?.kind).toBe('managed-sequence');
  expect(promoted?.readOnly).toBe(false);
  if (!promoted?.sequenceDocument) throw new Error('Promoted tab lost its actual managed package');
  const products = productPaths(promoted.sequenceDocument.packageRoot);
  expect(products).toHaveLength(1);
  await page.getByTestId('sequence-edit-button').click();
  await page.getByTestId('sequence-canvas-interactive').click({ position: { x: 100, y: 50 } });
  await page.keyboard.press('Home');
  const prefix = 'GATTACA';
  await page.keyboard.type(prefix);
  const expected = prefix + bases;
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().sequences[id].sequence, promotedId)
    )
    .toBe(expected);
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  expect(parseGenBankFull(readFileSync(products[0], 'utf8')).sequence).toBe(expected);
  expect(readFileSync(workspace.gbFile)).toEqual(sourceBytes);
  expect(readFileSync(original.quickLookSource.productPath)).toEqual(quickLookBytes);
  expect(treeHashes(original.quickLookSource.packageRoot)).toEqual(originalTree);
  await app.evaluate(() => (globalThis as unknown as { __E2E4952: HeldRoots }).__E2E4952.restore());
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().sequences[id]?.sequence, promotedId)
    )
    .toBe(expected);
  expect((await tabs(page)).find((tab) => tab.id === original.id)?.entityId).toBe(promotedId);
  expect(errors).toEqual([]);
  await expect(page.getByTestId('toast-error')).toHaveCount(0);
  await info.attach('promoted-sequence-saved-and-reopened', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});
