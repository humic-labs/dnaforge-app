// @electron-lane linux
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ElectronApplication, Page } from '@playwright/test';
import type {
  WorkspaceSource,
  OpenWorkspaceOptions,
} from '../../apps/desktop/src/features/workspace-loader/types';
import { test, expect } from './electron-fixtures';

type EventReceipt = { event?: string; properties?: Record<string, unknown> };
type Collector = {
  url: string;
  cursor(): number;
  eventsSince(after?: number): EventReceipt[];
  waitForAcceptedEvent(
    predicate: (event: EventReceipt) => boolean,
    options?: { after?: number; timeoutMs?: number }
  ): Promise<EventReceipt>;
  waitForTrafficQuiet(options?: { quietMs?: number; timeoutMs?: number }): Promise<number>;
  close(): Promise<void>;
};
type F22Primary = { value: unknown };
type F22CleanupStage =
  | 'restore native fault'
  | 'settle pending open A'
  | 'settle pending open B'
  | 'settle native index'
  | 'restore POSTHOG_HOST'
  | 'restore POSTHOG_API_KEY'
  | 'close collector';
type F22CleanupAttempt = { stage: F22CleanupStage; run(): unknown };
type F22CleanupFailure = { stage: F22CleanupStage; value: unknown };

const retainedF22CleanupFailures: Array<{
  primary: F22Primary | undefined;
  failures: F22CleanupFailure[];
  facts: { scope: string; primaryPresent: boolean; stages: F22CleanupStage[] };
}> = [];
let firstF22Primary: F22Primary | undefined;
function rememberF22Primary(value: unknown): F22Primary {
  const primary = { value };
  firstF22Primary ??= primary;
  return primary;
}
async function withF22Primary(body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (value) {
    rememberF22Primary(value);
    throw value;
  }
}
async function finishF22Cleanup(
  scope: 'native fault' | 'collector',
  primary: F22Primary | undefined,
  attempts: F22CleanupAttempt[]
): Promise<void> {
  const failures: F22CleanupFailure[] = [];
  const started = attempts.map(async ({ stage, run }) => {
    try {
      await run();
    } catch (value) {
      failures.push({ stage, value });
    }
  });
  await Promise.all(started);
  if (failures.length && retainedF22CleanupFailures.length < 16) {
    retainedF22CleanupFailures.push({
      primary,
      failures,
      facts: {
        scope,
        primaryPresent: primary !== undefined,
        stages: failures.map(({ stage }) => stage),
      },
    });
  }
  const firstCleanupFailure = failures[0];
  if (!primary && firstCleanupFailure) throw firstCleanupFailure.value;
}

export const f22CleanupForTest = {
  finish: finishF22Cleanup,
  body: withF22Primary,
  first: () => firstF22Primary,
  retained: () =>
    retainedF22CleanupFailures as ReadonlyArray<(typeof retainedF22CleanupFailures)[number]>,
};

let collector: Collector;
let collectorAllocated = false;
let previousCollectorEnv: { POSTHOG_HOST?: string; POSTHOG_API_KEY?: string } | undefined;
async function finishCollector(primary: F22Primary | undefined): Promise<void> {
  const previous = previousCollectorEnv;
  await finishF22Cleanup('collector', primary, [
    {
      stage: 'restore POSTHOG_HOST',
      run: () => {
        if (!previous) return;
        if (previous.POSTHOG_HOST === undefined) delete process.env.POSTHOG_HOST;
        else process.env.POSTHOG_HOST = previous.POSTHOG_HOST;
      },
    },
    {
      stage: 'restore POSTHOG_API_KEY',
      run: () => {
        if (!previous) return;
        if (previous.POSTHOG_API_KEY === undefined) delete process.env.POSTHOG_API_KEY;
        else process.env.POSTHOG_API_KEY = previous.POSTHOG_API_KEY;
      },
    },
    {
      stage: 'close collector',
      run: async () => {
        if (!collectorAllocated) return;
        await collector.close();
        collectorAllocated = false;
      },
    },
  ]);
}
test.beforeAll(async () => {
  try {
    previousCollectorEnv = {
      POSTHOG_HOST: process.env.POSTHOG_HOST,
      POSTHOG_API_KEY: process.env.POSTHOG_API_KEY,
    };
    const importEsm = new Function('specifier', 'return import(specifier)') as (
      specifier: string
    ) => Promise<{
      startPostHogTestCollector(options: {
        apiKey: string;
        allowedOrigin: string;
        flags: Record<string, boolean>;
      }): Promise<Collector>;
    }>;
    const { startPostHogTestCollector } = await importEsm(
      pathToFileURL(join(__dirname, '../../tools/devops/analytics/posthog-test-collector.mjs')).href
    );
    const key = ['phc', 'f22', 'controlled', 'fixture'].join('_');
    collector = await startPostHogTestCollector({
      apiKey: key,
      allowedOrigin: 'file://',
      flags: { 'telemetry-click-firehose': false },
    });
    collectorAllocated = true;
    process.env.POSTHOG_HOST = collector.url;
    process.env.POSTHOG_API_KEY = key;
  } catch (value) {
    const primary = rememberF22Primary(value);
    await finishCollector(primary);
    throw value;
  }
});
test.afterAll(async () => {
  await finishCollector(firstF22Primary);
});

