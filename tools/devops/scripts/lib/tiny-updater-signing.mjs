// A per-run, self-signed code-signing identity for the tiny native update proof.
// Squirrel.Mac only installs an update whose signature satisfies the running app's
// designated requirement, so both tiny versions are signed with this identity. It
// never touches a release certificate: the key is generated on the runner, lives in a
// temporary keychain and is deleted with its trust setting when the proof ends.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function defaultRun(command, args, options = {}) {
  const operation = command.endsWith('sudo') ? args.slice(1, 3) : args.slice(0, 1);
  process.stdout.write(`[tiny-native-updater] signing: ${[command, ...operation].join(' ')}\n`);
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 60_000, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args[0]} exited ${result.status}: ${String(result.stderr ?? '').trim()}`
    );
  }
  return result.stdout ?? '';
}

export function opensslCodeSigningConfig(name) {
  if (!/^[A-Za-z0-9 .-]+$/u.test(name)) throw new Error('signing identity name is not plain text');
  return [
    '[req]',
    'distinguished_name = subject',
    'prompt = no',
    '[subject]',
    `CN = ${name}`,
    '[codesign]',
    'basicConstraints = critical, CA:false',
    'keyUsage = critical, digitalSignature',
    'extendedKeyUsage = critical, codeSigning',
    '',
  ].join('\n');
}

export function parseKeychainList(output) {
  return output
    .split('\n')
    .map((line) => line.trim().replace(/^"|"$/gu, ''))
    .filter(Boolean);
}

export function requireSingleValidIdentity(output, name) {
  const lines = output.split('\n').filter((line) => /^\s*\d+\)\s+[0-9A-F]{40}\s+"/u.test(line));
  const matching = lines.filter((line) => line.includes(`"${name}"`));
  if (lines.length !== 1 || matching.length !== 1) {
    throw new Error(
      `expected exactly one valid code-signing identity named ${name}; found ${lines.length}`
    );
  }
  return /([0-9A-F]{40})/u.exec(matching[0])[1];
}

// Runs only on a disposable GitHub-hosted macOS runner: it needs passwordless sudo to
// trust the certificate for code signing, and must never prompt on a person's Mac.
export function createThrowawayMacSigningIdentity({
  directory,
  name,
  env = process.env,
  run = defaultRun,
}) {
  if (env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted') {
    throw new Error(
      'The macOS proof creates and trusts a throwaway signing identity, so it runs only on a GitHub-hosted runner.'
    );
  }
  const root = mkdtempSync(join(directory, 'signing-'));
  const keychainFile = join(root, 'proof.keychain-db');
  const certificate = join(root, 'certificate.pem');
  const key = join(root, 'key.pem');
  const bundle = join(root, 'identity.p12');
  const config = join(root, 'openssl.cnf');
  const secrets = {
    ...env,
    TINY_KEYCHAIN_PASSWORD: randomBytes(24).toString('hex'),
    TINY_P12_PASSWORD: randomBytes(24).toString('hex'),
  };
  const identity = {
    root,
    keychainFile,
    certificate,
    name,
    keychainCreated: false,
    searchList: null,
    trusted: false,
  };
  try {
    writeFileSync(config, opensslCodeSigningConfig(name));
    run('/usr/bin/openssl', [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '2',
      '-keyout',
      key,
      '-out',
      certificate,
      '-config',
      config,
      '-extensions',
      'codesign',
    ]);
    run(
      '/usr/bin/openssl',
      [
        'pkcs12',
        '-export',
        '-inkey',
        key,
        '-in',
        certificate,
        '-name',
        name,
        '-keypbe',
        'PBE-SHA1-3DES',
        '-certpbe',
        'PBE-SHA1-3DES',
        '-macalg',
        'sha1',
        '-out',
        bundle,
        '-passout',
        'env:TINY_P12_PASSWORD',
      ],
      { env: secrets }
    );
    rmSync(key, { force: true });
    identity.sha1 = createHash('sha1')
      .update(
        Buffer.from(
          readFileSync(certificate, 'utf8').replace(/-----[A-Z ]+-----|\s/gu, ''),
          'base64'
        )
      )
      .digest('hex')
      .toUpperCase();

    const password = secrets.TINY_KEYCHAIN_PASSWORD;
    run('/usr/bin/security', ['create-keychain', '-p', password, keychainFile]);
    identity.keychainCreated = true;
    run('/usr/bin/security', ['set-keychain-settings', '-lut', '3600', keychainFile]);
    run('/usr/bin/security', ['unlock-keychain', '-p', password, keychainFile]);
    run('/usr/bin/security', [
      'import',
      bundle,
      '-k',
      keychainFile,
      '-f',
      'pkcs12',
      '-P',
      secrets.TINY_P12_PASSWORD,
      '-T',
      '/usr/bin/codesign',
    ]);
    rmSync(bundle, { force: true });
    run('/usr/bin/security', [
      'set-key-partition-list',
      '-S',
      'apple-tool:,apple:,codesign:',
      '-s',
      '-k',
      password,
      keychainFile,
    ]);
    identity.searchList = parseKeychainList(
      run('/usr/bin/security', ['list-keychains', '-d', 'user'])
    );
    run('/usr/bin/security', [
      'list-keychains',
      '-d',
      'user',
      '-s',
      keychainFile,
      ...identity.searchList,
    ]);
    run('/usr/bin/sudo', [
      '-n',
      '/usr/bin/security',
      'add-trusted-cert',
      '-d',
      '-r',
      'trustRoot',
      '-p',
      'codeSign',
      '-k',
      keychainFile,
      certificate,
    ]);
    identity.trusted = true;
    const listed = requireSingleValidIdentity(
      run('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning', keychainFile]),
      name
    );
    if (listed !== identity.sha1) {
      throw new Error('the trusted identity does not match the generated certificate');
    }
    return identity;
  } catch (error) {
    try {
      deleteThrowawayMacSigningIdentity(identity, { run });
    } catch (cleanupError) {
      process.stderr.write(`[tiny-native-updater] ${cleanupError.message}\n`);
    }
    throw error;
  }
}

const TRUST_RIGHT = 'com.apple.trust-settings.admin';

// Adding admin trust works non-interactively on the runner, but removing it asks for
// the trust-settings right. Allow that right only for the removal, then restore it.
function removeAdminTrust(certificate, run) {
  const security = (...args) => run('/usr/bin/sudo', ['-n', '/usr/bin/security', ...args]);
  const original = security('authorizationdb', 'read', TRUST_RIGHT);
  if (!String(original).includes('<plist')) {
    throw new Error(`could not read the ${TRUST_RIGHT} rule`);
  }
  security('authorizationdb', 'write', TRUST_RIGHT, 'allow');
  try {
    security('remove-trusted-cert', '-d', certificate);
  } finally {
    run('/usr/bin/sudo', ['-n', '/usr/bin/security', 'authorizationdb', 'write', TRUST_RIGHT], {
      input: original,
    });
  }
}

export function deleteThrowawayMacSigningIdentity(identity, { run = defaultRun } = {}) {
  const failures = [];
  const attempt = (operation) => {
    try {
      operation();
    } catch (error) {
      failures.push(error.message);
    }
  };
  if (identity.trusted) {
    attempt(() => removeAdminTrust(identity.certificate, run));
  }
  if (identity.searchList) {
    attempt(() =>
      run('/usr/bin/security', ['list-keychains', '-d', 'user', '-s', ...identity.searchList])
    );
  }
  if (identity.keychainCreated) {
    attempt(() => run('/usr/bin/security', ['delete-keychain', identity.keychainFile]));
  }
  rmSync(identity.root, { recursive: true, force: true });
  if (failures.length) throw new Error(`signing cleanup failed: ${failures.join('; ')}`);
}
