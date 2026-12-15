// @electron-lane linux

import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './electron-fixtures';
import { setNativeHistoryFault } from './helpers/native-history-fault';

type ReadStatus = { status: 'idle' | 'loading' | 'ready' | 'error'; hasLoaded: boolean };
type Summary = { id: string; title: string; pinned: boolean };
type HistoryState = {
  conversationHistoryRead: ReadStatus;
  conversations: Summary[];
  currentConversationId: string | null;
  composerDrafts: Map<string, { text: string }>;
  loadConversations: () => Promise<void>;
  newConversation: (
    path: string | null,
    options: { force: boolean; sourceConversationId: null }
  ) => Promise<string>;
  deleteConversation: (id: string) => Promise<string | null>;
  switchConversation: (id: string) => Promise<unknown>;
};
type HistoryWindow = {
  electronAPI: {
    db: {
      execute: (sql: string, params?: unknown[]) => Promise<unknown>;
      select: <T>(sql: string, params?: unknown[]) => Promise<T>;
    };
  };
  __chatStore: { getState: () => HistoryState };
  __test: { getCanvasStore: () => { openChatTab: (id: string) => unknown } };
  __h3Reads?: Promise<PromiseSettledResult<void>[]>;
};
type ReadFault = {
  state: () => { hits: number; pending: number; captured: boolean };
  capture: () => void;
  release: () => void;
  failNext: () => void;
  restore: () => void;
};

async function insertHistory(page: Page, title: string, populated = true): Promise<string> {
  return page.evaluate(
    async ({ title, populated }) => {
      const app = window as unknown as HistoryWindow;
      const id = crypto.randomUUID();
      await app.electronAPI.db.execute(
        'INSERT INTO conversations (id, title, workspace_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        [id, title, null, Date.now(), Date.now()]
      );
      if (populated)
        await app.electronAPI.db.execute(
          'INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
          [crypto.randomUUID(), id, 'user', `Synthetic transcript: ${title}`, Date.now()]
        );
      return id;
    },
    { title, populated }
  );
}

function row(page: Page | Locator, id: string) {
  return page.locator(`[data-testid="conversation-item"][data-conversation-id="${id}"]`);
}
async function readState(page: Page) {
  return page.evaluate(
    () => (window as unknown as HistoryWindow).__chatStore.getState().conversationHistoryRead
  );
}
async function localRows(page: Page) {
  return page.evaluate(() =>
    (window as unknown as HistoryWindow).__chatStore
      .getState()
      .conversations.map(({ id, title, pinned }) => ({ id, title, pinned }))
  );
}
async function nativeRows(page: Page, ids: string[]) {
  return page.evaluate(
    async (wanted) =>
      (window as unknown as HistoryWindow).electronAPI.db.select<
        Array<{ id: string; title: string; pinned: number }>
      >(
        `SELECT id, title, pinned FROM conversations WHERE id IN (${wanted.map(() => '?').join(',')}) ORDER BY id`,
        wanted
      ),
    ids
  );
}
async function revealHistory(page: Page) {
  await expect(page.getByTestId('ai-history-button')).toBeVisible();
  if (!(await page.getByTestId('ai-history-panel').isVisible()))
    await page.getByTestId('ai-history-button').click();
  await expect(page.getByTestId('ai-history-panel')).toBeVisible();
}
async function openHistory(page: Page, id: string) {
  await page.evaluate(
    (id) => (window as unknown as HistoryWindow).__test.getCanvasStore().openChatTab(id),
    id
  );
  await revealHistory(page);
}
async function reloadHistory(page: Page, id: string) {
  await page.reload();
  await page.waitForFunction(() =>
    Boolean(
      (window as unknown as HistoryWindow).__chatStore &&
      (window as unknown as HistoryWindow).__test
    )
  );
  await openHistory(page, id);
  await expect.poll(() => readState(page)).toEqual({ status: 'ready', hasLoaded: true });
}

async function installReadFault(
  app: ElectronApplication,
  mode: 'fail-all' | 'hold-success' | 'hold-error' | 'before-and-after'
) {
  await app.evaluate(({ ipcMain }, mode) => {
    type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
    const host = globalThis as unknown as { __h3ReadFault?: ReadFault };
    if (host.__h3ReadFault) throw new Error('H3 read fault already installed');
    const original = (
      ipcMain as unknown as { _invokeHandlers: Map<string, Handler> }
    )._invokeHandlers.get('db:select');
    if (!original) throw new Error('Native db:select handler unavailable');
    const state = { hits: 0, pending: 0, captured: false };
    let failNext = false;
    let capture!: () => void;
    let release!: () => void;
    const before = new Promise<void>((yes) => {
      capture = yes;
    });
    const after = new Promise<void>((yes) => {
      release = yes;
    });
    ipcMain.removeHandler('db:select');
    ipcMain.handle('db:select', async (event, ...args: unknown[]) => {
      const sql = args[0];
      if (
        typeof sql !== 'string' ||
        !/FROM\s+conversations\s+c\b/i.test(sql) ||
        !/EXISTS/i.test(sql) ||
        !/FROM\s+messages\b/i.test(sql)
      )
        return original(event, ...args);
      state.hits += 1;
      if (mode === 'fail-all' || failNext) {
        failNext = false;
        throw new Error('Synthetic native history read refused');
      }
      if (state.hits !== 1) return original(event, ...args);
      state.pending += 1;
      try {
        if (mode === 'hold-error') {
          await after;
          throw new Error('Synthetic delayed native history read refused');
        }
        if (mode === 'before-and-after') await before;
        const result = await original(event, ...args);
        state.captured = true;
        await after;
        return result;
      } finally {
        state.pending -= 1;
      }
    });
    host.__h3ReadFault = {
      state: () => ({ ...state }),
      capture,
      release: () => {
        capture();
        release();
      },
      failNext: () => {
        failNext = true;
      },
      restore: () => {
        if (state.pending) throw new Error('H3 read is still pending');
        ipcMain.removeHandler('db:select');
        ipcMain.handle('db:select', original);
        delete host.__h3ReadFault;
      },
    };
  }, mode);
}
async function faultState(app: ElectronApplication) {
  return app.evaluate(() => {
    const control = (globalThis as unknown as { __h3ReadFault?: ReadFault }).__h3ReadFault;
    if (!control) throw new Error('H3 read fault missing');
    return control.state();
  });
}
async function releaseRead(app: ElectronApplication) {
  await app.evaluate(() =>
    (globalThis as unknown as { __h3ReadFault?: ReadFault }).__h3ReadFault?.release()
  );
}
async function restoreRead(app: ElectronApplication) {
  await releaseRead(app);
  await expect.poll(async () => (await faultState(app)).pending).toBe(0);
  await app.evaluate(() =>
    (globalThis as unknown as { __h3ReadFault?: ReadFault }).__h3ReadFault?.restore()
  );
}
async function startRead(page: Page, append = false) {
  await page.evaluate((append) => {
    const app = window as unknown as HistoryWindow;
    const next = Promise.allSettled([app.__chatStore.getState().loadConversations()]);
    const previous = append ? app.__h3Reads : undefined;
    app.__h3Reads = previous ? Promise.all([previous, next]).then(([a, b]) => [...a, ...b]) : next;
  }, append);
}
async function finishReads(page: Page) {
  return page.evaluate(async () => {
    const pending = (window as unknown as HistoryWindow).__h3Reads;
    if (!pending) throw new Error('H3 owner promises missing');
    return (await pending).map((result) => result.status);
  });
}

