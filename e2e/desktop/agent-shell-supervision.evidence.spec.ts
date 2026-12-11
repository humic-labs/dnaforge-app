import { test, expect } from './base-fixtures';

test('@evidence Settings retains additional agent instructions', async ({ desktopPage }) => {
  await desktopPage.getByTestId('settings-button').click();
  const instructions = desktopPage.getByTestId('agent-additional-instructions');
  await expect(instructions).toBeVisible();
  await instructions.fill('Explain assumptions explicitly.');
  await desktopPage.getByTestId('save-agent-additional-instructions').click();

  await desktopPage.getByTestId('files-button').click();
  await desktopPage.getByTestId('settings-button').click();
  await expect(desktopPage.getByTestId('agent-additional-instructions')).toHaveValue(
    'Explain assumptions explicitly.'
  );

  await desktopPage.getByTestId('agent-additional-instructions').fill('');
  await desktopPage.getByTestId('save-agent-additional-instructions').click();
});
