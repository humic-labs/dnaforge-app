// @electron-lane linux
import { ELECTRON_MAIN } from './helpers/electron-application-paths';
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ELECTRON_E2E_API_PORT } from './helpers/e2e-api-port';

const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');
const MINIMAL_FINDER_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

interface AgentDetection {
  claudeCode: { cli: string; path: string | null; auth: string; searchedDirs?: string[] };
  codex: { cli: string; path: string | null; auth: string; searchedDirs?: string[] };
}

async function waitForCliBridgeWindow(
  app: ElectronApplication,
  userData: string,
  mainOutput: string[]
): Promise<Page> {
  const page = await app.firstWindow();

  try {
    await page.waitForURL(
      (url) => url.protocol === 'file:' && url.pathname.endsWith('/out/renderer/index.html'),
      { timeout: 30_000 }
    );
    await page.waitForLoadState('domcontentloaded');
    await page.waitForFunction(
      () =>
        typeof (
          window as unknown as {
            electronAPI?: { agentSdk?: { detect?: unknown } };
          }
        ).electronAPI?.agentSdk?.detect === 'function',
      undefined,
      { timeout: 30_000 }
    );
    return page;
  } catch (error) {
    const windows = await Promise.all(
      app.windows().map(async (candidate) => ({
        url: candidate.url(),
        title: await candidate.title().catch(() => '(unavailable)'),
      }))
    );
    let bootLog = '(main-boot.log unavailable)';
    try {
      bootLog = readFileSync(join(userData, 'logs', 'main-boot.log'), 'utf8');
    } catch {}
    throw new Error(
      [
        `CLI bridge did not become ready: ${String(error)}`,
        `windows=${JSON.stringify(windows)}`,
        '--- main-boot.log ---',
        bootLog.trimEnd(),
        '--- main process output ---',
        mainOutput.join('').trimEnd() || '(no captured stdout/stderr)',
      ].join('\n')
    );
  }
}