test.describe('History read readiness and recovery (H3)', () => {
  test('a first rejected read with persisted nonempty rows shows Retry, never confirmed empty, and reload retains the rows', async ({
    page,
    electronApp,
  }) => {
    const a = await insertHistory(page, 'H3 persisted A');
    const b = await insertHistory(page, 'H3 persisted B');
    expect(await readState(page)).toEqual({ status: 'idle', hasLoaded: false });
    expect(await nativeRows(page, [a, b])).toHaveLength(2);
    await installReadFault(electronApp, 'fail-all');
    try {
      await openHistory(page, a);
      await expect(page.getByTestId('ai-history-read-state')).toContainText('could not be loaded');
      await expect(page.getByTestId('ai-history-empty')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Retry history' })).toBeEnabled();
      expect(await readState(page)).toEqual({ status: 'error', hasLoaded: false });
      expect(await nativeRows(page, [a, b])).toHaveLength(2);
    } finally {
      await restoreRead(electronApp);
    }
    await page.getByRole('button', { name: 'Retry history' }).click();
    await expect(row(page, a)).toContainText('H3 persisted A');
    await expect(row(page, b)).toContainText('H3 persisted B');
    expect(await readState(page)).toEqual({ status: 'ready', hasLoaded: true });
    await reloadHistory(page, a);
    await expect(row(page, a)).toBeVisible();
    await expect(row(page, b)).toBeVisible();
  });

  test('a failed refresh retains cached order, current pane and unsent draft; Retry merges current mutations and new persisted history', async ({
    page,
    electronApp,
  }) => {
    const a = await insertHistory(page, 'H3 cached A');
    const b = await insertHistory(page, 'H3 cached B');
    await openHistory(page, a);
    await expect.poll(() => readState(page)).toEqual({ status: 'ready', hasLoaded: true });
    await page.getByTestId('ai-input').fill('H3 retained unsent draft');
    await row(page, a).hover();
    await row(page, a).getByTestId('ai-rename-button').click();
    await row(page, a).getByTestId('ai-rename-input').fill('H3 acknowledged A');
    await row(page, a).getByTestId('ai-rename-input').press('Enter');
    await expect(row(page, a).getByTestId('ai-rename-input')).toHaveCount(0);
    await row(page, a).hover();
    await row(page, a).getByTitle('Pin conversation', { exact: true }).click();
    await expect(row(page, a).getByTitle('Unpin conversation', { exact: true })).toBeVisible();
    const confirmed = await localRows(page);
    await installReadFault(electronApp, 'fail-all');
    try {
      await page.getByRole('button', { name: 'Refresh history' }).click();
      await expect(page.getByTestId('ai-history-read-state')).toContainText(
        'saved list may be out of date'
      );
      expect(await localRows(page)).toEqual(confirmed);
      await expect(page.getByTestId('ai-input')).toHaveValue('H3 retained unsent draft');
      await row(page, b).getByTestId('conversation-open-button').click();
      await revealHistory(page);
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as HistoryWindow).__chatStore.getState().currentConversationId
          )
        )
        .toBe(b);
    } finally {
      await restoreRead(electronApp);
    }
    const c = await insertHistory(page, 'H3 arrived C');
    await page.getByRole('button', { name: 'Retry history' }).click();
    await expect(row(page, c)).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as unknown as HistoryWindow).__chatStore.getState().currentConversationId
      )
    ).toBe(b);
    expect(
      await page.evaluate(
        (id) =>
          (window as unknown as HistoryWindow).__chatStore.getState().composerDrafts.get(id)?.text,
        a
      )
    ).toBe('H3 retained unsent draft');
    expect((await localRows(page))[0]).toMatchObject({
      id: a,
      title: 'H3 acknowledged A',
      pinned: true,
    });
    await row(page, a).getByTestId('conversation-open-button').click();
    await expect(page.getByTestId('ai-input')).toHaveValue('H3 retained unsent draft');
    await reloadHistory(page, a);
    expect((await nativeRows(page, [a]))[0]).toMatchObject({
      title: 'H3 acknowledged A',
      pinned: 1,
    });
    await expect(row(page, c)).toBeVisible();
  });

  test('an older native failure cannot replace a newer successful read/status', async ({
    page,
    electronApp,
  }) => {
    const a = await insertHistory(page, 'H3 current A');
    await openHistory(page, a);
    await expect.poll(() => readState(page)).toEqual({ status: 'ready', hasLoaded: true });
    await installReadFault(electronApp, 'hold-error');
    try {
      await startRead(page);
      await expect.poll(async () => (await faultState(electronApp)).pending).toBe(1);
      const b = await insertHistory(page, 'H3 newer B');
      await startRead(page, true);
      await expect(row(page, b)).toBeVisible();
      await expect.poll(() => readState(page)).toEqual({ status: 'ready', hasLoaded: true });
      await releaseRead(electronApp);
      expect(await finishReads(page)).toEqual(['rejected', 'fulfilled']);
      expect(await readState(page)).toEqual({ status: 'ready', hasLoaded: true });
      await expect(page.getByTestId('ai-history-read-state')).toHaveCount(0);
      await expect(row(page, b)).toBeVisible();
    } finally {
      await restoreRead(electronApp);
    }
  });

  test('an older real native success cannot clear the newer failed/stale state', async ({
    page,
    electronApp,
  }) => {
    const a = await insertHistory(page, 'H3 saved A');
    await openHistory(page, a);
    await expect.poll(() => readState(page)).toEqual({ status: 'ready', hasLoaded: true });
    await installReadFault(electronApp, 'hold-success');
    try {
      await startRead(page);
      await expect.poll(async () => (await faultState(electronApp)).captured).toBe(true);
      await electronApp.evaluate(() =>
        (globalThis as unknown as { __h3ReadFault?: ReadFault }).__h3ReadFault?.failNext()
      );
      await startRead(page, true);
      await expect(page.getByTestId('ai-history-read-state')).toContainText(
        'saved list may be out of date'
      );
      await releaseRead(electronApp);
      expect(await finishReads(page)).toEqual(['fulfilled', 'rejected']);
      expect(await readState(page)).toEqual({ status: 'error', hasLoaded: true });
      await expect(page.getByRole('button', { name: 'Retry history' })).toBeEnabled();
      await expect(row(page, a)).toBeVisible();
    } finally {
      await restoreRead(electronApp);
    }
    await page.getByRole('button', { name: 'Retry history' }).click();
    await expect.poll(() => readState(page)).toEqual({ status: 'ready', hasLoaded: true });
  });

  test('a native read captured after New but before Delete cannot resurrect an ID absent at request start', async ({
    page,
    electronApp,
  }) => {
    const a = await insertHistory(page, 'H3 retained A');
    await openHistory(page, a);
    await expect.poll(() => readState(page)).toEqual({ status: 'ready', hasLoaded: true });
    await installReadFault(electronApp, 'before-and-after');
    try {
      await startRead(page);
      await expect.poll(async () => (await faultState(electronApp)).pending).toBe(1);
      const created = await page.evaluate(async (keepId) => {
        const app = window as unknown as HistoryWindow;
        const id = await app.__chatStore
          .getState()
          .newConversation(null, { force: true, sourceConversationId: null });
        await app.electronAPI.db.execute(
          'INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
          [crypto.randomUUID(), id, 'user', 'H3 temporary persisted transcript', Date.now()]
        );
        await app.__chatStore.getState().switchConversation(keepId);
        return id;
      }, a);
      await electronApp.evaluate(() =>
        (globalThis as unknown as { __h3ReadFault?: ReadFault }).__h3ReadFault?.capture()
      );
      await expect.poll(async () => (await faultState(electronApp)).captured).toBe(true);
      await page.evaluate(async (id) => {
        await (window as unknown as HistoryWindow).__chatStore.getState().deleteConversation(id);
      }, created);
      expect(await nativeRows(page, [created])).toEqual([]);
      expect((await faultState(electronApp)).hits).toBe(1);
      await releaseRead(electronApp);
      expect(await finishReads(page)).toEqual(['fulfilled']);
      expect((await localRows(page)).some((item) => item.id === created)).toBe(false);
      expect(
        await page.evaluate(
          () => (window as unknown as HistoryWindow).__chatStore.getState().currentConversationId
        )
      ).toBe(a);
    } finally {
      await restoreRead(electronApp);
    }
    await reloadHistory(page, a);
    await expect(row(page, a)).toBeVisible();
  });

  test('confirmed empty, intentionally excluded unsent rows and a title-filter no-match remain distinct', async ({
    page,
  }) => {
    const empty = await insertHistory(page, 'H3 unsent row', false);
    await openHistory(page, empty);
    await expect.poll(() => readState(page)).toEqual({ status: 'ready', hasLoaded: true });
    await expect(page.getByTestId('ai-history-empty')).toContainText('No conversations yet');
    expect(await nativeRows(page, [empty])).toHaveLength(1);
    const populated = await insertHistory(page, 'H3 populated row');
    await page.getByRole('button', { name: 'Refresh history' }).click();
    await expect(row(page, populated)).toBeVisible();
    await expect(row(page, empty)).toHaveCount(0);
    await page.getByRole('searchbox', { name: 'Search chats' }).fill('no matching synthetic title');
    await expect(page.getByTestId('ai-history-no-match')).toHaveText('No matching chats');
    await expect(page.getByTestId('ai-history-empty')).toHaveCount(0);
    await page.getByRole('searchbox', { name: 'Search chats' }).fill('');
    await expect(row(page, populated)).toBeVisible();
    await reloadHistory(page, empty);
    await expect(row(page, populated)).toBeVisible();
    await expect(row(page, empty)).toHaveCount(0);
    expect(await nativeRows(page, [empty])).toHaveLength(1);
  });
});

