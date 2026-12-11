// @electron-lane linux
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';
import { pngAttachment } from '../helpers/test-attachments';

if (process.env.DNAFORGE_FOREGROUND_WINDOW === '1')
  process.env.WAYPOINT_PACKAGED_E2E_SHOW_WINDOW = '1';

const GENBANK = `LOCUS       toast                     60 bp    DNA     circular SYN 06-NOV-2026
DEFINITION  toast.
FEATURES             Location/Qualifiers
ORIGIN
        1 atgaccatga ttacggattc actggccgtc gttttacaac gtcgtgactg ggaaaaccct
//
`;

test.describe('import result notice', () => {
  test('a successful wizard import reports what it imported', async ({
    page,
    electronApp,
    workspace,
  }) => {
    const sourceParent = join(homedir(), '.waypoint-test');
    mkdirSync(sourceParent, { recursive: true });
    const loose = mkdtempSync(join(sourceParent, 'import-result-toast-'));
    const source = join(loose, 'toast.gb');
    writeFileSync(source, GENBANK);
    try {
      const picker = await openRootAddPicker(page, workspace.dir);
      await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
      await installOpenDialogQueue(electronApp, [[source]]);
      await page
        .getByRole('menu', { name: 'DNA sequences actions' })
        .getByRole('menuitem', { name: 'Import', exact: true })
        .click();
      const wizard = page.getByTestId('import-wizard');
      await expect(wizard.getByTestId('import-confirm')).toHaveText('Import 1 sequence');
      await wizard.getByTestId('import-confirm').click();
      const toast = page.locator('[data-toast-definition="file-import-result"]');
      await expect(toast).toContainText('Imported 1 item');
      await test.info().attach('import-result-toast', pngAttachment(await page.screenshot()));
      await expect(page.getByText('We couldn’t complete that action')).toHaveCount(0);
    } finally {
      await restoreOpenDialog(electronApp);
      rmSync(loose, { recursive: true, force: true });
    }
  });
});
