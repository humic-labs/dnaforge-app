// @electron-lane linux
import { expect, test, type Page } from './electron-fixtures';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { genbank, writeNativeZip } from './fixtures/benchling-native-layout';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');

type ActiveRunSummary = {
  id: string;
  state: string;
  name: string;
  code: string | null;
};

type HistorySummary = {
  id: string;
  state: string;
  name: string;
};

test('imports valid files and preserves a failed file before another import', async ({
  noWorkspacePage: page,
  noWorkspaceElectronApp,
}) => {
  test.setTimeout(180_000);
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const zips = mkdtempSync(join(TEST_USERDATA_ROOT, 'e2e-2782-zips-'));
  const invalidZip = writeNativeZip(zips, 'invalid-bases.zip', [
    {
      path: 'Folder/Bad sequence (seq_BADSEQ12).gb',
      bytes:
        'LOCUS       BADSEQ       12 bp    DNA     linear\n' +
        'DEFINITION  Intentionally invalid bases.\n' +
        'FEATURES             Location/Qualifiers\n' +
        '     CDS             1..12\n' +
        'ORIGIN\n' +
        '        1 QWERTYUIOPZX\n' +
        '//\n',
    },
    {
      path: 'Folder/Good sequence (seq_GOODSEQ12).gb',
      bytes: genbank('seq_GOODSEQ12', 'ACGTACGT'),
    },
  ]);
  const nextZip = writeNativeZip(zips, 'next-import.zip', [
    { path: 'Yeast/YEN1 (seq_YEN1000).gb', bytes: genbank('seq_YEN1000', 'ACGTACGT') },
  ]);

  try {
    await dismissNoise(page);
    await installOpenDialogQueue(noWorkspaceElectronApp, [[invalidZip], [nextZip]]);
    await openMigrations(page);
    await page.getByTestId('migration-source-start-benchling').click();
    await page.getByTestId('benchling-migration-choose-export').click();
    await expect(page.getByTestId('benchling-import-destination-step')).toBeVisible({
      timeout: 30_000,
    });
    await page.getByTestId('benchling-import-confirm-destination').click();
    const receipt = page.getByTestId('benchling-migration-import-complete');
    await expect(receipt).toBeVisible({ timeout: 90_000 });
    await expect(receipt.getByRole('heading', { name: 'Imported with warnings' })).toBeVisible();
    await expect(page.getByTestId('benchling-migration-import-summary')).toContainText(
      '1 kept as files'
    );
    await expect(page.getByTestId('benchling-migration-import-warnings')).toContainText(
      'Bad sequence (seq_BADSEQ12).gb'
    );
    await expect(page.getByRole('button', { name: 'Try again without this file' })).toHaveCount(0);
    await expect.poll(() => activeRun(page)).toBeNull();
    const imported = (await history(page)).find((entry) => entry.state === 'unlocked');
    expect(imported?.id).toBeTruthy();
    const importedDetail = await page.evaluate(
      async (id) => window.electronAPI.benchlingMigration.getHistoryDetail(id),
      imported!.id
    );
    expect(importedDetail.report?.version).toBe(2);
    if (importedDetail.report?.version === 2) {
      expect(importedDetail.report.nativeImport?.destinationChanges?.added).toBeGreaterThanOrEqual(
        2
      );
      expect(importedDetail.report.nativeImport?.fileOutcomes?.preserved).toEqual([
        expect.objectContaining({ fileName: 'Bad sequence (seq_BADSEQ12).gb' }),
      ]);
    }

    await closeWizard(page);
    await expect(page.getByTestId('active-migration')).toHaveCount(0);
    await page.getByTestId('migration-source-start-benchling').click();
    await page.getByTestId('benchling-migration-choose-export').click();
    await expect(page.getByTestId('benchling-import-destination-step')).toBeVisible({
      timeout: 30_000,
    });
    await page.getByTestId('benchling-import-confirm-destination').click();

    await expect
      .poll(
        async () =>
          (await history(page)).find(
            (entry) => entry.id !== imported?.id && entry.state === 'unlocked'
          )?.state,
        { timeout: 90_000 }
      )
      .toBe('unlocked');
    await expect(page.getByTestId('benchling-migration-import-complete')).toBeVisible({
      timeout: 30_000,
    });
    await expect.poll(() => activeRun(page)).toBeNull();
    await closeWizard(page);
    await expect(page.getByTestId('active-migration')).toHaveCount(0);
  } finally {
    await restoreOpenDialog(noWorkspaceElectronApp);
    rmSync(zips, { recursive: true, force: true });
  }
});

async function dismissNoise(page: Page): Promise<void> {
  const dismiss = page.getByRole('button', { name: 'Click to dismiss' });
  if (await dismiss.isVisible().catch(() => false)) await dismiss.click();
}

async function closeWizard(page: Page): Promise<void> {
  const wizard = page.getByTestId('benchling-migration-wizard');
  if ((await wizard.count()) === 0) return;
  await page.keyboard.press('Escape');
  await expect(wizard).toHaveCount(0, { timeout: 8_000 });
}

async function openMigrations(page: Page): Promise<void> {
  await page.getByTestId('settings-button').click();
  await page.getByTestId('settings-nav-migrations').click();
  await expect(page.getByTestId('settings-section-migrations')).toBeVisible();
}

async function activeRun(page: Page): Promise<ActiveRunSummary | null> {
  return page.evaluate(async () => {
    const run = await window.electronAPI.benchlingMigration.getActiveRun();
    if (!run) return null;
    return {
      id: run.id,
      state: run.state,
      name: run.displayName,
      code: run.lastError?.code ?? null,
    };
  });
}

async function history(page: Page): Promise<HistorySummary[]> {
  return page.evaluate(async () => {
    const items = await window.electronAPI.benchlingMigration.getHistory();
    return items.map((item) => ({
      id: item.run.id,
      state: item.run.state,
      name: item.run.displayName,
    }));
  });
}
