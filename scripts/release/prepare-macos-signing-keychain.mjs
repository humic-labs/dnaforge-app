#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cleanupMacosSigningKeychain,
  describeManagedKeychain,
  prepareMacosSigningKeychain,
} from '../lib/macos-signing-keychain.mjs';

function appendEnvironment(name, value) {
  if (!process.env.GITHUB_ENV) throw new Error('GITHUB_ENV is required');
  appendFileSync(process.env.GITHUB_ENV, `${name}=${value}\n`);
}

function main() {
  if (process.argv.includes('--cleanup')) {
    cleanupMacosSigningKeychain({
      keychainFile: process.env.DNAFORGE_MACOS_SIGNING_KEYCHAIN,
      stateFile: process.env.DNAFORGE_MACOS_SIGNING_KEYCHAIN_STATE,
    });
    console.log('[macos-signing] managed keychain removed and search list restored');
    return;
  }

  const result = prepareMacosSigningKeychain({
    cscLink: process.env.CSC_LINK,
    cscKeyPassword: process.env.CSC_KEY_PASSWORD,
    expectedSignerMode: process.env.DNAFORGE_MAC_EXPECTED_SIGNER,
  });
  appendEnvironment('DNAFORGE_MACOS_SIGNING_KEYCHAIN', result.keychainFile);
  appendEnvironment('DNAFORGE_MACOS_SIGNING_KEYCHAIN_STATE', result.stateFile);
  appendEnvironment('CSC_KEYCHAIN', result.keychainFile);
  console.log(`[macos-signing] prepared ${describeManagedKeychain(result)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(
      `[macos-signing] FATAL: ${error instanceof Error ? error.message : String(error)}`
    );
    process.exitCode = 1;
  }
}