type H1Event = { event: string; properties?: Record<string, unknown> };
interface H1Collector {
  url: string;
  cursor(): number;
  trafficCursor(): number;
  eventsSince(after?: number): H1Event[];
  waitForAcceptedEvent(
    predicate: (row: H1Event) => boolean,
    options?: { after?: number; timeoutMs?: number }
  ): Promise<H1Event>;
  findLeaks(sentinels: string[], options?: { after?: number; trafficAfter?: number }): unknown[];
  close(): Promise<void>;
}
type H1Canvas = {
  panels: Record<
    string,
    {
      id: string;
      tabs: Array<{ id: string; type: string; entityId: string }>;
      activeTabId: string | null;
    }
  >;
  focusedPanelId: string | null;
  splitPanel(id: string, direction: 'vertical'): string;
  openTab(panelId: string, tab: { type: 'chat'; entityId: string; label: string }): string;
  focusPanel(id: string): void;
};
type H1Window = Omit<HistoryWindow, '__chatStore' | '__test'> & {
  __chatStore: { getState(): H1State; setState(patch: Record<string, unknown>): void };
  __test: {
    getCanvasStore(): H1Canvas & ReturnType<HistoryWindow['__test']['getCanvasStore']>;
    setAnalyticsConsent(enabled: boolean): Promise<boolean>;
    openProjectSourceForTest(
      source: { kind: 'local-folder'; path: string },
      options: {
        inPlace: boolean;
        replaceCurrent: boolean;
        makeCurrent: boolean;
        telemetrySource: string;
      }
    ): Promise<unknown>;
    getWorkspaceRootPaths(): string[];
  };
};
type H1State = Omit<HistoryState, 'conversations'> & {
  conversations: Array<Summary & { workspacePath: string | null }>;
  _convStates: Map<string, { messages: Array<{ content: string }> }>;
  hydrateConversation(id: string): Promise<void>;
};
type H1Fault = { hits: number; pending: number; release(): void; restore(): void };
let h1Collector: H1Collector;
let h1OriginalEnv: Record<string, string | undefined>;

