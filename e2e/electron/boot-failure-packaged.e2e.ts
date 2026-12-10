// @electron-lane live-provider: forced startup failure and unchanged offline replay from an exact packaged app to production
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

interface Failure {
  eventId: string;
  timestamp: string;
  status: number;
  files: unknown[];
}

test('packaged startup failure reaches production and survives an offline relaunch', async () => {
  test.setTimeout(240_000);
  const executablePath = process.env.DNAFORGE_PACKAGED_APP_EXECUTABLE;
  const authorityPath = process.env.DNAFORGE_PACKAGED_REPLAY_AUTHORITY;
  if (!executablePath || !existsSync(executablePath) || !authorityPath)
    throw new Error('Exact packaged executable and scoped maintainer authority are required');
  const authority: NodeJS.ProcessEnv = JSON.parse(readFileSync(authorityPath, 'utf8'));
  expect(authority.DNAFORGE_TELEMETRY_ACTOR).toBe('maintainer');
  expect(authority.TELEMETRY_ACTOR_ASSERTION_PRIVATE_KEY).toBeUndefined();
  expect(authority.DNAFORGE_TELEMETRY_CANARY_ID).toBeUndefined();
  const root = join(homedir(), '.waypoint-test');
  mkdirSync(root, { recursive: true });
  const profile = mkdtempSync(join(root, 'packaged-boot-'));
  writeFileSync(join(profile, '.welcome-seen'), new Date().toISOString());
  const workspace = createTestWorkspace({ name: 'packaged-boot', fixture: 'smallCircular' });
  const failures: Failure[] = [];
  const proxyErrors: string[] = [];
  let offline = false;
  const server = createServer(async (request, response) => {
    try {
      if (
        request.method !== 'POST' ||
        !['/api/diagnostics/upload', '/api/diagnostics/install-beacon'].includes(request.url ?? '')
      ) {
        response.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks);
      const body = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      if (body.kind === 'boot_failure') {
        expect(body.error_class).toBe('forced_boot_failure');
        expect(body.files).toEqual([]);
        expect(body.telemetry_actor).toBe('maintainer');
        expect(body.is_synthetic).toBe(false);
        expect(body.app_version).toBe(process.env.DNAFORGE_EXPECTED_PACKAGED_VERSION);
        expect(body.desktop_build_tag).toBe(`v${process.env.DNAFORGE_EXPECTED_PACKAGED_VERSION}`);
      }
      let status = 503;
      let result = Buffer.from('{"error":"qualification_provider_unavailable"}');
      if (!offline) {
        const upstream = await fetch(`https://www.dnaforge.com${request.url}`, {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: raw,
          signal: AbortSignal.timeout(20_000),
        });
        status = upstream.status;
        result = Buffer.from(await upstream.arrayBuffer());
      }
      if (body.kind === 'boot_failure')
        failures.push({
          eventId: String(body.event_id),
          timestamp: String(body.timestamp),
          status,
          files: body.files as unknown[],
        });
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(result);
    } catch (error) {
      proxyErrors.push(String(error));
      if (!response.headersSent) response.writeHead(502);
      response.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Owned diagnostics proxy is unavailable');
  const env = {
    ...authority,
    DNAFORGE_BACKGROUND_WINDOW: '1',
    DIAGNOSTICS_URL: `http://127.0.0.1:${address.port}`,
  };
  const args = [`--workspace=${workspace.dir}`, `--user-data-dir=${profile}`];
  const pending = (): Array<Record<string, unknown>> =>
    ['pending-diagnostics.json', 'pending-diagnostics.inflight.json'].flatMap((name) => {
      try {
        return JSON.parse(readFileSync(join(profile, name), 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
    });
  const report: Record<string, unknown> = {
    schema: 'dnaforge.packaged-boot-failure/v1',
    verdict: 'pending',
    applicationSource: process.env.DNAFORGE_EXPECTED_APPLICATION_SOURCE,
    appVersion: process.env.DNAFORGE_EXPECTED_PACKAGED_VERSION,
    platformFamily: (
      { darwin: 'macos', win32: 'windows', linux: 'linux' } as Record<string, string>
    )[process.platform],
    actor: 'maintainer',
  };
  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  const launch = () =>
    launchPackagedElectronOverCdp({
      executablePath,
      args,
      env,
      timeoutMs: 60_000,
      logPath: test.info().outputPath('packaged-native.log'),
    });
  const forceFailure = async () => {
    const log = join(profile, 'logs', 'main-boot.log');
    const offset = existsSync(log) ? readFileSync(log, 'utf8').length : 0;
    const child = spawn(executablePath, args, {
      env: { ...env, DNAFORGE_DIAGNOSTICS_FORCE_BOOT_FAILURE: '1' },
      stdio: ['ignore', 'ignore', 'ignore'],
      windowsHide: true,
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('Forced failure did not exit within 30 seconds'));
      }, 30_000);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
    expect(code).toBe(42);
    const currentLog = existsSync(log) ? readFileSync(log, 'utf8').slice(offset) : '';
    expect(currentLog).not.toContain('packaged_boot_start');
    return code;
  };
  try {
    session = await launch();
    await session.page.getByTestId('files-button').waitFor({ timeout: 30_000 });
    await session.page.getByTestId('settings-button').click();
    await session.page.getByTestId('settings-nav-about').click();
    const privacy = session.page.getByTestId('settings-section-privacy');
    await privacy.scrollIntoViewIfNeeded();
    const consent = privacy.getByRole('switch', {
      name: 'Share usage analytics and crash reports',
    });
    if (!(await consent.isChecked())) await consent.click();
    await expect(consent).toBeChecked();
    await expect.poll(() => existsSync(join(profile, 'telemetry-consent.json'))).toBe(true);
    report.consentAllowedViaSettings = true;
    await session.app.close();
    session = undefined;

    const onlineStart = failures.length;
    const onlineExit = await forceFailure();
    await expect
      .poll(
        () => failures.slice(onlineStart).filter((item) => [200, 201].includes(item.status)).length,
        {
          timeout: 25_000,
        }
      )
      .toBe(1);
    const onlineFailure = failures
      .slice(onlineStart)
      .find((item) => [200, 201].includes(item.status));
    if (!onlineFailure) throw new Error('Accepted online failure is missing');
    report.online = { ...onlineFailure, exitCode: onlineExit };

    session = await launch();
    await session.page.getByTestId('files-button').waitFor({ timeout: 30_000 });
    await expect
      .poll(() => pending().filter((item) => item.event_id === onlineFailure.eventId).length)
      .toBe(0);
    await session.app.close();
    session = undefined;

    offline = true;
    const offlineStart = failures.length;
    const offlineExit = await forceFailure();
    await expect
      .poll(() => failures.slice(offlineStart).filter((item) => item.status === 503).length)
      .toBe(1);
    const offlineFailure = failures.slice(offlineStart).find((item) => item.status === 503);
    if (!offlineFailure) throw new Error('Offline failure attempt is missing');
    expect(offlineFailure.eventId).not.toBe(onlineFailure.eventId);
    await expect
      .poll(() => pending().filter((item) => item.event_id === offlineFailure.eventId).length)
      .toBe(1);
    const queued = pending().find((item) => item.event_id === offlineFailure.eventId);
    if (!queued) throw new Error('Original failed boot is missing from the durable queue');
    expect(queued.timestamp).toBe(offlineFailure.timestamp);
    expect(queued.files).toEqual([]);
    report.offline = { ...offlineFailure, exitCode: offlineExit, queuePersisted: true };

    offline = false;
    session = await launch();
    await session.page.getByTestId('files-button').waitFor({ timeout: 30_000 });
    await expect
      .poll(
        () =>
          failures.filter((item) => item.eventId === offlineFailure.eventId && item.status === 200)
            .length,
        { timeout: 30_000 }
      )
      .toBe(1);
    await expect
      .poll(() => pending().filter((item) => item.event_id === offlineFailure.eventId).length)
      .toBe(0);
    const replay = failures.find(
      (item) => item.eventId === offlineFailure.eventId && item.status === 200
    );
    if (!replay) throw new Error('Accepted original failed boot is missing after relaunch');
    expect(replay.timestamp).toBe(offlineFailure.timestamp);
    expect(proxyErrors).toEqual([]);
    report.replayed = { ...replay, queueCleared: true };
    report.verdict = 'passed';
  } catch (error) {
    report.verdict = 'failed';
    report.error = String(error);
    throw error;
  } finally {
    if (session) await session.app.close().catch(() => undefined);
    report.proxyErrors = proxyErrors;
    report.pendingFailures = pending()
      .filter((item) => item.kind === 'boot_failure')
      .map((item) => ({
        eventId: item.event_id,
        timestamp: item.timestamp,
        errorClass: item.error_class,
        fileCount: Array.isArray(item.files) ? item.files.length : null,
      }));
    writeFileSync(
      test.info().outputPath('packaged-boot-failure.json'),
      `${JSON.stringify(report, null, 2)}\n`
    );
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    workspace.cleanup();
    rmSync(profile, { recursive: true, force: true });
  }
});
