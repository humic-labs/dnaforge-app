import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  accessSync,
  appendFileSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ESLINT_CHUNK_SIZE = 400;
const ESLINT_MAX_CONCURRENCY = 4;
const MAX_DIAGNOSTIC_ITEMS = 30;
const MIN_REASON_LENGTH = 10;
const ESLINT_SOURCE_PATTERN = /\.(?:[cm]?[jt]sx?)$/u;
const ESLINT_EXCLUDED_FILES = new Set([
  'apps/desktop/src/features/assembly-graph/__tests__/inference/generate-browser-data.generator.ts',
]);
const DEPCRUISE_EXCLUDE =
  '^(?:apps/desktop/(?:out|dist-electron|coverage)/|packages/(?:core|features|ui)/[^/]+/(?:dist|build|coverage)/)';
const KNIP_ARRAY_FIELDS = Object.freeze([
  'dependencies',
  'devDependencies',
  'optionalPeerDependencies',
  'unlisted',
  'binaries',
  'unresolved',
  'exports',
  'types',
  'catalog',
]);

export const BASELINE_VERSION = 1;
export const DEFAULT_BASELINE_PATH = '.ci/static-analysis-baseline.json';
export const CHECK_SPECS = Object.freeze({
  eslint: 'counts',
  dependencies: 'identities',
  knip: 'identities',
  ruff: 'counts',
  clippy: 'counts',
});
export const STRICT_DEPENDENCY_RULES = new Set([
  'no-renderer-to-main',
  'no-node-in-renderer',
  'no-native-module-in-renderer',
  'no-electron-runtime-in-renderer',
  'no-runtime-ipc-contract-in-renderer',
  'no-preload-to-renderer',
  'no-preload-to-main',
  'no-core-to-features',
  'no-package-to-apps',
]);
export const RATCHETED_DEPENDENCY_RULES = new Set([
  'no-circular-dependencies',
  'no-cross-feature-import',
]);
const STATIC_JOB_NAMES = Object.freeze(['js', 'ruff', 'clippy']);
const STATIC_CONTROL_RE =
  /^(?:\.ci\/static-analysis-baseline\.json$|\.github\/workflows\/static-analysis\.yml$|scripts\/ci\/static-analysis\.mjs$)/u;
const ESLINT_CONFIG_RE =
  /^(?:\.eslintrc\.js$|\.eslintignore$|apps\/desktop\/\.eslintrc\.cjs$|tools\/eslint-plugin-user-messages\/|scripts\/lib\/user-message-rule\.cjs$|package\.json$|pnpm-lock\.yaml$)/u;
const JS_PATH_RE =
  /^(?:apps\/desktop\/|packages\/(?!annotation\/)|scripts\/|tools\/eslint-plugin-user-messages\/|patches\/|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|\.eslintrc\.js$|\.eslintignore$|\.dependency-cruiser\.cjs$|tsconfig[^/]*\.json$|knip\.json$|start\.mjs$|orval\.config\.ts$|\.nvmrc$)/u;
const PYTHON_PATH_RE = /^(?:apps\/api\/|packages\/annotation\/|\.python-version$)/u;
const RUST_PATH_RE = /^(?:Cargo\.(?:toml|lock)$|tools\/(?:broad-raster|dna-[^/]+)\/)/u;

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedUnique(values) {
  return [...new Set(values)].sort(compareStrings);
}

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sortCounts(map) {
  const keys = [...map.keys()].sort(compareStrings);
  const out = {};
  for (const key of keys) {
    out[key] = map.get(key);
  }
  return out;
}

function sumCounts(counts) {
  let total = 0;
  for (const value of Object.values(counts)) {
    total += value;
  }
  return total;
}

function normalizePosix(value) {
  return value.replaceAll('\\', '/');
}

function normalizeRepoRelativePath(filePath, repoRoot) {
  assert.ok(typeof filePath === 'string' && filePath.length > 0, 'Expected non-empty file path');
  if (path.isAbsolute(filePath)) {
    let base = path.resolve(repoRoot);
    let target = path.resolve(filePath);
    if (existsSync(base) && existsSync(target)) {
      base = realpathSync(base);
      target = realpathSync(target);
    }
    return path.relative(base, target).split(path.sep).join('/');
  }
  const base = path.resolve(repoRoot);
  const target = path.resolve(base, normalizePosix(filePath));
  return path.relative(base, target).split(path.sep).join('/');
}

function isInsideRepo(relFile) {
  return (
    typeof relFile === 'string' &&
    relFile.length > 0 &&
    relFile !== '..' &&
    !relFile.startsWith('../') &&
    !path.isAbsolute(relFile)
  );
}

function isCiEnvironment(env) {
  const raw = env?.CI;
  if (raw === undefined || raw === null) return false;
  const normalized = String(raw).trim().toLowerCase();
  return normalized.length > 0 && normalized !== '0' && normalized !== 'false';
}

function parseJsonOutput(toolName, stdout, stderr) {
  try {
    return JSON.parse(stdout);
  } catch (error) {
    const detail = stderr.trim();
    throw new Error(
      `${toolName} produced invalid JSON (${error instanceof Error ? error.message : String(error)})${detail ? `: ${detail}` : ''}`
    );
  }
}

function runCommandAsync(command, args, { cwd, env, maxBuffer }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      reject(error);
    };

    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (maxBuffer && stdoutBytes > maxBuffer) {
        fail(new Error(`${command} stdout exceeded maxBuffer (${maxBuffer} bytes)`));
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length;
      if (maxBuffer && stderrBytes > maxBuffer) {
        fail(new Error(`${command} stderr exceeded maxBuffer (${maxBuffer} bytes)`));
        return;
      }
      stderrChunks.push(chunk);
    });

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });

    child.on('close', (status, signal) => {
      if (settled) return;
      settled = true;
      resolve({
        status,
        signal,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });
  });
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const runWorker = async () => {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current], current);
    }
  };
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