type Bridge = {
  openProjectSourceForTest(
    source: WorkspaceSource,
    options: OpenWorkspaceOptions
  ): Promise<boolean>;
  getWorkspaceRootPaths(): string[];
};
function root(label: string) {
  const base = join(homedir(), '.waypoint-test');
  mkdirSync(base, { recursive: true });
  const path = mkdtempSync(join(base, `f22-${label}-`));
  writeFileSync(join(path, 'controlled.txt'), 'Harmless project fixture\n');
  return path;
}
function open(page: Page, path: string, options: OpenWorkspaceOptions = {}) {
  return page.evaluate(
    async ({ path, options }) =>
      (window as unknown as { __test: Bridge }).__test.openProjectSourceForTest(
        { kind: 'local-folder', path },
        { inPlace: true, makeCurrent: true, telemetrySource: 'e2e', ...options }
      ),
    { path, options }
  );
}
function roots(page: Page) {
  return page.evaluate(() =>
    (window as unknown as { __test: Bridge }).__test.getWorkspaceRootPaths()
  );
}
async function installFault(
  app: ElectronApplication,
  input: {
    channel:
      | 'db:execute'
      | 'db:ensureWorkspaceOwner'
      | 'db:select'
      | 'workspace:listChildren'
      | 'workspace:indexManagedCatalogHead';
    mode: 'hold' | 'fail' | 'hold-result';
    root?: string;
    selection?: boolean;
    reconcileOwnerOnly?: boolean;
  }
) {
  await app.evaluate(({ ipcMain }, input) => {
    type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const original = handlers.get(input.channel);
    if (!original) throw new Error(`Native handler is unavailable: ${input.channel}`);
    let hits = 0;
    let captured = 0;
    let settled = 0;
    let heldSettled = 0;
    let release!: () => void;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    ipcMain.removeHandler(input.channel);
    ipcMain.handle(input.channel, async (event, ...args: unknown[]) => {
      const [sql, params] = args;
      const request = args[0] as
        | {
            workspaceRoot?: string;
            parentRelativePath?: string;
            repoPath?: string;
            healWorkingTree?: boolean;
            mutationToken?: string;
          }
        | undefined;
      const matches =
        input.channel === 'workspace:listChildren'
          ? request?.workspaceRoot === input.root && request?.parentRelativePath === ''
          : input.channel === 'workspace:indexManagedCatalogHead'
            ? request?.repoPath === input.root &&
              (!input.reconcileOwnerOnly ||
                (request.healWorkingTree === true && typeof request.mutationToken === 'string'))
            : input.channel === 'db:ensureWorkspaceOwner'
              ? sql === input.root
              : typeof sql === 'string' &&
                (input.channel === 'db:execute'
                  ? (input.selection
                      ? /insert\s+into\s+"?settings"?/i.test(sql)
                      : /insert\s+into\s+"?workspaces"?/i.test(sql)) &&
                    Array.isArray(params) &&
                    params.includes(input.root)
                  : /from\s+"?workspaces"?/i.test(sql));
      if (matches) {
        hits += 1;
        if (input.mode === 'fail') {
          const message =
            input.channel === 'workspace:indexManagedCatalogHead'
              ? 'CONTROLLED_F22_MANAGED_INDEX_REFUSAL'
              : input.channel === 'workspace:listChildren'
                ? 'Controlled project tree read refusal'
                : 'Controlled project library read refusal';
          throw new Error(message);
        }
        if (input.mode === 'hold' && hits === 1) await gate;
        if (input.mode === 'hold-result' && hits === 1) {
          const result = await original(event, ...args);
          captured += 1;
          await gate;
          settled += 1;
          heldSettled += 1;
          return result;
        }
      }
      const result = await original(event, ...args);
      if (matches) settled += 1;
      return result;
    });
    (
      globalThis as typeof globalThis & {
        __f22Fault?: {
          hits(): number;
          captured(): number;
          settled(): number;
          heldSettled(): number;
          release(): void;
          restore(): void;
        };
      }
    ).__f22Fault = {
      hits: () => hits,
      captured: () => captured,
      settled: () => settled,
      heldSettled: () => heldSettled,
      release,
      restore: () => {
        release();
        ipcMain.removeHandler(input.channel);
        ipcMain.handle(input.channel, original);
      },
    };
  }, input);
}
type NativeStatement = { sql: string; params: Array<string | number | null> };
async function runNativeStatements(
  electronApp: ElectronApplication,
  statements: NativeStatement[]
): Promise<number[]> {
  return electronApp.evaluate(async ({ app }, statements) => {
    const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
    const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
    const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
    const Database = createRequire(join(app.getAppPath(), 'package.json'))(
      'better-sqlite3'
    ) as typeof import('better-sqlite3');
    const db = new Database(join(app.getPath('userData'), 'dnaforge.db'), {
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout = 5000');
      db.pragma('foreign_keys = ON');
      return statements.map(({ sql, params }) => db.prepare(sql).run(...params).changes);
    } finally {
      db.close();
    }
  }, statements);
}
async function control(
  app: ElectronApplication,
  action: 'hits' | 'captured' | 'settled' | 'heldSettled' | 'release' | 'restore'
) {
  return app.evaluate((_electron, action) => {
    const fault = (
      globalThis as typeof globalThis & {
        __f22Fault?: {
          hits(): number;
          captured(): number;
          settled(): number;
          heldSettled(): number;
          release(): void;
          restore(): void;
        };
      }
    ).__f22Fault;
    if (!fault) throw new Error('F22 fault owner missing');
    return fault[action]();
  }, action);
}

test('held registration A cannot lose added B, revive removed C or seize B selection', async ({
  page,
  electronApp,
}) => {
  return withF22Primary(async () => {
    const a = root('a'),
      b = root('b'),
      c = root('c');
    expect(await open(page, c)).toBe(true);
    await installFault(electronApp, { channel: 'db:ensureWorkspaceOwner', mode: 'hold', root: a });
    const openingA = open(page, a);
    let bodyFailure: F22Primary | undefined;
    try {
      await expect.poll(() => control(electronApp, 'hits')).toBe(1);
      expect(await roots(page)).not.toContain(a);
      expect(await open(page, b)).toBe(true);
      await page.evaluate((path) => {
        const state = (
          window as unknown as {
            __workspaceStore: { getState(): { removeFolder(path: string): void } };
          }
        ).__workspaceStore.getState();
        state.removeFolder(path);
      }, c);
      await control(electronApp, 'release');
      expect(await openingA).toBe(true);
      const collection = await roots(page);
      expect(collection).toEqual(expect.arrayContaining([a, b]));
      expect(collection).not.toContain(c);
      const selected = await page.evaluate(
        () =>
          (
            window as unknown as {
              __workspaceStore: { getState(): { selectedPath: string | null } };
            }
          ).__workspaceStore.getState().selectedPath
      );
      expect(selected).toBe(b);
      const registered = await page.evaluate(
        async (paths) =>
          window.electronAPI.db.select<{ path: string }[]>(
            'SELECT path FROM workspaces WHERE path IN (?, ?)',
            paths
          ),
        [a, b]
      );
      expect(registered.map((row) => row.path).sort()).toEqual([a, b].sort());
      await expect(
        page
          .locator('[data-workspace-root-path]')
          .filter({ has: page.getByText('controlled.txt', { exact: true }) })
          .first()
      ).toBeVisible();
    } catch (value) {
      bodyFailure = rememberF22Primary(value);
      throw value;
    } finally {
      await finishF22Cleanup('native fault', bodyFailure, [
        { stage: 'restore native fault', run: () => control(electronApp, 'restore') },
        { stage: 'settle pending open A', run: () => openingA },
      ]);
    }
  });
});

test('a newer replace supersedes held older open without removing its native authority guard', async ({
  page,
  electronApp,
}) => {
  return withF22Primary(async () => {
    const a = root('old'),
      b = root('replacement');
    await installFault(electronApp, { channel: 'db:ensureWorkspaceOwner', mode: 'hold', root: a });
    const openingA = open(page, a);
    let bodyFailure: F22Primary | undefined;
    try {
      await expect.poll(() => control(electronApp, 'hits')).toBe(1);
      expect(await open(page, b, { replaceCurrent: true })).toBe(true);
      await control(electronApp, 'release');
      expect(await openingA).toBe(false);
      expect(await roots(page)).toContain(b);
      expect(await roots(page)).not.toContain(a);
    } catch (value) {
      bodyFailure = rememberF22Primary(value);
      throw value;
    } finally {
      await finishF22Cleanup('native fault', bodyFailure, [
        { stage: 'restore native fault', run: () => control(electronApp, 'restore') },
        { stage: 'settle pending open A', run: () => openingA },
      ]);
    }
  });
});

test('native library first-read and refresh failure show recovery while preserving roots and create draft', async ({
  page,
  electronApp,
}) => {
  return withF22Primary(async () => {
    await page.evaluate(async () =>
      (window as unknown as { __test: Bridge }).__test.openProjectSourceForTest(
        { kind: 'empty', name: 'F22 controlled project' },
        { makeCurrent: true, telemetrySource: 'e2e' }
      )
    );
    const before = await roots(page);
    await installFault(electronApp, { channel: 'db:select', mode: 'fail' });
    let bodyFailure: F22Primary | undefined;
    try {
      await page.getByRole('button', { name: 'Manage projects', exact: true }).click();
      const popover = page.getByTestId('project-switcher-popover');
      await expect(popover.getByRole('alert')).toContainText('Could not load your projects');
      await expect(popover.getByText('No current projects', { exact: true })).toHaveCount(0);
      await control(electronApp, 'restore');
      await popover.getByRole('button', { name: 'Retry projects' }).click();
      await expect(popover.getByText('F22 controlled project', { exact: true })).toBeVisible();
      await popover.getByTestId('project-switcher-new-project').click();
      await popover.getByLabel('New project name').fill('F22 unsent draft');
      await installFault(electronApp, { channel: 'db:select', mode: 'fail' });
      await popover.getByRole('button', { name: 'Refresh projects' }).click();
      await expect(popover.getByRole('alert')).toContainText('Showing the last loaded projects');
      await expect(popover.getByText('F22 controlled project', { exact: true })).toBeVisible();
      await expect(popover.getByLabel('New project name')).toHaveValue('F22 unsent draft');
      expect(await roots(page)).toEqual(before);
      await control(electronApp, 'restore');
      await popover.getByRole('button', { name: 'Retry projects' }).click();
      await expect(popover.getByRole('alert')).toHaveCount(0);
      await expect(popover.getByLabel('New project name')).toHaveValue('F22 unsent draft');
    } catch (value) {
      bodyFailure = rememberF22Primary(value);
      throw value;
    } finally {
      await finishF22Cleanup('native fault', bodyFailure, [
        { stage: 'restore native fault', run: () => control(electronApp, 'restore') },
      ]);
    }
  });
});

test('accepted empty project reaches separate native index and visible-tree receipts without private lifecycle fields', async ({
  page,
}) => {
  return withF22Primary(async () => {
    await page.evaluate(async () => {
      const bridge = (
        window as unknown as { __test: { setAnalyticsConsent(value: boolean): Promise<void> } }
      ).__test;
      await bridge.setAnalyticsConsent(true);
    });
    const after = collector.cursor();
    await page.getByRole('button', { name: 'Manage projects', exact: true }).click();
    const popover = page.getByTestId('project-switcher-popover');
    await popover.getByTestId('project-switcher-new-project').click();
    await popover.getByLabel('New project name').fill('F22 controlled private label');
    await popover.getByTestId('project-switcher-new-project-create').click();
    await expect(popover).toHaveCount(0);
    const visible = await collector.waitForAcceptedEvent(
      (event) =>
        event.event === 'project_lifecycle_observed' &&
        event.properties?.project_source === 'empty' &&
        event.properties?.project_phase === 'tree_ready',
      { after, timeoutMs: 15_000 }
    );
    const operationId = visible.properties?.operation_id;
    expect(operationId).toMatch(/^[a-f0-9-]{36}$/);
    await collector.waitForAcceptedEvent(
      (event) =>
        event.event === 'project_lifecycle_observed' &&
        event.properties?.operation_id === operationId &&
        event.properties?.project_phase === 'indexed',
      { after, timeoutMs: 15_000 }
    );
    const lifecycle = collector
      .eventsSince(after)
      .filter(
        (event) =>
          event.event === 'project_lifecycle_observed' &&
          event.properties?.operation_id === operationId
      );
    const phases = lifecycle.map((event) => event.properties?.project_phase);
    for (const phase of ['accepted', 'minted', 'registered', 'mounted', 'indexed', 'tree_ready'])
      expect(phases.filter((value) => value === phase)).toHaveLength(1);
    expect(phases.indexOf('registered')).toBeLessThan(phases.indexOf('mounted'));
    expect(phases.indexOf('mounted')).toBeLessThan(phases.indexOf('tree_ready'));
    expect(JSON.stringify(lifecycle)).not.toContain('F22 controlled private label');
    for (const path of await roots(page)) expect(JSON.stringify(lifecycle)).not.toContain(path);
    expect(
      collector
        .eventsSince(after)
        .filter(
          (event) =>
            event.event === 'telemetry_payload_rejected' &&
            event.properties?.rejected_event === 'project_lifecycle_observed'
        )
    ).toEqual([]);
  });
});

for (const sourceClass of ['local', 'managed_import', 'reference'] as const) {
  test(`controlled ${sourceClass} source retains native root authority and current-generation receipts`, async ({
    page,
  }) => {
    return withF22Primary(async () => {
      await page.evaluate(async () =>
        (
          window as unknown as { __test: { setAnalyticsConsent(value: boolean): Promise<void> } }
        ).__test.setAnalyticsConsent(true)
      );
      const sourceRoot = root(sourceClass);
      const before = await roots(page);
      const after = collector.cursor();
      const accepted = await page.evaluate(
        async ({ sourceRoot, sourceClass }) => {
          const bridge = (window as unknown as { __test: Bridge }).__test;
          return bridge.openProjectSourceForTest(
            {
              kind: 'local-folder',
              path: sourceRoot,
              ...(sourceClass === 'reference' ? { pinned: true } : {}),
            },
            {
              inPlace: sourceClass !== 'managed_import',
              makeCurrent: true,
              telemetrySource: 'recent',
            }
          );
        },
        { sourceRoot, sourceClass }
      );
      expect(accepted).toBe(true);
      const added = (await roots(page)).filter((path) => !before.includes(path));
      expect(added).toHaveLength(1);
      const openedRoot = added[0];
      if (sourceClass === 'managed_import') expect(openedRoot).not.toBe(sourceRoot);
      else expect(openedRoot).toBe(sourceRoot);
      const operationId = await page.evaluate(
        (path) =>
          (
            window as unknown as {
              __test: { projectLifecycleOperationForTest(root: string): string | undefined };
            }
          ).__test.projectLifecycleOperationForTest(path),
        openedRoot
      );
      expect(operationId).toMatch(/^[a-f0-9-]{36}$/);
      await collector.waitForAcceptedEvent(
        (event) =>
          event.event === 'project_lifecycle_observed' &&
          event.properties?.operation_id === operationId &&
          event.properties?.project_phase === 'tree_ready',
        { after, timeoutMs: 15_000 }
      );
      const receipt = collector
        .eventsSince(after)
        .filter(
          (event) =>
            event.event === 'project_lifecycle_observed' &&
            event.properties?.operation_id === operationId
        );
      expect(
        receipt.filter((event) => event.properties?.project_phase === 'accepted')
      ).toHaveLength(1);
      expect(
        receipt.find((event) => event.properties?.project_phase === 'mounted')?.properties
      ).toMatchObject({
        project_authority: sourceClass === 'reference' ? 'reference' : 'writable',
        workspace_source: 'recent',
        project_source: sourceClass === 'reference' ? 'local' : sourceClass,
      });
      expect(JSON.stringify(receipt)).not.toContain(sourceRoot);
      expect(JSON.stringify(receipt)).not.toContain(openedRoot);
      const state = await page.evaluate((path) => {
        const store = (
          window as unknown as {
            __workspaceStore: { getState(): { folders: { path: string; pinned?: boolean }[] } };
          }
        ).__workspaceStore.getState();
        return store.folders.find((folder) => folder.path === path);
      }, openedRoot);
      expect(Boolean(state?.pinned)).toBe(sourceClass === 'reference');
      const native = await page.evaluate(
        async (path) =>
          window.electronAPI.db.select<{ access_mode: string }[]>(
            'SELECT access_mode FROM workspaces WHERE path = ?',
            [path]
          ),
        openedRoot
      );
      expect(native).toHaveLength(1);
      expect(native[0].access_mode).toBe(sourceClass === 'reference' ? 'reference' : 'writable');
    });
  });
}

test('late compatibility acknowledgement cannot replace a newer accepted selection', async ({
  page,
  electronApp,
}) => {
  return withF22Primary(async () => {
    const a = root('selection-old'),
      b = root('selection-new');
    await installFault(electronApp, {
      channel: 'db:execute',
      mode: 'hold',
      root: a,
      selection: true,
    });
    const openingA = open(page, a);
    let openingB: Promise<boolean> | undefined;
    let bodyFailure: F22Primary | undefined;
    try {
      await expect.poll(() => control(electronApp, 'hits')).toBe(1);
      openingB = open(page, b);
      await expect.poll(() => roots(page)).toContain(b);
      await control(electronApp, 'release');
      expect(await openingA).toBe(true);
      expect(await openingB).toBe(true);
      const selected = await page.evaluate(
        () =>
          (
            window as unknown as {
              __workspaceStore: { getState(): { selectedPath: string | null } };
            }
          ).__workspaceStore.getState().selectedPath
      );
      expect(selected).toBe(b);
      const current = await page.evaluate(async () =>
        window.electronAPI.db.select<{ value: string }[]>(
          "SELECT value FROM settings WHERE key = 'current_workspace_path'"
        )
      );
      expect(current).toEqual([{ value: b }]);
    } catch (value) {
      bodyFailure = rememberF22Primary(value);
      throw value;
    } finally {
      await finishF22Cleanup('native fault', bodyFailure, [
        { stage: 'restore native fault', run: () => control(electronApp, 'restore') },
        { stage: 'settle pending open A', run: () => openingA },
        { stage: 'settle pending open B', run: () => openingB },
      ]);
    }
  });
});

test('native consent refusal leaves project behavior intact and emits no lifecycle backlog', async ({
  page,
}) => {
  return withF22Primary(async () => {
    const path = root('consent');
    await page.evaluate(async () =>
      (
        window as unknown as { __test: { setAnalyticsConsent(value: boolean): Promise<void> } }
      ).__test.setAnalyticsConsent(false)
    );
    const after = collector.cursor();
    expect(await open(page, path)).toBe(true);
    expect(await roots(page)).toContain(path);
    await collector.waitForTrafficQuiet({ quietMs: 200, timeoutMs: 5000 });
    expect(
      collector.eventsSince(after).filter((event) => event.event === 'project_lifecycle_observed')
    ).toEqual([]);
    await page.evaluate(async () =>
      (
        window as unknown as { __test: { setAnalyticsConsent(value: boolean): Promise<void> } }
      ).__test.setAnalyticsConsent(true)
    );
    await collector.waitForTrafficQuiet({ quietMs: 200, timeoutMs: 5000 });
    expect(
      collector.eventsSince(after).filter((event) => event.event === 'project_lifecycle_observed')
    ).toEqual([]);
  });
});

async function operation(page: Page, path: string) {
  return page.evaluate(
    (path) =>
      (
        window as unknown as {
          __test: {
            projectLifecycleOperationForTest(root: string): string | undefined;
          };
        }
      ).__test.projectLifecycleOperationForTest(path),
    path
  );
}
function phases(after: number, operationId: string | undefined) {
  expect(operationId).toMatch(/^[a-f0-9-]{36}$/);
  return collector
    .eventsSince(after)
    .filter(
      (event) =>
        event.event === 'project_lifecycle_observed' &&
        event.properties?.operation_id === operationId
    )
    .map((event) => event.properties?.project_phase);
}
async function phase(after: number, operationId: string | undefined, value: string) {
  expect(operationId).toMatch(/^[a-f0-9-]{36}$/);
  const receipt = await collector.waitForAcceptedEvent(
    (event) =>
      event.event === 'project_lifecycle_observed' &&
      event.properties?.operation_id === operationId &&
      event.properties?.project_phase === value,
    { after, timeoutMs: 15_000 }
  );
  expect(receipt.properties?.occurred_at_ms).toEqual(expect.any(Number));
  return receipt;
}
async function consent(page: Page) {
  await page.evaluate(async () =>
    (
      window as unknown as {
        __test: {
          setAnalyticsConsent(value: boolean): Promise<void>;
        };
      }
    ).__test.setAnalyticsConsent(true)
  );
}
function tree(page: Page, path: string) {
  return page.locator(`[data-workspace-root-path=${JSON.stringify(path)}]`);
}

test('current tree read failure stays failed until native Retry settles the same operation', async ({
  page,
  electronApp,
}) => {
  return withF22Primary(async () => {
    await consent(page);
    const path = root('tree-recovery');
    const after = collector.cursor();
    await installFault(electronApp, {
      channel: 'workspace:listChildren',
      mode: 'fail',
      root: path,
    });
    let bodyFailure: F22Primary | undefined;
    try {
      expect(await open(page, path)).toBe(true);
      const owner = await operation(page, path);
      await phase(after, owner, 'tree_failed');
      await expect(
        tree(page, path).getByRole('button', { name: 'Retry', exact: true })
      ).toBeVisible();
      expect(phases(after, owner)).not.toContain('tree_ready');
      expect(await roots(page)).toContain(path);
      const registered = await page.evaluate(
        async (path) =>
          window.electronAPI.db.select<{ path: string }[]>(
            'SELECT path FROM workspaces WHERE path = ?',
            [path]
          ),
        path
      );
      expect(registered).toEqual([{ path }]);
      await control(electronApp, 'restore');
      const retryAfter = collector.cursor();
      await tree(page, path).getByRole('button', { name: 'Retry', exact: true }).click();
      await phase(retryAfter, owner, 'tree_ready');
      expect(await operation(page, path)).toBe(owner);
      await expect(tree(page, path).getByText('controlled.txt', { exact: true })).toBeVisible();
      await expect(
        tree(page, path).getByRole('button', { name: 'Retry', exact: true })
      ).toHaveCount(0);
      expect(phases(after, owner).filter((value) => value === 'tree_failed')).toHaveLength(1);
      expect(phases(after, owner).filter((value) => value === 'tree_ready')).toHaveLength(1);
    } catch (value) {
      bodyFailure = rememberF22Primary(value);
      throw value;
    } finally {
      await finishF22Cleanup('native fault', bodyFailure, [
        { stage: 'restore native fault', run: () => control(electronApp, 'restore') },
      ]);
    }
  });
});

test('late real tree result cannot roll back a newer same-root owner', async ({
  page,
  electronApp,
}) => {
  return withF22Primary(async () => {
    await consent(page);
    const path = root('tree-stale');
    const after = collector.cursor();
    await installFault(electronApp, {
      channel: 'workspace:listChildren',
      mode: 'hold-result',
      root: path,
    });
    let bodyFailure: F22Primary | undefined;
    try {
      expect(await open(page, path)).toBe(true);
      await expect.poll(() => control(electronApp, 'captured')).toBe(1);
      const oldOwner = await operation(page, path);
      writeFileSync(join(path, 'current-generation.txt'), 'Current controlled generation\n');
      expect(await open(page, path)).toBe(true);
      const currentOwner = await operation(page, path);
      expect(currentOwner).not.toBe(oldOwner);
      await phase(after, currentOwner, 'tree_ready');
      await expect(
        tree(page, path).getByText('current-generation.txt', { exact: true })
      ).toBeVisible();
      await control(electronApp, 'release');
      await expect.poll(() => control(electronApp, 'heldSettled')).toBe(1);
      await expect.poll(() => control(electronApp, 'settled')).toBeGreaterThanOrEqual(2);
      await page.evaluate(async (path) => {
        await window.electronAPI.workspace.listChildren({
          workspaceRoot: path,
          parentRelativePath: '',
        });
        await new Promise<void>((done) => requestAnimationFrame(() => done()));
      }, path);
      await collector.waitForTrafficQuiet({ quietMs: 200, timeoutMs: 5000 });
      expect(await operation(page, path)).toBe(currentOwner);
      await expect(
        tree(page, path).getByText('current-generation.txt', { exact: true })
      ).toBeVisible();
      expect(phases(after, oldOwner)).toContain('superseded');
      const supersededAt = Number(
        (await phase(after, oldOwner, 'superseded')).properties?.occurred_at_ms
      );
      expect(Number.isFinite(supersededAt)).toBe(true);
      expect(
        collector
          .eventsSince(after)
          .filter(
            (event) =>
              event.event === 'project_lifecycle_observed' &&
              event.properties?.operation_id === oldOwner &&
              Number(event.properties?.occurred_at_ms) > supersededAt
          )
          .map((event) => event.properties?.project_phase)
      ).not.toContain('tree_ready');
      expect(phases(after, currentOwner).filter((value) => value === 'tree_ready')).toHaveLength(1);
    } catch (value) {
      bodyFailure = rememberF22Primary(value);
      throw value;
    } finally {
      await finishF22Cleanup('native fault', bodyFailure, [
        { stage: 'restore native fault', run: () => control(electronApp, 'restore') },
      ]);
    }
  });
});

test('failed native managed index recovers through the visible project Retry and keeps its owner', async ({
  page,
  electronApp,
}) => {
  return withF22Primary(async () => {
    await consent(page);
    const sourcePath = root('index-recovery');
    writeFileSync(join(sourcePath, 'controlled.faa'), '>controlled-protein\nMKWVTFISLL\n');
    const managed = await page.evaluate(
      (sourcePath) => window.electronAPI.workspace.importManaged({ sourcePath }),
      sourcePath
    );
    const path = managed.repoPath;
    const after = collector.cursor();
    await installFault(electronApp, {
      channel: 'workspace:indexManagedCatalogHead',
      mode: 'fail',
      root: path,
    });
    const failedMount = page
      .waitForEvent('console', {
        predicate: (message) =>
          message.text().includes('[App] Failed to reconcile workspace on mount:') &&
          message.text().includes('CONTROLLED_F22_MANAGED_INDEX_REFUSAL'),
        timeout: 15_000,
      })
      .then(
        () => true,
        () => false
      );
    let bodyFailure: F22Primary | undefined;
    try {
      expect(await open(page, path)).toBe(true);
      const owner = await operation(page, path);
      await phase(after, owner, 'index_failed');
      expect(await failedMount, 'the failed mount must release its existing retry latch').toBe(
        true
      );
      expect(await control(electronApp, 'hits')).toBeGreaterThanOrEqual(1);
      expect(phases(after, owner)).not.toContain('indexed');
      expect(await roots(page)).toContain(path);
      await control(electronApp, 'restore');
      await installFault(electronApp, {
        channel: 'workspace:indexManagedCatalogHead',
        mode: 'hold-result',
        root: path,
      });
      const retryAfter = collector.cursor();
      await expect(tree(page, path).getByTestId('project-index-error')).toBeVisible();
      await tree(page, path)
        .getByRole('button', { name: 'Retry project records', exact: true })
        .click();
      await expect.poll(() => control(electronApp, 'captured')).toBe(1);
      expect(phases(retryAfter, owner)).not.toContain('indexed');
      await control(electronApp, 'release');
      await phase(retryAfter, owner, 'indexed');
      await expect.poll(() => control(electronApp, 'heldSettled')).toBe(1);
      expect(await operation(page, path)).toBe(owner);
      expect(phases(after, owner).filter((value) => value === 'index_failed')).toHaveLength(1);
      expect(phases(after, owner).filter((value) => value === 'indexed')).toHaveLength(1);
      await expect
        .poll(async () =>
          page.evaluate(
            async (path) =>
              window.electronAPI.db.select<{ path: string; status: string }[]>(
                'SELECT path, status FROM catalog_entity_files WHERE path = ? AND status = ?',
                [path, 'current']
              ),
            join(path, 'controlled.faa')
          )
        )
        .toEqual([{ path: join(path, 'controlled.faa'), status: 'current' }]);
      await expect(tree(page, path).getByText('controlled.txt', { exact: true })).toBeVisible();
    } catch (value) {
      bodyFailure = rememberF22Primary(value);
      throw value;
    } finally {
      await finishF22Cleanup('native fault', bodyFailure, [
        { stage: 'restore native fault', run: () => control(electronApp, 'restore') },
      ]);
    }
  });
});

test.describe('canonical reference production restart', () => {
  test.use({ startupMode: 'production-empty' });

  test('canonical directory alias and retained reference survive replacement and native restart', async ({
    page,
    electronApp,
    relaunchElectron,
  }) => {
    return withF22Primary(async () => {
      const path = root('canonical');
      const referenceSource = root('reference-retained');
      const reference = await page.evaluate(
        async (sourcePath) =>
          (await window.electronAPI.workspace.importManaged({ sourcePath })).repoPath,
        referenceSource
      );
      const alias = join(root('alias-container'), 'linked-root');
      symlinkSync(path, alias, 'dir');
      const acceptedReference = await page.evaluate(
        (path) =>
          (window as unknown as { __test: Bridge }).__test.openProjectSourceForTest(
            { kind: 'local-folder', path, pinned: true },
            { inPlace: true, makeCurrent: false, telemetrySource: 'e2e' }
          ),
        reference
      );
      expect(acceptedReference).toBe(true);
      expect(await open(page, path)).toBe(true);
      expect(await open(page, `${path}/`)).toBe(true);
      expect((await roots(page)).filter((value) => value === path)).toHaveLength(1);
      expect(await open(page, alias)).toBe(true);
      const canonicalCollection = await roots(page);
      expect(canonicalCollection.filter((value) => value === path || value === alias)).toEqual([
        path,
      ]);
      const canonicalRows = await page.evaluate(
        async (paths) =>
          window.electronAPI.db.select<{ path: string }[]>(
            'SELECT path FROM workspaces WHERE path IN (?, ?)',
            paths
          ),
        [path, alias]
      );
      expect(canonicalRows).toEqual([{ path }]);
      const replacement = root('alias-replacement');
      expect(await open(page, replacement, { replaceCurrent: true })).toBe(true);
      const collection = await roots(page);
      expect(collection).toContain(reference);
      expect(collection).toContain(replacement);
      expect(collection).not.toContain(path);
      expect(collection).not.toContain(alias);
      const referenceState = await page.evaluate(
        (path) =>
          (
            window as unknown as {
              __workspaceStore: {
                getState(): {
                  folders: { path: string; pinned?: boolean }[];
                };
              };
            }
          ).__workspaceStore
            .getState()
            .folders.find((folder) => folder.path === path),
        reference
      );
      expect(referenceState?.pinned).toBe(true);
      const authority = await page.evaluate(
        async (path) =>
          window.electronAPI.db.select<{ access_mode: string }[]>(
            'SELECT access_mode FROM workspaces WHERE path = ?',
            [path]
          ),
        reference
      );
      expect(authority).toEqual([{ access_mode: 'reference' }]);
      const [retired] = await runNativeStatements(electronApp, [
        {
          sql: 'UPDATE workspaces SET archived_at = ? WHERE path = ? AND archived_at IS NULL',
          params: [Date.now(), path],
        },
      ]);
      expect(retired).toBe(1);
      const restartedApp = await relaunchElectron(undefined, 'app');
      const restarted = await restartedApp.firstWindow();
      await restarted.waitForLoadState('domcontentloaded');
      await restarted.waitForFunction(
        () =>
          typeof (window as unknown as { __test?: Partial<Bridge> }).__test
            ?.getWorkspaceRootPaths === 'function'
      );
      await expect.poll(() => roots(restarted)).toContain(reference);
      const reopened = await roots(restarted);
      expect(reopened).toContain(replacement);
      expect(reopened).not.toContain(path);
      expect(reopened).not.toContain(alias);
      const durable = await restarted.evaluate(
        async ({ reference, path, alias }) => ({
          authority: await window.electronAPI.db.select<{ access_mode: string }[]>(
            'SELECT access_mode FROM workspaces WHERE path = ?',
            [reference]
          ),
          canonical: await window.electronAPI.db.select<{ path: string }[]>(
            'SELECT path FROM workspaces WHERE path IN (?, ?)',
            [path, alias]
          ),
          reference: (
            window as unknown as {
              __workspaceStore: { getState(): { folders: { path: string; pinned?: boolean }[] } };
            }
          ).__workspaceStore
            .getState()
            .folders.find((folder) => folder.path === reference),
        }),
        { reference, path, alias }
      );
      expect(durable.authority).toEqual([{ access_mode: 'reference' }]);
      expect(durable.canonical).toEqual([{ path }]);
      expect(durable.reference?.pinned).toBe(true);
    });
  });
});

test('a successfully completed old native index cannot settle a newer same-root lifecycle', async ({
  page,
  electronApp,
}) => {
  return withF22Primary(async () => {
    await consent(page);
    const source = root('stale-index');
    writeFileSync(join(source, 'original.faa'), '>original\nMKWVTFISLL\n');
    const managed = await page.evaluate(
      (sourcePath) => window.electronAPI.workspace.importManaged({ sourcePath }),
      source
    );
    const path = managed.repoPath;
    await installFault(electronApp, {
      channel: 'workspace:indexManagedCatalogHead',
      mode: 'hold-result',
      root: path,
      reconcileOwnerOnly: true,
    });
    let primary: F22Primary | undefined;
    try {
      const acceptedAfter = collector.cursor();
      expect(await open(page, path)).toBe(true);
      const oldOwner = await operation(page, path);
      await expect.poll(() => control(electronApp, 'captured')).toBe(1);
      await page.evaluate((root) => {
        const state = { count: 0, listener: (_event: Event) => {} };
        state.listener = (event: Event) => {
          if ((event as CustomEvent<{ workspaceRoot: string }>).detail.workspaceRoot === root)
            state.count += 1;
        };
        window.addEventListener('waypoint:workspace-reconciled', state.listener);
        (window as unknown as { __f22IndexObservation: typeof state }).__f22IndexObservation =
          state;
      }, path);
      expect(await open(page, path)).toBe(true);
      const currentOwner = await operation(page, path);
      expect(currentOwner).not.toBe(oldOwner);
      const afterNewOwner = collector.cursor();
      await control(electronApp, 'release');
      await expect.poll(() => control(electronApp, 'heldSettled')).toBe(1);
      const reconciledAfterIdle = () =>
        page.evaluate(async (root) => {
          const target = window as unknown as {
            __test: { waitForWorkspaceReconcileIdle(root: string): Promise<void> };
            __f22IndexObservation: { count: number };
          };
          await target.__test.waitForWorkspaceReconcileIdle(root);
          return target.__f22IndexObservation.count;
        }, path);
      await expect.poll(reconciledAfterIdle).toBe(1);
      expect(await reconciledAfterIdle()).toBe(1);
      expect(phases(afterNewOwner, oldOwner)).not.toContain('indexed');
      expect(phases(afterNewOwner, currentOwner)).not.toContain('indexed');
      await control(electronApp, 'restore');
      const afterCurrent = collector.cursor();
      writeFileSync(join(path, 'current-generation.faa'), '>current\nMPEPTIDE\n');
      await page.evaluate(
        (workspaceRoot) =>
          window.dispatchEvent(
            new CustomEvent('waypoint:workspace-files-changed', { detail: { workspaceRoot } })
          ),
        path
      );
      await phase(afterCurrent, currentOwner, 'indexed');
      await phase(acceptedAfter, currentOwner, 'tree_ready');
      await expect(
        tree(page, path).locator(
          `[data-entry-path=${JSON.stringify(join(path, 'current-generation.faa'))}]`
        )
      ).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as unknown as { __f22IndexObservation: { count: number } })
                .__f22IndexObservation.count
          )
        )
        .toBeGreaterThanOrEqual(2);
      await expect
        .poll(() =>
          page.evaluate(
            (file) =>
              window.electronAPI.db.select<{ path: string; status: string }[]>(
                'SELECT path, status FROM catalog_entity_files WHERE path = ? AND status = ?',
                [file, 'current']
              ),
            join(path, 'current-generation.faa')
          )
        )
        .toEqual([{ path: join(path, 'current-generation.faa'), status: 'current' }]);
      await collector.waitForTrafficQuiet({ quietMs: 200, timeoutMs: 5000 });
      expect(phases(afterNewOwner, oldOwner)).not.toContain('indexed');
      expect(
        phases(afterNewOwner, currentOwner).filter((value) => value === 'indexed')
      ).toHaveLength(1);
    } catch (value) {
      primary = rememberF22Primary(value);
      throw value;
    } finally {
      await finishF22Cleanup('stale native index', primary, [
        { stage: 'restore native fault', run: () => control(electronApp, 'restore') },
        {
          stage: 'settle native index',
          run: () =>
            page.evaluate(
              (root) =>
                (
                  window as unknown as {
                    __test: { waitForWorkspaceReconcileIdle(root: string): Promise<void> };
                  }
                ).__test.waitForWorkspaceReconcileIdle(root),
              path
            ),
        },
        {
          stage: 'restore native fault',
          run: () =>
            page.evaluate(() => {
              const target = window as unknown as {
                __f22IndexObservation?: { listener: (event: Event) => void };
              };
              if (target.__f22IndexObservation)
                window.removeEventListener(
                  'waypoint:workspace-reconciled',
                  target.__f22IndexObservation.listener
                );
              delete target.__f22IndexObservation;
            }),
        },
      ]);
    }
  });
});

