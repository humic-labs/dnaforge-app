import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyManagedDeveloperIdentity } from './macos-signing-identity.mjs';

export function parseUserKeychains(output) {
  return String(output)
    .split(/\r?\n/u)
    .map((line) => line.trim().replace(/^"|"$/gu, ''))
    .filter(Boolean);
}

export function macosSigningSecurityPlan({
  certificatePath,
  certificatePassword,
  keychainPath,
  keychainPassword,
  priorKeychains,
}) {
  const searchList = [keychainPath, ...priorKeychains.filter((item) => item !== keychainPath)];
  return [
    { args: ['create-keychain', '-p', keychainPassword, keychainPath] },
    { args: ['unlock-keychain', '-p', keychainPassword, keychainPath] },
    { args: ['set-keychain-settings', '-lut', '21600', keychainPath] },
    {
      args: [
        'import',
        certificatePath,
        '-k',
        keychainPath,
        '-T',
        '/usr/bin/codesign',
        '-T',
        '/usr/bin/productbuild',
        '-P',
        certificatePassword,
      ],
    },
    {
      args: [
        'set-key-partition-list',
        '-S',
        'apple-tool:,apple:',
        '-s',
        '-k',
        keychainPassword,
        keychainPath,
      ],
    },
    { args: ['list-keychains', '-d', 'user', '-s', ...searchList] },
  ];
}

function runSecurity(args, secrets = []) {
  const result = spawnSync('/usr/bin/security', args, {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
  });
  if (!result.error && result.status === 0) return String(result.stdout || '');

  let details = `${result.error?.message ?? ''}\n${result.stderr ?? ''}`.trim();
  for (const secret of secrets.filter(Boolean)) details = details.split(secret).join('[REDACTED]');
  throw new Error(
    `security ${args[0]} failed${result.status == null ? '' : ` (${result.status})`}` +
      (details ? `: ${details}` : '')
  );
}

function materializeCertificate(cscLink, directory) {
  const destination = join(directory, 'dnaforge-signing-certificate.p12');
  if (cscLink.startsWith('file://')) {
    copyFileSync(fileURLToPath(cscLink), destination);
    chmodSync(destination, 0o600);
    return destination;
  }
  if (existsSync(cscLink)) {
    copyFileSync(resolve(cscLink), destination);
    chmodSync(destination, 0o600);
    return destination;
  }

  const encoded = cscLink.replace(/^data:[^,]+,/, '').replace(/\s/gu, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded) || encoded.length % 4 !== 0) {
    throw new Error('CSC_LINK must be a PKCS#12 file path, file URL, or base64 payload');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length < 128) throw new Error('CSC_LINK decoded to an implausibly small certificate');
  writeFileSync(destination, bytes, { mode: 0o600 });
  return destination;
}

export function cleanupMacosSigningKeychain({ keychainFile, stateFile }) {
  let priorKeychains = [];
  if (stateFile && existsSync(stateFile)) {
    const state = JSON.parse(readFileSync(stateFile, 'utf8'));
    priorKeychains = Array.isArray(state.priorKeychains) ? state.priorKeychains : [];
  }
  if (priorKeychains.length > 0) {
    runSecurity(['list-keychains', '-d', 'user', '-s', ...priorKeychains]);
  }
  if (keychainFile && existsSync(keychainFile)) {
    runSecurity(['delete-keychain', keychainFile]);
  }
  if (stateFile) rmSync(stateFile, { force: true });
}

export function prepareMacosSigningKeychain({
  cscLink,
  cscKeyPassword,
  expectedSignerMode,
  directory = process.env.RUNNER_TEMP || tmpdir(),
}) {
  if (process.platform !== 'darwin') {
    throw new Error('managed macOS signing keychains can only be prepared on macOS');
  }
  if (!cscLink) throw new Error('CSC_LINK is required to prepare the signing keychain');
  if (!cscKeyPassword) {
    throw new Error('CSC_KEY_PASSWORD is required to prepare the signing keychain');
  }
  if (!expectedSignerMode) throw new Error('expectedSignerMode is required');

  mkdirSync(directory, { recursive: true });
  const suffix = randomBytes(12).toString('hex');
  const keychainFile = join(directory, `dnaforge-signing-${suffix}.keychain-db`);
  const stateFile = `${keychainFile}.state.json`;
  const keychainPassword = randomBytes(32).toString('base64');
  let certificatePath;

  try {
    certificatePath = materializeCertificate(cscLink, directory);
    const priorKeychains = parseUserKeychains(
      runSecurity(['list-keychains', '-d', 'user'], [cscKeyPassword, keychainPassword])
    );
    writeFileSync(stateFile, `${JSON.stringify({ keychainFile, priorKeychains })}\n`, {
      mode: 0o600,
    });
    const plan = macosSigningSecurityPlan({
      certificatePath,
      certificatePassword: cscKeyPassword,
      keychainPath: keychainFile,
      keychainPassword,
      priorKeychains,
    });
    for (const command of plan) {
      runSecurity(command.args, [cscKeyPassword, keychainPassword]);
    }
    const identity = verifyManagedDeveloperIdentity(
      runSecurity(['find-identity', '-v', '-p', 'codesigning', keychainFile]),
      expectedSignerMode
    );
    return { keychainFile, stateFile, identity };
  } catch (error) {
    try {
      cleanupMacosSigningKeychain({ keychainFile, stateFile });
    } catch {
    }
    throw error;
  } finally {
    if (certificatePath) rmSync(certificatePath, { force: true });
  }
}

export function describeManagedKeychain(result) {
  return `${basename(result.keychainFile)} (${result.identity.name})`;
}
