// @electron-lane manual: runs against a packaged app build named by WAYPOINT_APP_PATH
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

const APP_PATH = process.env.WAYPOINT_APP_PATH;
test.skip(!APP_PATH || process.platform !== 'darwin', 'requires a mounted packaged macOS bridge');

test('team-ID bridge build renders only the reinstall path and preserves local workspace', async () => {
  if (!APP_PATH) throw new Error('WAYPOINT_APP_PATH is required');
  const root = mkdtempSync(join(tmpdir(), 'dnaforge-team-id-bridge-'));
  const profile = join(root, 'profile');
  const workspace = join(root, 'workspace');
  mkdirSync(profile);
  mkdirSync(workspace);
  writeFileSync(join(profile, '.welcome-seen'), 'bridge-proof');
  const sentinel = join(workspace, 'user-data-sentinel.txt');
  writeFileSync(sentinel, 'Existing local workspace content must survive the bridge.\n');
  const before = createHash('sha256').update(readFileSync(sentinel)).digest('hex');
  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  try {
    session = await launchPackagedElectronOverCdp({
      executablePath: join(resolve(APP_PATH), 'Contents', 'MacOS', 'DNAForge'),
      args: [`--user-data-dir=${profile}`, `--workspace=${workspace}`],
      env: { ...process.env, ELECTRON_DISABLE_GPU: '1' },
      timeoutMs: 60_000,
    });
    const blocker = session.page.getByTestId('mac-team-id-cutover-blocker');
    await expect(blocker).toBeVisible();
    await expect(
      blocker.getByRole('heading', { name: 'Reinstall DNAForge to continue' })
    ).toBeVisible();
    await expect(
      blocker.getByRole('link', { name: 'Download the new macOS installer' })
    ).toHaveAttribute('href', 'https://www.dnaforge.com/download?source=mac-team-id-cutover');
    await expect(session.page.getByTestId('files-button')).toHaveCount(0);
    await expect(session.page.getByTestId('chat-input')).toHaveCount(0);
    expect(session.mainOutput()).toContain(
      'Squirrel.Mac disabled for the one-time Team ID cutover bridge release'
    );
    const feed = await session.evaluateMain<string | null>(
      "process.getBuiltinModule('module').createRequire(process.execPath)('electron').autoUpdater.getFeedURL()"
    );
    expect(feed).toBeFalsy();
    const mainPid = await session.evaluateMain<number>('process.pid');
    const processes = execFileSync('ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8' })
      .split('\n')
      .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/u))
      .filter((match): match is RegExpMatchArray => Boolean(match));
    const descendants = new Set([mainPid]);
    let previousSize = -1;
    while (descendants.size !== previousSize) {
      previousSize = descendants.size;
      for (const match of processes)
        if (descendants.has(Number(match[2]))) descendants.add(Number(match[1]));
    }
    const sidecars = processes.filter(
      (match) => descendants.has(Number(match[1])) && /waypoint-api|uvicorn/u.test(match[3])
    );
    expect(sidecars).toHaveLength(0);
    expect(createHash('sha256').update(readFileSync(sentinel)).digest('hex')).toBe(before);
    const startupSignals = session
      .mainOutput()
      .split('\n')
      .filter((line) => /\[DB\]|\[AutoUpdater\]/u.test(line))
      .join('\n');
    expect(existsSync(join(profile, 'dnaforge.db')), startupSignals).toBe(false);
  } finally {
    await session?.app.close();
    rmSync(root, { recursive: true, force: true });
  }
});
