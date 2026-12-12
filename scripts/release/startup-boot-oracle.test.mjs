import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { inspectNativeUpdatePreparation, inspectStartupBoot } from './startup-boot-oracle.mjs';

test('native installation waits for preparation after the archive download', () => {
  const downloaded = Buffer.from(
    'version=0.9.16 platform=darwin\nupdate_native_preparation_started\n'
  );
  const inspectPreparation = (bytes, overrides = {}) =>
    inspectNativeUpdatePreparation({ bytes, offset: 0, pidAlive: true, ...overrides });
  assert.equal(inspectPreparation(downloaded).status, 'waiting');
  const prepared = Buffer.concat([
    downloaded,
    Buffer.from('update_native_preparation_ready duration_ms=23000\n'),
  ]);
  assert.equal(inspectPreparation(prepared).status, 'ready');
  assert.equal(inspectPreparation(prepared, { offset: prepared.length }).status, 'waiting');
  assert.equal(inspectPreparation(Buffer.concat([prepared, downloaded])).status, 'waiting');
  assert.equal(inspectPreparation(prepared, { pidAlive: false }).status, 'fatal');
  assert.equal(
    inspectPreparation(Buffer.from('update_native_preparation_ready duration_ms=1\n')).status,
    'waiting'
  );
  assert.equal(
    inspectPreparation(
      Buffer.concat([prepared, Buffer.from('failure kind=crash error_class=uncaught_exception\n')])
    ).status,
    'fatal'
  );
});

const ready = (version = '0.9.1') =>
  Buffer.from(
    [
      'version=' + version + ' platform=darwin',
      'main_window_instance_created id=1',
      'main_window_created',
      'renderer_shell_ready load=1',
    ].join('\n')
  );

const inspect = (bytes, overrides = {}) =>
  inspectStartupBoot({
    bytes,
    offset: 0,
    expectedVersion: '0.9.1',
    requireInstanceMarker: true,
    pidAlive: true,
    ...overrides,
  });

test('Windows acceptance requires its own complete live startup and rejects another platform', () => {
  const windows = Buffer.from(ready().toString().replace('platform=darwin', 'platform=win32'));
  assert.equal(inspect(windows, { expectedPlatform: 'win32' }).status, 'ready');
  assert.equal(inspect(ready(), { expectedPlatform: 'win32' }).status, 'waiting');
  assert.equal(inspect(windows, { expectedPlatform: 'win32', pidAlive: false }).status, 'waiting');
  const noRenderer = Buffer.from(windows.toString().replace('renderer_shell_ready load=1', ''));
  assert.equal(inspect(noRenderer, { expectedPlatform: 'win32' }).status, 'waiting');
});

test('accepts release-candidate and nightly prerelease versions and rejects other suffixes', () => {
  assert.equal(inspect(ready('0.10.4-rc.3'), { expectedVersion: '0.10.4-rc.3' }).status, 'ready');
  assert.equal(inspect(ready('0.10.4'), { expectedVersion: '0.10.4-rc.3' }).status, 'waiting');
  assert.equal(
    inspect(ready('0.10.4-nightly.7'), { expectedVersion: '0.10.4-nightly.7' }).status,
    'ready'
  );
  for (const expectedVersion of ['0.10.4-beta.1', '0.10.4-rc', 'v0.10.4'])
    assert.throws(() => inspect(ready(), { expectedVersion }), /invalid expected version/);
});

test('accepts only one complete post-offset startup from the expected live candidate', () => {
  assert.equal(inspect(ready()).status, 'ready');
  assert.equal(inspect(ready(), { pidAlive: false }).status, 'waiting');
  assert.equal(inspect(ready('0.9.0')).status, 'waiting');
  for (const marker of [
    'main_window_instance_created id=1',
    'main_window_created',
    'renderer_shell_ready load=1',
  ]) {
    assert.equal(inspect(Buffer.from(ready().toString().replace(marker, ''))).status, 'waiting');
    assert.equal(
      inspect(Buffer.from(ready().toString() + '\n' + marker)).status,
      'waiting',
      marker
    );
  }
});

test('ignores stale pre-offset success and fails on post-offset fatal signatures', () => {
  const stale = ready();
  const incomplete = Buffer.from('version=0.9.1 platform=darwin\nmain_window_created\n');
  const bytes = Buffer.concat([stale, Buffer.from('\n---new-launch---\n'), incomplete]);
  assert.equal(inspect(bytes, { offset: stale.length + 1 }).status, 'waiting');

  for (const fatal of [
    'failure kind=boot_failure error_class=startup_error',
    'failure kind=boot_failure error_class=schema_init_failed',
    'failure kind=crash error_class=render_crashed',
    'failure kind=crash error_class=uncaught_exception',
    'failure kind=crash error_class=unhandled_rejection',
    "Attempted to register a second handler for 'startup:getState'",
  ]) {
    assert.equal(inspect(Buffer.from(ready().toString() + '\n' + fatal)).status, 'fatal');
  }
});

function historicalEventFixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'historical-event-boundary-')));
  const profile = join(root, 'profile');
  fs.mkdirSync(profile);
  const owner = 'ab'.repeat(32);
  const marker = join(profile, '.dnaforge-update-acceptance-owner');
  fs.writeFileSync(marker, owner);
  const databasePath = join(profile, 'dnaforge.db');
  let database = new DatabaseSync(databasePath);
  database.exec('PRAGMA journal_mode=WAL');
  database.exec(
    'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)'
  );
  database
    .prepare('INSERT INTO settings VALUES (?, ?, ?)')
    .run('_downloaded_update_target', '0.10.0', 2000);
  database
    .prepare('INSERT INTO settings VALUES (?, ?, ?)')
    .run('unrelated', 'PRIVATE_OWNED_FIXTURE_VALUE', 1);
  const boot = join(root, 'main-boot.log');
  fs.writeFileSync(boot, '# DNAForge main-boot.log version=0.9.7 platform=darwin\n');
  const log = join(root, 'updater.log');
  fs.writeFileSync(log, '[AutoUpdater] Update downloaded: 0.10.0\n');
  t.after(() => {
    database?.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    profile,
    owner,
    marker,
    databasePath,
    database,
    boot,
    log,
    closeDatabase: () => {
      database.close();
      database = undefined;
    },
  };
}

function inspectHistoricalEvent(
  fixture,
  { profile = fixture.profile, owner = fixture.owner } = {}
) {
  const env = { ...process.env };
  if (owner === undefined) delete env.PROFILE_OWNER_TOKEN;
  else env.PROFILE_OWNER_TOKEN = owner;
  const result = spawnSync(
    process.execPath,
    [
      'scripts/release/startup-boot-oracle.mjs',
      'update-preparation',
      fixture.boot,
      '0',
      '1',
      fixture.log,
      '0.10.0',
      profile,
      '1000',
    ],
    { encoding: 'utf8', timeout: 8000, env }
  );
  assert.equal(result.error, undefined);
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!(result.stdout + result.stderr).includes(fixture.owner));
  assert.ok(!(result.stdout + result.stderr).includes('PRIVATE_OWNED_FIXTURE_VALUE'));
  return JSON.parse(result.stdout);
}

test('durable historical observation reads an active WAL database without changing its rows or payload', (t) => {
  const fixture = historicalEventFixture(t);
  const before = fixture.database.prepare('SELECT * FROM settings ORDER BY key').all();
  const databaseBytes = fs.readFileSync(fixture.databasePath);
  const walBytes = fs.readFileSync(fixture.databasePath + '-wal');
  const result = inspectHistoricalEvent(fixture);
  assert.equal(result.status, 'ready');
  assert.equal(result.downloadEvent.version, '0.10.0');
  assert.equal(result.downloadEvent.updatedAt, 2000);
  assert.equal(result.downloadEvent.attemptedAfter, 1000);
  assert.deepEqual(fixture.database.prepare('SELECT * FROM settings ORDER BY key').all(), before);
  assert.deepEqual(fs.readFileSync(fixture.databasePath), databaseBytes);
  assert.deepEqual(fs.readFileSync(fixture.databasePath + '-wal'), walBytes);
});

for (const mode of [
  'marker-symlink',
  'marker-hardlink',
  'database-hardlink',
  'wal-symlink',
  'wal-hardlink',
  'shm-symlink',
  'ancestor-symlink',
  'missing-owner',
  'malformed-database',
  'unsafe-timestamp',
]) {
  test(`durable historical observation refuses ${mode} even with a matching old log`, (t) => {
    const fixture = historicalEventFixture(t);
    let profile = fixture.profile;
    if (mode === 'missing-owner') {
      fs.unlinkSync(fixture.marker);
    } else if (mode === 'ancestor-symlink') {
      const alias = join(fixture.root, 'alias');
      fs.symlinkSync(fixture.root, alias);
      profile = join(alias, 'profile');
    } else if (mode === 'malformed-database') {
      fixture.closeDatabase();
      fs.writeFileSync(fixture.databasePath, 'PRIVATE_OWNED_FIXTURE_VALUE');
    } else if (mode === 'unsafe-timestamp') {
      fixture.database
        .prepare('UPDATE settings SET updated_at = ? WHERE key = ?')
        .run(9223372036854775807n, '_downloaded_update_target');
    } else {
      const path = mode.startsWith('marker')
        ? fixture.marker
        : mode.startsWith('wal')
          ? fixture.databasePath + '-wal'
          : mode.startsWith('shm')
            ? fixture.databasePath + '-shm'
            : fixture.databasePath;
      const outside = join(fixture.root, 'outside');
      if (mode === 'wal-symlink' || mode === 'shm-symlink') {
        const bytes = fs.readFileSync(path);
        fixture.closeDatabase();
        fs.writeFileSync(path, bytes, { flag: 'wx' });
      }
      if (mode.endsWith('hardlink')) fs.linkSync(path, outside);
      else {
        fs.renameSync(path, outside);
        fs.symlinkSync(outside, path);
      }
    }
    const result = inspectHistoricalEvent(fixture, { profile });
    assert.notEqual(result.status, 'ready');
    assert.equal(result.downloadEvent.version, undefined);
  });
}
