// @electron-lane linux

import type { ElectronApplication, Page } from '@playwright/test';
import type { useCanvasStore } from '../../apps/desktop/src/features/canvas/store';
import { expect, test } from './electron-fixtures';
import { applyProviderConfig, createTextSSE, sendWhenReady } from './helpers/ai-tool-call-mock';

type HistoryRow = { id: string; title: string; pinned: number; title_locked: number };
type Summary = { id: string; title: string; pinned: boolean };
type ActionState = {
  conversations: Summary[];
  currentConversationId: string | null;
  loadConversations: () => Promise<void>;
  renameConversation: (id: string, title: string) => Promise<void>;
  togglePin: (id: string) => Promise<void>;
};
type HistoryWindow = {
  electronAPI: {
    db: {
      execute: (sql: string, params?: unknown[]) => Promise<{ changes: number }>;
      select: <T>(sql: string, params?: unknown[]) => Promise<T>;
    };
  };
  __chatStore: { getState: () => ActionState };
  __test: {
    getCanvasStore: () => Pick<
      ReturnType<typeof useCanvasStore.getState>,
      'openChatTab' | 'panels' | 'focusedPanelId' | 'splitPanel' | 'focusPanel'
    >;
  };
  __historyActionsPending?: Promise<PromiseSettledResult<void>[]>;
  __h2TitleTransport?: { requests: string[]; release: () => void; restore: () => void };
};
type FaultKind = 'rename' | 'pin';
type FaultCounts = { rename: number; pin: number; pending: number };
type FaultControl = { counts: () => FaultCounts; release: () => void; restore: () => void };
type TitleObservation = {
  counts: () => { calls: number; changes: number | null; pending: number };
  restore: () => void;
};

async function seedHistory(page: Page): Promise<[string, string]> {
  const ids = await page.evaluate(async () => {
    const app = window as unknown as HistoryWindow;
    const ids: [string, string] = [crypto.randomUUID(), crypto.randomUUID()];
    for (const [index, id] of ids.entries()) {
      await app.electronAPI.db.execute(
        'INSERT INTO conversations (id, title, workspace_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        [id, index === 0 ? 'H2 confirmed A' : 'H2 confirmed B', null, 1, 2 - index]
      );
      await app.electronAPI.db.execute(
        'INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
        [crypto.randomUUID(), id, 'user', `Synthetic H2 transcript ${index}`, 1]
      );
    }
    await app.__chatStore.getState().loadConversations();
    app.__test.getCanvasStore().openChatTab(ids[0]);
    return ids;
  });
  await expect(page.getByTestId('ai-history-button')).toBeVisible();
  await revealHistory(page);
  return ids;
}

async function revealHistory(page: Page) {
  try {
    const toggle = page.getByTestId('ai-history-button');

    await expect(toggle).toBeVisible();
    if (!(await page.getByTestId('ai-history-panel').isVisible())) {
      await toggle.click();
    }
    await expect(page.getByTestId('ai-history-panel')).toBeVisible();
  } catch (error) {
    await page
      .evaluate(() => {
        const app = window as unknown as HistoryWindow;
        const canvas = app.__test?.getCanvasStore();
        const panel = canvas?.focusedPanelId ? canvas.panels[canvas.focusedPanelId] : null;
        const activeTab = panel?.tabs.find((tab) => tab.id === panel.activeTabId);
        const workspace = document.querySelector('[data-testid="explorer-workspace-surface"]');
        const chatSurfaces = Array.from(
          document.querySelectorAll<HTMLElement>('[data-testid="full-chat-view"]')
        );
        return {
          readyState: document.readyState,
          panelCount: Object.keys(canvas?.panels ?? {}).length,
          focusedPanelPresent: Boolean(panel),
          focusedTabType: activeTab?.type ?? null,
          focusedChatMatchesCurrent:
            activeTab?.type === 'chat' &&
            activeTab.entityId === app.__chatStore?.getState().currentConversationId,
          workspacePresent: Boolean(workspace),
          workspaceHidden: workspace?.getAttribute('aria-hidden') === 'true',
          workspaceInert: workspace?.hasAttribute('inert') ?? false,
          launcherCount: document.querySelectorAll('[data-testid="ai-history-launcher"]').length,
          toggleCount: document.querySelectorAll('[data-testid="ai-history-button"]').length,
          historyPanelCount: document.querySelectorAll('[data-testid="ai-history-panel"]').length,
          chatSurfaceCount: chatSurfaces.length,
          chatSurfaces: chatSurfaces.slice(0, 8).map((surface) => ({
            connected: surface.isConnected,
            positiveWidth: surface.getBoundingClientRect().width > 0,
            positiveHeight: surface.getBoundingClientRect().height > 0,
            focusedPane:
              surface.closest('[data-panel-focused]')?.getAttribute('data-panel-focused') ===
              'true',
            pinnedLayout: surface.getAttribute('data-history-pinned') === 'true',
          })),
        };
      })
      .then((availability) =>
        test.info().attach('history-availability', {
          contentType: 'application/json',
          body: JSON.stringify(availability, null, 2),
        })
      )
      .catch(() => undefined);
    throw error;
  }
}

