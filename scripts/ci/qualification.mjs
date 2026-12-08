import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const controlRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHA = /^[a-f0-9]{40}$/u;
const ZERO_SHA = '0'.repeat(40);
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const git = (root, ...args) =>
  execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
const write = (file, value) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
};

function sameIdentity(manifest, report) {
  for (const key of ['sourceSha', 'sourceTree', 'controlSha'])
    assert.match(manifest[key], /^[a-f0-9]{40}$/u, `Invalid ${key}`);
  assert.match(manifest.runId, /^\d+$/u, 'Invalid run identity');
  assert.ok(Number.isInteger(manifest.attempt) && manifest.attempt > 0, 'Invalid run attempt');
  for (const key of ['sourceSha', 'sourceTree', 'controlSha', 'runId', 'attempt']) {
    assert.notEqual(manifest[key], undefined, `Missing manifest ${key}`);
    assert.equal(report[key], manifest[key], `Report ${key} differs from candidate`);
  }
}

function unique(values, label) {
  assert.ok(Array.isArray(values) && values.length > 0, `${label} is empty`);
  assert.equal(new Set(values).size, values.length, `${label} contains duplicates`);
  return new Set(values);
}

export function inspectDesktopReports({ manifest, reports, expectedFiles, skipBudget = {} }) {
  const expectedShards = unique(manifest.desktopShards, 'Expected shards');
  const inventory = unique(expectedFiles, 'Desktop inventory');
  assert.equal(reports.length, expectedShards.size, 'Missing desktop shard reports');
  const seenShards = new Set();
  const seenFiles = new Set();
  let passed = 0;
  let skipped = 0;
  const pending = {};
  for (const report of reports) {
    sameIdentity(manifest, report);
    assert.equal(report.kind, 'desktop');
    assert.ok(expectedShards.has(report.shard), 'Unexpected shard');
    assert.ok(!seenShards.has(report.shard), 'Duplicate shard');
    seenShards.add(report.shard);
    assert.equal(report.shards, expectedShards.size, 'Shard count changed');
    const shardFiles = unique(report.expectedFiles, 'Shard inventory');
    const result = report.result;
    assert.equal(result.success, true, 'Desktop tests did not pass');
    assert.equal(result.numFailedTests, 0, 'Failed tests');
    assert.equal(result.numFailedTestSuites, 0, 'Failed suites');
    assert.equal(result.numRuntimeErrorTestSuites ?? 0, 0, 'Runtime errors');
    assert.ok(result.numPassedTests > 0, 'Empty passed test selection');
    assert.ok(Array.isArray(result.testResults), 'Missing test results');
    const observedFiles = new Set();
    let observedPassed = 0;
    let observedPending = 0;
    for (const file of result.testResults) {
      assert.ok(shardFiles.has(file.name), `Undeclared test file ${file.name}`);
      assert.ok(inventory.has(file.name), `Unexpected test file ${file.name}`);
      assert.ok(
        !observedFiles.has(file.name) && !seenFiles.has(file.name),
        `Duplicate test file ${file.name}`
      );
      observedFiles.add(file.name);
      seenFiles.add(file.name);
      assert.notEqual(file.status, 'failed', `Failed test file ${file.name}`);
      assert.ok(
        Array.isArray(file.assertionResults) && file.assertionResults.length > 0,
        `Empty test file ${file.name}`
      );
      let filePending = 0;
      for (const test of file.assertionResults) {
        assert.ok(
          ['passed', 'pending', 'skipped', 'todo', 'disabled'].includes(test.status),
          `Unsettled test ${test.fullName}`
        );
        if (test.status === 'passed') observedPassed += 1;
        else filePending += 1;
      }
      assert.ok(
        filePending <= (skipBudget[file.name] ?? 0),
        `Unexpected skipped tests in ${file.name}`
      );
      if (filePending) pending[file.name] = filePending;
      observedPending += filePending;
    }
    assert.deepEqual(
      [...observedFiles].sort(),
      [...shardFiles].sort(),
      'Shard omitted discovered files'
    );
    assert.equal(observedPassed, result.numPassedTests, 'Passed count differs from assertions');
    assert.equal(
      observedPending,
      (result.numPendingTests ?? 0) + (result.numTodoTests ?? 0),
      'Skipped count differs from assertions'
    );
    assert.equal(
      result.numTotalTests,
      observedPassed + observedPending,
      'Total count differs from assertions'
    );
    passed += observedPassed;
    skipped += observedPending;
  }
  assert.deepEqual([...seenFiles].sort(), [...inventory].sort(), 'Shards omitted discovered files');
  return { files: seenFiles.size, passed, skipped, pending, shards: seenShards.size };
}

