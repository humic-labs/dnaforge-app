#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs, { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalDarwinPath } from './request-macos-normal-quit.mjs';

const count = (text, marker) => text.split(marker).length - 1;

function readHistoricalDownloadEvent({ profile, candidateVersion, attemptedAfter, owner }) {
  try {
    if (!/^[0-9a-f]{64}$/u.test(owner ?? '')) return { status: 'unavailable' };
    const canonicalProfile = canonicalDarwinPath(profile);
    const marker = join(profile, '.dnaforge-update-acceptance-owner');
    const databasePath = join(profile, 'dnaforge.db');
    const inspectScope = () => {
      const directory = fs.lstatSync(profile);
      assert.ok(directory.isDirectory() && !directory.isSymbolicLink(), 'owned profile required');
      assert.equal(
        canonicalDarwinPath(fs.realpathSync(profile)),
        canonicalProfile,
        'profile escaped'
      );
      const identities = [{ dev: directory.dev, ino: directory.ino }];
      for (const [index, path] of [
        marker,
        databasePath,
        databasePath + '-wal',
        databasePath + '-shm',
      ].entries()) {
        let stat;
        try {
          stat = fs.lstatSync(path);
        } catch (error) {
          if (index >= 2 && error.code === 'ENOENT') {
            identities.push(null);
            continue;
          }
          throw error;
        }
        assert.ok(
          stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1,
          'owned regular file required'
        );
        assert.equal(
          canonicalDarwinPath(fs.realpathSync(path)),
          canonicalDarwinPath(path),
          'file escaped'
        );
        identities.push({ dev: stat.dev, ino: stat.ino });
      }
      const descriptor = fs.openSync(
        marker,
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
      );
      try {
        const stat = fs.fstatSync(descriptor);
        assert.ok(stat.isFile() && stat.nlink === 1 && stat.size <= 128, 'owner marker invalid');
        assert.equal(stat.dev, identities[1].dev, 'owner marker changed');
        assert.equal(stat.ino, identities[1].ino, 'owner marker changed');
        assert.ok(fs.readFileSync(descriptor, 'utf8').trim() === owner, 'profile owner changed');
      } finally {
        fs.closeSync(descriptor);
      }
      return identities;
    };
    const before = inspectScope();
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
    const database = new DatabaseSync(databasePath, { readOnly: true });
    let row;
    try {
      row = database
        .prepare('SELECT value, updated_at FROM settings WHERE key = ?')
        .get('_downloaded_update_target');
    } finally {
      database.close();
    }
    assert.deepEqual(inspectScope(), before, 'owned database scope changed');
    if (!row) return { status: 'missing' };
    if (row.value !== candidateVersion) return { status: 'different-target' };
    if (!Number.isSafeInteger(row.updated_at)) return { status: 'invalid' };
    if (row.updated_at <= attemptedAfter) return { status: 'stale' };
    return {
      status: 'downloaded',
      version: candidateVersion,
      updatedAt: row.updated_at,
      attemptedAfter,
    };
  } catch {
    return { status: 'unavailable' };
  }
}

export function inspectNativeUpdatePreparation({ bytes, offset, pidAlive, legacyDownload }) {
  assert.ok(Buffer.isBuffer(bytes), 'boot log must be bytes');
  assert.ok(
    Number.isSafeInteger(offset) && offset >= 0 && offset <= bytes.length,
    'invalid offset'
  );
  const suffix = bytes.subarray(offset).toString('utf8');
  if (!pidAlive) return { status: 'fatal', reason: 'process-not-live' };
  if (/failure kind=(?:boot_failure|crash)\b/u.test(suffix)) {
    return { status: 'fatal', reason: 'startup-failure' };
  }
  if (legacyDownload) {
    const { log, candidateVersion } = legacyDownload;
    const boot = suffix
      .split('\n')
      .findLast((line) => line.startsWith('# DNAForge main-boot.log '));
    const predecessorBoot = boot?.endsWith(' version=0.9.7 platform=darwin');
    const downloadMarker = `[AutoUpdater] Update downloaded: ${candidateVersion}`;
    const durableMode = Object.hasOwn(legacyDownload, 'durableEvent');
    const downloaded = durableMode
      ? legacyDownload.durableEvent?.status === 'downloaded'
      : log.split(/\r?\n/u).includes(downloadMarker);
    const result =
      predecessorBoot && downloaded
        ? { status: 'ready', reason: 'historical-download-complete' }
        : { status: 'waiting', reason: 'historical-download-incomplete' };
    return durableMode ? { ...result, downloadEvent: legacyDownload.durableEvent } : result;
  }
  const started = suffix.lastIndexOf('update_native_preparation_started');
  const prepared = suffix.lastIndexOf('update_native_preparation_ready');
  return started >= 0 && prepared > started
    ? { status: 'ready', reason: 'native-preparation-complete' }
    : { status: 'waiting', reason: 'native-preparation-incomplete' };
}

