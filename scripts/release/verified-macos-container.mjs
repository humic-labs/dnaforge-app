#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { retryStaplerNetworkFailure } from '../lib/apple-stapler-retry.mjs';

function run(command, args, timeout = 180_000) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      `${basename(command)} failed: ${result.error?.message ?? result.status}\n${result.stdout ?? ''}${result.stderr ?? ''}`
    );
  }
  return { stdout: result.stdout, stderr: result.stderr };
}

const blockingSleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export const HDIUTIL_BUSY = /Resource busy/u;

export function retryHdiutilBusy(
  call,
  { attempts = 5, delayMs = 10_000, sleep = blockingSleep, beforeRetry = () => {} } = {}
) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return call();
    } catch (error) {
      if (attempt >= attempts || !HDIUTIL_BUSY.test(String(error?.message))) throw error;
      beforeRetry();
      console.error(
        `[verified-macos-container] hdiutil found the volume busy (attempt ${attempt}/${attempts}); retrying in ${(delayMs * attempt) / 1000}s`
      );
      sleep(delayMs * attempt);
    }
  }
}

export async function sha256File(path) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

export async function bundleInventory(appPath) {
  const root = resolve(appPath);
  assert.ok(
    root.endsWith('.app') && lstatSync(root).isDirectory(),
    'expected a real .app directory'
  );
  const entries = [];
  async function walk(directory) {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      const stat = lstatSync(path);
      const entry = { path: relative(root, path), mode: stat.mode & 0o777 };
      if (stat.isSymbolicLink())
        entries.push({ ...entry, type: 'link', target: readlinkSync(path) });
      else if (stat.isDirectory()) {
        entries.push({ ...entry, type: 'directory' });
        await walk(path);
      } else if (stat.isFile())
        entries.push({ ...entry, type: 'file', size: stat.size, sha256: await sha256File(path) });
      else throw new Error(`Unsupported bundle entry: ${entry.path}`);
    }
  }
  await walk(root);
  return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function assertSameBundle(expected, actual, label = 'container') {
  const left = new Map(expected.map((entry) => [entry.path, JSON.stringify(entry)]));
  const right = new Map(actual.map((entry) => [entry.path, JSON.stringify(entry)]));
  const changed = [...new Set([...left.keys(), ...right.keys()])].filter(
    (path) => left.get(path) !== right.get(path)
  );
  assert.equal(
    changed.length,
    0,
    `${label} changed signed bundle entries: ${changed.slice(0, 12).join(', ')}`
  );
}

function verifyApp(appPath, requireNotarization) {
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);
  if (requireNotarization) {
    retryStaplerNetworkFailure(() => run('/usr/bin/xcrun', ['stapler', 'validate', appPath]), {
      label: 'verified-macos-container',
    });
  }
}

export function signingIdentity(keychain) {
  assert.ok(keychain && existsSync(keychain), 'the prepared signing keychain is required');
  const text = run('/usr/bin/security', [
    'find-identity',
    '-v',
    '-p',
    'codesigning',
    keychain,
  ]).stdout;
  const identities = [
    ...text.matchAll(/\b([0-9A-Fa-f]{40})\s+"(Developer ID Application: [^"]+)"/g),
  ];
  assert.equal(identities.length, 1, 'expected exactly one Developer ID Application identity');
  return { hash: identities[0][1], name: identities[0][2] };
}

