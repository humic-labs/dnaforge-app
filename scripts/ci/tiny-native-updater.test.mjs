import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import {
  tinyNativeWindowsPaths,
  validateTinyNativeUpdaterReceipt,
} from '../lib/tiny-native-updater-proof.mjs';
import {
  createThrowawayMacSigningIdentity,
  deleteThrowawayMacSigningIdentity,
  opensslCodeSigningConfig,
  parseKeychainList,
  requireSingleValidIdentity,
} from '../../tools/devops/scripts/lib/tiny-updater-signing.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const RUNNER = 'tools/devops/scripts/tiny-native-updater-test.mjs';
const FIXTURE = 'tools/devops/fixtures/tiny-native-updater';
const WORKFLOW = '.github/workflows/tiny-native-update.yml';

const expected = {
  runId: 'run-123',
  platform: 'darwin',
  arch: 'arm64',
  fromVersion: '1.0.0',
  toVersion: '1.0.1',
};

function healthyReceipt() {
  const event = (type, version, second, pid, details) => ({
    type,
    version,
    at: `2026-09-03T00:00:${String(second).padStart(2, '0')}.000Z`,
    pid,
    ...(details ? { details } : {}),
  });
  return {
    schema: 'dnaforge.tiny-native-updater-proof.v1',
    ...expected,
    status: 'success',
    elapsedMs: 42_000,
    events: [
      event('launched', '1.0.0', 0, 100),
      event('product-start-failed', '1.0.0', 1, 100),
      event('recovery-launched', '1.0.0', 2, 150),
      event('checking', '1.0.0', 3, 150),
      event('primary-unavailable', '1.0.0', 4, 150, 'net::ERR_CONNECTION_REFUSED'),
      event('fallback-selected', '1.0.0', 5, 150),
      event('update-available', '1.0.1', 6, 150),
      event('downloaded', '1.0.1', 7, 150),
      event('status-shown', '1.0.1', 8, 150),
      event('install-started', '1.0.1', 9, 150),
      event('launched', '1.0.1', 10, 200),
      event('completed', '1.0.1', 11, 200),
    ],
  };
}

test('accepts only an ordered native N-1 download, install and relaunch', () => {
  const receipt = healthyReceipt();
  assert.equal(validateTinyNativeUpdaterReceipt(receipt, expected), receipt);
});

test('rejects receipts that skip a step of the real replacement', () => {
  for (const [missing, message] of [
    [['status-shown'], /status-shown/],
    [['downloaded', 'install-started', 'completed'], /missing ordered event: downloaded/],
    [['product-start-failed', 'recovery-launched'], /missing ordered event: product-start-failed/],
    [['primary-unavailable'], /primary-unavailable/],
  ]) {
    const receipt = healthyReceipt();
    receipt.events = receipt.events.filter((event) => !missing.includes(event.type));
    assert.throws(() => validateTinyNativeUpdaterReceipt(receipt, expected), message);
  }
});

test('rejects a relaunch that still reports the predecessor version', () => {
  const receipt = healthyReceipt();
  receipt.events.find((event) => event.type === 'launched' && event.version === '1.0.1').version =
    '1.0.0';
  assert.throws(
    () => validateTinyNativeUpdaterReceipt(receipt, expected),
    /missing ordered event: launched@1\.0\.1/
  );
});

test('rejects identity drift and a replacement over its time budget', () => {
  const drifted = healthyReceipt();
  drifted.runId = 'some-other-run';
  assert.throws(() => validateTinyNativeUpdaterReceipt(drifted, expected), /runId mismatch/);
  const slow = healthyReceipt();
  slow.elapsedMs = 300_001;
  assert.throws(
    () => validateTinyNativeUpdaterReceipt(slow, { ...expected, maxElapsedMs: 300_000 }),
    /exceeded 300000ms fast-loop budget/
  );
});

test('Windows needs proof that a failing predecessor uninstaller was bypassed', () => {
  const windowsExpected = { ...expected, platform: 'win32', arch: 'x64' };
  const receipt = {
    ...healthyReceipt(),
    platform: 'win32',
    arch: 'x64',
    windowsLegacyUninstallerRescue: { poisonExitCode: 2, predecessorTreeRemoved: true },
  };
  assert.equal(validateTinyNativeUpdaterReceipt(receipt, windowsExpected), receipt);
  delete receipt.windowsLegacyUninstallerRescue;
  assert.throws(
    () => validateTinyNativeUpdaterReceipt(receipt, windowsExpected),
    /windowsLegacyUninstallerRescue/
  );
});

test('one-click per-user NSIS installs under the package directory', () => {
  assert.deepEqual(
    tinyNativeWindowsPaths('C:\\Users\\Runner\\AppData\\Local', 'tiny-probe-1', 'TinyProbe-1'),
    {
      installRoot: 'C:\\Users\\Runner\\AppData\\Local\\Programs\\tiny-probe-1',
      executable: 'C:\\Users\\Runner\\AppData\\Local\\Programs\\tiny-probe-1\\TinyProbe-1.exe',
    }
  );
  assert.throws(() => tinyNativeWindowsPaths('', 'name', 'Name'), /LOCALAPPDATA/);
});

