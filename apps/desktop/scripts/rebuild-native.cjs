#!/usr/bin/env node

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describeNativeBinary } = require('./lib/native-binary.cjs');
const { strictRuntimeAbiError } = require('./native-abi-verification-policy.cjs');
const { prepareTerminalNative } = require('./prepare-terminal-native.cjs');

function hardwareArch() {
  if (process.platform === 'win32') return process.arch;
  if (process.platform === 'darwin') {
    const probe = spawnSync('sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8' });
    if (probe.stdout?.trim() === '1') return 'arm64';
  }
  const machine = os.machine();
  return { x86_64: 'x64', aarch64: 'arm64' }[machine] || machine;
}

function sqliteBinary(directory, arch) {
  const musl =
    process.platform === 'linux' && !process.report.getReport().header.glibcVersionRuntime;
  const platform = musl ? 'linuxmusl' : process.platform;
  const candidates = [
    path.join(directory, 'prebuilds', `${platform}-${arch}.node`),
    path.join(directory, 'build', 'Debug', 'better_sqlite3.node'),
    path.join(directory, 'build', 'Release', 'better_sqlite3.node'),
  ];
  const binary = candidates.find((candidate) => fs.existsSync(candidate));
  if (!binary)
    throw new Error(
      `SQLite binding missing for ${platform}-${arch}. Reinstall the locked dependencies.`
    );
  return binary;
}

function verifySqlite(arch) {
  const directory = path.dirname(require.resolve('better-sqlite3/package.json'));
  const strict = process.env.REQUIRE_ELECTRON_ABI_VERIFY === '1';
  let electron;
  try {
    electron = require('electron');
  } catch {}
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const runtime =
    electron && spawnSync(electron, ['-p', 'process.arch'], { encoding: 'utf8', env });
  const canRuntimeVerify = runtime?.status === 0 && runtime.stdout.trim() === arch;
  let verdict;
  if (canRuntimeVerify) {
    const sql =
      `try { const db = new (require(${JSON.stringify(directory)}))(':memory:');` +
      `if (db.prepare('SELECT 1 AS ok').get().ok !== 1) throw new Error('SQLite query failed');` +
      `db.close(); } catch (error) { console.error(error); process.exitCode = 3; }`;
    const probe = spawnSync(electron, ['-e', sql], { encoding: 'utf8', env });
    if (probe.status === 0) {
      console.log('[rebuild-native] SQLite loaded and executed a query under Electron');
      return;
    }
    if (probe.status === 3) {
      throw new Error(
        `SQLite failed under Electron: ${probe.error?.message || probe.stderr || probe.signal || probe.status}`
      );
    }
    verdict = 'inconclusive';
    console.warn('[rebuild-native] Could not complete the Electron runtime probe');
  }

  const unavailable = strictRuntimeAbiError({ strict, canRuntimeVerify, verdict });
  if (unavailable) throw new Error(unavailable);
  const binary = sqliteBinary(directory, arch);
  console.log(
    `[rebuild-native] ${binary}: ${describeNativeBinary(binary, { platform: process.platform, arch })}`
  );
}

if (process.env.CI && !process.env.EXPLICIT_REBUILD) {
  console.log('[rebuild-native] CI postinstall skipped; the explicit step prepares native modules');
} else {
  const arch = process.env.ARCH || hardwareArch();
  prepareTerminalNative(path.resolve(__dirname, '../../..'), arch);
  verifySqlite(arch);
}
