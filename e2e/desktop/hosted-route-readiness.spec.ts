import { expect, test } from './scenario-fixtures';

const HOSTED_OPTION = 'chat-assistant-route-option-dnaforge-hosted-auto';

test.describe('Hosted route availability projection', () => {
  for (const state of [
    { readiness: 'ready' as const, label: null, sendEnabled: true },
    { readiness: 'needs-login' as const, label: 'Sign in required', sendEnabled: false },
    {
      readiness: 'gateway-unavailable' as const,
      label: 'Hosted gateway unreachable',
      sendEnabled: false,
    },
  ]) {
    test(`projects ${state.readiness} through selection and send authority`, async ({
      desktopPage,
      applyScenario,
    }) => {
      await applyScenario({ chat: { hostedRouteReadiness: state.readiness } });
      await desktopPage.getByTestId('ai-tools-button').click();
      await expect(desktopPage.getByTestId('chat-composer')).toBeVisible();

      await desktopPage.getByTestId('model-selector-button').click();
      const option = desktopPage.getByTestId(HOSTED_OPTION);
      await expect(option).toBeVisible();
      if (state.label) await expect(option).toContainText(state.label);
      else {
        await expect(option).not.toContainText('Sign in required');
        await expect(option).not.toContainText('Hosted gateway unreachable');
      }
      if (state.readiness === 'gateway-unavailable') {
        await expect(option).toHaveAttribute('aria-disabled', 'true');
        await expect(desktopPage.getByTestId('confirm-dialog')).toHaveCount(0);
        await desktopPage.getByTestId('model-selector-button').click();
      } else {
        await option.click();
      }

      if (state.readiness === 'needs-login') {
        const dialog = desktopPage.getByRole('dialog', { name: 'Sign in to use Hosted AI' });
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText(
          'Hosted AI requires a DNAForge account. Sign in to continue.'
        );
        await expect(dialog.getByRole('button', { name: 'Sign in' })).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Not now' })).toBeVisible();
        await desktopPage.getByRole('button', { name: 'Close dialog' }).click();
        await expect(dialog).toBeHidden();
      }

      await desktopPage.getByTestId('ai-input').fill('Check Hosted route availability.');

      const selector = desktopPage.getByTestId('model-selector-button');
      const send = desktopPage.getByTestId('chat-send-button');
      if (state.sendEnabled) {
        await expect(selector).toHaveAttribute('aria-label', 'Run with: Auto');
        await expect(desktopPage.getByTestId('chat-hosted-unavailable-warning')).toBeHidden();
        await expect(send).toBeEnabled();
      } else if (state.readiness === 'needs-login') {
        await expect(selector).toHaveAttribute('aria-label', 'Run with: Auto');
        await expect(desktopPage.getByTestId('chat-hosted-unavailable-warning')).toHaveText(
          'Needs login'
        );
        await expect(send).toBeDisabled();
      } else {
        await expect(selector).not.toHaveAttribute('aria-label', 'Run with: Auto');
        await expect(send).toBeDisabled();
      }
    });
  }
});
