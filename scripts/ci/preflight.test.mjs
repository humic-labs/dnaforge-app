import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { assessPreflight, classifyPath, selectPreflightWork } from './preflight.mjs';

const preflightScript = fileURLToPath(new URL('./preflight.mjs', import.meta.url));
const affectedScript = fileURLToPath(new URL('./affected-desktop-tests.mjs', import.meta.url));
const qualificationScript = fileURLToPath(new URL('./qualification.mjs', import.meta.url));
const mergePolicyPath = fileURLToPath(new URL('../../.ci/merge-policy.json', import.meta.url));

const projects = [
  {
    name: '@waypoint/desktop',
    path: 'apps/desktop',
    dependencies: ['@waypoint/core'],
    typecheck: true,
    test: true,
  },
  {
    name: '@waypoint/core',
    path: 'packages/core/example',
    dependencies: [],
    typecheck: true,
    test: true,
  },
  {
    name: '@waypoint/other',
    path: 'packages/core/other',
    dependencies: ['@waypoint/core'],
    typecheck: true,
    test: true,
  },
  {
    name: '@waypoint/no-test',
    path: 'packages/core/no-test',
    dependencies: [],
    typecheck: true,
    test: false,
  },
];

const policy = { desktop: { shards: 4 } };

test('classifyPath routes Rust, Python, docs, desktop, packages, globals, and unknowns accurately', () => {
  for (const file of [
    'tools/broad-raster/src/lib.rs',
    'tools/dna-indexer/src/main.rs',
    'Cargo.toml',
    'Cargo.lock',
    'apps/desktop/scripts/build-helpers.cjs',
    '.github/workflows/rust-helpers.yml',
  ]) {
    assert.equal(classifyPath(file, projects), 'rust', file);
  }
  for (const file of [
    'apps/api/src/main.py',
    'packages/annotation/src/annotate.py',
    '.python-version',
    'scripts/ci-setup-secure-python.mjs',
    '.ci/python-runtime-security.json',
  ]) {
    assert.equal(classifyPath(file, projects), 'python', file);
  }
  assert.equal(classifyPath('docs/guide.md', projects), 'doc');
  assert.equal(classifyPath('README.md', projects), 'doc');
  assert.equal(classifyPath('LICENSE', projects), 'doc');
  assert.equal(classifyPath('apps/desktop/src/App.tsx', projects), 'desktop');
  assert.equal(classifyPath('packages/core/example/src/index.ts', projects), 'package');
  assert.equal(classifyPath('pnpm-lock.yaml', projects), 'global');
  assert.equal(classifyPath('.github/workflows/pr-preflight.yml', projects), 'global');
  assert.equal(classifyPath('unexpected/new-file.txt', projects), 'unknown');
});

