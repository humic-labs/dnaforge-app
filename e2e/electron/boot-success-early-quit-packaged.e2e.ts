// @electron-lane live-provider: packaged normal quit during held startup reporting and original-event production replay
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

test('normal quit during a held startup report preserves boot success for the next launch', async () => {
  test.setTimeout(240_000);
  const executablePath = process.env.DNAFORGE_PACKAGED_APP_EXECUTABLE;
  const authorityPath = process.env.DNAFORGE_PACKAGED_REPLAY_AUTHORITY;
  const source = process.env.DNAFORGE_EXPECTED_APPLICATION_SOURCE;
  const version = process.env.DNAFORGE_EXPECTED_PACKAGED_VERSION;
  if (!executablePath || !existsSync(executablePath) || !authorityPath || !source || !version)
    throw new Error('Exact packaged executable, source, version and scoped authority are required');
  expect(source).toMatch(/^[0-9a-f]{40}$/);
  const authority: NodeJS.ProcessEnv = JSON.parse(readFileSync(authorityPath, 'utf8'));
  expect(authority.DNAFORGE_TELEMETRY_ACTOR).toBe('maintainer');
  expect(authority.TELEMETRY_ACTOR_ASSERTION_PRIVATE_KEY).toBeUndefined();
  expect(authority.DNAFORGE_TELEMETRY_CANARY_ID).toBeUndefined();
  const root = join(homedir(), '.waypoint-test');
  mkdirSync(root, { recursive: true });
  const profile = mkdtempSync(join(root, 'packaged-boot-success-'));
  writeFileSync(join(profile, '.welcome-seen'), new Date().toISOString());
  const workspace = createTestWorkspace({
    name: 'packaged-boot-success',
    fixture: 'smallCircular',
  });
  const accepted: Array<{ eventId: string; timestamp: string; status: number; files: unknown[] }> =
    [];
  const proxyErrors: string[] = [];
  const rendererErrors: string[] = [];
  const held = new Set<ServerResponse>();
  let holdReports = false;
  let heldBootRequests = 0;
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
      if (request.url === '/api/diagnostics/upload' && body.kind !== 'boot_ok')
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
      const upstream = await fetch(`https://www.dnaforge.com${request.url}`, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: raw,
        signal: AbortSignal.timeout(20_000),
      });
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
        const value: unknown = JSON.parse(readFileSync(join(profile, name), 'utf8'));
        if (!Array.isArray(value)) throw new Error('Diagnostic queue is not an array');
        return value as Array<Record<string, unknown>>;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
    });
  const report: Record<string, unknown> = {
    schema: 'dnaforge.packaged-boot-success-early-quit/v1',
    verdict: 'pending',
    applicationSource: source,
    appVersion: version,
    platformFamily: (
      { darwin: 'macos', win32: 'windows', linux: 'linux' } as Record<string, string>
    )[process.platform],
    actor: 'maintainer',
  };
  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  let launchNumber = 0;
  const launch = async () => {
    launchNumber += 1;
    const opened = await launchPackagedElectronOverCdp({
      executablePath,
      args,
      env,
      timeoutMs: 60_000,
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
    await session.page.getByTestId('settings-button').click();
    await session.page.getByTestId('settings-nav-about').click();
    const privacy = session.page.getByTestId('settings-section-privacy');
    await privacy.scrollIntoViewIfNeeded();
    const consent = privacy.getByRole('switch', {
      name: 'Share usage analytics and crash reports',
    });
    if (!(await consent.isChecked())) await consent.click();
    await expect(consent).toBeChecked();
    await expect.poll(() => accepted.length, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect.poll(() => pending().length).toBe(0);
    report.consentAllowedViaSettings = true;
    const initialIds = new Set(accepted.map((item) => item.eventId));
    await closeNormally();
    holdReports = true;
    session = await launch();
    await session.page.getByTestId('files-button').waitFor({ timeout: 30_000 });
    await expect.poll(() => heldBootRequests, { timeout: 20_000 }).toBeGreaterThan(0);
    const normalExit = await closeNormally();
    const retained = pending().filter(
      (item) => item.kind === 'boot_ok' && !initialIds.has(String(item.event_id))
    );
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
      .poll(() => pending().filter((item) => item.event_id === boot.event_id).length)
      .toBe(0);
    const replay = accepted.find((item) => item.eventId === boot.event_id);
    if (!replay) throw new Error('Accepted original boot success is missing');
    expect(replay.timestamp).toBe(boot.timestamp);
    expect(replay.files).toEqual([]);
    report.replayed = { ...replay, queueCleared: true };
    await closeNormally();
    expect(proxyErrors).toEqual([]);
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
    report.proxyErrors = proxyErrors;
    report.rendererErrors = rendererErrors;
    report.heldBootRequests = heldBootRequests;
    writeFileSync(
      test.info().outputPath('packaged-boot-success-early-quit.json'),
      `${JSON.stringify(report, null, 2)}\n`
    );
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    workspace.cleanup();
    rmSync(profile, { recursive: true, force: true });
  }
});
