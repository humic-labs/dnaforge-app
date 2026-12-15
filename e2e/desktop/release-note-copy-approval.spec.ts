import { test, expect } from './base-fixtures';

const FORBIDDEN_COLLECTION_COPY =
  /\b(?:PostHog|telemetry|analytics|session replay|autocapture)\b|ordered (?:record|desktop interaction)|clicks?|keyboard|clipboard|full-fidelity journey/i;

test('@evidence current release notes show curated public copy without collection mechanics', async ({
  desktopPage,
}) => {
  await desktopPage.getByTestId('settings-button').click();

  await desktopPage.getByTestId('settings-nav').getByRole('button', { name: 'About' }).click();
  const settingsEntry = desktopPage.getByTestId('settings-section-about');
  await settingsEntry.scrollIntoViewIfNeeded();
  await expect(settingsEntry).toContainText(/Currently running v\d+\.\d+\.\d+/);
  await settingsEntry.getByTestId('settings-open-release-notes').click();

  const modal = desktopPage.getByTestId('release-notes-modal');
  const versionPicker = modal.getByTestId('release-notes-modal-version-picker');
  await expect(versionPicker.locator('option[value="0.7.6"]')).toHaveCount(1);
  await versionPicker.selectOption('0.7.6');
  await expect(versionPicker).toHaveValue('0.7.6');
  await expect(modal).toContainText('Search complete reference genomes');
  await expect(modal).toContainText('Load and compare multiple local BAM alignment files');
  await expect(modal).toContainText('AI replies now render headings');
  await expect(modal).toContainText(
    'Import primers, strains, DNA sequences, and protein sequences'
  );
  await expect(modal).toContainText('The workspace file tree remains available');
  await expect(modal).toContainText(
    'Finalized assemblies and imported plasmids now become self-contained plasmid packages'
  );

  const publicCopy = await modal.innerText();
  expect(publicCopy).not.toMatch(FORBIDDEN_COLLECTION_COPY);
  expect(publicCopy).not.toMatch(/Version bump for:|Replace this scaffold before shipping/i);

  await modal.getByText('Under the hood (3)', { exact: true }).click();
  await expect(modal).toContainText(
    'Improved diagnostics and reliability checks across AI chat and desktop workflows.'
  );
});

test('@evidence v0.8.0 shows the one-time Windows reinstall bridge', async ({ desktopPage }) => {
  await desktopPage.getByTestId('settings-button').click();

  await desktopPage.getByTestId('settings-nav').getByRole('button', { name: 'About' }).click();
  const settingsEntry = desktopPage.getByTestId('settings-section-about');
  await settingsEntry.scrollIntoViewIfNeeded();
  await settingsEntry.getByTestId('settings-open-release-notes').click();

  const modal = desktopPage.getByTestId('release-notes-modal');
  const versionPicker = modal.getByTestId('release-notes-modal-version-picker');
  await expect(versionPicker.locator('option[value="0.8.0"]')).toHaveCount(1);
  await versionPicker.selectOption('0.8.0');

  await expect(modal).toContainText(
    'Windows users on 0.7.9 or earlier must manually install 0.8.0 once'
  );
  await expect(modal).toContainText(
    'https://pub-e1f1eb87d1d14a4196608d899da01852.r2.dev/v0.8.0/DNAForge-Setup-0.8.0.exe'
  );
  await expect(modal).toContainText('automatic updates resume after that reinstall');
});
