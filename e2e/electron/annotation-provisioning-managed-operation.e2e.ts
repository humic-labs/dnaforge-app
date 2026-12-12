// @electron-lane linux
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from './electron-fixtures';

test.use({ sidecarOwnership: 'electron' });

interface RetryResponse {
  capability: string;
  operation_id: string;
  retrying: boolean;
  state: string;
}

const environmentKeys = [
  'PATH',
  'WAYPOINT_DATA_DIR',
  'WAYPOINT_BINARIES_PATH',
  'DNAFORGE_OFFLINE_ANNOTATION',
  'DNAFORGE_E2E_ANNOTATION_DB_ARCHIVE',
  'DNAFORGE_E2E_ANNOTATION_INSTALL_LOG',
  'DNAFORGE_E2E_ANNOTATION_CONTROL_ROOT',
] as const;

let fixtureRoot = '';
let dataRoot = '';
let installLog = '';
let controlRoot = '';
let previousEnvironment: Partial<Record<(typeof environmentKeys)[number], string>> = {};

function releasePath(attempt: number): string {
  return join(controlRoot, `release-${attempt}`);
}

function installAttemptCount(): number {
  if (!existsSync(installLog)) return 0;
  return readFileSync(installLog, 'utf8').split('\n').filter(Boolean).length;
}

function createDatabaseArchive(root: string): string {
  const payload = join(root, 'database-payload');
  const blastDatabases = join(payload, 'BLAST_dbs');
  mkdirSync(blastDatabases, { recursive: true });
  for (const name of [
    'snapgene.nsq',
    'fpbase.dmnd',
    'swissprot.dmnd',
    'Rfam.clanin',
    'Rfam.cm',
    'Rfam.cm.i1f',
    'Rfam.cm.i1i',
    'Rfam.cm.i1m',
    'Rfam.cm.i1p',
  ]) {
    writeFileSync(join(blastDatabases, name), `fixture-${name}\n`);
  }
  const archive = join(root, 'database-bundle.tar.gz');
  execFileSync('tar', ['-czf', archive, '-C', payload, '.']);
  return archive;
}

function createFakeExecutables(root: string): string {
  const fakeBin = join(root, 'fake-bin');
  mkdirSync(fakeBin, { recursive: true });
  for (const name of ['blastn', 'makeblastdb', 'diamond', 'cmscan', 'mafft']) {
    const executable = join(fakeBin, name);
    writeFileSync(executable, '#!/bin/sh\nexit 0\n');
    chmodSync(executable, 0o755);
  }

  const curl = join(fakeBin, 'curl');
  writeFileSync(
    curl,
    `#!/bin/sh
set -eu

destination=''
previous=''
for argument in "$@"; do
  if [ "$previous" = '-o' ]; then
    destination="$argument"
    break
  fi
  previous="$argument"
done

if [ -z "$destination" ]; then
  printf 'controlled curl requires -o\\n' >&2
  exit 64
fi

mkdir -p "$(dirname "$destination")"
case "$(basename "$destination")" in
  BLAST_dbs.tar.gz)
    printf 'database-install\\n' >> "$DNAFORGE_E2E_ANNOTATION_INSTALL_LOG"
    attempt="$(wc -l < "$DNAFORGE_E2E_ANNOTATION_INSTALL_LOG" | tr -d '[:space:]')"
    release="$DNAFORGE_E2E_ANNOTATION_CONTROL_ROOT/release-$attempt"
    while [ ! -f "$release" ]; do
      sleep 0.05
    done
    if [ "$attempt" -eq 1 ]; then
      printf 'controlled first-attempt failure\\n' >&2
      exit 22
    fi
    cp "$DNAFORGE_E2E_ANNOTATION_DB_ARCHIVE" "$destination"
    ;;
  swissprot.csv.gz)
    printf 'fixture-swissprot\\n' > "$destination"
    ;;
  *)
    printf 'unexpected annotation download destination: %s\\n' "$destination" >&2
    exit 64
    ;;
esac
`
  );
  chmodSync(curl, 0o755);
  return fakeBin;
}

