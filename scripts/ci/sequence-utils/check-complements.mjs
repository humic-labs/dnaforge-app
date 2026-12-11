import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectPreflightWork, workspaceProjects } from '../preflight.mjs';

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

function runPackage(root, scratch, project, label) {
  const reportPath = join(scratch, project.name.replaceAll('/', '-') + '-' + label + '.json');
  const command = [
    '--dir',
    project.path,
    'run',
    'test',
    '--reporter=json',
    '--outputFile=' + reportPath,
  ];
  const result = spawnSync('pnpm', command, { cwd: root, stdio: 'inherit', timeout: 10 * 60_000 });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const files = report.testResults.map((suite) => ({
    path: suite.name.slice(root.length + 1),
    cases: suite.assertionResults.map((test) => ({ name: test.fullName, status: test.status })),
  }));
  assert.ok(files.length && files.every((file) => file.path.startsWith(project.path + '/')));
  const cases = files.flatMap((file) =>
    file.cases.map((value) => ({ ...value, name: file.path + ' > ' + value.name }))
  );
  return {
    project: project.name,
    path: project.path,
    command: command.slice(0, -1),
    exitCode: result.status,
    fileRoster: files.map((file) => file.path).sort(),
    executed: cases.filter(({ status }) => ['passed', 'failed'].includes(status)).length,
    skipped: cases
      .filter(({ status }) => !['passed', 'failed'].includes(status))
      .map(({ name }) => name)
      .sort(),
    failures: cases
      .filter(({ status }) => status === 'failed')
      .map(({ name }) => name)
      .sort(),
  };
}

function runSuite(root, scratch, phase, source, projects) {
  writeFileSync(join(root, implementation), source);
  const packages = projects.map((project) => runPackage(root, scratch, project, phase));
  return {
    phase,
    sourceDigest: digest(source),
    packages,
    exitCode: Math.max(...packages.map((entry) => entry.exitCode)),
    fileRoster: packages.flatMap((entry) => entry.fileRoster),
    executed: packages.reduce((total, entry) => total + entry.executed, 0),
    failures: packages.flatMap((entry) => entry.failures),
  };
}

export function validateVariant(observations, variant) {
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
  const mappingAssertion =
    packageRoot +
    '/src/iupac.test.ts > IUPAC complement table complements ' +
    variant.base +
    ' to ' +
    variant.expected;
  for (const red of [fault, repeated]) {
    assert.ok(
      red.failures.includes(mappingAssertion),
      'Missing named failure: ' + mappingAssertion
    );
  }
}

function main(root, base, alternativeIndex, out) {
  assert.equal(process.env.GITHUB_REPOSITORY, 'humic-labs/dnaforge-app');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const sha = git('rev-parse', 'HEAD');
  assert.equal(sha, process.env.GITHUB_SHA);
  assert.equal(git('status', '--porcelain', '--', implementation), '');
  const original = readFileSync(join(root, implementation), 'utf8');
  const variant = complementVariants(original, base)[alternativeIndex];
  assert.ok(variant, 'Missing complement alternative');
  const inventory = workspaceProjects(root);
  const selected = selectPreflightWork([implementation], inventory).packagesRequired;
  const projects = selected.map((path) => inventory.find((project) => project.path === path));
  assert.ok(projects.some((project) => project.path === packageRoot));
  const scratch = mkdtempSync(join(tmpdir(), 'sequence-complements-'));
  const result = {
    schema: 'sequence-complement-suite.v2',
    repository: process.env.GITHUB_REPOSITORY,
    sha,
    run: process.env.GITHUB_RUN_ID,
    attempt: process.env.GITHUB_RUN_ATTEMPT,
    implementation,
    projects: projects.map(({ name, path }) => ({ name, path })),
    base,
    variants: [],
  };
  try {
    const observations = [];
    result.variants.push({
      base,
      expected: variant.expected,
      alternative: variant.alternative,
      observations,
    });
    for (const [phase, content] of [
      ['baseline', original],
      ['control', original + '\n'],
      ['fault', variant.source],
      ['reverted', original],
      ['repeated-fault', variant.source],
    ]) {
      observations.push(runSuite(root, scratch, phase, content, projects));
    }
    validateVariant(observations, variant);
  } finally {
    writeFileSync(join(root, implementation), original);
    rmSync(scratch, { recursive: true, force: true });
    writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.cwd(), process.argv[2], Number(process.argv[3]), process.argv[4]);
}
