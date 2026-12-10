import { test, expect } from './evidence-fixtures';
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';

const REPO_ROOT = (() => {
  let dir = __dirname;
  while (dir !== path.dirname(dir)) {
    if (
      fs.existsSync(path.join(dir, 'package.json')) &&
      fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))
    ) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  throw new Error('repo root not found');
})();

const FIXTURE = path.join(REPO_ROOT, 'test-fixtures/genomes/synthetic-mini-indexed/source.gbff');
const SIDECAR_SESSION_TOKEN = randomBytes(32).toString('base64url');
const AUTH_HEADERS = { 'X-DNAForge-Session': SIDECAR_SESSION_TOKEN };

function detectSidecarPort(): number {
  const override = Number(process.env.E2E125_SIDECAR_PORT ?? '');
  if (Number.isInteger(override) && override > 0) return override;
  const envPath = path.join(REPO_ROOT, '.env.local');
  if (fs.existsSync(envPath)) {
    const m = fs.readFileSync(envPath, 'utf-8').match(/^API_PORT=(\d+)/m);
    if (m) return Number(m[1]) + 2000;
  }
  return 10127;
}

async function waitForSidecar(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`sidecar at ${url} did not become ready within ${timeoutMs}ms`);
}

async function assertOwnSidecar(url: string, token: string): Promise<void> {
  const response = await fetch(`${url}/services/`, {
    headers: { 'X-DNAForge-Session': token },
  });
  if (!response.ok) {
    throw new Error(
      `The sidecar at ${url} is not the one this spec started — it rejected ` +
        `the freshly generated launch session. Something else already owns that port ` +
        `(most likely a running dev app). Set E2E125_SIDECAR_PORT to a free port.`
    );
  }
}

let sidecarProc: ChildProcess | undefined;
let sidecarUrl = '';
let workspace = '';

test.beforeAll(async () => {
  const port = detectSidecarPort();
  sidecarUrl = `http://127.0.0.1:${port}`;
  sidecarProc = spawn(
    'uv',
    ['run', 'uvicorn', 'src.main:app', '--port', String(port), '--host', '127.0.0.1'],
    {
      cwd: path.join(REPO_ROOT, 'apps/api'),
      stdio: 'pipe',
      env: { ...process.env, DNAFORGE_MCP_SESSION_TOKEN: SIDECAR_SESSION_TOKEN },
    }
  );
  await waitForSidecar(sidecarUrl);
  await assertOwnSidecar(sidecarUrl, SIDECAR_SESSION_TOKEN);
});

test.afterAll(async () => {
  if (sidecarProc && sidecarProc.exitCode === null) {
    sidecarProc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 200));
    if (sidecarProc.exitCode === null) sidecarProc.kill('SIGKILL');
  }
});

test.beforeEach(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-125-evidence-'));
  fs.copyFileSync(FIXTURE, path.join(workspace, 'source.gbff'));
});

test.afterEach(() => {
  if (workspace && fs.existsSync(workspace)) {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('@evidence happy path returns indexed files for synthetic 50 kb GenBank', async () => {
  const body = {
    input: path.join(workspace, 'source.gbff'),
    outputDir: path.join(workspace, 'derived'),
    name: 'chrI',
    workspaceRoot: workspace,
  };
  const res = await fetch(`${sidecarUrl}/genome/index`, {
    method: 'POST',
    headers: { ...AUTH_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(200);
  const data = await res.json();

  expect(data).toHaveProperty('fastaPath');
  expect(data).toHaveProperty('faiPath');
  expect(data).toHaveProperty('gffPath');
  expect(data).toHaveProperty('tbiPath');
  expect(data).toHaveProperty('metadata');
  expect(data.metadata).toMatchObject({
    length: 50000,
    circular: false,
  });
  expect(data.metadata.featureCount).toBeGreaterThanOrEqual(10);

  for (const key of ['fastaPath', 'faiPath', 'gffPath', 'tbiPath'] as const) {
    expect(fs.existsSync(data[key]), `${key} must exist at ${data[key]}`).toBe(true);
    const stat = fs.statSync(data[key]);
    expect(stat.size, `${key} must be non-empty`).toBeGreaterThan(0);
  }

  const fai = fs.readFileSync(data.faiPath, 'utf-8');
  const firstLine = fai.split('\n')[0];
  expect(firstLine.startsWith('chrI\t')).toBe(true);
  expect(firstLine.split('\t')[1]).toBe('50000');
});

test('@evidence input outside workspace returns 422 (containment before existence)', async () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-125-outside-'));
  fs.copyFileSync(FIXTURE, path.join(outside, 'leaked.gbff'));
  try {
    const res = await fetch(`${sidecarUrl}/genome/index`, {
      method: 'POST',
      headers: { ...AUTH_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: path.join(outside, 'leaked.gbff'),
        outputDir: path.join(workspace, 'derived'),
        name: 'chrI',
        workspaceRoot: workspace,
      }),
    });
    expect(res.status).toBe(422);
    const detail = (await res.json()).detail as string;
    expect(detail).toContain('outside workspace');
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('@evidence unsupported extension returns 400', async () => {
  const bad = path.join(workspace, 'junk.txt');
  fs.writeFileSync(bad, 'not a sequence file\n');
  const res = await fetch(`${sidecarUrl}/genome/index`, {
    method: 'POST',
    headers: { ...AUTH_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      input: bad,
      outputDir: path.join(workspace, 'derived'),
      name: 'chrI',
      workspaceRoot: workspace,
    }),
  });
  expect(res.status).toBe(400);
});

test('@evidence missing input inside workspace returns 404', async () => {
  const res = await fetch(`${sidecarUrl}/genome/index`, {
    method: 'POST',
    headers: { ...AUTH_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      input: path.join(workspace, 'no-such-file.gbff'),
      outputDir: path.join(workspace, 'derived'),
      name: 'chrI',
      workspaceRoot: workspace,
    }),
  });
  expect(res.status).toBe(404);
});

test('@evidence repeated calls are idempotent end-to-end', async () => {
  const body = {
    input: path.join(workspace, 'source.gbff'),
    outputDir: path.join(workspace, 'derived'),
    name: 'chrI',
    workspaceRoot: workspace,
  };
  const r1 = await fetch(`${sidecarUrl}/genome/index`, {
    method: 'POST',
    headers: { ...AUTH_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(r1.status).toBe(200);
  const meta1 = (await r1.json()).metadata;

  const r2 = await fetch(`${sidecarUrl}/genome/index`, {
    method: 'POST',
    headers: { ...AUTH_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(r2.status).toBe(200);
  const meta2 = (await r2.json()).metadata;

  expect(meta2).toEqual(meta1);
});