export function inspectStartupBoot({
  bytes,
  offset,
  expectedVersion,
  requireInstanceMarker,
  pidAlive,
  expectedPlatform = 'darwin',
}) {
  assert.ok(Buffer.isBuffer(bytes), 'boot log must be bytes');
  assert.ok(
    Number.isSafeInteger(offset) && offset >= 0 && offset <= bytes.length,
    'invalid offset'
  );
  assert.match(
    expectedVersion,
    /^[0-9]+\.[0-9]+\.[0-9]+(-(?:nightly|rc)\.[0-9]+)?$/u,
    'invalid expected version'
  );
  assert.ok(['darwin', 'win32'].includes(expectedPlatform), 'invalid expected platform');
  const suffix = bytes.subarray(offset).toString('utf8');
  const facts = {
    version: suffix.includes('version=' + expectedVersion + ' platform=' + expectedPlatform),
    instanceCount: count(suffix, 'main_window_instance_created id='),
    windowCount: count(suffix, 'main_window_created'),
    readinessCount: count(suffix, 'renderer_shell_ready load='),
    startupFailure:
      /failure kind=(?:boot_failure|crash)\b/u.test(suffix) ||
      suffix.includes('Attempted to register a second handler'),
    pidAlive,
  };
  if (facts.startupFailure) return { status: 'fatal', reason: 'startup-failure', ...facts };
  if (
    facts.version &&
    facts.windowCount === 1 &&
    facts.readinessCount === 1 &&
    (!requireInstanceMarker || facts.instanceCount === 1) &&
    pidAlive
  ) {
    return { status: 'ready', reason: 'exact-startup', ...facts };
  }
  return {
    status: 'waiting',
    reason: pidAlive ? 'markers-incomplete' : 'process-not-live',
    ...facts,
  };
}

function main() {
  if (process.argv[2] === 'update-preparation') {
    const args = process.argv.slice(2);
    const [
      ,
      path,
      offsetText,
      pidAliveText,
      downloadLogPath,
      candidateVersion,
      ownedProfile,
      attemptedAfterText,
    ] = args;
    const durableMode = args.length > 6;
    if (durableMode) {
      assert.ok(
        args.length === 8 && ownedProfile && downloadLogPath,
        'durable event arguments incomplete'
      );
      assert.ok(
        /^[0-9]+$/u.test(attemptedAfterText ?? '') &&
          Number.isSafeInteger(Number(attemptedAfterText)) &&
          Number(attemptedAfterText) > 0,
        'attempt boundary invalid'
      );
    }
    assert.ok(path, 'boot-log path is required');
    assert.match(offsetText ?? '', /^[0-9]+$/u, 'offset is invalid');
    assert.ok(['0', '1'].includes(pidAliveText), 'PID liveness must be 0 or 1');
    if (downloadLogPath) assert.match(candidateVersion ?? '', /^\d+\.\d+\.\d+(-rc\.\d+)?$/u);
    process.stdout.write(
      JSON.stringify(
        inspectNativeUpdatePreparation({
          bytes: readFileSync(path),
          offset: Number(offsetText),
          pidAlive: pidAliveText === '1',
          legacyDownload: downloadLogPath
            ? {
                log: durableMode ? '' : readFileSync(downloadLogPath, 'utf8'),
                candidateVersion,
                ...(durableMode
                  ? {
                      durableEvent: readHistoricalDownloadEvent({
                        profile: ownedProfile,
                        candidateVersion,
                        attemptedAfter: Number(attemptedAfterText),
                        owner: process.env.PROFILE_OWNER_TOKEN,
                      }),
                    }
                  : {}),
              }
            : undefined,
        })
      ) + '\n'
    );
    return;
  }
  const [path, offsetText, expectedVersion, requireInstanceText, pidAliveText, expectedPlatform] =
    process.argv.slice(2);
  assert.ok(path, 'boot-log path is required');
  assert.match(offsetText ?? '', /^[0-9]+$/u, 'offset is invalid');
  assert.ok(['0', '1'].includes(requireInstanceText), 'instance requirement must be 0 or 1');
  assert.ok(['0', '1'].includes(pidAliveText), 'PID liveness must be 0 or 1');
  const result = inspectStartupBoot({
    bytes: readFileSync(path),
    offset: Number(offsetText),
    expectedVersion,
    requireInstanceMarker: requireInstanceText === '1',
    pidAlive: pidAliveText === '1',
    expectedPlatform,
  });
  process.stdout.write(JSON.stringify(result) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error('::error::' + error.message);
    process.exit(1);
  }
}