// eslint-disable-next-line no-empty-pattern -- Playwright requires fixture destructuring.
test.beforeAll(async ({}, info) => {
  const ingestionLedger = info.outputPath('posthog-ingestion.jsonl');
  writeFileSync(ingestionLedger, '', { mode: 0o600 });
  const load = new Function('url', 'return import(url)') as (url: string) => Promise<{
    startPostHogTestCollector(options: {
      apiKey: string;
      allowedOrigin: string;
      ledgerPath: string;
    }): Promise<H1Collector>;
  }>;
  const module = await load(
    pathToFileURL(join(__dirname, '../../tools/devops/analytics/posthog-test-collector.mjs')).href
  );
  const apiKey = ['phc', 'e2e3376', 'native', 'history'].join('_');
  h1Collector = await module.startPostHogTestCollector({
    apiKey,
    allowedOrigin: 'file://',
    ledgerPath: ingestionLedger,
  });
  const env = {
    POSTHOG_API_KEY: apiKey,
    POSTHOG_HOST: h1Collector.url,
    DNAFORGE_TELEMETRY_CANARY_ID: '33760000-0000-4000-8000-000000000059',
  };
  h1OriginalEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
});
test.afterAll(async () => {
  for (const [key, value] of Object.entries(h1OriginalEnv ?? {})) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await h1Collector?.close();
});
async function h1Enable(page: Page) {
  expect(
    await page.evaluate(() => (window as unknown as H1Window).__test.setAnalyticsConsent(true))
  ).toBe(true);
}
async function h1Event(
  action: string,
  stage: string,
  result: string,
  after: number,
  operationId?: unknown
) {
  return h1Collector.waitForAcceptedEvent(
    (row) =>
      row.event === 'chat_history_observed' &&
      row.properties?.history_action === action &&
      row.properties?.history_stage === stage &&
      row.properties?.history_result === result &&
      (operationId === undefined || row.properties?.operation_id === operationId),
    { after, timeoutMs: 15_000 }
  );
}
function h1Once(after: number, operationId: unknown) {
  const rows = h1Collector
    .eventsSince(after)
    .filter(
      (row) => row.event === 'chat_history_observed' && row.properties?.operation_id === operationId
    );
  for (const stage of ['operation', 'store', 'pane'])
    expect(
      rows.filter((row) => row.properties?.history_stage === stage).length
    ).toBeLessThanOrEqual(1);
  for (const row of rows) expect(row.properties?.history_shadow_cleanup).toBe('NOT_ATTESTED');
}

