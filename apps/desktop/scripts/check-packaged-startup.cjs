#!/usr/bin/env node
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isAbiError } = require('./native-abi-patterns.cjs');

const STARTUP_TIMEOUT_MS = Number(process.env.PACKAGED_STARTUP_TIMEOUT_MS) || 300_000;
const QUIT_TIMEOUT_MS = 60_000;
const SIDECAR_READY = '[Sidecar] Health check passed';
const RENDERER_READY = 'renderer_shell_ready load=';
const FATAL = [
  /ERR_MODULE_NOT_FOUND|Cannot find (package|module)/u,
  /A JavaScript error occurred/u,
  /\[DB\] FATAL|Database failed to initialize/u,
  /\[main\] Startup error/u,
  /\[Sidecar\] (Binary not found|Process terminated: code=1)/u,
  /Traceback \(most recent call last\)/u,
];
const MAC_QUIT = `ObjC.import('AppKit');
function run(argv) {
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(argv[0]));
  if (!app || app.isNil() || !app.terminate) throw new Error('macOS refused to quit ' + argv[0]);
}`;

function packagedApp(installed) {
  const dist = path.join(__dirname, '..', 'dist-electron');
  if (process.platform === 'win32') {
    const root = path.resolve(installed ?? path.join(dist, 'win-unpacked'));
    return { root, executable: path.join(root, 'DNAForge.exe') };
  }
  const probe = spawnSync('sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8' });
  const root = path.resolve(
    installed ?? path.join(dist, probe.stdout?.trim() === '1' ? 'mac-arm64' : 'mac', 'DNAForge.app')
  );
  return { root, executable: path.join(root, 'Contents', 'MacOS', 'DNAForge') };
}

function survivors(root) {
  if (process.platform === 'win32') {
    const query =
      'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and ' +
      `$_.ExecutablePath.StartsWith('${root.replace(/'/gu, "''")}', 'OrdinalIgnoreCase') } | ` +
      'ForEach-Object { "$($_.ProcessId) $($_.ExecutablePath)" }';
    return lines(spawnSync('powershell', ['-NoProfile', '-Command', query], { encoding: 'utf8' }));
  }
  const ps = spawnSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' });
  return lines(ps).filter((line) => line.replace(/^\d+\s+/u, '').startsWith(`${root}/`));
}

function lines(result) {
  return String(result.stdout ?? '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

function stop(processes) {
  for (const line of processes) {
    const pid = Number.parseInt(line, 10);
    if (process.platform === 'win32') spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)]);
    else {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {}
    }
  }
}

function requestQuit(pid) {
  const result =
    process.platform === 'win32'
      ? spawnSync('taskkill', ['/PID', String(pid)], { encoding: 'utf8' })
      : spawnSync('osascript', ['-l', 'JavaScript', '-e', MAC_QUIT, '--', String(pid)], {
          encoding: 'utf8',
        });
  if (result.status !== 0) {
    throw new Error(`the quit request failed: ${`${result.stderr}${result.stdout}`.trim()}`);
  }
}

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(argv) {
  const appIndex = argv.indexOf('--app');
  const app = packagedApp(appIndex === -1 ? undefined : argv[appIndex + 1]);
  if (!fs.existsSync(app.executable)) {
    throw new Error(
      `no packaged app at ${app.executable}; run node apps/desktop/scripts/package-unsigned.mjs`
    );
  }
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dnaforge-packaged-startup-'));
  const userData = path.join(scratch, 'profile');
  const workspace = path.join(scratch, 'workspace');
  fs.mkdirSync(workspace);
  const bootLog = path.join(userData, 'logs', 'main-boot.log');
  let output = '';
  let exit = null;
  const child = spawn(
    app.executable,
    [`--workspace=${workspace}`, `--user-data-dir=${userData}`, '--enable-logging'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const exited = new Promise((resolve) =>
    child.on('exit', (code, signal) => resolve((exit = { code, signal })))
  );
  child.on('error', (error) => (exit = { code: null, signal: error.message }));
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => (output += chunk));
  }
  const report = (message) => {
    const tail = `${output}\n--- main-boot.log ---\n${read(bootLog)}`.split('\n').slice(-200);
    return new Error(`${message}\n${tail.join('\n')}`);
  };

  try {
    const startedAt = Date.now();
    for (;;) {
      const fatal = isAbiError(output)
        ? 'a native module was built for the wrong Electron ABI'
        : FATAL.map((pattern) => pattern.exec(output)?.[0]).find(Boolean);
      if (fatal) throw report(`startup failed: ${fatal}`);
      if (exit) throw report(`the app exited during startup (${exit.code ?? exit.signal})`);
      if (output.includes(SIDECAR_READY) && read(bootLog).includes(RENDERER_READY)) break;
      if (Date.now() - startedAt > STARTUP_TIMEOUT_MS) {
        throw report(`the app was not ready after ${STARTUP_TIMEOUT_MS / 1000} s`);
      }
      await sleep(1000);
    }
    const readyAfter = Math.round((Date.now() - startedAt) / 1000);
    requestQuit(child.pid);
    const quit = await Promise.race([exited, sleep(QUIT_TIMEOUT_MS).then(() => null)]);
    if (!quit) throw report(`the app did not quit within ${QUIT_TIMEOUT_MS / 1000} s`);
    if (quit.code !== 0) throw report(`the app quit with ${quit.code ?? quit.signal}`);
    let left = survivors(app.root);
    for (let attempt = 0; left.length > 0 && attempt < 15; attempt += 1) {
      await sleep(1000);
      left = survivors(app.root);
    }
    if (left.length > 0) {
      stop(left);
      throw report(`processes outlived the app:\n${left.join('\n')}`);
    }
    console.log(`[check-packaged-startup] ready after ${readyAfter} s and quit cleanly`);
  } finally {
    if (!exit) stop([String(child.pid)]);
    stop(survivors(app.root));
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 });
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(`[check-packaged-startup] ${error.message}`);
  process.exitCode = 1;
});
