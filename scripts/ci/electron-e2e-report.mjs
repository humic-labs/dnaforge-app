#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import { join } from 'node:path';

const summary = (lines) => {
  const text = `${lines.join('\n')}\n`;
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  process.stdout.write(text);
};

export function failedTests(report) {
  const failed = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? [])
      for (const test of spec.tests ?? [])
        if (test.status === 'unexpected' || test.status === 'flaky')
          failed.push(`${test.status}: ${spec.file} › ${spec.title}`);
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  return failed;
}

export function failedJobs(needs) {
  return Object.entries(needs)
    .filter(([, job]) => !['success', 'skipped'].includes(job.result))
    .map(([name, job]) => `${name}=${job.result}`);
}

function summarize(file) {
  const report = JSON.parse(readFileSync(file, 'utf8'));
  const { expected, unexpected, flaky, skipped } = report.stats;
  summary([
    `Passed ${expected}, failed ${unexpected}, flaky ${flaky}, skipped ${skipped}.`,
    ...failedTests(report).map((line) => `- ${line}`),
  ]);
}

export function latestShardDirectories(directories) {
  const latest = new Map();
  for (const directory of directories) {
    const match = /^((?:electron-e2e-(?:Linux|macOS|hosted)|browser-e2e)-\d+)-attempt-(\d+)$/.exec(
      directory
    );
    if (!match) continue;
    const [, shard, attempt] = match;
    if (!latest.has(shard) || Number(attempt) > latest.get(shard).attempt) {
      latest.set(shard, { directory, attempt: Number(attempt) });
    }
  }
  return [...latest.values()].map(({ directory }) => directory);
}

function mergeReports(root) {
  const shards = join(root, 'shards');
  const latest = latestShardDirectories(existsSync(shards) ? readdirSync(shards) : []);
  for (const [suite, config] of [
    ['electron', 'electron'],
    ['browser', 'desktop'],
  ]) {
    const blobs = mkdtempSync(join(root, `${suite}-blobs-`));
    for (const shard of latest) {
      if (!shard.startsWith(suite)) continue;
      const folder = join(shards, shard, 'blob-report');
      for (const name of existsSync(folder) ? readdirSync(folder) : []) {
        if (name.endsWith('.zip'))
          copyFileSync(join(folder, name), join(blobs, `${shard}-${name}`));
      }
    }
    if (!readdirSync(blobs).length) {
      summary([`No ${suite} shard produced a report.`]);
      continue;
    }
    const report = join(root, 'report', suite === 'browser' ? 'browser' : '');
    const results = join(report, 'results.json');
    execFileSync(
      'pnpm',
      [
        'exec',
        'playwright',
        'merge-reports',
        '--config',
        `e2e/${config}/playwright.config.ts`,
        '--reporter',
        'html,json',
        blobs,
      ],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          PLAYWRIGHT_JSON_OUTPUT_NAME: results,
          PLAYWRIGHT_HTML_OUTPUT_DIR: join(report, 'html'),
        },
      }
    );
    summarize(results);
  }
}

const [command, file] = process.argv.slice(2);
if (command === 'merge') {
  mergeReports(process.env.RUNNER_TEMP);
} else if (command === 'summarize') {
  summarize(file);
} else if (command === 'verdict') {
  const failed = failedJobs(JSON.parse(process.env.RESULTS ?? '{}'));
  if (failed.length) {
    summary([`Failed jobs: ${failed.join(', ')}`]);
    process.exit(1);
  }
} else if (command) {
  process.stderr.write('usage: electron-e2e-report.mjs merge | summarize RESULTS_JSON | verdict\n');
  process.exit(2);
}
