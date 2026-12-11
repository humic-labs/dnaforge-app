#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as bundle } from 'esbuild';
import { tinyNativeWindowsPaths, validateTinyNativeUpdaterReceipt } from '../../../scripts/lib/tiny-native-updater-proof.mjs';
import {
  createThrowawayMacSigningIdentity,
  deleteThrowawayMacSigningIdentity,
} from './lib/tiny-updater-signing.mjs';

function packagedAppPackageJsonPath(unpackedRoot, platform) {
  if (platform === 'darwin') {
    return join(unpackedRoot, 'Contents', 'Resources', 'app', 'package.json');
  }
  if (platform === 'win32') {
    return join(unpackedRoot, 'resources', 'app', 'package.json');
  }
  throw new Error(`tiny native packaging supports darwin and win32, not ${platform}`);
}

function stampTinyNativePackageJson(packageJsonPath, version) {
  const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
  if (typeof pkg.version !== 'string' || pkg.version.length === 0) {
    throw new Error(`packaged app at ${packageJsonPath} is missing version`);
  }
  pkg.version = version;
  writeFileSync(packageJsonPath, `${JSON.stringify(pkg, null, 2)}\n`);
  return pkg;
}

function replacementLoopRemainingMs(loopStartedAtMs, nowMs = Date.now()) {
  const remaining = maxElapsedMs - (nowMs - loopStartedAtMs);
  if (remaining <= 0) {
    throw new Error(`native updater proof exceeded ${maxElapsedMs}ms`);
  }
  return Math.min(remaining, totalRemainingMs(nowMs));
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..', '..', '..');
const fixtureDir = join(repoRoot, 'tools', 'devops', 'fixtures', 'tiny-native-updater');
const fixtureEntry = join(fixtureDir, 'main.cjs');
const electronBuilderCli = join(repoRoot, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js');
const fromVersion = '1.0.0';
const toVersion = '1.0.1';
const maxElapsedMs = Number(process.env.DNAFORGE_TINY_UPDATER_BUDGET_MS || 300_000);
const totalBudgetMs = Number(process.env.DNAFORGE_TINY_UPDATER_TOTAL_BUDGET_MS || 540_000);
const packagingTimeoutMs = Number(process.env.DNAFORGE_TINY_UPDATER_PACKAGE_MS || totalBudgetMs);
const installTimeoutMs = Number(process.env.DNAFORGE_TINY_UPDATER_INSTALL_MS || 180_000);
const proofStartedAtMs = Date.now();
const runId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
const runToken = createHash('sha256').update(runId).digest('hex').slice(0, 10);
const productName = `DNAForgeTinyUpdaterProbe-${runToken}`;
const packageName = `dnaforge-tiny-updater-probe-${runToken}`;
const appId = `com.dnaforge.tiny-updater-probe.${runToken}`;
const runRoot = join(repoRoot, 'test-results', 'tiny-native-updater', runId);
const receiptPath = join(runRoot, 'receipt.json');
const candidateOutput = join(runRoot, 'candidate-output');
const predecessorOutput = join(runRoot, 'predecessor-output');
const appProject = join(runRoot, 'app');
const timingsPath = join(runRoot, 'timings.json');
const phaseTimingsMs = {};
let windowsLegacyInstallSentinel = '';
let windowsPoisonExitCode = null;
let signingKeychain;
let proofError;

if (!Number.isFinite(maxElapsedMs) || maxElapsedMs < 60_000) {
  throw new Error('DNAFORGE_TINY_UPDATER_BUDGET_MS must be at least 60000');
}
if (!Number.isFinite(totalBudgetMs) || totalBudgetMs < maxElapsedMs) {
  throw new Error('DNAFORGE_TINY_UPDATER_TOTAL_BUDGET_MS must cover the replacement budget');
}
if (!Number.isFinite(packagingTimeoutMs) || packagingTimeoutMs < 30_000) {
  throw new Error('DNAFORGE_TINY_UPDATER_PACKAGE_MS must be at least 30000');
}
if (!Number.isFinite(installTimeoutMs) || installTimeoutMs < 30_000) {
  throw new Error('DNAFORGE_TINY_UPDATER_INSTALL_MS must be at least 30000');
}
if (!['darwin', 'win32'].includes(process.platform)) {
  throw new Error(`tiny native updater proof supports macOS and Windows, not ${process.platform}`);
}
if (!['arm64', 'x64'].includes(process.arch)) {
  throw new Error(`tiny native updater proof supports arm64 and x64, not ${process.arch}`);
}

mkdirSync(runRoot, { recursive: true });

function log(message) {
  process.stdout.write(`[tiny-native-updater] ${message}\n`);
}

function totalRemainingMs(nowMs = Date.now()) {
  const remaining = totalBudgetMs - (nowMs - proofStartedAtMs);
  if (remaining <= 0) {
    throw new Error(`tiny native updater proof exceeded ${totalBudgetMs}ms total budget`);
  }
  return remaining;
}

async function measurePhase(name, operation) {
  const startedAtMs = Date.now();
  try {
    return await operation();
  } finally {
    phaseTimingsMs[name] = Date.now() - startedAtMs;
    log(`${name}: ${phaseTimingsMs[name]}ms`);
  }
}

function writeTimings(status, error) {
  writeFileSync(
    timingsPath,
    `${JSON.stringify(
      {
        schema: 'dnaforge.tiny-native-updater-timings.v1',
        runId,
        platform: process.platform,
        arch: process.arch,
        status,
        totalBudgetMs,
        replacementBudgetMs: maxElapsedMs,
        totalElapsedMs: Date.now() - proofStartedAtMs,
        phaseTimingsMs,
        ...(error === undefined ? {} : { error: error instanceof Error ? error.message : String(error) }),
      },
      null,
      2
    )}\n`
  );
}

function run(command, args, options = {}) {
  log(`$ ${basename(command)} ${args.join(' ')}`);
  const { timeout = packagingTimeoutMs, ...spawnOptions } = options;
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    env: process.env,
    encoding: 'utf8',
    ...spawnOptions,
    timeout: Math.min(timeout, totalRemainingMs()),
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${basename(command)} exited ${result.status}`);
  }
}

function prepareMacSigningIdentity() {
  if (process.platform !== 'darwin') return;
  const identity = createThrowawayMacSigningIdentity({
    directory: runRoot,
    name: `DNAForge Tiny Updater Proof ${runToken}`,
  });
  log(`signing both tiny versions with throwaway identity ${identity.sha1}`);
  return identity;
}

function verifyProofSignature(appBundle) {
  if (!signingKeychain) return;
  const result = spawnSync('/usr/bin/codesign', ['-dvv', appBundle], { encoding: 'utf8' });
  const details = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.status !== 0 || !details.includes(`Authority=${signingKeychain.name}\n`)) {
    throw new Error(`${basename(appBundle)} is not signed by the proof identity:\n${details}`);
  }
}

function findOne(root, predicate, label) {
  const queue = [root];
  const matches = [];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!existsSync(current)) continue;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) queue.push(path);
      else if (predicate(path)) matches.push(path);
    }
  }
  if (matches.length !== 1) {
    throw new Error(`expected exactly one ${label} under ${root}; found ${matches.length}`);
  }
  return matches[0];
}

function serveFile(request, response, root) {
  const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
  const filename = decodeURIComponent(requestUrl.pathname).replace(/^\/+/, '');
  const path = resolve(root, filename);
  if (dirname(path) !== resolve(root) || !existsSync(path) || !statSync(path).isFile()) {
    response.writeHead(404).end();
    return;
  }
  const bytes = readFileSync(path);
  const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Number(range[2]) : bytes.length - 1;
    const slice = bytes.subarray(start, end + 1);
    response.writeHead(206, {
      'accept-ranges': 'bytes',
      'content-length': slice.length,
      'content-range': `bytes ${start}-${end}/${bytes.length}`,
    });
    response.end(request.method === 'HEAD' ? undefined : slice);
    return;
  }
  response.writeHead(200, {
    'accept-ranges': 'bytes',
    'content-length': bytes.length,
    'content-type': filename.endsWith('.yml') ? 'text/yaml' : 'application/octet-stream',
  });
  response.end(request.method === 'HEAD' ? undefined : bytes);
}

const server = createServer((request, response) => serveFile(request, response, candidateOutput));
await new Promise((resolveListen, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolveListen);
});
const address = server.address();
if (!address || typeof address === 'string') throw new Error('local feed did not bind a TCP port');
const feedUrl = `http://127.0.0.1:${address.port}`;
const refusedServer = createTcpServer();
await new Promise((resolveListen, reject) => {
  refusedServer.once('error', reject);
  refusedServer.listen(0, '127.0.0.1', resolveListen);
});
const refusedFeedUrl = `http://127.0.0.1:${refusedServer.address().port}`;
await new Promise((resolveClose) => refusedServer.close(resolveClose));

function packageJson(version) {
  return {
    name: packageName,
    productName,
    version,
    private: true,
    main: 'main.cjs',
    description: 'Tiny native auto-update replacement proof',
    author: 'DNAForge',
  };
}

function builderConfig(output) {
  const arch = process.arch;
  return {
    appId,
    afterPack: join(fixtureDir, 'after-pack.cjs'),
    productName,
    electronVersion: '45.1.0',
    ...(process.platform === 'win32'
      ? { asar: false, electronLanguages: ['en-US'] }
      : {}),
    npmRebuild: false,
    nodeGypRebuild: false,
    directories: {
      output,
      ...(process.platform === 'win32'
        ? { buildResources: join(repoRoot, 'apps', 'desktop', 'resources') }
        : {}),
    },
    files: ['main.cjs', 'package.json'],
    extraResources: [{ from: 'app-update.yml', to: 'app-update.yml' }],
    publish: [{ provider: 'generic', url: feedUrl }],
    artifactName: `${productName}-\${version}-\${arch}.\${ext}`,
    mac: {
      category: 'public.app-category.developer-tools',
      target: [{ target: 'zip', arch: [arch] }],
      notarize: false,
      timestamp: 'none',
    },
    win: {
      target: [{ target: 'nsis', arch: ['x64'] }],
      signAndEditExecutable: false,
    },
    nsis: {
      include: 'installer.nsh',
      oneClick: true,
      perMachine: false,
      allowElevation: false,
      runAfterFinish: false,
      deleteAppDataOnUninstall: true,
    },
  };
}

function electronBuilderEnv(version) {
  const buildEnvironment = { ...process.env };
  delete buildEnvironment.CSC_LINK;
  delete buildEnvironment.CSC_KEY_PASSWORD;
  delete buildEnvironment.CSC_NAME;
  delete buildEnvironment.CSC_KEYCHAIN;
  if (signingKeychain) {
    buildEnvironment.CSC_KEYCHAIN = signingKeychain.keychainFile;
    buildEnvironment.CSC_NAME = signingKeychain.name;
  }
  for (const key of [
    'APPLE_ID',
    'APPLE_APP_SPECIFIC_PASSWORD',
    'APPLE_TEAM_ID',
    'APPLE_API_KEY',
    'APPLE_API_KEY_ID',
    'APPLE_API_ISSUER',
    'APPLE_KEYCHAIN',
    'APPLE_KEYCHAIN_PROFILE',
    'WIN_CSC_LINK',
    'WIN_CSC_KEY_PASSWORD',
  ]) {
    delete buildEnvironment[key];
  }
  return {
    ...buildEnvironment,
    CSC_IDENTITY_AUTO_DISCOVERY: process.platform === 'darwin' ? 'true' : 'false',
    DNAFORGE_BUILD_TAG: `v${version}`,
    DNAFORGE_RELEASE_CHANNEL: 'dev',
    DNAFORGE_TELEMETRY_ACTOR: 'ci',
    ...(signingKeychain ? { CSC_FOR_PULL_REQUEST: 'true' } : {}),
  };
}

function runElectronBuilder(args, version, options = {}) {
  run(process.execPath, [electronBuilderCli, ...args], {
    cwd: appProject,
    env: electronBuilderEnv(version),
    timeout: packagingTimeoutMs,
    ...options,
  });
}

async function prepareProject(version, output, { unpackedOnly = false } = {}) {
  mkdirSync(appProject, { recursive: true });
  writeFileSync(join(appProject, 'package.json'), `${JSON.stringify(packageJson(version), null, 2)}\n`);
  writeFileSync(
    join(appProject, 'app-update.yml'),
    `provider: generic\nurl: ${feedUrl}\nupdaterCacheDirName: ${productName}-updater\n`
  );
  await bundle({
    entryPoints: [fixtureEntry],
    outfile: join(appProject, 'main.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
    define: {
      __TINY_RUN_ID__: JSON.stringify(runId),
      __TINY_PLATFORM__: JSON.stringify(process.platform),
      __TINY_ARCH__: JSON.stringify(process.arch),
      __TINY_FROM_VERSION__: JSON.stringify(fromVersion),
      __TINY_TO_VERSION__: JSON.stringify(toVersion),
      __TINY_FEED_URL__: JSON.stringify(feedUrl),
      __TINY_REFUSED_FEED_URL__: JSON.stringify(refusedFeedUrl),
      __TINY_RECEIPT_PATH__: JSON.stringify(receiptPath),
      __TINY_APP_ID__: JSON.stringify(appId),
    },
    logLevel: 'warning',
  });
  const configPath = join(appProject, 'electron-builder.json');
  writeFileSync(configPath, `${JSON.stringify(builderConfig(output), null, 2)}\n`);
  const target = process.platform === 'darwin' ? '--mac' : '--win';
  runElectronBuilder(
    [target, ...(unpackedOnly ? ['--dir'] : []), '--publish', 'never', '--config', configPath],
    version
  );
}

function findUnpackedApp(output) {
  if (process.platform === 'darwin') {
    return findOne(
      output,
      (path) => path.endsWith(`/${productName}.app/Contents/Info.plist`),
      'unpacked app bundle'
    ).replace(/\/Contents\/Info\.plist$/, '');
  }
  const unpacked = join(output, 'win-unpacked');
  if (!existsSync(unpacked)) throw new Error(`expected unpacked Windows app at ${unpacked}`);
  return unpacked;
}

function derivePredecessor() {
  const source = findUnpackedApp(candidateOutput);
  const destination =
    process.platform === 'darwin'
      ? join(predecessorOutput, `${productName}.app`)
      : join(predecessorOutput, 'win-unpacked');
  log(`deriving ${fromVersion} predecessor from the ${toVersion} unpacked app`);
  mkdirSync(predecessorOutput, { recursive: true });
  cpSync(source, destination, { recursive: true });
  stampTinyNativePackageJson(packagedAppPackageJsonPath(destination, process.platform), fromVersion);
  writeFileSync(join(appProject, 'package.json'), `${JSON.stringify(packageJson(fromVersion), null, 2)}\n`);
  if (process.platform === 'darwin') {
    const plist = join(destination, 'Contents', 'Info.plist');
    run('/usr/libexec/PlistBuddy', ['-c', `Set :CFBundleShortVersionString ${fromVersion}`, plist]);
    run('/usr/libexec/PlistBuddy', ['-c', `Set :CFBundleVersion ${fromVersion}`, plist]);
  }
  const configPath = join(appProject, 'electron-builder.json');
  writeFileSync(configPath, `${JSON.stringify(builderConfig(predecessorOutput), null, 2)}\n`);
  runElectronBuilder(
    [
      process.platform === 'darwin' ? '--mac' : '--win',
      '--publish',
      'never',
      '--prepackaged',
      destination,
      '--config',
      configPath,
    ],
    fromVersion
  );
}

const WINDOWS_TRANSIENT_NSIS_EXIT_CODES = new Set([
  -1_073_741_819,
  -1_073_741_502,
]);

function excludeWindowsDefenderPaths(paths) {
  if (process.platform !== 'win32') return;
  const quoted = paths
    .filter(Boolean)
    .map((path) => `'${String(path).replaceAll("'", "''")}'`);
  if (quoted.length === 0) return;
  log(`best-effort Defender exclusion: ${paths.filter(Boolean).join(', ')}`);
  const result = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `foreach ($p in @(${quoted.join(',')})) { try { Add-MpPreference -ExclusionPath $p -ErrorAction Stop } catch {} }`,
    ],
    { cwd: repoRoot, env: process.env, encoding: 'utf8', timeout: 15_000 }
  );
  if (result.error) {
    log(`Defender exclusion skipped (${result.error.code || result.error.message})`);
    return;
  }
  if (result.status !== 0) {
    log(`Defender exclusion skipped (exit ${result.status})`);
  }
}

function installWindowsNsis(installer, executable) {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    log(`NSIS /S install attempt ${attempt}/${maxAttempts}: ${installer}`);
    const result = spawnSync(installer, ['/S'], {
      cwd: predecessorOutput,
      env: process.env,
      encoding: 'utf8',
      timeout: installTimeoutMs,
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (!result.error && result.status === 0 && existsSync(executable)) return;
    const transient = !result.error && WINDOWS_TRANSIENT_NSIS_EXIT_CODES.has(result.status);
    if (!transient || attempt === maxAttempts) {
      if (result.error) throw result.error;
      if (!existsSync(executable)) {
        throw new Error(`NSIS predecessor was not installed at ${executable}`);
      }
      throw new Error(`${basename(installer)} exited ${result.status}`);
    }
    log(`NSIS install hit transient exit ${result.status}; retrying`);
  }
}

function poisonWindowsPredecessorUninstaller(installRoot) {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR;
  if (!systemRoot) throw new Error('Windows legacy-uninstaller proof requires SystemRoot');
  const poisonPath = join(runRoot, 'broken-predecessor-uninstaller.exe');
  copyFileSync(join(systemRoot, 'System32', 'where.exe'), poisonPath);
  const probe = spawnSync(
    poisonPath,
    ['/S', '/KEEP_APP_DATA', '/currentuser', '--updated', `_?=${installRoot}`],
    {
      cwd: runRoot,
      env: process.env,
      encoding: 'utf8',
      timeout: 10_000,
    }
  );
  if (probe.error) throw probe.error;
  if (probe.status === 0 || probe.status === null) {
    throw new Error(`predecessor poison must return a deterministic failure, received ${probe.status}`);
  }
  windowsPoisonExitCode = probe.status;
  const quotePowerShell = (value) => `'${String(value).replaceAll("'", "''")}'`;
  const registryScript = `
$ErrorActionPreference = 'Stop'
$version = ${quotePowerShell(fromVersion)}
$installRoot = ${quotePowerShell(installRoot)}
$poison = ${quotePowerShell(poisonPath)}
$root = 'Registry::HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
$matches = @(
  Get-ChildItem -LiteralPath $root | ForEach-Object {
    $entry = Get-ItemProperty -LiteralPath $_.PSPath
    if ($entry.DisplayVersion -eq $version -and $entry.UninstallString -and
        $entry.UninstallString.ToString().IndexOf($installRoot, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
      $_
    }
  }
)
if ($matches.Count -ne 1) { throw "Expected one predecessor uninstall registration, found $($matches.Count)." }
$replacement = '"' + $poison + '"'
Set-ItemProperty -LiteralPath $matches[0].PSPath -Name UninstallString -Value $replacement
Set-ItemProperty -LiteralPath $matches[0].PSPath -Name QuietUninstallString -Value $replacement
`;
  const registryScriptPath = join(runRoot, 'poison-predecessor-uninstaller.ps1');
  writeFileSync(registryScriptPath, registryScript);
  run('powershell', ['-NoProfile', '-NonInteractive', '-File', registryScriptPath], {
    timeout: 30_000,
  });
  windowsLegacyInstallSentinel = join(installRoot, 'dnaforge-legacy-install-sentinel');
  writeFileSync(
    windowsLegacyInstallSentinel,
    'the candidate must replace this poisoned predecessor installation\n'
  );
  log(`registered deterministic exit-${windowsPoisonExitCode} predecessor poison`);
}

function awaitReceipt(loopStartedAtMs) {
  return new Promise((resolveReceipt, reject) => {
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      watcher.close();
      fn();
    };
    const inspect = () => {
      if (!existsSync(receiptPath)) return;
      try {
        const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
        if (receipt.status === 'success') finish(() => resolveReceipt(receipt));
        if (receipt.status === 'failed') {
          const failure = [...receipt.events].reverse().find((event) => event.type === 'failed');
          finish(() => reject(new Error(failure?.details || 'tiny updater failed')));
        }
      } catch {
      }
    };
    const watcher = watch(runRoot, inspect);
    const timer = setTimeout(
      () => finish(() => reject(new Error(`native updater proof exceeded ${maxElapsedMs}ms`))),
      replacementLoopRemainingMs(loopStartedAtMs)
    );
    inspect();
  });
}

function launchPredecessor() {
  if (process.platform === 'darwin') {
    const appBundle = findOne(
      predecessorOutput,
      (path) => path.endsWith(`/${productName}.app/Contents/Info.plist`),
      'predecessor app bundle'
    ).replace(/\/Contents\/Info\.plist$/, '');
    const executable = join(appBundle, 'Contents', 'MacOS', productName);
    chmodSync(executable, 0o755);
    log(`launching ${executable}`);
    return spawn(executable, [], { detached: false, stdio: 'inherit', env: process.env });
  }

  const installer = findOne(
    predecessorOutput,
    (path) => dirname(path) === resolve(predecessorOutput) && path.endsWith('.exe'),
    'predecessor NSIS installer'
  );
  const { executable, installRoot } = tinyNativeWindowsPaths(
    process.env.LOCALAPPDATA,
    packageName,
    productName
  );
  installWindowsNsis(installer, executable);
  poisonWindowsPredecessorUninstaller(installRoot);
  log(`launching ${executable}`);
  return spawn(executable, [], { detached: false, stdio: 'inherit', env: process.env });
}

async function waitForProcessExit(pid, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  throw new Error(`updated process ${pid} did not exit within ${timeoutMs}ms`);
}

let predecessorProcess;
let completedReceipt;
try {
  signingKeychain = prepareMacSigningIdentity();
  log(
    `run ${runId}; total budget ${totalBudgetMs}ms; replacement budget ${maxElapsedMs}ms; local feed ${feedUrl}`
  );
  await measurePhase('networkProbe', async () => {
    run(process.execPath, [join(repoRoot, 'scripts/updater-network-probe.mjs')]);
  });
  if (process.platform === 'win32') {
    const { getWindowsInstallationDirName } = await import(
      pathToFileURL(join(repoRoot, 'node_modules', 'app-builder-lib', 'out', 'targets', 'targetUtil.js'))
        .href
    );
    const config = builderConfig(predecessorOutput);
    const installerDirectory = getWindowsInstallationDirName(
      { productFilename: productName, sanitizedName: packageName },
      !config.nsis.oneClick || config.nsis.perMachine
    );
    const { installRoot } = tinyNativeWindowsPaths(process.env.LOCALAPPDATA, packageName, productName);
    if (win32.basename(installRoot) !== installerDirectory) {
      throw new Error('NSIS install directory disagrees with actual electron-builder policy; stop before packaging');
    }
    log(`NSIS path preflight passed: ${installRoot}`);
    excludeWindowsDefenderPaths([runRoot, join(process.env.LOCALAPPDATA, 'Programs')]);
  }
  log(`building ${toVersion} candidate (tiny main process; no DNAForge renderer or sidecar)`);
  await measurePhase('candidateBuild', () => prepareProject(toVersion, candidateOutput));
  const candidateManifest = process.platform === 'darwin' ? 'latest-mac.yml' : 'latest.yml';
  if (!existsSync(join(candidateOutput, candidateManifest))) {
    throw new Error(`candidate package did not produce ${candidateManifest}`);
  }

  if (process.platform === 'darwin') {
    log(`building ${fromVersion} predecessor`);
    await measurePhase('predecessorBuild', async () => {
      await prepareProject(fromVersion, predecessorOutput, { unpackedOnly: true });
      const predecessorApp = findUnpackedApp(predecessorOutput);
      run('/usr/bin/codesign', ['--verify', '--deep', '--strict', predecessorApp]);
      verifyProofSignature(predecessorApp);
      verifyProofSignature(findUnpackedApp(candidateOutput));
    });
  } else {
    await measurePhase('predecessorBuild', async () => derivePredecessor());
  }
  const loopStartedAtMs = Date.now();
  await measurePhase('replacement', async () => {
    predecessorProcess = launchPredecessor();
    completedReceipt = await awaitReceipt(loopStartedAtMs);
    if (process.platform === 'win32') {
      if (!windowsLegacyInstallSentinel || existsSync(windowsLegacyInstallSentinel)) {
        throw new Error('candidate did not remove the poisoned predecessor installation tree');
      }
      completedReceipt.windowsLegacyUninstallerRescue = {
        poisonExitCode: windowsPoisonExitCode,
        predecessorTreeRemoved: true,
      };
      writeFileSync(receiptPath, `${JSON.stringify(completedReceipt, null, 2)}\n`);
    }
    validateTinyNativeUpdaterReceipt(completedReceipt, {
      runId,
      platform: process.platform,
      arch: process.arch,
      fromVersion,
      toVersion,
      maxElapsedMs,
    });
    const successorPid = [...completedReceipt.events]
      .reverse()
      .find((event) => event.type === 'completed')?.pid;
    if (!successorPid) throw new Error('completed receipt did not identify the successor process');
    await waitForProcessExit(successorPid);
  });
  totalRemainingMs();
  writeTimings('success');
  log(
    `PASS — native ${fromVersion} -> ${toVersion} replacement and relaunch in ${completedReceipt.elapsedMs}ms`
  );
  log(`receipt: ${receiptPath}`);
} catch (error) {
  proofError = error;
  writeTimings('failed', error);
  if (!existsSync(receiptPath)) {
    writeFileSync(
      receiptPath,
      `${JSON.stringify(
        {
          schema: 'dnaforge.tiny-native-updater-proof.v1',
          runId,
          platform: process.platform,
          arch: process.arch,
          fromVersion,
          toVersion,
          status: 'failed',
          elapsedMs: 0,
          events: [
            {
              type: 'failed',
              details: error instanceof Error ? error.message : String(error),
              at: new Date().toISOString(),
            },
          ],
        },
        null,
        2
      )}\n`
    );
  }
  writeFileSync(join(runRoot, 'updater.log'), `${error instanceof Error ? error.stack || error.message : String(error)}\n`);
  throw error;
} finally {
  server.close();
  if (predecessorProcess && predecessorProcess.exitCode === null) {
    predecessorProcess.kill('SIGTERM');
  }
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const { installRoot } = tinyNativeWindowsPaths(process.env.LOCALAPPDATA, packageName, productName);
    if (existsSync(installRoot)) {
      try {
        const uninstaller = findOne(
          installRoot,
          (path) => basename(path).startsWith('Uninstall ') && path.endsWith('.exe'),
          'NSIS uninstaller'
        );
        run(uninstaller, ['/S'], { cwd: installRoot, timeout: 30_000 });
      } catch (error) {
        process.stderr.write(`[tiny-native-updater] cleanup warning: ${error.message}\n`);
      }
    }
  }

  for (const output of [candidateOutput, predecessorOutput, appProject]) {
    rmSync(output, { recursive: true, force: true });
  }
  const appCacheName = `dnaforge-tiny-updater-probe-${runToken}-updater`;
  const cacheRoot = process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches') : null;
  if (cacheRoot) {
    for (const leftover of [
      join(cacheRoot, appCacheName),
      join(cacheRoot, `${appId}.ShipIt`),
      join(cacheRoot, appId),
      join(homedir(), 'Library', 'Application Support', productName),
      join(homedir(), 'Library', 'Preferences', `${appId}.plist`),
    ]) {
      try {
        rmSync(leftover, { recursive: true, force: true });
      } catch (error) {
        process.stderr.write(`[tiny-native-updater] cleanup warning: ${error.message}\n`);
      }
    }
  }
  if (signingKeychain) {
    try {
      deleteThrowawayMacSigningIdentity(signingKeychain);
    } catch (error) {
      if (!proofError) {
        writeTimings('failed', error);
        throw error;
      }
      process.stderr.write(`[tiny-native-updater] signing cleanup failed: ${error.message}\n`);
    }
  }
}
