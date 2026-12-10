// @electron-lane linux
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  readFileSync,
  existsSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './electron-fixtures';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import {
  installOpenDialogQueue,
  readOpenDialogCalls,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';

async function expectImportedSequencePaint(page: Page): Promise<void> {
  const deadline = Date.now() + 30000;
  const remainingMs = () => {
    const remaining = deadline - Date.now();
    expect(remaining, 'Sequence canvas readiness and paint share the 30s deadline').toBeGreaterThan(
      0
    );
    return remaining;
  };
  const canvas = page.getByTestId('sequence-viewer-container').getByTestId('sequence-canvas-main');
  await expect(canvas).toBeVisible({ timeout: remainingMs() });

  await expect(canvas).toHaveAttribute('data-render-status', 'ready', {
    timeout: remainingMs(),
  });
  await assertCanvasHasContentEventually(
    page,
    'sequence-viewer-container',
    {
      minNonBackground: 200,
      canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
    },
    { timeout: remainingMs() }
  );
}

const fixtures = join(__dirname, '../../test-fixtures/import-formats');
const UNCLASSIFIABLE_SEQUENCE = 'ATGTCCGGTGAA';
const UNCLASSIFIABLE_FASTA = `>unknown-molecule\n${UNCLASSIFIABLE_SEQUENCE}\n`;
const sources = [
  {
    file: 'pUC19.dna',
    length: 2686,
    circular: true,
    sourceSha256: 'c3d844d8a32d54743479a3ef87d70cd2b49acbc3048d1deee51ca4925819372a',
    sequenceSha256: '8a205af08518dae1b0045c7b098986dca18824ef654e75233603602ab89cad04',
  },
  {
    file: 'S288C_YBR160W_CDC28_coding.dnas',
    length: 897,
    circular: false,
    sourceSha256: '549b782021b3c049eba78971197b2c2772a893e8c7992f3e5eeefd4404adbd08',
    sequenceSha256: '2fd4b11761d631edd9ff04b15f79a5e68f795319a5da79171485d71f27f02158',
  },
];

for (const source of sources) {
  test(`native DNA import creates and reopens a real ${source.file} package`, async ({
    page,
    electronApp,
    workspace,
  }, testInfo) => {
    const sourceParent = join(homedir(), '.waypoint-test');
    mkdirSync(sourceParent, { recursive: true });
    const loose = mkdtempSync(join(sourceParent, 'real-native-import-'));
    const sourcePath = join(loose, `native-${source.file}`);
    copyFileSync(join(fixtures, source.file), sourcePath);
    const original = readFileSync(sourcePath);
    expect(createHash('sha256').update(original).digest('hex')).toBe(source.sourceSha256);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      const picker = await openRootAddPicker(page, workspace.dir);
      await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
      await installOpenDialogQueue(electronApp, [[sourcePath]]);
      await page
        .getByRole('menu', { name: 'DNA sequences actions' })
        .getByRole('menuitem', { name: 'Import', exact: true })
        .click();
      const wizard = page.getByTestId('import-wizard');
      await expect(wizard).toBeVisible();
      await expect(wizard.getByRole('alert')).toHaveCount(0);
      await expect(wizard.getByTestId('import-confirm')).toBeEnabled();
      const calls = await readOpenDialogCalls(electronApp);
      expect(calls).toHaveLength(1);
      expect(calls[0].returnedPaths).toEqual([sourcePath]);
      expect(calls[0].filters?.flatMap((filter) => filter.extensions)).toContain(
        source.file.split('.').pop()
      );
      await wizard.getByTestId('import-confirm').click();
      await expect(wizard).toHaveCount(0);
      const stem = basename(sourcePath).replace(/\.[^.]+$/, '');
      const packageRoot = join(workspace.dir, stem);
      const product = join(packageRoot, `${stem}.gb`);
      await expect
        .poll(() => existsSync(product) && existsSync(join(packageRoot, '.forge/plasmid.json')))
        .toBe(true);
      const meta = JSON.parse(readFileSync(join(packageRoot, '.forge/plasmid.json'), 'utf8'));
      expect(meta.product.file).toBe(`${stem}.gb`);
      if (source.file.endsWith('.dna')) {
        const evidence = meta.members.find(
          (member: { role: string }) => member.role === 'evidence-input'
        );
        expect(evidence).toMatchObject({ replaceable: false });
        expect(readFileSync(join(packageRoot, evidence.path))).toEqual(original);
      }
      expect(readFileSync(sourcePath)).toEqual(original);
      const row = page
        .locator(`[data-testid="file-tree-item"][data-entry-path="${packageRoot}"]`)
        .first();
      await expect(row).toBeVisible();
      await expect(row).toHaveAttribute('aria-selected', 'true');
      await row.dblclick();
      await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
      await expect(page.getByTestId('sequence-loaded')).toBeVisible();
      const report = await page.evaluate(async (label) => {
        const tab = Object.values(window.__test!.getCanvasStore().panels)
          .flatMap((panel) => panel.tabs)
          .find((tab) => tab.type === 'sequence' && tab.label === label);
        const id = tab?.entityId;
        const sequence = id ? window.__test!.getSequenceStore().getSequence(id) : undefined;
        if (!sequence) return null;
        return {
          documentId: id,
          length: sequence.length,
          circular: sequence.circular,
          sequence: sequence.sequence,
          annotations: sequence.annotations.map((a) => ({
            name: a.name,
            type: a.type,
            start: a.start,
            end: a.end,
            direction: a.direction,
          })),
        };
      }, stem);
      expect(report).toMatchObject({ length: source.length, circular: source.circular });
      expect(createHash('sha256').update(report!.sequence).digest('hex')).toBe(
        source.sequenceSha256
      );
      if (source.file.endsWith('.dna')) {
        expect(report!.annotations).toHaveLength(9);
        expect(report!.annotations.map((annotation) => annotation.name)).toEqual(
          expect.arrayContaining(['M13 fwd', 'M13 rev'])
        );
      }
      await expectImportedSequencePaint(page);
      await page.evaluate(() => window.__test!.closeAllTabs());
      await row.dblclick();
      await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
      await expect(page.getByTestId('sequence-loaded')).toBeVisible();
      const reopened = await page.evaluate(async (label) => {
        const tab = Object.values(window.__test!.getCanvasStore().panels)
          .flatMap((panel) => panel.tabs)
          .find((tab) => tab.type === 'sequence' && tab.label === label);
        const id = tab?.entityId;
        return id ? window.__test!.getSequenceStore().getSequence(id)?.sequence : null;
      }, stem);
      expect(reopened).toBe(report?.sequence);
      expect(errors).toEqual([]);
      await testInfo.attach('file-import-journey', {
        contentType: 'application/json',
        body: JSON.stringify({
          source: source.file,
          sourceSha256: createHash('sha256').update(original).digest('hex'),
          sequenceSha256: createHash('sha256').update(report!.sequence).digest('hex'),
          nativePicker: true,
          packageCreated: true,
          reopened: true,
          length: report?.length,
          circular: report?.circular,
          runtimeErrors: errors,
        }),
      });
    } finally {
      await restoreOpenDialog(electronApp);
      rmSync(loose, { recursive: true, force: true });
    }
  });
}