async function h1InstallFault(
  app: ElectronApplication,
  kind: 'hold-messages' | 'reject-messages' | 'reject-create' | 'reject-shadow',
  target: string
) {
  await app.evaluate(
    ({ ipcMain }, { kind, target }) => {
      type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
      const host = globalThis as unknown as { __h1Fault?: H1Fault };
      if (host.__h1Fault) throw new Error('H1 native fault already installed');
      const channel =
        kind === 'reject-shadow'
          ? 'conversationLedger:unlinkConversation'
          : kind === 'reject-create'
            ? 'db:execute'
            : 'db:select';
      const original = (
        ipcMain as unknown as { _invokeHandlers: Map<string, Handler> }
      )._invokeHandlers.get(channel);
      if (!original) throw new Error(`Missing actual native handler: ${channel}`);
      let release!: () => void;
      const gate = new Promise<void>((yes) => {
        release = yes;
      });
      const control: H1Fault = {
        hits: 0,
        pending: 0,
        release,
        restore: () => {
          if (control.pending) throw new Error('H1 native call still pending');
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, original);
          delete host.__h1Fault;
        },
      };
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, ...args: unknown[]) => {
        const sql = args[0];
        const params = args[1];
        const matches =
          kind === 'reject-shadow'
            ? args[0] === target
            : kind === 'reject-create'
              ? typeof sql === 'string' && /INSERT INTO conversations/i.test(sql)
              : typeof sql === 'string' &&
                /FROM messages/i.test(sql) &&
                Array.isArray(params) &&
                params.includes(target);
        if (!matches || control.hits > 0) return original(event, ...args);
        control.hits += 1;
        control.pending += 1;
        try {
          if (kind === 'hold-messages') {
            await gate;
            return await original(event, ...args);
          }
          throw new Error(`Synthetic H1 native ${kind} refused`);
        } finally {
          control.pending -= 1;
        }
      });
      host.__h1Fault = control;
    },
    { kind, target }
  );
}
async function h1FaultState(app: ElectronApplication) {
  return app.evaluate(() => {
    const control = (globalThis as unknown as { __h1Fault?: H1Fault }).__h1Fault;
    if (!control) throw new Error('H1 native fault missing');
    return { hits: control.hits, pending: control.pending };
  });
}
async function h1RestoreFault(app: ElectronApplication) {
  await app.evaluate(() => (globalThis as unknown as { __h1Fault?: H1Fault }).__h1Fault?.release());
  await expect.poll(async () => (await h1FaultState(app)).pending).toBe(0);
  await app.evaluate(() => (globalThis as unknown as { __h1Fault?: H1Fault }).__h1Fault?.restore());
}
async function h1Sql(page: Page, sql: string, params?: unknown[]) {
  return page.evaluate(
    ({ sql, params }) => (window as unknown as H1Window).electronAPI.db.execute(sql, params),
    { sql, params }
  );
}
async function h1NativeConversation(page: Page, id: string) {
  return page.evaluate(
    (id) =>
      (window as unknown as H1Window).electronAPI.db.select<
        Array<{
          id: string;
          title: string;
          pinned: number;
          title_locked: number;
          workspace_path: string | null;
        }>
      >('SELECT id, title, pinned, title_locked, workspace_path FROM conversations WHERE id = ?', [
        id,
      ]),
    id
  );
}
async function h1MessageRows(page: Page, id: string) {
  return page.evaluate(
    (id) =>
      (window as unknown as H1Window).electronAPI.db.select<Array<{ content: string }>>(
        'SELECT content FROM messages WHERE conversation_id = ?',
        [id]
      ),
    id
  );
}

