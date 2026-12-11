import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sourceCheckPileupBlockers } from '../../apps/desktop/scripts/lib/pileup-performance.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SAMPLES = 5;
const MINIMUM_VALID_SAMPLES = 3;
const BASELINE_NIGHTS = 10;
const WORSE_RATIO = 1.25;
const WORSE_MS = 50;

export function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function medians(samples) {
  const names = [...new Set(samples.flatMap(Object.keys))].sort();
  return Object.fromEntries(names.map((name) => [name, median(samples.map((s) => s[name]))]));
}

export function pileupSample(result) {
  if (sourceCheckPileupBlockers(result).length) return null;
  const phases = result.checks.find((check) => check.id === 'loading')?.metrics?.phases ?? [];
  return Object.fromEntries(phases.map((phase) => [`pileup ${phase.label}`, phase.elapsedMs]));
}

export function readPileupCadenceFailure(result, dir, sha) {
  const check = result?.checks?.find(({ id, status }) => id === 'js-cadence' && status === 'fail');
  if (!check) return null;

  let journey;
  try {
    journey = JSON.parse(readFileSync(path.join(dir, 'pileup-performance-journey.json'), 'utf8'));
  } catch {
    journey = null;
  }

  const source = journey?.source;
  const sourceMatches =
    source?.commit === sha &&
    source.runtimeCommit === sha &&
    source.sourceModified === false &&
    source.runtimeModified === false;
  const phases = sourceMatches && Array.isArray(journey.phases) ? journey.phases : [];
  const { failures = [], metrics } = check;
  return {
    failures,
    phases: (metrics?.phases ?? [])
      .filter(({ label }) => failures.some((reason) => reason.startsWith(`${label}:`)))
      .map((phase) => ({
        ...phase,
        cadence: phases.find((observed) => observed?.label === phase.label)?.cadence ?? null,
      })),
  };
}

export function compare(current, baseline) {
  return Object.entries(current).map(([metric, ms]) => {
    const baselineMs = baseline[metric] ?? null;
    const regressed =
      baselineMs !== null && ms > baselineMs * WORSE_RATIO && ms - baselineMs > WORSE_MS;
    return { metric, ms, baselineMs, regressed };
  });
}

function measure(out) {
  const env = path.join(root, 'apps/desktop/.env.local');
  if (!existsSync(env)) copyFileSync(`${env}.example`, env);
  return Array.from({ length: SAMPLES }, (_, index) => {
    const dir = path.join(out, `sample-${index + 1}`);
    spawnSync('pnpm', ['--dir', 'apps/desktop', 'run', 'check:run-from-source'], {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, PILEUP_PERFORMANCE_OUTPUT: dir },
    });
    const file = path.join(dir, 'pileup-performance-result.json');
    const result = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
    return { dir, result };
  });
}

function previousNightlyRuns() {
  const repo = process.env.GITHUB_REPOSITORY;
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' });
  const limit = BASELINE_NIGHTS * 3;
  const query = `repos/${repo}/actions`;
  const filters = 'branch=dev&status=success';
  const runs = JSON.parse(
    gh(
      'api',
      `${query}/workflows/nightly-performance.yml/runs?${filters}&per_page=${limit}`,
      '--jq',
      '[.workflow_runs[] | {id, head_sha}]'
    )
  );

  if (runs.length < limit) {
    const oldestArtifact = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
    for (const event of ['schedule', 'workflow_dispatch']) {
      const archived = gh(
        'api',
        '--paginate',
        `${query}/runs?${filters}&event=${event}&created=%3E%3D${oldestArtifact}&per_page=100`,
        '--jq',
        '.workflow_runs[] | select(.path == ".github/workflows/nightly-perf.yml") | {id, head_sha} | @json'
      );
      runs.push(
        ...archived
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      );
    }
  }
  return runs.sort((a, b) => b.id - a.id).slice(0, limit);
}

function greenNights(out, artifact) {
  const gh = (command, ...rest) => [
    ...command.split(' '),
    ...rest,
    '-R',
    process.env.GITHUB_REPOSITORY,
  ];
  const nights = [];
  for (const { id: databaseId, head_sha: headSha } of previousNightlyRuns()) {
    if (nights.length === BASELINE_NIGHTS) break;
    const dir = path.join(out, 'baseline', String(databaseId));
    const download = gh(`run download -n ${artifact}`, String(databaseId), '-D', dir);
    if (spawnSync('gh', download, { stdio: 'inherit' }).status !== 0) continue;
    const { metrics } = JSON.parse(readFileSync(path.join(dir, 'metrics.json'), 'utf8'));
    nights.push({ run: databaseId, sha: headSha, metrics });
  }
  return {
    nights: nights.map(({ run, sha }) => ({ run, sha })),
    metrics: medians(nights.map((night) => night.metrics)),
  };
}

function report(rows, baseline, sha) {
  const format = (ms) => (ms === null ? 'none' : `${Math.round(ms)} ms`);
  const lines = [
    `## Nightly performance at ${sha.slice(0, 12)}`,
    '',
    `Median of ${SAMPLES} runs against the median of ${baseline.nights.length} green nights. A metric fails when it is more than ${Math.round((WORSE_RATIO - 1) * 100)}% and more than ${WORSE_MS} ms slower.`,
    '',
    '| Metric | Tonight | Baseline | Result |',
    '| --- | --: | --: | --- |',
    ...rows.map(
      (row) =>
        `| ${row.metric} | ${format(row.ms)} | ${format(row.baselineMs)} | ${row.regressed ? 'slower' : 'ok'} |`
    ),
  ];
  if (rows.some((row) => row.regressed))
    lines.push('', `Culprit range: ${baseline.nights[0].sha}..${sha}`);
  const text = `${lines.join('\n')}\n`;
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  process.stdout.write(text);
}

function main(argv) {
  const option = (name) => {
    const index = argv.indexOf(name);
    return index === -1 ? null : argv[index + 1];
  };
  const out = path.resolve(option('--out') ?? 'nightly-perf');
  mkdirSync(out, { recursive: true });
  const write = (name, value) =>
    writeFileSync(path.join(out, name), `${JSON.stringify(value, null, 2)}\n`);
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const samples = measure(out);
  const valid = samples.map(({ result }) => pileupSample(result)).filter(Boolean);
  const metrics = medians(valid);
  const cadenceFailures = samples.flatMap(({ dir, result }, index) => {
    const failure = readPileupCadenceFailure(result, dir, sha);
    return failure ? [{ sample: index + 1, ...failure }] : [];
  });
  write('metrics.json', {
    sha,
    samples: samples.length,
    valid: valid.length,
    metrics,
    cadenceFailures,
  });
  if (valid.length < MINIMUM_VALID_SAMPLES) {
    console.error(`Only ${valid.length} of ${SAMPLES} runs produced valid measurements.`);
    return 1;
  }
  const baselineFile = option('--baseline');
  const baseline = baselineFile
    ? JSON.parse(readFileSync(baselineFile, 'utf8'))
    : greenNights(out, option('--artifact') ?? 'nightly-perf');
  write('baseline.json', baseline);
  const rows = compare(metrics, baseline.metrics);
  report(rows, baseline, sha);
  const regressed = rows.filter((row) => row.regressed);
  if (!regressed.length) return 0;
  write('regression.json', { good: baseline.nights[0].sha, bad: sha, metrics: regressed });
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  process.exitCode = main(process.argv.slice(2));