export function isEslintTargetFile(relFile) {
  if (!ESLINT_SOURCE_PATTERN.test(relFile)) return false;
  if (ESLINT_EXCLUDED_FILES.has(relFile)) return false;
  if (/(?:^|\/)generated\//u.test(relFile)) return false;
  if (relFile.endsWith('.generated.ts')) return false;
  if (relFile.endsWith('.d.ts')) return false;
  if (relFile.endsWith('.config.js') || relFile.endsWith('.config.ts')) return false;
  if (path.posix.basename(relFile) === 'vite.config.ts') return false;
  if (/^apps\/desktop\/.+\.test\.tsx?$/u.test(relFile)) return false;
  return true;
}

function validateRepoRelativeChangedPath(filePath, index) {
  assert.ok(
    typeof filePath === 'string' && filePath.length > 0,
    `Changed path at index ${index} must be a non-empty string`
  );
  assert.ok(!filePath.includes('\0'), `Changed path at index ${index} must not contain null bytes`);
  const normalized = normalizePosix(filePath);
  assert.ok(
    !filePath.startsWith('/') && !normalized.startsWith('/'),
    `Changed path "${filePath}" must be repository-relative`
  );
  assert.ok(
    !normalized.split('/').includes('..'),
    `Changed path "${filePath}" must not contain ".." path segments`
  );
  return normalized;
}

export function selectStaticAnalysisChecks(changedPaths) {
  assert.ok(Array.isArray(changedPaths), 'changedPaths must be an array');
  const normalizedPaths = changedPaths.map(validateRepoRelativeChangedPath);

  if (normalizedPaths.length === 0) {
    return { js: true, eslintFull: true, ruff: true, clippy: true, reason: 'full-run' };
  }

  if (normalizedPaths.some((file) => STATIC_CONTROL_RE.test(file))) {
    return {
      js: true,
      eslintFull: true,
      ruff: true,
      clippy: true,
      reason: 'static-analysis-control',
    };
  }

  const eslintFull = normalizedPaths.some((file) => ESLINT_CONFIG_RE.test(file));
  const js = eslintFull || normalizedPaths.some((file) => JS_PATH_RE.test(file));
  const ruff = normalizedPaths.some((file) => PYTHON_PATH_RE.test(file));
  const clippy = normalizedPaths.some((file) => RUST_PATH_RE.test(file));
  const reason = js || ruff || clippy ? 'path-scoped' : 'no-static-inputs';
  return { js, eslintFull, ruff, clippy, reason };
}

export function assessStaticAnalysisJobs({ selection, needs } = {}) {
  assert.ok(isPlainObject(needs), 'Static analysis job needs must be an object');
  const planResult = needs.plan?.result;
  if (planResult !== 'success') {
    throw new Error(
      `Static analysis failed:\n- plan: ${planResult ?? 'missing'} (expected success)`
    );
  }
  assert.ok(isPlainObject(selection), 'Static analysis job selection must be an object');
  const failures = [];
  for (const name of STATIC_JOB_NAMES) {
    assert.ok(
      typeof selection[name] === 'boolean',
      `Static analysis selection "${name}" must be a boolean`
    );
    const expected = selection[name] ? 'success' : 'skipped';
    const actual = needs[name]?.result;
    if (actual !== expected) {
      failures.push(`${name}: ${actual ?? 'missing'} (expected ${expected})`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`Static analysis failed:\n- ${failures.join('\n- ')}`);
  }
  return { ok: true, selection };
}

export function validateBaseline(value) {
  assert.ok(isPlainObject(value), 'Baseline must be a JSON object');
  assert.equal(
    value.version,
    BASELINE_VERSION,
    `Baseline version must be ${BASELINE_VERSION}, received ${String(value.version)}`
  );
  assert.ok(
    typeof value.reason === 'string' && value.reason.trim().length > 0,
    'Baseline reason must be a non-empty string'
  );
  assert.ok(isPlainObject(value.checks), 'Baseline checks must be an object');

  const expectedKeys = Object.keys(CHECK_SPECS);
  const actualKeys = Object.keys(value.checks);
  for (const key of expectedKeys) {
    assert.ok(Object.hasOwn(value.checks, key), `Baseline is missing check "${key}"`);
  }
  for (const key of actualKeys) {
    assert.ok(Object.hasOwn(CHECK_SPECS, key), `Baseline has unknown check "${key}"`);
  }

  for (const [checkName, expectedKind] of Object.entries(CHECK_SPECS)) {
    const check = value.checks[checkName];
    assert.ok(isPlainObject(check), `Baseline check "${checkName}" must be an object`);
    assert.equal(
      check.kind,
      expectedKind,
      `Baseline check "${checkName}" kind must be "${expectedKind}", received "${String(check.kind)}"`
    );

    if (expectedKind === 'identities') {
      assert.ok(
        Array.isArray(check.entries),
        `Baseline check "${checkName}" entries must be an array`
      );
      for (let i = 0; i < check.entries.length; i += 1) {
        const item = check.entries[i];
        assert.ok(
          typeof item === 'string' && item.length > 0,
          `Baseline check "${checkName}" entry at index ${i} must be a non-empty string`
        );
        if (i > 0) {
          const cmp = compareStrings(check.entries[i - 1], item);
          assert.ok(cmp !== 0, `Baseline check "${checkName}" contains duplicate entry "${item}"`);
          assert.ok(
            cmp < 0,
            `Baseline check "${checkName}" entries must be sorted ("${check.entries[i - 1]}" > "${item}")`
          );
        }
      }
    } else {
      assert.ok(
        isPlainObject(check.entries),
        `Baseline check "${checkName}" entries must be a plain object`
      );
      const keys = Object.keys(check.entries);
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        assert.ok(
          key.length > 0,
          `Baseline check "${checkName}" count key must be a non-empty string`
        );
        if (i > 0) {
          assert.ok(
            compareStrings(keys[i - 1], key) < 0,
            `Baseline check "${checkName}" count keys must be sorted ("${keys[i - 1]}" > "${key}")`
          );
        }
        const count = check.entries[key];
        assert.ok(
          Number.isSafeInteger(count) && count >= 1,
          `Baseline check "${checkName}" count for "${key}" must be a positive safe integer`
        );
      }
    }
  }

  return value;
}

export function compareIdentityRatchet(actualIdentities, baselineIdentities) {
  const actualSet = new Set(actualIdentities);
  const baselineSet = new Set(baselineIdentities);
  const added = [...actualSet].filter((id) => !baselineSet.has(id)).sort(compareStrings);
  const retired = [...baselineSet].filter((id) => !actualSet.has(id)).sort(compareStrings);
  return {
    ok: added.length === 0,
    added,
    retired,
  };
}

export function compareCountRatchet(actualCounts, baselineCounts) {
  const allKeys = sortedUnique([...Object.keys(actualCounts), ...Object.keys(baselineCounts)]);
  const added = [];
  let retiredCount = 0;
  let retiredKeys = 0;

  for (const key of allKeys) {
    const actual = actualCounts[key] ?? 0;
    const baseline = baselineCounts[key] ?? 0;
    if (actual > baseline) {
      added.push({ key, actual, baseline, delta: actual - baseline });
    } else if (actual < baseline) {
      retiredCount += baseline - actual;
      if (actual === 0) {
        retiredKeys += 1;
      }
    }
  }

  return {
    ok: added.length === 0,
    added,
    retiredCount,
    retiredKeys,
  };
}

export function extractEslintFindings(eslintJson, repoRoot) {
  assert.ok(Array.isArray(eslintJson), 'ESLint JSON output must be an array');
  const counts = new Map();
  let totalErrors = 0;

  for (const fileResult of eslintJson) {
    assert.ok(isPlainObject(fileResult), 'ESLint file result must be an object');
    assert.ok(typeof fileResult.filePath === 'string', 'ESLint file result requires filePath');
    assert.ok(Array.isArray(fileResult.messages), 'ESLint file result requires messages array');

    const relFile = normalizeRepoRelativePath(fileResult.filePath, repoRoot);
    assert.ok(
      isInsideRepo(relFile),
      `ESLint file path is outside repository: ${fileResult.filePath}`
    );

    for (const message of fileResult.messages) {
      assert.ok(isPlainObject(message), `ESLint message in ${relFile} must be an object`);
      if (message.fatal === true) {
        throw new Error(`ESLint fatal error in ${relFile}: ${message.message ?? 'unknown error'}`);
      }
      if (message.severity === 2) {
        if (typeof message.ruleId !== 'string' || message.ruleId.length === 0) {
          throw new Error(
            `ESLint error without ruleId in ${relFile}: ${message.message ?? 'unknown error'}`
          );
        }
        const key = `${message.ruleId}|${relFile}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        totalErrors += 1;
      }
    }
  }

  return {
    counts: sortCounts(counts),
    totalErrors,
    filesLinted: eslintJson.length,
  };
}

export function extractDependencyFindings(depcruiseJson) {
  assert.ok(isPlainObject(depcruiseJson), 'dependency-cruiser JSON output must be an object');
  assert.ok(
    Array.isArray(depcruiseJson.modules) && depcruiseJson.modules.length > 0,
    'dependency-cruiser output must contain a non-empty modules array'
  );
  assert.ok(
    Array.isArray(depcruiseJson.summary?.violations),
    'dependency-cruiser output must contain summary.violations array'
  );

  const modulesBySource = new Map();
  const unresolvedSet = new Set();

  for (const mod of depcruiseJson.modules) {
    assert.ok(
      isPlainObject(mod) && typeof mod.source === 'string' && mod.source.length > 0,
      'dependency-cruiser module must have a non-empty source'
    );
    const source = normalizePosix(mod.source);
    modulesBySource.set(source, mod);

    const deps = Array.isArray(mod.dependencies) ? mod.dependencies : [];
    for (const dep of deps) {
      if (
        dep?.couldNotResolve === true &&
        typeof dep.module === 'string' &&
        (dep.module.startsWith('.') ||
          dep.module.startsWith('@/') ||
          dep.module.startsWith('@waypoint/'))
      ) {
        unresolvedSet.add(`${source}|${dep.module}`);
      }
    }
  }

  const strictSet = new Set();
  const ratchetedSet = new Set();

  for (const violation of depcruiseJson.summary.violations) {
    assert.ok(isPlainObject(violation), 'dependency-cruiser violation must be an object');
    const ruleName = violation.rule?.name;
    assert.ok(
      typeof ruleName === 'string' && ruleName.length > 0,
      'dependency-cruiser violation must have rule.name'
    );
    assert.ok(typeof violation.from === 'string', 'dependency-cruiser violation must have from');
    assert.ok(typeof violation.to === 'string', 'dependency-cruiser violation must have to');

    const from = normalizePosix(violation.from);
    const to = normalizePosix(violation.to);
    const sourceModule = modulesBySource.get(from);
    const matchingDeps = (
      Array.isArray(sourceModule?.dependencies) ? sourceModule.dependencies : []
    ).filter((dep) => {
      const resolved = typeof dep?.resolved === 'string' ? normalizePosix(dep.resolved) : '';
      const rawModule = typeof dep?.module === 'string' ? normalizePosix(dep.module) : '';
      return resolved === to || rawModule === to;
    });
    const kindsList = sortedUnique(
      matchingDeps.flatMap((dep) =>
        Array.isArray(dep.dependencyTypes)
          ? dep.dependencyTypes.filter((kind) => typeof kind === 'string' && kind.length > 0)
          : []
      )
    );
    const kinds = kindsList.length > 0 ? kindsList.join(',') : 'unknown';
    const identity = `${ruleName}|${from}|${to}|${kinds}`;

    if (STRICT_DEPENDENCY_RULES.has(ruleName)) {
      strictSet.add(identity);
    } else if (RATCHETED_DEPENDENCY_RULES.has(ruleName)) {
      ratchetedSet.add(identity);
    } else {
      throw new Error(`Unknown dependency-cruiser rule: ${ruleName}`);
    }
  }

  return {
    moduleCount: depcruiseJson.modules.length,
    strictViolations: [...strictSet].sort(compareStrings),
    unresolvedFirstParty: [...unresolvedSet].sort(compareStrings),
    ratchetedIdentities: [...ratchetedSet].sort(compareStrings),
  };
}

export function extractKnipFindings(knipJson) {
  assert.ok(isPlainObject(knipJson), 'Knip JSON output must be an object');
  assert.ok(Array.isArray(knipJson.files), 'Knip JSON output must contain a files array');
  assert.ok(Array.isArray(knipJson.issues), 'Knip JSON output must contain an issues array');

  const identities = new Set();

  for (const file of knipJson.files) {
    assert.ok(
      typeof file === 'string' && file.length > 0,
      'Knip file entry must be a non-empty string'
    );
    identities.add(`files|${normalizePosix(file)}`);
  }

  for (const issue of knipJson.issues) {
    assert.ok(
      isPlainObject(issue) && typeof issue.file === 'string' && issue.file.length > 0,
      'Knip issue must be an object with a non-empty file string'
    );
    const file = normalizePosix(issue.file);

    for (const field of KNIP_ARRAY_FIELDS) {
      if (issue[field] === undefined) continue;
      assert.ok(Array.isArray(issue[field]), `Knip issue "${field}" in ${file} must be an array`);
      for (const item of issue[field]) {
        assert.ok(
          isPlainObject(item) && typeof item.name === 'string' && item.name.length > 0,
          `Knip issue item in "${field}" (${file}) must have a non-empty name`
        );
        identities.add(`${field}|${file}|${item.name}`);
      }
    }

    if (issue.duplicates !== undefined) {
      assert.ok(
        Array.isArray(issue.duplicates),
        `Knip issue "duplicates" in ${file} must be an array`
      );
      for (const group of issue.duplicates) {
        assert.ok(
          Array.isArray(group) && group.length > 0,
          `Knip duplicate group in ${file} must be a non-empty array`
        );
        const names = group
          .map((item) => {
            assert.ok(
              isPlainObject(item) && typeof item.name === 'string' && item.name.length > 0,
              `Knip duplicate entry in ${file} must have a non-empty name`
            );
            return item.name;
          })
          .sort(compareStrings);
        identities.add(`duplicates|${file}|${names.join(',')}`);
      }
    }

    if (issue.enumMembers !== undefined) {
      assert.ok(
        isPlainObject(issue.enumMembers),
        `Knip issue "enumMembers" in ${file} must be an object`
      );
      for (const [enumName, members] of Object.entries(issue.enumMembers)) {
        assert.ok(enumName.length > 0, `Knip enumMembers key in ${file} must be non-empty`);
        assert.ok(
          Array.isArray(members),
          `Knip enumMembers["${enumName}"] in ${file} must be an array`
        );
        for (const item of members) {
          assert.ok(
            isPlainObject(item) && typeof item.name === 'string' && item.name.length > 0,
            `Knip enumMember item in ${file} (${enumName}) must have a non-empty name`
          );
          identities.add(`enumMembers|${file}|${enumName}.${item.name}`);
        }
      }
    }
  }

  return [...identities].sort(compareStrings);
}

export function extractRuffFindings(ruffJson, repoRoot) {
  assert.ok(Array.isArray(ruffJson), 'Ruff JSON output must be an array');
  const counts = new Map();
  let totalFindings = 0;

  for (const item of ruffJson) {
    assert.ok(isPlainObject(item), 'Ruff finding must be an object');
    assert.ok(
      typeof item.code === 'string' && item.code.length > 0,
      `Ruff finding must have a non-empty code (received ${String(item.code)})`
    );
    assert.ok(
      typeof item.filename === 'string' && item.filename.length > 0,
      'Ruff finding must have a non-empty filename'
    );
    const relFile = normalizeRepoRelativePath(item.filename, repoRoot);
    assert.ok(isInsideRepo(relFile), `Ruff file path is outside repository: ${item.filename}`);

    const key = `${item.code}|${relFile}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    totalFindings += 1;
  }

  return {
    counts: sortCounts(counts),
    totalFindings,
  };
}

export function extractClippyFindings(ndjsonText, repoRoot) {
  assert.ok(typeof ndjsonText === 'string', 'Clippy output must be a string');
  const seenSpans = new Set();
  const counts = new Map();
  let totalFindings = 0;

  for (const rawLine of ndjsonText.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;

    let record;
    try {
      record = JSON.parse(line);
    } catch (error) {
      throw new Error(
        `Invalid JSON line in cargo clippy output: ${error instanceof Error ? error.message : String(error)}`
      );
    }

    if (record?.reason !== 'compiler-message') continue;
    const message = record.message;
    assert.ok(isPlainObject(message), 'Clippy compiler-message must contain a message object');

    const level = message.level;
    const code = message.code?.code;

    if (level === 'error' && (typeof code !== 'string' || !code.startsWith('clippy::'))) {
      throw new Error(
        `Cargo clippy compilation error (${code ?? 'no-code'}): ${message.message ?? 'unknown error'}`
      );
    }

    if (level !== 'warning' && level !== 'error') continue;
    if (typeof code !== 'string' || code.length === 0) continue;

    const spans = Array.isArray(message.spans) ? message.spans : [];
    const primarySpan = spans.find((span) => span?.is_primary === true) ?? spans[0];
    if (
      !primarySpan ||
      typeof primarySpan.file_name !== 'string' ||
      primarySpan.file_name.length === 0
    ) {
      continue;
    }

    const relFile = normalizeRepoRelativePath(primarySpan.file_name, repoRoot);
    if (!isInsideRepo(relFile)) continue;

    const spanKey = `${code}|${relFile}|${primarySpan.line_start}|${primarySpan.column_start}|${primarySpan.line_end}|${primarySpan.column_end}`;
    if (seenSpans.has(spanKey)) continue;
    seenSpans.add(spanKey);

    const key = `${code}|${relFile}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    totalFindings += 1;
  }

  return {
    counts: sortCounts(counts),
    totalFindings,
  };
}

export function readPinnedRuffVersion(repoRoot) {
  const lockPath = path.join(repoRoot, 'apps/api/uv.lock');
  const content = readFileSync(lockPath, 'utf8');
  const match = content.match(
    /^\[\[package\]\]\r?\nname\s*=\s*"ruff"\r?\nversion\s*=\s*"([^"]+)"/mu
  );
  if (!match?.[1]) {
    throw new Error(`Could not find pinned ruff version in ${lockPath}`);
  }
  return match[1];
}

export async function runEslint(repoRoot, { base } = {}) {
  const trackedRaw = execFileSync(
    'git',
    ['-C', repoRoot, 'ls-files', '-z', '--', 'apps/desktop/src', 'packages', 'scripts'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  let files = trackedRaw
    .split('\0')
    .filter((file) => file.length > 0)
    .map(normalizePosix)
    .filter((file) => isEslintTargetFile(file) && existsSync(path.join(repoRoot, file)));

  if (base) {
    assert.ok(
      typeof base === 'string' && base.length > 0 && !base.startsWith('-'),
      `Invalid --base reference: ${base}`
    );
    const changedRaw = execFileSync(
      'git',
      [
        '-C',
        repoRoot,
        'diff',
        '--name-only',
        '--no-renames',
        '--diff-filter=ACMR',
        '-z',
        base,
        'HEAD',
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    );
    const changedSet = new Set(
      changedRaw
        .split('\0')
        .filter((file) => file.length > 0)
        .map(normalizePosix)
    );
    files = files.filter((file) => changedSet.has(file));
  }

  files.sort(compareStrings);
  if (files.length === 0) {
    return { counts: {}, totalErrors: 0, filesLinted: 0, lintedFiles: [] };
  }

  const chunks = [];
  for (let i = 0; i < files.length; i += ESLINT_CHUNK_SIZE) {
    chunks.push(files.slice(i, i + ESLINT_CHUNK_SIZE));
  }

  const eslintBin = path.join(repoRoot, 'node_modules/.bin/eslint');
  const concurrency = Math.min(ESLINT_MAX_CONCURRENCY, Math.max(1, os.availableParallelism()));
  const nodeOptions = [process.env.NODE_OPTIONS, '--max-old-space-size=2048']
    .filter(Boolean)
    .join(' ');
  const env = { ...process.env, NODE_OPTIONS: nodeOptions };

  const chunkResults = await runWithConcurrency(chunks, concurrency, async (chunk) => {
    const result = await runCommandAsync(eslintBin, ['--format', 'json', ...chunk], {
      cwd: repoRoot,
      env,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.status !== 0 && result.status !== 1) {
      throw new Error(
        `ESLint failed with status ${result.status ?? result.signal}: ${result.stderr.trim()}`
      );
    }
    return parseJsonOutput('eslint', result.stdout, result.stderr);
  });

  const findings = extractEslintFindings(chunkResults.flat(), repoRoot);
  return { ...findings, lintedFiles: files };
}

export async function runDependencies(repoRoot) {
  const binPath = path.join(repoRoot, 'node_modules/dependency-cruiser/bin/dependency-cruise.mjs');
  const result = await runCommandAsync(
    process.execPath,
    [
      '--max-old-space-size=6144',
      binPath,
      'apps/desktop/src',
      'packages',
      '--config',
      '.dependency-cruiser.cjs',
      '--ts-config',
      'tsconfig.architecture.json',
      '--exclude',
      DEPCRUISE_EXCLUDE,
      '--output-type',
      'json',
    ],
    {
      cwd: repoRoot,
      env: process.env,
      maxBuffer: 256 * 1024 * 1024,
    }
  );
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(
      `dependency-cruiser failed with status ${result.status ?? result.signal}: ${result.stderr.trim()}`
    );
  }
  const parsed = parseJsonOutput('dependency-cruiser', result.stdout, result.stderr);
  return extractDependencyFindings(parsed);
}

export async function runKnip(repoRoot) {
  const binPath = path.join(repoRoot, 'node_modules/knip/bin/knip.js');
  const result = await runCommandAsync(
    process.execPath,
    ['--max-old-space-size=6144', binPath, '--config', 'knip.json', '--reporter', 'json'],
    {
      cwd: repoRoot,
      env: process.env,
      maxBuffer: 64 * 1024 * 1024,
    }
  );
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(
      `knip failed with status ${result.status ?? result.signal}: ${result.stderr.trim()}`
    );
  }
  const parsed = parseJsonOutput('knip', result.stdout, result.stderr);
  return extractKnipFindings(parsed);
}

function resolveRuffCommand(repoRoot, env = process.env) {
  if (typeof env.RUFF_BIN === 'string' && env.RUFF_BIN.trim().length > 0) {
    return { command: env.RUFF_BIN.trim(), prefixArgs: [] };
  }
  const venvRuff = path.join(repoRoot, 'apps/api/.venv/bin/ruff');
  try {
    accessSync(venvRuff, constants.X_OK);
    return { command: venvRuff, prefixArgs: [] };
  } catch {
    const pinnedVersion = readPinnedRuffVersion(repoRoot);
    return { command: 'uvx', prefixArgs: ['--from', `ruff==${pinnedVersion}`, 'ruff'] };
  }
}

export async function runRuff(repoRoot) {
  const { command, prefixArgs } = resolveRuffCommand(repoRoot);
  const result = await runCommandAsync(
    command,
    [...prefixArgs, 'check', 'apps/api', 'packages/annotation', '--output-format', 'json'],
    {
      cwd: repoRoot,
      env: process.env,
      maxBuffer: 64 * 1024 * 1024,
    }
  );
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(
      `ruff failed with status ${result.status ?? result.signal}: ${result.stderr.trim()}`
    );
  }
  const parsed = parseJsonOutput('ruff', result.stdout, result.stderr);
  return extractRuffFindings(parsed, repoRoot);
}

export async function runClippy(repoRoot) {
  const result = await runCommandAsync(
    'cargo',
    ['clippy', '--workspace', '--all-targets', '--locked', '--message-format=json'],
    {
      cwd: repoRoot,
      env: process.env,
      maxBuffer: 64 * 1024 * 1024,
    }
  );
  if (result.status !== 0) {
    throw new Error(
      `cargo clippy failed with status ${result.status ?? result.signal}: ${result.stderr.trim()}`
    );
  }
  return extractClippyFindings(result.stdout, repoRoot);
}

function parseOnlyFlag(rawValue) {
  const allChecks = Object.keys(CHECK_SPECS);
  if (!rawValue) return allChecks;
  const requested = rawValue
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (requested.length === 0) {
    throw new Error('--only requires at least one check name');
  }
  for (const name of requested) {
    if (!Object.hasOwn(CHECK_SPECS, name)) {
      throw new Error(`Unknown check "${name}". Valid checks: ${allChecks.join(', ')}`);
    }
  }
  const requestedSet = new Set(requested);
  return allChecks.filter((name) => requestedSet.has(name));
}

function readChangedPathsFromGit(repoRoot, base) {
  assert.ok(
    typeof base === 'string' && base.length > 0 && !base.startsWith('-') && !/[\s\0]/u.test(base),
    `Invalid --base reference: ${base}`
  );
  const changedRaw = execFileSync(
    'git',
    ['-C', repoRoot, 'diff', '--name-only', '--no-renames', '-z', base, 'HEAD'],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  );
  return changedRaw
    .split('\0')
    .filter((file) => file.length > 0)
    .map(normalizePosix)
    .sort(compareStrings);
}

function parseCliArgs(argv) {
  const [command, ...rest] = argv;
  if (command !== 'check' && command !== 'update-baseline' && command !== 'plan') {
    throw new Error(
      `Expected subcommand "check", "update-baseline", or "plan", received "${command ?? ''}"`
    );
  }

  const options = {
    command,
    only: null,
    baseline: null,
    out: null,
    base: null,
    parallel: false,
    reason: null,
  };

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    const readNextValue = (flag) => {
      if (i + 1 >= rest.length) {
        throw new Error(`Missing value for ${flag}`);
      }
      i += 1;
      return rest[i];
    };

    if (token === '--only') {
      if (command === 'plan') throw new Error('--only is not valid for "plan"');
      options.only = readNextValue('--only');
    } else if (token === '--baseline') {
      if (command === 'plan') throw new Error('--baseline is not valid for "plan"');
      options.baseline = readNextValue('--baseline');
    } else if (token === '--out') {
      if (command !== 'check' && command !== 'plan') {
        throw new Error('--out is only valid for "check" or "plan"');
      }
      options.out = readNextValue('--out');
    } else if (token === '--base') {
      if (command !== 'check' && command !== 'plan') {
        throw new Error('--base is only valid for "check" or "plan"');
      }
      options.base = readNextValue('--base');
    } else if (token === '--parallel') {
      if (command !== 'check') throw new Error('--parallel is only valid for "check"');
      options.parallel = true;
    } else if (token === '--reason') {
      if (command !== 'update-baseline') {
        throw new Error('--reason is only valid for "update-baseline"');
      }
      options.reason = readNextValue('--reason');
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }

  return {
    ...options,
    checks: command === 'plan' ? [] : parseOnlyFlag(options.only),
  };
}

function filterBaselineCountsByFiles(baselineCounts, lintedFiles) {
  const fileSet = new Set(lintedFiles);
  const filtered = {};
  for (const [key, count] of Object.entries(baselineCounts)) {
    const separator = key.indexOf('|');
    const relFile = separator === -1 ? '' : key.slice(separator + 1);
    if (fileSet.has(relFile)) {
      filtered[key] = count;
    }
  }
  return filtered;
}

function formatLimitedList(items, formatter) {
  const shown = items.slice(0, MAX_DIAGNOSTIC_ITEMS).map(formatter);
  if (items.length > MAX_DIAGNOSTIC_ITEMS) {
    shown.push(`  ... and ${items.length - MAX_DIAGNOSTIC_ITEMS} more (${items.length} total)`);
  }
  return shown;
}

function formatSummaryMarkdown(checkReports) {
  const lines = [
    '## Static analysis',
    '',
    '| Check | Status | Current | Baseline | Added | Retired |',
    '| --- | --- | --: | --: | --: | --: |',
  ];

  for (const [name, report] of Object.entries(checkReports)) {
    if (report.error) {
      lines.push(`| ${name} | error | - | - | - | - |`);
      continue;
    }
    const status = report.ok ? 'pass' : 'fail';
    if (report.kind === 'counts') {
      const addedTotal = report.added.reduce((sum, item) => sum + item.delta, 0);
      lines.push(
        `| ${name} | ${status} | ${report.currentTotal} | ${report.baselineTotal} | ${addedTotal} | ${report.retiredCount} |`
      );
    } else if (name === 'dependencies') {
      const extra = [];
      if (report.strictViolations.length > 0) {
        extra.push(`${report.strictViolations.length} strict`);
      }
      if (report.unresolvedFirstParty.length > 0) {
        extra.push(`${report.unresolvedFirstParty.length} unresolved`);
      }
      const statusText = extra.length > 0 ? `${status} (${extra.join(', ')})` : status;
      lines.push(
        `| ${name} | ${statusText} | ${report.currentCount} | ${report.baselineCount} | ${report.added.length} | ${report.retired.length} |`
      );
    } else {
      lines.push(
        `| ${name} | ${status} | ${report.currentCount} | ${report.baselineCount} | ${report.added.length} | ${report.retired.length} |`
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

function formatFailureDiagnostics(checkReports) {
  const lines = [];
  for (const [name, report] of Object.entries(checkReports)) {
    if (report.ok) continue;
    if (report.error) {
      lines.push(`[${name}] error: ${report.error}`);
      continue;
    }
    if (name === 'dependencies') {
      if (report.strictViolations.length > 0) {
        lines.push(
          `[dependencies] ${report.strictViolations.length} strict architectural violation(s):`
        );
        lines.push(...formatLimitedList(report.strictViolations, (item) => `  ! ${item}`));
      }
      if (report.unresolvedFirstParty.length > 0) {
        lines.push(
          `[dependencies] ${report.unresolvedFirstParty.length} unresolved first-party import(s):`
        );
        lines.push(...formatLimitedList(report.unresolvedFirstParty, (item) => `  ? ${item}`));
      }
      if (report.added.length > 0) {
        lines.push(`[dependencies] ${report.added.length} new ratcheted violation(s):`);
        lines.push(...formatLimitedList(report.added, (item) => `  + ${item}`));
      }
    } else if (report.kind === 'counts') {
      const addedTotal = report.added.reduce((sum, item) => sum + item.delta, 0);
      lines.push(`[${name}] ${addedTotal} new finding(s) across ${report.added.length} key(s):`);
      lines.push(
        ...formatLimitedList(
          report.added,
          (item) =>
            `  + ${item.key} (actual=${item.actual}, baseline=${item.baseline}, +${item.delta})`
        )
      );
    } else {
      lines.push(`[${name}] ${report.added.length} new finding(s):`);
      lines.push(...formatLimitedList(report.added, (item) => `  + ${item}`));
    }
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

function writeJsonAtomic(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    renameSync(tempPath, filePath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

function writeReceipt(outPath, value) {
  if (!outPath) return;
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function readAndValidateBaseline(baselinePath) {
  assert.ok(existsSync(baselinePath), `Static analysis baseline not found: ${baselinePath}`);
  const parsed = JSON.parse(readFileSync(baselinePath, 'utf8'));
  return validateBaseline(parsed);
}

async function executeCheck(checkName, { repoRoot, baseline, base, runners }) {
  const kind = CHECK_SPECS[checkName];
  try {
    if (checkName === 'eslint') {
      const actual = await runners.eslint(repoRoot, { base: base ?? undefined });
      const baselineCounts =
        base && Array.isArray(actual.lintedFiles)
          ? filterBaselineCountsByFiles(baseline.checks.eslint.entries, actual.lintedFiles)
          : baseline.checks.eslint.entries;
      const diff = compareCountRatchet(actual.counts, baselineCounts);
      return {
        kind,
        ok: diff.ok,
        filesLinted: actual.filesLinted,
        currentTotal: actual.totalErrors,
        baselineTotal: sumCounts(baselineCounts),
        added: diff.added,
        retiredCount: diff.retiredCount,
        retiredKeys: diff.retiredKeys,
      };
    }
    if (checkName === 'dependencies') {
      const actual = await runners.dependencies(repoRoot);
      const baselineEntries = baseline.checks.dependencies.entries;
      const diff = compareIdentityRatchet(actual.ratchetedIdentities, baselineEntries);
      const ok =
        actual.strictViolations.length === 0 && actual.unresolvedFirstParty.length === 0 && diff.ok;
      return {
        kind,
        ok,
        moduleCount: actual.moduleCount,
        strictViolations: actual.strictViolations,
        unresolvedFirstParty: actual.unresolvedFirstParty,
        currentCount: actual.ratchetedIdentities.length,
        baselineCount: baselineEntries.length,
        added: diff.added,
        retired: diff.retired,
      };
    }
    if (checkName === 'knip') {
      const actual = await runners.knip(repoRoot);
      const baselineEntries = baseline.checks.knip.entries;
      const diff = compareIdentityRatchet(actual, baselineEntries);
      return {
        kind,
        ok: diff.ok,
        currentCount: actual.length,
        baselineCount: baselineEntries.length,
        added: diff.added,
        retired: diff.retired,
      };
    }
    if (checkName === 'ruff') {
      const actual = await runners.ruff(repoRoot);
      const baselineCounts = baseline.checks.ruff.entries;
      const diff = compareCountRatchet(actual.counts, baselineCounts);
      return {
        kind,
        ok: diff.ok,
        currentTotal: actual.totalFindings,
        baselineTotal: sumCounts(baselineCounts),
        added: diff.added,
        retiredCount: diff.retiredCount,
        retiredKeys: diff.retiredKeys,
      };
    }
    if (checkName === 'clippy') {
      const actual = await runners.clippy(repoRoot);
      const baselineCounts = baseline.checks.clippy.entries;
      const diff = compareCountRatchet(actual.counts, baselineCounts);
      return {
        kind,
        ok: diff.ok,
        currentTotal: actual.totalFindings,
        baselineTotal: sumCounts(baselineCounts),
        added: diff.added,
        retiredCount: diff.retiredCount,
        retiredKeys: diff.retiredKeys,
      };
    }
    throw new Error(`Unknown check "${checkName}"`);
  } catch (error) {
    return {
      kind,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function main(argv, runtime = {}) {
  const repoRoot = path.resolve(runtime.repoRoot ?? DEFAULT_REPO_ROOT);
  const env = runtime.env ?? process.env;
  const stdout = runtime.stdout ?? process.stdout;
  const stderr = runtime.stderr ?? process.stderr;
  const runners = {
    eslint: runEslint,
    dependencies: runDependencies,
    knip: runKnip,
    ruff: runRuff,
    clippy: runClippy,
    ...(runtime.runners ?? {}),
  };

  const parsed = parseCliArgs(argv);

  if (parsed.command === 'plan') {
    const base = typeof parsed.base === 'string' && parsed.base.length > 0 ? parsed.base : null;
    if (base !== null) {
      assert.ok(
        !base.startsWith('-') && !/[\s\0]/u.test(base),
        `Invalid --base reference: ${base}`
      );
    }

    let changedPaths;
    let selection;
    if (base !== null) {
      changedPaths =
        runtime.changedPaths !== undefined
          ? runtime.changedPaths
          : readChangedPathsFromGit(repoRoot, base);
      assert.ok(Array.isArray(changedPaths), 'changedPaths must be an array');
      selection =
        changedPaths.length === 0
          ? {
              js: false,
              eslintFull: false,
              ruff: false,
              clippy: false,
              reason: 'no-static-inputs',
            }
          : selectStaticAnalysisChecks(changedPaths);
    } else {
      changedPaths = [];
      selection = selectStaticAnalysisChecks([]);
    }

    const plan = {
      version: BASELINE_VERSION,
      command: 'plan',
      base,
      changedPathCount: changedPaths.length,
      ...selection,
    };

    const outPath = parsed.out ? path.resolve(parsed.out) : null;
    writeReceipt(outPath, plan);
    stdout.write(`${JSON.stringify(plan, null, 2)}\n`);

    if (env.GITHUB_OUTPUT) {
      const outputLines = [
        `js=${selection.js}`,
        `eslint_full=${selection.eslintFull}`,
        `ruff=${selection.ruff}`,
        `clippy=${selection.clippy}`,
        `base=${base ?? ''}`,
        `reason=${selection.reason}`,
      ];
      appendFileSync(env.GITHUB_OUTPUT, `${outputLines.join('\n')}\n`, 'utf8');
    }

    return 0;
  }

  const baselinePath = parsed.baseline
    ? path.resolve(parsed.baseline)
    : path.join(repoRoot, DEFAULT_BASELINE_PATH);

  if (parsed.command === 'update-baseline') {
    if (isCiEnvironment(env)) {
      throw new Error('Refusing to run update-baseline inside a CI environment');
    }
    if (typeof parsed.reason !== 'string' || parsed.reason.trim().length < MIN_REASON_LENGTH) {
      throw new Error(
        `update-baseline requires --reason with at least ${MIN_REASON_LENGTH} characters`
      );
    }

    const allChecks = Object.keys(CHECK_SPECS);
    let existingChecks = null;
    if (existsSync(baselinePath)) {
      existingChecks = readAndValidateBaseline(baselinePath).checks;
    } else if (parsed.checks.length !== allChecks.length) {
      throw new Error(
        `Cannot create initial baseline at ${baselinePath} with --only; run without --only to capture all checks`
      );
    }

    const nextChecks = existingChecks ? { ...existingChecks } : {};
    for (const checkName of parsed.checks) {
      if (checkName === 'eslint') {
        const result = await runners.eslint(repoRoot, {});
        nextChecks.eslint = { kind: 'counts', entries: result.counts };
      } else if (checkName === 'dependencies') {
        const result = await runners.dependencies(repoRoot);
        if (result.strictViolations.length > 0 || result.unresolvedFirstParty.length > 0) {
          const lines = ['Refusing to update baseline while strict dependency checks fail:'];
          if (result.strictViolations.length > 0) {
            lines.push(`Strict violations (${result.strictViolations.length}):`);
            lines.push(...formatLimitedList(result.strictViolations, (item) => `  ! ${item}`));
          }
          if (result.unresolvedFirstParty.length > 0) {
            lines.push(`Unresolved first-party imports (${result.unresolvedFirstParty.length}):`);
            lines.push(...formatLimitedList(result.unresolvedFirstParty, (item) => `  ? ${item}`));
          }
          throw new Error(lines.join('\n'));
        }
        nextChecks.dependencies = { kind: 'identities', entries: result.ratchetedIdentities };
      } else if (checkName === 'knip') {
        const result = await runners.knip(repoRoot);
        nextChecks.knip = { kind: 'identities', entries: result };
      } else if (checkName === 'ruff') {
        const result = await runners.ruff(repoRoot);
        nextChecks.ruff = { kind: 'counts', entries: result.counts };
      } else if (checkName === 'clippy') {
        const result = await runners.clippy(repoRoot);
        nextChecks.clippy = { kind: 'counts', entries: result.counts };
      }
    }

    const nextBaseline = validateBaseline({
      version: BASELINE_VERSION,
      reason: parsed.reason.trim(),
      checks: Object.fromEntries(allChecks.map((name) => [name, nextChecks[name]])),
    });

    writeJsonAtomic(baselinePath, nextBaseline);
    stdout.write(`Updated baseline at ${baselinePath} (${parsed.checks.join(', ')})\n`);
    return 0;
  }

  const outPath = parsed.out ? path.resolve(parsed.out) : null;
  let baseline;
  try {
    baseline = readAndValidateBaseline(baselinePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeReceipt(outPath, {
      version: BASELINE_VERSION,
      command: 'check',
      ok: false,
      generatedAt: new Date().toISOString(),
      baselinePath,
      base: parsed.base,
      error: message,
      checks: {},
    });
    throw error;
  }

  const resultsByCheck = new Map();
  const checkContext = { repoRoot, baseline, base: parsed.base, runners };

  if (parsed.parallel && parsed.checks.length > 1) {
    const remainingChecks = [];
    for (const checkName of parsed.checks) {
      if (checkName === 'eslint') {
        resultsByCheck.set(checkName, await executeCheck(checkName, checkContext));
      } else {
        remainingChecks.push(checkName);
      }
    }
    if (remainingChecks.length > 0) {
      const parallelResults = await Promise.all(
        remainingChecks.map(async (checkName) => [
          checkName,
          await executeCheck(checkName, checkContext),
        ])
      );
      for (const [checkName, report] of parallelResults) {
        resultsByCheck.set(checkName, report);
      }
    }
  } else {
    for (const checkName of parsed.checks) {
      resultsByCheck.set(checkName, await executeCheck(checkName, checkContext));
    }
  }

  const checkReports = {};
  let overallOk = true;
  for (const checkName of parsed.checks) {
    const report = resultsByCheck.get(checkName);
    checkReports[checkName] = report;
    if (!report.ok) {
      overallOk = false;
    }
  }

  const receipt = {
    version: BASELINE_VERSION,
    command: 'check',
    ok: overallOk,
    generatedAt: new Date().toISOString(),
    baselinePath,
    base: parsed.base,
    checks: checkReports,
  };
  writeReceipt(outPath, receipt);

  const summary = formatSummaryMarkdown(checkReports);
  stdout.write(summary);
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, summary, 'utf8');
  }

  const diagnostics = formatFailureDiagnostics(checkReports);
  if (diagnostics) {
    stderr.write(diagnostics);
  }

  return overallOk ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
