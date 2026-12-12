const childProcess = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { syncBuiltinESMExports } = require('node:module');
const { join } = require('node:path');

const args = process.argv;
const port = args.find((arg) => arg.startsWith('--e2e-owned-sidecar-port='))?.split('=')[1];
if (
  process.type !== 'browser' ||
  !args.includes('--e2e') ||
  !args.some((arg) => arg.startsWith('--user-data-dir=')) ||
  !port ||
  !/^\d+$/.test(port) ||
  Number(port) < 1 ||
  Number(port) > 65535
) {
  throw new Error('The supervisor fixture requires an owned Electron E2E profile and port');
}

const healthUrl = `http://127.0.0.1:${port}/health`;
const sessionHeader = 'X-DNAForge-Session';
const invalidSession = randomUUID();
const originalFetch = globalThis.fetch;
const originalTimeout = AbortSignal.timeout;
const originalAny = AbortSignal.any;
const originalSpawn = childProcess.spawn;
const timeoutBySignal = new WeakMap();
const startupSignals = new WeakSet();
const explicitAbortSignals = new WeakMap();
let hold;
let rejectSession = false;
let failLaunch = false;
let rejectedHealth = 0;
let rejectedLaunch = 0;

function holdHealth() {
  if (hold) throw new Error('Sidecar health is already held');
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  hold = { pending, release, startupReplies: 0, refreshReplies: 0 };
  rejectSession = false;
}

function releaseHealth() {
  hold?.release();
  hold = undefined;
  rejectSession = false;
}

if (args.includes('--supervisor-hold-startup-health')) holdHealth();

AbortSignal.timeout = (milliseconds) => {
  const signal = originalTimeout(milliseconds);
  timeoutBySignal.set(signal, milliseconds);
  return signal;
};

AbortSignal.any = (signals) => {
  const members = [...signals];
  const signal = originalAny.call(AbortSignal, members);
  if (members.some((member) => timeoutBySignal.get(member) === 2_000)) startupSignals.add(signal);
  explicitAbortSignals.set(
    signal,
    members.filter((member) => !timeoutBySignal.has(member))
  );
  return signal;
};

function heldUntilReleasedOrAborted(gate, signal) {
  const explicit = explicitAbortSignals.get(signal) ?? [];
  return new Promise((resolve, reject) => {
    const aborted = explicit.find((member) => member.aborted);
    if (aborted) {
      reject(aborted.reason);
      return;
    }
    for (const member of explicit)
      member.addEventListener('abort', () => reject(member.reason), { once: true });
    gate.pending.then(resolve);
  });
}

globalThis.fetch = async (input, init) => {
  if (String(input) !== healthUrl || init?.redirect !== 'manual') {
    return originalFetch(input, init);
  }
  const headers = new Headers(init.headers);
  if (!headers.has(sessionHeader)) return originalFetch(input, init);

  if (rejectSession) {
    headers.set(sessionHeader, invalidSession);
    const response = await originalFetch(input, { ...init, headers });
    if (response.status === 401) rejectedHealth += 1;
    return response;
  }

  const gate = hold;
  const response = await originalFetch(input, init);
  if (!gate || response.status !== 200) return response;

  const body = await response.arrayBuffer();
  if (startupSignals.has(init.signal)) gate.startupReplies += 1;
  else if (timeoutBySignal.has(init.signal)) gate.refreshReplies += 1;
  await heldUntilReleasedOrAborted(gate, init.signal);
  return new Response(body, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  });
};

childProcess.spawn = (file, argv, options) => {
  if (
    failLaunch &&
    options?.cwd &&
    Array.isArray(argv) &&
    argv[0] === join(options.cwd, 'run_server.py') &&
    argv[1] === '--port' &&
    argv[2] === port
  ) {
    try {
      return originalSpawn('', argv, options);
    } catch (error) {
      rejectedLaunch += 1;
      throw error;
    }
  }
  return originalSpawn(file, argv, options);
};
syncBuiltinESMExports();

module.exports = {
  holdHealth,
  releaseHealth,
  rejectHealth() {
    if (hold) throw new Error('Release the pending sidecar health before rejecting it');
    rejectedHealth = 0;
    rejectSession = true;
  },
  rejectLaunch() {
    failLaunch = true;
  },
  read() {
    return {
      startupReplies: hold?.startupReplies ?? 0,
      refreshReplies: hold?.refreshReplies ?? 0,
      rejectedHealth,
      rejectedLaunch,
    };
  },
};