export function inspectNativeReports({ manifest, reports, journeys }) {
  const expected = unique(journeys, 'Native journeys');
  assert.equal(reports.length, expected.size, 'Missing native reports');
  const seen = new Set();
  for (const report of reports) {
    sameIdentity(manifest, report);
    assert.equal(report.kind, 'native');
    assert.ok(expected.has(report.journey), 'Unexpected native journey');
    assert.ok(!seen.has(report.journey), 'Duplicate native journey');
    assert.equal(report.status, 'passed', `Native journey failed: ${report.journey}`);
    seen.add(report.journey);
  }
  return { journeys: [...seen].sort() };
}

function jsonFiles(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? jsonFiles(full) : entry.name.endsWith('.json') ? [full] : [];
  });
}

function run(command, args, root, env = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  assert.equal(
    result.status,
    0,
    `${command} failed: ${result.error?.message ?? result.signal ?? result.status}`
  );
}

function normalizeFile(root, filename) {
  const relative = path
    .relative(path.join(root, 'apps/desktop'), path.resolve(filename))
    .replaceAll('\\', '/');
  assert.ok(
    relative.startsWith('src/') || relative.startsWith('../../e2e/helpers/'),
    `Unexpected inventory path ${filename}`
  );
  return relative;
}

export function partitionAffectedInventory({ discoveredFiles, requestedFiles, desktopShards }) {
  const discovered = unique(discoveredFiles, 'Discovered files');
  const requested = unique(requestedFiles, 'Affected desktop selection');
  for (const file of requested) {
    assert.ok(discovered.has(file), `Affected test file not discovered by Vitest: ${file}`);
  }
  const files = [...requested].sort();
  const shardIndices = [...unique(desktopShards, 'Expected shards')];
  assert.ok(files.length >= shardIndices.length, 'Affected selection has fewer files than shards');
  const shards = Object.fromEntries(shardIndices.map((index) => [String(index), []]));
  for (let index = 0; index < files.length; index += 1) {
    const shardIndex = shardIndices[index % shardIndices.length];
    shards[String(shardIndex)].push(files[index]);
  }
  for (const index of shardIndices) {
    shards[String(index)].sort();
    unique(shards[String(index)], `Affected shard ${index}`);
  }
  assert.deepEqual(
    Object.values(shards).flat().sort(),
    files,
    'Affected shard partition differs from inventory'
  );
  return { selection: 'affected', files, shards };
}