test('native DNA identity recovery revalidates the source and cancellation writes nothing', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  const sourceParent = join(homedir(), '.waypoint-test');
  mkdirSync(sourceParent, { recursive: true });
  const loose = mkdtempSync(join(sourceParent, 'blocked-native-import-'));
  const sourcePath = join(loose, 'unknown-molecule.fa');
  writeFileSync(sourcePath, UNCLASSIFIABLE_FASTA);
  const original = readFileSync(sourcePath);
  try {
    const picker = await openRootAddPicker(page, workspace.dir);
    await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
    await installOpenDialogQueue(electronApp, [[sourcePath]]);
    await page
      .getByRole('menu', { name: 'DNA sequences actions' })
      .getByRole('menuitem', { name: 'Import', exact: true })
      .click();
    const wizard = page.getByTestId('import-wizard');
    await expect(wizard).toBeVisible();
    const row = wizard.getByTestId('import-review-row');
    await expect(row.getByRole('checkbox')).toBeDisabled();
    await expect(row).toContainText('Molecule type unspecified');
    await row.getByRole('button', { name: 'Details' }).click();
    await expect(wizard.getByRole('alert')).toContainText('The molecule identity is ambiguous');
    await expect(wizard.getByTestId('import-readiness-summary')).toContainText('0 selected');
    await expect(wizard.getByTestId('import-readiness-summary')).toContainText('1 cannot import');
    await testInfo.attach('import-screen-blocked', {
      contentType: 'image/png',
      body: await wizard.screenshot(),
    });
    await expect(wizard.getByTestId('import-confirm')).toBeDisabled();
    await row.getByRole('button', { name: 'Confirm DNA' }).click();
    await expect(wizard.getByTestId('import-confirm')).toBeEnabled();
    await expect(wizard.getByTestId('import-confirm')).toHaveText('Import 1 sequence');
    await expect(wizard.getByRole('alert')).toHaveCount(0);
    expect(existsSync(join(workspace.dir, 'unknown-molecule'))).toBe(false);
    await wizard.getByTestId('import-cancel').click();
    expect(readFileSync(sourcePath)).toEqual(original);
    expect(existsSync(join(workspace.dir, 'unknown-molecule.fa'))).toBe(false);
    expect(existsSync(join(workspace.dir, 'unknown-molecule'))).toBe(false);
  } finally {
    await restoreOpenDialog(electronApp);
    rmSync(loose, { recursive: true, force: true });
  }
});

