import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, win32 } from 'node:path';

import { describe, expect, it } from 'vitest';
import {
  currentOwnedElectronPids,
  observeChildProcessClose,
  readE2eTcpListenerPids,
  readE2eWindowsGuardianParents,
  readE2eWindowsParentPid,
} from './e2e-owned-processes';

describe('Native Windows process custody', () => {
  it(
    'finds a real TCP listener and accepts the real empty-listener result after close',
    {
      timeout: 15_000,
    },
    async () => {
      const server = createServer();
      try {
        server.listen({ port: 0, host: '127.0.0.1' });
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing test TCP port');
        const port = String(address.port);

        await expect(readE2eTcpListenerPids(port)).resolves.toContain(process.pid);
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
        await expect(readE2eTcpListenerPids(port)).resolves.toEqual([]);
      } finally {
        if (server.listening) server.close();
      }
    }
  );

  it.skipIf(process.platform !== 'win32')(
    'binds a Windows command shell, guardian and Electron through native release',
    { timeout: 45_000 },
    async ({ onTestFinished }) => {
      const guardian = process.env.DNAFORGE_E2E_WINDOWS_GUARDIAN;
      const commandShell = process.env.ComSpec;
      if (!guardian || !commandShell) throw new Error('Missing Windows guardian or command shell');
      const electron: unknown = createRequire(join(process.cwd(), 'apps/desktop/package.json'))(
        'electron'
      );
      if (typeof electron !== 'string') throw new Error('Missing Windows Electron executable');
      const directory = await mkdtemp(join(tmpdir(), 'guarded Windows Electron-'));
      const main = join(directory, 'index.cjs');
      const ready = join(directory, 'ready');
      const release = join(directory, 'release');
      for (const path of [guardian, commandShell, electron, main]) {
        if (!win32.isAbsolute(path) || /["%\r\n!]/u.test(path)) {
          throw new Error('Windows process-chain proof requires unambiguous absolute paths');
        }
      }
      await writeFile(
        main,
        `
        const { app } = require('electron');
        const { existsSync, writeFileSync } = require('node:fs');
        app.setPath('userData', process.env.TEST_PROFILE);
        app.whenReady().then(() => {
          writeFileSync(process.env.TEST_READY, String(process.pid) + ' ' + String(process.ppid));
          const wait = setInterval(() => {
            if (!existsSync(process.env.TEST_RELEASE)) return;
            clearInterval(wait);
            app.quit();
          }, 20);
        }).catch(() => app.exit(2));
        `
      );
      const command = [
        guardian,
        '--inspect=0',
        '--remote-debugging-port=0',
        '--owner-pid',
        String(process.pid),
        '--',
        electron,
        main,
      ]
        .map((argument) => `"${argument}"`)
        .join(' ');
      const shell = spawn(commandShell, ['/d', '/s', '/c', `"${command}"`], {
        env: {
          SystemRoot: process.env.SystemRoot,
          ComSpec: commandShell,
          TEST_PROFILE: directory,
          TEST_READY: ready,
          TEST_RELEASE: release,
        },
        windowsVerbatimArguments: true,
        windowsHide: true,
        stdio: 'ignore',
      });
      const close = observeChildProcessClose(shell);
      let launchError: Error | undefined;
      shell.once('error', (error) => {
        launchError = error;
      });
      onTestFinished(async () => {
        await writeFile(release, 'close');
        if (!(await close.wait(8_000))) throw new Error('Windows shell release remains unresolved');
        await expect(currentOwnedElectronPids(main, undefined)).resolves.toEqual([]);
        close.dispose();
        await rm(directory, { recursive: true, force: true });
      });

      const shellPid = shell.pid;
      if (!shellPid) throw new Error('The Windows shell did not start');
      expect(basename(shell.spawnfile).toLowerCase()).toBe('cmd.exe');
      await expect
        .poll(
          () => {
            if (launchError) throw launchError;
            return readFile(ready, 'utf8').catch(() => '');
          },
          { timeout: 12_000 }
        )
        .not.toBe('');
      const [electronPid, guardianPid] = (await readFile(ready, 'utf8')).split(' ').map(Number);
      expect(new Set([shellPid, guardianPid, electronPid]).size).toBe(3);
      const chain = [shellPid, guardianPid, electronPid];
      await expect(readE2eWindowsGuardianParents(guardian, chain)).resolves.toEqual(
        new Map([
          [shellPid, process.pid],
          [guardianPid, shellPid],
          [electronPid, guardianPid],
        ])
      );
      await expect(readE2eWindowsParentPid(electronPid)).resolves.toBe(guardianPid);
      await expect(readE2eWindowsParentPid(guardianPid)).resolves.toBe(shellPid);
      await expect(readE2eWindowsParentPid(shellPid)).resolves.toBe(process.pid);
      await expect(currentOwnedElectronPids(main, undefined)).resolves.toEqual([electronPid]);

      await writeFile(release, 'close');
      await expect(close.wait(8_000)).resolves.toBe(true);
      expect(shell.exitCode).toBe(0);
      await expect(readE2eWindowsGuardianParents(guardian, chain)).resolves.toEqual(new Map());
      await expect(readE2eWindowsParentPid(electronPid)).resolves.toBeNull();
      await expect(readE2eWindowsParentPid(guardianPid)).resolves.toBeNull();
      await expect(readE2eWindowsParentPid(shellPid)).resolves.toBeNull();
      await expect(currentOwnedElectronPids(main, undefined)).resolves.toEqual([]);
    }
  );

  it.skipIf(process.platform !== 'win32')(
    'finds a real guarded Windows Electron process and observes its release',
    { timeout: 30_000 },
    async ({ onTestFinished }) => {
      const guardian = process.env.DNAFORGE_E2E_WINDOWS_GUARDIAN;
      if (!guardian) throw new Error('Missing Windows guardian built by this job');
      const electron: unknown = createRequire(join(process.cwd(), 'apps/desktop/package.json'))(
        'electron'
      );
      if (typeof electron !== 'string') throw new Error('Missing Windows Electron executable');
      const directory = await mkdtemp(join(tmpdir(), 'owned Electron census-'));
      const main = join(directory, 'index.cjs');
      const ready = join(directory, 'ready');
      const release = join(directory, 'release');
      const cleanup: { child?: () => Promise<void> } = {};
      onTestFinished(async () => {
        await cleanup.child?.();
        await rm(directory, { recursive: true, force: true });
      });
      await writeFile(
        main,
        `
        const { app } = require('electron');
        const { existsSync, writeFileSync } = require('node:fs');
        app.setPath('userData', process.env.DNAFORGE_CENSUS_PROFILE);
        app.whenReady().then(() => {
          writeFileSync(process.env.DNAFORGE_CENSUS_READY, String(process.pid) + ' ' + String(process.ppid));
          const wait = setInterval(() => {
            if (!existsSync(process.env.DNAFORGE_CENSUS_RELEASE)) return;
            clearInterval(wait);
            app.quit();
          }, 20);
        }).catch(() => app.exit(2));
      `
      );
      const child = spawn(guardian, ['--owner-pid', String(process.pid), '--', electron, main], {
        env: {
          SystemRoot: process.env.SystemRoot,
          ComSpec: process.env.ComSpec,
          DNAFORGE_CENSUS_PROFILE: directory,
          DNAFORGE_CENSUS_READY: ready,
          DNAFORGE_CENSUS_RELEASE: release,
        },
        stdio: 'ignore',
        windowsHide: true,
      });
      const close = observeChildProcessClose(child);
      let launchError: Error | undefined;
      child.once('error', (error) => {
        launchError = error;
      });
      cleanup.child = async () => {
        if (!close.hasClosed() && child.pid) child.kill('SIGKILL');
        if (!(await close.wait(5_000)))
          throw new Error('Windows guardian release remains unresolved');
        close.dispose();
      };
      await expect
        .poll(
          () => {
            if (launchError) throw launchError;
            return readFile(ready, 'utf8').catch(() => '');
          },
          { timeout: 10_000 }
        )
        .not.toBe('');
      const [electronPid, parentPid] = (await readFile(ready, 'utf8')).split(' ').map(Number);
      expect(electronPid).toBeGreaterThan(0);
      expect(parentPid).toBe(child.pid);
      await expect(currentOwnedElectronPids(main, undefined)).resolves.toEqual([electronPid]);
      await expect(currentOwnedElectronPids(`${main}.bak`, undefined)).resolves.toEqual([]);
      await writeFile(release, 'close');
      await expect(close.wait(8_000)).resolves.toBe(true);
      expect(child.exitCode).toBe(0);
      expect(() => process.kill(electronPid, 0)).toThrow(
        expect.objectContaining({ code: 'ESRCH' })
      );
      await expect(currentOwnedElectronPids(main, undefined)).resolves.toEqual([]);
    }
  );
});