test('the tiny app runs the shipping recovery traversal, not a library happy path', () => {
  const fixture = read(`${FIXTURE}/main.cjs`);
  assert.match(
    fixture,
    /require\('\.\.\/\.\.\/\.\.\/\.\.\/apps\/desktop\/src\/main\/startup-update-downloader'\)/
  );
  assert.match(fixture, /await checkAndDownloadStartupUpdate\(/);
  assert.doesNotMatch(fixture, /await autoUpdater\.checkForUpdates\(/);
});

test('the receipt writer tolerates a brief Windows reader lock but not other errors', () => {
  const source = read(`${FIXTURE}/main.cjs`);
  const writer = source.slice(
    source.indexOf('function writeState('),
    source.indexOf('\nfunction record(')
  );
  function exercise(errors) {
    let renames = 0;
    const write = runInNewContext(`${writer}\nwriteState`, {
      config: { receiptPath: 'receipt.json' },
      process: { pid: 123, platform: 'win32' },
      dirname: () => '.',
      mkdirSync() {},
      writeFileSync() {},
      Atomics: { wait() {} },
      renameSync() {
        const code = errors[renames++];
        if (code) throw Object.assign(new Error(code), { code });
      },
    });
    write({ status: 'running' });
    return renames;
  }
  assert.equal(exercise(['EPERM', 'EACCES']), 3);
  assert.throws(() => exercise(['ENOENT']), /ENOENT/);
  assert.throws(() => exercise(Array(21).fill('EPERM')), /EPERM/);
});

test('Windows compiles the production installer hook and defeats a poisoned predecessor', () => {
  const runner = read(RUNNER);
  assert.match(runner, /buildResources: join\(repoRoot, 'apps', 'desktop', 'resources'\)/);
  assert.match(runner, /include: 'installer\.nsh'/);
  assert.match(
    runner,
    /\.IndexOf\(\$installRoot, \[System\.StringComparison\]::OrdinalIgnoreCase\) -ge 0/
  );
  for (const marker of [
    'broken-predecessor-uninstaller.exe',
    'QuietUninstallString',
    'legacy-install-sentinel',
    'windowsLegacyUninstallerRescue',
  ]) {
    assert.ok(runner.includes(marker), marker);
  }
});

test('the builder sees only the throwaway identity, never release signing inputs', () => {
  const source = read(RUNNER);
  const definition = source.match(/^function electronBuilderEnv\(version\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(definition);
  const ambient = {
    CSC_LINK: 'release-certificate',
    CSC_KEY_PASSWORD: 'release-password',
    CSC_NAME: 'Developer ID Application: Someone',
    CSC_KEYCHAIN: '/Users/runner/Library/Keychains/login.keychain-db',
    APPLE_APP_SPECIFIC_PASSWORD: 'notarization-password',
    WIN_CSC_LINK: 'windows-certificate',
  };
  const build = (platform, signingKeychain) =>
    runInNewContext(`(${definition})('1.0.1')`, {
      process: { platform, env: { ...ambient } },
      signingKeychain,
    });
  const signed = build('darwin', {
    keychainFile: '/run/signing/proof.keychain-db',
    name: 'DNAForge Tiny Updater Proof abc',
  });
  assert.equal(signed.CSC_KEYCHAIN, '/run/signing/proof.keychain-db');
  assert.equal(signed.CSC_NAME, 'DNAForge Tiny Updater Proof abc');
  assert.equal(signed.CSC_FOR_PULL_REQUEST, 'true');
  for (const name of [
    'CSC_LINK',
    'CSC_KEY_PASSWORD',
    'APPLE_APP_SPECIFIC_PASSWORD',
    'WIN_CSC_LINK',
  ])
    assert.equal(signed[name], undefined, name);
  const windows = build('win32', undefined);
  for (const name of ['CSC_LINK', 'CSC_NAME', 'CSC_KEYCHAIN', 'WIN_CSC_LINK'])
    assert.equal(windows[name], undefined, name);
  assert.equal(windows.CSC_IDENTITY_AUTO_DISCOVERY, 'false');
  assert.match(source, /deleteThrowawayMacSigningIdentity\(signingKeychain\)/);
  assert.match(source, /verifyProofSignature\(predecessorApp\)/);
  assert.match(source, /verifyProofSignature\(findUnpackedApp\(candidateOutput\)\)/);
});

test('the throwaway identity is created only on a GitHub-hosted runner', () => {
  const calls = [];
  for (const env of [
    {},
    { GITHUB_ACTIONS: 'true' },
    { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted' },
  ]) {
    assert.throws(
      () =>
        createThrowawayMacSigningIdentity({
          directory: '/nonexistent',
          name: 'Proof',
          env,
          run: (...args) => calls.push(args),
        }),
      /GitHub-hosted runner/
    );
  }
  assert.equal(calls.length, 0);
});

test('identity helpers parse real security output and refuse ambiguity', () => {
  assert.match(
    opensslCodeSigningConfig('DNAForge Tiny Updater Proof abc'),
    /extendedKeyUsage = critical, codeSigning/
  );
  assert.throws(() => opensslCodeSigningConfig('Proof"; rm -rf /'), /plain text/);
  assert.deepEqual(
    parseKeychainList(
      '    "/Users/runner/Library/Keychains/login.keychain-db"\n    "/Library/Keychains/System.keychain"\n'
    ),
    ['/Users/runner/Library/Keychains/login.keychain-db', '/Library/Keychains/System.keychain']
  );
  const hash = 'A'.repeat(40);
  const listed = `  1) ${hash} "DNAForge Tiny Updater Proof abc"\n     1 valid identities found\n`;
  assert.equal(requireSingleValidIdentity(listed, 'DNAForge Tiny Updater Proof abc'), hash);
  assert.throws(
    () => requireSingleValidIdentity('     0 valid identities found\n', 'Proof'),
    /found 0/
  );
  const two = `${listed}  2) ${'B'.repeat(40)} "Developer ID Application: Someone (TEAMID1234)"\n`;
  assert.throws(
    () => requireSingleValidIdentity(two, 'DNAForge Tiny Updater Proof abc'),
    /found 2/
  );
});

test('cleanup removes trust, restores the keychain list and deletes the keychain', () => {
  const calls = [];
  deleteThrowawayMacSigningIdentity(
    {
      root: '/nonexistent/signing-x',
      keychainFile: '/nonexistent/signing-x/proof.keychain-db',
      certificate: '/nonexistent/signing-x/certificate.pem',
      sha1: 'C'.repeat(40),
      keychainCreated: true,
      searchList: ['/Users/runner/Library/Keychains/login.keychain-db'],
      trusted: true,
    },
    {
      run: (command, args, options) => {
        calls.push([command, ...args, ...(options?.input ? ['<original rule>'] : [])].join(' '));
        return args.includes('read') ? '<plist version="1.0"><dict/></plist>' : '';
      },
    }
  );
  assert.deepEqual(calls, [
    '/usr/bin/sudo -n /usr/bin/security authorizationdb read com.apple.trust-settings.admin',
    '/usr/bin/sudo -n /usr/bin/security authorizationdb write com.apple.trust-settings.admin allow',
    '/usr/bin/sudo -n /usr/bin/security remove-trusted-cert -d /nonexistent/signing-x/certificate.pem',
    '/usr/bin/sudo -n /usr/bin/security authorizationdb write com.apple.trust-settings.admin <original rule>',
    '/usr/bin/security list-keychains -d user -s /Users/runner/Library/Keychains/login.keychain-db',
    '/usr/bin/security delete-keychain /nonexistent/signing-x/proof.keychain-db',
  ]);
});

test('the fixture installs the production toolchain with the production patches', () => {
  const fixture = JSON.parse(read(`${FIXTURE}/package.json`));
  const desktop = JSON.parse(read('apps/desktop/package.json'));
  const desktopVersion = (name) =>
    (desktop.dependencies?.[name] ?? desktop.devDependencies?.[name] ?? '').replace(/^[~^]/, '');
  for (const name of ['electron', 'electron-builder', 'electron-updater'])
    assert.equal(fixture.dependencies[name], desktopVersion(name), name);
  const patchHashes = (lock) =>
    Object.fromEntries(
      [...lock.matchAll(/^ {2}'?([^\s:']+)'?:\n {4}hash: ([a-z0-9]+)\n {4}path: (\S+)$/gm)].map(
        ([, name, hash, path]) => [name, { hash, path }]
      )
    );
  const rootPatches = patchHashes(read('pnpm-lock.yaml'));
  const fixtureLock = read(`${FIXTURE}/pnpm-lock.yaml`);
  const fixturePatches = patchHashes(fixtureLock);
  assert.deepEqual(
    Object.keys(fixturePatches).sort(),
    Object.keys(fixture.pnpm.patchedDependencies).sort()
  );
  for (const [name, path] of Object.entries(fixture.pnpm.patchedDependencies)) {
    assert.equal(path, `../../../../${rootPatches[name].path}`, name);
    assert.equal(fixturePatches[name].hash, rootPatches[name].hash, name);
  }
});

test('the workflow runs every lane on standard runners without secrets', () => {
  const workflow = read(WORKFLOW);
  for (const lane of [
    '"lane":"mac-arm64","runner":"macos-latest"',
    '"lane":"mac-x64","runner":"macos-15-intel"',
    '"lane":"win-x64","runner":"windows-latest"',
  ])
    assert.ok(workflow.includes(lane), lane);
  assert.match(workflow, /node tools\/devops\/scripts\/tiny-native-updater-test\.mjs/);
  assert.match(workflow, /--frozen-lockfile --ignore-workspace --ignore-scripts/);
  assert.match(workflow, /status=success/);
  assert.doesNotMatch(workflow, /secrets\.|environment:|-xlarge|-large|\dcore|self-hosted/);
});
