#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROCESS_SNAPSHOT_SCHEMA = 'dnaforge.process-tree-snapshot/v1';

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
};

export async function waitForProcessExit(
  pid,
  { timeoutMs, intervalMs = 100, isAlive = alive } = {}
) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0, 'PID is invalid');
  assert.ok(Number.isSafeInteger(timeoutMs) && timeoutMs >= 0, 'timeout is invalid');
  assert.ok(Number.isSafeInteger(intervalMs) && intervalMs > 0, 'interval is invalid');
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolveWait) => setTimeout(resolveWait, intervalMs));
  }
  return true;
}

export function findScopedProcesses(executable, profile, psOutput, bundlePath = null) {
  assert.ok(executable?.startsWith('/'), 'executable must be absolute');
  assert.ok(profile?.startsWith('/'), 'profile must be absolute');
  if (bundlePath !== null) assert.ok(bundlePath.startsWith('/'), 'bundle path must be absolute');
  const bundlePrefix = bundlePath === null ? null : bundlePath.replace(/\/+$/u, '') + '/';
  const processes = [];
  for (const line of psOutput.split(/\r?\n/u)) {
    const match = line.match(/^\s*([1-9][0-9]*)\s+(.+)$/u);
    if (!match) continue;
    const pid = Number(match[1]);
    const command = match[2].trim();
    if (pid === process.pid) continue;
    if (
      command === executable ||
      command.startsWith(executable + ' ') ||
      command.includes(profile) ||
      (bundlePrefix !== null && command.startsWith(bundlePrefix))
    ) {
      processes.push({ pid, command });
    }
  }
  return processes;
}

export function parseProcessTable(psOutput) {
  const processes = [];
  for (const line of psOutput.split(/\r?\n/u)) {
    const match = line.match(
      /^\s*([1-9][0-9]*)\s+([0-9]+)\s+(\S+\s+\S+\s+[0-9]{1,2}\s+[0-9]{2}:[0-9]{2}:[0-9]{2}\s+[0-9]{4})\s+(\S+)\s+(.+)$/u
    );
    if (!match) continue;
    processes.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      startedAt: match[3].replace(/\s+/gu, ' '),
      stat: match[4],
      command: match[5].trim(),
    });
  }
  return processes;
}

function findDescendants(rootPid, processes) {
  assert.ok(Number.isSafeInteger(rootPid) && rootPid > 0, 'root PID is invalid');
  const descendants = [];
  const parents = new Set([rootPid]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const processInfo of processes) {
      if (parents.has(processInfo.pid) || !parents.has(processInfo.ppid)) continue;
      parents.add(processInfo.pid);
      descendants.push(processInfo);
      changed = true;
    }
  }
  return descendants;
}

export function findDescendantProcesses(rootPid, psOutput) {
  return findDescendants(rootPid, parseProcessTable(psOutput));
}

function validateProcessInstance(instance, label) {
  assert.ok(instance && typeof instance === 'object', `${label} is invalid`);
  assert.ok(Number.isSafeInteger(instance.pid) && instance.pid > 0, `${label} PID is invalid`);
  assert.ok(Number.isSafeInteger(instance.ppid) && instance.ppid >= 0, `${label} PPID is invalid`);
  assert.ok(
    typeof instance.startedAt === 'string' && instance.startedAt,
    `${label} start is invalid`
  );
  assert.ok(typeof instance.stat === 'string' && instance.stat, `${label} state is invalid`);
  assert.ok(
    typeof instance.command === 'string' && instance.command,
    `${label} command is invalid`
  );
}

export function encodeProcessSnapshot(snapshot) {
  assert.equal(snapshot?.schema, PROCESS_SNAPSHOT_SCHEMA, 'process snapshot schema is invalid');
  validateProcessInstance(snapshot.root, 'root process');
  assert.ok(Array.isArray(snapshot.descendants), 'process snapshot descendants are invalid');
  snapshot.descendants.forEach((instance, index) =>
    validateProcessInstance(instance, `descendant process ${index}`)
  );
  return Buffer.from(JSON.stringify(snapshot), 'utf8').toString('base64url');
}

export function decodeProcessSnapshot(value) {
  assert.match(value ?? '', /^[A-Za-z0-9_-]+$/u, 'process snapshot encoding is invalid');
  const snapshot = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  encodeProcessSnapshot(snapshot);
  return snapshot;
}

function sameProcessInstance(left, right) {
  return left.pid === right.pid && left.startedAt === right.startedAt;
}

export function selectRelevantProcessInstances({ snapshot, processes, ignoredPid = null }) {
  assert.equal(snapshot?.schema, PROCESS_SNAPSHOT_SCHEMA, 'process snapshot schema is invalid');
  assert.ok(Array.isArray(processes), 'process table is invalid');
  const relevant = [];
  for (const processInfo of processes) {
    if (processInfo.pid === ignoredPid) continue;
    const reasons = [];
    if (sameProcessInstance(processInfo, snapshot.root)) reasons.push('root');
    if (snapshot.descendants.some((owned) => sameProcessInstance(processInfo, owned))) {
      reasons.push('owned-descendant');
    }
    if (reasons.length > 0) relevant.push({ ...processInfo, reasons: [...new Set(reasons)] });
  }
  return relevant;
}

