// @electron-lane linux
import { API_DIR } from './helpers/electron-application-paths';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { _electron, expect, test, type ElectronApplication } from '@playwright/test';

import {
  cleanupWebGLElectron,
  closeAndVerifyExited,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  printWebGLElectronDiagnostics,
  prepareWebGLElectron,
} from './fixtures/webgl-electron';

const DNAFORGE_CLI = join(API_DIR, '.venv/bin/dnaforge');

interface Registration {
  readonly owner_instance: string;
  readonly pid: number;
}

function registrations(runtimeRoot: string): Registration[] {
  return readdirSync(runtimeRoot)
    .filter((name) => name.endsWith('.connection.json'))
    .map((name) => JSON.parse(readFileSync(join(runtimeRoot, name), 'utf8')) as Registration);
}

function writeDeadRegistrations(runtimeRoot: string, count: number): void {
  const exited = spawnSync(process.execPath, ['-e', '']);
  if (typeof exited.pid !== 'number') throw new Error('Could not obtain an exited process id.');
  for (let index = 0; index < count; index += 1) {
    writeFileSync(
      join(runtimeRoot, `crashed-${index}.connection.json`),
      JSON.stringify({
        version: 1,
        url: `http://127.0.0.1:${20_000 + index}`,
        session_token: `dead-session-${index}`,
        operation_token: `dead-operation-${index}`,
        scope_id: `dev-crashed-${index}`,
        owner_id: 'local-human',
        owner_instance: `crashed-${index}`,
        mcp_stdio: true,
        pid: exited.pid,
      }),
      { mode: 0o600 }
    );
  }
}

function listedRuntimes(runtimeRoot: string): unknown[] {
  const output = execFileSync(DNAFORGE_CLI, ['jobs', 'runtimes', '--json'], {
    encoding: 'utf8',
    env: { ...process.env, DNAFORGE_OPERATION_RUNTIME_DIR: runtimeRoot },
  });
  return (JSON.parse(output) as { runtimes: unknown[] }).runtimes;
}

test.describe('operation runtime registry', () => {
  test.describe.configure({ retries: 0 });
  test.setTimeout(3 * 60_000);

  // eslint-disable-next-line no-empty-pattern
  test('@tripwire dead registrations are pruned and a killed sidecar leaves none behind', async ({}) => {
    const userData = createWebGLUserData('operation-registry', { sidecarMode: 'isolated' });
    const runtimeRoot = join(userData, 'operation-runtime');
    mkdirSync(runtimeRoot, { recursive: true, mode: 0o700 });
    writeDeadRegistrations(runtimeRoot, 80);
    let app: ElectronApplication | null = null;

    try {
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          `--user-data-dir=${userData}`,
          '--e2e',
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: { ...createWebGLElectronEnv(), DNAFORGE_OPERATION_RUNTIME_DIR: runtimeRoot },
        timeout: 30_000,
      });
      await prepareWebGLElectron(app, userData);
      await app.firstWindow();

      await expect.poll(() => registrations(runtimeRoot).length, { timeout: 60_000 }).toBe(1);
      expect(listedRuntimes(runtimeRoot)).toHaveLength(1);

      const [beforeCrash] = registrations(runtimeRoot);
      if (!beforeCrash) throw new Error('The app published no registration.');
      const electronPid = app.process().pid;
      const parentPid = Number(
        execFileSync('ps', ['-o', 'ppid=', '-p', String(beforeCrash.pid)], { encoding: 'utf8' })
      );
      const sidecarProcesses =
        parentPid > 1 && parentPid !== electronPid
          ? [parentPid, beforeCrash.pid]
          : [beforeCrash.pid];
      for (const pid of sidecarProcesses) process.kill(pid, 'SIGKILL');
      await expect
        .poll(() => registrations(runtimeRoot).length, { timeout: 5_000, intervals: [50] })
        .toBe(0);

      await expect
        .poll(() => registrations(runtimeRoot).map((item) => item.pid), { timeout: 90_000 })
        .toEqual([expect.any(Number)]);
      const [afterRestart] = registrations(runtimeRoot);
      expect(afterRestart?.pid).not.toBe(beforeCrash.pid);
      expect(listedRuntimes(runtimeRoot)).toHaveLength(1);

      await closeAndVerifyExited(app);
      app = null;
      expect(registrations(runtimeRoot)).toEqual([]);
    } catch (error) {
      if (app) printWebGLElectronDiagnostics(app);
      throw error;
    } finally {
      await cleanupWebGLElectron(app, userData);
    }
  });
});
