// @electron-lane linux
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { type InstalledMainTestGlobals, expect, test } from './electron-fixtures';
import { API_DIR, ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';

test.use({ sidecarOwnership: 'electron' });

const execFileAsync = promisify(execFile);
const apiRoot = API_DIR;
const python = ['python', 'python3']
  .map((name) => join(apiRoot, '.venv', 'bin', name))
  .find(existsSync);
if (!python) throw new Error('The API virtual environment has no Python interpreter.');
const probeRoot = mkdtempSync(join(tmpdir(), 'e2e2776-mafft-'));
const fakeMafft = join(probeRoot, 'mafft');
const originalPath = process.env.PATH;
const originalProbeRoot = process.env.E2E2776_MAFFT_PROBE_DIR;
const originalBinariesPath = process.env.WAYPOINT_BINARIES_PATH;

writeFileSync(
  fakeMafft,
  `#!/bin/sh
set -eu
if [ "\${1:-}" = "--version" ]; then
  echo "controlled-mafft 1"
  exit 0
fi
input=""
for argument in "$@"; do input="$argument"; done
if grep -q '^>slow-' "$input"; then
  echo $$ > "$E2E2776_MAFFT_PROBE_DIR/parent.pid"
  sleep 300 &
  child=$!
  echo $child > "$E2E2776_MAFFT_PROBE_DIR/child.pid"
  wait $child
else
  cat "$input"
fi
`
);
chmodSync(fakeMafft, 0o755);
process.env.PATH = `${probeRoot}${delimiter}${originalPath ?? ''}`;
process.env.E2E2776_MAFFT_PROBE_DIR = probeRoot;
process.env.WAYPOINT_BINARIES_PATH = probeRoot;

function probePid(name: 'parent' | 'child'): number | undefined {
  const path = join(probeRoot, `${name}.pid`);
  if (!existsSync(path)) return undefined;
  const value = Number(readFileSync(path, 'utf8').trim());
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function processIsAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test.afterAll(() => {
  for (const name of ['parent', 'child'] as const) {
    const pid = probePid(name);
    if (!processIsAlive(pid) || pid === undefined) continue;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      continue;
    }
  }
  if (originalPath === undefined) delete process.env.PATH;
  else process.env.PATH = originalPath;
  if (originalProbeRoot === undefined) delete process.env.E2E2776_MAFFT_PROBE_DIR;
  else process.env.E2E2776_MAFFT_PROBE_DIR = originalProbeRoot;
  if (originalBinariesPath === undefined) delete process.env.WAYPOINT_BINARIES_PATH;
  else process.env.WAYPOINT_BINARIES_PATH = originalBinariesPath;
  rmSync(probeRoot, { recursive: true, force: true });
});

test('CLI and Jobs share one durable MSA identity, cancellation owner and retained result', async ({
  electronApp,
  page: initialPage,
  relaunchElectron,
  sidecarRuntime,
}, testInfo) => {
  test.skip(process.platform === 'win32', 'The controlled MAFFT process-tree probe is POSIX-only.');
  test.setTimeout(150_000);
  let page = initialPage;
  await expect
    .poll(
      () =>
        electronApp.evaluate(
          () =>
            (
              globalThis as unknown as InstalledMainTestGlobals
            ).__waypointTest.getSidecarSessionState().state
        ),
      { timeout: 45_000 }
    )
    .toBe('ready');

  const cli = async (...args: string[]) => {
    try {
      const result = await execFileAsync(
        python,
        [join(apiRoot, 'run_server.py'), '--jobs', ...args, '--json'],
        {
          cwd: ELECTRON_APPLICATION_ROOT,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            TMPDIR: process.env.TMPDIR,
            PYTHONPATH: join(ELECTRON_APPLICATION_ROOT, 'packages/annotation/src'),
          },
          encoding: 'utf8',
          timeout: 35_000,
          maxBuffer: 32 * 1024 * 1024,
        }
      );
      return { ...result, code: 0 };
    } catch (error: unknown) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        typeof error.code === 'number' &&
        'stdout' in error &&
        typeof error.stdout === 'string' &&
        'stderr' in error &&
        typeof error.stderr === 'string'
      ) {
        return { code: error.code, stdout: error.stdout, stderr: error.stderr };
      }
      throw error;
    }
  };

  // Poll on every registered port, so a failure shows what the CLI found instead of a count.
  await expect
    .poll(async () => {
      const registered = await cli('runtimes');
      if (registered.code !== 0) return [`exit ${registered.code}: ${registered.stderr}`];
      return (JSON.parse(registered.stdout).runtimes as Array<{ url: string }>).map(
        (runtime) => new URL(runtime.url).port
      );
    })
    .toContain(sidecarRuntime.apiPort);
  const runtimes = JSON.parse((await cli('runtimes')).stdout).runtimes as Array<{
    id: string;
    url: string;
  }>;
  expect(
    runtimes.filter((runtime) => new URL(runtime.url).port === sidecarRuntime.apiPort)
  ).toHaveLength(1);
  const runtimeId = runtimes.find(
    (runtime) => new URL(runtime.url).port === sidecarRuntime.apiPort
  )!.id;
  const catalogCall = await cli('--runtime', runtimeId, 'catalog');
  expect(catalogCall.code, catalogCall.stderr).toBe(0);
  const catalog = JSON.parse(catalogCall.stdout) as {
    kinds: Array<{ kind: string }>;
  };
  expect(catalog.kinds.map((kind) => kind.kind)).toContain('multiple-sequence-alignment');

  const tabsBefore = await page
    .locator('[role="tab"][data-tab-id]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-tab-id')));
  const slowInput = testInfo.outputPath('slow-proteins.fasta');
  writeFileSync(slowInput, '>slow-a\nMKTIIALSYI\n>slow-b\nMKTIVALSYI\n');
  const slowStartAt = Date.now();
  const slowCall = await cli(
    '--runtime',
    runtimeId,
    'start',
    'msa',
    slowInput,
    '--subject',
    'controlled-slow-protein-set',
    '--submission-key',
    randomUUID()
  );
  expect(slowCall.code, slowCall.stderr).toBe(0);
  expect(Date.now() - slowStartAt).toBeLessThan(5_000);
  const slowOperation = JSON.parse(slowCall.stdout) as {
    id: string;
    kind: string;
    state: string;
  };
  expect(slowOperation).toMatchObject({ kind: 'multiple-sequence-alignment' });
  expect(['queued', 'running']).toContain(slowOperation.state);
  await expect.poll(() => Boolean(probePid('parent') && probePid('child'))).toBe(true);
  const parentPid = probePid('parent');
  const childPid = probePid('child');
  expect(processIsAlive(parentPid)).toBe(true);
  expect(processIsAlive(childPid)).toBe(true);

  await page.getByTestId('jobs-button').click();
  const sidebar = page.getByTestId('jobs-sidebar');
  await expect(sidebar).toBeVisible();
  const bounds = await sidebar.boundingBox();
  if (!bounds) throw new Error('The visible Jobs sidebar has no layout bounds.');
  expect(bounds.x + bounds.width).toBeLessThan(await page.evaluate(() => window.innerWidth / 2));
  const slowRow = page.getByTestId(`job-row-${slowOperation.id}`);
  await expect(slowRow).toBeVisible();
  await expect(slowRow).toContainText('Multiple sequence alignment');
  await slowRow.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect
    .poll(async () => {
      const observed = await cli('--runtime', runtimeId, 'get', slowOperation.id);
      return observed.code === 0 ? JSON.parse(observed.stdout).state : 'unavailable';
    })
    .toBe('canceled');
  await expect.poll(() => processIsAlive(parentPid) || processIsAlive(childPid)).toBe(false);
  const slowHistory = await cli('--runtime', runtimeId, 'actions', slowOperation.id);
  expect(slowHistory.code, slowHistory.stderr).toBe(0);
  expect(JSON.parse(slowHistory.stdout).actions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ action: 'submit', channel: 'managed_cli' }),
      expect.objectContaining({ action: 'request_cancel', channel: 'desktop_ui' }),
    ])
  );
  expect(
    await page
      .locator('[role="tab"][data-tab-id]')
      .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-tab-id')))
  ).toEqual(tabsBefore);

  const completedInput = testInfo.outputPath('completed-proteins.fasta');
  writeFileSync(completedInput, '>complete-a Alpha\nMKTIIALSYI\n>complete-b Beta\nMKTIVALSYI\n');
  const completedCall = await cli(
    '--runtime',
    runtimeId,
    'start',
    'msa',
    completedInput,
    '--subject',
    'controlled-completed-protein-set',
    '--submission-key',
    randomUUID()
  );
  expect(completedCall.code, completedCall.stderr).toBe(0);
  const completedOperation = JSON.parse(completedCall.stdout) as { id: string };
  await expect
    .poll(async () => {
      const observed = await cli('--runtime', runtimeId, 'get', completedOperation.id);
      return observed.code === 0 ? JSON.parse(observed.stdout).state : 'unavailable';
    })
    .toBe('succeeded');
  const resultCall = await cli('--runtime', runtimeId, 'result', completedOperation.id);
  expect(resultCall.code, resultCall.stderr).toBe(0);
  expect(JSON.parse(resultCall.stdout)).toMatchObject({
    kind: 'multiple-sequence-alignment',
    result_schema_version: 1,
    status: 'available',
    result: {
      alignment_length: 10,
      num_sequences: 2,
      aligned_sequences: [
        { id: 'complete-a', name: 'Alpha', sequence: 'MKTIIALSYI' },
        { id: 'complete-b', name: 'Beta', sequence: 'MKTIVALSYI' },
      ],
    },
  });
  const completedRow = page.getByTestId(`job-row-${completedOperation.id}`);
  await expect(completedRow).toBeVisible();
  await expect(completedRow).toContainText('Completed');
  await expect(completedRow.getByRole('button', { name: 'Open result', exact: true })).toHaveCount(
    0
  );

  page = await relaunchElectron();
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
      timeout: 45_000,
    })
    .toBe('ready');
  const relaunchedSidebar = page.getByTestId('jobs-sidebar');
  if (!(await relaunchedSidebar.isVisible())) await page.getByTestId('jobs-button').click();
  await expect(relaunchedSidebar).toBeVisible();
  await expect(page.getByTestId(`job-row-${completedOperation.id}`)).toBeVisible();
  await expect(page.getByTestId(`job-row-${completedOperation.id}`)).toContainText('Completed');
});
