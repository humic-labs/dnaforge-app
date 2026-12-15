import {
  test,
  expect,
  createMockTextResponse,
  sendAIMessage,
  expandAIPanel,
  FAST_TIMEOUT,
  API_TIMEOUT,
} from './fixtures';

test.describe('History Sidebar — actions', () => {
  test('keyboard focus can peek, pin, and collapse history without losing the toggle', async ({
    desktopPage,
  }) => {
    await desktopPage.setViewportSize({ width: 1600, height: 720 });
    await expandAIPanel(desktopPage);
    const button = desktopPage.getByTestId('ai-history-button');
    const panel = desktopPage.getByTestId('ai-history-panel');
    const composerBefore = await desktopPage.getByTestId('chat-composer').boundingBox();

    await button.focus();
    await expect(panel).toHaveAttribute('data-history-mode', 'floating');
    await expect(button).toBeFocused();
    const composerDuringFocusPeek = await desktopPage.getByTestId('chat-composer').boundingBox();
    expect(composerDuringFocusPeek).toEqual(composerBefore);

    await desktopPage.keyboard.press('Tab');
    await expect(desktopPage.getByTestId('ai-history-search')).toBeFocused();
    await desktopPage.mouse.move(1590, 700);
    await expect(panel).toHaveAttribute('data-history-mode', 'floating');
    await desktopPage.keyboard.press('Shift+Tab');
    await expect(button).toBeFocused();

    await desktopPage.keyboard.press('Escape');
    await expect(panel).not.toBeVisible();
    await expect(button).toBeFocused();

    await desktopPage.keyboard.press('Enter');
    await expect(panel).toHaveAttribute('data-history-mode', 'pinned');
    await expect(button).toBeFocused();

    await desktopPage.keyboard.press('Enter');
    await expect(panel).not.toBeVisible();
    await expect(button).toBeFocused();

    await desktopPage.mouse.move(1590, 700);
    await desktopPage.getByTestId('ai-input').focus();
    await button.focus();
    await expect(panel).toHaveAttribute('data-history-mode', 'floating');
    await desktopPage.keyboard.press('Tab');
    await desktopPage.mouse.move(1590, 700);
    await expect(panel).toHaveAttribute('data-history-mode', 'floating');
    await expect(desktopPage.getByTestId('ai-history-search')).toBeFocused();
  });

  test('conversation appears in history after sending a message', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([createMockTextResponse('Hi there!')]);

    await sendAIMessage(
      desktopPage,
      'Explain this deliberately long conversation title without collapsing the history hover target'
    );

    await expect(desktopPage.locator('[data-testid="assistant-message"]')).toHaveCount(1, {
      timeout: API_TIMEOUT,
    });

    const launcher = desktopPage.getByTestId('ai-history-launcher');
    const launcherBox = await launcher.boundingBox();
    expect(launcherBox).not.toBeNull();
    const historyButton = desktopPage.getByTestId('ai-history-button');
    const historyButtonBox = await historyButton.boundingBox();
    expect(historyButtonBox).not.toBeNull();
    expect(historyButtonBox!.width).toBeGreaterThanOrEqual(32);
    expect(historyButtonBox!.height).toBeGreaterThanOrEqual(32);
    await historyButton.hover();
    await expect(desktopPage.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'floating'
    );
    await expect(desktopPage.getByTestId('ai-history-panel')).toBeVisible();

    await desktopPage.getByTestId('ai-history-button').click();

    await expect(desktopPage.locator('[data-testid="conversation-item"]')).toHaveCount(1, {
      timeout: FAST_TIMEOUT,
    });
  });
});