function row(page: Page, id: string) {
  return page.locator(`[data-testid="conversation-item"][data-conversation-id="${id}"]`);
}

async function readRows(page: Page, ids: string[]): Promise<HistoryRow[]> {
  return page.evaluate(async (wanted) => {
    const app = window as unknown as HistoryWindow;
    return app.electronAPI.db.select<HistoryRow[]>(
      `SELECT id, title, pinned, title_locked FROM conversations WHERE id IN (${wanted.map(() => '?').join(',')}) ORDER BY id`,
      wanted
    );
  }, ids);
}

async function readLocal(page: Page, ids: string[]): Promise<Summary[]> {
  return page.evaluate(
    (wanted) =>
      (window as unknown as HistoryWindow).__chatStore
        .getState()
        .conversations.filter((c) => wanted.includes(c.id))
        .map(({ id, title, pinned }) => ({ id, title, pinned }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    ids
  );
}

async function expectDurableAndLocal(page: Page, ids: string[]) {
  const native = await readRows(page, ids);
  expect(await readLocal(page, ids)).toEqual(
    native.map(({ id, title, pinned }) => ({ id, title, pinned: pinned === 1 }))
  );
  return native;
}

async function reloadHistory(page: Page, id: string) {
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  await page.waitForFunction(() =>
    Boolean(
      (window as unknown as HistoryWindow).__chatStore &&
      (window as unknown as HistoryWindow).__test
    )
  );
  await page.evaluate(async (conversationId) => {
    const app = window as unknown as HistoryWindow;
    await app.__chatStore.getState().loadConversations();
    app.__test.getCanvasStore().openChatTab(conversationId);
  }, id);
  await revealHistory(page);
  await expect(page.getByTestId('ai-history-content')).toHaveAttribute(
    'data-history-read-status',
    'ready'
  );
}

async function refuseNativeWrite(app: ElectronApplication, id: string, kind: FaultKind) {
  await app.evaluate(
    ({ ipcMain }, input) => {
      type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
      const host = globalThis as unknown as {
        __historyActionRefusal?: {
          id: string;
          kinds: Set<FaultKind>;
          restore: () => void;
        };
      };
      if (host.__historyActionRefusal) {
        if (host.__historyActionRefusal.id !== input.id)
          throw new Error('H2 native refusal already installed for another conversation');
        host.__historyActionRefusal.kinds.add(input.kind);
        return;
      }
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const originals = new Map<string, Handler>();
      for (const channel of ['db:execute', 'db:toggleConversationPinned']) {
        const handler = handlers.get(channel);
        if (handler) originals.set(channel, handler);
      }
      if (!originals.has('db:execute')) throw new Error('Native db:execute handler unavailable');
      const classify = (channel: string, args: unknown[]): FaultKind | null => {
        if (channel === 'db:toggleConversationPinned') return args[0] === input.id ? 'pin' : null;
        const [sql, params] = args;
        if (typeof sql !== 'string' || !Array.isArray(params) || params.at(-1) !== input.id)
          return null;
        if (/UPDATE conversations SET title = .*title_locked = 1/.test(sql)) return 'rename';
        return /UPDATE conversations SET pinned =/.test(sql) ? 'pin' : null;
      };
      const kinds = new Set<FaultKind>([input.kind]);
      for (const [channel, original] of originals) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, ...args: unknown[]) => {
          const kind = classify(channel, args);
          if (kind && kinds.has(kind)) throw new Error('Synthetic H2 write refused');
          return original(event, ...args);
        });
      }
      host.__historyActionRefusal = {
        id: input.id,
        kinds,
        restore: () => {
          for (const [channel, original] of originals) {
            ipcMain.removeHandler(channel);
            ipcMain.handle(channel, original);
          }
          delete host.__historyActionRefusal;
        },
      };
    },
    { id, kind }
  );
}

