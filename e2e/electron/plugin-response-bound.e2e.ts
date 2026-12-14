// @electron-lane linux
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { startPluginResponseFixture } from './helpers/plugin-response-fixture.mjs';
import { expect, test as electronTest } from './electron-fixtures';
import { readE2eProcessCensus } from './helpers/e2e-owned-processes';
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';

type PluginFixture = Awaited<ReturnType<typeof startPluginResponseFixture>>;
const pluginName = 'e2e3839-response-bound';
const test = electronTest.extend<{ pluginFixture: PluginFixture }>({
  pluginFixture: [
    async ({ sidecarOwnership }, use, info) => {
      if (sidecarOwnership !== 'electron' || process.platform !== 'linux')
        throw new Error('Plugin proof requires a remote Linux Electron-owned sidecar');
      const directory = mkdtempSync(join(tmpdir(), 'e2e3839-plugin-config-'));
      const original = process.env.XDG_CONFIG_HOME;
      const proxy = process.env.NO_PROXY;
      const lowerProxy = process.env.no_proxy;
      const fixture = await startPluginResponseFixture().catch((error) => {
        rmSync(directory, { recursive: true, force: true });
        throw error;
      });
      const configPath = join(directory, 'waypoint/plugins.json');
      try {
        mkdirSync(join(directory, 'waypoint'));
        writeFileSync(
          configPath,
          JSON.stringify({
            plugins: [
              {
                name: pluginName,
                url: fixture.url,
                manifest: { name: pluginName, version: '1.0.0', input_types: {}, return_types: {} },
              },
            ],
          })
        );
        process.env.XDG_CONFIG_HOME = directory;
        process.env.NO_PROXY = '127.0.0.1,localhost';
        process.env.no_proxy = '127.0.0.1,localhost';
        await use(fixture);
      } finally {
        if (original === undefined) delete process.env.XDG_CONFIG_HOME;
        else process.env.XDG_CONFIG_HOME = original;
        if (proxy === undefined) delete process.env.NO_PROXY;
        else process.env.NO_PROXY = proxy;
        if (lowerProxy === undefined) delete process.env.no_proxy;
        else process.env.no_proxy = lowerProxy;
        try {
          await fixture.close();
        } finally {
          try {
            await info.attach('plugin-fixture-observations', {
              body: JSON.stringify({
                configPath,
                config: existsSync(configPath)
                  ? JSON.parse(readFileSync(configPath, 'utf8'))
                  : null,
                records: fixture.records,
              }),
              contentType: 'application/json',
            });
          } finally {
            rmSync(directory, { recursive: true, force: true });
          }
        }
      }
    },
    { auto: true },
  ],
});

test.use({ sidecarOwnership: 'electron' });
test.describe.configure({ retries: 0 });