export function selectCleanupProcessInstances({
  processes,
  profile,
  executable = null,
  snapshot = null,
  ignoredPid = null,
}) {
  assert.ok(profile?.startsWith('/'), 'profile must be absolute');
  const roots = [];
  if (snapshot) {
    const root = processes.find((entry) => sameProcessInstance(entry, snapshot.root));
    if (root) roots.push(root);
  } else {
    assert.ok(executable?.startsWith('/'), 'executable must be absolute without a snapshot');
    const argument = `--user-data-dir=${profile}`;
    for (const entry of processes) {
      if (entry.pid === ignoredPid || !entry.command.startsWith(executable + ' ')) continue;
      const offset = entry.command.indexOf(argument);
      const end = offset + argument.length;
      if (
        offset > 0 &&
        /\s/u.test(entry.command[offset - 1]) &&
        (end === entry.command.length || /\s/u.test(entry.command[end]))
      )
        roots.push(entry);
    }
  }
  const owned = roots.flatMap((root) => [root, ...findDescendants(root.pid, processes)]);
  if (snapshot) owned.push(...snapshot.descendants);
  return processes.filter(
    (entry) =>
      entry.pid !== ignoredPid && owned.some((identity) => sameProcessInstance(entry, identity))
  );
}

function readProcessTable() {
  const output = execFileSync('ps', ['-axo', 'pid=,ppid=,lstart=,stat=,command='], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
  });
  return parseProcessTable(output);
}

