import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectDesktopReports } from '../qualification.mjs';

const repository = fileURLToPath(new URL('../../..', import.meta.url));
const script = fileURLToPath(new URL('../qualification.mjs', import.meta.url));

test('actual Vitest shards declare exactly their executed files and together qualify the complete inventory', (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'dnaforge-qualification-shards-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const desktop = path.join(root, 'apps/desktop');
  mkdirSync(path.join(desktop, 'src/nested'), { recursive: true });
  symlinkSync(
    path.join(repository, 'apps/desktop/node_modules'),
    path.join(desktop, 'node_modules'),
    'dir'
  );
  const files = [
    'src/alpha.test.mjs',
    'src/alpha.test.mjs.more.test.mjs',
    'src/beta.test.mjs',
    'src/nested/gamma.test.mjs',
  ];
  for (const file of files)
    writeFileSync(
      path.join(desktop, file),
      `test(${JSON.stringify(file)}, () => expect(2 + 2).toBe(4));\n`
    );
  writeFileSync(
    path.join(desktop, 'package.json'),
    JSON.stringify({ name: 'qualification-shard-fixture', private: true, type: 'module' })
  );
  writeFileSync(
    path.join(desktop, 'vitest.config.mjs'),
    `export default ${JSON.stringify({ test: { globals: true, environment: 'node', include: ['src/**/*.test.mjs'], minWorkers: 1, maxWorkers: 1, fileParallelism: false, pool: 'forks' } })};\n`
  );
  const env = {
    ...process.env,
    PATH: `${path.join(repository, 'apps/desktop/node_modules/.bin')}${path.delimiter}${process.env.PATH}`,
    GIT_AUTHOR_NAME: 'Qualification fixture',
    GIT_AUTHOR_EMAIL: 'qualification@example.invalid',
    GIT_COMMITTER_NAME: 'Qualification fixture',
    GIT_COMMITTER_EMAIL: 'qualification@example.invalid',
  };
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '--quiet');
  git('add', 'apps/desktop');
  const sourceTree = git('write-tree');
  const sourceSha = git('commit-tree', sourceTree, '-m', 'Independent tiny shard fixture');
  git('update-ref', 'HEAD', sourceSha);
  const manifest = {
    version: 1,
    sourceSha,
    sourceTree,
    controlSha: '3'.repeat(40),
    workflowSha: '7'.repeat(40),
    runId: '123456',
    attempt: 1,
    desktopShards: [1, 2],
  };
  const manifestFile = path.join(root, 'manifest.json');
  writeFileSync(manifestFile, JSON.stringify(manifest));
  const invoke = (command, extra = [], label = extra.join('-') || 'all') => {
    const output = path.join(root, `${command}-${label.replaceAll(/[^a-zA-Z0-9._-]/g, '_')}.json`);
    const run = spawnSync(
      process.execPath,
      [script, command, '--root', root, '--manifest', manifestFile, '--out', output, ...extra],
      { cwd: root, encoding: 'utf8', env, timeout: 20000 }
    );
    return { run, output };
  };
  const invokeOk = (command, extra = [], label) => {
    const { run, output } = invoke(command, extra, label);
    assert.equal(run.status, 0, `${run.error ?? ''}\n${run.stdout}\n${run.stderr}`);
    return { data: JSON.parse(readFileSync(output, 'utf8')), output };
  };
  const { data: inventory, output: inventoryFile } = invokeOk('inventory');
  assert.deepEqual(inventory.files, [...files].sort());
  assert.deepEqual(Object.keys(inventory.shards).sort(), ['1', '2']);
  assert.deepEqual(Object.values(inventory.shards).flat().sort(), inventory.files);
  const reports = [1, 2].map(
    (shard) =>
      invokeOk(
        'desktop',
        ['--shard', String(shard), '--inventory', inventoryFile],
        `with-inventory-${shard}`
      ).data
  );
  for (const report of reports) {
    assert.equal(report.result.success, true);
    assert.deepEqual(report.expectedFiles, inventory.shards[String(report.shard)]);
    assert.deepEqual(
      [...report.expectedFiles].sort(),
      report.result.testResults.map((file) => file.name).sort(),
      `Shard ${report.shard} declares files it did not execute`
    );
    assert.equal(report.expectedFiles.length, 2);
  }
  assert.equal(
    reports[0].expectedFiles.some((file) => reports[1].expectedFiles.includes(file)),
    false,
    'Shards overlap'
  );
  assert.deepEqual(reports.flatMap((report) => report.expectedFiles).sort(), inventory.files);
  const qualification = inspectDesktopReports({
    manifest,
    reports,
    expectedFiles: inventory.files,
  });
  assert.equal(qualification.files, 4);
  assert.equal(qualification.passed, 4);
  assert.equal(qualification.shards, 2);

  const legacyInventoryFile = path.join(root, 'legacy-inventory.json');
  const { shards: _omittedShards, ...legacyInventory } = inventory;
  writeFileSync(legacyInventoryFile, JSON.stringify(legacyInventory));
  const fallbackReport = invokeOk(
    'desktop',
    ['--shard', '1', '--inventory', legacyInventoryFile],
    'legacy-fallback-1'
  ).data;
  assert.deepEqual(fallbackReport.expectedFiles, inventory.shards['1']);

  const directReport = invokeOk('desktop', ['--shard', '2'], 'direct-2').data;
  assert.deepEqual(directReport.expectedFiles, inventory.shards['2']);

  const tamperedInventoryFile = path.join(root, 'tampered-inventory.json');
  writeFileSync(
    tamperedInventoryFile,
    JSON.stringify({ ...inventory, shards: { 1: [inventory.files[0]], 2: inventory.shards['2'] } })
  );
  const tampered = invoke(
    'desktop',
    ['--shard', '1', '--inventory', tamperedInventoryFile],
    'tampered-1'
  );
  assert.notEqual(tampered.run.status, 0);

  const affectedManifest = {
    ...manifest,
    desktopShards: [1, 2],
    preflight: {
      draft: false,
      desktopRequired: true,
      desktopSelection: {
        mode: 'affected',
        reason: 'reverse-import-graph',
        files: ['src/alpha.test.mjs', 'src/nested/gamma.test.mjs'],
      },
      typecheckProjects: [],
    },
  };
  const affectedManifestFile = path.join(root, 'affected-manifest.json');
  writeFileSync(affectedManifestFile, JSON.stringify(affectedManifest));
  const invokeManifest = (mFile, command, extra = [], label = 'run') => {
    const output = path.join(root, `${command}-${label.replaceAll(/[^a-zA-Z0-9._-]/g, '_')}.json`);
    const run = spawnSync(
      process.execPath,
      [script, command, '--root', root, '--manifest', mFile, '--out', output, ...extra],
      { cwd: root, encoding: 'utf8', env, timeout: 20000 }
    );
    return { run, output };
  };

  const affectedInvRun = invokeManifest(affectedManifestFile, 'inventory', [], 'affected-inv');
  assert.equal(
    affectedInvRun.run.status,
    0,
    `${affectedInvRun.run.stdout}\n${affectedInvRun.run.stderr}`
  );
  const affectedInventory = JSON.parse(readFileSync(affectedInvRun.output, 'utf8'));
  assert.equal(affectedInventory.selection, 'affected');
  assert.deepEqual(affectedInventory.files, ['src/alpha.test.mjs', 'src/nested/gamma.test.mjs']);
  assert.deepEqual(affectedInventory.shards, {
    1: ['src/alpha.test.mjs'],
    2: ['src/nested/gamma.test.mjs'],
  });

  const affectedReports = [1, 2].map((shard) => {
    const res = invokeManifest(
      affectedManifestFile,
      'desktop',
      ['--shard', String(shard), '--inventory', affectedInvRun.output],
      `affected-shard-${shard}`
    );
    assert.equal(res.run.status, 0, `${res.run.stdout}\n${res.run.stderr}`);
    return JSON.parse(readFileSync(res.output, 'utf8'));
  });
  assert.deepEqual(
    affectedReports[0].result.testResults.map((file) => file.name),
    ['src/alpha.test.mjs']
  );
  assert.deepEqual(
    affectedReports[1].result.testResults.map((file) => file.name),
    ['src/nested/gamma.test.mjs']
  );
  const affectedQualification = inspectDesktopReports({
    manifest: affectedManifest,
    reports: affectedReports,
    expectedFiles: affectedInventory.files,
  });
  assert.equal(affectedQualification.files, 2);
  assert.equal(affectedQualification.passed, 2);
  assert.equal(affectedQualification.shards, 2);

  const undiscoveredManifestFile = path.join(root, 'undiscovered-manifest.json');
  writeFileSync(
    undiscoveredManifestFile,
    JSON.stringify({
      ...affectedManifest,
      preflight: {
        ...affectedManifest.preflight,
        desktopSelection: {
          mode: 'affected',
          reason: 'reverse-import-graph',
          files: ['src/alpha.test.mjs', 'src/nonexistent.test.mjs'],
        },
      },
    })
  );
  assert.notEqual(
    invokeManifest(undiscoveredManifestFile, 'inventory', [], 'undiscovered').run.status,
    0
  );

  assert.notEqual(
    invokeManifest(
      affectedManifestFile,
      'desktop',
      ['--shard', '1', '--inventory', inventoryFile],
      'affected-with-full-inv'
    ).run.status,
    0
  );
  assert.notEqual(
    invokeManifest(
      manifestFile,
      'desktop',
      ['--shard', '1', '--inventory', affectedInvRun.output],
      'full-with-affected-inv'
    ).run.status,
    0
  );
  const tamperedAffectedInv = path.join(root, 'tampered-affected-inv.json');
  writeFileSync(
    tamperedAffectedInv,
    JSON.stringify({
      ...affectedInventory,
      shards: { 1: ['src/alpha.test.mjs'], 2: ['src/alpha.test.mjs'] },
    })
  );
  assert.notEqual(
    invokeManifest(
      affectedManifestFile,
      'desktop',
      ['--shard', '1', '--inventory', tamperedAffectedInv],
      'tampered-affected-1'
    ).run.status,
    0
  );
});