export function expectedFilesFromInventory({ manifest, inventory, shard }) {
  assert.equal(inventory?.kind, 'inventory', 'Expected desktop inventory report');
  sameIdentity(manifest, inventory);
  const expectedShards = unique(manifest.desktopShards, 'Expected shards');
  assert.ok(expectedShards.has(shard), 'Unknown shard');
  if (inventory.shards === undefined) return null;
  assert.ok(
    inventory.shards && typeof inventory.shards === 'object' && !Array.isArray(inventory.shards),
    'Invalid inventory shard map'
  );
  const allFiles = unique(inventory.files, 'Desktop inventory');
  assert.deepEqual(
    Object.keys(inventory.shards).sort(),
    [...expectedShards].map(String).sort(),
    'Inventory shards differ from manifest'
  );
  const seenFiles = new Set();
  for (const shardIndex of expectedShards) {
    const shardFiles = unique(
      inventory.shards[String(shardIndex)],
      `Shard ${shardIndex} inventory`
    );
    for (const file of shardFiles) {
      assert.ok(allFiles.has(file), `Unexpected shard inventory file ${file}`);
      assert.ok(!seenFiles.has(file), `Duplicate shard inventory file ${file}`);
      seenFiles.add(file);
    }
  }
  assert.deepEqual(
    [...seenFiles].sort(),
    [...allFiles].sort(),
    'Inventory shards omitted discovered files'
  );
  return [...inventory.shards[String(shard)]].sort();
}

function groupSpecifications(specifications) {
  const groups = new Map();
  for (const spec of specifications) {
    const key = JSON.stringify([spec.project.config.sequence.groupOrder ?? 0, spec.pool]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(spec);
  }
  return [...groups.values()];
}

async function shardSpecifications(ctx, groups, shardSpec) {
  const shardCtx = shardSpec
    ? Object.create(ctx, {
        config: { value: { ...ctx.config, shard: shardSpec }, enumerable: true },
      })
    : ctx;
  const sequencer = new ctx.config.sequence.sequencer(shardCtx);
  return (await Promise.all(groups.map((files) => sequencer.shard(files)))).flat();
}

async function discover(root, { shard, desktopShards } = {}) {
  const desktop = path.join(root, 'apps/desktop');
  const require = createRequire(path.join(desktop, 'package.json'));
  const environment = {
    TEST: 'true',
    VITEST: 'true',
    NODE_ENV: process.env.NODE_ENV ?? 'test',
    DNAFORGE_FULL_ASSEMBLY_CATALOG_TESTS: '1',
  };
  const previous = Object.fromEntries(
    Object.keys(environment).map((key) => [key, process.env[key]])
  );
  const cwd = process.cwd();
  let ctx;
  try {
    Object.assign(process.env, environment);
    process.chdir(desktop);
    const { createVitest } = await import(pathToFileURL(require.resolve('vitest/node')).href);
    ctx = await createVitest('test', { root: desktop, run: true, watch: false, shard });
    const specifications = await ctx.globTestSpecifications();
    const groups = shard || desktopShards ? groupSpecifications(specifications) : null;
    if (shard) {
      const selected = await shardSpecifications(ctx, groups);
      const files = selected.map((spec) => normalizeFile(root, spec.moduleId));
      unique(files, 'Discovered files');
      return { files: files.sort() };
    }
    const files = specifications.map((spec) => normalizeFile(root, spec.moduleId));
    unique(files, 'Discovered files');
    files.sort();
    if (!desktopShards) return { files };
    const shardIndices = [...unique(desktopShards, 'Expected shards')];
    const count = shardIndices.length;
    const shards = {};
    for (const index of shardIndices) {
      const selected = await shardSpecifications(ctx, groups, { index, count });
      const shardFiles = selected.map((spec) => normalizeFile(root, spec.moduleId));
      unique(shardFiles, `Discovered shard ${index}`);
      shards[String(index)] = shardFiles.sort();
    }
    assert.deepEqual(
      Object.values(shards).flat().sort(),
      files,
      'Discovered shard partition differs from inventory'
    );
    return { files, shards };
  } finally {
    try {
      await ctx?.close();
    } finally {
      process.chdir(cwd);
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }
}

export function selectQualificationCoverage({
  eventName,
  ref,
  changed,
  policy,
  selectRequiredWork,
}) {
  if (eventName === 'schedule' || eventName === 'workflow_dispatch') {
    const base = changed.length > 0 ? selectRequiredWork(changed) : { kind: 'code' };
    return {
      ...base,
      nativeRequired: true,
      runFromSourceRequired: true,
      journeys: [...policy.native.journeys],
      reason:
        eventName === 'schedule'
          ? 'Scheduled qualification always runs native journeys and macOS source checks.'
          : 'Manual workflow dispatch always runs native journeys and macOS source checks.',
    };
  }
  if (eventName === 'push' && ref === `refs/heads/${policy.repository.defaultBranch}`) {
    const base = changed.length > 0 ? selectRequiredWork(changed) : { kind: 'code' };
    return {
      ...base,
      nativeRequired: false,
      runFromSourceRequired: false,
      journeys: [],
      nativeReason: 'dev-push-linux-only',
      reason:
        'Development pushes run Linux qualification; macOS native journeys and source checks run on promotions and nightly schedules.',
    };
  }
  return {
    ...selectRequiredWork(changed),
    runFromSourceRequired: true,
  };
}

export function selectStyleBase({
  eventName,
  ref,
  defaultBranch,
  sourceSha,
  baseSha,
  eventBefore,
  runId,
  runs = [],
  isAncestor = () => true,
}) {
  assert.match(sourceSha, SHA, 'Invalid sourceSha');
  assert.match(baseSha, SHA, 'Invalid baseSha');
  const validAncestor = (sha) =>
    typeof sha === 'string' &&
    SHA.test(sha) &&
    sha !== ZERO_SHA &&
    sha !== sourceSha &&
    isAncestor(sha, sourceSha);
  if (eventName === 'push' && ref === `refs/heads/${defaultBranch}`) {
    const currentId = Number(runId);
    const candidates = (Array.isArray(runs) ? runs : [])
      .filter(
        (run) =>
          Number.isFinite(Number(run?.id)) &&
          Number(run.id) < currentId &&
          run.status === 'completed' &&
          typeof run.conclusion === 'string' &&
          !['cancelled', 'skipped', 'startup_failure'].includes(run.conclusion) &&
          (!run.event || run.event === 'push') &&
          (!run.head_branch || run.head_branch === defaultBranch)
      )
      .sort((a, b) => Number(b.id) - Number(a.id));
    for (const run of candidates) {
      if (validAncestor(run.head_sha)) return run.head_sha;
    }
    if (validAncestor(eventBefore)) return eventBefore;
    return baseSha;
  }
  if (
    eventName === 'push' &&
    typeof eventBefore === 'string' &&
    SHA.test(eventBefore) &&
    eventBefore !== ZERO_SHA
  ) {
    return eventBefore;
  }
  return baseSha;
}

function isGitAncestor(root, ancestor, descendant) {
  return (
    spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', ancestor, descendant], {
      stdio: 'ignore',
    }).status === 0
  );
}

