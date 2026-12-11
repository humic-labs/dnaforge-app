#!/usr/bin/env node
import { randomFillSync } from 'node:crypto';

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
    process.env.DNAFORGE_MEMORY_PRESSURE_RUNNER_PROOF !== '1') {
  throw new Error('The memory workload requires its dedicated hosted CI job');
}

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? Number(process.argv[index + 1]) : fallback;
}

const MIB = 1024 * 1024;
const targetMb = arg('target-mb', 4096);
const stepMb = arg('step-mb', 256);
const intervalMs = arg('interval-ms', 100);
const held = [];
let heldMb = 0;
let failed = false;

function report(event) {
  process.stdout.write(`${JSON.stringify({ event, heldMb, pid: process.pid })}\n`);
}

const grow = setInterval(() => {
  if (heldMb >= targetMb || failed) {
    clearInterval(grow);
    report(failed ? 'allocation-failed' : 'target-reached');
    return;
  }
  try {
    const chunk = Buffer.allocUnsafe(stepMb * MIB);
    randomFillSync(chunk);
    held.push(chunk);
    heldMb += stepMb;
    if (heldMb % 1024 === 0) report('holding');
  } catch {
    failed = true;
  }
}, intervalMs);

setInterval(() => {
  for (const chunk of held) {
    for (let offset = 0; offset < chunk.length; offset += 4096) chunk[offset] ^= 1;
  }
}, 2_000);

report('started');
