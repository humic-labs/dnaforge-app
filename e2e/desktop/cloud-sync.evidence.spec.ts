import { test, expect } from './scenario-fixtures';
import type { DesktopAuthState } from '../../apps/desktop/src/shared/auth-types';
import type { SequenceDesign } from '../../apps/desktop/src/features/design/types';

declare global {
  interface Window {
    __test?: {
      setAuthState?: (state: DesktopAuthState) => void;
      getAuthState?: () => DesktopAuthState;
    };
  }
}

const SIGNED_IN: DesktopAuthState = {
  status: 'signed-in',
  session: {
    accountId: 'acct-e2e1269-share',
    desktopSessionId: 'desktop-session-e2e1269-share',
    email: 'share-user@example.com',
    displayName: 'Share User',
    channel: 'stable',
    accessTokenExpiresAt: '2030-01-01T00:00:00Z',
  },
};

const DESIGN_ID = 'e2e2510-browser-evidence-design';

function createEvidenceDesign(): SequenceDesign {
  const now = new Date('2026-08-27T00:00:00.000Z');
  return {
    id: DESIGN_ID,
    name: 'E2E-2510 evidence assembly',
    topology: 'circular',
    regions: [],
    spacers: [],
    version: 0,
    assemblyState: 'preflight',
    validationErrors: [],
    proposedPlans: [],
    status: 'draft',
    assemblyMethod: 'gibson',
    backboneSequenceId: null,
    defaultHomologyLength: 30,
    homologyRegions: [],
    designPrimers: [],
    selectedJunctionIndex: null,
    scrollToPosition: null,
    highlightRange: null,
    createdAt: now,
    updatedAt: now,
  };
}

async function signInViaTestBridge(
  desktopPage: import('@playwright/test').Page,
  state: DesktopAuthState = SIGNED_IN
): Promise<void> {
  await desktopPage.waitForFunction(() => typeof window.__test?.setAuthState === 'function');
  await desktopPage.evaluate((next) => {
    window.__test!.setAuthState!(next);
  }, state);
  await expect(desktopPage.getByTestId('account-button')).toHaveAttribute(
    'data-account-state',
    'signed-in'
  );
}

test('@evidence cloud backup fails closed with one honest story', async ({
  desktopPage,
  applyScenario,
}) => {
  await applyScenario({
    workspace: {
      folders: [{ path: '/mock/test/workspace', name: 'Project' }],
    },
  });

  await signInViaTestBridge(desktopPage);

  await desktopPage.getByTestId('account-button').click();

  await expect(desktopPage.getByTestId('account-menu')).toBeVisible();
  await expect(desktopPage.getByTestId('account-email')).toHaveText('share-user@example.com');
  await expect(desktopPage.getByTestId('account-cloud-backup')).toBeVisible();
  await expect(desktopPage.getByTestId('account-settings')).toBeEnabled();
  await expect(desktopPage.getByTestId('account-sign-out')).toBeVisible();
  await expect(desktopPage.getByTestId('account-sync-status')).toHaveCount(0);
  await expect(desktopPage.getByTestId('account-enable-sync')).toHaveCount(0);

  await desktopPage.getByTestId('account-cloud-backup').click();
  await expect(desktopPage.getByTestId('account-cloud-backup-modal')).toBeVisible();
  await expect(desktopPage.getByTestId('account-sync-status')).toHaveAttribute(
    'data-sync-axis',
    'local_only'
  );
  await expect(desktopPage.getByTestId('account-sync-status')).toContainText('This project');
  await expect(desktopPage.getByTestId('account-sync-status')).toContainText('Local only');
  await expect(desktopPage.getByTestId('account-cloud-backup-scope')).toHaveCount(0);
  await expect(desktopPage.getByTestId('account-enable-sync')).toBeDisabled();
  await expect(desktopPage.getByTestId('account-sync-now')).toBeDisabled();
  await expect(desktopPage.getByTestId('account-copy-sync-link')).toBeDisabled();
  await expect(desktopPage.getByTestId('account-delete-cloud-copy')).toBeDisabled();
  await expect(desktopPage.getByTestId('account-backup-now')).toHaveCount(0);
  await expect(desktopPage.getByTestId('account-share-workspace')).toHaveCount(0);
  await expect(desktopPage.getByTestId('account-restore-latest')).toHaveCount(0);
  await expect(desktopPage.getByText('Cloud projects', { exact: true })).toBeVisible();
});

test('@evidence Account settings opens Profile in Settings when signed in', async ({
  desktopPage,
  applyScenario,
}) => {
  await applyScenario({
    workspace: {
      folders: [{ path: '/mock/test/workspace', name: 'Project' }],
    },
  });
  await signInViaTestBridge(desktopPage);
  await desktopPage.getByTestId('account-button').click();
  await desktopPage.getByTestId('account-settings').click();
  await expect(desktopPage.getByTestId('settings-panel')).toBeVisible();
  await expect(desktopPage.getByTestId('settings-nav-account')).toBeVisible();
  await expect(desktopPage.getByTestId('account-settings-display-name')).toHaveValue('Share User');
  await expect(desktopPage.getByTestId('account-settings-email')).toHaveValue(
    'share-user@example.com'
  );
});

test('@evidence Deep Share stays unavailable while the entry point is paused', async ({
  desktopPage,
  applyScenario,
}) => {
  await applyScenario({
    workspace: {
      folders: [{ path: '/mock/test/workspace', name: 'Project' }],
    },
  });
  await signInViaTestBridge(desktopPage);

  await expect(desktopPage.getByTestId('deep-share-button')).toHaveCount(0);

  await applyScenario({
    canvas: {
      tabs: [{ type: 'design', entityId: DESIGN_ID, label: 'E2E-2510 evidence assembly' }],
    },
    designs: {
      designs: { [DESIGN_ID]: createEvidenceDesign() },
      activeDesignId: DESIGN_ID,
    },
    workspace: {
      folders: [{ path: '/mock/test/workspace', name: 'Project' }],
    },
  });

  await expect(desktopPage.getByTestId('deep-share-button')).toHaveCount(0);

  await desktopPage.waitForFunction(() => typeof window.__test?.setAuthState === 'function');
  await desktopPage.evaluate(() => {
    window.__test!.setAuthState!({ status: 'signed-out' });
  });
  await expect(desktopPage.getByTestId('account-button')).toHaveAttribute(
    'data-account-state',
    'signed-out'
  );
  await expect(desktopPage.getByTestId('deep-share-button')).toHaveCount(0);
});
