// @electron-lane linux
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { expect, test } from './electron-fixtures';

const DATA_ROOT = mkdtempSync(join(tmpdir(), 'dnaforge-e2e-data-'));
const RUNTIME_DIR = mkdtempSync(join(tmpdir(), 'dnaforge-e2e-operations-'));
test.use({
  sidecarOwnership: 'electron',
  electronLaunchConfig: {
    env: { DNAFORGE_DATA_ROOT: DATA_ROOT, DNAFORGE_OPERATION_RUNTIME_DIR: RUNTIME_DIR },
  },
});

const ACCESSION = 'NC_000913.3';
const REGION = { start: 4_169_001, end: 4_182_000 } as const;
const NEW_TRACK = 'e2e-demo-terminators';
const NEW_LABEL = 'E2E demo: TERMITe terminators near tufB, registered while the app was open';
const BUNDLED = join(process.cwd(), 'apps/desktop/resources/tracks', ACCESSION);

interface OperationConnection {
  readonly url: string;
  readonly session_token: string;
  readonly operation_token: string;
  readonly scope_id: string;
  readonly pid: number;
}

async function waitForConnection(port: string | number): Promise<OperationConnection> {
  const url = `http://127.0.0.1:${String(port)}`;
  const deadline = Date.now() + 90_000;
  for (;;) {
    const found = readdirSync(RUNTIME_DIR)
      .filter((name) => name.endsWith('.connection.json'))
      .map(
        (name) => JSON.parse(readFileSync(join(RUNTIME_DIR, name), 'utf8')) as OperationConnection
      )
      .find((connection) => connection.url === url);
    if (found) return found;
    if (Date.now() > deadline) {
      throw new Error(`no runtime connection for ${url} appeared in ${RUNTIME_DIR}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

function bundledTerminatorsInRegion(): string {
  const trackDir = join(BUNDLED, 'termite-ecoli-terminators');
  const version = JSON.parse(readFileSync(join(trackDir, 'current.json'), 'utf8'))
    .version as string;
  const lines = readFileSync(
    join(trackDir, version, 'termite-ecoli-terminators.gff3'),
    'utf8'
  ).split('\n');
  const rows = lines.filter((line) => {
    if (line.startsWith('#') || line.length === 0) return false;
    const [, , , start, end] = line.split('\t');
    return Number(start) >= REGION.start && Number(end) <= REGION.end;
  });
  return `${lines[0]}\n${lines[1]}\n${rows.join('\n')}\n`;
}

async function operationRequest(
  connection: OperationConnection,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown
): Promise<Record<string, unknown>> {
  const response = await fetch(`${connection.url}${path}`, {
    method,
    headers: {
      'X-DNAForge-Session': connection.session_token,
      'X-DNAForge-Operation-Authority': connection.operation_token,
      'X-DNAForge-Operation-Channel': 'managed_cli',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await response.json()) as Record<string, unknown>;
  if (!response.ok)
    throw new Error(`${method} ${path} → ${response.status}: ${JSON.stringify(json)}`);
  return json;
}

test.describe('track store', () => {
  test('track-store: seeds bundled tracks, then a track registered while the app is open draws without a restart', async ({
    page,
    sidecarRuntime,
  }) => {
    test.setTimeout(240_000);

    await page.evaluate(async () => {
      const app = window as unknown as {
        __scenarios: { applyDevScenarioPreset: (presetId: string) => Promise<void> };
      };
      await app.__scenarios.applyDevScenarioPreset('mg1655-annotation-catalog');
    });
    const toggle = page.locator('[data-testid="annotation-tracks-toggle"]');
    await expect(toggle).toBeVisible({ timeout: 60_000 });
    await toggle.click();
    const panel = page.locator('[data-testid="annotation-tracks-panel"]');
    await expect(panel).toBeVisible();

    const seeded = readdirSync(join(DATA_ROOT, 'tracks', ACCESSION)).sort();
    expect(seeded).toContain('termite-ecoli-terminators');
    expect(seeded).toContain('yan2018-unit-gene-lists-merged');
    const statuses = panel.locator('[data-testid="annotation-track-status"]');
    await expect
      .poll(
        async () =>
          (await statuses.allInnerTexts()).filter((text) => /\d loaded/.test(text)).length,
        {
          timeout: 90_000,
        }
      )
      .toBeGreaterThanOrEqual(3);
    const terminatorsSource = panel.getByLabel('Terminators source');
    await expect(terminatorsSource).toBeVisible();
    expect(await terminatorsSource.locator('option').allInnerTexts()).not.toContain(NEW_LABEL);

    const gff3 = bundledTerminatorsInRegion();
    const sourceDir = mkdtempSync(join(tmpdir(), 'dnaforge-e2e-track-'));
    const sourcePath = join(sourceDir, 'terminators.gff3');
    writeFileSync(sourcePath, gff3);
    const rowCount = gff3.split('\n').filter((line) => line && !line.startsWith('#')).length;
    expect(rowCount).toBeGreaterThan(0);

    const connection = await waitForConnection(sidecarRuntime.apiPort);
    const submitted = await operationRequest(connection, 'POST', '/operations/track-registration', {
      submission_key: `e2e-${Date.now()}`,
      subject: { scope_id: connection.scope_id },
      input: {
        path: sourcePath,
        accession: ACCESSION,
        lengthBp: 4_641_652,
        aliases: ['U00096.3'],
        name: NEW_TRACK,
        kinds: ['terminator'],
        label: NEW_LABEL,
        evidence: 'measured',
        licenseAttribution:
          'Subset of TERMITe intrinsic terminators (Kosiński et al. 2025, CC BY 4.0), registered by the E2E-2869 Electron spec.',
        licenseSpdx: 'CC-BY-4.0',
        producedBy: 'e2e/electron/track-store-register.e2e.ts',
      },
    });
    const operationId = submitted.id as string;
    await expect
      .poll(
        async () => (await operationRequest(connection, 'GET', `/operations/${operationId}`)).state,
        { timeout: 60_000 }
      )
      .toBe('succeeded');
    const envelope = await operationRequest(connection, 'GET', `/operations/${operationId}/result`);
    const result = envelope.result as { version: string; path: string; rows: number };
    expect(result.rows).toBe(rowCount);

    await expect
      .poll(async () => terminatorsSource.locator('option').allInnerTexts(), { timeout: 60_000 })
      .toContain(NEW_LABEL);
    await terminatorsSource.selectOption(NEW_TRACK);
    const terminatorsRow = panel
      .locator('[data-testid="annotation-track-row"]')
      .filter({ has: page.getByLabel('Terminators source') });
    await expect
      .poll(
        async () =>
          await terminatorsRow.locator('[data-testid="annotation-track-status"]').innerText(),
        { timeout: 60_000 }
      )
      .toMatch(new RegExp(`^${rowCount} (of ${rowCount} )?loaded`));

    const versionDir = join(DATA_ROOT, 'tracks', ACCESSION, NEW_TRACK, result.version);
    expect(result.path).toBe(join(versionDir, `${NEW_TRACK}.gff3`));
    expect(readFileSync(result.path, 'utf8')).toBe(gff3);
    const meta = JSON.parse(readFileSync(join(versionDir, 'meta.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(meta).toMatchObject({
      schema: 'dnaforge.track-meta.v1',
      track: NEW_TRACK,
      version: result.version,
      kinds: ['terminator'],
      label: NEW_LABEL,
      evidence: 'measured',
      residency: { kind: 'managed' },
    });
    const current = JSON.parse(
      readFileSync(join(DATA_ROOT, 'tracks', ACCESSION, NEW_TRACK, 'current.json'), 'utf8')
    ) as { version: string };
    expect(current.version).toBe(result.version);
  });
});
