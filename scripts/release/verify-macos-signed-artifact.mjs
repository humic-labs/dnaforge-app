#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expectedMacosSigner,
  verifyCodesignMetadata,
  verifyManagedDeveloperIdentity,
  verifyNotarizedGatekeeper,
} from '../lib/macos-signing-identity.mjs';
import { retryStaplerNetworkFailure } from '../lib/apple-stapler-retry.mjs';

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1024 * 1024 });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.error || result.status !== 0) {
    throw new Error(`${command} ${args[0]} failed (${result.status ?? result.error?.message}): ${output.trim()}`);
  }
  return output;
}

export function runStaplerValidate(path, { runCommand = run, ...options } = {}) {
  return retryStaplerNetworkFailure(
    () => runCommand('/usr/bin/xcrun', ['stapler', 'validate', path]),
    { label: 'macos-signing', ...options }
  );
}

export function verifyMacosSignedArtifact({ kind, mode, path }) {
  const expected = expectedMacosSigner(mode);
  if (!['keychain', 'app', 'dmg'].includes(kind)) throw new Error('kind must be keychain, app, or dmg');
  if (!path) throw new Error('path is required');

  if (kind === 'keychain') {
    const identity = verifyManagedDeveloperIdentity(
      run('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning', path]), mode
    );
    return { kind, mode, authority: identity.name, teamId: identity.teamId, certificateHash: identity.hash };
  }

  const metadata = verifyCodesignMetadata(
    run('/usr/bin/codesign', ['--display', '--verbose=4', path]), mode
  );
  run('/usr/bin/codesign', ['--verify', ...(kind === 'app' ? ['--deep'] : []), '--strict', '--verbose=2', path]);
  runStaplerValidate(path);
  const assessment = kind === 'dmg'
    ? ['/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=4', path]]
    : ['/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=4', path]];
  verifyNotarizedGatekeeper(run(...assessment));
  return { kind, mode, authority: metadata.authority, teamId: metadata.teamId, gatekeeper: 'Notarized Developer ID' };
}

function main(args) {
  const [kind, mode, path] = args;
  const result = verifyMacosSignedArtifact({ kind, mode, path });
  console.log(JSON.stringify(result));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`[macos-signing] FATAL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
