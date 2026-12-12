import { test, expect, ensureWorkspaceSelected } from './base-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test.beforeEach(async ({ desktopPage }) => {
  await ensureWorkspaceSelected(desktopPage);
  await desktopPage.evaluate(() => {
    (window as unknown as { __waypoint_clearToasts?: () => void }).__waypoint_clearToasts?.();
  });
});

test('@evidence toasts capture clicks, dismiss on body/close, protect actions, and fade before removal', async ({
  desktopPage,
}) => {
  await desktopPage.evaluate(() => {
    const win = window as unknown as {
      __e2e1085ActionCount?: number;
      __waypoint_addRichToast?: (toast: {
        message: string;
        type: 'info';
        duration: number;
        dismissOn?: 'surface';
        actions?: { label: string; onClick: () => void }[];
      }) => void;
    };
    win.__e2e1085ActionCount = 0;
    win.__waypoint_addRichToast?.({
      message: 'E2E-1085 action toast',
      type: 'info',
      duration: 0,
      dismissOn: 'surface',
      actions: [
        {
          label: 'Details',
          onClick: () => {
            win.__e2e1085ActionCount = (win.__e2e1085ActionCount ?? 0) + 1;
          },
        },
      ],
    });
  });

  const actionToast = desktopPage
    .locator('[data-testid="toast-info"]')
    .filter({ hasText: 'E2E-1085 action toast' });
  await expect(actionToast).toBeVisible();
  await expect(actionToast).toHaveAttribute('data-toast-dismiss-on', 'surface');
  await expect(actionToast.locator('[data-testid="toast-dismiss-hint"]')).toHaveText(
    'Click to dismiss'
  );
  await expect(actionToast).toHaveClass(/pointer-events-auto/);
  await expect(actionToast.locator('[data-testid="toast-dismiss-hint"]')).toHaveClass(
    /pointer-events-none/
  );

  await actionToast.getByRole('button', { name: 'Details' }).click();
  await expect
    .poll(() =>
      desktopPage.evaluate(() => (window as unknown as DesktopTestWindow).__e2e1085ActionCount ?? 0)
    )
    .toBe(1);
  await expect(actionToast).toBeHidden({ timeout: 2000 });

  await desktopPage.evaluate(() => {
    const win = window as unknown as {
      __waypoint_addRichToast?: (toast: {
        message: string;
        type: 'info';
        duration: number;
        dismissOn?: 'surface';
      }) => void;
    };
    win.__waypoint_addRichToast?.({
      message: 'E2E-1085 body toast',
      type: 'info',
      duration: 0,
      dismissOn: 'surface',
    });
  });

  const bodyToast = desktopPage
    .locator('[data-testid="toast-info"]')
    .filter({ hasText: 'E2E-1085 body toast' });
  await expect(bodyToast).toBeVisible();
  await expect(bodyToast).toHaveClass(/pointer-events-auto/);
  await expect(bodyToast.locator('[data-testid="toast-dismiss-hint"]')).toHaveClass(
    /pointer-events-none/
  );
  await bodyToast.getByText('E2E-1085 body toast').click();
  await expect(bodyToast).toHaveAttribute('data-toast-phase', 'exiting');
  await expect(bodyToast).toBeHidden({ timeout: 2000 });

  await desktopPage.evaluate(() => {
    const win = window as unknown as {
      __waypoint_addToast?: (message: string, type: 'info', duration: number) => void;
    };
    win.__waypoint_addToast?.('E2E-1085 default toast', 'info', 0);
  });

  const defaultToast = desktopPage
    .locator('[data-testid="toast-info"]')
    .filter({ hasText: 'E2E-1085 default toast' });
  await expect(defaultToast).toBeVisible();
  await expect(defaultToast.locator('[data-testid="toast-dismiss-hint"]')).toHaveCount(0);
  await expect(defaultToast).toHaveClass(/pointer-events-auto/);
  await defaultToast.locator('[data-testid="toast-dismiss"]').click();
  await expect(defaultToast).toBeHidden({ timeout: 2000 });
});
