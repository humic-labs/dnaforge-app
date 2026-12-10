// @electron-lane manual: runs against a packaged app build with consented private archives
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { writeTelemetrySuppressionFence } from '@waypoint/analytics-policy/telemetry-suppression-fence';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

const ROOT = resolve(__dirname, '../..');
const APP_PATH =
  process.env.WAYPOINT_APP_PATH ?? join(ROOT, 'apps/desktop/dist-electron/mac-arm64/DNAForge.app');
const PROOF_DIRECTORY = process.env.DNAFORGE_BENCHLING_BASELINE_PROOF_DIRECTORY ?? '';
const RAW_CASES = process.env.DNAFORGE_BENCHLING_BASELINE_CASES_JSON ?? '';
const ENABLED = RAW_CASES.length > 0 && PROOF_DIRECTORY.length > 0;
const REQUEST_KINDS = [
  'export_submit',
  'export_submit_reconcile',
  'gmail_poll',
  'export_split_discovery',
  'export_inspect',
  'export_download',
  'folder_discovery',
  'targeted_read',
] as const;
type Session = Awaited<ReturnType<typeof launchPackagedElectronOverCdp>>;
type BaselineCase = Readonly<{
  id: string;
  shape: string;
  path: string;
}>;
type RunView = Readonly<{
  id: string;
  state: string;
  displayName: string;
  lastError?: Readonly<{ message?: string }> | null;
}>;

function baselineCases(): BaselineCase[] {
  if (!ENABLED) return [];
  const parsed = JSON.parse(RAW_CASES) as unknown;
  if (!Array.isArray(parsed) || parsed.length < 2) {
    throw new Error('DNAFORGE_BENCHLING_BASELINE_CASES_JSON must contain at least two cases.');
  }
  const ids = new Set<string>();
  return parsed.map((candidate, index) => {
    if (!candidate || typeof candidate !== 'object') {
      throw new Error(`Packaged baseline case ${index} must be an object.`);
    }
    const record = candidate as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    const shape = typeof record.shape === 'string' ? record.shape.trim() : '';
    const path = typeof record.path === 'string' ? record.path : '';
    if (!/^[a-z0-9][a-z0-9-]*$/u.test(id) || !shape || !path || ids.has(id)) {
      throw new Error(`Packaged baseline case ${index} has invalid or duplicate fields.`);
    }
    ids.add(id);
    return { id, shape, path };
  });
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function sqliteJson<T>(database: string, sql: string): T {
  const output = execFileSync('sqlite3', ['-json', database, sql], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
  return JSON.parse(output || '[]') as T;
}

function requestCounts(database: string) {
  const rows = sqliteJson<Array<{ requestKind: string; outcome: string; count: number }>>(
    database,
    `SELECT json_extract(body_json, '$.requestKind') AS requestKind,
            json_extract(body_json, '$.outcome') AS outcome,
            COUNT(*) AS count
       FROM request_ledger
      GROUP BY requestKind, outcome
      ORDER BY requestKind, outcome;`
  );
  const byKind = Object.fromEntries(REQUEST_KINDS.map((kind) => [kind, 0]));
  let cacheHits = 0;
  let total = 0;
  for (const row of rows) {
    if (!(row.requestKind in byKind)) throw new Error(`Unknown request kind ${row.requestKind}.`);
    byKind[row.requestKind] += row.count;
    total += row.count;
    if (row.outcome === 'cache_hit') cacheHits += row.count;
  }
  return { total, cacheHits, byKind };
}

function sourceCounts(database: string) {
  const rows = sqliteJson<Array<{ sourceType: string; count: number }>>(
    database,
    `SELECT COALESCE(json_extract(body_json, '$.sourceType'), '<missing>') AS sourceType,
            COUNT(*) AS count
       FROM source_object
      GROUP BY sourceType
      ORDER BY sourceType;`
  );
  return {
    total: rows.reduce((sum, row) => sum + row.count, 0),
    byType: Object.fromEntries(rows.map((row) => [row.sourceType, row.count])),
  };
}

function fileCounts(root: string) {
  const byExtension: Record<string, number> = {};
  let total = 0;
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    if (!directory) break;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === '.dnaforge') continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile()) {
        total += 1;
        const extension = extname(entry.name).toLowerCase() || '<none>';
        byExtension[extension] = (byExtension[extension] ?? 0) + 1;
      }
    }
  }
  return { total, byExtension };
}

async function launch(userData: string): Promise<Session> {
  const session = await launchPackagedElectronOverCdp({
    executablePath: join(APP_PATH, 'Contents/MacOS/DNAForge'),
    args: [`--user-data-dir=${userData}`, '--dnaforge-test-shared-profile'],
    env: {
      HOME: homedir(),
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      TMPDIR: process.env.TMPDIR ?? '/tmp',
      WAYPOINT_TEST: '1',
      DNAFORGE_BENCHLING_MIGRATION_TIMING: '1',
    },
    timeoutMs: 120_000,
  });
  await session.page.waitForLoadState('domcontentloaded');
  await session.page.getByTestId('appbar-right-controls').waitFor({ timeout: 30_000 });
  expect(await session.page.evaluate(() => typeof window.__test)).toBe('undefined');
  return session;
}

async function readRun(session: Session, runId: string): Promise<RunView> {
  const run = await session.page.evaluate(async (id) => {
    const history = await window.electronAPI.benchlingMigration.getHistory();
    return history.find((item) => item.run.id === id)?.run as RunView | undefined;
  }, runId);
  if (!run) throw new Error(`Packaged migration history is missing ${runId}.`);
  return run;
}

