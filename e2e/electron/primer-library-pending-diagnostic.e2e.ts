// @electron-lane linux
import { test, expect } from './electron-fixtures';

process.env.WAYPOINT_PACKAGED_E2E_SHOW_WINDOW = '1';

const bases = 'ACGTTGCAAGTCCTGATCGATAGCTAGC';
const fixtureRows = Array.from({ length: 375 }, (_, index) => ({
  id: `00000000-0000-4000-9000-${String(index).padStart(12, '0')}`,
  name: index === 0 ? 'POP5_R' : `Existing primer ${index}`,
  sequence: bases,
  length: bases.length,
  notes: 'Retained original notes',
  stock_location: 'Original freezer',
  vendor: 'Original supplier',
  created_at: 1_600_000_000_000,
  updated_at: 1_600_000_010_000,
}));

type RecordedRecoveryCall = {
  startedAt: number;
  finishedAt?: number;
  argumentCount: number;
  status: 'running' | 'returned' | 'thrown';
  result?: unknown;
  error?: { name: string; message: string; stack?: string };
};
type RecoveryDiagnosticState = {
  channel: string;
  installedAt: number;
  calls: RecordedRecoveryCall[];
};

test('diagnostic only records the first native call from visible legacy primer recovery', async ({
  electronApp,
  page,
  workspace,
  relaunchElectron,
}, testInfo) => {
  test.setTimeout(240_000);
  await page.evaluate((root) => window.__test.waitForWorkspaceReconcileIdle(root), workspace.dir);
  await electronApp.evaluate(({ app }, rows) => {
    const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
    const modules = runtime.getBuiltinModule('module') as typeof import('node:module');
    const path = runtime.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = modules.createRequire(path.join(app.getAppPath(), 'package.json'));
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(path.join(app.getPath('userData'), 'dnaforge.db'), {
      fileMustExist: true,
    });
    try {
      if ((db.prepare('SELECT COUNT(*) AS n FROM primers').get() as { n: number }).n !== 0)
        throw new Error('Historical fixture requires an empty isolated library.');
      db.transaction(() => {
        const insert = db.prepare(
          'INSERT INTO primers (id,name,sequence,length,notes,stock_location,vendor,created_at,updated_at,origin,status) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
        );
        for (const row of rows)
          insert.run(
            row.id,
            row.name,
            row.sequence,
            row.length,
            row.notes,
            row.stock_location,
            row.vendor,
            row.created_at,
            row.updated_at,
            'import',
            'received'
          );
        db.prepare('DELETE FROM settings WHERE key IN (?,?,?)').run(
          'original_default_project_identity_v1',
          'default_workspace_path',
          'primer_recovery_inventory_v1'
        );
      })();
    } finally {
      db.close();
    }
  }, fixtureRows);
  const restarted = await relaunchElectron(undefined, 'app');
  page = await restarted.firstWindow();
  const rendererEvents: Array<{ at: number; type: string; message: string; truncated: boolean }> =
    [];
  const retainRendererEvent = (type: string, message: string) => {
    rendererEvents.push({
      at: Date.now(),
      type,
      message: message.slice(0, 4000),
      truncated: message.length > 4000,
    });
    if (rendererEvents.length > 80) rendererEvents.shift();
  };
  page.on('console', (message) => {
    if (message.type() === 'warning' || message.type() === 'error')
      retainRendererEvent(message.type(), message.text());
  });
  page.on('pageerror', (error) => retainRendererEvent('pageerror', error.stack ?? error.message));
  const installation = await restarted.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as typeof ipcMain & { _invokeHandlers?: unknown })._invokeHandlers;
    if (!(handlers instanceof Map))
      throw new Error('Diagnostic requires the actual Electron invoke-handler Map.');
    const matches = [...handlers.entries()].filter(
      ([channel]) =>
        typeof channel === 'string' &&
        /(?:^|[^A-Za-z0-9_])recoverLegacyPrimerLibrary$/u.test(channel)
    );
    if (matches.length !== 1)
      throw new Error(`Diagnostic requires exactly one recovery handler; found ${matches.length}.`);
    const [channel, original] = matches[0];
    if (typeof original !== 'function')
      throw new Error('The discovered recovery invoke handler is not callable.');
    const scope = globalThis as typeof globalThis & {
      __e2e4108RecoveryDiagnostic?: RecoveryDiagnosticState;
    };
    if (scope.__e2e4108RecoveryDiagnostic)
      throw new Error('The first-call recovery diagnostic is already installed.');
    const state: RecoveryDiagnosticState = { channel, installedAt: Date.now(), calls: [] };
    const wrapper = async function (this: unknown, ...args: unknown[]) {
      const call: RecordedRecoveryCall = {
        startedAt: Date.now(),
        argumentCount: args.length - 1,
        status: 'running',
      };
      state.calls.push(call);
      try {
        const result: unknown = await Reflect.apply(original, this, args);
        call.result = result;
        call.status = 'returned';
        return result;
      } catch (error) {
        call.status = 'thrown';
        call.error =
          error instanceof Error
            ? { name: error.name, message: error.message, stack: error.stack }
            : { name: 'NonError', message: String(error) };
        throw error;
      } finally {
        call.finishedAt = Date.now();
      }
    };
    ipcMain.removeHandler(channel);
    try {
      ipcMain.handle(channel, wrapper);
    } catch (error) {
      ipcMain.handle(channel, original);
      throw error;
    }
    scope.__e2e4108RecoveryDiagnostic = state;
    return { channel, installedAt: state.installedAt };
  });
  await testInfo.attach('diagnostic-first-call-observer-installation', {
    body: JSON.stringify({ diagnosticOnly: true, installation }),
    contentType: 'application/json',
  });
  await expect(page.getByTestId('files-button')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Save library primers as files', exact: true })
  ).toBeVisible();
  await testInfo.attach('diagnostic-database-only-before-click', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await page.getByRole('button', { name: 'Save library primers as files', exact: true }).click();

  const currentBindings = () =>
    page
      .evaluate(() =>
        window.electronAPI.db.select<Array<{ n: number }>>(
          'SELECT COUNT(*) AS n FROM catalog_entity_files WHERE entity_id IN (SELECT id FROM primers) AND status=?',
          ['current']
        )
      )
      .then((rows) => rows[0]?.n);
  let visibleState = 'running';
  let firstNativeStatus = 'absent';
  let observationError: string | undefined;
  await expect
    .poll(
      async () => {
        const assigned = await currentBindings();
        const pending = await page
          .getByRole('button', { name: 'Retry primer recovery', exact: true })
          .count();
        firstNativeStatus = await restarted.evaluate(() => {
          const scope = globalThis as typeof globalThis & {
            __e2e4108RecoveryDiagnostic?: RecoveryDiagnosticState;
          };
          return scope.__e2e4108RecoveryDiagnostic?.calls[0]?.status ?? 'absent';
        });
        visibleState = assigned === 375 ? 'complete' : pending > 0 ? 'pending' : 'running';
        if (firstNativeStatus === 'returned' || firstNativeStatus === 'thrown')
          return `native-${firstNativeStatus}`;
        return firstNativeStatus === 'running' ? 'running' : visibleState;
      },
      { timeout: 180_000 }
    )
    .not.toBe('running')
    .catch((error) => {
      observationError = error instanceof Error ? error.message : String(error);
    });
  const recordedCalls = await restarted.evaluate(() => {
    const scope = globalThis as typeof globalThis & {
      __e2e4108RecoveryDiagnostic?: RecoveryDiagnosticState;
    };
    if (!scope.__e2e4108RecoveryDiagnostic)
      throw new Error('The installed first-call diagnostic state is unavailable.');
    return scope.__e2e4108RecoveryDiagnostic;
  });
  await testInfo.attach('diagnostic-first-native-recovery-calls', {
    body: JSON.stringify(
      {
        diagnosticOnly: true,
        visibleState,
        firstNativeStatus,
        observationError,
        recordedCalls,
        rendererEvents,
      },
      null,
      2
    ),
    contentType: 'application/json',
  });
  const snapshot = await restarted
    .evaluate(({ app }) => {
      const scope = globalThis as typeof globalThis & {
        __e2e4108RecoveryDiagnostic?: RecoveryDiagnosticState;
      };
      const diagnostic = scope.__e2e4108RecoveryDiagnostic;
      if (!diagnostic) throw new Error('The installed first-call diagnostic state is unavailable.');
      const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
      const modules = runtime.getBuiltinModule('module') as typeof import('node:module');
      const path = runtime.getBuiltinModule('path') as typeof import('node:path');
      const fs = runtime.getBuiltinModule('fs') as typeof import('node:fs');
      const userData = app.getPath('userData');
      const requireFromApp = modules.createRequire(path.join(app.getAppPath(), 'package.json'));
      const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
      let db: import('better-sqlite3').Database | undefined;
      let database: {
        assigned?: number;
        journalValue?: string | null;
        error?: { message: string; stack?: string };
      } = {};
      try {
        db = new Database(path.join(userData, 'dnaforge.db'), {
          fileMustExist: true,
          readonly: true,
        });
        const assigned = db
          .prepare(
            'SELECT COUNT(*) AS n FROM catalog_entity_files WHERE entity_id IN (SELECT id FROM primers) AND status=?'
          )
          .get('current') as { n: number };
        const journal = db
          .prepare('SELECT value FROM settings WHERE key=?')
          .get('primer_legacy_library_recovery_v1') as { value: string } | undefined;
        database = { assigned: assigned.n, journalValue: journal?.value ?? null };
      } catch (error) {
        database = {
          error:
            error instanceof Error
              ? { message: error.message, stack: error.stack }
              : { message: String(error) },
        };
      } finally {
        db?.close();
      }
      const describe = (file: string) => {
        try {
          const stat = fs.lstatSync(file);
          return {
            path: file,
            exists: true,
            isDirectory: stat.isDirectory(),
            entryCount: stat.isDirectory() ? fs.readdirSync(file).length : null,
            bytes: stat.size,
          };
        } catch (error) {
          return {
            path: file,
            exists: false,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      };
      const managedRoot = path.join(userData, 'managed-workspaces');
      const containers = fs.existsSync(managedRoot)
        ? fs
            .readdirSync(managedRoot, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
        : [];
      return {
        diagnostic,
        database,
        userData: describe(userData),
        managedRoot: describe(managedRoot),
        recoveryRoot: describe(path.join(userData, 'primer-library-recovery')),
        containersTruncated: containers.length > 20,
        projects: containers.slice(0, 20).map((entry) => {
          const container = path.join(managedRoot, entry.name);
          const repo = path.join(container, 'repo');
          return {
            container: describe(container),
            repo: describe(repo),
            primers: describe(path.join(repo, 'primers')),
            git: describe(path.join(repo, '.git')),
            indexLock: describe(path.join(repo, '.git', 'index.lock')),
          };
        }),
      };
    })
    .catch((error) => ({
      observationFailure:
        error instanceof Error
          ? { name: error.name, message: error.message, stack: error.stack }
          : { name: 'NonError', message: String(error) },
    }));
  await testInfo.attach('diagnostic-first-native-recovery-call-and-readonly-state', {
    body: JSON.stringify(
      {
        diagnosticOnly: true,
        visibleState,
        firstNativeStatus,
        observationError,
        snapshot,
        rendererEvents,
      },
      null,
      2
    ),
    contentType: 'application/json',
  });
  await testInfo.attach('diagnostic-state-after-native-result', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const first = recordedCalls.calls[0];
  if (first?.status === 'thrown' && first.error) {
    const failure = new Error(first.error.message);
    failure.name = first.error.name;
    failure.stack = first.error.stack;
    throw failure;
  }
  expect(first).toBeDefined();
  expect(first?.status).toBe('returned');
  expect(first?.result).toMatchObject({
    status: 'complete',
    total: 375,
    recovered: 375,
    errors: [],
  });
  if ('observationFailure' in snapshot) {
    const failure = new Error(snapshot.observationFailure.message);
    failure.name = snapshot.observationFailure.name;
    failure.stack = snapshot.observationFailure.stack;
    throw failure;
  }
  expect(snapshot.database.assigned).toBe(375);
});