test('native mixed validation imports the valid original and preserves the blocked reason', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  test.skip(
    process.platform === 'linux',
    'E2E-3380: on the Linux runner the opened sequence canvas samples 0 painted pixels for 30 s (dev 38857401652, 6/6 repeats). Passes on macOS.'
  );
  const sourceParent = join(homedir(), '.waypoint-test');
  mkdirSync(sourceParent, { recursive: true });
  const loose = mkdtempSync(join(sourceParent, 'mixed-native-import-'));
  const valid = join(loose, 'accepted.dnas');
  const blocked = join(loose, 'unknown-molecule.fa');
  const destinationRoot = join(workspace.dir, 'import-target');
  mkdirSync(destinationRoot);
  copyFileSync(join(fixtures, 'S288C_YBR160W_CDC28_coding.dnas'), valid);
  writeFileSync(blocked, UNCLASSIFIABLE_FASTA);
  try {
    const picker = await openRootAddPicker(page, workspace.dir);
    await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
    await installOpenDialogQueue(electronApp, [[valid, blocked]]);
    await page
      .getByRole('menu', { name: 'DNA sequences actions' })
      .getByRole('menuitem', { name: 'Import', exact: true })
      .click();
    const wizard = page.getByTestId('import-wizard');
    const blockedRow = wizard
      .getByTestId('import-review-row')
      .filter({ hasText: 'unknown-molecule.fa' });
    await blockedRow.getByRole('button', { name: 'Details' }).click();
    await expect(wizard.getByRole('alert')).toContainText('The molecule identity is ambiguous');
    await expect(wizard.getByTestId('import-confirm')).toBeEnabled();
    await expect(wizard.getByTestId('import-confirm')).toHaveText('Import 1 sequence');
    await expect(wizard.getByTestId('import-readiness-summary')).toContainText('1 selected');
    await expect(wizard.getByTestId('import-readiness-summary')).toContainText('1 cannot import');
    await expect(wizard.getByRole('button', { name: 'Import options' })).toHaveCount(0);
    const dialogCalls = await readOpenDialogCalls(electronApp);
    expect(dialogCalls[0].filters?.flatMap((filter) => filter.extensions)).toEqual(
      expect.arrayContaining(['dna', 'dnas', 'fa'])
    );
    const readyRow = wizard.getByTestId('import-review-row').filter({ hasText: 'accepted.dnas' });
    await readyRow.getByRole('checkbox').uncheck();
    await expect(wizard.getByTestId('import-confirm')).toBeDisabled();
    await expect(wizard.getByTestId('import-readiness-summary')).toContainText('0 selected');
    await readyRow.getByRole('checkbox').check();
    await wizard.getByTestId('import-destination-button').click();
    const popup = page.getByTestId('import-location-picker');
    const destinationFolder = popup.locator(`[data-entry-path="${destinationRoot}"]`);
    await expect(destinationFolder).toBeVisible();
    await destinationFolder.click();
    await popup.getByRole('button', { name: 'Use folder' }).click();
    await expect(wizard.getByTestId('import-confirm')).toBeEnabled();
    await expect(wizard.getByTestId('import-readiness-summary')).toContainText('1 selected');
    await expect(wizard.getByRole('alert')).toContainText('The molecule identity is ambiguous');
    await testInfo.attach('import-screen-mixed', {
      contentType: 'image/png',
      body: await wizard.screenshot(),
    });
    await wizard.getByTestId('import-confirm').click();
    await expect
      .poll(() => existsSync(join(destinationRoot, 'accepted', '.forge', 'plasmid.json')))
      .toBe(true);
    await expect(page.getByText(/^Imported 1 item/)).toBeVisible();
    await expect(page.getByText(/^Imported 1 item/)).toContainText('failed validation');
    await expect(page.getByText(/^Imported 1 item/)).not.toContainText('duplicate');
    const destinationTreeRow = page
      .locator(`[data-testid="file-tree-item"][data-entry-path="${destinationRoot}"]`)
      .first();
    await expect(destinationTreeRow).toBeVisible();
    await expect(destinationTreeRow).toHaveAttribute('aria-expanded', 'true');
    const importedRow = page
      .locator(
        `[data-testid="file-tree-item"][data-entry-path="${join(destinationRoot, 'accepted')}"]`
      )
      .first();
    await expect(importedRow).toBeVisible();
    await expect(importedRow).toHaveAttribute('aria-selected', 'true');
    await importedRow.dblclick();
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    await expectImportedSequencePaint(page);
    expect(existsSync(join(workspace.dir, 'unknown-molecule.fa'))).toBe(false);
    expect(existsSync(join(workspace.dir, 'unknown-molecule'))).toBe(false);
    expect(existsSync(join(destinationRoot, 'unknown-molecule.fa'))).toBe(false);
    expect(existsSync(join(destinationRoot, 'unknown-molecule'))).toBe(false);
    expect(readFileSync(valid)).toEqual(
      readFileSync(join(fixtures, 'S288C_YBR160W_CDC28_coding.dnas'))
    );
    expect(readFileSync(blocked, 'utf8')).toBe(UNCLASSIFIABLE_FASTA);
  } finally {
    await restoreOpenDialog(electronApp);
    rmSync(loose, { recursive: true, force: true });
  }
});

