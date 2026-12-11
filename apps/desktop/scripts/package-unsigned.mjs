#!/usr/bin/env node
import { sidecarTripleForPlatform } from '../src/main/sidecar-binary.ts';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { buildHeapNodeOptions } = require('./with-build-heap.cjs');
const { helperExecutableName } = require('./lib/verify-package-helpers.cjs');
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appDir, '..', '..');
const apiDir = path.join(repoRoot, 'apps', 'api');
const RELEASE_ENV = [
  'DNAFORGE_RELEASE_BUILD',
  'DNAFORGE_RELEASE_CHANNEL',
  'DNAFORGE_BUILD_TAG',
  'DNAFORGE_QUALIFICATION_EPHEMERAL_AUTH',
  'DNAFORGE_TELEMETRY_CANARY_ID',
  'DNAFORGE_TELEMETRY_ENVIRONMENT',
  'POSTHOG_API_KEY',
  'POSTHOG_HOST',
  'VITE_POSTHOG_API_KEY',
  'VITE_POSTHOG_HOST',
  'VITE_SENTRY_DSN',
  'SENTRY_DSN',
  'VITE_API_URL',
  'API_PORT',
  'APPLE_ID',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
  'APPLE_KEYCHAIN',
  'APPLE_KEYCHAIN_PROFILE',
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'CSC_NAME',
  'AZURE_TENANT_ID',
  'AZURE_CLIENT_ID',
  'AZURE_CLIENT_SECRET',
  'DOPPLER_TOKEN',
  'DOPPLER_PROJECT',
  'DOPPLER_CONFIG',
  'ENV',
];

function hostArch() {
  if (process.platform !== 'darwin') return process.arch;
  const probe = spawnSync('sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8' });
  return probe.stdout?.trim() === '1' ? 'arm64' : 'x64';
}

function packageTarget(installer, platform = process.platform, arch = hostArch()) {
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) {
    return {
      platform,
      arch,
      triple: sidecarTripleForPlatform(platform, arch),
      helpers: ['dna-indexer'],
      builder: [
        '--mac',
        ...(installer ? ['dmg', '-c.dmg.sign=false'] : ['--dir']),
        '-c.mac.identity=-',
        '-c.afterPack=scripts/after-pack-unsigned.cjs',
      ],
      builderEnv: {},
    };
  }
  if (platform === 'win32' && arch === 'x64') {
    return {
      platform,
      arch,
      triple: sidecarTripleForPlatform(platform, arch),
      helpers: ['dna-indexer', 'dna-process-guardian'],
      builder: ['--win', 'nsis', '-c.forceCodeSigning=false', '-c.win.signExecutable=false'],
      builderEnv: { DNAFORGE_BUILD_TAG: 'unsigned', DNAFORGE_RELEASE_CHANNEL: 'unsigned' },
    };
  }
  throw new Error(
    `Unsigned packaging supports macOS arm64 and x64 and Windows x64, not ${platform} ${arch}`
  );
}

function run(command, args, { cwd = appDir, env = process.env } = {}) {
  console.log(`\n[package-unsigned] ${path.basename(command)} ${args.join(' ')}`);
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${path.basename(command)} ${args.join(' ')} failed (${result.status ?? result.signal})`
    );
  }
}

function node(script, args = [], options = {}) {
  run(process.execPath, [script, ...args], options);
}

function sidecarIsCurrent(target) {
  const venv = path.join(apiDir, '.venv', target.platform === 'win32' ? 'Scripts' : 'bin');
  const receipt = spawnSync(process.execPath, [
    path.join(repoRoot, 'scripts', 'sidecar-build-receipt.cjs'),
    'verify',
    '--sidecar-dir',
    path.join(appDir, 'resources', 'binaries', `waypoint-api-${target.triple}`),
    '--target',
    target.triple,
  ]);
  return existsSync(venv) && receipt.status === 0;
}

function buildHelpers(target, env) {
  const cargoTarget = path.join(repoRoot, '.cache', 'desktop-cargo-target');
  const bins = target.helpers.flatMap((helper) => ['--bin', helper]);
  run('cargo', ['build', '--locked', '--release', ...bins], {
    cwd: repoRoot,
    env: { ...env, CARGO_TARGET_DIR: cargoTarget },
  });
  const helpersDir = path.join(appDir, 'resources', 'helpers');
  mkdirSync(helpersDir, { recursive: true });
  for (const helper of target.helpers) {
    const extension = target.platform === 'win32' ? '.exe' : '';
    const built = path.join(cargoTarget, 'release', `${helper}${extension}`);
    const name = helperExecutableName(helper, target.platform, target.arch);
    copyFileSync(built, path.join(helpersDir, name));
    chmodSync(path.join(helpersDir, name), 0o755);
  }
  if (target.platform === 'darwin') node('scripts/build-helpers.cjs', ['dna-coverage'], { env });
}

function prepareInputs(target, env = process.env) {
  buildHelpers(target, env);
  if (!sidecarIsCurrent(target)) {
    if (target.platform === 'win32')
      node('scripts/build-windows-sidecar.cjs', ['--force'], { env });
    else run('bash', ['scripts/build-sidecar.sh'], { cwd: apiDir, env });
  }
  if (target.platform === 'win32') {
    run('pwsh', ['-NoProfile', '-File', 'scripts/prepare-windows-bioinformatics-tools.ps1'], {
      env,
    });
  } else {
    run('bash', ['scripts/bundle-bio-tools.sh'], { env: { ...env, ARCH: target.arch } });
  }
}

function packageApp(target, { verify }) {
  const env = { ...process.env, WAYPOINT_SKIP_NOTARIZE: '1', ARCH: target.arch };
  for (const name of RELEASE_ENV) delete env[name];
  prepareInputs(target, env);
  node('scripts/prepare-opendataloader-runtime.cjs', [], { env });
  node('scripts/rebuild-native.cjs', [], { env: { ...env, EXPLICIT_REBUILD: '1' } });
  const electronVite = path.join(
    path.dirname(require.resolve('electron-vite/package.json')),
    'bin',
    'electron-vite.js'
  );
  node(electronVite, ['build'], {
    env: { ...env, NODE_OPTIONS: buildHeapNodeOptions(env.NODE_OPTIONS) },
  });
  node('scripts/run-electron-builder.cjs', [...target.builder, '--publish', 'never'], {
    env: { ...env, ...target.builderEnv },
  });
  if (verify) node('scripts/verify-package.cjs', [], { env });
}

try {
  packageApp(packageTarget(process.argv.includes('--installer')), {
    verify: !process.argv.includes('--skip-verify'),
  });
} catch (error) {
  console.error(`[package-unsigned] ${error.message}`);
  process.exitCode = 1;
}
