import { test, expect } from './scenario-fixtures';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { assertMessageCopy, COPY_MESSAGES, COPY_PROMPT } from '../helpers/chat-message-copy';

function copyScenario(active = false): AppScenario {
  return {
    workspace: { folders: [{ path: '/workspace', name: 'workspace' }], selectedPath: '/workspace' },
    canvas: {
      tabs: [{ type: 'chat', entityId: 'e2e2700-copy', label: 'Copy messages' }],
      activeTabIndex: 0,
    },
    chat: {
      conversationId: 'e2e2700-copy',
      messages: COPY_MESSAGES,
      isLoading: active,
      isStreaming: active,
    },
  };
}

test.describe('message copy @evidence', () => {
  test('copies each message on hover or keyboard focus and preserves table copy', async ({
    desktopPage,
    applyScenario,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await applyScenario(copyScenario());
    await assertMessageCopy(desktopPage, () =>
      desktopPage.evaluate(() => navigator.clipboard.readText())
    );
    await desktopPage.screenshot({ path: '.evidence/E2E-2700/browser-message-copy.png' });
  });

  test('withholds active answer copy and reports a clipboard failure without success', async ({
    desktopPage,
    applyScenario,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await applyScenario(copyScenario(true));
    await expect(desktopPage.getByRole('button', { name: 'Copy answer', exact: true })).toHaveCount(
      1
    );
    const prompt = desktopPage.getByRole('button', { name: 'Copy prompt', exact: true }).first();
    await desktopPage.evaluate(() => {
      const original = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = async () => {
        navigator.clipboard.writeText = original;
        throw new DOMException('Test clipboard rejection', 'NotAllowedError');
      };
    });
    await prompt.focus();
    await prompt.press('Enter');
    await expect(
      desktopPage.getByRole('alert').filter({ hasText: 'Could not copy' })
    ).toBeVisible();
    await expect(desktopPage.getByRole('status').filter({ hasText: 'Copied!' })).toHaveCount(0);
    await prompt.press('Enter');
    await expect
      .poll(() => desktopPage.evaluate(() => navigator.clipboard.readText()))
      .toBe(COPY_PROMPT);
    await expect(desktopPage.getByRole('alert').filter({ hasText: 'Could not copy' })).toHaveCount(
      0
    );
    await applyScenario(copyScenario());
    await expect(desktopPage.getByRole('button', { name: 'Copy answer', exact: true })).toHaveCount(
      2
    );
  });
});
