import { test, expect } from './evidence-fixtures';

test('@evidence Settings Migrations still offers a new Benchling start', async ({
  desktopPage,
  evidenceScreenshotDir,
}) => {
  await desktopPage.getByTestId('settings-button').click();
  await desktopPage.getByTestId('settings-nav-migrations').click();
  const section = desktopPage.getByTestId('settings-section-migrations');
  await expect(section).toBeVisible();
  await expect(section.getByTestId('migration-source-benchling')).toContainText(
    'Import notebooks and their linked scientific entities from a Benchling ZIP.'
  );
  await expect(section.getByTestId('migration-source-start-benchling')).toHaveText(
    'Migrate from Benchling'
  );
  await expect(section.getByTestId('active-migration')).toHaveCount(0);
  await desktopPage.screenshot({
    path: `${evidenceScreenshotDir}/migrations-start.png`,
    fullPage: true,
  });

  await section.getByTestId('migration-source-start-benchling').click();
  const wizard = desktopPage.getByTestId('benchling-migration-wizard');
  await expect(wizard).toBeVisible();
  await expect(wizard).not.toContainText(/already running/i);
  await expect(wizard).toContainText(/Drop your Benchling export here|desktop app/i);
  await desktopPage.screenshot({
    path: `${evidenceScreenshotDir}/fresh-wizard.png`,
  });
});
