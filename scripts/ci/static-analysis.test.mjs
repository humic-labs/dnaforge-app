import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BASELINE_VERSION,
  CHECK_SPECS,
  STRICT_DEPENDENCY_RULES,
  assessStaticAnalysisJobs,
  compareCountRatchet,
  compareIdentityRatchet,
  extractClippyFindings,
  extractDependencyFindings,
  extractEslintFindings,
  extractKnipFindings,
  extractRuffFindings,
  isEslintTargetFile,
  main,
  readPinnedRuffVersion,
  selectStaticAnalysisChecks,
  validateBaseline,
} from './static-analysis.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/ci/static-analysis.mjs');

function createValidBaseline(overrides = {}) {
  return {
    version: BASELINE_VERSION,
    reason: 'Initial static analysis baseline capture',
    checks: {
      eslint: {
        kind: 'counts',
        entries: {
          '@typescript-eslint/no-explicit-any|apps/desktop/src/a.ts': 2,
          'no-empty|apps/desktop/src/b.ts': 1,
        },
      },
      dependencies: {
        kind: 'identities',
        entries: [
          'no-circular-dependencies|apps/desktop/src/a.ts|apps/desktop/src/b.ts|import,local',
          'no-cross-feature-import|apps/desktop/src/features/a/x.ts|apps/desktop/src/features/b/y.ts|local',
        ],
      },
      knip: {
        kind: 'identities',
        entries: ['exports|apps/desktop/src/a.ts|unusedHelper', 'files|apps/desktop/src/orphan.ts'],
      },
      ruff: {
        kind: 'counts',
        entries: {
          'F401|apps/api/main.py': 1,
        },
      },
      clippy: {
        kind: 'counts',
        entries: {
          'clippy::needless_return|tools/dna-indexer/src/main.rs': 1,
        },
      },
    },
    ...overrides,
  };
}

function createBufferStream() {
  let text = '';
  return {
    write(chunk) {
      text += String(chunk);
    },
    read() {
      return text;
    },
  };
}

test('validateBaseline accepts a well-formed baseline and rejects malformed inputs', () => {
  const valid = createValidBaseline();
  assert.deepEqual(validateBaseline(valid), valid);
  assert.equal(Object.keys(CHECK_SPECS).length, 5);
  assert.equal(STRICT_DEPENDENCY_RULES.size, 9);

  assert.throws(() => validateBaseline(null), /JSON object/u);
  assert.throws(() => validateBaseline(createValidBaseline({ version: 2 })), /version/u);
  assert.throws(() => validateBaseline(createValidBaseline({ reason: '   ' })), /reason/u);

  const missingCheck = createValidBaseline();
  delete missingCheck.checks.clippy;
  assert.throws(() => validateBaseline(missingCheck), /missing check "clippy"/u);

  const extraCheck = createValidBaseline();
  extraCheck.checks.extra = { kind: 'counts', entries: {} };
  assert.throws(() => validateBaseline(extraCheck), /unknown check "extra"/u);

  const wrongKind = createValidBaseline();
  wrongKind.checks.eslint = { kind: 'identities', entries: [] };
  assert.throws(() => validateBaseline(wrongKind), /kind must be "counts"/u);

  const unsortedIdentities = createValidBaseline();
  unsortedIdentities.checks.knip.entries = ['files|b.ts', 'files|a.ts'];
  assert.throws(() => validateBaseline(unsortedIdentities), /must be sorted/u);

  const duplicateIdentities = createValidBaseline();
  duplicateIdentities.checks.knip.entries = ['files|a.ts', 'files|a.ts'];
  assert.throws(() => validateBaseline(duplicateIdentities), /duplicate entry/u);

  const zeroCount = createValidBaseline();
  zeroCount.checks.ruff.entries = { 'F401|apps/api/a.py': 0 };
  assert.throws(() => validateBaseline(zeroCount), /positive safe integer/u);

  const negativeCount = createValidBaseline();
  negativeCount.checks.ruff.entries = { 'F401|apps/api/a.py': -1 };
  assert.throws(() => validateBaseline(negativeCount), /positive safe integer/u);

  const floatCount = createValidBaseline();
  floatCount.checks.ruff.entries = { 'F401|apps/api/a.py': 1.5 };
  assert.throws(() => validateBaseline(floatCount), /positive safe integer/u);

  const unsortedCounts = createValidBaseline();
  unsortedCounts.checks.ruff.entries = {
    'F401|apps/api/b.py': 1,
    'F401|apps/api/a.py': 1,
  };
  assert.throws(() => validateBaseline(unsortedCounts), /must be sorted/u);
});

test('compareIdentityRatchet passes exact and retired sets and fails on additions', () => {
  assert.deepEqual(compareIdentityRatchet(['a', 'b'], ['a', 'b']), {
    ok: true,
    added: [],
    retired: [],
  });

  assert.deepEqual(compareIdentityRatchet(['b'], ['a', 'b', 'c']), {
    ok: true,
    added: [],
    retired: ['a', 'c'],
  });

  assert.deepEqual(compareIdentityRatchet(['d', 'a', 'c'], ['a', 'b']), {
    ok: false,
    added: ['c', 'd'],
    retired: ['b'],
  });
});