test('native all-file destination, Escape and row overrides import selected sources into two projects', async ({
  page,
  electronApp,
  workspace,
}) => {
  test.skip(
    process.platform === 'linux',
    'E2E-3380: on the Linux runner the opened sequence canvas samples 0 painted pixels for 30 s (dev 38857401652, 6/6 repeats). Passes on macOS.'
  );
  const sourceParent = join(homedir(), '.waypoint-test');
  mkdirSync(sourceParent, { recursive: true });
  const loose = mkdtempSync(join(sourceParent, 'two-project-native-import-'));
  const snapgene = join(loose, 'pUC19.dna');
  const unchecked = join(loose, 'unchecked.dnas');
  const confirmed = join(loose, 'confirmed.fa');
  copyFileSync(join(fixtures, 'pUC19.dna'), snapgene);
  copyFileSync(join(fixtures, 'S288C_YBR160W_CDC28_coding.dnas'), unchecked);
  writeFileSync(confirmed, UNCLASSIFIABLE_FASTA);
  const originals = [snapgene, unchecked, confirmed].map((file) => readFileSync(file));
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const destinationParent = join(workspace.dir, 'All file destination');
  const destinationRoot = join(destinationParent, 'Nested destination');
  mkdirSync(destinationRoot, { recursive: true });
  try {
    const secondRoot = await page.evaluate(async () => {
      const before = window.__test!.getWorkspaceRootPaths();
      await window.__test!.createEmptyWorkspace();
      return window.__test!.getWorkspaceRootPaths().find((path) => !before.includes(path));
    });
    expect(secondRoot).toBeTruthy();
    const secondParent = join(secondRoot!, 'Experiments');
    const secondDestination = join(secondParent, '2026');
    mkdirSync(secondDestination, { recursive: true });
    const picker = await openRootAddPicker(page, workspace.dir);
    await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
    await installOpenDialogQueue(electronApp, [[snapgene, unchecked, confirmed]]);
    await page
      .getByRole('menu', { name: 'DNA sequences actions' })
      .getByRole('menuitem', { name: 'Import', exact: true })
      .click();
    const wizard = page.getByTestId('import-wizard');
    await expect(wizard.getByRole('columnheader', { name: 'Destination' })).toBeVisible();
    await expect(wizard.getByRole('button', { name: 'Import options' })).toHaveCount(0);
    const uncheckedRow = wizard
      .getByTestId('import-review-row')
      .filter({ hasText: 'unchecked.dnas' });
    await uncheckedRow.getByRole('checkbox').uncheck();
    const globalDestination = wizard.getByRole('button', { name: 'Destination for all files' });
    await globalDestination.click();
    const popup = page.getByTestId('import-location-picker');
    await popup.locator(`[data-entry-path="${destinationParent}"]`).click();
    const nestedFolder = popup.locator(`[data-entry-path="${destinationRoot}"]`);
    await expect(nestedFolder).toBeVisible();
    await nestedFolder.press('Escape');
    await expect(popup).toHaveCount(0);
    await expect(wizard).toBeVisible();
    await expect(globalDestination).toBeFocused();
    await globalDestination.click();
    await popup.locator(`[data-entry-path="${destinationParent}"]`).click();
    await nestedFolder.click();
    await popup.getByRole('button', { name: 'Use folder' }).click();
    await expect(wizard.getByTestId('import-row-destination')).toHaveText([
      /All file destination/,
      /All file destination/,
      /All file destination/,
    ]);
    await expect(uncheckedRow.getByRole('checkbox')).not.toBeChecked();
    await expect(
      wizard
        .getByTestId('import-review-row')
        .filter({ hasText: 'confirmed.fa' })
        .getByRole('checkbox')
    ).toBeDisabled();
    await wizard.getByRole('button', { name: 'Confirm DNA' }).click();
    await expect(wizard.getByTestId('import-confirm')).toHaveText('Import 2 sequences');
    await page.evaluate(
      (sourcePath) => window.__test!.triggerImportWizard([sourcePath]),
      confirmed
    );
    await expect(wizard.getByTestId('import-review-row')).toHaveCount(3);
    await expect(wizard.getByTestId('import-confirm')).toHaveText('Import 2 sequences');
    await expect(wizard.getByRole('button', { name: 'Confirm DNA' })).toHaveCount(0);
    const confirmedRow = wizard
      .getByTestId('import-review-row')
      .filter({ hasText: 'confirmed.fa' });
    await confirmedRow.getByTestId('import-row-destination').click();
    await page
      .getByTestId('import-location-picker')
      .getByTestId(`import-folder-picker-folder-${secondRoot}`)
      .click();
    await popup.locator(`[data-entry-path="${secondParent}"]`).click();
    await popup.locator(`[data-entry-path="${secondDestination}"]`).click();
    await popup.getByRole('button', { name: 'Use folder' }).click();
    await expect(wizard.getByTestId('import-destination-button')).toContainText(
      'Multiple locations'
    );
    await expect(wizard.getByTestId('import-confirm')).toHaveText('Import 2 sequences');
    await wizard.getByTestId('import-confirm').click();
    await expect(page.getByText(/^Imported 2 items/)).toBeVisible();
    await expect(page.getByText(/^Imported 2 items/)).not.toContainText('failed');
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
    const firstPackage = join(destinationRoot, 'pUC19');
    const confirmedPackage = join(secondDestination, 'confirmed');
    for (const packageRoot of [firstPackage, confirmedPackage]) {
      expect(existsSync(join(packageRoot, '.forge', 'plasmid.json'))).toBe(true);
    }
    for (const root of [
      workspace.dir,
      destinationParent,
      destinationRoot,
      secondRoot!,
      secondParent,
      secondDestination,
    ]) {
      expect(existsSync(join(root, 'unchecked'))).toBe(false);
      expect(existsSync(join(root, 'unchecked.dnas'))).toBe(false);
    }
    expect(existsSync(join(workspace.dir, 'confirmed'))).toBe(false);
    expect(existsSync(join(destinationRoot, 'confirmed'))).toBe(false);
    expect(existsSync(join(secondRoot!, 'pUC19'))).toBe(false);

    for (const folderPath of [
      destinationParent,
      destinationRoot,
      secondParent,
      secondDestination,
    ]) {
      const folder = page
        .locator(`[data-testid="file-tree-item"][data-entry-path="${folderPath}"]`)
        .first();
      await expect(folder).toHaveAttribute('aria-expanded', 'true');
    }
    for (const packagePath of [firstPackage, confirmedPackage]) {
      const added = page
        .locator(`[data-testid="file-tree-item"][data-entry-path="${packagePath}"]`)
        .first();
      await expect(added).toBeVisible();
      await expect(added).toHaveAttribute('aria-selected', 'true');
      await expect(added).toHaveClass(/bg-accent\/15/);
    }
    const selectedPaths = await page
      .locator('[data-testid="file-tree-item"][aria-selected="true"]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-entry-path')).sort());
    expect(selectedPaths).toEqual([firstPackage, confirmedPackage].sort());
    const meta = JSON.parse(readFileSync(join(confirmedPackage, '.forge', 'plasmid.json'), 'utf8'));
    const catalog = (await readLimsEntityProjectionById(electronApp, meta.id)).map(({ id }) => ({
      id,
    }));
    expect(catalog).toEqual([{ id: meta.id }]);
    const resultRow = page
      .locator(`[data-testid="file-tree-item"][data-entry-path="${confirmedPackage}"]`)
      .first();
    await expect(resultRow).toBeVisible();
    await resultRow.dblclick();
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    const sequence = await page.evaluate(
      (id) => window.__test!.getSequenceStore().getSequence(id)?.sequence,
      meta.id
    );
    expect(sequence?.length).toBe(UNCLASSIFIABLE_SEQUENCE.length);
    expect(createHash('sha256').update(sequence!).digest('hex')).toBe(
      createHash('sha256').update(UNCLASSIFIABLE_SEQUENCE).digest('hex')
    );
    await expectImportedSequencePaint(page);
    for (const [index, file] of [snapgene, unchecked, confirmed].entries())
      expect(readFileSync(file)).toEqual(originals[index]);
    expect(errors).toEqual([]);
  } finally {
    await restoreOpenDialog(electronApp);
    rmSync(loose, { recursive: true, force: true });
  }
});

