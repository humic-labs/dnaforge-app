import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const alphabet = ['A', 'C', 'G', 'T'];
const packageRoot = 'packages/core/sequence-utils';
const implementation = packageRoot + '/src/iupac.ts';
const digest = (value) => createHash('sha256').update(value).digest('hex');

export function complementVariants(source, base) {
  assert.ok(alphabet.includes(base));
  const match = /\bconst BASE_COMPLEMENT\b[^=]*=\s*\{([^{}]+)\}/g;
  const tables = [...source.matchAll(match)];
  assert.equal(tables.length, 1, 'Expected one canonical complement table');
  const table = tables[0];
  const values = [...table[1].matchAll(/\b([ACGT]):\s*'([ACGT])'/g)];
  assert.deepEqual(values.map((value) => value[1]).sort(), alphabet);
  const cell = values.find((value) => value[1] === base);
  const offset =
    table.index + table[0].indexOf(table[1]) + cell.index + cell[0].lastIndexOf(cell[2]);
  return alphabet
    .filter((alternative) => alternative !== cell[2])
    .map((alternative) => ({
      base,
      expected: cell[2],
      alternative,
      source: source.slice(0, offset) + alternative + source.slice(offset + 1),
    }));
}

function runSuite(root, scratch, phase, source, label) {
  writeFileSync(join(root, implementation), source);
  const reportPath = join(scratch, label + '.json');
  const command = [
    '--dir',
    packageRoot,
    'exec',
    'vitest',
    'run',
    '--reporter=json',
    '--outputFile=' + reportPath,
  ];
  const result = spawnSync('pnpm', command, { cwd: root, stdio: 'inherit', timeout: 5 * 60_000 });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const files = report.testResults.map((suite) => ({
    path: suite.name.slice(root.length + 1),
    failures: suite.assertionResults
      .filter((test) => test.status === 'failed')
      .map((test) => test.fullName),
    assertions: suite.assertionResults.filter((test) => ['failed', 'passed'].includes(test.status))
      .length,
  }));
  assert.ok(files.length && files.every((file) => file.path.startsWith(packageRoot + '/')));
  return {
    phase,
    sourceDigest: digest(source),
    exitCode: result.status,
    command: command.slice(0, -1),
    fileRoster: files.map((file) => file.path).sort(),
    executed: files.reduce((n, file) => n + file.assertions, 0),
    failures: files.flatMap((file) => file.failures.map((name) => file.path + ' > ' + name)).sort(),
  };
}

export function validateVariant(observations) {
  assert.deepEqual(
    observations.map((observation) => observation.phase),
    ['baseline', 'control', 'fault', 'reverted', 'repeated-fault']
  );
  const [base, control, fault, reverted, repeated] = observations;
  for (const step of observations) {
    assert.ok(step.executed > 0, 'The suite executed no assertions');
    assert.deepEqual(step.fileRoster, base.fileRoster, 'The selected test files changed');
  }
  for (const green of [base, control, reverted]) {
    assert.equal(green.exitCode, 0, green.phase + ' failed');
    assert.deepEqual(green.failures, []);
  }
  assert.equal(reverted.sourceDigest, base.sourceDigest);
  assert.notEqual(control.sourceDigest, base.sourceDigest);
  assert.notEqual(fault.sourceDigest, base.sourceDigest);
  assert.equal(repeated.sourceDigest, fault.sourceDigest);
  for (const red of [fault, repeated]) {
    assert.equal(red.exitCode, 1, red.phase + ' did not fail against the changed mapping');
    assert.ok(red.failures.length, 'The changed mapping produced no failing assertion');
  }
  assert.deepEqual(
    repeated.failures,
    fault.failures,
    'The same mapping produced different failures'
  );
}

function main(root, base, out) {
  assert.equal(process.env.GITHUB_REPOSITORY, 'humic-labs/dnaforge-app');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const sha = git('rev-parse', 'HEAD');
  assert.equal(sha, process.env.GITHUB_SHA);
  assert.equal(git('status', '--porcelain', '--', implementation), '');
  const original = readFileSync(join(root, implementation), 'utf8');
  const variants = complementVariants(original, base);
  const scratch = mkdtempSync(join(tmpdir(), 'sequence-complements-'));
  const result = {
    schema: 'sequence-complement-suite.v1',
    repository: process.env.GITHUB_REPOSITORY,
    sha,
    run: process.env.GITHUB_RUN_ID,
    attempt: process.env.GITHUB_RUN_ATTEMPT,
    implementation,
    package: packageRoot,
    base,
    variants: [],
  };
  try {
    const baseline = runSuite(root, scratch, 'baseline', original, 'baseline');
    const control = runSuite(root, scratch, 'control', original + '\n', 'control');
    for (const variant of variants) {
      const observations = [baseline, control];
      const receipt = {
        base,
        expected: variant.expected,
        alternative: variant.alternative,
        observations,
      };
      result.variants.push(receipt);
      for (const [name, content] of [
        ['fault', variant.source],
        ['reverted', original],
        ['repeated-fault', variant.source],
      ]) {
        observations.push(runSuite(root, scratch, name, content, variant.alternative + '-' + name));
      }
      validateVariant(observations);
    }
  } finally {
    writeFileSync(join(root, implementation), original);
    rmSync(scratch, { recursive: true, force: true });
    writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.cwd(), process.argv[2], process.argv[3]);
}