test('compareCountRatchet passes exact and decreased counts and fails on increases or new keys', () => {
  assert.deepEqual(compareCountRatchet({ a: 2, b: 1 }, { a: 2, b: 1 }), {
    ok: true,
    added: [],
    retiredCount: 0,
    retiredKeys: 0,
  });

  assert.deepEqual(compareCountRatchet({ a: 1 }, { a: 3, b: 2 }), {
    ok: true,
    added: [],
    retiredCount: 4,
    retiredKeys: 1,
  });

  assert.deepEqual(compareCountRatchet({ a: 4, c: 2 }, { a: 2, b: 1 }), {
    ok: false,
    added: [
      { key: 'a', actual: 4, baseline: 2, delta: 2 },
      { key: 'c', actual: 2, baseline: 0, delta: 2 },
    ],
    retiredCount: 1,
    retiredKeys: 1,
  });
});

test('extractEslintFindings counts severity-2 errors, ignores warnings, and fails on fatal errors', () => {
  const repoRoot = '/virtual/repo';
  const findings = extractEslintFindings(
    [
      {
        filePath: '/virtual/repo/apps/desktop/src/z.ts',
        messages: [
          { severity: 2, ruleId: '@typescript-eslint/no-explicit-any', message: 'Unexpected any' },
          { severity: 2, ruleId: '@typescript-eslint/no-explicit-any', message: 'Unexpected any' },
          { severity: 1, ruleId: 'no-console', message: 'Unexpected console' },
          {
            severity: 1,
            ruleId: null,
            message: 'File ignored because of a matching ignore pattern',
          },
        ],
      },
      {
        filePath: 'apps/desktop/src/a.ts',
        messages: [{ severity: 2, ruleId: 'no-empty', message: 'Empty block' }],
      },
    ],
    repoRoot
  );

  assert.deepEqual(findings, {
    counts: {
      '@typescript-eslint/no-explicit-any|apps/desktop/src/z.ts': 2,
      'no-empty|apps/desktop/src/a.ts': 1,
    },
    totalErrors: 3,
    filesLinted: 2,
  });

  assert.throws(
    () =>
      extractEslintFindings(
        [
          {
            filePath: '/virtual/repo/apps/desktop/src/broken.ts',
            messages: [{ fatal: true, severity: 2, ruleId: null, message: 'Parsing error' }],
          },
        ],
        repoRoot
      ),
    /ESLint fatal error/u
  );

  assert.throws(
    () =>
      extractEslintFindings(
        [
          {
            filePath: '/virtual/repo/apps/desktop/src/broken.ts',
            messages: [{ severity: 2, ruleId: null, message: 'Internal failure' }],
          },
        ],
        repoRoot
      ),
    /ESLint error without ruleId/u
  );
});

test('isEslintTargetFile filters generated, declaration, config, and desktop test files', () => {
  assert.equal(isEslintTargetFile('apps/desktop/src/App.tsx'), true);
  assert.equal(isEslintTargetFile('packages/core/foo/src/index.ts'), true);
  assert.equal(isEslintTargetFile('scripts/ci/static-analysis.mjs'), true);
  assert.equal(isEslintTargetFile('apps/desktop/src/generated/client.ts'), false);
  assert.equal(isEslintTargetFile('packages/core/api/src/types.generated.ts'), false);
  assert.equal(isEslintTargetFile('apps/desktop/src/env.d.ts'), false);
  assert.equal(isEslintTargetFile('apps/desktop/src/foo.config.ts'), false);
  assert.equal(isEslintTargetFile('apps/desktop/src/vite.config.ts'), false);
  assert.equal(
    isEslintTargetFile(
      'apps/desktop/src/features/assembly-graph/__tests__/inference/generate-browser-data.generator.ts'
    ),
    false
  );
  assert.equal(isEslintTargetFile('apps/desktop/src/App.test.tsx'), false);
  assert.equal(isEslintTargetFile('apps/desktop/src/utils.test.ts'), false);
});

test('extractDependencyFindings splits strict vs ratcheted rules, detects unresolved imports, and fails closed', () => {
  const result = extractDependencyFindings({
    modules: [
      {
        source: 'apps/desktop/src/renderer/a.ts',
        dependencies: [
          {
            module: '../main/db',
            resolved: 'apps/desktop/src/main/db.ts',
            dependencyTypes: ['local', 'import'],
            couldNotResolve: false,
          },
          {
            module: '@/missing/mod',
            resolved: '@/missing/mod',
            dependencyTypes: ['unknown'],
            couldNotResolve: true,
          },
          {
            module: '@waypoint/missing-pkg',
            resolved: '@waypoint/missing-pkg',
            dependencyTypes: ['unknown'],
            couldNotResolve: true,
          },
          {
            module: './local-missing',
            resolved: './local-missing',
            dependencyTypes: ['unknown'],
            couldNotResolve: true,
          },
          {
            module: 'third-party-uninstalled',
            resolved: 'third-party-uninstalled',
            dependencyTypes: ['unknown'],
            couldNotResolve: true,
          },
        ],
      },
      {
        source: 'apps/desktop/src/features/a/one.ts',
        dependencies: [
          {
            module: '../b/internal',
            resolved: 'apps/desktop/src/features/b/internal.ts',
            dependencyTypes: ['local', 'type-only'],
            couldNotResolve: false,
          },
        ],
      },
      {
        source: 'apps/desktop/src/cycle/x.ts',
        dependencies: [
          {
            module: './y',
            resolved: 'apps/desktop/src/cycle/y.ts',
            dependencyTypes: [],
            couldNotResolve: false,
          },
        ],
      },
    ],
    summary: {
      violations: [
        {
          rule: { name: 'no-renderer-to-main', severity: 'error' },
          from: 'apps/desktop/src/renderer/a.ts',
          to: 'apps/desktop/src/main/db.ts',
        },
        {
          rule: { name: 'no-cross-feature-import', severity: 'error' },
          from: 'apps/desktop/src/features/a/one.ts',
          to: 'apps/desktop/src/features/b/internal.ts',
        },
        {
          rule: { name: 'no-circular-dependencies', severity: 'error' },
          from: 'apps/desktop/src/cycle/x.ts',
          to: 'apps/desktop/src/cycle/y.ts',
        },
      ],
    },
  });

  assert.deepEqual(result, {
    moduleCount: 3,
    strictViolations: [
      'no-renderer-to-main|apps/desktop/src/renderer/a.ts|apps/desktop/src/main/db.ts|import,local',
    ],
    unresolvedFirstParty: [
      'apps/desktop/src/renderer/a.ts|./local-missing',
      'apps/desktop/src/renderer/a.ts|@/missing/mod',
      'apps/desktop/src/renderer/a.ts|@waypoint/missing-pkg',
    ],
    ratchetedIdentities: [
      'no-circular-dependencies|apps/desktop/src/cycle/x.ts|apps/desktop/src/cycle/y.ts|unknown',
      'no-cross-feature-import|apps/desktop/src/features/a/one.ts|apps/desktop/src/features/b/internal.ts|local,type-only',
    ],
  });

  assert.throws(
    () => extractDependencyFindings({ modules: [], summary: { violations: [] } }),
    /non-empty modules/u
  );

  assert.throws(
    () =>
      extractDependencyFindings({
        modules: [{ source: 'apps/desktop/src/a.ts', dependencies: [] }],
        summary: {
          violations: [
            {
              rule: { name: 'mystery-rule', severity: 'error' },
              from: 'apps/desktop/src/a.ts',
              to: 'apps/desktop/src/b.ts',
            },
          ],
        },
      }),
    /Unknown dependency-cruiser rule: mystery-rule/u
  );
});

