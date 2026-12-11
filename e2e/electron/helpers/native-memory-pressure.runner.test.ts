import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MemoryPressureMonitor,
  type MemoryPressureSample,
} from '../../../apps/desktop/src/main/memory-pressure/monitor';

const ENABLED = process.env.DNAFORGE_MEMORY_PRESSURE_RUNNER_PROOF === '1';
const INDUCER = path.resolve('apps/desktop/scripts/ci/induce-runner-memory-pressure.mjs');
const LINUX_SCOPE = 'dnaforge-memory-monitor-' + process.pid + '.scope';
const RANK = { unknown: -1, normal: 0, moderate: 1, critical: 2 } as const;
const MIB = 1024 * 1024;

function log(entry: Record<string, unknown>): void {
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry });
  process.stdout.write(`[memory-pressure-proof] ${line}\n`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `- \`${line}\`\n`);
}

function startInducers(): ChildProcess[] {
  const totalMb = Math.floor(os.totalmem() / MIB);
  if (process.platform === 'linux') {
    return [
      spawn(
        'sudo',
        [
          '-n',
          '--preserve-env=GITHUB_ACTIONS,RUNNER_ENVIRONMENT,DNAFORGE_MEMORY_PRESSURE_RUNNER_PROOF',
          'systemd-run',
          '--scope',
          '--quiet',
          '--unit',
          LINUX_SCOPE,
          '-p',
          'MemoryHigh=256M',
          '-p',
          'MemorySwapMax=8G',
          process.execPath,
          INDUCER,
          '--target-mb',
          '3072',
          '--step-mb',
          '128',
          '--interval-ms',
          '50',
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] }
      ),
    ];
  }
  const perProcessMb = Math.floor((totalMb * 0.98) / 4);
  return Array.from({ length: 4 }, () =>
    spawn(
      process.execPath,
      [INDUCER, '--target-mb', String(perProcessMb), '--step-mb', '256', '--interval-ms', '100'],
      { stdio: ['ignore', 'pipe', 'inherit'] }
    )
  );
}

function stopInducers(children: ChildProcess[]): void {
  if (
    process.platform === 'linux' &&
    children[0].exitCode === null &&
    children[0].signalCode === null
  ) {
    execFileSync('sudo', ['-n', 'systemctl', 'stop', LINUX_SCOPE], { stdio: 'inherit' });
  }
  for (const child of children) child.kill('SIGKILL');
}

async function watch(
  monitor: MemoryPressureMonitor,
  until: (sample: MemoryPressureSample) => boolean,
  timeoutMs: number
): Promise<MemoryPressureSample[]> {
  const samples: MemoryPressureSample[] = [];
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const sample = await monitor.sample();
    samples.push(sample);
    if (until(sample)) break;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  return samples;
}

describe.skipIf(!ENABLED)('memory pressure on a hosted runner', () => {
  it(`${process.platform}: the platform signal rises under induced pressure and recovers`, async () => {
    expect(process.env.GITHUB_ACTIONS).toBe('true');
    expect(process.env.RUNNER_ENVIRONMENT).toBe('github-hosted');
    expect(['linux', 'win32']).toContain(process.platform);
    const monitor = new MemoryPressureMonitor();

    const idle = await monitor.sample();
    log({
      phase: 'idle',
      ...idle,
      freeMb: Math.round(os.freemem() / MIB),
      totalMb: Math.round(os.totalmem() / MIB),
    });
    expect(idle.source).toBe(
      process.platform === 'linux' ? 'linux-psi' : 'windows-available-memory'
    );
    expect(idle.level).not.toBe('critical');

    const children = startInducers();
    let peak: MemoryPressureSample = idle;
    let reachedCritical = false;
    try {
      const loaded = await watch(
        monitor,
        (sample) => {
          const exited = children.find(
            (child) => child.exitCode !== null || child.signalCode !== null
          );
          if (exited)
            throw new Error(
              `Memory workload exited early (${exited.exitCode ?? exited.signalCode})`
            );
          if (RANK[sample.level] > RANK[peak.level]) peak = sample;
          log({ phase: 'loaded', ...sample, freeMb: Math.round(os.freemem() / MIB) });
          reachedCritical ||= sample.level === 'critical';
          return reachedCritical;
        },
        240_000
      );
      expect(loaded.length).toBeGreaterThan(0);
    } finally {
      stopInducers(children);
    }
    log({ phase: 'peak', level: peak.level, reachedCritical });
    expect(RANK[peak.level]).toBeGreaterThanOrEqual(RANK.moderate);

    const recovered = await watch(
      monitor,
      (sample) => {
        log({ phase: 'recovery', ...sample, freeMb: Math.round(os.freemem() / MIB) });
        return sample.level === 'normal';
      },
      180_000
    );
    expect(recovered.at(-1)!.level).toBe('normal');
  }, 480_000);
});