test.skip(!ENABLED, 'packaged baseline inputs are intentionally opt-in.');

test('packaged manual ZIP workflow spans materially different workspace shapes without provider transport', async () => {
  test.setTimeout(45 * 60_000);
  expect(process.platform, 'The packaged transport proof requires macOS.').toBe('darwin');
  expect(existsSync(APP_PATH), `Build the current package at ${APP_PATH}`).toBe(true);

  mkdirSync(PROOF_DIRECTORY, { recursive: true });
  const exactCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
  const cases: Array<Record<string, unknown>> = [];

  for (const baseline of baselineCases()) {
    expect(existsSync(baseline.path), `${baseline.id} source ZIP must exist`).toBe(true);
    const sourceHash = sha256(baseline.path);
    const testRoot = mkdtempSync(
      join(homedir(), `.waypoint-test/e2e1698-packaged-${baseline.id}-`)
    );
    const userData = join(testRoot, 'profile');
    const runtimeUserData = `${userData}-dev`;
    mkdirSync(runtimeUserData);
    writeFileSync(join(runtimeUserData, '.welcome-seen'), new Date().toISOString());
    writeTelemetrySuppressionFence({
      userDataPath: runtimeUserData,
      reason: 'packaged_validation_test',
      expiresAtMs: Date.now() + 60 * 60_000,
    });
    let session: Session | undefined;
    const currentSession = (): Session => {
      if (!session) throw new Error('The packaged Electron session is not running.');
      return session;
    };
    try {
      session = await launch(userData);
      const workspaceName = `E2E-1698 packaged ${baseline.id}`;
      const startedAt = Date.now();
      const imported = await session.page.evaluate(
        ({ sourcePath, name }) =>
          window.electronAPI.benchlingMigration.importLocalBundle({
            sourcePath,
            workspaceName: name,
          }),
        { sourcePath: baseline.path, name: workspaceName }
      );
      if (!imported.run) throw new Error(`Packaged import created no run for ${baseline.id}.`);
      const runId = imported.run.id;
      await expect
        .poll(async () => (await readRun(currentSession(), runId)).state, {
          timeout: 30 * 60_000,
        })
        .toBe('unlocked');
      const finishedAt = Date.now();
      const completed = await readRun(session, runId);
      if (completed.lastError?.message) throw new Error(completed.lastError.message);
      const detail = await session.page.evaluate(
        (id) => window.electronAPI.benchlingMigration.getHistoryDetail(id),
        runId
      );
      expect(detail.report?.passed).toBe(true);
      await session.app.close();
      session = await launch(userData);
      const restarted = await readRun(session, runId);
      expect(restarted.state).toBe('unlocked');
      const restartedDetail = await session.page.evaluate(
        (id) => window.electronAPI.benchlingMigration.getHistoryDetail(id),
        runId
      );
      expect(restartedDetail.report?.passed).toBe(true);

      const workspaceRows = sqliteJson<Array<{ path: string }>>(
        join(runtimeUserData, 'dnaforge.db'),
        `SELECT path FROM workspaces WHERE name='${workspaceName.replaceAll("'", "''")}';`
      );
      expect(workspaceRows).toHaveLength(1);
      const workspacePath = workspaceRows[0].path;
      const migrationDatabase = join(workspacePath, '.dnaforge', 'migration', 'migration.sqlite');
      expect(existsSync(migrationDatabase)).toBe(true);
      const requests = requestCounts(migrationDatabase);
      expect(requests.total).toBe(0);
      const report = restartedDetail.report as
        | Readonly<{
            passed?: boolean;
            issues?: ReadonlyArray<
              Readonly<{ code?: string; blocking?: boolean; message?: string }>
            >;
          }>
        | null
        | undefined;
      cases.push({
        id: baseline.id,
        shape: baseline.shape,
        source: { sha256: sourceHash, sizeBytes: statSync(baseline.path).size },
        runId,
        state: restarted.state,
        report: {
          passed: report?.passed === true,
          issues: (report?.issues ?? []).map((issue) => ({
            code: issue.code ?? 'unknown',
            blocking: issue.blocking === true,
            message: issue.message ?? '',
          })),
        },
        durationMs: finishedAt - startedAt,
        requests,
        sourceObjects: sourceCounts(migrationDatabase),
        destinationFiles: fileCounts(workspacePath),
        restartPersisted: true,
        productionTestBridgeAbsent: true,
        sourceUnchanged: sha256(baseline.path) === sourceHash,
      });
    } catch (error) {
      if (session) process.stderr.write(`${session.mainOutput()}\n`);
      throw error;
    } finally {
      await session?.app.close().catch(() => undefined);
      rmSync(testRoot, { recursive: true, force: true });
    }
  }

  const proof = {
    schema: 'dnaforge.benchling-packaged-transport-proof.v1',
    createdAt: new Date().toISOString(),
    exactCommit,
    appPath: APP_PATH,
    shippingPath: 'manual Benchling export ZIP selected from local disk',
    providerTransportUsed: false,
    cases,
  };
  const proofPath = join(PROOF_DIRECTORY, 'packaged-transport-proof.json');
  writeFileSync(proofPath, `${JSON.stringify(proof, null, 2)}\n`);
  await test.info().attach('packaged-transport-proof.json', {
    body: Buffer.from(JSON.stringify(proof, null, 2)),
    contentType: 'application/json',
  });
  process.stdout.write(`[e2e1698-packaged] proof=${proofPath}\n`);
});
