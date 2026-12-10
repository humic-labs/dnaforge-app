import { createMockTextResponse, expect, expandAIPanel, getAIInput, test } from './fixtures';
import { API_TIMEOUT, FAST_TIMEOUT } from './helpers/ai-test-helpers';

test.describe('Agent message queue', () => {
  test('@evidence idle submission enters the thread without appearing in the queue', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([createMockTextResponse('Done.')]);
    mockLLM.setResponseDelay(1200);

    await expandAIPanel(desktopPage);
    await desktopPage.evaluate(() => {
      const state = window as Window & {
        __idleQueueSeen?: string[];
        __idleQueueObserver?: MutationObserver;
      };
      state.__idleQueueSeen = [];
      state.__idleQueueObserver = new MutationObserver(() => {
        for (const row of document.querySelectorAll('[data-testid="queued-chat-message"]')) {
          state.__idleQueueSeen?.push(row.textContent ?? '');
        }
      });
      state.__idleQueueObserver.observe(document.body, { childList: true, subtree: true });
    });

    const input = await getAIInput(desktopPage);
    await input.fill('Start an idle turn.');
    await input.press('Enter');
    await expect(desktopPage.getByTestId('user-message')).toContainText('Start an idle turn.');
    await expect(desktopPage.getByTestId('assistant-message')).toContainText('Done.', {
      timeout: API_TIMEOUT,
    });
    const queueAppearances = await desktopPage.evaluate(() => {
      const state = window as Window & {
        __idleQueueSeen?: string[];
        __idleQueueObserver?: MutationObserver;
      };
      state.__idleQueueObserver?.disconnect();
      return state.__idleQueueSeen ?? [];
    });
    expect(queueAppearances).toEqual([]);
  });

  test('text Enter queues without interruption and natural completion drains FIFO', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([
      createMockTextResponse('This first answer completed naturally.'),
      createMockTextResponse('Queued answer one.'),
      createMockTextResponse('Queued answer two.'),
    ]);
    mockLLM.setResponseDelay(1200);

    await expandAIPanel(desktopPage);
    const input = await getAIInput(desktopPage);
    await input.fill('Start a slow analysis.');
    await input.press('Enter');

    await expect(desktopPage.getByTestId('ai-stop-button')).toBeVisible({
      timeout: FAST_TIMEOUT,
    });
    await expect(input).toBeEditable();

    await input.fill('Queued instruction one.');
    await input.press('Enter');
    await input.fill('Queued instruction two.');
    await input.press('Enter');

    const queued = desktopPage.getByTestId('queued-chat-message');
    await expect(queued).toHaveCount(2);
    await expect(queued.nth(0)).toContainText('Queued instruction one.');
    await expect(queued.nth(1)).toContainText('Queued instruction two.');
    await expect(desktopPage.getByText('Paused', { exact: false })).toHaveCount(0);
    await expect(desktopPage.getByTestId('ai-stop-button')).toBeVisible();

    const firstPromoted = desktopPage
      .getByTestId('user-message')
      .filter({ hasText: 'Queued instruction one.' });
    await expect(firstPromoted).toHaveCount(1, { timeout: API_TIMEOUT });
    const secondPromoted = desktopPage
      .getByTestId('user-message')
      .filter({ hasText: 'Queued instruction two.' });
    await expect(secondPromoted).toHaveCount(1, { timeout: API_TIMEOUT });
    await expect(queued).toHaveCount(0, {
      timeout: API_TIMEOUT,
    });
    const userMessages = desktopPage.getByTestId('user-message');
    await expect(userMessages).toHaveCount(3, { timeout: API_TIMEOUT });
    await expect(userMessages.nth(0)).toContainText('Start a slow analysis.');
    await expect(userMessages.nth(1)).toContainText('Queued instruction one.');
    await expect(userMessages.nth(2)).toContainText('Queued instruction two.');
    await expect(userMessages.nth(1)).toHaveAttribute('data-promoted-from-queue', 'true');
    await expect(userMessages.nth(2)).toHaveAttribute('data-promoted-from-queue', 'true');
    const assistantMessages = desktopPage.getByTestId('assistant-message');
    await expect(assistantMessages).toHaveCount(3, { timeout: API_TIMEOUT });
    await expect(assistantMessages.nth(0)).toContainText('This first answer completed naturally.');
    await expect(assistantMessages.nth(1)).toContainText('Queued answer one.');
    await expect(assistantMessages.nth(2)).toContainText('Queued answer two.');
  });

  test('queued-row control advances FIFO through the clicked target', async ({
    desktopPage,
    mockLLM,
  }) => {
    mockLLM.setNextResponses([
      createMockTextResponse('Clicked target completed.'),
      createMockTextResponse('Later queued turn completed.'),
    ]);
    mockLLM.setResponseDelay(1200);

    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios!.applyScenarioDev({
        canvas: {
          tabs: [{ type: 'chat', entityId: 'queue-advance', label: 'Queue advance' }],
          activeTabIndex: 0,
        },
        chat: {
          conversationId: 'queue-advance',
          isLoading: false,
          queuedMessages: [
            { id: 'queued-oldest', content: 'Older queued turn', createdAt: 1 },
            { id: 'queued-target', content: 'Clicked queued target', createdAt: 2 },
            { id: 'queued-later', content: 'Later queued turn', createdAt: 3 },
          ],
        },
      });
    });

    const queued = desktopPage.getByTestId('queued-chat-message');
    await expect(queued).toHaveCount(3);
    await queued.nth(1).getByTestId('advance-queued-message').click();
    await expect(desktopPage.getByTestId('ai-input')).toBeFocused();

    const userMessages = desktopPage.getByTestId('user-message');
    await expect(userMessages).toHaveCount(2, { timeout: API_TIMEOUT });
    await expect(userMessages.nth(0)).toContainText('Older queued turn');
    await expect(userMessages.nth(1)).toContainText('Clicked queued target');
    await expect(userMessages.nth(0)).toHaveAttribute('data-promoted-from-queue', 'true');
    await expect(userMessages.nth(1)).toHaveAttribute('data-promoted-from-queue', 'true');
    await expect(queued).toHaveCount(1);
    await expect(queued).toContainText('Later queued turn');
    await expect(desktopPage.getByTestId('ai-stop-button')).toBeVisible();

    await expect(queued).toHaveCount(0, { timeout: API_TIMEOUT });
    await expect(userMessages).toHaveCount(3, { timeout: API_TIMEOUT });
    await expect(userMessages.nth(2)).toContainText('Later queued turn');
    const assistantMessages = desktopPage.getByTestId('assistant-message');
    await expect(assistantMessages).toHaveCount(3, { timeout: API_TIMEOUT });
    await expect(assistantMessages.nth(0)).toContainText('[Stopped. Send a follow-up to resume.]');
    await expect(assistantMessages.nth(1)).not.toContainText(
      '[Stopped. Send a follow-up to resume.]'
    );
    await expect(desktopPage.getByTestId('ai-error')).toHaveCount(0);
  });

  test('@evidence queued rows retain the attached narrow stack geometry', async ({
    desktopPage,
  }) => {
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(async () => {
      await window.__scenarios!.applyScenarioDev({
        canvas: {
          tabs: [{ type: 'chat', entityId: 'queue-shape', label: 'Queue shape' }],
          activeTabIndex: 0,
        },
        chat: {
          conversationId: 'queue-shape',
          isLoading: true,
          messages: [{ id: 'active', role: 'user', content: 'Active turn', createdAt: 1 }],
          queuedMessages: [
            { id: 'queued-one', content: 'Queued one', createdAt: 2 },
            { id: 'queued-two', content: 'Queued two', createdAt: 3 },
          ],
        },
      });
    });

    const queued = desktopPage.getByTestId('queued-chat-message');
    const queueStack = desktopPage.getByTestId('queued-chat-stack');
    const composer = desktopPage.getByTestId('chat-composer');
    await expect(queued).toHaveCount(2);
    await expect
      .poll(async () => {
        const [queueBox, composerBox] = await Promise.all([
          queueStack.boundingBox(),
          composer.boundingBox(),
        ]);
        if (!queueBox || !composerBox) return null;
        return {
          leftInset: queueBox.x - composerBox.x,
          rightInset: composerBox.x + composerBox.width - (queueBox.x + queueBox.width),
          attachedGap: Math.abs(composerBox.y - (queueBox.y + queueBox.height)),
        };
      })
      .toEqual({ leftInset: 16, rightInset: 16, attachedGap: 0 });

    const readShape = (locator: typeof queueStack) =>
      locator.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          backgroundColor: style.backgroundColor,
          topLeftRadius: parseFloat(style.borderTopLeftRadius),
          topRightRadius: parseFloat(style.borderTopRightRadius),
          bottomLeftRadius: parseFloat(style.borderBottomLeftRadius),
          bottomRightRadius: parseFloat(style.borderBottomRightRadius),
        };
      });
    const [stackShape, topRowShape, bottomRowShape, composerShape] = await Promise.all([
      readShape(queueStack),
      readShape(queued.nth(0)),
      readShape(queued.nth(1)),
      readShape(composer),
    ]);
    expect(stackShape.backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(topRowShape.backgroundColor).toBe(composerShape.backgroundColor);
    expect(bottomRowShape.backgroundColor).toBe(composerShape.backgroundColor);
    expect(topRowShape.topLeftRadius).toBeGreaterThan(0);
    expect(topRowShape.topRightRadius).toBeGreaterThan(0);
    expect(topRowShape.bottomLeftRadius).toBe(0);
    expect(topRowShape.bottomRightRadius).toBe(0);
    expect(bottomRowShape.topLeftRadius).toBe(0);
    expect(bottomRowShape.topRightRadius).toBe(0);
    expect(bottomRowShape.bottomLeftRadius).toBe(0);
    expect(bottomRowShape.bottomRightRadius).toBe(0);
    expect(composerShape.topLeftRadius).toBeGreaterThan(0);
    expect(composerShape.topRightRadius).toBeGreaterThan(0);

    const readFocusedSeamLayering = (dark: boolean) =>
      desktopPage.evaluate((enableDark) => {
        document.documentElement.classList.toggle('dark', enableDark);
        const inputElement = document.querySelector<HTMLElement>('[data-testid="ai-input"]');
        const queueRow = document.querySelector<HTMLElement>('[data-testid="queued-chat-message"]');
        const composerElement = document.querySelector<HTMLElement>(
          '[data-testid="chat-composer"]'
        );
        if (!inputElement || !queueRow || !composerElement) return null;
        inputElement.focus();
        const queueStyle = getComputedStyle(queueRow);
        const composerStyle = getComputedStyle(composerElement);
        return {
          queueZIndex: queueStyle.zIndex,
          composerZIndex: composerStyle.zIndex,
          composerPosition: composerStyle.position,
          composerHasAccentRing: composerStyle.boxShadow.includes('48, 166, 111'),
        };
      }, dark);

    for (const dark of [false, true]) {
      await expect
        .poll(async () => {
          await desktopPage.bringToFront();
          return readFocusedSeamLayering(dark);
        })
        .toEqual({
          queueZIndex: 'auto',
          composerZIndex: '10',
          composerPosition: 'relative',
          composerHasAccentRing: true,
        });
    }
  });
});
