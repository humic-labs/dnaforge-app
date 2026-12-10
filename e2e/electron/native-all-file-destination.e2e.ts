// @electron-lane macos-gpu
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
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { expectSelectedExplorerRow } from './helpers/explorer-selection';
import { readLimsEntityProjectionById } from './helpers/lims-audit-oracle';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';

const fixtures = join(__dirname, '../../test-fixtures/import-formats');
const UNCLASSIFIABLE_FASTA = '>unknown-molecule\nATGTCCGGTGAA\n';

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
      await expectSelectedExplorerRow(added);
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
    expect(sequence?.length).toBe(12);
    expect(createHash('sha256').update(sequence!).digest('hex')).toBe(
      '3c2cadc189225245a21a1058e8e3fab2fbf1c7e03ae9ed95f8f611ce36ac63ce'
    );
    await assertCanvasHasContentEventually(page, 'sequence-viewer-container', {
      minNonBackground: 200,
      canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
    });
    for (const [index, file] of [snapgene, unchecked, confirmed].entries())
      expect(readFileSync(file)).toEqual(originals[index]);
    expect(errors).toEqual([]);
  } finally {
    await restoreOpenDialog(electronApp);
    rmSync(loose, { recursive: true, force: true });
  }
});