function writeFakeShBinary(path: string, body: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

function buildStrippedPathHome(): { tempHome: string; codexPath: string; claudePath: string } {
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const tempHome = mkdtempSync(join(TEST_USERDATA_ROOT, 'e2e876-finder-home-'));

  const codexPath = join(tempHome, '.codex', 'bin', 'codex');
  writeFakeShBinary(
    codexPath,
    `case "$*" in
  "login status") printf 'Logged in with ChatGPT\\n'; exit 0 ;;
  "--version") printf 'codex fake-cli 1.0.0\\n'; exit 0 ;;
  *) printf 'unknown codex command: %s\\n' "$*"; exit 0 ;;
esac`
  );

  const claudePath = join(tempHome, '.local', 'bin', 'claude');
  writeFakeShBinary(
    claudePath,
    `case "$*" in
  "auth status --json") printf '{"loggedIn":true,"authMethod":"claude.ai"}\\n'; exit 0 ;;
  "--version") printf 'claude fake-cli 1.0.0\\n'; exit 0 ;;
  *) printf 'unknown claude command: %s\\n' "$*"; exit 0 ;;
esac`
  );

  writeFileSync(
    join(tempHome, '.codex', 'auth.json'),
    JSON.stringify({
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: { access_token: 'fake', refresh_token: 'fake', id_token: 'fake', account_id: 'a' },
    })
  );
  mkdirSync(join(tempHome, '.claude'), { recursive: true });
  writeFileSync(join(tempHome, '.claude', '.credentials.json'), '{}');

  return { tempHome, codexPath, claudePath };
}

test.describe('packaged-app CLI detection under a stripped (Finder) PATH', () => {
  test.skip(
    process.platform === 'win32',
    'stripped-PATH reproduction is macOS/Linux only — Windows GUI apps inherit registry PATH'
  );
  test.skip(
    !existsSync(ELECTRON_MAIN),
    'needs the built main bundle — run `cd apps/desktop && npx electron-vite build --mode test` first'
  );

  let app: ElectronApplication | null = null;
  let tempHome: string | null = null;
  let userData: string | null = null;
  let detection: AgentDetection;
  let repairedMainPath = '';
  let gitVersion: { stdout: string; stderr: string; code: number };

  test.beforeAll(async () => {
    const built = buildStrippedPathHome();
    tempHome = built.tempHome;
    userData = join(built.tempHome, 'userData');
    mkdirSync(userData, { recursive: true });
    writeFileSync(join(userData, '.welcome-seen'), new Date().toISOString());

    const {
      DESKTOP_DEV_PORT: _drop,
      ELECTRON_RUN_AS_NODE: _dropRunAsNode,
      ...inherited
    } = process.env;
    const env: NodeJS.ProcessEnv = {
      ...inherited,
      PATH: MINIMAL_FINDER_PATH,
      HOME: built.tempHome,
      CODEX_HOME: join(built.tempHome, '.codex'),
      USER: 'e2e876-fixture-user',
      LOGNAME: 'e2e876-fixture-user',
      NODE_ENV: 'test',
      WAYPOINT_TEST: '1',
      ELECTRON_DISABLE_GPU: '1',
      DNAFORGE_MCP_SESSION_TOKEN: inherited.DNAFORGE_MCP_SESSION_TOKEN ?? 'e2e-shared-test-token',
    };

    app = await _electron.launch({
      args: [
        ELECTRON_MAIN,
        `--user-data-dir=${userData}`,
        '--e2e',
        ...(process.env.DNAFORGE_E2E_EXTERNAL_SIDECAR === '1'
          ? [`--e2e-owned-sidecar-port=${ELECTRON_E2E_API_PORT}`]
          : []),
        ...(process.env.CI ? ['--no-sandbox'] : []),
      ],
      env,
      timeout: 30000,
    });

    const mainOutput: string[] = [];
    const appendMainOutput = (stream: 'stdout' | 'stderr', chunk: Buffer | string): void => {
      mainOutput.push(`[${stream}] ${String(chunk)}`);
      while (mainOutput.join('').length > 64 * 1024) mainOutput.shift();
    };
    app.process().stdout?.on('data', (chunk: Buffer | string) => appendMainOutput('stdout', chunk));
    app.process().stderr?.on('data', (chunk: Buffer | string) => appendMainOutput('stderr', chunk));

    const page = await waitForCliBridgeWindow(app, userData, mainOutput);

    detection = (await page.evaluate(
      async () =>
        (await (
          window as unknown as { electronAPI: { agentSdk: { detect: () => Promise<unknown> } } }
        ).electronAPI.agentSdk.detect()) as AgentDetection
    )) as AgentDetection;

    repairedMainPath = await app.evaluate(() => process.env.PATH ?? '');

    gitVersion = (await page.evaluate(
      async (cwd) =>
        (await (
          window as unknown as {
            electronAPI: {
              shell: {
                execute: (
                  p: string,
                  a: string[],
                  c: string
                ) => Promise<{ stdout: string; stderr: string; code: number }>;
              };
            };
          }
        ).electronAPI.shell.execute('git', ['--version'], cwd)) as typeof gitVersion,
      tempHome as string
    )) as typeof gitVersion;
  });

  test.afterAll(async () => {
    if (app) await app.close().catch(() => undefined);
    if (tempHome) rmSync(tempHome, { recursive: true, force: true });
  });

  test('detects the Codex CLI installed in ~/.codex/bin (off the minimal PATH)', () => {
    expect(detection.codex.cli).toBe('installed');
    expect(detection.codex.path).toBe(join(tempHome as string, '.codex', 'bin', 'codex'));
    expect(detection.codex.auth).toBe('authenticated');
  });

  test('detects the Claude CLI installed in ~/.local/bin (off the minimal PATH)', () => {
    expect(detection.claudeCode.cli).toBe('installed');
    expect(detection.claudeCode.path).toBe(join(tempHome as string, '.local', 'bin', 'claude'));
    expect(detection.claudeCode.auth).toBe('authenticated');
  });

  test('Layer 1: the main-process PATH was repaired in place (launched minimal)', () => {
    expect(repairedMainPath).not.toBe(MINIMAL_FINDER_PATH);
    expect(repairedMainPath.split(':')).toContain(join(tempHome as string, '.codex', 'bin'));
    expect(repairedMainPath.split(':')).toContain(join(tempHome as string, '.local', 'bin'));
    expect(repairedMainPath.startsWith(MINIMAL_FINDER_PATH)).toBe(true);
  });

  test('exposes the searched-dirs diagnostic for the not-found UI', () => {
    expect(detection.codex.searchedDirs?.length ?? 0).toBeGreaterThan(0);
    expect(detection.claudeCode.searchedDirs?.length ?? 0).toBeGreaterThan(0);
  });

  test('runs the BUNDLED git (dugite) under the stripped PATH — not the system git', () => {
    expect(gitVersion.code).toBe(0);
    expect(gitVersion.stdout).toContain('git version');
    expect(gitVersion.stdout).not.toContain('Apple');
  });
});