test('native new-project import mounts and highlights every written real sequence', async ({
  page,
  electronApp,
  workspace,
}) => {
  const sourceParent = join(homedir(), '.waypoint-test');
  mkdirSync(sourceParent, { recursive: true });
  const loose = mkdtempSync(join(sourceParent, 'new-project-native-import-'));
  const paths = sources.map((source) => {
    const path = join(loose, source.file);
    copyFileSync(join(fixtures, source.file), path);
    return path;
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    const rootsBefore = await page.evaluate(() => window.__test!.getWorkspaceRootPaths());
    const picker = await openRootAddPicker(page, workspace.dir);
    await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
    await installOpenDialogQueue(electronApp, [paths]);
    await page
      .getByRole('menu', { name: 'DNA sequences actions' })
      .getByRole('menuitem', { name: 'Import', exact: true })
      .click();
    const wizard = page.getByTestId('import-wizard');
    await wizard.getByRole('button', { name: 'Destination for all files' }).click();
    await page
      .getByTestId('import-location-picker')
      .getByRole('button', { name: 'New project', exact: true })
      .click();
    await expect(wizard.getByTestId('import-confirm')).toHaveText('Import 2 sequences');
    await wizard.getByTestId('import-confirm').click();
    await expect(page.getByText(/^Imported 2 items/)).toBeVisible();
    await expect
      .poll(async () => {
        const roots = await page.evaluate(() => window.__test!.getWorkspaceRootPaths());
        return roots.filter((root) => !rootsBefore.includes(root)).length;
      })
      .toBe(1);
    const root = (await page.evaluate(() => window.__test!.getWorkspaceRootPaths())).find(
      (path) => !rootsBefore.includes(path)
    );
    expect(root).toBeTruthy();
    const addedPaths = sources.map((source) => join(root!, source.file.replace(/\.[^.]+$/, '')));
    for (const [index, packagePath] of addedPaths.entries()) {
      const row = page
        .locator(`[data-testid="file-tree-item"][data-entry-path="${packagePath}"]`)
        .first();
      await expect(row).toBeVisible();
      await expect(row).toHaveAttribute('aria-selected', 'true');
      expect(existsSync(join(packagePath, '.forge', 'plasmid.json'))).toBe(true);
      expect(createHash('sha256').update(readFileSync(paths[index])).digest('hex')).toBe(
        sources[index].sourceSha256
      );
    }
    const selected = await page
      .locator('[data-testid="file-tree-item"][aria-selected="true"]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-entry-path')).sort());
    expect(selected).toEqual(addedPaths.sort());
    await page
      .locator(`[data-testid="file-tree-item"][data-entry-path="${join(root!, 'pUC19')}"]`)
      .first()
      .dblclick();
    await expect(page.getByTestId('sequence-loaded')).toBeVisible();
    const meta = JSON.parse(readFileSync(join(root!, 'pUC19', '.forge', 'plasmid.json'), 'utf8'));
    const sequence = await page.evaluate(
      (id) => window.__test!.getSequenceStore().getSequence(id)?.sequence,
      meta.id
    );
    expect(createHash('sha256').update(sequence!).digest('hex')).toBe(sources[0].sequenceSha256);
    await expectImportedSequencePaint(page);
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await restoreOpenDialog(electronApp);
    rmSync(loose, { recursive: true, force: true });
  }
});
