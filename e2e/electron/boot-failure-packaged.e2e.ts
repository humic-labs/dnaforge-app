// @electron-lane live-provider: forced startup failure and unchanged offline replay from an exact packaged app to production
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './electron-fixtures';
import { createPackagedBootFixture } from './helpers/packaged-boot-fixture';
import { enableUsageAnalyticsInSettings } from './helpers/usage-analytics-settings';
import { startPackagedDiagnosticsProxy } from './helpers/packaged-diagnostics-proxy';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

interface Failure {
  eventId: string;
  timestamp: string;
  status: number;
  files: unknown[];
}

test('packaged startup failure reaches production and survives an offline relaunch', async () => {
  test.setTimeout(240_000);
  const fixture = createPackagedBootFixture(
    'packaged-boot',
    'dnaforge.packaged-boot-failure/v1',
    false
  );
  const { profile, pending, report } = fixture;
  const failures: Failure[] = [];
  let offline = false;
  const proxy = await startPackagedDiagnosticsProxy(async ({ body, response, forward }) => {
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
      const upstream = await forward();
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
  });
  const options = fixture.launchOptions(proxy.url);
  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  const launch = () =>
    launchPackagedElectronOverCdp({
      ...options,
      logPath: test.info().outputPath('packaged-native.log'),
    });
  const forceFailure = async () => {
    const log = join(profile, 'logs', 'main-boot.log');
    const offset = existsSync(log) ? readFileSync(log, 'utf8').length : 0;
    const child = spawn(options.executablePath, options.args, {
      env: { ...options.env, DNAFORGE_DIAGNOSTICS_FORCE_BOOT_FAILURE: '1' },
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
    await enableUsageAnalyticsInSettings(session.page);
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
    expect(proxy.errors).toEqual([]);
    report.replayed = { ...replay, queueCleared: true };
    report.verdict = 'passed';
  } catch (error) {
    report.verdict = 'failed';
    report.error = String(error);
    throw error;
  } finally {
    if (session) await session.app.close().catch(() => undefined);
    report.proxyErrors = proxy.errors;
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
    await proxy.close();
    fixture.cleanup();
  }
});
