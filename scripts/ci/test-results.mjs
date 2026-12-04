import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const VITEST = {
  passed: 'passed',
  failed: 'failed',
  skipped: 'skipped',
  pending: 'skipped',
  todo: 'skipped',
  disabled: 'skipped',
};
const CARGO = { ok: 'passed', FAILED: 'failed', ignored: 'skipped' };
const JOB = {
  success: 'passed',
  neutral: 'passed',
  skipped: 'skipped',
  failure: 'failed',
  timed_out: 'failed',
  startup_failure: 'failed',
  action_required: 'failed',
};
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const MESSAGE_LIMIT = 2000;

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const clip = (text) => (text ? String(text).slice(0, MESSAGE_LIMIT) : undefined);
const unescape = (text) =>
  text.replace(/&(#x[\da-f]+|#\d+|\w+);/giu, (whole, code) =>
    code[0] !== '#'
      ? (ENTITIES[code] ?? whole)
      : String.fromCodePoint(
          code[1].toLowerCase() === 'x' ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1))
        )
  );
const attributes = (text) =>
  Object.fromEntries(
    [...text.matchAll(/([\w:-]+)="([^"]*)"/gu)].map(([, k, v]) => [k, unescape(v)])
  );

function files(directory, test) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? files(full, test) : test(entry.name) ? [full] : [];
  });
}

export function vitestTests(suite, report, fileName) {
  return report.testResults.flatMap((result) => {
    const file = fileName(result.name);
    const fileStatus = VITEST[result.status] ?? 'failed';
    return [
      {
        suite,
        file,
        name: '',
        status: fileStatus,
        message: fileStatus === 'failed' ? clip(result.message) : undefined,
      },
      ...result.assertionResults.map((test) => {
        const status = VITEST[test.status] ?? 'failed';
        return {
          suite,
          file,
          name: [...test.ancestorTitles, test.title].join(' > '),
          status,
          durationMs: Number.isFinite(test.duration) ? Math.round(test.duration) : undefined,
          message: status === 'failed' ? clip(test.failureMessages?.[0]) : undefined,
        };
      }),
    ];
  });
}

export function junitTests(suite, xml) {
  return [...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/gu)].map(
    ([, head, body = '']) => {
      const test = attributes(head);
      const failure = /<(?:failure|error)\b([^>]*)/u.exec(body);
      const time = Number(test.time);
      return {
        suite,
        file: test.classname ?? '',
        name: test.name ?? '',
        status: failure ? 'failed' : /<skipped\b/u.test(body) ? 'skipped' : 'passed',
        durationMs: Number.isFinite(time) ? Math.round(time * 1000) : undefined,
        message: failure ? clip(attributes(failure[1]).message) : undefined,
      };
    }
  );
}