test('extractKnipFindings emits sorted deduplicated identities across all issue categories', () => {
  const identities = extractKnipFindings({
    files: ['apps/desktop/src/z.ts', 'apps/desktop/src/a.ts', 'apps/desktop/src/a.ts'],
    issues: [
      {
        file: 'apps/desktop/package.json',
        dependencies: [{ name: 'lodash' }],
        devDependencies: [{ name: 'chalk' }],
        optionalPeerDependencies: [{ name: 'bufferutil' }],
        unlisted: [{ name: 'zod' }],
        binaries: [{ name: 'rg' }],
        unresolved: [{ name: './nope' }],
        catalog: [{ name: 'react' }],
      },
      {
        file: 'apps/desktop/src/mod.ts',
        exports: [{ name: 'unusedFn' }, { name: 'unusedFn' }],
        types: [{ name: 'UnusedType' }],
        duplicates: [[{ name: 'beta' }, { name: 'alpha' }]],
        enumMembers: {
          Status: [{ name: 'Legacy' }, { name: 'Deprecated' }],
        },
      },
    ],
  });

  assert.deepEqual(identities, [
    'binaries|apps/desktop/package.json|rg',
    'catalog|apps/desktop/package.json|react',
    'dependencies|apps/desktop/package.json|lodash',
    'devDependencies|apps/desktop/package.json|chalk',
    'duplicates|apps/desktop/src/mod.ts|alpha,beta',
    'enumMembers|apps/desktop/src/mod.ts|Status.Deprecated',
    'enumMembers|apps/desktop/src/mod.ts|Status.Legacy',
    'exports|apps/desktop/src/mod.ts|unusedFn',
    'files|apps/desktop/src/a.ts',
    'files|apps/desktop/src/z.ts',
    'optionalPeerDependencies|apps/desktop/package.json|bufferutil',
    'types|apps/desktop/src/mod.ts|UnusedType',
    'unlisted|apps/desktop/package.json|zod',
    'unresolved|apps/desktop/package.json|./nope',
  ]);
});

test('extractRuffFindings counts per code|file, normalizes paths, and rejects malformed items', () => {
  const repoRoot = '/virtual/repo';
  const result = extractRuffFindings(
    [
      { code: 'F401', filename: '/virtual/repo/apps/api/routers/seq.py' },
      { code: 'F401', filename: '/virtual/repo/apps/api/routers/seq.py' },
      { code: 'E501', filename: 'packages/annotation/src/parse.py' },
    ],
    repoRoot
  );

  assert.deepEqual(result, {
    counts: {
      'E501|packages/annotation/src/parse.py': 1,
      'F401|apps/api/routers/seq.py': 2,
    },
    totalFindings: 3,
  });

  assert.throws(() => extractRuffFindings({}, repoRoot), /must be an array/u);
  assert.throws(
    () => extractRuffFindings([{ code: null, filename: '/virtual/repo/apps/api/a.py' }], repoRoot),
    /non-empty code/u
  );
  assert.throws(
    () => extractRuffFindings([{ code: 'F401', filename: '/outside/file.py' }], repoRoot),
    /outside repository/u
  );
});