export async function waitForQuitStability(
  pid,
  {
    timeoutMs,
    stabilityMs,
    intervalMs = 100,
    isAlive = alive,
    remainingProcesses = () => [],
    sampleState,
    onSample = () => {},
    now = Date.now,
    sleep = (delayMs) => new Promise((resolveWait) => setTimeout(resolveWait, delayMs)),
  } = {}
) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0, 'PID is invalid');
  assert.ok(Number.isSafeInteger(timeoutMs) && timeoutMs >= 0, 'timeout is invalid');
  assert.ok(Number.isSafeInteger(stabilityMs) && stabilityMs >= 0, 'stability is invalid');
  assert.ok(Number.isSafeInteger(intervalMs) && intervalMs > 0, 'interval is invalid');
  const startedAt = now();
  const deadline = startedAt + timeoutMs;
  let quietSince = null;
  while (true) {
    const sampledAt = now();
    const state = sampleState
      ? sampleState()
      : { rootAlive: isAlive(pid), remainingProcesses: remainingProcesses() };
    assert.equal(typeof state.rootAlive, 'boolean', 'root process sample is invalid');
    assert.ok(Array.isArray(state.remainingProcesses), 'remaining process sample is invalid');
    onSample({ ...state, elapsedMs: sampledAt - startedAt });
    const occupied = state.rootAlive || state.remainingProcesses.length > 0;
    if (occupied) {
      quietSince = null;
    } else {
      quietSince ??= sampledAt;
      if (sampledAt - quietSince >= stabilityMs) return true;
    }
    if (sampledAt >= deadline) return false;
    await sleep(Math.min(intervalMs, Math.max(1, deadline - sampledAt)));
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === 'snapshot-process-tree') {
    assert.match(args[1] ?? '', /^[1-9][0-9]*$/u, 'PID is invalid');
    const rootPid = Number(args[1]);
    const processes = readProcessTable();
    const root = processes.find((processInfo) => processInfo.pid === rootPid);
    assert.ok(root, `root process ${rootPid} disappeared before its identity was captured`);
    const snapshot = {
      schema: PROCESS_SNAPSHOT_SCHEMA,
      root,
      descendants: findDescendants(rootPid, processes),
    };
    process.stdout.write(encodeProcessSnapshot(snapshot) + '\n');
    return;
  }
  if (args[0] === 'terminate-scoped') {
    const [executable, profile, bundlePath, graceSecondsText = '5', snapshotText = ''] =
      args.slice(1);
    assert.ok(executable && profile && bundlePath, 'scoped process identity is required');
    assert.match(graceSecondsText, /^[1-9][0-9]*$/u, 'grace seconds are invalid');
    const snapshot = snapshotText ? decodeProcessSnapshot(snapshotText) : null;
    const initial = selectCleanupProcessInstances({
      processes: readProcessTable(),
      profile,
      executable,
      snapshot,
      ignoredPid: process.pid,
    });
    const scan = () => {
      const processes = readProcessTable();
      for (const identity of [...initial]) {
        if (!processes.some((entry) => sameProcessInstance(entry, identity))) continue;
        for (const child of findDescendants(identity.pid, processes)) {
          if (!initial.some((entry) => sameProcessInstance(entry, child))) initial.push(child);
        }
      }
      return processes.filter(
        (entry) =>
          entry.pid !== process.pid &&
          initial.some((identity) => sameProcessInstance(entry, identity))
      );
    };
    const signal = (processes, name) => {
      for (const processInfo of processes) {
        try {
          process.kill(processInfo.pid, name);
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
    };
    signal(scan(), 'SIGTERM');
    const deadline = Date.now() + Number(graceSecondsText) * 1000;
    let remaining = scan();
    while (remaining.length > 0 && Date.now() < deadline) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      remaining = scan();
    }
    if (remaining.length > 0) {
      signal(remaining, 'SIGKILL');
      await new Promise((resolveWait) => setTimeout(resolveWait, 250));
      remaining = scan();
    }
    assert.deepEqual(
      remaining,
      [],
      `scoped processes survived cleanup: ${remaining.map(({ pid }) => pid).join(',')}`
    );
    return;
  }
  const [
    pidText,
    timeoutSecondsText,
    executable,
    profile,
    stabilitySecondsText = '3',
    processSnapshotText = '',
    bundlePath = '-',
  ] = args;
  assert.match(pidText ?? '', /^[1-9][0-9]*$/u, 'PID is invalid');
  assert.match(timeoutSecondsText ?? '', /^[1-9][0-9]*$/u, 'timeout seconds are invalid');
  assert.match(stabilitySecondsText, /^[0-9]+$/u, 'stability seconds are invalid');
  const scoped = executable !== '-' || profile !== '-';
  if (scoped) {
    assert.ok(executable && profile, 'executable and profile must be supplied together');
    assert.ok(bundlePath === '-' || bundlePath?.startsWith('/'), 'bundle path must be absolute');
  } else {
    assert.equal(executable, '-');
    assert.equal(profile, '-');
    assert.equal(bundlePath, '-');
  }
  const snapshot = decodeProcessSnapshot(processSnapshotText);
  assert.equal(snapshot.root.pid, Number(pidText), 'process snapshot root differs from PID');
  let latestRelevant = [];
  const timeline = [];
  let previousSignature = null;
  let sawQuiet = false;
  let reappearanceCount = 0;
  const sampleState = () => {
    const processes = readProcessTable();
    for (const owned of [snapshot.root, ...snapshot.descendants]) {
      if (!processes.some((entry) => sameProcessInstance(entry, owned))) continue;
      for (const child of findDescendants(owned.pid, processes)) {
        if (!snapshot.descendants.some((entry) => sameProcessInstance(entry, child))) {
          snapshot.descendants.push(child);
        }
      }
    }
    latestRelevant = selectRelevantProcessInstances({
      snapshot,
      processes,
      executable: scoped ? executable : '/dev/null/dnaforge-unscoped',
      profile: scoped ? profile : '/dev/null/dnaforge-unscoped-profile',
      bundlePath: scoped ? bundlePath : '-',
      ignoredPid: process.pid,
    });
    const rootAlive = latestRelevant.some((processInfo) => processInfo.reasons.includes('root'));
    return {
      rootAlive,
      remainingProcesses: latestRelevant.filter(
        (processInfo) => !processInfo.reasons.includes('root')
      ),
    };
  };
  const exited = await waitForQuitStability(Number(pidText), {
    timeoutMs: Number(timeoutSecondsText) * 1000,
    intervalMs: 250,
    stabilityMs: Number(stabilitySecondsText) * 1000,
    sampleState,
    onSample: ({ rootAlive, remainingProcesses, elapsedMs }) => {
      const signature = JSON.stringify(
        [
          ...(rootAlive ? ['root'] : []),
          ...remainingProcesses.map(
            ({ pid, startedAt, reasons }) => `${pid}:${startedAt}:${reasons.join(',')}`
          ),
        ].sort()
      );
      const occupied = rootAlive || remainingProcesses.length > 0;
      if (sawQuiet && occupied && previousSignature === '[]') reappearanceCount += 1;
      if (!occupied) sawQuiet = true;
      if (signature !== previousSignature) {
        timeline.push({ elapsedMs, rootAlive, remainingProcesses });
        if (timeline.length > 24) timeline.shift();
        previousSignature = signature;
      }
    },
  });
  if (!exited) {
    sampleState();
    const evidence = {
      schema: 'dnaforge.process-exit-oracle-evidence/v1',
      timeoutMs: Number(timeoutSecondsText) * 1000,
      stabilityMs: Number(stabilitySecondsText) * 1000,
      reappearanceCount,
      finalSurvivors: latestRelevant,
      timeline,
    };
    throw new Error(
      `application or profile-owned process remained after quit: ${JSON.stringify(evidence)}`
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error('::error::' + error.message);
    process.exit(1);
  });
}