test.describe('H1 native history outcomes and component commitment', () => {
  test('two real workspace roots and split panes retain drafts/transcripts when background native hydration completes; cold matching pointers hydrate on reload', async ({
    page,
    electronApp,
    workspace,
  }) => {
    const owned = mkdtempSync(join(workspace.dir, 'e2e3376-h1-roots-'));
    const rootA = join(owned, 'a');
    const rootB = join(owned, 'b');

    mkdirSync(rootA);
    mkdirSync(rootB);
    writeFileSync(join(rootA, 'controlled-a.txt'), 'Synthetic workspace A');
    writeFileSync(join(rootB, 'controlled-b.txt'), 'Synthetic workspace B');
    const a = await insertHistory(page, 'PRIVATE-H1-A');
    const b = await insertHistory(page, 'PRIVATE-H1-B');
    const c = await insertHistory(page, 'PRIVATE-H1-C');
    let faultInstalled = false;
    try {
      const nestedOpens = await page.evaluate(
        async ({ rootA, rootB, a, b, c }) => {
          const app = window as unknown as H1Window;
          const opened: unknown[] = [];
          for (const path of [rootA, rootB]) {
            opened.push(
              await app.__test.openProjectSourceForTest(
                { kind: 'local-folder', path },
                { inPlace: true, replaceCurrent: false, makeCurrent: true, telemetrySource: 'e2e' }
              )
            );
          }
          await app.electronAPI.db.execute(
            'UPDATE conversations SET workspace_path = ? WHERE id IN (?, ?)',
            [rootA, a, c]
          );
          await app.electronAPI.db.execute(
            'UPDATE conversations SET workspace_path = ? WHERE id = ?',
            [rootB, b]
          );
          await app.__chatStore.getState().loadConversations();
          app.__test.getCanvasStore().openChatTab(a);
          return opened;
        },
        { rootA, rootB, a, b, c }
      );
      expect(nestedOpens).toEqual([false, false]);
      await h1Enable(page);
      await revealHistory(page);
      await page.getByTestId('ai-input').fill('PRIVATE-H1-DRAFT-A');
      await h1InstallFault(electronApp, 'hold-messages', b);
      faultInstalled = true;
      const cursor = h1Collector.cursor();
      const traffic = h1Collector.trafficCursor();
      await page.evaluate((b) => {
        const canvas = (window as unknown as H1Window).__test.getCanvasStore();
        const left = canvas.focusedPanelId;
        if (!left) throw new Error('Native focused panel unavailable');
        const right = canvas.splitPanel(left, 'vertical');
        canvas.openTab(right, { type: 'chat', entityId: b, label: 'Synthetic background B' });
        canvas.focusPanel(left);
      }, b);
      await expect.poll(async () => (await h1FaultState(electronApp)).pending).toBe(1);
      const sourceHistory = page.getByTestId('ai-history-panel').filter({
        has: row(page, a).locator('button[aria-current="page"]'),
      });
      await row(sourceHistory, c).getByTestId('conversation-open-button').click();
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as H1Window).__chatStore.getState().currentConversationId
          )
        )
        .toBe(c);
      await h1RestoreFault(electronApp);
      faultInstalled = false;
      const background = await h1Event('presentation', 'pane', 'background_available', cursor);
      expect(background.properties).toMatchObject({
        history_pane_role: 'background',
        history_authority: 'keyed_state',
      });
      h1Once(cursor, background.properties!.operation_id);
      expect(
        await page.evaluate(
          () => (window as unknown as H1Window).__chatStore.getState().currentConversationId
        )
      ).toBe(c);
      const snapshots = await page.evaluate(
        ({ a, b, c }) => {
          const app = window as unknown as H1Window;
          const state = app.__chatStore.getState() as H1State;
          return {
            draft: state.composerDrafts.get(a)?.text,
            b: state._convStates.get(b)?.messages.map((m) => m.content),
            c: state._convStates.get(c)?.messages.map((m) => m.content),
            roots: app.__test.getWorkspaceRootPaths(),
            affinity: state.conversations
              .filter((row) => [a, b, c].includes(row.id))
              .map((row) => [row.id, row.workspacePath]),
          };
        },
        { a, b, c }
      );
      expect(snapshots.draft).toBe('PRIVATE-H1-DRAFT-A');
      expect(snapshots.b).toEqual(['Synthetic transcript: PRIVATE-H1-B']);
      expect(snapshots.c).toEqual(['Synthetic transcript: PRIVATE-H1-C']);
      expect(snapshots.roots).toEqual([realpathSync(workspace.dir)]);
      expect(Object.fromEntries(snapshots.affinity)).toEqual({
        [a]: rootA,
        [b]: rootB,
        [c]: rootA,
      });
      expect((await h1NativeConversation(page, b))[0]!.workspace_path).toBe(rootB);
      const views = page.getByTestId('chat-messages-scroll');
      await expect(views).toHaveCount(2);
      await expect(views.filter({ hasText: 'Synthetic transcript: PRIVATE-H1-B' })).toHaveCount(1);
      await expect(views.filter({ hasText: 'Synthetic transcript: PRIVATE-H1-C' })).toHaveCount(1);

      await h1InstallFault(electronApp, 'hold-messages', c);
      faultInstalled = true;
      const coldCursor = h1Collector.cursor();
      await page.evaluate((c) => {
        const store = (window as unknown as H1Window).__chatStore;
        const state = store.getState();
        if (state.currentConversationId !== c)
          throw new Error('H1 matching-pointer precondition failed');
        const next = new Map(state._convStates);
        next.delete(c);
        store.setState({ _convStates: next });
      }, c);
      await expect.poll(async () => (await h1FaultState(electronApp)).pending).toBe(1);
      expect(
        await page.evaluate(
          () => (window as unknown as H1Window).__chatStore.getState().currentConversationId
        )
      ).toBe(c);
      await h1RestoreFault(electronApp);
      faultInstalled = false;
      await h1Event('hydrate', 'store', 'persisted_available', coldCursor);
      const current = await h1Event('presentation', 'pane', 'pane_presented', coldCursor);
      expect(current.properties).toMatchObject({
        history_pane_role: 'current_pane',
        history_authority: 'pane_commit',
      });
      expect(current.properties!.history_presented_generation_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(
        await page.evaluate(
          (a) => (window as unknown as H1Window).__chatStore.getState().composerDrafts.get(a)?.text,
          a
        )
      ).toBe('PRIVATE-H1-DRAFT-A');
      expect(
        h1Collector.findLeaks(
          [
            'PRIVATE-H1-DRAFT-A',
            'PRIVATE-H1-A',
            'PRIVATE-H1-B',
            'PRIVATE-H1-C',
            rootA,
            rootB,
            a,
            b,
            c,
          ],
          { after: cursor, trafficAfter: traffic }
        )
      ).toEqual([]);
      await page.reload();
      await page.waitForFunction(() =>
        Boolean(
          (window as unknown as H1Window).__chatStore && (window as unknown as H1Window).__test
        )
      );
      await expect(
        page
          .getByTestId('chat-messages-scroll')
          .filter({ hasText: 'Synthetic transcript: PRIVATE-H1-B' })
      ).toHaveCount(1);
      await expect(
        page
          .getByTestId('chat-messages-scroll')
          .filter({ hasText: 'Synthetic transcript: PRIVATE-H1-C' })
      ).toHaveCount(1);
      expect(await h1MessageRows(page, b)).toHaveLength(1);
      expect(await h1MessageRows(page, c)).toHaveLength(1);
      expect((await h1NativeConversation(page, b))[0]!.workspace_path).toBe(rootB);
      expect((await h1NativeConversation(page, c))[0]!.workspace_path).toBe(rootA);
    } finally {
      if (faultInstalled) await h1RestoreFault(electronApp);
    }
  });

  test('real UI New distinguishes one SQLite creation from reusing an empty chat, and a draft forces another creation', async ({
    page,
  }) => {
    const a = await insertHistory(page, 'H1 New source');
    await openHistory(page, a);
    await h1Enable(page);
    const cursor = h1Collector.cursor();
    await page.getByTestId('ai-new-conversation-button').click();
    const created = await h1Event('new', 'store', 'new_created', cursor);
    await h1Event('new', 'pane', 'pane_presented', cursor, created.properties!.operation_id);
    const first = await page.evaluate(
      () => (window as unknown as H1Window).__chatStore.getState().currentConversationId
    );
    expect(first).toBeTruthy();
    expect(first).not.toBe(a);
    await revealHistory(page);
    const reuseCursor = h1Collector.cursor();
    await page.getByTestId('ai-new-conversation-button').click();
    const reused = await h1Event('new', 'store', 'new_reused', reuseCursor);
    await h1Event('new', 'pane', 'pane_presented', reuseCursor, reused.properties!.operation_id);
    expect(
      await page.evaluate(
        () => (window as unknown as H1Window).__chatStore.getState().currentConversationId
      )
    ).toBe(first);
    expect(await h1NativeConversation(page, first!)).toHaveLength(1);
    h1Once(cursor, created.properties!.operation_id);
    h1Once(reuseCursor, reused.properties!.operation_id);
    await page.getByTestId('ai-input').fill('PRIVATE-H1-NEW-DRAFT');
    await revealHistory(page);
    const secondCursor = h1Collector.cursor();
    await page.getByTestId('ai-new-conversation-button').click();
    const secondEvent = await h1Event('new', 'store', 'new_created', secondCursor);
    await h1Event(
      'new',
      'pane',
      'pane_presented',
      secondCursor,
      secondEvent.properties!.operation_id
    );
    const second = await page.evaluate(
      () => (window as unknown as H1Window).__chatStore.getState().currentConversationId
    );
    expect(second).not.toBe(first);
    expect(
      await page.evaluate(
        (id) => (window as unknown as H1Window).__chatStore.getState().composerDrafts.get(id)?.text,
        first!
      )
    ).toBe('PRIVATE-H1-NEW-DRAFT');
    expect(await h1NativeConversation(page, second!)).toHaveLength(1);

    for (const id of [first!, second!])
      await h1Sql(
        page,
        'INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)',
        [crypto.randomUUID(), id, 'user', 'Synthetic H1 durable New history', Date.now()]
      );
    await reloadHistory(page, second!);
    expect(await nativeRows(page, [first!, second!])).toHaveLength(2);
  });

  test('real SQLite abort/ignore/retry and manual-title lock distinguish rejected/non-applied/changed row outcomes', async ({
    page,
    electronApp,
  }) => {
    const a = await insertHistory(page, 'H1 confirmed title');
    await openHistory(page, a);
    await h1Enable(page);
    await setNativeHistoryFault(electronApp, a, 'rename-abort', true);
    try {
      const cursor = h1Collector.cursor();
      await row(page, a).hover();
      await row(page, a).getByTestId('ai-rename-button').click();
      await row(page, a).getByTestId('ai-rename-input').fill('PRIVATE-H1-MANUAL');
      await row(page, a).getByTestId('ai-rename-input').press('Enter');
      const refused = await h1Event('rename', 'store', 'native_write_rejected', cursor);
      expect(refused.properties!.history_phase).toBe('error');
      await expect(row(page, a).getByTestId('ai-rename-input')).toHaveValue('PRIVATE-H1-MANUAL');
      expect((await h1NativeConversation(page, a))[0]!.title).toBe('H1 confirmed title');
    } finally {
      await setNativeHistoryFault(electronApp, a, 'rename-abort', false);
    }
    const retryCursor = h1Collector.cursor();
    await row(page, a).getByRole('button', { name: 'Retry rename' }).click();
    const changed = await h1Event('rename', 'store', 'row_updated', retryCursor);
    expect(changed.properties!.history_authority).toBe('sqlite_changes');
    expect((await h1NativeConversation(page, a))[0]).toMatchObject({
      title: 'PRIVATE-H1-MANUAL',
      title_locked: 1,
    });
    await h1Sql(
      page,
      'UPDATE conversations SET title = ? WHERE id = ? AND title = ? AND title_locked = 0',
      ['late automatic title', a, 'PRIVATE-H1-MANUAL']
    );
    expect((await h1NativeConversation(page, a))[0]!.title).toBe('PRIVATE-H1-MANUAL');
    await setNativeHistoryFault(electronApp, a, 'pin-abort', true);
    try {
      const cursor = h1Collector.cursor();
      await row(page, a).hover();
      await row(page, a).getByTitle('Pin conversation', { exact: true }).click();
      await h1Event('row_pin', 'store', 'native_write_rejected', cursor);
      await expect(row(page, a).getByRole('button', { name: 'Retry pin' })).toBeEnabled();
      expect((await h1NativeConversation(page, a))[0]!.pinned).toBe(0);
    } finally {
      await setNativeHistoryFault(electronApp, a, 'pin-abort', false);
    }
    await setNativeHistoryFault(electronApp, a, 'pin-ignore', true);
    try {
      const cursor = h1Collector.cursor();
      await row(page, a).getByRole('button', { name: 'Retry pin' }).click();
      const notApplied = await h1Event('row_pin', 'store', 'row_not_applied', cursor);
      expect(notApplied.properties).toMatchObject({
        history_phase: 'refused',
        history_authority: 'sqlite_changes',
      });
      const rows = await h1NativeConversation(page, a);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.pinned).toBe(0);
      await expect(row(page, a).getByTitle('Pin conversation', { exact: true })).toBeEnabled();
    } finally {
      await setNativeHistoryFault(electronApp, a, 'pin-ignore', false);
    }
    const pinCursor = h1Collector.cursor();
    await row(page, a).hover();
    await row(page, a).getByTitle('Pin conversation', { exact: true }).click();
    const pin = await h1Event('row_pin', 'store', 'row_updated', pinCursor);
    expect(pin.properties!.history_pin_state).toBe('pinned');
    expect((await h1NativeConversation(page, a))[0]!.pinned).toBe(1);
    await reloadHistory(page, a);
    expect((await h1NativeConversation(page, a))[0]).toMatchObject({
      title: 'PRIVATE-H1-MANUAL',
      pinned: 1,
      title_locked: 1,
    });
  });

  test('SQLite delete rollback differs from returned delete plus replacement-read failure; public shadow rejection remains NOT_ATTESTED', async ({
    page,
    electronApp,
  }) => {
    const a = await insertHistory(page, 'H1 delete A');
    const b = await insertHistory(page, 'H1 replacement B');
    await openHistory(page, a);
    await h1Enable(page);
    await setNativeHistoryFault(electronApp, a, 'delete-abort', true);
    try {
      const cursor = h1Collector.cursor();
      await row(page, a).hover();
      await row(page, a).getByTitle('Delete conversation', { exact: true }).click();
      await h1Event('delete', 'store', 'delete_rejected', cursor);
      expect(await h1NativeConversation(page, a)).toHaveLength(1);
      expect(await h1MessageRows(page, a)).toHaveLength(1);
      await expect(row(page, a)).toBeVisible();
    } finally {
      await setNativeHistoryFault(electronApp, a, 'delete-abort', false);
    }

    await h1InstallFault(electronApp, 'reject-messages', b);
    try {
      const cursor = h1Collector.cursor();
      await row(page, a).hover();
      await row(page, a).getByTitle('Delete conversation', { exact: true }).click();
      const deleted = await h1Event('delete', 'store', 'delete_returned', cursor);
      expect(deleted.properties).toMatchObject({
        history_authority: 'sqlite_return',
        history_replacement: 'read_failed_placeholder',
        history_availability: 'placeholder',
        history_shadow_cleanup: 'NOT_ATTESTED',
      });
      await h1Event(
        'delete',
        'pane',
        'placeholder_presented',
        cursor,
        deleted.properties!.operation_id
      );
      h1Once(cursor, deleted.properties!.operation_id);
      expect(await h1NativeConversation(page, a)).toEqual([]);
      expect(await h1MessageRows(page, a)).toEqual([]);
      expect(await h1MessageRows(page, b)).toHaveLength(1);
    } finally {
      await h1RestoreFault(electronApp);
    }
    await reloadHistory(page, b);
    await h1Enable(page);
    await expect(page.getByTestId('chat-messages-scroll')).toContainText(
      'Synthetic transcript: H1 replacement B'
    );
    await h1InstallFault(electronApp, 'reject-shadow', b);
    try {
      const cursor = h1Collector.cursor();
      await row(page, b).hover();
      await row(page, b).getByTitle('Delete conversation', { exact: true }).click();
      const deleted = await h1Event('delete', 'store', 'delete_returned', cursor);
      expect(deleted.properties!.history_shadow_cleanup).toBe('NOT_ATTESTED');
      expect((await h1FaultState(electronApp)).hits).toBe(1);
      expect(await h1NativeConversation(page, b)).toEqual([]);
    } finally {
      await h1RestoreFault(electronApp);
    }
  });

  test('returned last-row deletion plus failed replacement creation presents an isolated placeholder, never a saved chat or cleanup success', async ({
    page,
    electronApp,
  }) => {
    const a = await insertHistory(page, 'H1 last row');
    await openHistory(page, a);
    await h1Enable(page);
    await h1InstallFault(electronApp, 'reject-create', a);
    try {
      const cursor = h1Collector.cursor();
      await row(page, a).hover();
      await row(page, a).getByTitle('Delete conversation', { exact: true }).click();
      const deleted = await h1Event('delete', 'store', 'delete_returned', cursor);
      const child = await h1Event('new', 'store', 'create_rejected', cursor);
      expect(child.properties!.history_parent_operation_id).toBe(deleted.properties!.operation_id);
      const pane = await h1Event(
        'delete',
        'pane',
        'placeholder_presented',
        cursor,
        deleted.properties!.operation_id
      );
      expect(pane.properties).toMatchObject({
        history_replacement: 'create_failed_placeholder',
        history_availability: 'placeholder',
        history_authority: 'pane_commit',
        history_shadow_cleanup: 'NOT_ATTESTED',
      });
      expect(await h1NativeConversation(page, a)).toEqual([]);
      expect(await h1MessageRows(page, a)).toEqual([]);
      const mounted = await page.evaluate(() =>
        Object.values((window as unknown as H1Window).__test.getCanvasStore().panels).flatMap(
          (panel) => panel.tabs.filter((tab) => tab.type === 'chat').map((tab) => tab.entityId)
        )
      );
      expect(mounted).toHaveLength(1);
      expect(mounted[0]).not.toBe(a);
      expect(await h1NativeConversation(page, mounted[0]!)).toEqual([]);
      await expect(page.getByTestId('full-chat-view')).toBeVisible();
      await expect(page.getByTestId('full-chat-view')).not.toContainText(
        'Synthetic transcript: H1 last row'
      );
      h1Once(cursor, deleted.properties!.operation_id);
    } finally {
      await h1RestoreFault(electronApp);
    }
  });
});