test('extractClippyFindings deduplicates spans, skips external crates, and rejects compile errors', () => {
  const repoRoot = '/virtual/repo';
  const duplicatedWarning = JSON.stringify({
    reason: 'compiler-message',
    message: {
      level: 'warning',
      code: { code: 'clippy::needless_return' },
      message: 'unneeded `return` statement',
      spans: [
        {
          file_name: 'tools/dna-indexer/src/lib.rs',
          is_primary: true,
          line_start: 10,
          column_start: 5,
          line_end: 10,
          column_end: 20,
        },
      ],
    },
  });
  const secondWarningSameFile = JSON.stringify({
    reason: 'compiler-message',
    message: {
      level: 'warning',
      code: { code: 'clippy::needless_return' },
      message: 'unneeded `return` statement',
      spans: [
        {
          file_name: '/virtual/repo/tools/dna-indexer/src/lib.rs',
          is_primary: true,
          line_start: 42,
          column_start: 9,
          line_end: 42,
          column_end: 25,
        },
      ],
    },
  });
  const externalCrateWarning = JSON.stringify({
    reason: 'compiler-message',
    message: {
      level: 'warning',
      code: { code: 'dead_code' },
      message: 'unused function in registry crate',
      spans: [
        {
          file_name: '/Users/dev/.cargo/registry/src/crate/lib.rs',
          is_primary: true,
          line_start: 1,
          column_start: 1,
          line_end: 1,
          column_end: 10,
        },
      ],
    },
  });
  const relativeExternalWarning = JSON.stringify({
    reason: 'compiler-message',
    message: {
      level: 'warning',
      code: { code: 'dead_code' },
      message: 'outside workspace',
      spans: [
        {
          file_name: '../sibling-crate/src/lib.rs',
          is_primary: true,
          line_start: 2,
          column_start: 1,
          line_end: 2,
          column_end: 5,
        },
      ],
    },
  });
  const deniedClippyError = JSON.stringify({
    reason: 'compiler-message',
    message: {
      level: 'error',
      code: { code: 'clippy::unwrap_used' },
      message: 'used unwrap',
      spans: [
        {
          file_name: 'tools/dna-coverage/src/main.rs',
          is_primary: true,
          line_start: 5,
          column_start: 1,
          line_end: 5,
          column_end: 12,
        },
      ],
    },
  });
  const summaryWarning = JSON.stringify({
    reason: 'compiler-message',
    message: {
      level: 'warning',
      code: null,
      message: '2 warnings emitted',
      spans: [],
    },
  });
  const artifactRecord = JSON.stringify({ reason: 'compiler-artifact', target: { name: 'dna' } });

  const ndjson = [
    artifactRecord,
    duplicatedWarning,
    duplicatedWarning,
    secondWarningSameFile,
    externalCrateWarning,
    relativeExternalWarning,
    deniedClippyError,
    summaryWarning,
  ].join('\n');

  assert.deepEqual(extractClippyFindings(ndjson, repoRoot), {
    counts: {
      'clippy::needless_return|tools/dna-indexer/src/lib.rs': 2,
      'clippy::unwrap_used|tools/dna-coverage/src/main.rs': 1,
    },
    totalFindings: 3,
  });

  const compileErrorNdjson = JSON.stringify({
    reason: 'compiler-message',
    message: {
      level: 'error',
      code: { code: 'E0425' },
      message: 'cannot find value `missing` in this scope',
      spans: [
        {
          file_name: 'tools/dna-indexer/src/lib.rs',
          is_primary: true,
          line_start: 3,
          column_start: 1,
          line_end: 3,
          column_end: 8,
        },
      ],
    },
  });
  assert.throws(() => extractClippyFindings(compileErrorNdjson, repoRoot), /compilation error/u);
});

