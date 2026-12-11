// @electron-lane linux
import { jsonAttachment, pngAttachment } from '../helpers/test-attachments';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import {
  installOpenDialogQueue,
  readOpenDialogCalls,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

test('replacement import keeps its source and destination after an older native preview completes', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  const sourceDirectory = testInfo.outputPath('import-sources');
  mkdirSync(sourceDirectory, { recursive: true });
  const fixture = join(
    __dirname,
    '../../test-fixtures/sequences/circular/forward-strand-two-exon-synthetic.gb'
  );
  const sources = ['request-a.gb', 'request-b.gb', 'extra-for-a.gb'].map((name) =>
    join(sourceDirectory, name)
  );
  for (const path of sources) copyFileSync(fixture, path);
  const staleDestination = join(workspace.dir, 'stale-destination');
  mkdirSync(staleDestination);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await installOpenDialogQueue(
    electronApp,
    sources.map((source) => [source])
  );
  await electronApp.evaluate(
    ({ ipcMain }, { paths, physical }) => {
      type Handler = (...args: unknown[]) => Promise<unknown>;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const preview = handlers.get('workspace:previewSequenceImport');
      const register = handlers.get('workspace:registerImportedSequence');
      const resolveCaptured = handlers.get('fileAssociations:resolvePreviewImportSource');
      if (!preview || !register || !resolveCaptured)
        throw new Error('Missing production sequence import handlers');
      const selectedByPhysical = new Map(physical.map((path, index) => [path, paths[index]]));
      const selectedByCaptured = new Map<string, string>();
      const selected = (path: string) => selectedByCaptured.get(path) ?? path;
      const gates = new Map(
        paths.map((path) => {
          let release!: () => void;
          const promise = new Promise<void>((resolve) => {
            release = resolve;
          });
          return [path, { promise, release, held: false, delivered: false }] as const;
        })
      );
      const state = {
        preview,
        register,
        resolveCaptured,
        gates,
        attempts: [] as { sourcePath: string; targetRoot: string }[],
        writes: [] as { sourcePath: string; targetRoot: string; result: { destPath: string } }[],
      };
      (globalThis as unknown as { importOwnership: typeof state }).importOwnership = state;
      ipcMain.removeHandler('fileAssociations:resolvePreviewImportSource');
      ipcMain.handle('fileAssociations:resolvePreviewImportSource', async (...args) => {
        const captured = (await resolveCaptured(...args)) as string;
        const receipt = (args[1] as { receipt: { sourcePath?: string } }).receipt;
        const origin = receipt.sourcePath && selectedByPhysical.get(receipt.sourcePath);
        if (origin) selectedByCaptured.set(captured, origin);
        return captured;
      });
      ipcMain.removeHandler('workspace:previewSequenceImport');
      ipcMain.handle('workspace:previewSequenceImport', async (...args) => {
        const result = await preview(...args);
        const source = selected((args[1] as { sourcePath: string }).sourcePath);
        const gate = gates.get(source);
        if (gate && !gate.delivered) {
          gate.held = true;
          await gate.promise;
          gate.delivered = true;
        }
        return result;
      });
      ipcMain.removeHandler('workspace:registerImportedSequence');
      ipcMain.handle('workspace:registerImportedSequence', async (...args) => {
        const request = args[1] as { sourcePath: string; targetRoot: string };
        const sourcePath = selected(request.sourcePath);
        state.attempts.push({ sourcePath, targetRoot: request.targetRoot });
        const result = (await register(...args)) as { destPath: string };
        state.writes.push({ sourcePath, targetRoot: request.targetRoot, result });
        return result;
      });
    },
    { paths: sources, physical: sources.map((source) => realpathSync(source)) }
  );
  const held = (source: string) =>
    electronApp.evaluate((_, path) => {
      const state = (
        globalThis as unknown as { importOwnership: { gates: Map<string, { held: boolean }> } }
      ).importOwnership;
      return state.gates.get(path)?.held ?? false;
    }, source);
  const release = (source: string) =>
    electronApp.evaluate((_, path) => {
      const state = (
        globalThis as unknown as { importOwnership: { gates: Map<string, { release(): void }> } }
      ).importOwnership;
      state.gates.get(path)!.release();
    }, source);
  const openDnaImport = async () => {
    const picker = await openRootAddPicker(page, workspace.dir);
    await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
    await page
      .getByRole('menu', { name: 'DNA sequences actions' })
      .getByRole('menuitem', { name: 'Import', exact: true })
      .click();
  };
  const wizard = page.getByTestId('import-wizard');
  try {
    await openDnaImport();
    await expect.poll(() => held(sources[0])).toBe(true);
    await expect(wizard).toHaveCount(0);
    await openDnaImport();
    await expect.poll(() => held(sources[1])).toBe(true);
    await release(sources[0]);
    await expect(wizard.getByText(basename(sources[0]), { exact: true })).toBeVisible();
    await wizard.getByTestId('import-destination-button').click();
    await expect(page.getByTestId(`import-folder-picker-folder-${workspace.dir}`)).toBeVisible();
    await page
      .getByTestId('import-location-picker')
      .getByText('stale-destination', { exact: true })
      .click();
    await page.getByRole('button', { name: 'Use folder', exact: true }).click();
    await expect(wizard.getByTestId('import-row-destination')).toContainText('stale-destination');
    await electronApp.evaluate(({ Menu }) => {
      const pending = [...(Menu.getApplicationMenu()?.items ?? [])];
      while (pending.length) {
        const item = pending.shift()!;
        if (item.label === 'Import Files...') {
          setTimeout(() => item.click(), 0);
          return;
        }
        if (item.submenu) pending.push(...item.submenu.items);
      }
      throw new Error('Import Files application-menu item missing');
    });
    await expect.poll(() => held(sources[2])).toBe(true);
    await release(sources[1]);
    await expect(wizard.getByText(basename(sources[1]), { exact: true })).toBeVisible();
    await expect(wizard.getByText(basename(sources[0]), { exact: true })).toHaveCount(0);
    await expect(wizard.getByTestId('import-row-destination')).not.toContainText(
      'stale-destination'
    );
    await release(sources[2]);
    await expect
      .poll(() =>
        electronApp.evaluate((_, source) => {
          const state = (
            globalThis as unknown as {
              importOwnership: { gates: Map<string, { delivered: boolean }> };
            }
          ).importOwnership;
          return state.gates.get(source)?.delivered ?? false;
        }, sources[2])
      )
      .toBe(true);
    await page.evaluate(async () => {
      for (let frame = 0; frame < 3; frame += 1)
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    await expect(wizard.getByTestId('import-review-row')).toHaveCount(1);
    await expect(wizard.getByText(basename(sources[1]), { exact: true })).toBeVisible();
    await expect(wizard.getByRole('alert')).toHaveCount(0);
    await testInfo.attach(
      'replacement-import-before-confirm',
      pngAttachment(await page.screenshot())
    );
    await wizard.getByTestId('import-confirm').click();
    await expect(wizard).toHaveCount(0);
    const readWrites = () =>
      electronApp.evaluate(
        () =>
          (
            globalThis as unknown as {
              importOwnership: {
                writes: { sourcePath: string; targetRoot: string; result: { destPath: string } }[];
              };
            }
          ).importOwnership.writes
      );
    await expect.poll(async () => (await readWrites()).length).toBe(1);
    const writes = await readWrites();
    expect(writes[0]).toMatchObject({ sourcePath: sources[1], targetRoot: workspace.dir });
    const attempts = await electronApp.evaluate(
      () =>
        (
          globalThis as unknown as {
            importOwnership: { attempts: { sourcePath: string; targetRoot: string }[] };
          }
        ).importOwnership.attempts
    );
    expect(attempts).toEqual([{ sourcePath: sources[1], targetRoot: workspace.dir }]);
    expect(existsSync(writes[0].result.destPath)).toBe(true);
    expect(existsSync(join(dirname(writes[0].result.destPath), '.forge/plasmid.json'))).toBe(true);
    for (const source of sources) expect(readFileSync(source)).toEqual(readFileSync(fixture));
    const calls = await readOpenDialogCalls(electronApp);
    expect(calls.map((call) => call.returnedPaths)).toEqual(sources.map((source) => [source]));
    expect(errors).toEqual([]);
    await testInfo.attach(
      'native-import-request-ownership',
      jsonAttachment({ sources, staleDestination, attempts, writes, calls, errors })
    );
  } finally {
    await electronApp.evaluate(({ ipcMain }) => {
      type Handler = (...args: unknown[]) => Promise<unknown>;
      const state = (
        globalThis as unknown as {
          importOwnership: {
            preview: Handler;
            register: Handler;
            resolveCaptured: Handler;
            gates: Map<string, { release(): void }>;
          };
        }
      ).importOwnership;
      for (const gate of state.gates.values()) gate.release();
      ipcMain.removeHandler('fileAssociations:resolvePreviewImportSource');
      ipcMain.handle('fileAssociations:resolvePreviewImportSource', state.resolveCaptured);
      ipcMain.removeHandler('workspace:previewSequenceImport');
      ipcMain.handle('workspace:previewSequenceImport', state.preview);
      ipcMain.removeHandler('workspace:registerImportedSequence');
      ipcMain.handle('workspace:registerImportedSequence', state.register);
    });
    await restoreOpenDialog(electronApp);
  }
});