async function execute(page: Page, apiUrl: string, mode: string) {
  return page.evaluate(
    async ({ apiUrl, name, mode }) => {
      const response = await fetch(`${apiUrl}/services/${name}/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
        signal: AbortSignal.timeout(30_000),
      });
      const body: unknown = await response.json();
      return { status: response.status, body };
    },
    { apiUrl, name: pluginName, mode }
  );
}

function ownedProcesses(
  rootPid: number,
  rows: Array<{ pid: number; ppid: number; command: string }>,
  readStat: (pid: number) => string
) {
  if (!rows.some((row) => row.pid === rootPid)) throw new Error('Owned launcher is absent');
  const selected = new Set([rootPid]);
  let previous = -1;
  while (selected.size !== previous) {
    previous = selected.size;
    for (const row of rows) if (selected.has(row.ppid)) selected.add(row.pid);
  }
  const owned = rows.filter((row) => selected.has(row.pid));
  const servingPids = owned
    .filter((row) => row.pid !== rootPid && /multiprocessing\.spawn.*spawn_main/.test(row.command))
    .map((row) => row.pid)
    .sort((a, b) => a - b);
  if (servingPids.length === 0) throw new Error('Owned reload serving worker is absent');
  const processes = owned
    .map((row) => {
      const stat = readStat(row.pid);
      const fields = stat
        .slice(stat.lastIndexOf(')') + 2)
        .trim()
        .split(/\s+/);
      if (!/^\d+$/.test(fields[19] ?? '') || Number(fields[1]) !== row.ppid)
        throw new Error('Owned process identity changed during inspection');
      return { pid: row.pid, parentPid: row.ppid, startedTicks: fields[19] };
    })
    .sort((a, b) => a.pid - b.pid);
  return { launcherPid: rootPid, processes, servingPids };
}

async function identity(page: Page) {
  const provenance = await page.evaluate(() => window.electronAPI.runtime.getProvenance());
  if (
    !Number.isSafeInteger(provenance.sidecarPid) ||
    !provenance.sidecarPid ||
    provenance.sidecarPid <= 0
  )
    throw new Error('Owned native sidecar PID is missing');
  return {
    ...ownedProcesses(provenance.sidecarPid, await readE2eProcessCensus(), (pid) =>
      readFileSync(`/proc/${pid}/stat`, 'utf8')
    ),
    sourceFingerprint: provenance.sidecarSourceFingerprint,
  };
}

test('plugin excess closes while the owned native sidecar remains healthy', async ({
  page,
  pluginFixture,
}, info) => {
  test.setTimeout(120_000);
  const apiUrl = await page.evaluate(() => window.electronAPI.config.getApiUrl());
  expect(new URL(apiUrl).hostname).toBe('127.0.0.1');
  await expect
    .poll(
      () =>
        page.evaluate(
          async ({ apiUrl, name }) => {
            try {
              const response = await fetch(`${apiUrl}/services/${name}/schema`, {
                signal: AbortSignal.timeout(2_000),
              });
              return response.status;
            } catch {
              return null;
            }
          },
          { apiUrl, name: pluginName }
        ),
      { timeout: 45_000 }
    )
    .toBe(200);
  const repositoryRoot = join(__dirname, '../..');
  const expectedSource = execFileSync(
    process.execPath,
    [
      join(repositoryRoot, 'scripts/sidecar-build-receipt.cjs'),
      'source-hash',
      '--repo-root',
      ELECTRON_APPLICATION_ROOT,
    ],
    { encoding: 'utf8' }
  ).trim();
  expect(expectedSource).toMatch(/^[0-9a-f]{64}$/);
  const before = await identity(page);
  expect(before.sourceFingerprint).toBe(expectedSource);
  const excess = await execute(page, apiUrl, 'oversize');
  expect(excess).toEqual({
    status: 502,
    body: { detail: `Plugin '${pluginName}' response exceeds 16777216 bytes` },
  });
  await expect.poll(() => pluginFixture.records[0]?.closed).toBe(true);
  expect(pluginFixture.records[0]).toMatchObject({
    mode: 'oversize',
    acceptEncoding: 'identity',
    closed: true,
    finished: false,
    closeDeadlineExceeded: false,
    error: null,
  });
  expect(pluginFixture.records[0].bytesSent).toBeLessThan(24 * 1024 * 1024);
  const health = await page.evaluate(async (url) => {
    const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(5_000) });
    const body: unknown = await response.json();
    return { status: response.status, body };
  }, apiUrl);
  expect(health).toMatchObject({
    status: 200,
    body: { status: 'healthy', sidecar_source_fingerprint: expectedSource },
  });
  expect(await identity(page)).toEqual(before);
  const encoded = await execute(page, apiUrl, 'encoded');
  expect(encoded).toEqual({
    status: 502,
    body: { detail: `Plugin '${pluginName}' returned unsupported content encoding` },
  });
  await expect.poll(() => pluginFixture.records[1]?.closed).toBe(true);
  expect(pluginFixture.records[1]).toMatchObject({
    mode: 'encoded',
    acceptEncoding: 'identity',
    bytesSent: 0,
    closed: true,
    closeDeadlineExceeded: false,
    error: null,
  });
  expect(await execute(page, apiUrl, 'healthy')).toEqual({ status: 200, body: { healthy: true } });
  expect(await identity(page)).toEqual(before);
  expect(pluginFixture.records.map((record) => record.mode)).toEqual([
    'oversize',
    'encoded',
    'healthy',
  ]);
  await info.attach('plugin-native-result', {
    body: JSON.stringify({
      before,
      after: await identity(page),
      excess,
      encoded,
      health,
      scope:
        'Linux native containment; wire writes are separate from retained application bytes. No RSS, rate or performance qualification.',
    }),
    contentType: 'application/json',
  });
});
