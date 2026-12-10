// @electron-lane live-provider: packaged failure before Electron readiness, durable offline replay, and independent production readback
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

test('a failure before Electron readiness survives offline termination and replays its original event', async () => {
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
  const profile = mkdtempSync(join(root, 'packaged-pre-ready-'));
  writeFileSync(join(profile, '.welcome-seen'), new Date().toISOString());
  const workspace = createTestWorkspace({ name: 'packaged-pre-ready', fixture: 'smallCircular' });
  const delivered: Array<{ eventId: string; timestamp: string; status: number; files: unknown[] }> =
    [];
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
        expect(body.error_class).toBe('bootstrap_error');
        expect(body.files).toEqual([]);
        expect(body.telemetry_actor).toBe('maintainer');
        expect(body.is_synthetic).toBe(false);
        expect(body.app_version).toBe(version);
        expect(body.desktop_build_tag).toBe(`v${version}`);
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
      if (body.kind === 'boot_failure') {
        if (
          typeof body.event_id !== 'string' ||
          typeof body.timestamp !== 'string' ||
          !Array.isArray(body.files)
        )
          throw new Error('Native failure identity or attachments are malformed');
        delivered.push({
          eventId: body.event_id,
          timestamp: body.timestamp,
          status,
          files: body.files,
        });
      }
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
    schema: 'dnaforge.packaged-pre-ready-failure/v1',
    verdict: 'pending',
    applicationSource: source,
    appVersion: version,
    platformFamily: (
      { darwin: 'macos', win32: 'windows', linux: 'linux' } as Record<string, string>
    )[process.platform],
    actor: 'maintainer',
  };
  let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  let forced: ChildProcess | undefined;
  const launch = () =>
    launchPackagedElectronOverCdp({
      executablePath,
      args,
      env,
      timeoutMs: 60_000,
      logPath: test.info().outputPath('pre-ready-native.log'),
    });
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
    expect(delivered).toEqual([]);
    const log = join(profile, 'logs', 'main-boot.log');
    const offset = existsSync(log) ? readFileSync(log, 'utf8').length : 0;
    offline = true;
    forced = spawn(executablePath, args, {
      env: { ...env, DNAFORGE_DIAGNOSTICS_FORCE_BOOT_FAILURE: 'before-ready' },
      stdio: ['ignore', 'ignore', 'ignore'],
      windowsHide: true,
    });
    const child = forced;
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('Before-ready failure did not exit within30seconds'));
      }, 30_000);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    expect(exitCode).toBe(42);
    const failures = pending().filter((item) => item.kind === 'boot_failure');
    expect(failures).toHaveLength(1);
    const failure = failures[0];
    expect(failure.error_class).toBe('bootstrap_error');
    expect(failure.files).toEqual([]);
    expect(failure.telemetry_actor).toBe('maintainer');
    expect(failure.is_synthetic).toBe(false);
    const currentLog = existsSync(log) ? readFileSync(log, 'utf8').slice(offset) : '';
    expect(currentLog).not.toContain('packaged_boot_start');
    report.failure = {
      eventId: failure.event_id,
      timestamp: failure.timestamp,
      errorClass: failure.error_class,
      files: failure.files,
      exitCode,
      queuePersisted: true,
      productStartupObserved: false,
    };
    offline = false;
    session = await launch();
    await session.page.getByTestId('files-button').waitFor({ timeout: 30_000 });
    await expect
      .poll(
        () =>
          delivered.filter(
            (item) => item.eventId === failure.event_id && [200, 201].includes(item.status)
          ).length,
        { timeout: 30_000 }
      )
      .toBe(1);
    await expect
      .poll(() => pending().filter((item) => item.event_id === failure.event_id).length)
      .toBe(0);
    const replay = delivered.find(
      (item) => item.eventId === failure.event_id && [200, 201].includes(item.status)
    );
    if (!replay) throw new Error('Accepted original before-ready failure is missing');
    expect(replay.timestamp).toBe(failure.timestamp);
    expect(proxyErrors).toEqual([]);
    report.replayed = { ...replay, queueCleared: true };
    report.verdict = 'passed';
  } catch (error) {
    report.verdict = 'failed';
    report.error = String(error);
    throw error;
  } finally {
    if (forced && forced.exitCode === null && forced.signalCode === null) forced.kill('SIGKILL');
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
      test.info().outputPath('packaged-pre-ready-failure.json'),
      `${JSON.stringify(report, null, 2)}\n`
    );
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    workspace.cleanup();
    rmSync(profile, { recursive: true, force: true });
  }
});