test('affected Vitest execution exits non-zero and writes normalized report when a selected test fails', (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'dnaforge-affected-fail-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const desktop = path.join(root, 'apps/desktop');
  mkdirSync(path.join(desktop, 'src'), { recursive: true });
  symlinkSync(
    path.join(repository, 'apps/desktop/node_modules'),
    path.join(desktop, 'node_modules'),
    'dir'
  );
  writeFileSync(
    path.join(desktop, 'src/alpha.test.mjs'),
    "test('fails', () => expect(1).toBe(2));\n"
  );
  writeFileSync(
    path.join(desktop, 'src/alpha.test.mjs.more.test.mjs'),
    "test('passes', () => expect(1).toBe(1));\n"
  );
  writeFileSync(
    path.join(desktop, 'package.json'),
    JSON.stringify({ name: 'affected-fail-fixture', private: true, type: 'module' })
  );
  writeFileSync(
    path.join(desktop, 'vitest.config.mjs'),
    `export default ${JSON.stringify({ test: { globals: true, environment: 'node', include: ['src/**/*.test.mjs'], minWorkers: 1, maxWorkers: 1, fileParallelism: false, pool: 'forks' } })};\n`
  );
  const env = {
    ...process.env,
    PATH: `${path.join(repository, 'apps/desktop/node_modules/.bin')}${path.delimiter}${process.env.PATH}`,
    GIT_AUTHOR_NAME: 'Qualification fixture',
    GIT_AUTHOR_EMAIL: 'qualification@example.invalid',
    GIT_COMMITTER_NAME: 'Qualification fixture',
    GIT_COMMITTER_EMAIL: 'qualification@example.invalid',
  };
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '--quiet');
  git('add', 'apps/desktop');
  const sourceTree = git('write-tree');
  const sourceSha = git('commit-tree', sourceTree, '-m', 'Affected failure fixture');
  git('update-ref', 'HEAD', sourceSha);
  const manifest = {
    version: 1,
    sourceSha,
    sourceTree,
    controlSha: '3'.repeat(40),
    workflowSha: '7'.repeat(40),
    runId: '123456',
    attempt: 1,
    desktopShards: [1],
    preflight: {
      draft: false,
      desktopRequired: true,
      desktopSelection: {
        mode: 'affected',
        reason: 'reverse-import-graph',
        files: ['src/alpha.test.mjs'],
      },
      typecheckProjects: [],
    },
  };
  const manifestFile = path.join(root, 'manifest.json');
  const inventoryFile = path.join(root, 'inventory.json');
  const reportFile = path.join(root, 'desktop-1.json');
  writeFileSync(manifestFile, JSON.stringify(manifest));
  const invRun = spawnSync(
    process.execPath,
    [script, 'inventory', '--root', root, '--manifest', manifestFile, '--out', inventoryFile],
    { cwd: root, encoding: 'utf8', env, timeout: 20000 }
  );
  assert.equal(invRun.status, 0, `${invRun.stdout}\n${invRun.stderr}`);
  const run = spawnSync(
    process.execPath,
    [
      script,
      'desktop',
      '--root',
      root,
      '--manifest',
      manifestFile,
      '--inventory',
      inventoryFile,
      '--shard',
      '1',
      '--out',
      reportFile,
    ],
    { cwd: root, encoding: 'utf8', env, timeout: 20000 }
  );
  assert.notEqual(run.status, 0);
  const report = JSON.parse(readFileSync(reportFile, 'utf8'));
  assert.equal(report.result.success, false);
  assert.equal(report.result.numFailedTests, 1);
  assert.deepEqual(
    report.result.testResults.map((file) => file.name),
    ['src/alpha.test.mjs']
  );
  assert.throws(() =>
    inspectDesktopReports({
      manifest,
      reports: [report],
      expectedFiles: ['src/alpha.test.mjs'],
    })
  );
});