async function retryAnnotation(page: Page, apiUrl: string): Promise<RetryResponse> {
  return page.evaluate(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/toolbox/retry/annotation`, { method: 'POST' });
    const body = (await response.json()) as RetryResponse | { detail?: string };
    if (!response.ok) {
      throw new Error(`Annotation retry returned ${response.status}: ${JSON.stringify(body)}`);
    }
    return body as RetryResponse;
  }, apiUrl);
}

test.beforeAll(() => {
  previousEnvironment = Object.fromEntries(
    environmentKeys.flatMap((key) =>
      process.env[key] === undefined ? [] : [[key, process.env[key] as string]]
    )
  );

  const parent = join(homedir(), '.waypoint-test');
  mkdirSync(parent, { recursive: true });
  fixtureRoot = mkdtempSync(join(parent, 'annotation-provisioning-'));
  dataRoot = join(fixtureRoot, 'application-data');
  installLog = join(fixtureRoot, 'physical-installs.log');
  controlRoot = join(fixtureRoot, 'control');
  mkdirSync(join(dataRoot, 'annotation'), { recursive: true });
  mkdirSync(controlRoot, { recursive: true });

  const archive = createDatabaseArchive(fixtureRoot);
  const fakeBin = createFakeExecutables(fixtureRoot);
  writeFileSync(
    join(dataRoot, 'annotation', '.rfam.validation-failed.json'),
    JSON.stringify({
      failed_version: '15.1',
      validation_revision: 'windows-native-press-v1',
    })
  );

  process.env.WAYPOINT_DATA_DIR = dataRoot;
  process.env.WAYPOINT_BINARIES_PATH = fakeBin;
  delete process.env.DNAFORGE_OFFLINE_ANNOTATION;
  process.env.DNAFORGE_E2E_ANNOTATION_DB_ARCHIVE = archive;
  process.env.DNAFORGE_E2E_ANNOTATION_INSTALL_LOG = installLog;
  process.env.DNAFORGE_E2E_ANNOTATION_CONTROL_ROOT = controlRoot;
  process.env.PATH = `${fakeBin}${delimiter}${process.env.PATH ?? ''}`;
});

test.afterAll(() => {
  if (controlRoot) {
    mkdirSync(controlRoot, { recursive: true });
    writeFileSync(releasePath(1), 'cleanup\n');
    writeFileSync(releasePath(2), 'cleanup\n');
  }
  for (const key of environmentKeys) {
    const previous = previousEnvironment[key];
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
  if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
});

test('annotation setup has one retained operation and one physical writer per attempt', async ({
  page,
}) => {
  test.setTimeout(120_000);
  try {
    await expect
      .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
        timeout: 45_000,
      })
      .toBe('ready');
    const apiUrl = await page.evaluate(() => window.electronAPI.config.getApiUrl());

    await expect.poll(installAttemptCount, { timeout: 30_000 }).toBe(1);
    const [firstJoin, secondJoin] = await Promise.all([
      retryAnnotation(page, apiUrl),
      retryAnnotation(page, apiUrl),
    ]);
    expect(firstJoin).toMatchObject({ capability: 'annotation', retrying: true });
    expect(secondJoin.operation_id).toBe(firstJoin.operation_id);
    expect(['queued', 'running']).toContain(firstJoin.state);
    expect(['queued', 'running']).toContain(secondJoin.state);
    expect(installAttemptCount()).toBe(1);

    await page.getByTestId('jobs-button').click();
    const firstRow = page.getByTestId(`job-row-${firstJoin.operation_id}`);
    await expect(firstRow).toBeVisible({ timeout: 30_000 });
    await expect(firstRow).toContainText('Set up annotation');
    await expect(firstRow).toContainText(/Waiting|Running/);

    await page.getByTestId('jobs-button').click();
    await expect(page.getByTestId('jobs-sidebar')).toBeHidden();
    await page.getByTestId('jobs-button').click();
    await expect(firstRow).toBeVisible();
    await expect(firstRow).toContainText(/Waiting|Running/);
    expect(installAttemptCount()).toBe(1);

    writeFileSync(releasePath(1), 'fail\n');
    await expect(firstRow).toContainText('Failed', { timeout: 30_000 });

    const [firstRetry, secondRetry] = await Promise.all([
      retryAnnotation(page, apiUrl),
      retryAnnotation(page, apiUrl),
    ]);
    expect(firstRetry.operation_id).not.toBe(firstJoin.operation_id);
    expect(secondRetry.operation_id).toBe(firstRetry.operation_id);
    expect(['queued', 'running']).toContain(firstRetry.state);
    expect(['queued', 'running']).toContain(secondRetry.state);

    await expect.poll(installAttemptCount, { timeout: 30_000 }).toBe(2);
    const retryRow = page.getByTestId(`job-row-${firstRetry.operation_id}`);
    await expect(retryRow).toBeVisible({ timeout: 30_000 });
    await expect(retryRow).toContainText('Set up annotation');
    await expect(retryRow).toContainText(/Waiting|Running/);

    writeFileSync(releasePath(2), 'succeed\n');
    await expect(retryRow).toContainText('Completed', { timeout: 30_000 });
    await expect(firstRow).toContainText('Failed');
    expect(installAttemptCount()).toBe(2);

    const annotationDir = join(dataRoot, 'annotation');
    for (const relative of [
      'BLAST_dbs/snapgene.nsq',
      'BLAST_dbs/fpbase.dmnd',
      'BLAST_dbs/swissprot.dmnd',
      'BLAST_dbs/Rfam.cm',
      'swissprot.csv.gz',
      'version.json',
    ]) {
      expect(existsSync(join(annotationDir, relative)), relative).toBe(true);
    }
    expect(
      readdirSync(annotationDir).filter(
        (name) =>
          name.startsWith('.annotation-db-transaction-') ||
          name.startsWith('.annotation-db-committed-')
      )
    ).toEqual([]);

    await test.info().attach('annotation-provisioning-operation-proof.json', {
      body: Buffer.from(
        JSON.stringify(
          {
            schema: 'dnaforge.annotation-provisioning-operation-proof.v1',
            failedOperationId: firstJoin.operation_id,
            completedOperationId: firstRetry.operation_id,
            physicalInstallAttempts: installAttemptCount(),
            installedFiles: readdirSync(join(annotationDir, 'BLAST_dbs')).sort(),
            retainedFailureVisible: true,
            sidebarReopenPreservedOperation: true,
          },
          null,
          2
        )
      ),
      contentType: 'application/json',
    });
  } finally {
    mkdirSync(controlRoot, { recursive: true });
    writeFileSync(releasePath(1), 'cleanup\n');
    writeFileSync(releasePath(2), 'cleanup\n');
  }
});
