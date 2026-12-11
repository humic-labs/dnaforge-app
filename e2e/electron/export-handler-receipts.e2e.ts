// @electron-lane linux
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { preserveDigestClipboard } from './helpers/digest-clipboard-custody';
import { isScenarioPresetReady } from '../helpers/desktop-test-window';
import type { ClipboardPreservation } from './helpers/terminal-clipboard-snapshot';
import {
  expect,
  nativeWorkflowPrivacy,
  nativeWorkflowResult,
  test,
  workflowConsent,
  workflowRows,
} from './helpers/native-workflow-telemetry';

type SavePlan =
  | { kind: 'cancel' }
  | { kind: 'fail' }
  | { kind: 'hold' }
  | { kind: 'save'; path: string };
type NativeExportGlobal = typeof globalThis & {
  __pcr959OriginalObjectURL: typeof URL.createObjectURL | undefined;
  __pcr959NativeExport:
    | {
        original: typeof import('electron').dialog.showSaveDialog;
        plan: SavePlan;
        calls: string[];
        pending?: (result: Electron.SaveDialogReturnValue) => void;
        session?: Electron.Session;
        downloadListener?: (event: Electron.Event, item: Electron.DownloadItem) => void;
        downloads: Array<{ state: string; path: string; bytes: number }>;
      }
    | undefined;
};

async function installPicker(app: ElectronApplication, page: Page, downloadPath: string) {
  await app.evaluate(({ dialog }) => {
    if ((globalThis as NativeExportGlobal).__pcr959NativeExport)
      throw new Error('Export picker fixture already installed');
    (globalThis as NativeExportGlobal).__pcr959NativeExport = {
      original: dialog.showSaveDialog,
      plan: { kind: 'cancel' },
      calls: [],
      downloads: [],
    };
    dialog.showSaveDialog = async (...args: unknown[]) => {
      const state = (globalThis as NativeExportGlobal).__pcr959NativeExport;
      if (!state) throw new Error('Export picker fixture is unavailable');
      const options = args.at(-1);
      const name: unknown =
        options && typeof options === 'object' ? Reflect.get(options, 'defaultPath') : undefined;
      state.calls.push(typeof name === 'string' ? name : '');
      const plan = state.plan;
      if (plan.kind === 'cancel') return { canceled: true, filePath: '' };
      if (plan.kind === 'fail') throw new Error('PCR959_PRIVATE_DIALOG_FAILURE');
      if (plan.kind === 'hold')
        return new Promise<Electron.SaveDialogReturnValue>((resolve) => {
          state.pending = resolve;
        });
      return { canceled: false, filePath: plan.path };
    };
  });
  const owner = await app.browserWindow(page);
  try {
    await owner.evaluate((window, output) => {
      const state = (globalThis as NativeExportGlobal).__pcr959NativeExport;
      if (!state) throw new Error('Export picker state is unavailable');
      state.session = window.webContents.session;
      state.downloadListener = (_event, item) => {
        item.setSavePath(output);
        item.once('done', (_doneEvent, result) => {
          state.downloads.push({
            state: result,
            path: item.getSavePath(),
            bytes: item.getReceivedBytes(),
          });
        });
      };
      state.session.on('will-download', state.downloadListener);
    }, downloadPath);
  } finally {
    await owner.dispose();
  }
}

async function pickerPlan(app: ElectronApplication, plan: SavePlan) {
  await app.evaluate((_electron, value) => {
    if (!(globalThis as NativeExportGlobal).__pcr959NativeExport)
      throw new Error('Export picker is unavailable');
    (globalThis as NativeExportGlobal).__pcr959NativeExport.plan = value;
  }, plan);
}

async function restorePicker(app: ElectronApplication) {
  await app.evaluate(({ dialog }) => {
    const state = (globalThis as NativeExportGlobal).__pcr959NativeExport;
    if (!state) return;
    state.pending?.({ canceled: true, filePath: '' });
    if (state.downloadListener)
      state.session?.removeListener('will-download', state.downloadListener);
    dialog.showSaveDialog = state.original;
    delete (globalThis as NativeExportGlobal).__pcr959NativeExport;
  });
}

async function renameDesign(page: Page, title: string) {
  await page.getByTestId('design-rename-button').click();
  const name = page.getByTestId('design-name-input');
  await name.fill(title);
  await name.press('Enter');
  await expect(name).toHaveCount(0);
}

