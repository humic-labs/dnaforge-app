#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SCRIPT), '../..');
const DESKTOP = join(ROOT, 'apps/desktop');
const CONFIG = join(DESKTOP, 'vite.renderer.config.ts');
const OUT_DIR = join(DESKTOP, 'out/browser-e2e');
const BROWSER_MOCK_SIDECAR = 'https://browser-mock-sidecar.test.invalid';
const BUILD_HEAP = '--max-old-space-size=4096';
const PASSTHROUGH = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'SYSTEMROOT'];

function ciEnvironment(extra) {
  const env = { CI: 'true' };
  for (const key of PASSTHROUGH) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return { ...env, ...extra };
}

function waitForExit(child) {
  return new Promise((resolvePromise, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => resolvePromise(signal ? 1 : (code ?? 1)));
  });
}

function runSelf(mode, args, env) {
  return spawn(process.execPath, [SCRIPT, mode, ...args], {
    cwd: DESKTOP,
    env: ciEnvironment(env),
    stdio: 'inherit',
  });
}

async function build() {
  const startedAt = Date.now();
  const code = await waitForExit(
    runSelf('__vite-build', [], {
      NODE_ENV: 'development',
      NODE_OPTIONS: BUILD_HEAP,
      VITE_API_URL: BROWSER_MOCK_SIDECAR,
    })
  );
  if (code !== 0) throw new Error(`Renderer build failed with exit code ${code}`);
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  process.stdout.write(`Built the browser-mode renderer into ${OUT_DIR} in ${seconds} s\n`);
}

function startServer(port) {
  return runSelf('__vite-preview', [String(port)], {});
}

async function serverIsUp(url) {
  try {
    const response = await fetch(url);
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForServer(url, server) {
  let exited = false;
  server.once('exit', () => {
    exited = true;
  });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (exited) throw new Error(`The renderer server exited before serving ${url}`);
    if (await serverIsUp(url)) return;
    await new Promise((wait) => setTimeout(wait, 250));
  }
  throw new Error(`The renderer server did not answer at ${url} within 60 seconds`);
}

function freePort() {
  return new Promise((resolvePromise, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolvePromise(port));
    });
  });
}

async function test(playwrightArgs) {
  await build();
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const server = startServer(port);
  try {
    await waitForServer(url, server);
    const reporterEnv = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          (key.startsWith('PLAYWRIGHT_') && key !== 'PLAYWRIGHT_DESKTOP_URL') ||
          key === 'DNAFORGE_E2E_SUITE'
      )
    );
    const playwright = spawn(
      'npx',
      [
        'playwright',
        'test',
        '--config',
        'e2e/desktop/playwright.config.ts',
        '--project=desktop',
        ...playwrightArgs,
      ],
      {
        cwd: ROOT,
        env: ciEnvironment({ ...reporterEnv, PLAYWRIGHT_DESKTOP_URL: url }),
        stdio: 'inherit',
      }
    );
    return await waitForExit(playwright);
  } finally {
    server.kill('SIGTERM');
  }
}

async function viteBuild() {
  const { build: viteBuildApi } = await import('vite');
  const emptyEnvDir = mkdtempSync(join(tmpdir(), 'browser-e2e-env-'));
  try {
    await viteBuildApi({
      configFile: CONFIG,
      root: DESKTOP,
      mode: 'test',
      envDir: emptyEnvDir,
      logLevel: 'error',
      build: {
        outDir: OUT_DIR,
        emptyOutDir: true,
        target: 'esnext',
        minify: false,
        sourcemap: false,
        reportCompressedSize: false,
      },
    });
  } finally {
    rmSync(emptyEnvDir, { recursive: true, force: true });
  }
}

async function vitePreview(port) {
  const { preview } = await import('vite');
  const server = await preview({
    configFile: CONFIG,
    root: DESKTOP,
    mode: 'test',
    build: { outDir: OUT_DIR },
    preview: { port, strictPort: true },
  });
  server.printUrls();
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case 'build':
      await build();
      return 0;
    case 'serve': {
      const index = args.indexOf('--port');
      const port = Number(index >= 0 ? args[index + 1] : NaN);
      if (!Number.isInteger(port) || port <= 0) throw new Error('serve needs --port <port>');
      const server = startServer(port);
      for (const signal of ['SIGINT', 'SIGTERM']) {
        process.on(signal, () => server.kill(signal));
      }
      return await waitForExit(server);
    }
    case 'test':
      return await test(args);
    case '__vite-build':
      await viteBuild();
      return 0;
    case '__vite-preview':
      await vitePreview(Number(args[0]));
      return null;
    default:
      throw new Error(
        'usage: ci-renderer.mjs build | serve --port <port> | test [playwright args]'
      );
  }
}

main().then(
  (code) => {
    if (code !== null) process.exit(code);
  },
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
);
