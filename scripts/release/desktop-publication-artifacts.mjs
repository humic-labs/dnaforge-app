#!/usr/bin/env node

import assert from 'node:assert/strict';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  R2,
  feedFiles,
  payloadNames,
  publicationTarget,
  readSums,
  assertPublishableVersion,
  sha256File,
} from './desktop-publish-channel.mjs';

export function artifactLayout(version) {
  const names = payloadNames(version);
  return {
    'macos-arm64': { sums: 'SHA256SUMS-macos-arm64', files: [...names['macos-arm64'], 'latest-mac-arm64.yml'] },
    'macos-x64': { sums: 'SHA256SUMS-macos-x64', files: [...names['macos-x64'], 'latest-mac-x64.yml'] },
    'windows-x64': { sums: 'SHA256SUMS-windows-x64', files: [...names.windows, 'latest.yml'] },
  };
}

export async function verifyPlatformArtifact(dir, platform, version) {
  const layout = artifactLayout(version)[platform];
  assert.ok(layout, `Unknown desktop platform: ${platform}`);
  const { sums, files } = layout;
  assert.ok(existsSync(join(dir, sums)), `${platform} artifact has no ${sums}`);
  const listed = readSums(dir, [sums]);
  const present = readdirSync(dir).filter((name) => name !== sums);
  for (const name of present) {
    assert.ok(lstatSync(join(dir, name)).isFile(), `${platform} artifact contains a non-file: ${name}`);
    assert.ok(listed.has(name), `${platform} artifact file is not in ${sums}: ${name}`);
  }
  for (const [name, sha256] of listed) {
    assert.ok(present.includes(name), `${platform} artifact lacks ${name}`);
    assert.equal(await sha256File(join(dir, name)), sha256, `${platform} ${name} does not match ${sums}`);
  }
  for (const name of files) assert.ok(listed.has(name), `${platform} artifact lacks ${name}`);
  return { sums, files, listed };
}

export async function collectArtifacts(downloadRoot, outputDir, version) {
  mkdirSync(outputDir, { recursive: true });
  const collected = [];
  for (const platform of Object.keys(artifactLayout(version))) {
    const dir = join(downloadRoot, `desktop-${platform}-${version}`);
    const { sums, files } = await verifyPlatformArtifact(dir, platform, version);
    for (const name of [...files, sums]) {
      assert.ok(!existsSync(join(outputDir, name)), `artifact file name collides: ${name}`);
      copyFileSync(join(dir, name), join(outputDir, name));
      collected.push(name);
    }
  }
  return collected;
}

export function dryRunSeedKeys() {
  return [...Object.keys(feedFiles('stable')), 'stable/latest.json'];
}

export async function seedDryRun({ r2, fetchBytes }) {
  assert.ok(r2.dryRun, 'Only a dry run seeds a prefix');
  const seeded = [];
  for (const key of dryRunSeedKeys()) {
    const bytes = await fetchBytes(`${r2.publicUrl}/${key}`);
    if (bytes === null) {
      console.log(`[dry-run] customer object is absent, not seeded: ${key}`);
      continue;
    }
    const existing = r2.getFile(key);
    if (existing) {
      assert.ok(readFileSync(existing.path).equals(bytes), `dry-run seed ${key} differs from the customer copy`);
      continue;
    }
    r2.putText(key, bytes);
    seeded.push(key);
  }
  return seeded;
}

async function fetchBytes(url) {
  const response = await fetch(url, { cache: 'no-store', redirect: 'follow' });
  if (response.status === 404) return null;
  assert.ok(response.ok, `Customer read failed: ${response.status} ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

async function main() {
  const [operation, ...args] = process.argv.slice(2);
  if (operation === 'collect') {
    const [downloadRoot, outputDir, version] = args;
    const files = await collectArtifacts(downloadRoot, outputDir, version);
    console.log(`collected ${files.length} files whose SHA256SUMS match their artifacts`);
    return;
  }
  if (operation === 'seed') {
    const [version] = args;
    const target = publicationTarget();
    assertPublishableVersion(target, version);
    const seeded = await seedDryRun({ r2: new R2(target), fetchBytes });
    console.log(`[dry-run] seeded ${seeded.length} customer feed files into ${target.prefix}`);
    return;
  }
  throw new Error('usage: desktop-publication-artifacts.mjs collect <download-root> <output> <version> | seed <version>');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
