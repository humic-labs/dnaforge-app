// @electron-lane manual: actual packaged Mac candidate named by WAYPOINT_APP_PATH
import { expect, test, type Page } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { createTestWorkspace } from './fixtures/git-workspace';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';
import { startPostHogCanaryProxy } from '../../tools/devops/analytics/posthog-canary-proxy.mjs';

interface DiagnosticsRequest {
  method: string;
  path: string;
  body: Record<string, unknown>;
  receivedAt: string;
}

interface DiagnosticsSink {
  baseUrl: string;
  port: number;
  journal: { requests: DiagnosticsRequest[] };
  stop(): Promise<void>;
}

interface LocalCollector {
  url: string;
  cursor(): number;
  eventsSince(after?: number): Array<{ event?: string; properties?: Record<string, unknown> }>;
  close(): Promise<void>;
}

interface ProductAnalyticsState {
  optedIn: boolean;
  config: {
    host: string;
    telemetryActor: string;
    isSynthetic: boolean;
    telemetryCanaryId?: string;
  } | null;
}

const importEsm = new Function('specifier', 'return import(specifier)') as (
  specifier: string
) => Promise<unknown>;
const appPath = process.env.WAYPOINT_APP_PATH;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function readJson(path: string): unknown {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

function readQueue(profile: string): Array<Record<string, unknown>> {
  const value = readJson(join(profile, 'pending-diagnostics.json'));
  if (value === null) return [];
  if (!Array.isArray(value)) throw new Error('Diagnostic queue is not an array');
  return value as Array<Record<string, unknown>>;
}

function bootLog(profile: string): string {
  const path = join(profile, 'logs', 'main-boot.log');
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function worktreeDesktopPort(): string {
  for (const path of [
    join(__dirname, '../../apps/desktop/.env.local'),
    join(__dirname, '../../.env.local'),
  ]) {
    if (!existsSync(path)) continue;
    const line = readFileSync(path, 'utf8')
      .split(/\r?\n/)
      .find((value) => value.trim().startsWith('DESKTOP_DEV_PORT='));
    if (!line) continue;
    const value = line
      .slice(line.indexOf('=') + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
      throw new Error('Worktree DESKTOP_DEV_PORT is invalid');
    }
    return value;
  }
  throw new Error('Worktree DESKTOP_DEV_PORT is unavailable');
}

function packagedAuthAuthority(candidate: string): { origin: string; version: string } {
  const require = createRequire(join(__dirname, '../../apps/desktop/package.json'));
  const asar = require('@electron/asar') as {
    extractFile(path: string, entry: string): Buffer;
    listPackage(path: string): string[];
  };
  const { verifyPackagedAuthAuthority } = require(
    join(__dirname, '../../apps/desktop/scripts/lib/verify-package-helpers.cjs')
  ) as {
    verifyPackagedAuthAuthority(
      bundle: Buffer,
      expectedOrigin: string
    ): { ok: boolean; kind: string; origin: string; message: string };
  };
  const archive = join(candidate, 'Contents', 'Resources', 'app.asar');
  const metadata = JSON.parse(asar.extractFile(archive, 'package.json').toString('utf8')) as {
    main: string;
    version: string;
  };
  const prefix = `${posix.dirname(metadata.main).replace(/^\.\//, '')}/`;
  const bundle = Buffer.concat(
    asar
      .listPackage(archive)
      .map((entry) => entry.replace(/^\/+/, ''))
      .filter((entry) => entry.startsWith(prefix) && entry.endsWith('.js'))
      .sort()
      .map((entry) => asar.extractFile(archive, entry))
  );
  const origins = new Set(
    [
      ...bundle
        .toString('utf8')
        .matchAll(
          /DNAFORGE_PACKAGED_AUTH=release-b::ORIGIN=(https:\/\/[^"'\s]+?)::DESKTOP_AUTH_AUTHORITY_V1::END/g
        ),
    ].map((match) => match[1])
  );
  expect(origins.size, 'candidate must contain one sealed Release B auth origin').toBe(1);
  const origin = [...origins][0];
  expect(origin).not.toBe('https://dnaforge.com');
  const authority = verifyPackagedAuthAuthority(bundle, origin);
  expect(authority, authority.message).toMatchObject({ ok: true, kind: 'release-b', origin });
  return { origin, version: metadata.version };
}

function processEnv(input: {
  desktopDevPort: string;
  diagnosticsUrl: string;
  posthogUrl: string;
  posthogKey: string;
  proxyToken: string;
  canaryId: string;
  authUrl: string;
}): NodeJS.ProcessEnv {
  const ambient = [
    'HOME',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'LOGNAME',
    'PATH',
    'SHELL',
    'TMPDIR',
    'USER',
  ];
  return {
    ...Object.fromEntries(
      ambient.flatMap((key) => (process.env[key] === undefined ? [] : [[key, process.env[key]]]))
    ),
    DNAFORGE_BACKGROUND_WINDOW: '1',
    DESKTOP_DEV_PORT: input.desktopDevPort,
    ELECTRON_DISABLE_GPU: '1',
    NODE_ENV: 'production',
    DIAGNOSTICS_URL: input.diagnosticsUrl,
    POSTHOG_HOST: input.posthogUrl,
    POSTHOG_API_KEY: input.posthogKey,
    DNAFORGE_TELEMETRY_CANARY_PROXY_TOKEN: input.proxyToken,
    DNAFORGE_TELEMETRY_CANARY_ID: input.canaryId,
    DNAFORGE_TELEMETRY_ENVIRONMENT: 'staging',
    WAYPOINT_WEB_BASE_URL: input.authUrl,
  };
}

async function analyticsState(page: Page): Promise<ProductAnalyticsState> {
  return page.evaluate(async () => {
    const bridge = window as unknown as {
      electronAPI: {
        analytics: {
          getOptIn(): Promise<boolean>;
          getRuntimeConfig(): Promise<ProductAnalyticsState['config']>;
        };
      };
    };
    const optedIn = await bridge.electronAPI.analytics.getOptIn();
    const config = await bridge.electronAPI.analytics.getRuntimeConfig();
    return {
      optedIn,
      config: config
        ? {
            host: config.host,
            telemetryActor: config.telemetryActor,
            isSynthetic: config.isSynthetic,
            telemetryCanaryId: config.telemetryCanaryId,
          }
        : null,
    };
  });
}

test.describe('packaged diagnostic routing', () => {
  test.skip(
    !appPath || process.platform !== 'darwin',
    'requires a local Release B Mac candidate named by WAYPOINT_APP_PATH'
  );

  test('real startup queues offline diagnostics and retries them after a native restart', async () => {
    test.setTimeout(240_000);
    if (!appPath) throw new Error('WAYPOINT_APP_PATH is required');
    const candidate = resolve(appPath);
    const desktopDevPort = worktreeDesktopPort();
    const authority = packagedAuthAuthority(candidate);
    const providerRoot = pathToFileURL(join(__dirname, '../..')).href;
    const { startMockDiagnosticsServer } = (await importEsm(
      `${providerRoot}/apps/desktop/scripts/mock-diagnostics-server.mjs`
    )) as {
      startMockDiagnosticsServer(options: {
        port: number;
        journal: string;
      }): Promise<DiagnosticsSink>;
    };
    const { startPostHogTestCollector } = (await importEsm(
      `${providerRoot}/tools/devops/analytics/posthog-test-collector.mjs`
    )) as {
      startPostHogTestCollector(options: {
        apiKey: string;
        ledgerPath: string;
      }): Promise<LocalCollector>;
    };
    const journalDir = test.info().outputPath('provider-journals');
    mkdirSync(journalDir, { recursive: true });
    const testRoot = join(homedir(), '.waypoint-test');
    mkdirSync(testRoot, { recursive: true });
    const profile = mkdtempSync(join(testRoot, 'e2e3555-diagnostics-'));
    writeFileSync(join(profile, '.welcome-seen'), new Date().toISOString());
    const workspace = createTestWorkspace({
      name: 'e2e3555-diagnostics',
      fixture: 'smallCircular',
    });
    const posthogKey = `phc_${randomBytes(24).toString('hex')}`;
    const canaryId = randomUUID();
    const mainOutput: Array<{ phase: string; output: string }> = [];
    const rendererErrors: string[] = [];
    const journals: Array<{ phase: string; requests: DiagnosticsRequest[] }> = [];
    const runtimeEvidence: Array<{ phase: string; state: ProductAnalyticsState }> = [];
    const processes: Array<{
      phase: string;
      pid: number | undefined;
      exitCode: number | null;
      signal: string | null;
    }> = [];
    let sink: DiagnosticsSink | undefined;
    let collector: LocalCollector | undefined;
    let proxy: Awaited<ReturnType<typeof startPostHogCanaryProxy>> | undefined;
    let auth: DiagnosticsSink | undefined;
    let session: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
    let phase = 'consent-setup';
    let passed = false;
    let cleanupFailure: AggregateError | undefined;

    const closeSession = async (purpose: 'restart' | 'cleanup') => {
      if (!session) return;
      const active = session;
      try {
        await active.app.close();
        const child = active.app.process();
        if (purpose === 'restart') {
          expect(child.exitCode, `${phase} native shutdown`).toBe(0);
          expect(child.signalCode, `${phase} native shutdown signal`).toBeNull();
        } else {
          expect(
            child.exitCode !== null || child.signalCode !== null,
            `${phase} owned cleanup must stop the process`
          ).toBe(true);
        }
      } finally {
        const child = active.app.process();
        processes.push({
          phase,
          pid: child.pid,
          exitCode: child.exitCode,
          signal: child.signalCode,
        });
        mainOutput.push({ phase, output: active.mainOutput() });
        session = undefined;
      }
    };

    try {
      sink = await startMockDiagnosticsServer({
        port: 0,
        journal: join(journalDir, 'consent-diagnostics.json'),
      });
      collector = await startPostHogTestCollector({
        apiKey: posthogKey,
        ledgerPath: join(journalDir, 'posthog.jsonl'),
      });
      proxy = await startPostHogCanaryProxy({
        upstreamHost: collector.url,
        allowLoopbackUpstreamForTest: true,
      });
      auth = await startMockDiagnosticsServer({
        port: 0,
        journal: join(journalDir, 'auth-fence.json'),
      });
      const diagnosticsPort = sink.port;
      const env = processEnv({
        desktopDevPort,
        diagnosticsUrl: sink.baseUrl,
        posthogUrl: proxy.url,
        posthogKey,
        proxyToken: proxy.token,
        canaryId,
        authUrl: auth.baseUrl,
      });
      const expectLocalAnalytics = async () => {
        await expect
          .poll(async () => (await analyticsState(session!.page)).config, { timeout: 20_000 })
          .toMatchObject({
            host: proxy!.url,
            telemetryActor: 'canary',
            isSynthetic: true,
            telemetryCanaryId: canaryId,
          });
        runtimeEvidence.push({ phase, state: await analyticsState(session!.page) });
      };
      const launch = async () => {
        session = await launchPackagedElectronOverCdp({
          executablePath: join(candidate, 'Contents', 'MacOS', 'DNAForge'),
          args: [
            `--user-data-dir=${profile}`,
            `--workspace=${workspace.dir}`,
            '--use-mock-keychain',
          ],
          env,
          timeoutMs: 60_000,
        });
        session.page.on('pageerror', (error) => rendererErrors.push(`${phase}: ${error.message}`));
        await expect(session.page.getByTestId('ai-tools-button')).toBeVisible();
        const runtime = await session.evaluateMain<{
          packaged: boolean;
          userData: string;
          version: string;
          backgroundWindow: string;
          desktopDevPort: string;
        }>(`globalThis.__e2e3555RuntimeIdentity = Promise.resolve((() => {
          const { app } = process.getBuiltinModule('module').createRequire(process.execPath)('electron');
          return {
            packaged: app.isPackaged, userData: app.getPath('userData'), version: app.getVersion(),
            backgroundWindow: process.env.DNAFORGE_BACKGROUND_WINDOW,
            desktopDevPort: process.env.DESKTOP_DEV_PORT,
          };
        })())`);
        expect(runtime).toEqual({
          packaged: true,
          userData: profile,
          version: authority.version,
          backgroundWindow: '1',
          desktopDevPort,
        });
        if (phase !== 'consent-setup') await expectLocalAnalytics();
      };
      const expectLocalSession = async (after: number) => {
        await expect
          .poll(
            () =>
              collector!.eventsSince(after).find((event) => event.event === 'app_session_started'),
            { timeout: 20_000 }
          )
          .toMatchObject({
            properties: {
              telemetry_actor: 'canary',
              is_synthetic: true,
              telemetry_canary_id: canaryId,
            },
          });
      };

      await launch();
      const disclosure = session!.page
        .locator('[data-testid="toast-info"]')
        .filter({ hasText: 'DNAForge shares optional usage analytics' });
      if (await disclosure.isVisible().catch(() => false)) {
        await disclosure.getByTestId('toast-dismiss').click();
      }
      await session!.page.getByTestId('settings-button').click();
      await session!.page.getByTestId('settings-nav-about').click();
      const consentSwitch = session!.page.getByRole('switch', {
        name: 'Share usage analytics and crash reports',
      });
      await expect(consentSwitch).toBeEnabled();
      if (await consentSwitch.isChecked()) {
        await consentSwitch.click();
        await expect(consentSwitch).not.toBeChecked();
        await expect(consentSwitch).toBeEnabled();
      }
      await consentSwitch.click();
      await expect(consentSwitch).toBeChecked();
      await expect(consentSwitch).toBeEnabled();
      await expect
        .poll(() => readJson(join(profile, 'telemetry-consent.json')))
        .toMatchObject({
          consent: 'true',
          basis: 'explicit',
        });
      await expect.poll(async () => (await analyticsState(session!.page)).optedIn).toBe(true);
      await expectLocalAnalytics();
      await expectLocalSession(0);
      await expect
        .poll(() => bootLog(profile), { timeout: 20_000 })
        .toMatch(/boot_ok_sent|boot_ok_queued|boot_phone_home_skipped_consent/);
      await expect.poll(() => readQueue(profile)).toEqual([]);
      await expect
        .poll(() => existsSync(join(profile, 'pending-diagnostics.inflight.json')))
        .toBe(false);
      await closeSession('restart');
      journals.push({ phase, requests: [...sink.journal.requests] });
      await sink.stop();
      sink = undefined;

      phase = 'diagnostic-provider-offline';
      const offlineLogStart = bootLog(profile).length;
      const offlineEventStart = collector.cursor();
      await launch();
      await expect.poll(async () => (await analyticsState(session!.page)).optedIn).toBe(true);
      await expectLocalSession(offlineEventStart);
      await expect
        .poll(() => bootLog(profile).slice(offlineLogStart))
        .toMatch(/renderer_shell_ready/);
      await expect.poll(() => bootLog(profile).slice(offlineLogStart)).toMatch(/boot_ok_queued/);
      await expect.poll(() => readQueue(profile)).toHaveLength(1);
      const queued = readQueue(profile)[0];
      expect(queued).toMatchObject({ kind: 'boot_ok', files: [], app_version: authority.version });
      expect(queued.event_id).toMatch(UUID_RE);
      await closeSession('restart');
      expect(readQueue(profile)).toEqual([queued]);
      await test.info().attach('offline-diagnostic-payload', {
        body: Buffer.from(JSON.stringify(queued, null, 2)),
        contentType: 'application/json',
      });

      phase = 'online-native-restart';
      sink = await startMockDiagnosticsServer({
        port: diagnosticsPort,
        journal: join(journalDir, 'restart-diagnostics.json'),
      });
      const onlineLogStart = bootLog(profile).length;
      const onlineEventStart = collector.cursor();
      await launch();
      await expect.poll(async () => (await analyticsState(session!.page)).optedIn).toBe(true);
      await expectLocalSession(onlineEventStart);
      await expect
        .poll(() =>
          sink!.journal.requests.filter(
            (request) =>
              request.path === '/api/diagnostics/upload' &&
              request.body.event_id === queued.event_id
          )
        )
        .toHaveLength(1);
      const replay = sink.journal.requests.find(
        (request) => request.body.event_id === queued.event_id
      )!;
      expect(replay.body).toEqual(queued);
      await expect
        .poll(() =>
          sink!.journal.requests.filter(
            (request) =>
              request.path === '/api/diagnostics/upload' && request.body.kind === 'boot_ok'
          )
        )
        .toHaveLength(2);
      await expect
        .poll(() =>
          sink!.journal.requests.filter(
            (request) =>
              request.path === '/api/diagnostics/install-beacon' &&
              request.body.event === 'app_boot'
          )
        )
        .toHaveLength(1);
      const fresh = sink.journal.requests.find(
        (request) =>
          request.path === '/api/diagnostics/upload' && request.body.event_id !== queued.event_id
      )!;
      const beacon = sink.journal.requests.find(
        (request) => request.path === '/api/diagnostics/install-beacon'
      )!;
      expect(fresh.body).toMatchObject({
        kind: 'boot_ok',
        install_id: queued.install_id,
        files: [],
      });
      expect(fresh.body.event_id).toMatch(UUID_RE);
      expect(beacon.body).toMatchObject({ event: 'app_boot', install_id: queued.install_id });
      expect(beacon.body.event_id).toMatch(UUID_RE);
      expect(new Set([queued.event_id, fresh.body.event_id, beacon.body.event_id]).size).toBe(3);
      await expect.poll(() => readQueue(profile)).toEqual([]);
      await expect
        .poll(() => existsSync(join(profile, 'pending-diagnostics.inflight.json')))
        .toBe(false);
      await expect.poll(() => bootLog(profile).slice(onlineLogStart)).toMatch(/boot_ok_sent/);
      expect(bootLog(profile).slice(offlineLogStart)).not.toMatch(
        /boot_phone_home_error|boot_ok_delivery_failed/
      );
      expect(rendererErrors).toEqual([]);
      expect(auth.journal.requests).toEqual([]);
      await closeSession('cleanup');
      expect(new Set(processes.map((process) => process.pid)).size).toBe(3);
      expect(
        sink.journal.requests.filter((request) => request.body.event_id === queued.event_id)
      ).toHaveLength(1);
      expect(packagedAuthAuthority(candidate)).toEqual(authority);
      passed = true;
    } finally {
      try {
        await closeSession('cleanup');
        if (sink) journals.push({ phase, requests: [...sink.journal.requests] });
        await test.info().attach('native-diagnostics-evidence', {
          body: Buffer.from(
            JSON.stringify(
              {
                candidate,
                profile,
                desktopDevPort,
                authority,
                journals,
                mainOutput,
                rendererErrors,
                runtimeEvidence,
                processes,
                bootLog: bootLog(profile),
                pending: readQueue(profile),
              },
              null,
              2
            )
          ),
          contentType: 'application/json',
        });
      } finally {
        const cleanup = await Promise.allSettled([
          sink?.stop(),
          auth?.stop(),
          proxy?.close(),
          collector?.close(),
        ]);
        const failures = cleanup.flatMap((result) =>
          result.status === 'rejected' ? [result.reason] : []
        );
        if (failures.length) {
          cleanupFailure = new AggregateError(failures, 'Local diagnostic provider cleanup failed');
        }
        if (passed && !cleanupFailure) {
          workspace.cleanup();
          rmSync(profile, { recursive: true, force: true });
        }
      }
    }
    if (cleanupFailure) throw cleanupFailure;
  });
});
