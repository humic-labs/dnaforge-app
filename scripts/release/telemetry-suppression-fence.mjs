#!/usr/bin/env node

import { pathToFileURL } from 'node:url';
import {
  clearTelemetrySuppressionFence,
  resolveTelemetrySuppressionFence,
  writeTelemetrySuppressionFence,
} from '@waypoint/analytics-policy/telemetry-suppression-fence';

const MAX_LIFETIME_SECONDS = 24 * 60 * 60;

export function parseTelemetrySuppressionFenceArgs(argv) {
  const command = argv[0] ?? '';
  let userDataPath = '';
  let reason = '';
  let leaseId = '';
  let lifetimeSeconds = 60 * 60;
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--user-data-dir') {
      userDataPath = argv[index + 1] ?? '';
      index += 1;
    } else if (argument === '--reason') {
      reason = argv[index + 1] ?? '';
      index += 1;
    } else if (argument === '--lease-id') {
      leaseId = argv[index + 1] ?? '';
      index += 1;
    } else if (argument === '--lifetime-seconds') {
      lifetimeSeconds = Number(argv[index + 1]);
      index += 1;
    } else {
      throw new Error(`Unknown telemetry suppression fence argument: ${argument}`);
    }
  }
  if (!['create', 'clear', 'status'].includes(command) || userDataPath.length === 0) {
    throw new Error(
      'Usage: telemetry-suppression-fence.mjs <create|clear|status> --user-data-dir <path>'
    );
  }
  return { command, userDataPath, reason, leaseId, lifetimeSeconds };
}

export function runTelemetrySuppressionFenceCommand(options, nowMs = Date.now()) {
  if (options.command === 'create') {
    if (!['packaged_update_test', 'packaged_validation_test'].includes(options.reason)) {
      throw new Error('create requires a bounded --reason');
    }
    if (
      !Number.isSafeInteger(options.lifetimeSeconds) ||
      options.lifetimeSeconds <= 0 ||
      options.lifetimeSeconds > MAX_LIFETIME_SECONDS
    ) {
      throw new Error(`lifetime must be between 1 and ${MAX_LIFETIME_SECONDS} seconds`);
    }
    return writeTelemetrySuppressionFence({
      userDataPath: options.userDataPath,
      reason: options.reason,
      nowMs,
      expiresAtMs: nowMs + options.lifetimeSeconds * 1_000,
    });
  }
  if (options.command === 'clear') {
    if (!options.leaseId) throw new Error('clear requires --lease-id');
    return {
      cleared: clearTelemetrySuppressionFence({
        userDataPath: options.userDataPath,
        leaseId: options.leaseId,
      }),
    };
  }
  return resolveTelemetrySuppressionFence({ userDataPath: options.userDataPath, nowMs });
}

async function main() {
  try {
    const result = runTelemetrySuppressionFenceCommand(
      parseTelemetrySuppressionFenceArgs(process.argv.slice(2))
    );
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result && typeof result === 'object' && 'cleared' in result && !result.cleared) {
      process.exitCode = 3;
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main();
}