function fetchDevPushRuns(repository, defaultBranch) {
  if (
    !/^[\w.-]+\/[\w.-]+$/u.test(repository ?? '') ||
    (!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN)
  )
    return [];
  const result = spawnSync(
    'gh',
    [
      'api',
      `repos/${repository}/actions/workflows/ci.yml/runs?branch=${encodeURIComponent(defaultBranch)}&event=push&per_page=50`,
    ],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );
  if (result.status !== 0) return [];
  try {
    const payload = JSON.parse(result.stdout);
    return Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : [];
  } catch {
    return [];
  }
}

async function runSelectedDesktopFiles(root, expectedFiles, resultFile) {
  const requested = unique(expectedFiles, 'Selected desktop files');
  const desktop = path.join(root, 'apps/desktop');
  const require = createRequire(path.join(desktop, 'package.json'));
  const cwd = process.cwd();
  let ctx;
  try {
    process.chdir(desktop);
    const { createVitest } = await import(pathToFileURL(require.resolve('vitest/node')).href);
    ctx = await createVitest('test', {
      root: desktop,
      run: true,
      watch: false,
      reporters: ['default', 'json'],
      outputFile: { json: path.resolve(resultFile) },
    });
    await ctx.init();
    const specifications = await ctx.globTestSpecifications();
    const selected = specifications.filter((spec) =>
      requested.has(normalizeFile(root, spec.moduleId))
    );
    assert.deepEqual(
      selected.map((spec) => normalizeFile(root, spec.moduleId)).sort(),
      [...requested].sort(),
      'Selected desktop files differ from Vitest discovery'
    );
    await ctx.runTestSpecifications(selected);
  } finally {
    try {
      await ctx?.close();
    } finally {
      process.chdir(cwd);
    }
  }
}