export function cargoTests(log) {
  const tests = [];
  let file;
  for (const raw of log.split('\n')) {
    const line = raw.replace(/\u001b\[[\d;]*m/gu, '').trimEnd();
    const binary = /\bRunning (?:unittests )?(\S+) \((\S+)\)$/u.exec(line);
    if (binary) {
      const crate =
        /\/build\/([^/]+)\//u.exec(binary[2])?.[1] ??
        path.basename(binary[2]).replace(/-[\da-f]+(?:\.exe)?$/u, '');
      file = `${crate}/${binary[1]}`;
      continue;
    }
    const doc = /^\s*Doc-tests (\S+)$/u.exec(line);
    if (doc) {
      file = `${doc[1]}/doc`;
      continue;
    }
    const test = /^test (.+) \.\.\. (ok|FAILED|ignored)\b/u.exec(line);
    if (!test) continue;
    assert.ok(file, `Rust test ${test[1]} precedes its test binary`);
    tests.push({ suite: 'rust', file, name: test[1], status: CARGO[test[2]] });
  }
  return tests;
}

export function jobTests(jobs) {
  return jobs
    .filter((job) => job.status === 'completed')
    .flatMap((job) => [
      { suite: 'job', file: job.name, name: '', status: JOB[job.conclusion] ?? 'missing' },
      ...(job.steps ?? [])
        .filter((step) => !/^(?:Set up job|Complete job|Post )/u.test(step.name))
        .map((step) => ({
          suite: 'step',
          file: job.name,
          name: step.name,
          status: JOB[step.conclusion] ?? 'missing',
        })),
    ]);
}

export function collect({ reports, root, jobs }) {
  const manifest = read(path.join(reports, 'candidate/manifest.json'));
  const tests = [];
  const seenDesktop = new Set();
  for (const shard of files(reports, (name) => name === 'report.json')) {
    if (!/^desktop-shard-\d+$/u.test(path.basename(path.dirname(shard)))) continue;
    const report = read(shard);
    assert.equal(report.kind, 'desktop', `Unexpected desktop report ${shard}`);
    assert.equal(report.sourceSha, manifest.sourceSha, 'Desktop shard belongs to another source');
    for (const test of vitestTests('desktop', report.result, (name) =>
      path.posix.join('apps/desktop', name)
    )) {
      seenDesktop.add(test.file);
      tests.push(test);
    }
  }
  const inventory = path.join(reports, 'desktop-inventory/inventory.json');
  if (existsSync(inventory)) {
    const { sourceSha, files: expected } = read(inventory);
    assert.equal(sourceSha, manifest.sourceSha, 'Desktop inventory belongs to another source');
    for (const name of expected) {
      const file = path.posix.join('apps/desktop', name);
      if (!seenDesktop.has(file))
        tests.push({ suite: 'desktop', file, name: '', status: 'missing' });
    }
  }
  for (const report of files(path.join(reports, 'test-results-packages'), (name) =>
    name.endsWith('.json')
  ))
    tests.push(
      ...vitestTests('packages', read(report), (name) => {
        const file = path.relative(root, name).replaceAll('\\', '/');
        assert.ok(file.startsWith('packages/'), `Package test outside the workspace: ${name}`);
        return file;
      })
    );
  const sidecar = path.join(reports, 'test-results-sidecar');
  if (existsSync(path.join(sidecar, 'rust.log')))
    tests.push(...cargoTests(readFileSync(path.join(sidecar, 'rust.log'), 'utf8')));
  if (existsSync(path.join(sidecar, 'python.xml')))
    tests.push(...junitTests('python', readFileSync(path.join(sidecar, 'python.xml'), 'utf8')));
  tests.push(...jobTests(jobs));
  const occurrences = new Map();
  for (const test of tests) {
    const key = JSON.stringify([test.suite, test.file, test.name]);
    const count = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, count);
    if (count > 1) test.name = `${test.name} #${count}`;
  }
  const counts = { passed: 0, failed: 0, skipped: 0, missing: 0 };
  for (const test of tests) counts[test.status] += 1;
  return {
    version: 1,
    sourceSha: manifest.sourceSha,
    baseSha: manifest.baseSha,
    counts,
    tests,
  };
}

export function summary(result) {
  const broken = result.tests.filter(({ status }) => status === 'failed' || status === 'missing');
  return [
    `## Test results for \`${result.sourceSha}\``,
    '',
    `Covers commits after \`${result.baseSha}\`. ${Object.entries(result.counts)
      .map(([status, count]) => `${count} ${status}`)
      .join(', ')}.`,
    '',
    ...broken
      .slice(0, 50)
      .map(
        ({ suite, file, name, status }) =>
          `- ${status}: ${suite} ${file}${name ? ` › ${name}` : ''}`
      ),
    ...(broken.length > 50
      ? [`- and ${broken.length - 50} more in the test-results artifact`]
      : []),
  ].join('\n');
}

function runJobs({ repository, runId, attempt }) {
  const jobs = [];
  for (let page = 1; ; page += 1) {
    const result = JSON.parse(
      execFileSync(
        'gh',
        [
          'api',
          `repos/${repository}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`,
        ],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
      )
    );
    jobs.push(...result.jobs);
    if (jobs.length >= result.total_count || result.jobs.length === 0) return jobs;
  }
}

function main(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    assert.ok(args[index].startsWith('--') && args[index + 1], `Invalid argument ${args[index]}`);
    options[args[index].slice(2)] = args[index + 1];
  }
  for (const key of ['root', 'reports', 'out']) assert.ok(options[key], `--${key} is required`);
  const run = {
    repository: process.env.GITHUB_REPOSITORY,
    runId: process.env.GITHUB_RUN_ID,
    attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
  };
  assert.match(run.repository ?? '', /^[\w.-]+\/[\w.-]+$/u);
  assert.match(run.runId ?? '', /^\d+$/u);
  const result = {
    ...collect({ reports: options.reports, root: path.resolve(options.root), jobs: runJobs(run) }),
    runId: run.runId,
    attempt: run.attempt,
  };
  mkdirSync(path.dirname(options.out), { recursive: true });
  writeFileSync(options.out, JSON.stringify(result) + '\n');
  console.log(summary(result));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main(process.argv.slice(2));
