// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { openLimsRegistry } from './lims-shared';

function missing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

test('Google native bridge fails closed without a client or readable account context', async ({
  page,
  electronApp,
  workspace,
  userDataProfile,
}, testInfo) => {
  const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
  expect(profile).toBe(userDataProfile.path);
  await openLimsRegistry(page);
  await page.getByTestId('sheet-sync-open').click();
  await page.getByLabel('Spreadsheet project').selectOption(workspace.dir);
  await page.getByRole('button', { name: 'Choose Google Sheet', exact: true }).click();
  await expect(page.getByTestId('google-sheet-chooser')).toBeVisible();
  await expect(
    page.getByText('Google Sheets connection is unavailable in this desktop build.')
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Connect Google account', exact: true })
  ).toBeDisabled();
  await expect(
    page.getByRole('button', { name: 'Choose Excel workbook', exact: true })
  ).toBeEnabled();
  const before = await page.evaluate(async () => window.electronAPI.googleSheets.status());
  expect(
    before.configured,
    'this isolated native journey requires no dedicated Google client'
  ).toBe(false);
  expect(Object.keys(before).sort()).toEqual([
    'accounts',
    'configured',
    'connection',
    'ownerKey',
    'unreadableAccounts',
  ]);
  expect(JSON.stringify(before)).not.toMatch(
    /"(?:accessToken|refreshToken|clientSecret|ciphertext)"/
  );
  const refusal = await page.evaluate(async () => {
    try {
      await window.electronAPI.googleSheets.connect();
      return '';
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });
  expect(refusal).toContain('Google Sheets is not available in this build');
  const invalidRequest = await page.evaluate(async () => {
    try {
      await window.electronAPI.googleSheets.worksheet({
        grantId: '../credential',
        spreadsheetId: 'source-id',
        sheetId: 17,
      });
      return '';
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });
  expect(invalidRequest).toContain('uuid');
  const metadata = join(profile, 'auth', 'sessions.json');
  const original = await readFile(metadata).catch((error: unknown) => {
    if (missing(error)) return null;
    throw error;
  });
  try {
    await mkdir(join(profile, 'auth'), { recursive: true });
    await writeFile(metadata, '{invalid-account-metadata');
    const unreadable = await page.evaluate(async () => {
      try {
        await window.electronAPI.googleSheets.status();
        return '';
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
    expect(unreadable).toContain('Account status is unavailable.');
    expect(unreadable).not.toContain('credential');
  } finally {
    if (original) await writeFile(metadata, original);
    else
      await unlink(metadata).catch((error: unknown) => {
        if (!missing(error)) throw error;
      });
  }
  const restored = await page.evaluate(async () => window.electronAPI.googleSheets.status());
  expect(restored.ownerKey).toBe(before.ownerKey);
  expect(restored.accounts).toEqual(before.accounts);
  await testInfo.attach(
    'google-native-bridge-scope.json',
    jsonAttachment({
      scope: 'native bridge and token-free account-context refusal only',
      configured: restored.configured,
      metadataRefusalVerified: true,
      restoredOwnerVerified: true,
      googleConsentVerified: false,
      authenticatedGoogleReadVerified: false,
      osCredentialStorageVerified: false,
    })
  );
});
