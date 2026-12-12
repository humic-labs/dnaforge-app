import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildNativeFixture,
  put,
  sha,
  writeNativeFixtureSources,
} from './native-renderer-build-fixture.mjs';

export { sha };

const appSource = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const project = resolve(appSource, '../..');

async function fixture(repoRoot, appDir, ports) {
  writeNativeFixtureSources(repoRoot, appDir);
  put(
    appDir,
    '.env.local',
    `DESKTOP_DEV_PORT=${ports.renderer}\nDESKTOP_DEBUG_PORT=${ports.debug}\nDESKTOP_HMR_PORT=${ports.hmr}\nAPI_PORT=${ports.api}\nVITE_API_URL=http://127.0.0.1:${ports.api}\n`
  );
  for (const name of ['electron', 'electron-vite', 'vite'])
    symlinkSync(join(project, 'node_modules', name), join(appDir, 'node_modules', name), 'dir');

  for (const file of [
    'dev-single-instance-guard.cjs',
    'lib/renderer-debugger.cjs',
    'dev-launch-profile.cjs',
    'background-electron-launch.cjs',
    'background-window-policy.cjs',
    'dev-app-runtime.cjs',
    'dev-renderer-server.cjs',
  ]) {
    const original = join(appSource, 'scripts', file);
    if (existsSync(original)) put(appDir, `scripts/${file}`, readFileSync(original, 'utf8'));
  }
  const profile = 'src/main/automation-profile.cjs';
  put(appDir, profile, readFileSync(join(appSource, profile), 'utf8'));
  put(
    repoRoot,
    'scripts/check-worktree-port-identity.mjs',
    readFileSync(join(project, 'scripts/check-worktree-port-identity.mjs'), 'utf8')
  );
  put(
    appDir,
    'src/renderer/index.html',
    '<!doctype html><meta name="dnaforge-dev-target" content="unmanaged"><div id="root">Replacement renderer fixture</div><script type="module" src="/App.js"></script>'
  );
  const env = {
    NODE_ENV: 'development',
    DESKTOP_DEV_PORT: String(ports.renderer),
    DESKTOP_DEBUG_PORT: String(ports.debug),
    DESKTOP_HMR_PORT: String(ports.hmr),
    API_PORT: String(ports.api),
    VITE_API_URL: `http://127.0.0.1:${ports.api}`,
    DNAFORGE_DEV_TARGET: 'unmanaged',
    VITE_DNAFORGE_DEV_TARGET: 'unmanaged',
    WAYPOINT_TEST: '1',
  };
  return buildNativeFixture(repoRoot, appDir, env);
}

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}
export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function until(read, message) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const value = read();
    if (value) return value;
    await delay(20);
  }
  assert.fail(message);
}
export async function startRendererRecovery(t, mode, { publicHealth = false } = {}) {
  const ports = {};
  for (const role of ['renderer', 'debug', 'hmr', 'api', 'unrelated'])
    ports[role] = await freePort();
  const children = [];
  let output = '';
  t.signal.throwIfAborted();
  const repoRoot = realpathSync(mkdtempSync(join(tmpdir(), 'dna4154-renderer-native-')));
  const appDir = join(repoRoot, 'apps/desktop');
  const prepared = fixture(repoRoot, appDir, ports);
  t.after(async () => {
    await prepared.catch(() => {});
    for (const child of children) if (alive(child.pid)) child.kill('SIGTERM');
    await Promise.all(
      children.map((child) =>
        child.exitCode !== null || child.signalCode !== null
          ? null
          : Promise.race([once(child, 'exit'), delay(500)])
      )
    );
    for (const port of [ports.renderer, ports.hmr]) {
      let pids = [];
      try {
        pids = execFileSync('lsof', ['-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' })
          .trim()
          .split('\n')
          .filter(Boolean)
          .map(Number);
      } catch {}
      for (const pid of pids) {
        const cwd = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
          encoding: 'utf8',
        })
          .split('\n')
          .find((line) => line.startsWith('n'))
          ?.slice(1);
        assert.equal(cwd, appDir, 'Refusing to stop an unowned recovery fixture listener');
        try {
          process.kill(pid, 'SIGTERM');
        } catch {}
      }
    }
    for (const child of children) if (alive(child.pid)) child.kill('SIGKILL');
    await Promise.all(
      children.map((child) =>
        child.exitCode !== null || child.signalCode !== null
          ? null
          : Promise.race([once(child, 'exit'), delay(500)])
      )
    );
    rmSync(repoRoot, { recursive: true, force: true });
  });
  const f = await prepared;
  t.signal.throwIfAborted();
  const root = join(f.appDir, '.cache/recovery');
  mkdirSync(root, { recursive: true });
  const script = join(root, 'process.cjs');
  symlinkSync(fileURLToPath(new URL('./fixtures/renderer-recovery-process.cjs', import.meta.url)), script);
  const configPath = put(root, 'config.json', {});
  const config = {
    mode,
    publicHealth,
    ports,
    appDir: f.appDir,
    repoRoot: f.repoRoot,
    rendererFile: join(f.appDir, 'src/renderer/App.js'),
    compiledSourceCommit: f.compiledSourceCommit,
    nativeFingerprint: f.nativeFingerprint,
    initialRendererFingerprint: sha(readFileSync(join(f.appDir, 'src/renderer/App.js'))),
    sidecarFingerprint: f.sidecarFingerprint,
    requestsFile: join(root, 'requests.jsonl'),
    reloadFile: join(root, 'reload.json'),
    records: Object.fromEntries(
      ['main', 'api', 'unrelated'].map((role) => [role, join(root, `${role}.json`)])
    ),
  };
  writeFileSync(configPath, JSON.stringify(config));
  for (const role of ['api', 'unrelated', 'main']) {
    t.signal.throwIfAborted();
    const cwd =
      role === 'unrelated'
        ? put(f.repoRoot, 'unrelated/.keep', '').replace('/.keep', '')
        : f.appDir;
    const child = spawn(process.execPath, [script, role, configPath], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    child.stderr.on('data', (bytes) => {
      output += bytes;
    });
    await until(
      () =>
        existsSync(config.records[role]) && JSON.parse(readFileSync(config.records[role], 'utf8')),
      `Fixture ${role} did not start: ${output}`
    );
    if (role === 'api') {
      config.apiPid = child.pid;
      writeFileSync(configPath, JSON.stringify(config));
    }
  }
  const [api, unrelated, native] = children;
  async function recover() {
    t.signal.throwIfAborted();
    put(f.appDir, 'src/renderer/App.js', "export const title = 'renderer two';\n");
    f.commit('renderer-only edit while native process runs');
    const expectedCommit = execFileSync('/usr/bin/git', ['-C', f.repoRoot, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).trim();
    const env = { ...process.env };
    for (const key of Object.keys(env))
      if (
        /^(DNAFORGE_|VITE_|WAYPOINT_|POSTHOG_|SENTRY_|TELEMETRY_|DESKTOP_|API_PORT$|NODE_ENV$|DEV_PORT$|WEB_DEV_PORT$)/.test(
          key
        )
      )
        delete env[key];
    Object.assign(env, f.env, { DNAFORGE_DEV_STARTUP_TIMEOUT_MS: '6000' });
    const launcher = spawn(
      process.execPath,
      [join(f.appDir, 'scripts/dev-single-instance-guard.cjs')],
      { cwd: f.appDir, env, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    children.push(launcher);
    launcher.stdout.on('data', (bytes) => {
      output += bytes;
    });
    launcher.stderr.on('data', (bytes) => {
      output += bytes;
    });
    const done = await Promise.race([
      once(launcher, 'exit').then(([code, signal]) => ({ code, signal })),
      delay(10000, undefined, { ref: false }).then(() => ({ timeout: true })),
    ]);
    return { expectedCommit, done, output };
  }
  return { appDir: f.appDir, config, ports, api, unrelated, native, recover };
}