export async function createVerifiedMacosContainer({
  appPath,
  dmgPath,
  zipPath,
  keychain,
  identity,
  requireNotarization = true,
  volumeName = 'DNAForge',
}) {
  assert.equal(process.platform, 'darwin', 'native macOS tools are required');
  appPath = resolve(appPath);
  dmgPath = resolve(dmgPath);
  zipPath = resolve(zipPath);
  assert.ok(
    dmgPath.endsWith('.dmg') && zipPath.endsWith('.zip'),
    'expected DMG and ZIP output paths'
  );
  assert.ok(!existsSync(dmgPath), 'refusing to overwrite an existing DMG');
  for (const output of [dmgPath, zipPath]) {
    const location = relative(appPath, output);
    assert.ok(
      location === '..' || location.startsWith('../'),
      'outputs must be outside the signed app'
    );
  }
  verifyApp(appPath, requireNotarization);
  if (requireNotarization) {
    assert.ok(identity?.hash && identity.hash !== '-', 'Developer ID signing is required');
    const description = run('/usr/bin/codesign', ['--display', '--verbose=4', appPath]).stderr;
    const team = description.match(/^TeamIdentifier=([A-Z0-9]{10})$/m)?.[1];
    assert.ok(
      team && identity.name.endsWith(`(${team})`),
      'DMG signer must match the signed app team'
    );
  }
  const before = await bundleInventory(appPath);
  const inventoryPath = join(dirname(dmgPath), 'signed-app-inventory.json');
  mkdirSync(dirname(dmgPath), { recursive: true });
  mkdirSync(dirname(zipPath), { recursive: true });
  writeFileSync(inventoryPath, `${JSON.stringify(before, null, 2)}\n`);

  if (existsSync(zipPath)) {
    const previousZip = `${zipPath}.pre-notary.zip`;
    assert.ok(!existsSync(previousZip), 'refusing to overwrite retained pre-notary ZIP');
    renameSync(zipPath, previousZip);
  }
  run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appPath, zipPath], 600_000);
  const work = mkdtempSync(join(tmpdir(), 'dnaforge-verified-container-'));
  const mount = join(work, 'mount');
  let mounted = false;
  try {
    const extracted = join(work, 'zip');
    mkdirSync(extracted);
    run('/usr/bin/ditto', ['-x', '-k', zipPath, extracted], 300_000);
    const zipApp = join(extracted, basename(appPath));
    verifyApp(zipApp, requireNotarization);
    assertSameBundle(before, await bundleInventory(zipApp), 'updater ZIP');

    const stage = join(work, 'stage');
    mkdirSync(stage);
    const stagedApp = join(stage, basename(appPath));
    run('/usr/bin/ditto', [appPath, stagedApp], 300_000);
    verifyApp(stagedApp, requireNotarization);
    assertSameBundle(before, await bundleInventory(stagedApp), 'DMG staging copy');
    symlinkSync('/Applications', join(stage, 'Applications'));
    retryHdiutilBusy(
      () =>
        run(
          '/usr/bin/hdiutil',
          [
            'create',
            '-volname',
            volumeName,
            '-srcfolder',
            stage,
            '-fs',
            'APFS',
            '-format',
            'UDZO',
            dmgPath,
          ],
          600_000
        ),
      { beforeRetry: () => rmSync(dmgPath, { force: true }) }
    );
    const signArgs = ['--sign', identity?.hash ?? '-'];
    if (keychain) signArgs.push('--keychain', keychain);
    if (identity?.hash && identity.hash !== '-') signArgs.push('--timestamp');
    run('/usr/bin/codesign', [...signArgs, dmgPath]);
    run('/usr/bin/codesign', ['--verify', '--strict', dmgPath]);
    mkdirSync(mount);
    run('/usr/bin/hdiutil', [
      'attach',
      '-readonly',
      '-nobrowse',
      '-noautoopen',
      '-mountpoint',
      mount,
      dmgPath,
    ]);
    mounted = true;
    const mountedApp = join(mount, basename(appPath));
    verifyApp(mountedApp, requireNotarization);
    assertSameBundle(before, await bundleInventory(mountedApp), 'mounted DMG');
    assertSameBundle(before, await bundleInventory(appPath), 'original app after packaging');
    const proof = {
      schema: 'dnaforge.macos-container-integrity.v1',
      sourceSha: process.env.RELEASE_SOURCE_SHA ?? null,
      workflowSha: process.env.GITHUB_SHA ?? null,
      appName: basename(appPath),
      signedBundleInventorySha256: await sha256File(inventoryPath),
      dmgSha256BeforeStapling: await sha256File(dmgPath),
      zipSha256: await sha256File(zipPath),
      entries: before.length,
      sourceSignature: 'valid',
      zipSignature: 'valid',
      mountedSignature: 'valid',
      notarizedAppRequired: requireNotarization,
    };
    writeFileSync(
      join(dirname(dmgPath), 'container-integrity.json'),
      `${JSON.stringify(proof, null, 2)}\n`
    );
    return proof;
  } finally {
    if (mounted) {
      run('/usr/bin/hdiutil', ['detach', mount]);
      mounted = false;
    }
    if (!mounted) rmSync(work, { recursive: true, force: true });
  }
}

export async function verifyFinalZip(proofPath, zipPath, { sourceSha, workflowSha }) {
  const proof = JSON.parse(readFileSync(proofPath, 'utf8'));
  assert.equal(proof.schema, 'dnaforge.macos-container-integrity.v1');
  assert.equal(proof.notarizedAppRequired, true, 'production ZIP must contain the notarized app');
  assert.match(sourceSha ?? '', /^[0-9a-f]{40}$/);
  assert.match(workflowSha ?? '', /^[0-9a-f]{40}$/);
  assert.equal(proof.sourceSha, sourceSha);
  assert.equal(proof.workflowSha, workflowSha);
  assert.equal(
    await sha256File(zipPath),
    proof.zipSha256,
    'updater ZIP changed after signature and content verification'
  );
}

async function main() {
  const [appPath, dmgPath, zipPath] = process.argv.slice(2);
  if (appPath === '--verify-app' && dmgPath && !zipPath) {
    verifyApp(resolve(dmgPath), false);
    console.log('Signed source app passes strict signature verification');
    return;
  }
  if (appPath === '--verify-zip' && dmgPath && zipPath) {
    await verifyFinalZip(dmgPath, zipPath, {
      sourceSha: process.env.RELEASE_SOURCE_SHA,
      workflowSha: process.env.GITHUB_SHA,
    });
    console.log('Updater ZIP is unchanged after manifest and blockmap generation');
    return;
  }
  if (!appPath || !dmgPath || !zipPath) {
    throw new Error(
      'Usage: verified-macos-container.mjs <signed-notarized.app> <output.dmg> <output.zip>'
    );
  }
  const keychain = process.env.DNAFORGE_MACOS_SIGNING_KEYCHAIN;
  console.log(
    JSON.stringify(
      await createVerifiedMacosContainer({
        appPath,
        dmgPath,
        zipPath,
        keychain,
        identity: signingIdentity(keychain),
      })
    )
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