test('H1 native title filtering settles loaded titles only, retaining cached freshness after a real rejected refresh', async ({
  page,
  electronApp,
}) => {
  const a = await insertHistory(page, 'PRIVATE-H1-TITLE-ONLY');
  await h1Sql(page, 'UPDATE messages SET content = ? WHERE conversation_id = ?', [
    'PRIVATE-H1-TRANSCRIPT-ONLY',
    a,
  ]);
  await openHistory(page, a);
  await h1Enable(page);
  const cursor = h1Collector.cursor();
  const traffic = h1Collector.trafficCursor();
  const search = page.getByRole('searchbox', { name: 'Search chats' });
  await search.fill('PRIVATE-H1-TRANSCRIPT-ONLY');
  await expect(page.getByTestId('ai-history-no-match')).toContainText('No matching chats');
  await page.getByRole('button', { name: 'Refresh history' }).focus();
  const noMatch = await h1Event('title_filter', 'store', 'filter_no_match', cursor);
  expect(noMatch.properties).toMatchObject({
    history_authority: 'loaded_titles',
    history_match_bucket: 'zero',
    history_freshness: 'current',
  });
  h1Once(cursor, noMatch.properties!.operation_id);
  await installReadFault(electronApp, 'fail-all');
  try {
    await page.getByRole('button', { name: 'Refresh history' }).click();
    await expect(page.getByTestId('ai-history-read-state')).toContainText(
      'saved list may be out of date'
    );
    const cachedCursor = h1Collector.cursor();
    await search.fill('PRIVATE-H1-TITLE');
    await expect(row(page, a)).toBeVisible();
    await page.getByRole('button', { name: 'Retry history' }).focus();
    const matched = await h1Event('title_filter', 'store', 'filter_matches', cachedCursor);
    expect(matched.properties).toMatchObject({
      history_authority: 'loaded_titles',
      history_match_bucket: 'one',
      history_freshness: 'cached',
    });
    h1Once(cachedCursor, matched.properties!.operation_id);
  } finally {
    await restoreRead(electronApp);
  }
  expect(
    h1Collector.findLeaks(['PRIVATE-H1-TITLE-ONLY', 'PRIVATE-H1-TRANSCRIPT-ONLY', a], {
      after: cursor,
      trafficAfter: traffic,
    })
  ).toEqual([]);
});