async function assembly(
  page: Page
): Promise<{ root: string; table: Locator; csv: Locator; rows: string[][] }> {
  await page.waitForFunction(isScenarioPresetReady);
  await page.evaluate(async () => {
    const apply = window.__scenarios?.applyDevScenarioPreset;
    if (typeof apply !== 'function') throw new Error('Native scenario materializer is unavailable');
    await apply('real-assembly-gibson-pcr-pcr');
  });
  await renameDesign(page, 'PCR959_PRIVATE_DESIGN_A');
  const toggle = page.getByTestId('assembly-drawer-toggle');
  await expect(toggle).toHaveCount(1);
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  const panel = page.getByTestId('assembly-panel-scroll');
  const table = panel
    .getByRole('table')
    .filter({ has: page.getByRole('columnheader', { name: 'Sequence', exact: true }) });
  await expect(table).toHaveCount(1);
  await expect(table.locator('thead th')).toHaveText([
    'Name',
    'Sequence',
    'Len',
    'Tm',
    'GC%',
    'Dir',
    'Frag',
    'Binding / tail',
    'Saved oligo',
  ]);
  await expect(table.locator('tbody tr')).toHaveCount(4);
  const cells = await table
    .locator('tbody tr')
    .evaluateAll((elements) =>
      elements.map((row) =>
        Array.from(row.querySelectorAll('td')).map((cell) => cell.textContent?.trim() ?? '')
      )
    );
  const rows = cells.map((row) => row.slice(0, 7));
  for (const [index, row] of rows.entries()) {
    expect(cells[index]).toHaveLength(9);
    expect(row[1]).toMatch(/^[ACGT]+$/u);
    expect(Number(row[2])).toBe(row[1]?.length);
    for (const value of row) expect(value).not.toMatch(/[,"\r\n]/u);
  }
  const root = await page.evaluate(() => {
    const roots = window.__workspaceStore.getState().folders.filter((folder) => !folder.pinned);
    if (roots.length !== 1 || !roots[0])
      throw new Error('Materialized export project is not unique');
    return roots[0].path;
  });
  const csv = panel.getByRole('button', { name: 'Export CSV', exact: true });
  await expect(csv).toBeEnabled();
  return { root, table, csv, rows };
}

function expectedText(rows: string[][], delimiter: ',' | '\t') {
  const header = 'Name,Sequence,Length (bp),Tm (°C),GC (%),Direction,Fragment'
    .split(',')
    .join(delimiter);
  const lines = rows.map(([name, sequence, length, tm, gc, direction, fragment]) =>
    [name, sequence, length, tm, gc, direction === 'Fwd' ? 'Forward' : 'Reverse', fragment]
      .map((value) => (delimiter === ',' ? `"${value}"` : value))
      .join(delimiter)
  );
  return [header, ...lines].join('\n');
}

test('CSV keyboard cancellation, picked-file write and native Copy retain distinct joined outcomes', async ({
  page,
  electronApp,
  workflowCollector,
}, testInfo) => {
  test.setTimeout(120_000);
  const fixture = await assembly(page);
  const picked = testInfo.outputPath('PCR959_PRIVATE_PICKED.csv');
  const download = testInfo.outputPath('unexpected-download.csv');
  mkdirSync(dirname(download), { recursive: true });
  const csvBytes = expectedText(fixture.rows, ',');
  const tsv = expectedText(fixture.rows, '\t');
  let clipboard: ClipboardPreservation | undefined;
  try {
    await installPicker(electronApp, page, download);
    clipboard = await preserveDigestClipboard([tsv]);
    await workflowConsent(page);
    let after = workflowCollector.cursor();
    await fixture.csv.focus();
    await workflowCollector.expectNoEvent(
      (event) =>
        event.properties?.workflow === 'file' && event.properties.workflow_action === 'export',
      { after, quietMs: 1_000 }
    );
    await fixture.csv.press('Enter');
    const cancelled = await nativeWorkflowResult(workflowCollector, after, {
      workflow: 'file',
      action: 'export',
    });
    expect(cancelled).toMatchObject({
      action_phase: 'cancel',
      workflow_status: 'cancelled',
      success: false,
    });
    expect(existsSync(picked)).toBe(false);
    expect(existsSync(download)).toBe(false);
    await pickerPlan(electronApp, { kind: 'save', path: picked });
    after = workflowCollector.cursor();
    await fixture.csv.click();
    const saved = await nativeWorkflowResult(workflowCollector, after, {
      workflow: 'file',
      action: 'export',
    });
    expect(saved).toMatchObject({
      action_phase: 'result',
      workflow_status: 'saved',
      success: true,
    });
    expect(saved.action_id).not.toBe(cancelled.action_id);
    expect(readFileSync(picked, 'utf8')).toBe(csvBytes);
    after = workflowCollector.cursor();
    await page.getByRole('button', { name: 'Copy table', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Copied!', exact: true })).toBeVisible();
    await clipboard.claimSyntheticText(tsv);
    expect(
      await electronApp.evaluate(
        async ({ clipboard }, expected) => (await clipboard.readText()) === expected,
        tsv
      )
    ).toBe(true);
    await workflowCollector.expectNoEvent(
      (event) =>
        event.properties?.workflow === 'file' && event.properties.workflow_action === 'export',
      { after, quietMs: 1_000 }
    );
    expect(
      workflowRows(workflowCollector, after, 'file').filter(
        (event) => event.properties?.workflow_action === 'export'
      )
    ).toEqual([]);
    await nativeWorkflowPrivacy(workflowCollector, [
      fixture.root,
      picked,
      csvBytes,
      tsv,
      'PCR959_PRIVATE_DESIGN_A',
      ...fixture.rows.map((row) => row[1] ?? ''),
    ]);
  } finally {
    try {
      if (clipboard) await clipboard();
    } finally {
      await restorePicker(electronApp);
    }
  }
});

test('CSV holds the captured filename and material while the real design changes during the picker', async ({
  page,
  electronApp,
  workflowCollector,
}, testInfo) => {
  test.setTimeout(120_000);
  const fixture = await assembly(page);
  const picked = testInfo.outputPath('PCR959_PRIVATE_CAPTURED.csv');
  mkdirSync(dirname(picked), { recursive: true });
  try {
    await installPicker(electronApp, page, testInfo.outputPath('unexpected-captured-download.csv'));
    await pickerPlan(electronApp, { kind: 'hold' });
    await workflowConsent(page);
    const after = workflowCollector.cursor();
    await fixture.csv.click();
    await expect
      .poll(() =>
        electronApp.evaluate(() =>
          Boolean((globalThis as NativeExportGlobal).__pcr959NativeExport?.pending)
        )
      )
      .toBe(true);
    await renameDesign(page, 'PCR959_PRIVATE_DESIGN_B');
    await page.getByTestId('assembly-pcr-mix-settings').click();
    const concentration = page.getByTestId('tm-primer-conc');
    const beforeConcentration = Number(await concentration.inputValue());
    expect(beforeConcentration).toBeGreaterThan(0);
    await concentration.fill(String(beforeConcentration * 2));
    await concentration.press('Enter');
    await expect
      .poll(() =>
        fixture.table.locator('tbody tr').evaluateAll((elements) =>
          elements.map((row) =>
            Array.from(row.querySelectorAll('td'))
              .slice(0, 7)
              .map((cell) => cell.textContent?.trim() ?? '')
          )
        )
      )
      .not.toEqual(fixture.rows);
    expect(existsSync(picked)).toBe(false);
    await electronApp.evaluate((_electron, path) => {
      const pending = (globalThis as NativeExportGlobal).__pcr959NativeExport?.pending;
      if (!pending) throw new Error('Native export dialog is not pending');
      pending({ canceled: false, filePath: path });
      delete (globalThis as NativeExportGlobal).__pcr959NativeExport?.pending;
    }, picked);
    const saved = await nativeWorkflowResult(workflowCollector, after, {
      workflow: 'file',
      action: 'export',
    });
    expect(saved.workflow_status).toBe('saved');
    expect(readFileSync(picked, 'utf8')).toBe(expectedText(fixture.rows, ','));
    expect(
      await electronApp.evaluate(
        () => (globalThis as NativeExportGlobal).__pcr959NativeExport?.calls
      )
    ).toEqual(['PCR959_PRIVATE_DESIGN_A_primers.csv']);
    await nativeWorkflowPrivacy(workflowCollector, [
      fixture.root,
      picked,
      'PCR959_PRIVATE_DESIGN_A',
      'PCR959_PRIVATE_DESIGN_B',
    ]);
  } finally {
    await restorePicker(electronApp);
  }
});

test('a real native CSV write failure requests a browser download without claiming a saved result', async ({
  page,
  electronApp,
  workflowCollector,
}, testInfo) => {
  test.setTimeout(120_000);
  const fixture = await assembly(page);
  const refused = testInfo.outputPath('PCR959_PRIVATE_IS_DIRECTORY.csv');
  mkdirSync(refused, { recursive: true });
  const downloaded = testInfo.outputPath('browser-requested.csv');
  mkdirSync(dirname(downloaded), { recursive: true });
  try {
    await installPicker(electronApp, page, downloaded);
    await pickerPlan(electronApp, { kind: 'save', path: refused });
    await workflowConsent(page);
    const after = workflowCollector.cursor();
    await fixture.csv.click();
    const requested = await nativeWorkflowResult(workflowCollector, after, {
      workflow: 'file',
      action: 'export',
      outcome: 'export_browser_requested_after_write_failure',
    });
    expect(requested).toMatchObject({
      workflow_status: 'needs_action',
      value_delivered: false,
      usable_result: false,
    });
    await expect(page.getByRole('status').filter({ hasText: 'Download requested.' })).toBeVisible();
    await expect
      .poll(() =>
        electronApp.evaluate(
          () => (globalThis as NativeExportGlobal).__pcr959NativeExport?.downloads.at(-1)?.state
        )
      )
      .toBe('completed');
    expect(readFileSync(downloaded, 'utf8')).toBe(expectedText(fixture.rows, ','));
    expect(
      workflowRows(workflowCollector, after, 'file').some(
        (event) => event.properties?.workflow_status === 'saved'
      )
    ).toBe(false);
    expect(
      workflowCollector
        .eventsSince(after)
        .filter(
          (event) =>
            event.event === 'meaningful_activity_completed' &&
            event.properties?.action_id === requested.action_id
        )
    ).toEqual([]);
    await nativeWorkflowPrivacy(workflowCollector, [
      fixture.root,
      refused,
      downloaded,
      expectedText(fixture.rows, ','),
    ]);
  } finally {
    await restorePicker(electronApp);
  }
});

test('CSV dialog and browser refusal remain recoverable and a later native retry gets a fresh operation', async ({
  page,
  electronApp,
  workflowCollector,
}, testInfo) => {
  test.setTimeout(120_000);
  const fixture = await assembly(page);
  const picked = testInfo.outputPath('PCR959_PRIVATE_RETRY.csv');
  mkdirSync(dirname(picked), { recursive: true });
  try {
    await installPicker(electronApp, page, testInfo.outputPath('unexpected-failed-download.csv'));
    await pickerPlan(electronApp, { kind: 'fail' });
    await page.evaluate(() => {
      (globalThis as NativeExportGlobal).__pcr959OriginalObjectURL = URL.createObjectURL;
      URL.createObjectURL = () => {
        throw new Error('PCR959_PRIVATE_BROWSER_FAILURE');
      };
    });
    await workflowConsent(page);
    let after = workflowCollector.cursor();
    await fixture.csv.click();
    const failed = await nativeWorkflowResult(workflowCollector, after, {
      workflow: 'file',
      action: 'export',
      outcome: 'export_browser_failed_after_dialog_failure',
    });
    expect(failed).toMatchObject({
      action_phase: 'error',
      success: false,
      workflow_status: 'failed',
    });
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: 'Could not download the CSV file. Try Export CSV again.' })
    ).toBeVisible();
    expect(existsSync(picked)).toBe(false);
    expect(
      await electronApp.evaluate(
        () => (globalThis as NativeExportGlobal).__pcr959NativeExport?.downloads
      )
    ).toEqual([]);
    await page.evaluate(() => {
      if (!(globalThis as NativeExportGlobal).__pcr959OriginalObjectURL)
        throw new Error('Browser download boundary was not retained');
      URL.createObjectURL = (globalThis as NativeExportGlobal).__pcr959OriginalObjectURL;
      delete (globalThis as NativeExportGlobal).__pcr959OriginalObjectURL;
    });
    await pickerPlan(electronApp, { kind: 'save', path: picked });
    after = workflowCollector.cursor();
    await fixture.csv.click();
    const saved = await nativeWorkflowResult(workflowCollector, after, {
      workflow: 'file',
      action: 'export',
    });
    expect(saved.workflow_status).toBe('saved');
    expect(saved.action_id).not.toBe(failed.action_id);
    expect(readFileSync(picked, 'utf8')).toBe(expectedText(fixture.rows, ','));
    await nativeWorkflowPrivacy(workflowCollector, [
      fixture.root,
      picked,
      'PCR959_PRIVATE_DIALOG_FAILURE',
      'PCR959_PRIVATE_BROWSER_FAILURE',
    ]);
  } finally {
    try {
      await page.evaluate(() => {
        if ((globalThis as NativeExportGlobal).__pcr959OriginalObjectURL)
          URL.createObjectURL = (globalThis as NativeExportGlobal).__pcr959OriginalObjectURL;
        delete (globalThis as NativeExportGlobal).__pcr959OriginalObjectURL;
      });
    } finally {
      await restorePicker(electronApp);
    }
  }
});