function options(args) {
  const values = {};
  for (let index = 0; index < args.length; index += 2) {
    assert.ok(args[index].startsWith('--') && args[index + 1], `Invalid argument ${args[index]}`);
    values[args[index].slice(2)] = args[index + 1];
  }
  return values;
}

async function main(args) {
  const [command, ...rest] = args;
  const opt = options(rest);
  assert.ok(opt.out, '--out is required');
  const root = path.resolve(opt.root ?? process.cwd());
  if (command === 'plan') {
    const { policy, selectRequiredWork } = await import('./merge-policy.mjs');
    const { ciBranches, ciLane } = await import('./preflight.mjs');
    const event = read(process.env.GITHUB_EVENT_PATH);
    const ownControl = process.env.CI_OWN_CONTROL === 'true';
    const lane = ownControl
      ? 'qualification'
      : ciLane(process.env.GITHUB_EVENT_NAME, event, process.env.GITHUB_REF, ciBranches(policy));
    assert.equal(lane, 'qualification', 'Broad CI is not the development admission lane');
    const sourceSha = git(root, 'rev-parse', 'HEAD');
    assert.equal(sourceSha, process.env.GITHUB_SHA, 'Checkout differs from event candidate');
    const baseSha = opt.base || git(root, 'rev-parse', 'HEAD^1');
    assert.match(baseSha, /^[a-f0-9]{40}$/u);
    const changed = git(root, 'diff', '--name-only', '--no-renames', baseSha, sourceSha)
      .split('\n')
      .filter(Boolean);
    const eventName = process.env.GITHUB_EVENT_NAME;
    const ref = process.env.GITHUB_REF;
    const defaultBranch = policy.repository.defaultBranch;
    const coverage = selectQualificationCoverage({
      eventName,
      ref,
      changed,
      policy,
      selectRequiredWork,
    });
    const styleBaseSha = selectStyleBase({
      eventName,
      ref,
      defaultBranch,
      sourceSha,
      baseSha,
      eventBefore: event?.before,
      runId: process.env.GITHUB_RUN_ID,
      runs:
        eventName === 'push' && ref === `refs/heads/${defaultBranch}`
          ? fetchDevPushRuns(process.env.GITHUB_REPOSITORY, defaultBranch)
          : [],
      isAncestor: (ancestor, descendant) => isGitAncestor(root, ancestor, descendant),
    });
    const manifest = {
      version: 1,
      sourceSha,
      sourceTree: git(root, 'rev-parse', 'HEAD^{tree}'),
      baseSha,
      styleBaseSha,
      controlSha: git(controlRoot, 'rev-parse', 'HEAD'),
      controlRef: ownControl
        ? process.env.GITHUB_WORKFLOW_REF
        : `${policy.repository.name}/${policy.branches[policy.release.sourceBranch].workflow}@${policy.authority.ref}`,
      workflowSha: process.env.GITHUB_WORKFLOW_SHA,
      workflowRef: process.env.GITHUB_WORKFLOW_REF,
      lane,
      runId: process.env.GITHUB_RUN_ID,
      attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
      desktopShards: Array.from({ length: policy.desktop.shards }, (_, i) => i + 1),
      coverage,
      changed,
    };
    assert.match(manifest.controlSha, /^[a-f0-9]{40}$/u);
    assert.match(manifest.workflowSha, /^[a-f0-9]{40}$/u);
    if (ownControl)
      assert.equal(
        manifest.controlSha,
        manifest.workflowSha,
        'Own control differs from the workflow revision'
      );
    assert.equal(
      git(controlRoot, 'rev-parse', 'HEAD'),
      manifest.controlSha,
      'Control checkout differs from the workflow revision'
    );
    assert.ok(
      typeof manifest.controlRef === 'string' && manifest.controlRef.length > 0,
      'Missing workflow reference'
    );
    assert.match(manifest.runId, /^\d+$/u);
    assert.ok(manifest.attempt > 0);
    write(opt.out, manifest);
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `shards=${JSON.stringify(manifest.desktopShards)}\nnative=${manifest.coverage.nativeRequired}\nrun_from_source=${manifest.coverage.runFromSourceRequired}\njourneys=${JSON.stringify(policy.native.journeys)}\nbase=${baseSha}\nstyle_base=${styleBaseSha}\ncontrol=${manifest.controlSha}\n`
      );
    return;
  }
  const manifest = read(opt.manifest);
  if (['inventory', 'desktop', 'desktop-selected', 'bind-native'].includes(command)) {
    assert.equal(git(root, 'rev-parse', 'HEAD'), manifest.sourceSha, 'Source changed');
    assert.equal(git(root, 'rev-parse', 'HEAD^{tree}'), manifest.sourceTree, 'Tree changed');
  }
  if (command === 'inventory') {
    if (manifest.preflight?.desktopSelection?.mode === 'affected') {
      const discovered = await discover(root);
      const partitioned = partitionAffectedInventory({
        discoveredFiles: discovered.files,
        requestedFiles: manifest.preflight.desktopSelection.files,
        desktopShards: manifest.desktopShards,
      });
      return write(opt.out, { ...manifest, kind: 'inventory', ...partitioned });
    }
    const desktopShards =
      Array.isArray(manifest.desktopShards) && manifest.desktopShards.length > 0
        ? manifest.desktopShards
        : null;
    const discovered = await discover(root, { desktopShards });
    return write(opt.out, { ...manifest, kind: 'inventory', selection: 'full', ...discovered });
  }
  if (command === 'desktop-selected') {
    assert.equal(
      manifest.preflight?.desktopSelection?.mode,
      'affected',
      'Selected desktop run requires an affected manifest'
    );
    const shard = Number(opt.shard);
    assert.ok(manifest.desktopShards.includes(shard), 'Unknown shard');
    const inventory = read(opt.inventory);
    assert.equal(
      inventory.selection,
      'affected',
      'Selected desktop run requires an affected inventory'
    );
    const expectedFiles = expectedFilesFromInventory({ manifest, inventory, shard });
    assert.ok(
      Array.isArray(expectedFiles) && expectedFiles.length > 0,
      'Affected inventory is missing shard files'
    );
    await runSelectedDesktopFiles(root, expectedFiles, opt.out);
    return;
  }
  if (command === 'desktop') {
    const shard = Number(opt.shard);
    assert.ok(manifest.desktopShards.includes(shard), 'Unknown shard');
    const shards = manifest.desktopShards.length;
    const inventory = opt.inventory ? read(opt.inventory) : null;
    const manifestAffected = manifest.preflight?.desktopSelection?.mode === 'affected';
    if (manifestAffected) {
      assert.equal(
        inventory?.selection,
        'affected',
        'Affected desktop selection requires an affected inventory'
      );
    } else {
      assert.notEqual(
        inventory?.selection,
        'affected',
        'Unexpected affected inventory for full desktop selection'
      );
    }
    const expectedFiles = manifestAffected
      ? expectedFilesFromInventory({ manifest, inventory, shard })
      : ((inventory ? expectedFilesFromInventory({ manifest, inventory, shard }) : null) ??
        (await discover(root, { shard: `${shard}/${shards}` })).files);
    assert.ok(
      Array.isArray(expectedFiles) && expectedFiles.length > 0,
      'Desktop shard has no expected files'
    );
    const resultFile = path.resolve(opt.out + '.vitest.json');
    mkdirSync(path.dirname(resultFile), { recursive: true });
    let failure;
    try {
      if (manifestAffected) {
        run(
          process.execPath,
          [
            fileURLToPath(import.meta.url),
            'desktop-selected',
            '--root',
            root,
            '--manifest',
            path.resolve(opt.manifest),
            '--inventory',
            path.resolve(opt.inventory),
            '--shard',
            String(shard),
            '--out',
            resultFile,
          ],
          path.join(root, 'apps/desktop'),
          {
            TEST: 'true',
            VITEST: 'true',
            NODE_ENV: process.env.NODE_ENV ?? 'test',
            DNAFORGE_FULL_ASSEMBLY_CATALOG_TESTS: '1',
            DNAFORGE_REQUIRE_MAIN_BUNDLE: '1',
            NODE_OPTIONS: '--max-old-space-size=4096',
          }
        );
      } else {
        run(
          'pnpm',
          [
            'exec',
            'vitest',
            'run',
            `--shard=${shard}/${shards}`,
            '--reporter=default',
            '--reporter=json',
            `--outputFile.json=${resultFile}`,
          ],
          path.join(root, 'apps/desktop'),
          {
            DNAFORGE_FULL_ASSEMBLY_CATALOG_TESTS: '1',
            DNAFORGE_REQUIRE_MAIN_BUNDLE: '1',
            NODE_OPTIONS: '--max-old-space-size=4096',
          }
        );
      }
    } catch (error) {
      failure = error;
    }
    const result = read(resultFile);
    result.testResults = result.testResults.map((file) => ({
      ...file,
      name: normalizeFile(root, file.name),
    }));
    write(opt.out, { ...manifest, kind: 'desktop', shard, shards, expectedFiles, result });
    if (failure) throw failure;
    return;
  }
  if (['bind-native', 'bind-baseline'].includes(command)) {
    const receipt = read(opt.receipt);
    assert.equal(receipt.controlSha, manifest.controlSha, 'Native control revision mismatch');
    assert.equal(
      receipt.workflowSha,
      manifest.workflowSha ?? manifest.controlSha,
      'Native workflow revision mismatch'
    );
    assert.equal(receipt.runId, manifest.runId, 'Native run mismatch');
    assert.equal(Number(receipt.runAttempt), manifest.attempt, 'Native run attempt mismatch');
  }
  if (command === 'bind-native') {
    const receipt = read(opt.receipt);
    assert.equal(receipt.sourceSha, manifest.sourceSha);
    assert.equal(receipt.sourceTree, manifest.sourceTree);
    assert.equal(receipt.status, 'passed');
    return write(opt.out, {
      ...receipt,
      controlSha: manifest.controlSha,
      runId: manifest.runId,
      attempt: manifest.attempt,
    });
  }
  if (command === 'bind-baseline') {
    const receipt = read(opt.receipt);
    assert.equal(receipt.sourceSha, manifest.baseSha, 'Baseline is not the candidate base');
    assert.equal(
      receipt.sourceTree,
      git(root, 'rev-parse', `${manifest.baseSha}^{tree}`),
      'Baseline tree differs from its commit'
    );
    assert.ok(['passed', 'failed'].includes(receipt.status), 'Baseline did not settle');
    return write(opt.out, {
      ...receipt,
      kind: 'baseline-native',
      candidateSha: manifest.sourceSha,
      controlSha: manifest.controlSha,
      runId: manifest.runId,
      attempt: manifest.attempt,
    });
  }
  if (command === 'assess') {
    const needs = JSON.parse(process.env.QUALIFICATION_NEEDS ?? '{}');
    const expectedNeeds =
      opt.kind === 'desktop'
        ? ['plan', 'desktop-build', 'desktop-discovery', 'desktop-tests', 'package-tests']
        : opt.kind === 'native'
          ? ['plan', 'native-journeys']
          : ['plan', 'desktop', 'sidecar', 'run-from-source', 'native', 'controls'];
    assert.deepEqual(
      Object.keys(needs).sort(),
      expectedNeeds.sort(),
      'Unexpected dependency roster'
    );
    const runFromSourceRequired =
      manifest.coverage?.runFromSourceRequired === undefined
        ? true
        : manifest.coverage.runFromSourceRequired;
    assert.equal(
      typeof runFromSourceRequired,
      'boolean',
      'Invalid runFromSourceRequired coverage flag'
    );
    for (const [name, value] of Object.entries(needs)) {
      const allowed =
        (opt.kind === 'native' && name === 'native-journeys' && !manifest.coverage.nativeRequired) ||
        (opt.kind === 'all' && name === 'run-from-source' && !runFromSourceRequired)
          ? 'skipped'
          : 'success';
      assert.equal(value.result, allowed, `${name} did not conclude ${allowed}`);
    }
    const reports = jsonFiles(opt.reports).map(read);
    if (opt.kind === 'desktop') {
      const inventories = reports.filter((report) => report.kind === 'inventory');
      assert.equal(inventories.length, 1, 'Missing or duplicate desktop inventory');
      sameIdentity(manifest, inventories[0]);
      const desktop = inspectDesktopReports({
        manifest,
        reports: reports.filter((report) => report.kind === 'desktop'),
        expectedFiles: inventories[0].files,
        skipBudget: read(path.join(controlRoot, '.ci/desktop-skips.json')).files,
      });
      return write(opt.out, { ...manifest, kind: 'desktop-summary', status: 'passed', desktop });
    }
    if (opt.kind === 'native') {
      const nativeReports = reports.filter((report) => report.kind === 'native');
      const native = manifest.coverage.nativeRequired
        ? inspectNativeReports({
            manifest,
            reports: nativeReports,
            journeys: manifest.coverage.journeys,
          })
        : { journeys: [], reason: manifest.coverage.reason };
      const baseline = reports.filter((report) => report.kind === 'baseline-native');
      if (manifest.coverage.nativeRequired) {
        assert.deepEqual(
          baseline.map((report) => report.journey).sort(),
          [...manifest.coverage.journeys].sort(),
          'Missing or duplicate baseline journeys'
        );
        for (const report of baseline) {
          assert.equal(report.sourceSha, manifest.baseSha);
          assert.equal(report.candidateSha, manifest.sourceSha);
          for (const key of ['controlSha', 'runId', 'attempt'])
            assert.equal(report[key], manifest[key], `Baseline ${key} mismatch`);
          assert.ok(['passed', 'failed'].includes(report.status), 'Baseline did not settle');
        }
        native.baseline = baseline.map(({ journey, sourceSha, sourceTree, status }) => ({
          journey,
          sourceSha,
          sourceTree,
          status,
        }));
        native.comparison = baseline.every(({ status }) => status === 'passed')
          ? 'both-pass'
          : 'baseline-failure-needs-classification';
      }
      if (!manifest.coverage.nativeRequired)
        assert.equal(nativeReports.length, 0, 'Unexpected native results for documented exclusion');
      return write(opt.out, { ...manifest, kind: 'native-summary', status: 'passed', native });
    }
    assert.equal(opt.kind, 'all');
    const summary = {};
    for (const kind of ['desktop', 'native']) {
      const matches = reports.filter((report) => report.kind === `${kind}-summary`);
      assert.equal(matches.length, 1, `Missing ${kind} summary`);
      sameIdentity(manifest, matches[0]);
      assert.equal(matches[0].status, 'passed');
      summary[kind] = matches[0][kind];
    }
    return write(opt.out, {
      ...manifest,
      kind: 'qualification',
      status: 'passed',
      ...summary,
      needs,
    });
  }
  throw new Error(`Unknown command ${command}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
