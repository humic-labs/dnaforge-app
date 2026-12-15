// @electron-lane linux
import { ELECTRON_MAIN } from './helpers/electron-application-paths';
import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CURRENT_SCHEMA_VERSION } from './helpers/application-schema-version';

const ELECTRON_PACKAGE_ROOT = join(__dirname, '../../node_modules/electron');
const ELECTRON_PACKAGE_VERSION = (
  JSON.parse(readFileSync(join(ELECTRON_PACKAGE_ROOT, 'package.json'), 'utf8')) as {
    version: string;
  }
).version;
const ELECTRON_EXECUTABLE = join(
  ELECTRON_PACKAGE_ROOT,
  'dist',
  readFileSync(join(ELECTRON_PACKAGE_ROOT, 'path.txt'), 'utf8').trim()
);

interface CapturedDialog {
  title: string;
  detail: string;
  actions?: Array<{ id: string; label: string }>;
}

interface CapturedSchemaUpdateRecovery {
  kind: 'schema-update-recovery';
  dbVersion: number;
  supportedVersion: number;
  appVersion: string;
}

test.describe('newer-schema startup refusal', () => {
  test('@tripwire real Electron launch ignores the removed boot-recovery marker and hands a newer shared schema to automatic update without a database choice or mutation', async () => {
    const root = join(homedir(), '.waypoint-test');
    mkdirSync(root, { recursive: true });
    const userData = mkdtempSync(join(root, 'schema-refusal-'));
    const dialogPath = join(userData, 'startup-dialog.json');
    const recoveryPath = join(userData, 'schema-update-recovery.json');
    const dbPath = join(userData, 'dnaforge.db');
    const obsoleteBootRecoveryMarkerPath = join(userData, 'boot-recovery.json');
    const backupPath = join(userData, `dnaforge-backup-v${CURRENT_SCHEMA_VERSION}-compatible.db`);
    const knownBackupTimeMs = new Date(2026, 8, 8, 12, 1, 59).getTime();

    execFileSync('sqlite3', [
      dbPath,
      [
        'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);',
        "INSERT INTO settings VALUES ('analytics_consent', 'true', 1);",
        "INSERT INTO settings VALUES ('analytics_consent_version', '3', 1);",
        'CREATE TABLE sentinel (value TEXT NOT NULL);',
        "INSERT INTO sentinel VALUES ('newer-live');",
        `PRAGMA user_version = ${CURRENT_SCHEMA_VERSION + 1};`,
      ].join(' '),
    ]);
    execFileSync('sqlite3', [
      backupPath,
      [
        'CREATE TABLE sentinel (value TEXT NOT NULL);',
        "INSERT INTO sentinel VALUES ('compatible-backup');",
        `PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`,
      ].join(' '),
    ]);
    utimesSync(backupPath, knownBackupTimeMs / 1000, knownBackupTimeMs / 1000);
    writeFileSync(
      obsoleteBootRecoveryMarkerPath,
      `${JSON.stringify({
        schema: 'dnaforge.boot-recovery.v1',
        failedVersion: ELECTRON_PACKAGE_VERSION,
        recordedAt: '2026-09-11T23:54:21.000Z',
        reason: 'product-startup-failed',
      })}\n`
    );
    writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());
    const databaseHashBefore = sha256File(dbPath);
    const backupHashBefore = sha256File(backupPath);
    const obsoleteMarkerHashBefore = sha256File(obsoleteBootRecoveryMarkerPath);

    let electronProcess: ChildProcess | null = null;
    const electronOutput: string[] = [];
    try {
      const {
        DESKTOP_DEV_PORT: _desktopDevPort,
        ELECTRON_RUN_AS_NODE: _electronRunAsNode,
        ...baseEnv
      } = process.env;
      electronProcess = spawn(
        ELECTRON_EXECUTABLE,
        [
          ELECTRON_MAIN,
          `--user-data-dir=${userData}`,
          '--dnaforge-test-shared-profile',
          '--e2e',
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        {
          env: {
            ...baseEnv,
            NODE_ENV: 'test',
            WAYPOINT_TEST: '1',
            DESKTOP_DEV_PORT: '',
            ELECTRON_DISABLE_GPU: '1',
            DNAFORGE_E2E_STARTUP_DIALOG_PATH: dialogPath,
            DNAFORGE_E2E_SCHEMA_UPDATE_RECOVERY_PATH: recoveryPath,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      electronProcess.stdout?.on('data', (chunk) => electronOutput.push(String(chunk)));
      electronProcess.stderr?.on('data', (chunk) => electronOutput.push(String(chunk)));

      await expect.poll(() => existsSync(recoveryPath), { timeout: 15_000 }).toBe(true);
      const exitCode = await waitForProcessExit(electronProcess, 5_000);
      expect(exitCode, `Electron output:\n${electronOutput.join('')}`).toBe(0);
      expect(existsSync(dialogPath)).toBe(false);

      const recovery = JSON.parse(
        readFileSync(recoveryPath, 'utf8')
      ) as CapturedSchemaUpdateRecovery;
      expect(recovery).toEqual({
        kind: 'schema-update-recovery',
        dbVersion: CURRENT_SCHEMA_VERSION + 1,
        supportedVersion: CURRENT_SCHEMA_VERSION,
        appVersion: ELECTRON_PACKAGE_VERSION,
      });

      expect(sqliteNumber(dbPath, 'PRAGMA user_version;')).toBe(CURRENT_SCHEMA_VERSION + 1);
      expect(sqliteText(dbPath, 'SELECT value FROM sentinel;')).toBe('newer-live');
      expect(sqliteNumber(backupPath, 'PRAGMA user_version;')).toBe(CURRENT_SCHEMA_VERSION);
      expect(sqliteText(backupPath, 'SELECT value FROM sentinel;')).toBe('compatible-backup');
      expect(sha256File(dbPath)).toBe(databaseHashBefore);
      expect(sha256File(backupPath)).toBe(backupHashBefore);
      expect(sha256File(obsoleteBootRecoveryMarkerPath)).toBe(obsoleteMarkerHashBefore);
      expect(readdirSync(userData).some((name) => name.startsWith('dnaforge-preRestore-'))).toBe(
        false
      );
    } finally {
      if (
        electronProcess &&
        electronProcess.exitCode === null &&
        electronProcess.signalCode === null
      ) {
        electronProcess.kill('SIGTERM');
      }
      rmSync(userData, { recursive: true, force: true });
    }
  });

  test('reset action is offered only on the isolated development profile and removes only its live database', async () => {
    const userData = createRefusalUserData('schema-refusal-reset-');
    const dialogPath = join(userData, 'startup-dialog.json');
    const dbPath = join(userData, 'dnaforge.db');
    execFileSync('sqlite3', [
      dbPath,
      [
        'CREATE TABLE sentinel (value TEXT NOT NULL);',
        "INSERT INTO sentinel VALUES ('disposable-development-data');",
        `PRAGMA user_version = ${CURRENT_SCHEMA_VERSION + 1};`,
      ].join(' '),
    ]);

    try {
      const result = await launchRefusalAction(userData, dialogPath, 'reset-isolated-profile');
      expect(result.exitCode, `Electron output:\n${result.output}`).toBe(0);

      const [captured] = readCapturedDialogs(dialogPath);
      expect(captured.actions?.map((action) => action.id)).toEqual([
        'install-current-release',
        'reset-isolated-profile',
        'quit',
      ]);
      expect(captured.detail).toMatch(/reset only this profile/i);
      expect(existsSync(dbPath)).toBe(false);
    } finally {
      rmSync(userData, { recursive: true, force: true });
    }
  });
});

function createRefusalUserData(prefix: string): string {
  const root = join(homedir(), '.waypoint-test');
  mkdirSync(root, { recursive: true });
  const userData = mkdtempSync(join(root, prefix));
  writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());
  return userData;
}

function readCapturedDialogs(path: string): CapturedDialog[] {
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as CapturedDialog);
}

function sqliteNumber(dbPath: string, sql: string): number {
  return Number(execFileSync('sqlite3', [dbPath, sql], { encoding: 'utf8' }).trim());
}

function sqliteText(dbPath: string, sql: string): string {
  return execFileSync('sqlite3', [dbPath, sql], { encoding: 'utf8' }).trim();
}

async function launchRefusalAction(
  userData: string,
  dialogPath: string,
  action: string,
  sharedProfileContract = false
): Promise<{ exitCode: number | null; output: string }> {
  const {
    DESKTOP_DEV_PORT: _desktopDevPort,
    ELECTRON_RUN_AS_NODE: _electronRunAsNode,
    ...baseEnv
  } = process.env;
  const output: string[] = [];
  const child = spawn(
    ELECTRON_EXECUTABLE,
    [
      ELECTRON_MAIN,
      `--user-data-dir=${userData}`,
      ...(sharedProfileContract ? ['--dnaforge-test-shared-profile'] : []),
      '--e2e',
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    {
      env: {
        ...baseEnv,
        NODE_ENV: 'test',
        WAYPOINT_TEST: '1',
        DESKTOP_DEV_PORT: '',
        ELECTRON_DISABLE_GPU: '1',
        DNAFORGE_E2E_STARTUP_DIALOG_PATH: dialogPath,
        DNAFORGE_E2E_STARTUP_DIALOG_ACTION: action,
        DNAFORGE_E2E_DISABLE_RECOVERY_RELAUNCH: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  child.stdout?.on('data', (chunk) => output.push(String(chunk)));
  child.stderr?.on('data', (chunk) => output.push(String(chunk)));

  try {
    await expect.poll(() => existsSync(dialogPath), { timeout: 15_000 }).toBe(true);
    return {
      exitCode: await waitForProcessExit(child, 5_000),
      output: output.join(''),
    };
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
    }
  }
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

async function waitForProcessExit(child: ChildProcess, timeoutMs: number): Promise<number | null> {
  if (child.exitCode !== null) return child.exitCode;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(null);
    }, timeoutMs);
    const onExit = (code: number | null): void => {
      clearTimeout(timer);
      resolve(code);
    };
    child.once('exit', onExit);
  });
}

test.describe('newer preserved database reinstatement', () => {
  test('@tripwire real Electron startup puts a newer preserved database back before opening, and keeps the restored old copy', async () => {
    const userData = createRefusalUserData('schema-reinstate-');
    const dialogPath = join(userData, 'startup-dialog.json');
    const dbPath = join(userData, 'dnaforge.db');
    const preservedPath = join(
      userData,
      'dnaforge-preRestore-v' + CURRENT_SCHEMA_VERSION + '-1790106685699.db'
    );

    execFileSync('sqlite3', [
      dbPath,
      [
        'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);',
        "INSERT INTO settings VALUES ('analytics_consent', 'true', 1);",
        "INSERT INTO settings VALUES ('analytics_consent_version', '3', 1);",
        'CREATE TABLE sentinel (value TEXT NOT NULL);',
        "INSERT INTO sentinel VALUES ('restored-old-copy');",
        `PRAGMA user_version = ${CURRENT_SCHEMA_VERSION - 1};`,
      ].join(' '),
    ]);
    execFileSync('sqlite3', [
      preservedPath,
      [
        'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);',
        "INSERT INTO settings VALUES ('analytics_consent', 'true', 1);",
        "INSERT INTO settings VALUES ('analytics_consent_version', '3', 1);",
        'CREATE TABLE sentinel (value TEXT NOT NULL);',
        "INSERT INTO sentinel VALUES ('preserved-user-data');",
        `PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`,
      ].join(' '),
    ]);
    const preservedHashBefore = sha256File(preservedPath);

    const {
      DESKTOP_DEV_PORT: _desktopDevPort,
      ELECTRON_RUN_AS_NODE: _electronRunAsNode,
      ...baseEnv
    } = process.env;
    const output: string[] = [];
    const child = spawn(
      ELECTRON_EXECUTABLE,
      [
        ELECTRON_MAIN,
        `--user-data-dir=${userData}`,
        '--e2e',
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      {
        env: {
          ...baseEnv,
          NODE_ENV: 'test',
          WAYPOINT_TEST: '1',
          DESKTOP_DEV_PORT: '',
          ELECTRON_DISABLE_GPU: '1',
          DNAFORGE_E2E_STARTUP_DIALOG_PATH: dialogPath,
          DNAFORGE_E2E_STARTUP_DIALOG_ACTION: 'quit',
          DNAFORGE_E2E_DISABLE_RECOVERY_RELAUNCH: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    child.stdout?.on('data', (chunk) => output.push(String(chunk)));
    child.stderr?.on('data', (chunk) => output.push(String(chunk)));

    try {
      const supersededName = () =>
        readdirSync(userData).find(
          (name) =>
            name.startsWith(`dnaforge-preRestore-v${CURRENT_SCHEMA_VERSION - 1}-`) &&
            name.endsWith('.db')
        );
      await expect.poll(() => supersededName() !== undefined, { timeout: 30_000 }).toBe(true);
      const bootLog = join(userData, 'logs', 'main-boot.log');
      await expect
        .poll(() => (existsSync(bootLog) ? readFileSync(bootLog, 'utf8') : ''), { timeout: 30_000 })
        .toContain(
          `database_reinstated from_schema=${CURRENT_SCHEMA_VERSION - 1} to_schema=${CURRENT_SCHEMA_VERSION}`
        );

      const superseded = join(userData, supersededName() as string);
      expect(sqliteText(superseded, 'SELECT value FROM sentinel;')).toBe('restored-old-copy');
      expect(sqliteNumber(superseded, 'PRAGMA user_version;')).toBe(CURRENT_SCHEMA_VERSION - 1);
      expect(sqliteText(dbPath, 'SELECT value FROM sentinel;')).toBe('preserved-user-data');
      expect(sqliteNumber(dbPath, 'PRAGMA user_version;')).toBe(CURRENT_SCHEMA_VERSION);
      expect(sha256File(preservedPath)).toBe(preservedHashBefore);
      expect(existsSync(join(userData, 'dnaforge.db.restore-intent.json'))).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        await waitForProcessExit(child, 5_000);
      }
      console.log(output.join('').split('\n').slice(-20).join('\n'));
      rmSync(userData, { recursive: true, force: true });
    }
  });
});