async function clearNativeRefusal(app: ElectronApplication, kind: FaultKind) {
  await app.evaluate((_, action) => {
    const fault = (
      globalThis as unknown as {
        __historyActionRefusal?: { kinds: Set<FaultKind>; restore: () => void };
      }
    ).__historyActionRefusal;
    if (!fault || !fault.kinds.delete(action)) return;
    if (fault.kinds.size === 0) fault.restore();
  }, kind);
}

async function holdNativeWrites(
  app: ElectronApplication,
  id: string,
  kinds: FaultKind[],
  afterWrite = true
) {
  await app.evaluate(
    ({ ipcMain }, input) => {
      type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
      const host = globalThis as unknown as { __historyActionFault?: FaultControl };
      if (host.__historyActionFault) throw new Error('H2 native fault already installed');
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const originals = new Map<string, Handler>();
      for (const channel of ['db:execute', 'db:toggleConversationPinned']) {
        const handler = handlers.get(channel);
        if (handler) originals.set(channel, handler);
      }
      if (!originals.has('db:execute')) throw new Error('Native db:execute handler unavailable');
      const classify = (channel: string, args: unknown[]): FaultKind | null => {
        if (channel === 'db:toggleConversationPinned') return args[0] === input.id ? 'pin' : null;
        const [sql, params] = args;
        if (typeof sql !== 'string' || !Array.isArray(params) || params.at(-1) !== input.id)
          return null;
        if (/UPDATE conversations SET title = .*title_locked = 1/.test(sql)) return 'rename';
        return /UPDATE conversations SET pinned =/.test(sql) ? 'pin' : null;
      };
      const counts: FaultCounts = { rename: 0, pin: 0, pending: 0 };
      let release!: () => void;
      const gate = new Promise<void>((done) => {
        release = done;
      });
      for (const [channel, original] of originals) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async (event, ...args: unknown[]) => {
          const kind = classify(channel, args);
          if (!kind || !input.kinds.includes(kind)) return original(event, ...args);
          counts[kind] += 1;
          if (counts[kind] !== 1) return original(event, ...args);
          counts.pending += 1;
          try {
            if (!input.afterWrite) {
              await gate;
              return await original(event, ...args);
            }
            const result = await original(event, ...args);
            await gate;
            return result;
          } finally {
            counts.pending -= 1;
          }
        });
      }
      host.__historyActionFault = {
        counts: () => ({ ...counts }),
        release,
        restore: () => {
          if (counts.pending !== 0) throw new Error('H2 write is still pending');
          for (const [channel, original] of originals) {
            ipcMain.removeHandler(channel);
            ipcMain.handle(channel, original);
          }
          delete host.__historyActionFault;
        },
      };
    },
    { id, kinds, afterWrite }
  );
}

async function faultCounts(app: ElectronApplication) {
  return app.evaluate(() => {
    const control = (globalThis as unknown as { __historyActionFault?: FaultControl })
      .__historyActionFault;
    if (!control) throw new Error('H2 native fault missing');
    return control.counts();
  });
}

async function releaseWrites(app: ElectronApplication) {
  await app.evaluate(() =>
    (
      globalThis as unknown as { __historyActionFault?: FaultControl }
    ).__historyActionFault?.release()
  );
}

async function restoreWrites(app: ElectronApplication) {
  await releaseWrites(app);
  await expect.poll(async () => (await faultCounts(app)).pending).toBe(0);
  await app.evaluate(() =>
    (
      globalThis as unknown as { __historyActionFault?: FaultControl }
    ).__historyActionFault?.restore()
  );
}

