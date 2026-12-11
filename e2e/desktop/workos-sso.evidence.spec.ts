import type { RendererTestWindow } from '../../apps/desktop/src/test/renderer-test-bridge';
import { test, expect } from './evidence-fixtures';
import type { DesktopAuthState } from '../../apps/desktop/src/shared/auth-types';

test('@evidence organization SSO validates and submits the institution email', async ({
  desktopPage,
}) => {
  await desktopPage.waitForFunction(
    () => typeof (window as unknown as RendererTestWindow).__test?.setAuthState === 'function'
  );

  await desktopPage.evaluate(() => {
    const browserWindow = window as unknown as {
      __e2e1426SubmittedSsoEmail?: string;
      __test: { setAuthState: (state: DesktopAuthState) => void };
      electronAPI?: {
        auth: {
          chooseSso: (email: string) => Promise<void>;
        };
      };
    };
    browserWindow.electronAPI = {
      auth: {
        chooseSso: async (email: string) => {
          browserWindow.__e2e1426SubmittedSsoEmail = email;
        },
      },
    };
    browserWindow.__test.setAuthState({ status: 'choosing' });
  });

  await expect(desktopPage.getByTestId('auth-flow-host')).toBeVisible();
  await desktopPage.getByTestId('auth-sso').click();
  await expect(desktopPage.getByTestId('auth-sso-input')).toBeVisible();

  const submit = desktopPage.getByTestId('auth-sso-submit');
  await expect(submit).toBeDisabled();
  await desktopPage.getByTestId('auth-sso-email').fill('not-an-email');
  await expect(submit).toBeDisabled();
  await desktopPage.getByTestId('auth-sso-email').fill(' scientist@lab.edu ');
  await expect(submit).toBeEnabled();
  await submit.click();

  await expect
    .poll(() =>
      desktopPage.evaluate(
        () =>
          (window as unknown as { __e2e1426SubmittedSsoEmail?: string }).__e2e1426SubmittedSsoEmail
      )
    )
    .toBe('scientist@lab.edu');
});