test('readPinnedRuffVersion reads the pinned ruff version from apps/api/uv.lock', () => {
  assert.equal(readPinnedRuffVersion(REPO_ROOT), '0.17.2');

  const dir = mkdtempSync(path.join(tmpdir(), 'ruff-lock-test-'));
  try {
    assert.throws(() => readPinnedRuffVersion(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI update-baseline refuses when CI=true and when --reason is missing or short', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'static-analysis-cli-'));
  const baselinePath = path.join(dir, 'baseline.json');
  try {
    const ciRun = spawnSync(
      process.execPath,
      [
        SCRIPT_PATH,
        'update-baseline',
        '--baseline',
        baselinePath,
        '--reason',
        'Sufficiently long baseline update rationale',
      ],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, CI: 'true' },
      }
    );
    assert.equal(ciRun.status, 1);
    assert.match(ciRun.stderr, /CI environment/u);

    const shortReasonRun = spawnSync(
      process.execPath,
      [SCRIPT_PATH, 'update-baseline', '--baseline', baselinePath, '--reason', 'too short'],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, CI: '' },
      }
    );
    assert.equal(shortReasonRun.status, 1);
    assert.match(shortReasonRun.stderr, /at least 10 characters/u);

    const missingReasonRun = spawnSync(
      process.execPath,
      [SCRIPT_PATH, 'update-baseline', '--baseline', baselinePath],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        env: { ...process.env, CI: '' },
      }
    );
    assert.equal(missingReasonRun.status, 1);
    assert.match(missingReasonRun.stderr, /at least 10 characters/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('main refuses update-baseline on strict dependency violations and writes receipt on check', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'static-analysis-main-'));
  const baselinePath = path.join(dir, 'baseline.json');
  const receiptPath = path.join(dir, 'receipt.json');
  const summaryPath = path.join(dir, 'summary.md');

  try {
    writeFileSync(baselinePath, `${JSON.stringify(createValidBaseline(), null, 2)}\n`, 'utf8');

    await assert.rejects(
      () =>
        main(
          [
            'update-baseline',
            '--only',
            'dependencies',
            '--baseline',
            baselinePath,
            '--reason',
            'Attempting update with strict violation',
          ],
          {
            repoRoot: dir,
            env: {},
            stdout: createBufferStream(),
            stderr: createBufferStream(),
            runners: {
              dependencies: async () => ({
                moduleCount: 10,
                strictViolations: [
                  'no-renderer-to-main|apps/desktop/src/a.ts|apps/desktop/src/main/b.ts|local',
                ],
                unresolvedFirstParty: [],
                ratchetedIdentities: [],
              }),
            },
          }
        ),
      /strict dependency checks fail/u
    );

    const stdout = createBufferStream();
    const stderr = createBufferStream();
    const exitCode = await main(
      ['check', '--only', 'ruff', '--baseline', baselinePath, '--out', receiptPath],
      {
        repoRoot: dir,
        env: { GITHUB_STEP_SUMMARY: summaryPath },
        stdout,
        stderr,
        runners: {
          ruff: async () => ({
            counts: {
              'F401|apps/api/main.py': 1,
              'F841|apps/api/new.py': 2,
            },
            totalFindings: 3,
          }),
        },
      }
    );

    assert.equal(exitCode, 1);
    assert.match(stderr.read(), /F841\|apps\/api\/new\.py/u);
    assert.match(readFileSync(summaryPath, 'utf8'), /\| ruff \| fail \| 3 \| 1 \| 2 \| 0 \|/u);
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    assert.equal(receipt.ok, false);
    assert.equal(receipt.checks.ruff.ok, false);
    assert.deepEqual(receipt.checks.ruff.added, [
      { key: 'F841|apps/api/new.py', actual: 2, baseline: 0, delta: 2 },
    ]);

    const partialUpdateStdout = createBufferStream();
    const updateCode = await main(
      [
        'update-baseline',
        '--only',
        'ruff',
        '--baseline',
        baselinePath,
        '--reason',
        'Refresh ruff baseline after cleanup',
      ],
      {
        repoRoot: dir,
        env: {},
        stdout: partialUpdateStdout,
        stderr: createBufferStream(),
        runners: {
          ruff: async () => ({
            counts: { 'F401|apps/api/main.py': 1 },
            totalFindings: 1,
          }),
        },
      }
    );
    assert.equal(updateCode, 0);
    const updated = validateBaseline(JSON.parse(readFileSync(baselinePath, 'utf8')));
    assert.equal(updated.reason, 'Refresh ruff baseline after cleanup');
    assert.deepEqual(updated.checks.ruff.entries, { 'F401|apps/api/main.py': 1 });
    assert.deepEqual(updated.checks.eslint, createValidBaseline().checks.eslint);

    const missingBaselinePath = path.join(dir, 'fresh-baseline.json');
    await assert.rejects(
      () =>
        main(
          [
            'update-baseline',
            '--only',
            'ruff',
            '--baseline',
            missingBaselinePath,
            '--reason',
            'Initial baseline must include every check',
          ],
          {
            repoRoot: dir,
            env: {},
            stdout: createBufferStream(),
            stderr: createBufferStream(),
          }
        ),
      /Cannot create initial baseline/u
    );

    const baseReceiptPath = path.join(dir, 'eslint-base-receipt.json');
    const baseExitCode = await main(
      [
        'check',
        '--only',
        'eslint',
        '--baseline',
        baselinePath,
        '--base',
        'deadbeef',
        '--out',
        baseReceiptPath,
      ],
      {
        repoRoot: dir,
        env: {},
        stdout: createBufferStream(),
        stderr: createBufferStream(),
        runners: {
          eslint: async () => ({
            counts: { '@typescript-eslint/no-explicit-any|apps/desktop/src/a.ts': 1 },
            totalErrors: 1,
            filesLinted: 1,
            lintedFiles: ['apps/desktop/src/a.ts'],
          }),
        },
      }
    );
    assert.equal(baseExitCode, 0);
    const baseReceipt = JSON.parse(readFileSync(baseReceiptPath, 'utf8'));
    assert.equal(baseReceipt.ok, true);
    assert.equal(baseReceipt.checks.eslint.baselineTotal, 2);
    assert.equal(baseReceipt.checks.eslint.retiredCount, 1);
    assert.equal(baseReceipt.checks.eslint.retiredKeys, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('selectStaticAnalysisChecks routes paths, control files, eslint configs, and validates inputs', () => {
  assert.deepEqual(selectStaticAnalysisChecks([]), {
    js: true,
    eslintFull: true,
    ruff: true,
    clippy: true,
    reason: 'full-run',
  });

  for (const controlPath of [
    '.ci/static-analysis-baseline.json',
    '.github/workflows/static-analysis.yml',
    'scripts/ci/static-analysis.mjs',
  ]) {
    assert.deepEqual(selectStaticAnalysisChecks(['README.md', controlPath]), {
      js: true,
      eslintFull: true,
      ruff: true,
      clippy: true,
      reason: 'static-analysis-control',
    });
  }

  for (const configPath of [
    '.eslintrc.js',
    '.eslintignore',
    'apps/desktop/.eslintrc.cjs',
    'tools/eslint-plugin-user-messages/index.js',
    'scripts/lib/user-message-rule.cjs',
    'package.json',
    'pnpm-lock.yaml',
  ]) {
    assert.deepEqual(selectStaticAnalysisChecks([configPath]), {
      js: true,
      eslintFull: true,
      ruff: false,
      clippy: false,
      reason: 'path-scoped',
    });
  }

  for (const jsPath of [
    'apps/desktop/src/App.tsx',
    'packages/core/dna/src/index.ts',
    'scripts/ci/preflight.mjs',
    'patches/electron.patch',
    'pnpm-workspace.yaml',
    '.dependency-cruiser.cjs',
    'tsconfig.architecture.json',
    'knip.json',
    'start.mjs',
    'orval.config.ts',
    '.nvmrc',
  ]) {
    assert.deepEqual(selectStaticAnalysisChecks([jsPath]), {
      js: true,
      eslintFull: false,
      ruff: false,
      clippy: false,
      reason: 'path-scoped',
    });
  }

  for (const pyPath of [
    'apps/api/routers/sequence.py',
    'packages/annotation/src/parser.py',
    '.python-version',
  ]) {
    assert.deepEqual(selectStaticAnalysisChecks([pyPath]), {
      js: false,
      eslintFull: false,
      ruff: true,
      clippy: false,
      reason: 'path-scoped',
    });
  }

  for (const rustPath of [
    'Cargo.toml',
    'Cargo.lock',
    'tools/broad-raster/src/lib.rs',
    'tools/dna-indexer/src/main.rs',
  ]) {
    assert.deepEqual(selectStaticAnalysisChecks([rustPath]), {
      js: false,
      eslintFull: false,
      ruff: false,
      clippy: true,
      reason: 'path-scoped',
    });
  }

  assert.deepEqual(
    selectStaticAnalysisChecks([
      'apps/desktop/src/App.tsx',
      'apps/api/main.py',
      'tools/dna-coverage/src/lib.rs',
    ]),
    {
      js: true,
      eslintFull: false,
      ruff: true,
      clippy: true,
      reason: 'path-scoped',
    }
  );

  assert.deepEqual(
    selectStaticAnalysisChecks([
      'README.md',
      'docs/architecture.md',
      'docs/v1..v2-notes.md',
      'tools/devops/release.sh',
    ]),
    {
      js: false,
      eslintFull: false,
      ruff: false,
      clippy: false,
      reason: 'no-static-inputs',
    }
  );

  assert.throws(() => selectStaticAnalysisChecks(null), /must be an array/u);
  assert.throws(() => selectStaticAnalysisChecks('apps/desktop/src/a.ts'), /must be an array/u);
  assert.throws(() => selectStaticAnalysisChecks(['']), /non-empty string/u);
  assert.throws(() => selectStaticAnalysisChecks([123]), /non-empty string/u);
  assert.throws(
    () => selectStaticAnalysisChecks(['/apps/desktop/src/a.ts']),
    /repository-relative/u
  );
  assert.throws(
    () => selectStaticAnalysisChecks(['\\apps\\desktop\\src\\a.ts']),
    /repository-relative/u
  );
  assert.throws(() => selectStaticAnalysisChecks(['apps/desktop/src/a.ts\0']), /null bytes/u);
  assert.throws(() => selectStaticAnalysisChecks(['../outside.ts']), /"\.\."/u);
  assert.throws(() => selectStaticAnalysisChecks(['apps/../secret.ts']), /"\.\."/u);
  assert.throws(() => selectStaticAnalysisChecks(['..']), /"\.\."/u);
  assert.throws(
    () => selectStaticAnalysisChecks(['scripts/ci/static-analysis.mjs', '../outside.ts']),
    /"\.\."/u
  );
});

test('assessStaticAnalysisJobs enforces plan success and exact selected vs skipped job results', () => {
  const jsOnly = { js: true, eslintFull: false, ruff: false, clippy: false, reason: 'path-scoped' };
  assert.deepEqual(
    assessStaticAnalysisJobs({
      selection: jsOnly,
      needs: {
        plan: { result: 'success' },
        js: { result: 'success' },
        ruff: { result: 'skipped' },
        clippy: { result: 'skipped' },
      },
    }),
    { ok: true, selection: jsOnly }
  );

  const noneSelected = {
    js: false,
    eslintFull: false,
    ruff: false,
    clippy: false,
    reason: 'no-static-inputs',
  };
  assert.deepEqual(
    assessStaticAnalysisJobs({
      selection: noneSelected,
      needs: {
        plan: { result: 'success' },
        js: { result: 'skipped' },
        ruff: { result: 'skipped' },
        clippy: { result: 'skipped' },
      },
    }),
    { ok: true, selection: noneSelected }
  );

  assert.throws(
    () =>
      assessStaticAnalysisJobs({
        selection: jsOnly,
        needs: {
          plan: { result: 'failure' },
          js: { result: 'skipped' },
          ruff: { result: 'skipped' },
          clippy: { result: 'skipped' },
        },
      }),
    /plan: failure \(expected success\)/u
  );

  assert.throws(
    () =>
      assessStaticAnalysisJobs({
        selection: { js: true, ruff: true, clippy: false },
        needs: {
          plan: { result: 'success' },
          js: { result: 'failure' },
          ruff: { result: 'cancelled' },
          clippy: { result: 'success' },
        },
      }),
    /js: failure \(expected success\)[\s\S]*ruff: cancelled \(expected success\)[\s\S]*clippy: success \(expected skipped\)/u
  );

  assert.throws(
    () =>
      assessStaticAnalysisJobs({
        selection: { js: true, ruff: false, clippy: false },
        needs: {
          plan: { result: 'success' },
          js: { result: 'skipped' },
          ruff: { result: 'skipped' },
        },
      }),
    /js: skipped \(expected success\)[\s\S]*clippy: missing \(expected skipped\)/u
  );

  assert.throws(
    () =>
      assessStaticAnalysisJobs({
        selection: { js: 'true', ruff: false, clippy: false },
        needs: {
          plan: { result: 'success' },
          js: { result: 'success' },
          ruff: { result: 'skipped' },
          clippy: { result: 'skipped' },
        },
      }),
    /must be a boolean/u
  );
});

test('plan CLI subcommand handles --base, empty diff, omitted base, GITHUB_OUTPUT, and git diffs', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'static-analysis-plan-'));
  try {
    const outPath = path.join(dir, 'plan-scoped.json');
    const ghOutputScoped = path.join(dir, 'github-output-scoped.txt');
    const scopedStdout = createBufferStream();
    const scopedCode = await main(['plan', '--base', 'deadbeef', '--out', outPath], {
      repoRoot: dir,
      env: { GITHUB_OUTPUT: ghOutputScoped },
      stdout: scopedStdout,
      stderr: createBufferStream(),
      changedPaths: ['apps/desktop/src/App.tsx', 'apps/api/main.py'],
    });

    assert.equal(scopedCode, 0);
    const scopedPlan = JSON.parse(scopedStdout.read());
    assert.deepEqual(scopedPlan, JSON.parse(readFileSync(outPath, 'utf8')));
    assert.equal(scopedPlan.command, 'plan');
    assert.equal(scopedPlan.base, 'deadbeef');
    assert.equal(scopedPlan.changedPathCount, 2);
    assert.equal(scopedPlan.js, true);
    assert.equal(scopedPlan.eslintFull, false);
    assert.equal(scopedPlan.ruff, true);
    assert.equal(scopedPlan.clippy, false);
    assert.equal(scopedPlan.reason, 'path-scoped');
    assert.equal(
      readFileSync(ghOutputScoped, 'utf8'),
      [
        'js=true',
        'eslint_full=false',
        'ruff=true',
        'clippy=false',
        'base=deadbeef',
        'reason=path-scoped',
        '',
      ].join('\n')
    );

    const ghOutputEmpty = path.join(dir, 'github-output-empty.txt');
    const emptyStdout = createBufferStream();
    const emptyCode = await main(['plan', '--base', 'deadbeef'], {
      repoRoot: dir,
      env: { GITHUB_OUTPUT: ghOutputEmpty },
      stdout: emptyStdout,
      stderr: createBufferStream(),
      changedPaths: [],
    });
    assert.equal(emptyCode, 0);
    const emptyPlan = JSON.parse(emptyStdout.read());
    assert.equal(emptyPlan.js, false);
    assert.equal(emptyPlan.eslintFull, false);
    assert.equal(emptyPlan.ruff, false);
    assert.equal(emptyPlan.clippy, false);
    assert.equal(emptyPlan.base, 'deadbeef');
    assert.equal(emptyPlan.reason, 'no-static-inputs');
    assert.equal(
      readFileSync(ghOutputEmpty, 'utf8'),
      [
        'js=false',
        'eslint_full=false',
        'ruff=false',
        'clippy=false',
        'base=deadbeef',
        'reason=no-static-inputs',
        '',
      ].join('\n')
    );

    const ghOutputFull = path.join(dir, 'github-output-full.txt');
    const fullStdout = createBufferStream();
    const fullCode = await main(['plan'], {
      repoRoot: dir,
      env: { GITHUB_OUTPUT: ghOutputFull },
      stdout: fullStdout,
      stderr: createBufferStream(),
    });
    assert.equal(fullCode, 0);
    const fullPlan = JSON.parse(fullStdout.read());
    assert.equal(fullPlan.js, true);
    assert.equal(fullPlan.eslintFull, true);
    assert.equal(fullPlan.ruff, true);
    assert.equal(fullPlan.clippy, true);
    assert.equal(fullPlan.base, null);
    assert.equal(fullPlan.reason, 'full-run');
    assert.equal(
      readFileSync(ghOutputFull, 'utf8'),
      [
        'js=true',
        'eslint_full=true',
        'ruff=true',
        'clippy=true',
        'base=',
        'reason=full-run',
        '',
      ].join('\n')
    );

    await assert.rejects(
      () => main(['plan', '--base', '--evil'], { repoRoot: dir, env: {} }),
      /Invalid --base reference/u
    );
    await assert.rejects(
      () => main(['plan', '--only', 'eslint'], { repoRoot: dir, env: {} }),
      /--only is not valid/u
    );
    await assert.rejects(
      () => main(['plan', '--parallel'], { repoRoot: dir, env: {} }),
      /--parallel is only valid/u
    );

    const gitDir = path.join(dir, 'git-repo');
    const git = (args) => {
      const res = spawnSync('git', args, {
        cwd: gitDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      });
      assert.equal(res.status, 0, res.stderr);
      return res.stdout.trim();
    };
    const initRes = spawnSync('git', ['init', gitDir], { encoding: 'utf8' });
    assert.equal(initRes.status, 0, initRes.stderr);
    writeFileSync(path.join(gitDir, 'README.md'), 'initial\n', 'utf8');
    git(['add', 'README.md']);
    git(['commit', '-m', 'init']);
    const baseSha = git(['rev-parse', 'HEAD']);

    writeFileSync(path.join(gitDir, 'Cargo.toml'), '[workspace]\n', 'utf8');
    git(['add', 'Cargo.toml']);
    git(['commit', '-m', 'add cargo']);

    const gitPlanStdout = createBufferStream();
    const gitPlanCode = await main(['plan', '--base', baseSha], {
      repoRoot: gitDir,
      env: {},
      stdout: gitPlanStdout,
      stderr: createBufferStream(),
    });
    assert.equal(gitPlanCode, 0);
    const gitPlan = JSON.parse(gitPlanStdout.read());
    assert.equal(gitPlan.js, false);
    assert.equal(gitPlan.ruff, false);
    assert.equal(gitPlan.clippy, true);
    assert.equal(gitPlan.reason, 'path-scoped');
    assert.equal(gitPlan.changedPathCount, 1);

    const headSha = git(['rev-parse', 'HEAD']);
    const sameHeadStdout = createBufferStream();
    const sameHeadCode = await main(['plan', '--base', headSha], {
      repoRoot: gitDir,
      env: {},
      stdout: sameHeadStdout,
      stderr: createBufferStream(),
    });
    assert.equal(sameHeadCode, 0);
    const sameHeadPlan = JSON.parse(sameHeadStdout.read());
    assert.equal(sameHeadPlan.js, false);
    assert.equal(sameHeadPlan.ruff, false);
    assert.equal(sameHeadPlan.clippy, false);
    assert.equal(sameHeadPlan.reason, 'no-static-inputs');
    assert.equal(sameHeadPlan.changedPathCount, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check --parallel runs eslint first, runs remaining checks concurrently, and preserves order', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'static-analysis-parallel-'));
  const baselinePath = path.join(dir, 'baseline.json');
  const receiptPath = path.join(dir, 'receipt.json');

  try {
    writeFileSync(baselinePath, `${JSON.stringify(createValidBaseline(), null, 2)}\n`, 'utf8');

    const events = [];
    const seenArgs = {};
    let eslintDone = false;
    let dependenciesStarted = false;
    let knipStarted = false;
    let releaseDependencies;
    let releaseKnip;
    const dependenciesGate = new Promise((resolve) => {
      releaseDependencies = resolve;
    });
    const knipGate = new Promise((resolve) => {
      releaseKnip = resolve;
    });

    const releaseWhenBothConcurrent = () => {
      if (dependenciesStarted && knipStarted) {
        releaseKnip();
      }
    };

    const stdout = createBufferStream();
    const stderr = createBufferStream();
    const exitCode = await main(
      [
        'check',
        '--only',
        'eslint,dependencies,knip',
        '--parallel',
        '--base',
        'deadbeef',
        '--baseline',
        baselinePath,
        '--out',
        receiptPath,
      ],
      {
        repoRoot: dir,
        env: {},
        stdout,
        stderr,
        runners: {
          eslint: async (root, opts) => {
            seenArgs.eslint = { root, opts };
            events.push('eslint:start');
            await new Promise((resolve) => setTimeout(resolve, 15));
            eslintDone = true;
            events.push('eslint:end');
            return {
              counts: { '@typescript-eslint/no-explicit-any|apps/desktop/src/a.ts': 2 },
              totalErrors: 2,
              filesLinted: 1,
              lintedFiles: ['apps/desktop/src/a.ts'],
            };
          },
          dependencies: async (...args) => {
            assert.equal(eslintDone, true, 'dependencies must start after eslint completes');
            seenArgs.dependencies = args;
            dependenciesStarted = true;
            events.push('dependencies:start');
            releaseWhenBothConcurrent();
            await dependenciesGate;
            events.push('dependencies:end');
            return {
              moduleCount: 5,
              strictViolations: [],
              unresolvedFirstParty: [],
              ratchetedIdentities: [
                'no-circular-dependencies|apps/desktop/src/a.ts|apps/desktop/src/b.ts|import,local',
                'no-cross-feature-import|apps/desktop/src/features/a/x.ts|apps/desktop/src/features/b/y.ts|local',
              ],
            };
          },
          knip: async (...args) => {
            assert.equal(eslintDone, true, 'knip must start after eslint completes');
            seenArgs.knip = args;
            knipStarted = true;
            events.push('knip:start');
            releaseWhenBothConcurrent();
            await knipGate;
            events.push('knip:end');
            releaseDependencies();
            return [
              'exports|apps/desktop/src/a.ts|unusedHelper',
              'files|apps/desktop/src/orphan.ts',
            ];
          },
        },
      }
    );

    assert.equal(exitCode, 0);
    assert.deepEqual(seenArgs.eslint, { root: dir, opts: { base: 'deadbeef' } });
    assert.deepEqual(seenArgs.dependencies, [dir]);
    assert.deepEqual(seenArgs.knip, [dir]);
    assert.deepEqual(events.slice(0, 2), ['eslint:start', 'eslint:end']);
    assert.deepEqual(events.slice(2, 4).sort(), ['dependencies:start', 'knip:start']);
    assert.deepEqual(events.slice(4), ['knip:end', 'dependencies:end']);

    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    assert.equal(receipt.ok, true);
    assert.deepEqual(Object.keys(receipt.checks), ['eslint', 'dependencies', 'knip']);

    const summaryLines = stdout
      .read()
      .split('\n')
      .filter((line) => /^\| (?:eslint|dependencies|knip) \|/u.test(line));
    assert.deepEqual(
      summaryLines.map((line) => line.split('|')[1].trim()),
      ['eslint', 'dependencies', 'knip']
    );

    const failStdout = createBufferStream();
    const failStderr = createBufferStream();
    const failCode = await main(
      ['check', '--only', 'eslint,dependencies,knip', '--parallel', '--baseline', baselinePath],
      {
        repoRoot: dir,
        env: {},
        stdout: failStdout,
        stderr: failStderr,
        runners: {
          eslint: async () => ({
            counts: { 'no-empty|apps/desktop/src/new.ts': 1 },
            totalErrors: 1,
            filesLinted: 1,
            lintedFiles: ['apps/desktop/src/new.ts'],
          }),
          dependencies: async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            return {
              moduleCount: 5,
              strictViolations: [
                'no-renderer-to-main|apps/desktop/src/r.ts|apps/desktop/src/m.ts|local',
              ],
              unresolvedFirstParty: [],
              ratchetedIdentities: [],
            };
          },
          knip: async () => ['files|apps/desktop/src/extra-orphan.ts'],
        },
      }
    );

    assert.equal(failCode, 1);
    const diagHeaders = failStderr
      .read()
      .split('\n')
      .filter((line) => /^\[(?:eslint|dependencies|knip)\]/u.test(line))
      .map((line) => line.slice(1, line.indexOf(']')));
    assert.deepEqual(diagHeaders, ['eslint', 'dependencies', 'knip']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
