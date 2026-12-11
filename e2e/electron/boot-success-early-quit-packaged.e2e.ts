// @electron-lane live-provider: packaged normal quit during held startup reporting and original-event production replay
import { writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { expect, test } from './electron-fixtures';
import { createPackagedBootFixture } from './helpers/packaged-boot-fixture';
import { enableUsageAnalyticsInSettings } from './helpers/usage-analytics-settings';
import { startPackagedDiagnosticsProxy } from './helpers/packaged-diagnostics-proxy';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

test('normal quit during a held startup report preserves boot success for the next launch', async () => {
  test.setTimeout(240_000);
  const fixture = createPackagedBootFixture(
    'packaged-boot-success',
    'dnaforge.packaged-boot-success-early-quit/v1',
    true
  );
  const { report, version } = fixture;
  const accepted: Array<{ eventId: string; timestamp: string; status: number; files: unknown[] }> =
    [];
  const rendererErrors: string[] = [];
  const held = new Set<ServerResponse>();
  let holdReports = false;
  let heldBootRequests = 0;
  const proxy = await startPackagedDiagnosticsProxy(async ({ path, body, response, forward }) => {
    if (path === '/api/diagnostics/upload' && body.kind !== 'boot_ok')
      throw new Error('Unexpected diagnostic kind during the healthy-boot probe');
    expect(body.telemetry_actor).toBe('maintainer');
    expect(body.is_synthetic).toBe(false);
    expect(body.app_version).toBe(version);
    expect(body.desktop_build_tag).toBe(`v${version}`);
    if (body.kind === 'boot_ok') expect(body.files).toEqual([]);
    if (holdReports) {
      if (body.kind === 'boot_ok' || body.event === 'app_boot') heldBootRequests += 1;
      held.add(response);
      response.once('close', () => held.delete(response));
      return;
    }
    const upstream = await forward();
    const result = Buffer.from(await upstream.arrayBuffer());
    if (body.kind === 'boot_ok' && [200, 201].includes(upstream.status)) {
      if (
        typeof body.event_id !== 'string' ||
        typeof body.timestamp !== 'string' ||
        !Array.isArray(body.files)
      )
        throw new Error('Accepted native boot-success identity or attachments are malformed');
      accepted.push({
        eventId: body.event_id,
        timestamp: body.timestamp,
        status: upstream.status,
        files: body.files,
      });
    }
    response.writeHead(upstream.status, { 'Content-Type': 'application/json' }).end(result);
  });
  const options = fixture.launchOptions(proxy.url);
  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  let launchNumber = 0;
  const launch = async () => {
    launchNumber += 1;
    const opened = await launchPackagedElectronOverCdp({
      ...options,
      logPath: test.info().outputPath(`boot-success-native-${launchNumber}.log`),
    });
    opened.page.on('pageerror', (error) => rendererErrors.push(error.message));
    return opened;
  };
  const closeNormally = async () => {
    if (!session) throw new Error('Owned packaged session is missing');
    const closing = session;
    const child = closing.app.process();
    await closing.app.close();
    expect(closing.mainOutput()).toContain('"stage":"native-quit-request"');
    expect(closing.mainOutput()).not.toContain('"stage":"native-exit-fallback"');
    expect(child.exitCode).toBe(0);
    expect(child.signalCode).toBeNull();
    session = undefined;
    return { exitCode: child.exitCode, signal: child.signalCode, requested: true, fallback: false };
  };
  try {
    session = await launch();
    await session.page.getByTestId('files-button').waitFor({ timeout: 30_000 });
    await enableUsageAnalyticsInSettings(session.page);
    await expect.poll(() => accepted.length, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect.poll(() => fixture.pending(true).length).toBe(0);
    report.consentAllowedViaSettings = true;
    const initialIds = new Set(accepted.map((item) => item.eventId));
    await closeNormally();
    holdReports = true;
    session = await launch();
    await session.page.getByTestId('files-button').waitFor({ timeout: 30_000 });
    await expect.poll(() => heldBootRequests, { timeout: 20_000 }).toBeGreaterThan(0);
    const normalExit = await closeNormally();
    const retained = fixture
      .pending(true)
      .filter((item) => item.kind === 'boot_ok' && !initialIds.has(String(item.event_id)));
    report.pendingBootCountAfterQuit = retained.length;
    expect(retained).toHaveLength(1);
    const boot = retained[0];
    expect(boot.event_id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(Number.isFinite(Date.parse(String(boot.timestamp)))).toBe(true);
    expect(boot.files).toEqual([]);
    expect(boot.summary).toBe('packaged_shell_usable');
    expect(boot.telemetry_actor).toBe('maintainer');
    expect(boot.is_synthetic).toBe(false);
    report.boot = {
      eventId: boot.event_id,
      timestamp: boot.timestamp,
      files: boot.files,
      queuePersisted: true,
      transportHeld: true,
      normalExit,
    };
    holdReports = false;
    for (const response of held) response.destroy();
    held.clear();
    session = await launch();
    await session.page.getByTestId('files-button').waitFor({ timeout: 30_000 });
    await expect
      .poll(() => accepted.filter((item) => item.eventId === boot.event_id).length, {
        timeout: 30_000,
      })
      .toBe(1);
    await expect
      .poll(() => fixture.pending(true).filter((item) => item.event_id === boot.event_id).length)
      .toBe(0);
    const replay = accepted.find((item) => item.eventId === boot.event_id);
    if (!replay) throw new Error('Accepted original boot success is missing');
    expect(replay.timestamp).toBe(boot.timestamp);
    expect(replay.files).toEqual([]);
    report.replayed = { ...replay, queueCleared: true };
    await closeNormally();
    expect(proxy.errors).toEqual([]);
    expect(rendererErrors).toEqual([]);
    report.verdict = 'passed';
  } catch (error) {
    report.verdict = 'failed';
    report.error = String(error);
    throw error;
  } finally {
    if (session) {
      const child = session.app.process();
      await session.app.close().catch(() => undefined);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    report.proxyErrors = proxy.errors;
    report.rendererErrors = rendererErrors;
    report.heldBootRequests = heldBootRequests;
    writeFileSync(
      test.info().outputPath('packaged-boot-success-early-quit.json'),
      `${JSON.stringify(report, null, 2)}\n`
    );
    await proxy.close();
    fixture.cleanup();
  }
});
