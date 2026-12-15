#!/usr/bin/env node
// Summarizes the Electron E2E suite for the job summary and fails when any job failed.
//
// usage: electron-e2e-report.mjs summarize RESULTS_JSON
//        electron-e2e-report.mjs verdict    (reads the jobs' results from $RESULTS)
import { appendFileSync, readFileSync } from 'node:fs';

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

const [command, file] = process.argv.slice(2);
if (command === 'summarize') {
  const report = JSON.parse(readFileSync(file, 'utf8'));
  const { expected, unexpected, flaky, skipped } = report.stats;
  summary([
    `Passed ${expected}, failed ${unexpected}, flaky ${flaky}, skipped ${skipped}.`,
    ...failedTests(report).map((line) => `- ${line}`),
  ]);
} else if (command === 'verdict') {
  const failed = failedJobs(JSON.parse(process.env.RESULTS ?? '{}'));
  if (failed.length) {
    summary([`Failed jobs: ${failed.join(', ')}`]);
    process.exit(1);
  }
} else if (command) {
  process.stderr.write('usage: electron-e2e-report.mjs summarize RESULTS_JSON | verdict\n');
  process.exit(2);
}
