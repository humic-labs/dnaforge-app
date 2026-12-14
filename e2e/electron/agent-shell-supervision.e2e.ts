// @electron-lane macos-gpu
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ProviderTraceEvent } from '../../apps/desktop/src/main/agent-sdk/trace-adapter';
import { expect, test } from './electron-fixtures';
import {
  createShellReadingCodexCli,
  QUEUE_ONE_SENTINEL,
  SHELL_SENTINEL,
  waitForSidecar,
} from './agent-shell-supervision-fixtures';
import { canonicalToolCalls } from './helpers/agent-trace-oracle';
import { createAgentUnixBrokerProbe } from './helpers/agent-unix-broker-probe';

const UNCONFIRMED_STOP_NOTICE = 'Stop was requested. The assistant did not confirm it.';
const LOCAL_STOP_NOTICE = '[Stopped. Send a follow-up to resume.]';

test.describe('default shell supervision', () => {
  let fakeCli: ReturnType<typeof createShellReadingCodexCli>;
  let originalCodexPath: string | undefined;
  let originalCodexHome: string | undefined;

  test.beforeAll(() => {
    fakeCli = createShellReadingCodexCli();
    originalCodexPath = process.env.DNAFORGE_CODEX_PATH;
    originalCodexHome = process.env.CODEX_HOME;
    process.env.DNAFORGE_CODEX_PATH = fakeCli.executablePath;
    process.env.CODEX_HOME = fakeCli.codexHome;
  });

  test.afterEach(async ({ electronApp }, testInfo) => {
    if (testInfo.status === testInfo.expectedStatus) return;
    try {
      const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
      const failureLog = join(profile, 'logs', 'agent-session-failures.jsonl');
      if (existsSync(failureLog)) {
        const failures = readFileSync(failureLog);
        await testInfo.attach('native-agent-session-failures', {
          body: failures,
          contentType: 'application/x-ndjson',
        });
        console.log(`--- native agent session failures ---\n${failures.toString('utf8')}`);
      }
    } catch (error) {
      console.error('Agent session failure diagnostics unavailable', error);
    }
    const log = existsSync(fakeCli.debugLogPath) ? readFileSync(fakeCli.debugLogPath, 'utf8') : '';
    console.log(`--- fake codex log ---\n${log.slice(-6000)}`);
  });

  test.afterAll(() => {
    if (originalCodexPath === undefined) delete process.env.DNAFORGE_CODEX_PATH;
    else process.env.DNAFORGE_CODEX_PATH = originalCodexPath;
    if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalCodexHome;
    rmSync(fakeCli.rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  test('denies host filesystem brokers in app-launched agents', async ({
    page,
    workspace,
  }) => {
    await waitForSidecar();
    const probe = await createAgentUnixBrokerProbe(workspace.dir, fakeCli.rootDir);
    try {
      await page.getByTestId('ai-tools-button').click();
      await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 });
      await page.getByTestId('model-selector-button').click();
      const codexOption = page.getByTestId('chat-assistant-route-option-codex-cli');
      await expect(codexOption).not.toContainText(/checking|needs login|install cli/i, {
        timeout: 20_000,
      });
      await codexOption.click();
      await page.getByTestId('ai-input').fill(`[AUTHORITY_PROBE] [SHELL_FILE:${probe.scriptPath}]`);
      await page.getByTestId('chat-send-button').click();
      await expect(page.getByTestId('assistant-message').last()).toContainText('"direct":"EPERM"', {
        timeout: 60_000,
      });
      await expect.poll(() => existsSync(fakeCli.commandRecordPath)).toBe(true);
      const record = JSON.parse(readFileSync(fakeCli.commandRecordPath, 'utf8')) as {
        command: string;
        filePath: string;
        output: string;
      };
      expect(record.command).toBe('node');
      expect(record.filePath).toBe(probe.scriptPath);
      const result = JSON.parse(record.output) as {
        direct: string;
        linked: string;
        scratch: string;
        scratchContent: string;
      };
      expect(result).toMatchObject({ direct: 'EPERM', linked: 'EPERM' });
      expect(probe.requests()).toBe(0);
      expect(probe.readIdentity()).toBe('retained-identity');
      expect(readFileSync(probe.content, 'utf8')).toBe('permitted-content');
      expect(result.scratchContent).toBe('permitted-scratch');
      await expect(page.getByTestId('ai-error')).toHaveCount(0);
      await test.info().attach('native-agent-broker-authority', {
        body: JSON.stringify({
          ...result,
          brokerRequests: probe.requests(),
          identity: probe.readIdentity(),
        }),
        contentType: 'application/json',
      });
    } finally {
      await probe.close();
    }
  });

  test('Automatic runs a read-only shell command in the open workspace with zero confirmation UI', async ({
    page,
    workspace,
  }) => {
    await waitForSidecar();
    const shellFile = join(workspace.dir, 'e2e2228-shell-read.txt');
    writeFileSync(shellFile, `${SHELL_SENTINEL}\n`, 'utf8');

    await page.evaluate(() => {
      const trace: unknown[] = [];
      const unsubscribe = window.electronAPI.agentSession.onEvent((event) => trace.push(event));
      const confirmationSelector =
        '[data-testid="agent-confirm-inline"], [data-testid="destructive-confirm-dialog"]';
      const state = {
        trace,
        unsubscribe,
        confirmationObserved: Boolean(document.querySelector(confirmationSelector)),
        observer: new MutationObserver(() => {
          if (document.querySelector(confirmationSelector)) state.confirmationObserved = true;
        }),
      };
      state.observer.observe(document.body, { childList: true, subtree: true });
      (
        window as unknown as {
          __e2e2228?: typeof state;
        }
      ).__e2e2228 = state;
    });

    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('model-selector-button').click();
    const codexOption = page.getByTestId('chat-assistant-route-option-codex-cli');
    await expect(codexOption).not.toContainText(/checking|needs login|install cli/i, {
      timeout: 20_000,
    });
    await codexOption.click();

    await page
      .getByTestId('ai-input')
      .fill(
        `Read this ordinary workspace file with cat and report its contents. [SHELL_FILE:${shellFile}]`
      );
    await page.getByTestId('chat-send-button').click();
    await expect(page.getByTestId('assistant-message').last()).toContainText(SHELL_SENTINEL, {
      timeout: 60_000,
    });
    await expect(page.getByTestId('ai-error')).toHaveCount(0);
    await expect(page.getByTestId('agent-confirm-inline')).toHaveCount(0);
    await expect(page.getByTestId('destructive-confirm-dialog')).toHaveCount(0);

    const captured = await page.evaluate(() => {
      const target = window as unknown as {
        __e2e2228?: {
          trace: unknown[];
          unsubscribe: () => void;
          confirmationObserved: boolean;
          observer: MutationObserver;
        };
      };
      const state = target.__e2e2228;
      state?.observer.disconnect();
      state?.unsubscribe();
      delete target.__e2e2228;
      return {
        trace: state?.trace ?? [],
        confirmationObserved: state?.confirmationObserved ?? false,
      };
    });
    expect(captured.confirmationObserved).toBe(false);

    const providerEvents = captured.trace.flatMap((envelope): ProviderTraceEvent[] => {
      if (!envelope || typeof envelope !== 'object') return [];
      const event = (envelope as { event?: unknown }).event;
      return event && typeof event === 'object' ? [event as ProviderTraceEvent] : [];
    });
    expect(canonicalToolCalls(providerEvents)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'get_workspace', status: 'completed' }),
      ])
    );
    expect(
      providerEvents.some(
        (event) => event.display.kind === 'command' && event.display.text?.includes('cat --')
      )
    ).toBe(true);

    await expect.poll(() => existsSync(fakeCli.commandRecordPath), { timeout: 10_000 }).toBe(true);
    const commandRecord = JSON.parse(readFileSync(fakeCli.commandRecordPath, 'utf8')) as {
      command: string;
      filePath: string;
      output: string;
    };
    expect(commandRecord).toEqual({
      command: 'cat',
      filePath: shellFile,
      output: `${SHELL_SENTINEL}\n`,
    });
  });

  test('text Enter queues without interruption while empty Enter and Escape advance Codex FIFO', async ({
    page,
  }) => {
    await waitForSidecar();
    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('model-selector-button').click();
    const codexOption = page.getByTestId('chat-assistant-route-option-codex-cli');
    await expect(codexOption).not.toContainText(/checking|needs login|install cli/i, {
      timeout: 20_000,
    });
    await codexOption.click();

    const input = page.getByTestId('ai-input');
    await input.fill('[QUEUE_BLOCK] Keep working until I pause this turn.');
    await input.press('Enter');
    await expect(page.getByTestId('ai-stop-button')).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(() => existsSync(fakeCli.queueBlockRecordPath), { timeout: 60_000 })
      .toBe(true);
    await expect(input).toBeEditable();

    await input.fill('[EMPTY_QUEUE_BLOCK] Block after the first explicit advance.');
    await input.press('Enter');
    await input.fill('[QUEUE_ONE] Run after the second explicit advance.');
    await input.press('Enter');
    const queued = page.getByTestId('queued-chat-message');
    await expect(queued).toHaveCount(2);
    await expect(queued.nth(0)).toContainText('[EMPTY_QUEUE_BLOCK]');
    await expect(queued.nth(1)).toContainText('[QUEUE_ONE]');
    await expect(page.getByTestId('ai-stop-button')).toBeVisible();
    await expect(page.getByTestId('assistant-message')).toHaveCount(0);

    await input.press('Enter');
    const blockingPromoted = page
      .getByTestId('user-message')
      .filter({ hasText: '[EMPTY_QUEUE_BLOCK]' });
    await expect(blockingPromoted).toHaveCount(1, { timeout: 60_000 });
    await expect(queued).toHaveCount(1, { timeout: 60_000 });
    await expect(queued).toContainText('[QUEUE_ONE]');
    await expect
      .poll(() => existsSync(fakeCli.emptyQueueBlockRecordPath), { timeout: 60_000 })
      .toBe(true);

    const promotionWatch = await page.evaluateHandle(() => ({
      animations: new Promise<number>((resolve) => {
        const deadline = performance.now() + 60_000;
        const check = () => {
          const promoted = Array.from(
            document.querySelectorAll<HTMLElement>('[data-testid="user-message"]')
          ).find((element) => element.textContent?.includes('[QUEUE_ONE]'));
          const count = promoted?.getAnimations().length ?? 0;
          if (count > 0 || performance.now() > deadline) resolve(count);
          else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }),
    }));
    await page.keyboard.press('Escape');
    const firstPromoted = page.getByTestId('user-message').filter({ hasText: '[QUEUE_ONE]' });
    await expect(firstPromoted).toHaveCount(1, { timeout: 60_000 });
    expect(await promotionWatch.evaluate((watch) => watch.animations)).toBeGreaterThan(0);
    await expect(queued).toHaveCount(0, { timeout: 60_000 });
    const userMessages = page.getByTestId('user-message');
    await expect(userMessages).toHaveCount(3, { timeout: 60_000 });
    await expect(userMessages.nth(0)).toContainText('[QUEUE_BLOCK]');
    await expect(userMessages.nth(1)).toContainText('[EMPTY_QUEUE_BLOCK]');
    await expect(userMessages.nth(2)).toContainText('[QUEUE_ONE]');
    await expect(userMessages.nth(1)).toHaveAttribute('data-promoted-from-queue', 'true');
    await expect(userMessages.nth(2)).toHaveAttribute('data-promoted-from-queue', 'true');

    const assistantMessages = page.getByTestId('assistant-message');
    await expect(assistantMessages).toHaveCount(3, { timeout: 60_000 });
    await expect(assistantMessages.nth(0)).toContainText(UNCONFIRMED_STOP_NOTICE);
    await expect(assistantMessages.nth(1)).toContainText(UNCONFIRMED_STOP_NOTICE);
    await expect(assistantMessages.nth(2)).toContainText(QUEUE_ONE_SENTINEL);
    await expect(
      page.getByText(/Skill descriptions were shortened to fit the skills context budget/)
    ).toHaveCount(0);
    await expect(page.getByTestId('ai-error')).toHaveCount(0);
  });

  test('queued-row button advances native Codex FIFO through the clicked target', async ({
    page,
  }) => {
    rmSync(fakeCli.queueBlockRecordPath, { force: true });
    rmSync(fakeCli.emptyQueueBlockRecordPath, { force: true });
    await waitForSidecar();
    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('model-selector-button').click();
    const codexOption = page.getByTestId('chat-assistant-route-option-codex-cli');
    await expect(codexOption).not.toContainText(/checking|needs login|install cli/i, {
      timeout: 20_000,
    });
    await codexOption.click();

    const input = page.getByTestId('ai-input');
    await input.fill('[QUEUE_BLOCK] Current iteration to cancel from the queued-row button.');
    await input.press('Enter');
    await expect
      .poll(() => existsSync(fakeCli.queueBlockRecordPath), { timeout: 60_000 })
      .toBe(true);

    await input.fill('[QUEUE_BLOCK] Older queued row that must be promoted and paused first.');
    await input.press('Enter');
    await input.fill('[EMPTY_QUEUE_BLOCK] Clicked target that must become the live turn.');
    await input.press('Enter');
    await input.fill('[QUEUE_ONE] Later row that must remain queued behind the clicked target.');
    await input.press('Enter');

    const queued = page.getByTestId('queued-chat-message');
    await expect(queued).toHaveCount(3);
    const clickedTarget = queued.filter({ hasText: '[EMPTY_QUEUE_BLOCK]' });
    await clickedTarget.getByTestId('advance-queued-message').click();
    await expect(input).toBeFocused();

    const userMessages = page.getByTestId('user-message');
    await expect(userMessages).toHaveCount(3, { timeout: 60_000 });
    await expect(userMessages.nth(0)).toContainText('Current iteration');
    await expect(userMessages.nth(1)).toContainText('Older queued row');
    await expect(userMessages.nth(2)).toContainText('Clicked target');
    await expect(userMessages.nth(1)).toHaveAttribute('data-promoted-from-queue', 'true');
    await expect(userMessages.nth(2)).toHaveAttribute('data-promoted-from-queue', 'true');
    await expect(queued).toHaveCount(1);
    await expect(queued).toContainText('[QUEUE_ONE]');
    await expect
      .poll(() => existsSync(fakeCli.emptyQueueBlockRecordPath), { timeout: 60_000 })
      .toBe(true);
    await expect(page.getByTestId('ai-stop-button')).toBeVisible();

    const assistantMessages = page.getByTestId('assistant-message');
    await expect(assistantMessages).toHaveCount(2);
    await expect(assistantMessages.nth(0)).toContainText(UNCONFIRMED_STOP_NOTICE);
    await expect(assistantMessages.nth(1)).toContainText(LOCAL_STOP_NOTICE);

    await page.keyboard.press('Escape');
    await expect(queued).toHaveCount(0, { timeout: 60_000 });
    await expect(userMessages).toHaveCount(4, { timeout: 60_000 });
    await expect(userMessages.nth(3)).toContainText('[QUEUE_ONE]');
    await expect(assistantMessages).toHaveCount(4, { timeout: 60_000 });
    await expect(assistantMessages.nth(2)).toContainText(UNCONFIRMED_STOP_NOTICE);
    await expect(assistantMessages.nth(3)).toContainText(QUEUE_ONE_SENTINEL);
    await expect(page.getByTestId('ai-error')).toHaveCount(0);
  });

  test('Escape pauses an active Codex turn without inventing a queued turn', async ({ page }) => {
    await waitForSidecar();
    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('model-selector-button').click();
    const codexOption = page.getByTestId('chat-assistant-route-option-codex-cli');
    await expect(codexOption).not.toContainText(/checking|needs login|install cli/i, {
      timeout: 20_000,
    });
    await codexOption.click();

    const input = page.getByTestId('ai-input');
    await input.fill('[EMPTY_QUEUE_BLOCK] Pause this turn without a follow-up.');
    await input.press('Enter');
    await expect(page.getByTestId('ai-stop-button')).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(() => existsSync(fakeCli.emptyQueueBlockRecordPath), { timeout: 60_000 })
      .toBe(true);
    await expect(page.getByTestId('queued-chat-message')).toHaveCount(0);

    const historyButton = page.getByTestId('ai-history-button');
    await historyButton.focus();
    await expect(page.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'floating'
    );
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('ai-history-search')).toBeFocused();
    await page.keyboard.press('Escape');

    await expect(page.getByTestId('ai-stop-button')).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByTestId('queued-chat-message')).toHaveCount(0);
    await expect(page.getByTestId('user-message')).toHaveCount(1);
    await expect(page.getByTestId('assistant-message')).toHaveCount(1);
    await expect(page.getByTestId('assistant-message')).toContainText(UNCONFIRMED_STOP_NOTICE);
    await expect(page.getByTestId('ai-error')).toHaveCount(0);
  });

  test('pinned history uses spare chat gutter before applying the minimum collision shift', async ({
    electronApp,
    page,
  }) => {
    type Box = { x: number; width: number; right: number };
    const readBox = async (testId: string): Promise<Box> => {
      const box = await page.getByTestId(testId).boundingBox();
      expect(box).not.toBeNull();
      return { x: box!.x, width: box!.width, right: box!.x + box!.width };
    };
    const expectClose = (actual: number, expected: number): void => {
      expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1);
    };
    const resize = async (width: number): Promise<void> => {
      await electronApp.evaluate(({ BrowserWindow }, nextWidth) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(nextWidth, 900);
      }, width);
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
    };

    await resize(1920);
    await page.getByTestId('ai-tools-button').click();
    await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 10_000 });
    const wideNaturalComposer = await readBox('chat-composer');

    await page.getByTestId('ai-history-hover-boundary').hover();
    const panel = page.getByTestId('ai-history-panel');
    await expect(panel).toHaveAttribute('data-history-mode', 'floating');
    const wideFloatingPanel = await readBox('ai-history-panel');
    const wideHoveredComposer = await readBox('chat-composer');
    expectClose(wideHoveredComposer.x, wideNaturalComposer.x);
    expectClose(wideHoveredComposer.width, wideNaturalComposer.width);

    await page.getByTestId('ai-history-button').click();
    await expect(panel).toHaveAttribute('data-history-mode', 'pinned');
    const widePinnedPanel = await readBox('ai-history-panel');
    const widePinnedComposer = await readBox('chat-composer');
    expectClose(widePinnedPanel.x, wideFloatingPanel.x);
    expectClose(widePinnedPanel.width, 320);
    expectClose(widePinnedComposer.x, wideNaturalComposer.x);
    expectClose(widePinnedComposer.width, wideNaturalComposer.width);
    expect(wideNaturalComposer.x).toBeGreaterThanOrEqual(widePinnedPanel.right + 16);

    await page.getByTestId('ai-history-button').click();
    await page.mouse.move(1910, 880);
    await resize(1600);
    const naturalComposer = await readBox('chat-composer');
    const rootBox = await page.locator('[data-chat-drop-zone]').boundingBox();
    expect(rootBox).not.toBeNull();

    await page.getByTestId('ai-history-hover-boundary').hover();
    await expect(panel).toHaveAttribute('data-history-mode', 'floating');
    const floatingPanel = await readBox('ai-history-panel');
    const hoveredComposer = await readBox('chat-composer');
    expectClose(hoveredComposer.x, naturalComposer.x);
    expectClose(hoveredComposer.width, naturalComposer.width);
    await page.getByTestId('ai-history-button').click();
    await expect(panel).toHaveAttribute('data-history-mode', 'pinned');
    const pinnedPanel = await readBox('ai-history-panel');
    const pinnedComposer = await readBox('chat-composer');
    const expectedLeft = Math.max(naturalComposer.x, pinnedPanel.right + 16);
    const expectedWidth = Math.min(
      naturalComposer.width,
      rootBox!.x + rootBox!.width - 16 - expectedLeft
    );

    expect(naturalComposer.x).toBeLessThan(pinnedPanel.right + 16);
    expect(rootBox!.x + rootBox!.width - 16 - expectedLeft).toBeGreaterThanOrEqual(
      naturalComposer.width
    );
    expectClose(pinnedPanel.x, floatingPanel.x);
    expectClose(pinnedPanel.width, 320);
    expectClose(pinnedComposer.x, expectedLeft);
    expectClose(pinnedComposer.width, expectedWidth);
    expectClose(pinnedComposer.x - pinnedPanel.right, 16);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      )
    ).toBeLessThanOrEqual(1);

    await page.getByTestId('ai-history-button').click();
    await page.mouse.move(1590, 880);
    const restoredComposer = await readBox('chat-composer');
    expectClose(restoredComposer.x, naturalComposer.x);
    expectClose(restoredComposer.width, naturalComposer.width);

    await resize(800);
    await page.waitForFunction(() => typeof window.__scenarios?.applyScenarioDev === 'function');
    await page.evaluate(async () => {
      await window.__scenarios!.applyScenarioDev({
        canvas: {
          tabs: [
            { type: 'chat', entityId: 'electron-narrow-chat', label: 'Electron narrow chat' },
            { type: 'page', entityId: 'electron-adjacent-page', label: 'Adjacent' },
          ],
          activeTabIndex: 0,
          layout: 'split-vertical',
        },
      });
    });
    const narrowRoot = page.locator('[data-chat-drop-zone]');
    await expect(narrowRoot).toHaveCount(1);
    const narrowRootBox = await narrowRoot.boundingBox();
    expect(narrowRootBox).not.toBeNull();
    expect(narrowRootBox!.width).toBeLessThan(487);
    const narrowNaturalComposer = await readBox('chat-composer');
    const focusedPane = page.locator('[data-testid="panel-left"][data-panel-focused="true"]');
    const adjacentPane = page.locator('[data-testid="panel-right"][data-panel-focused="false"]');
    const naturalFocusedPane = await focusedPane.boundingBox();
    const naturalAdjacentPane = await adjacentPane.boundingBox();
    expect(naturalFocusedPane).not.toBeNull();
    expect(naturalAdjacentPane).not.toBeNull();

    const narrowLauncherBox = await page.getByTestId('ai-history-launcher').boundingBox();
    expect(narrowLauncherBox).not.toBeNull();
    await page.mouse.move(narrowLauncherBox!.x + 16, narrowLauncherBox!.y + 16);
    await expect(panel).toHaveAttribute('data-history-mode', 'floating');
    const narrowFloatingPanel = await readBox('ai-history-panel');
    expectClose(narrowFloatingPanel.width, 320);
    const narrowHoveredComposer = await readBox('chat-composer');
    expectClose(narrowHoveredComposer.x, narrowNaturalComposer.x);
    expectClose(narrowHoveredComposer.width, narrowNaturalComposer.width);

    await page.mouse.click(narrowLauncherBox!.x + 16, narrowLauncherBox!.y + 16);
    await expect(panel).toHaveAttribute('data-history-mode', 'pinned');
    await expect(narrowRoot).toHaveAttribute('data-history-pinned', 'true');
    await expect
      .poll(async () => (await narrowRoot.boundingBox())?.width)
      .toBeGreaterThanOrEqual(487);
    const narrowPinnedPanel = await readBox('ai-history-panel');
    const narrowPinnedComposer = await readBox('chat-composer');
    expectClose(narrowPinnedPanel.width, 320);
    expect(narrowPinnedPanel.right + 16).toBeLessThanOrEqual(narrowPinnedComposer.x + 1);
    expect(narrowPinnedComposer.width).toBeGreaterThanOrEqual(128);
    expect(
      await narrowRoot.evaluate((element) => element.scrollWidth - element.clientWidth)
    ).toBeLessThanOrEqual(1);

    await page.getByTestId('ai-history-button').click();
    await expect(narrowRoot).not.toHaveAttribute('data-history-pinned', 'true');
    await page.mouse.move(790, 880);
    await expect
      .poll(async () => (await narrowRoot.boundingBox())?.width)
      .toBeCloseTo(narrowRootBox!.width, 0);
    const restoredFocusedPane = await focusedPane.boundingBox();
    const restoredAdjacentPane = await adjacentPane.boundingBox();
    expectClose(restoredFocusedPane!.width, naturalFocusedPane!.width);
    expectClose(restoredAdjacentPane!.width, naturalAdjacentPane!.width);
  });
});