test('selectPreflightWork scopes Rust, Python, controls, packages, and affected desktop tests', (t) => {
  const rust = selectPreflightWork(['tools/broad-raster/src/lib.rs'], projects, { policy });
  assert.equal(rust.rustRequired, true);
  assert.equal(rust.pythonRequired, false);
  assert.equal(rust.desktopRequired, false);
  assert.deepEqual(rust.packagesRequired, []);
  assert.deepEqual(rust.typecheckProjects, []);
  assert.equal(rust.desktopSelection.mode, 'none');

  const python = selectPreflightWork(['packages/annotation/src/annotate.py'], projects, { policy });
  assert.equal(python.pythonRequired, true);
  assert.equal(python.rustRequired, false);
  assert.equal(python.desktopRequired, false);
  assert.deepEqual(python.packagesRequired, []);
  assert.deepEqual(python.typecheckProjects, []);

  const pyControl = selectPreflightWork(['.ci/python-runtime-security.json'], projects, { policy });
  assert.equal(pyControl.pythonRequired, true);
  assert.equal(pyControl.controlsRequired, true);
  assert.equal(pyControl.desktopRequired, false);

  const buildHelpers = selectPreflightWork(['apps/desktop/scripts/build-helpers.cjs'], projects, {
    policy,
  });
  assert.equal(buildHelpers.rustRequired, true);
  assert.equal(buildHelpers.controlsRequired, true);
  assert.equal(buildHelpers.desktopRequired, true);
  assert.equal(buildHelpers.desktopSelection.mode, 'full');
  assert.deepEqual(buildHelpers.typecheckProjects, ['@waypoint/desktop']);

  const rustWorkflow = selectPreflightWork(['.github/workflows/rust-helpers.yml'], projects, {
    policy,
  });
  assert.equal(rustWorkflow.rustRequired, true);
  assert.equal(rustWorkflow.controlsRequired, true);
  assert.equal(rustWorkflow.desktopRequired, true);
  assert.equal(rustWorkflow.desktopSelection.mode, 'full');

  const preflightWorkflow = selectPreflightWork(['.github/workflows/pr-preflight.yml'], projects, {
    policy,
  });
  assert.equal(preflightWorkflow.rustRequired, true);
  assert.equal(preflightWorkflow.pythonRequired, true);
  assert.equal(preflightWorkflow.controlsRequired, true);
  assert.equal(preflightWorkflow.desktopRequired, true);

  const autoProfile = selectPreflightWork(
    ['apps/desktop/src/main/automation-profile.cjs'],
    projects,
    { policy }
  );
  assert.equal(autoProfile.controlsRequired, true);
  assert.equal(autoProfile.desktopRequired, true);

  const root = mkdtempSync(path.join(tmpdir(), 'dnaforge-preflight-selection-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (rel, content) => {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  write(
    'packages/core/example/package.json',
    JSON.stringify({ name: '@waypoint/core', main: './src/index.ts' })
  );
  write('packages/core/example/src/index.ts', 'export const core = 1;\n');
  write(
    'packages/core/example/src/index.test.ts',
    "import { core } from './index';\nexport { core };\n"
  );
  write('apps/desktop/src/leaf.ts', 'export const leaf = 1;\n');
  write('apps/desktop/src/leaf.test.ts', "import { leaf } from './leaf';\nexport { leaf };\n");

  const pkgTestOnly = selectPreflightWork(['packages/core/example/src/index.test.ts'], projects, {
    root,
    policy,
  });
  assert.equal(pkgTestOnly.desktopRequired, false);
  assert.deepEqual(pkgTestOnly.desktopSelection, {
    mode: 'none',
    reason: 'package-test-only',
    files: [],
  });
  assert.deepEqual(pkgTestOnly.desktopShards, []);
  assert.deepEqual(pkgTestOnly.packagesRequired, ['packages/core/example', 'packages/core/other']);

  const affectedDesktop = selectPreflightWork(['apps/desktop/src/leaf.ts'], projects, {
    root,
    policy,
  });
  assert.equal(affectedDesktop.desktopRequired, true);
  assert.deepEqual(affectedDesktop.desktopSelection, {
    mode: 'affected',
    reason: 'reverse-import-graph',
    files: ['src/leaf.test.ts'],
  });
  assert.deepEqual(affectedDesktop.desktopShards, [1]);
  assert.deepEqual(affectedDesktop.packagesRequired, []);
});

function preflightFixture({
  roster = 'extended',
  rustRequired = false,
  pythonRequired = false,
  desktopRequired = true,
  desktopMode = 'affected',
  draft = false,
  packagesRequired = [],
} = {}) {
  const identity = {
    sourceSha: '1'.repeat(40),
    sourceTree: '2'.repeat(40),
    baseSha: '3'.repeat(40),
    controlSha: '3'.repeat(40),
    controlRef: 'humic-labs/dnaforge-app/.github/workflows/pr-preflight.yml@refs/heads/dev',
    runId: '42',
    attempt: 1,
  };
  const file = 'src/leaf.test.ts';
  const manifest = {
    ...identity,
    desktopShards: desktopRequired ? [1] : [],
    preflight: {
      draft,
      desktopRequired,
      desktopSelection: desktopRequired
        ? desktopMode === 'affected'
          ? { mode: 'affected', reason: 'reverse-import-graph', files: [file] }
          : { mode: 'full', reason: 'global-or-non-desktop-config', files: null }
        : { mode: 'none', reason: 'not-required', files: [] },
      rustRequired,
      pythonRequired,
      packagesRequired,
      typecheckProjects: ['@waypoint/desktop'],
    },
  };
  const effectiveDesktop = !draft && desktopRequired;
  const needs = {
    plan: { result: 'success' },
    syntax: { result: 'success' },
    controls: { result: 'success' },
    typecheck: { result: draft ? 'skipped' : 'success' },
    'desktop-discovery': { result: effectiveDesktop ? 'success' : 'skipped' },
    'desktop-tests': { result: effectiveDesktop ? 'success' : 'skipped' },
    ...(roster === 'extended'
      ? {
          'rust-tests': { result: !draft && rustRequired ? 'success' : 'skipped' },
          'python-tests': { result: !draft && pythonRequired ? 'success' : 'skipped' },
        }
      : {}),
  };
  const reports = [
    { ...identity, kind: 'syntax', status: 'passed', files: ['apps/desktop/src/leaf.ts'] },
  ];
  if (!draft) {
    reports.push({
      ...identity,
      kind: 'typecheck',
      status: 'passed',
      projects: ['@waypoint/desktop'],
      packages: packagesRequired,
    });
  }
  if (effectiveDesktop) {
    reports.push({
      ...identity,
      kind: 'inventory',
      selection: desktopMode,
      files: [file],
      shards: { 1: [file] },
    });
    reports.push({
      ...identity,
      kind: 'desktop',
      shard: 1,
      shards: 1,
      expectedFiles: [file],
      result: {
        success: true,
        numFailedTests: 0,
        numFailedTestSuites: 0,
        numPassedTests: 1,
        numPendingTests: 0,
        numTodoTests: 0,
        numTotalTests: 1,
        testResults: [
          {
            name: file,
            status: 'passed',
            assertionResults: [{ status: 'passed', fullName: 'leaf works' }],
          },
        ],
      },
    });
  }
  return { manifest, needs, reports, skipBudget: {} };
}

test('assessPreflight accepts both legacy 6-key and extended 8-key rosters and verifies rust/python/affected bounds', () => {
  assert.equal(assessPreflight(preflightFixture({ roster: 'legacy' })).status, 'passed');
  assert.equal(
    assessPreflight(preflightFixture({ roster: 'legacy', desktopRequired: false })).status,
    'passed'
  );
  assert.equal(
    assessPreflight(
      preflightFixture({
        roster: 'legacy',
        rustRequired: true,
        pythonRequired: true,
        draft: true,
      })
    ).status,
    'passed'
  );
  assert.equal(assessPreflight(preflightFixture({ roster: 'extended' })).status, 'passed');
  assert.equal(
    assessPreflight(
      preflightFixture({
        roster: 'extended',
        rustRequired: true,
        pythonRequired: false,
        desktopRequired: false,
      })
    ).status,
    'passed'
  );
  assert.equal(
    assessPreflight(
      preflightFixture({
        roster: 'extended',
        rustRequired: false,
        pythonRequired: true,
        desktopRequired: false,
      })
    ).status,
    'passed'
  );
  assert.equal(
    assessPreflight(
      preflightFixture({
        roster: 'extended',
        rustRequired: true,
        pythonRequired: true,
        draft: true,
      })
    ).status,
    'passed'
  );
  assert.equal(
    assessPreflight(
      preflightFixture({
        roster: 'extended',
        desktopRequired: false,
        packagesRequired: ['packages/core/example'],
      })
    ).status,
    'passed'
  );
});

for (const [name, setup] of [
  [
    'skipped required rust-tests',
    () => {
      const f = preflightFixture({
        roster: 'extended',
        rustRequired: true,
        desktopRequired: false,
      });
      f.needs['rust-tests'].result = 'skipped';
      return f;
    },
  ],
  [
    'unexpectedly executed unselected rust-tests',
    () => {
      const f = preflightFixture({ roster: 'extended', rustRequired: false });
      f.needs['rust-tests'].result = 'success';
      return f;
    },
  ],
  [
    'skipped required python-tests',
    () => {
      const f = preflightFixture({
        roster: 'extended',
        pythonRequired: true,
        desktopRequired: false,
      });
      f.needs['python-tests'].result = 'skipped';
      return f;
    },
  ],
  [
    'unexpectedly executed unselected python-tests',
    () => {
      const f = preflightFixture({ roster: 'extended', pythonRequired: false });
      f.needs['python-tests'].result = 'success';
      return f;
    },
  ],
  [
    'legacy 6-key roster when non-draft rust-tests is required',
    () =>
      preflightFixture({
        roster: 'legacy',
        rustRequired: true,
        pythonRequired: false,
        desktopRequired: false,
      }),
  ],
  [
    'legacy 6-key roster when non-draft python-tests is required',
    () =>
      preflightFixture({
        roster: 'legacy',
        rustRequired: false,
        pythonRequired: true,
        desktopRequired: false,
      }),
  ],
  [
    'legacy 6-key roster when non-draft rust-tests and python-tests are required',
    () =>
      preflightFixture({
        roster: 'legacy',
        rustRequired: true,
        pythonRequired: true,
        desktopRequired: false,
      }),
  ],
  [
    'partial 7-key roster missing python-tests',
    () => {
      const f = preflightFixture({ roster: 'extended' });
      delete f.needs['python-tests'];
      return f;
    },
  ],
  [
    'unexpected extra job key',
    () => {
      const f = preflightFixture({ roster: 'extended' });
      f.needs['extra-job'] = { result: 'success' };
      return f;
    },
  ],
  [
    'affected inventory selection tampered to full',
    () => {
      const f = preflightFixture({ roster: 'extended', desktopMode: 'affected' });
      f.reports.find((r) => r.kind === 'inventory').selection = 'full';
      return f;
    },
  ],
  [
    'affected inventory dropped planned file',
    () => {
      const f = preflightFixture({ roster: 'extended', desktopMode: 'affected' });
      f.manifest.preflight.desktopSelection.files.push('src/other.test.ts');
      return f;
    },
  ],
  [
    'typecheck report omitted required package tests',
    () => {
      const f = preflightFixture({
        roster: 'extended',
        desktopRequired: false,
        packagesRequired: ['packages/core/example'],
      });
      f.reports.find((r) => r.kind === 'typecheck').packages = [];
      return f;
    },
  ],
]) {
  test(`assessPreflight rejects ${name}`, () => {
    assert.throws(() => assessPreflight(setup()));
  });
}

test('preflight plan emits extended GitHub outputs for affected desktop changes', (t) => {
  const workDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'dnaforge-preflight-plan-')));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));
  const repoRoot = path.join(workDir, 'repo');
  const write = (root, rel, content) => {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  const git = (root, ...args) =>
    execFileSync(
      'git',
      [
        '-C',
        root,
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        ...args,
      ],
      { encoding: 'utf8' }
    ).trim();

  write(repoRoot, 'pnpm-workspace.yaml', "packages:\n  - 'apps/*'\n");
  write(repoRoot, 'package.json', JSON.stringify({ name: 'fixture-root', private: true }));
  write(
    repoRoot,
    'apps/desktop/package.json',
    JSON.stringify({
      name: '@waypoint/desktop',
      private: true,
      scripts: { typecheck: 'tsc --noEmit' },
    })
  );
  write(repoRoot, 'apps/desktop/src/leaf.ts', 'export const leaf = 1;\n');
  write(
    repoRoot,
    'apps/desktop/src/leaf.test.ts',
    "import { leaf } from './leaf';\nexport { leaf };\n"
  );
  write(repoRoot, 'apps/desktop/src/other.test.ts', 'export const other = 1;\n');
  write(repoRoot, '.ci/merge-policy.json', readFileSync(mergePolicyPath, 'utf8'));
  write(repoRoot, 'scripts/ci/preflight.mjs', readFileSync(preflightScript, 'utf8'));
  write(repoRoot, 'scripts/ci/affected-desktop-tests.mjs', readFileSync(affectedScript, 'utf8'));
  write(repoRoot, 'scripts/ci/qualification.mjs', readFileSync(qualificationScript, 'utf8'));

  git(repoRoot, 'init', '--quiet');
  git(repoRoot, 'add', '.');
  git(repoRoot, 'commit', '-m', 'base');
  const baseSha = git(repoRoot, 'rev-parse', 'HEAD');

  const controlRoot = path.join(workDir, 'control');
  execFileSync('git', ['clone', '--quiet', repoRoot, controlRoot]);

  write(repoRoot, 'apps/desktop/src/leaf.ts', 'export const leaf = 2;\n');
  git(repoRoot, 'add', 'apps/desktop/src/leaf.ts');
  git(repoRoot, 'commit', '-m', 'update leaf');
  const candidateSha = git(repoRoot, 'rev-parse', 'HEAD');

  const eventPath = path.join(workDir, 'event.json');
  const outputPath = path.join(workDir, 'github-output.txt');
  const manifestOut = path.join(workDir, 'manifest.json');
  writeFileSync(
    eventPath,
    JSON.stringify({ pull_request: { base: { ref: 'dev' }, draft: false } })
  );
  writeFileSync(outputPath, '');

  const stubBin = path.join(workDir, 'bin');
  mkdirSync(stubBin, { recursive: true });
  const stubPnpm = path.join(stubBin, 'pnpm');
  writeFileSync(
    stubPnpm,
    `#!${process.execPath}\n` +
      `const args = process.argv.slice(2);\n` +
      `if (args.join(' ') !== '-r list --depth -1 --json') {\n` +
      `  console.error('unexpected pnpm args:', args);\n` +
      `  process.exit(2);\n` +
      `}\n` +
      `process.stdout.write(JSON.stringify([\n` +
      `  { name: 'fixture-root', path: ${JSON.stringify(repoRoot)} },\n` +
      `  { name: '@waypoint/desktop', path: ${JSON.stringify(path.join(repoRoot, 'apps/desktop'))} },\n` +
      `]));\n`
  );
  chmodSync(stubPnpm, 0o755);

  const run = spawnSync(
    process.execPath,
    [
      path.join(controlRoot, 'scripts/ci/preflight.mjs'),
      'plan',
      '--root',
      repoRoot,
      '--base',
      baseSha,
      '--out',
      manifestOut,
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${stubBin}${path.delimiter}${process.env.PATH ?? ''}`,
        GITHUB_SHA: candidateSha,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_REF: 'refs/pull/1/merge',
        GITHUB_WORKFLOW_SHA: baseSha,
        GITHUB_WORKFLOW_REF:
          'humic-labs/dnaforge-app/.github/workflows/pr-preflight.yml@refs/heads/dev',
        GITHUB_RUN_ID: '999',
        GITHUB_RUN_ATTEMPT: '1',
        GITHUB_OUTPUT: outputPath,
      },
    }
  );
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const manifest = JSON.parse(readFileSync(manifestOut, 'utf8'));
  assert.equal(manifest.preflight.desktopRequired, true);
  assert.equal(manifest.preflight.desktopSelection.mode, 'affected');
  assert.deepEqual(manifest.preflight.desktopSelection.files, ['src/leaf.test.ts']);
  assert.deepEqual(manifest.desktopShards, [1]);
  const outputs = Object.fromEntries(
    readFileSync(outputPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => {
        const idx = line.indexOf('=');
        return [line.slice(0, idx), line.slice(idx + 1)];
      })
  );
  assert.equal(outputs.draft, 'false');
  assert.equal(outputs.desktop, 'true');
  assert.equal(outputs.desktop_mode, 'affected');
  assert.equal(outputs.shards, '[1]');
  assert.equal(outputs.rust, 'false');
  assert.equal(outputs.python, 'false');
  assert.equal(outputs.packages, '[]');
  assert.equal(outputs.controls, 'false');
  assert.equal(outputs.control, baseSha);
});