test('a real partial native catalog read preserves files and recovers through its visible Retry', async ({
  page,
  electronApp,
}) => {
  return withF22Primary(async () => {
    await consent(page);
    const path = root('partial-catalog');
    expect(await open(page, path)).toBe(true);
    await page.evaluate(
      (root) =>
        (
          window as unknown as {
            __test: { waitForWorkspaceReconcileIdle(root: string): Promise<void> };
          }
        ).__test.waitForWorkspaceReconcileIdle(root),
      path
    );
    const entityId = `f22-controlled-${randomUUID()}`;
    const [workspace] = await page.evaluate(
      (path) =>
        window.electronAPI.db.select<{ id: number }[]>('SELECT id FROM workspaces WHERE path = ?', [
          path,
        ]),
      path
    );
    expect(
      await runNativeStatements(electronApp, [
        {
          sql: "INSERT INTO catalog_entities (id, type, name, locator, storage_type, status, workspace_id, created_at, updated_at) VALUES (?, 'sample', 'Controlled catalog fixture', ?, 'database', 'active', ?, 0, 0)",
          params: [entityId, `entity://f22/${entityId}`, workspace.id],
        },
        {
          sql: "INSERT INTO catalog_workspace_placements (entity_id, workspace_id, parent_relative_path, display_name, normalized_sibling_name, presentation_kind, status, created_at, updated_at) VALUES (?, ?, '', 'Controlled catalog fixture', 'controlled catalog fixture', 'strain', 'active', 0, 0)",
          params: [entityId, workspace.id],
        },
      ])
    ).toEqual([1, 1]);
    await page.evaluate(() =>
      (
        window as unknown as { __workspaceStore: { getState(): { bumpFileTreeRefresh(): void } } }
      ).__workspaceStore
        .getState()
        .bumpFileTreeRefresh()
    );
    await expect(
      tree(page, path).getByText('Controlled catalog fixture', { exact: true })
    ).toBeVisible();
    let renameAttempted = false;
    let primary: F22Primary | undefined;
    const restore = async () => {
      if (!renameAttempted) return;
      const readNames = async () =>
        (
          await page.evaluate(() =>
            window.electronAPI.db.select<{ name: string }[]>(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('catalog_workspace_placements', 'f22_held_catalog_placements')"
            )
          )
        ).map((row) => row.name);
      const names = await readNames();
      if (names.length !== 1) throw new Error('Controlled catalog schema state is unresolved');
      if (names[0] === 'f22_held_catalog_placements')
        await runNativeStatements(electronApp, [
          {
            sql: 'ALTER TABLE f22_held_catalog_placements RENAME TO catalog_workspace_placements',
            params: [],
          },
        ]);
      const restored = await readNames();
      if (restored.length !== 1 || restored[0] !== 'catalog_workspace_placements')
        throw new Error('Controlled catalog schema restoration is unresolved');
      renameAttempted = false;
    };
    try {
      renameAttempted = true;
      await runNativeStatements(electronApp, [
        {
          sql: 'ALTER TABLE catalog_workspace_placements RENAME TO f22_held_catalog_placements',
          params: [],
        },
      ]);
      const after = collector.cursor();
      expect(await open(page, path)).toBe(true);
      const owner = await operation(page, path);
      await page.evaluate(() =>
        (
          window as unknown as { __workspaceStore: { getState(): { bumpFileTreeRefresh(): void } } }
        ).__workspaceStore
          .getState()
          .bumpFileTreeRefresh()
      );
      await expect(tree(page, path).getByTestId('catalog-listing-partial-error')).toBeVisible();
      await expect(tree(page, path).getByText('controlled.txt', { exact: true })).toBeVisible();
      await phase(after, owner, 'tree_partial');
      expect(phases(after, owner)).not.toContain('tree_ready');
      await restore();
      await tree(page, path)
        .getByRole('button', { name: 'Retry registry items', exact: true })
        .click();
      await expect(tree(page, path).getByTestId('catalog-listing-partial-error')).toHaveCount(0);
      await expect(
        tree(page, path).getByText('Controlled catalog fixture', { exact: true })
      ).toBeVisible();
      await expect(tree(page, path).getByText('controlled.txt', { exact: true })).toBeVisible();
      await phase(after, owner, 'tree_ready');
      expect(await operation(page, path)).toBe(owner);
      const records = await page.evaluate(
        (id) =>
          window.electronAPI.db.select<{ entity_id: string }[]>(
            'SELECT entity_id FROM catalog_workspace_placements WHERE entity_id = ?',
            [id]
          ),
        entityId
      );
      expect(records).toEqual([{ entity_id: entityId }]);
    } catch (value) {
      primary = rememberF22Primary(value);
      throw value;
    } finally {
      await finishF22Cleanup('native partial catalog', primary, [
        { stage: 'restore native fault', run: restore },
      ]);
    }
  });
});
