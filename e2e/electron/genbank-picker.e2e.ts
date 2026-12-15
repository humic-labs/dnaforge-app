// @electron-lane linux

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

test('imports pUC19 selected from the temporary directory', async ({
  page,
  electronApp,
  workspace,
}) => {
  const directory = mkdtempSync(join(tmpdir(), 'dnaforge-genbank-picker-'));
  const source = join(directory, 'picker-pUC19.gb');
  try {
    const definition = 'DEFINITION  Cloning vector pUC19c, complete sequence.';
    const original = readFileSync(
      join(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb'),
      'utf8'
    );
    expect(original).toContain(definition);
    writeFileSync(
      source,
      original.replace(definition, `${definition.slice(0, -1)}, selected from a temporary folder.`)
    );
    await installOpenDialogQueue(electronApp, [[source]]);
    const picker = await openRootAddPicker(page, workspace.dir);
    await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
    await page
      .getByRole('menu', { name: 'DNA sequences actions' })
      .getByRole('menuitem', { name: 'Import', exact: true })
      .click();
    const wizard = page.getByTestId('import-wizard');
    await expect(wizard.getByTestId('import-confirm')).toBeEnabled();
    await wizard.getByTestId('import-confirm').click();
    const product = join(workspace.dir, 'picker-pUC19', 'picker-pUC19.gb');
    await expect
      .poll(() => {
        try {
          return readFileSync(product).equals(readFileSync(source));
        } catch {
          return false;
        }
      })
      .toBe(true);
  } finally {
    await restoreOpenDialog(electronApp);
    rmSync(directory, { recursive: true, force: true });
  }
});