async function awaitSharedActions(page: Page) {
  return page.evaluate(async () => {
    const pending = (window as unknown as HistoryWindow).__historyActionsPending;
    if (!pending) throw new Error('H2 accepted action promises missing');
    return (await pending).map((result) => result.status);
  });
}

test.describe('History action recovery and ownership (H2)', () => {
  test('restoring pinned History waits for its launcher without collapsing the restored sidebar', async ({
    page,
  }) => {
    const [a, b] = await seedHistory(page);
    await expect(page.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'pinned'
    );
    const chatPanelId = await page.evaluate((id) => {
      const canvas = (window as unknown as HistoryWindow).__test.getCanvasStore();
      const owner = Object.entries(canvas.panels).find(([, panel]) =>
        panel.tabs.some((tab) => tab.type === 'chat' && tab.entityId === id)
      );
      if (!owner) throw new Error('Synthetic H2 chat pane missing');
      canvas.splitPanel(owner[0], 'vertical');
      return owner[0];
    }, a);
    expect(
      await page.evaluate(
        (ownerId) =>
          (window as unknown as HistoryWindow).__test.getCanvasStore().focusedPanelId === ownerId,
        chatPanelId
      )
    ).toBe(false);
    await expect(page.getByTestId('ai-history-button')).toHaveCount(1);
    await expect(page.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'pinned'
    );
    await revealHistory(page);
    await page.evaluate((ownerId) => {
      (window as unknown as HistoryWindow).__test.getCanvasStore().focusPanel(ownerId);
    }, chatPanelId);
    await expect(page.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'pinned'
    );
    await expect(page.getByTestId('ai-history-button')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Synthetic H2 transcript 0', { exact: true })).toBeVisible();
    const beforeReload = await expectDurableAndLocal(page, [a, b]);
    await reloadHistory(page, a);
    await expect(page.getByTestId('ai-history-panel')).toHaveAttribute(
      'data-history-mode',
      'pinned'
    );
    expect(await expectDurableAndLocal(page, [a, b])).toEqual(beforeReload);
  });

  test('native rename and pin refusal retain confirmed state and recover through visible Retry and reload', async ({
    page,
    electronApp,
  }) => {
    const [a, b] = await seedHistory(page);
    try {
      await refuseNativeWrite(electronApp, a, 'rename');
      await row(page, a).hover();
      await row(page, a).getByTestId('ai-rename-button').click();
      await row(page, a).getByTestId('ai-rename-input').fill('H2 intended manual title');
      await row(page, a).getByTestId('ai-rename-input').press('Enter');
      await expect(row(page, a).getByRole('alert')).toContainText("Couldn't rename this chat");
      await expect(row(page, a).getByTestId('ai-rename-input')).toHaveValue(
        'H2 intended manual title'
      );
      expect((await readRows(page, [a]))[0]).toMatchObject({
        title: 'H2 confirmed A',
        title_locked: 0,
      });
      await expectDurableAndLocal(page, [a, b]);
      await clearNativeRefusal(electronApp, 'rename');
      await row(page, a).getByRole('button', { name: 'Retry rename' }).click();
      await expect(row(page, a).getByTestId('ai-rename-input')).toHaveCount(0);
      expect((await readRows(page, [a]))[0]).toMatchObject({
        title: 'H2 intended manual title',
        title_locked: 1,
      });

      await refuseNativeWrite(electronApp, a, 'pin');
      await row(page, a).hover();
      await row(page, a).getByTitle('Pin conversation', { exact: true }).click();
      await expect(row(page, a).getByRole('alert')).toContainText(
        "Couldn't change this chat's pin"
      );
      expect((await readRows(page, [a]))[0].pinned).toBe(0);
      await expectDurableAndLocal(page, [a, b]);
      await row(page, b).getByTestId('conversation-open-button').click();
      await revealHistory(page);
      await clearNativeRefusal(electronApp, 'pin');
      await row(page, a).getByRole('button', { name: 'Retry pin' }).click();
      await expect(row(page, a).getByTitle('Unpin conversation', { exact: true })).toBeVisible();
      await expect(row(page, a).getByRole('alert')).toHaveCount(0);
      const beforeReload = await expectDurableAndLocal(page, [a, b]);
      await reloadHistory(page, a);
      expect(await expectDurableAndLocal(page, [a, b])).toEqual(beforeReload);
      await expect(row(page, a)).toContainText('H2 intended manual title');
    } finally {
      await clearNativeRefusal(electronApp, 'rename');
      await clearNativeRefusal(electronApp, 'pin');
    }
  });

  test('Enter plus blur admits one real write and late rename A cannot clear edit B', async ({
    page,
    electronApp,
  }) => {
    const [a, b] = await seedHistory(page);
    await holdNativeWrites(electronApp, a, ['rename']);
    try {
      await row(page, a).hover();
      await row(page, a).getByTestId('ai-rename-button').click();
      await row(page, a).getByTestId('ai-rename-input').fill('H2 accepted A');
      await row(page, a).getByTestId('ai-rename-input').press('Enter');
      await expect.poll(async () => (await faultCounts(electronApp)).pending).toBe(1);
      await row(page, b).hover();
      await row(page, b).getByTestId('ai-rename-button').click();
      await row(page, b).getByTestId('ai-rename-input').fill('H2 independent B draft');
      await releaseWrites(electronApp);
      await expect.poll(async () => (await readLocal(page, [a]))[0]?.title).toBe('H2 accepted A');
      await expect(row(page, b).getByTestId('ai-rename-input')).toHaveValue(
        'H2 independent B draft'
      );
      expect((await faultCounts(electronApp)).rename).toBe(1);
      await row(page, b).getByTestId('ai-rename-input').press('Escape');
      await expectDurableAndLocal(page, [a, b]);
    } finally {
      await restoreWrites(electronApp);
    }
  });

  test('a newer edit of A survives its earlier genuine native completion and persists on its own submission', async ({
    page,
    electronApp,
  }) => {
    const [a, b] = await seedHistory(page);
    await holdNativeWrites(electronApp, a, ['rename']);
    try {
      await row(page, a).hover();
      await row(page, a).getByTestId('ai-rename-button').click();
      const input = row(page, a).getByTestId('ai-rename-input');
      await input.fill('H2 earlier submitted A');
      await input.press('Enter');
      await expect.poll(async () => (await faultCounts(electronApp)).pending).toBe(1);
      await input.fill('H2 newer intended A');
      await releaseWrites(electronApp);
      await expect
        .poll(async () => (await readLocal(page, [a]))[0]?.title)
        .toBe('H2 earlier submitted A');
      await expect(input).toHaveValue('H2 newer intended A');
      await input.press('Enter');
      await expect(input).toHaveCount(0);
      expect((await faultCounts(electronApp)).rename).toBe(2);
      expect((await expectDurableAndLocal(page, [a, b])).find((r) => r.id === a)?.title).toBe(
        'H2 newer intended A'
      );
    } finally {
      await restoreWrites(electronApp);
    }
    await reloadHistory(page, a);
    expect((await expectDurableAndLocal(page, [a, b])).find((r) => r.id === a)?.title).toBe(
      'H2 newer intended A'
    );
  });

  test('two accepted shared-owner pin calls serialize the native read/write route while another row can navigate', async ({
    page,
    electronApp,
  }) => {
    const [a, b] = await seedHistory(page);
    await holdNativeWrites(electronApp, a, ['pin'], false);
    try {
      await page.evaluate((id) => {
        const app = window as unknown as HistoryWindow;
        const surfaceA = app.__chatStore.getState().togglePin;
        const surfaceB = app.__chatStore.getState().togglePin;
        app.__historyActionsPending = Promise.allSettled([surfaceA(id), surfaceB(id)]);
      }, a);
      await expect.poll(async () => (await faultCounts(electronApp)).pending).toBe(1);
      await row(page, b).getByTestId('conversation-open-button').click();
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as HistoryWindow).__chatStore.getState().currentConversationId
          )
        )
        .toBe(b);
      expect((await faultCounts(electronApp)).pin).toBe(1);
      await releaseWrites(electronApp);
      expect(await awaitSharedActions(page)).toEqual(['fulfilled', 'fulfilled']);
      expect((await faultCounts(electronApp)).pin).toBe(2);
      expect((await expectDurableAndLocal(page, [a, b])).find((r) => r.id === a)?.pinned).toBe(0);
    } finally {
      await restoreWrites(electronApp);
    }
    await reloadHistory(page, b);
    expect((await expectDurableAndLocal(page, [a, b])).find((r) => r.id === a)?.pinned).toBe(0);
  });

  test('delete during held rename and pin completion cannot resurrect the row or run its queued pin', async ({
    page,
    electronApp,
  }) => {
    const [a, b] = await seedHistory(page);
    await holdNativeWrites(electronApp, a, ['rename', 'pin']);
    try {
      await page.evaluate((id) => {
        const app = window as unknown as HistoryWindow;
        const actions = app.__chatStore.getState();
        app.__historyActionsPending = Promise.allSettled([
          actions.renameConversation(id, 'H2 deleted pending title'),
          actions.togglePin(id),
          actions.togglePin(id),
        ]);
      }, a);
      await expect.poll(async () => (await faultCounts(electronApp)).pending).toBe(2);
      await row(page, a).hover();
      await row(page, a).getByTitle('Delete conversation', { exact: true }).click();
      await expect(row(page, a)).toHaveCount(0);
      await releaseWrites(electronApp);
      expect(await awaitSharedActions(page)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
      expect((await faultCounts(electronApp)).pin).toBe(1);
      expect(await readRows(page, [a])).toEqual([]);
      expect(await readLocal(page, [a])).toEqual([]);
    } finally {
      await restoreWrites(electronApp);
    }
    await reloadHistory(page, b);
    expect(await readRows(page, [a])).toEqual([]);
    expect(await readLocal(page, [a])).toEqual([]);
    await expect(row(page, b)).toContainText('H2 confirmed B');
  });

  test('manual title lock defeats a delayed production naming completion across native SQLite and reload', async ({
    page,
    electronApp,
  }) => {
    await page.evaluate(
      ({ answer, title }) => {
        const app = window as unknown as HistoryWindow;
        const originalFetch = window.fetch;
        const requests: string[] = [];
        let release: () => void = () => undefined;
        app.__h2TitleTransport = {
          requests,
          release: () => release(),
          restore: () => {
            window.fetch = originalFetch;
            delete app.__h2TitleTransport;
          },
        };
        window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes('api.anthropic.com/v1/models')) {
            return new Response(
              JSON.stringify({
                data: [{ id: 'claude-sonnet-4-20250514', display_name: 'Claude Sonnet' }],
              }),
              {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }
            );
          }
          if (url.includes('api.anthropic.com/v1/messages')) {
            const body =
              typeof init?.body === 'string'
                ? init.body
                : input instanceof Request
                  ? await input.clone().text()
                  : '';
            const naming = body.includes('Name this conversation for a chat history list.');
            requests.push(naming ? 'title' : 'answer');
            if (naming) {
              if (requests.filter((kind) => kind === 'title').length !== 1)
                throw new Error('Unexpected extra H2 title request');
              return new Response(
                new ReadableStream<Uint8Array>({
                  start(controller) {
                    release = () => {
                      controller.enqueue(new TextEncoder().encode(title));
                      controller.close();
                      release = () => undefined;
                    };
                  },
                }),
                { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
              );
            }
            if (requests.filter((kind) => kind === 'answer').length !== 1)
              throw new Error('Unexpected extra H2 model request');
            return new Response(answer, {
              status: 200,
              headers: { 'Content-Type': 'text/event-stream' },
            });
          }
          if (
            [
              'api.anthropic.com',
              'api.openai.com',
              'api.x.ai',
              'api.deepseek.com',
              'generativelanguage.googleapis.com',
            ].includes(new URL(url, window.location.href).hostname)
          ) {
            throw new Error('Unexpected external H2 provider request');
          }
          return originalFetch(input, init);
        };
      },
      {
        answer: createTextSSE('H2 local scripted answer.'),
        title: createTextSSE('H2 automatic replacement title'),
      }
    );
    let observing = false;
    try {
      await page.getByTestId('ai-tools-button').click();
      await applyProviderConfig(page);
      await sendWhenReady(page, 'H2 synthetic naming request');
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as HistoryWindow).__h2TitleTransport?.requests.filter(
                (kind) => kind === 'title'
              ).length
          )
        )
        .toBe(1);
      await expect(page.getByText('H2 local scripted answer.', { exact: true })).toBeVisible();
      const id = await page.evaluate(
        () => (window as unknown as HistoryWindow).__chatStore.getState().currentConversationId
      );
      if (!id) throw new Error('H2 submitted conversation identity missing');
      await revealHistory(page);
      await row(page, id).hover();
      await row(page, id).getByTestId('ai-rename-button').click();

      await row(page, id).getByTestId('ai-rename-input').fill('New conversation');
      await row(page, id).getByTestId('ai-rename-input').press('Enter');
      await expect(row(page, id).getByTestId('ai-rename-input')).toHaveCount(0);
      expect((await readRows(page, [id]))[0]).toMatchObject({
        title: 'New conversation',
        title_locked: 1,
      });
      await electronApp.evaluate(({ ipcMain }, conversationId) => {
        type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
        const original = (
          ipcMain as unknown as { _invokeHandlers: Map<string, Handler> }
        )._invokeHandlers.get('db:execute');
        if (!original) throw new Error('Native title persistence handler unavailable');
        const state = { calls: 0, changes: null as number | null, pending: 0 };
        ipcMain.removeHandler('db:execute');
        ipcMain.handle('db:execute', async (event, ...args: unknown[]) => {
          const [sql, params] = args;
          const matches =
            typeof sql === 'string' &&
            /UPDATE\s+conversations\s+SET\s+title\s*=/.test(sql) &&
            /title_locked\s*=\s*0/.test(sql) &&
            Array.isArray(params) &&
            params[1] === conversationId;
          if (!matches) return original(event, ...args);
          state.calls += 1;
          state.pending += 1;
          try {
            const result = await original(event, ...args);
            if (
              !result ||
              typeof result !== 'object' ||
              !('changes' in result) ||
              typeof result.changes !== 'number'
            )
              throw new Error('Native title write result unavailable');
            state.changes = result.changes;
            return result;
          } finally {
            state.pending -= 1;
          }
        });
        (
          globalThis as unknown as { __h2TitleObservation?: TitleObservation }
        ).__h2TitleObservation = {
          counts: () => ({ ...state }),
          restore: () => {
            if (state.pending) throw new Error('Native title observation still pending');
            ipcMain.removeHandler('db:execute');
            ipcMain.handle('db:execute', original);
            delete (globalThis as unknown as { __h2TitleObservation?: TitleObservation })
              .__h2TitleObservation;
          },
        };
      }, id);
      observing = true;
      await page.evaluate(() => (window as unknown as HistoryWindow).__h2TitleTransport?.release());
      await expect
        .poll(() =>
          electronApp.evaluate(() =>
            (
              globalThis as unknown as { __h2TitleObservation?: TitleObservation }
            ).__h2TitleObservation?.counts()
          )
        )
        .toEqual({ calls: 1, changes: 0, pending: 0 });
      expect((await expectDurableAndLocal(page, [id]))[0]).toMatchObject({
        title: 'New conversation',
        title_locked: 1,
      });
      expect(
        await page.evaluate(() => (window as unknown as HistoryWindow).__h2TitleTransport?.requests)
      ).toEqual(expect.arrayContaining(['title', 'answer']));
      await reloadHistory(page, id);
      expect((await expectDurableAndLocal(page, [id]))[0]).toMatchObject({
        title: 'New conversation',
        title_locked: 1,
      });
      await expect(row(page, id)).toContainText('New conversation');
    } finally {
      await page.evaluate(() => (window as unknown as HistoryWindow).__h2TitleTransport?.release());
      if (observing) {
        await expect
          .poll(() =>
            electronApp.evaluate(
              () =>
                (
                  globalThis as unknown as { __h2TitleObservation?: TitleObservation }
                ).__h2TitleObservation?.counts().pending
            )
          )
          .toBe(0);
        await electronApp.evaluate(() =>
          (
            globalThis as unknown as { __h2TitleObservation?: TitleObservation }
          ).__h2TitleObservation?.restore()
        );
      }
      await page.evaluate(() => (window as unknown as HistoryWindow).__h2TitleTransport?.restore());
    }
  });
});
