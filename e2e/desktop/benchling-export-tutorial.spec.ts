import { test, expect } from './base-fixtures';

test('Benchling migration export tutorial starts open and can close and reopen', async ({
  desktopPage,
}) => {
  await desktopPage.getByTestId('settings-button').click();
  await expect(desktopPage.getByTestId('settings-panel')).toBeVisible();

  await desktopPage.getByTestId('settings-nav-migrations').click();
  await desktopPage.getByTestId('migration-source-start-benchling').click();

  const wizard = desktopPage.getByTestId('benchling-migration-wizard');
  await expect(wizard).toBeVisible();
  await expect(wizard.getByTestId('benchling-migration-local-export-intake')).toBeVisible();

  const tutorial = wizard.getByTestId('benchling-export-tutorial');
  const trigger = tutorial.getByRole('button');
  const video = wizard.getByTestId('benchling-export-video');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(trigger).toHaveAccessibleName('Close video');
  await expect(video).toBeVisible();
  await expect(video).toHaveAttribute('autoplay', '');
  await expect(video).toHaveAttribute('loop', '');
  await expect(video).not.toHaveAttribute('controls');

  await trigger.click();

  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toHaveAccessibleName('Watch how to export');
  await expect(video).toHaveCount(0);

  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(trigger).toHaveAccessibleName('Close video');
  await expect(video).toBeVisible();
});
