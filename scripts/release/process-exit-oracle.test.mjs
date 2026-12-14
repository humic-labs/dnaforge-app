import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decodeProcessSnapshot,
  encodeProcessSnapshot,
  findDescendantProcesses,
  findScopedProcesses,
  selectRelevantProcessInstances,
  waitForProcessExit,
  waitForQuitStability,
} from './process-exit-oracle.mjs';

test('quit oracle accepts disappearance and rejects a process alive at the deadline', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  let probes = 0;
  const disappearance = waitForProcessExit(123, {
    timeoutMs: 100,
    intervalMs: 1,
    isAlive: () => probes++ < 2,
  });
  t.mock.timers.tick(1);
  await Promise.resolve();
  t.mock.timers.tick(1);
  assert.equal(await disappearance, true);
  assert.equal(probes, 3);
  assert.equal(
    await waitForProcessExit(123, {
      timeoutMs: 0,
      intervalMs: 1,
      isAlive: () => true,
    }),
    false
  );
  await assert.rejects(
    () => waitForProcessExit(0, { timeoutMs: 1, isAlive: () => false }),
    /PID is invalid/u
  );
});

const processLine = ({ pid, ppid, startedAt, stat = 'S', command }) =>
  `${pid} ${ppid} ${startedAt} ${stat} ${command}`;

test('process snapshot includes exact root and sidecar instances', () => {
  const startedAt = 'Sun Sep 21 08:00:00 2026';
  const descendants = findDescendantProcesses(
    10,
    [
      processLine({
        pid: 10,
        ppid: 1,
        startedAt,
        command: '/tmp/DNAForge.app/Contents/MacOS/DNAForge --user-data-dir=/tmp/profile',
      }),
      processLine({
        pid: 11,
        ppid: 10,
        startedAt,
        command: '/tmp/waypoint-api-aarch64-apple-darwin --port 49152',
      }),
      processLine({
        pid: 12,
        ppid: 11,
        startedAt,
        command: '/tmp/helper --transport stdio',
      }),
      processLine({ pid: 13, ppid: 1, startedAt, command: '/tmp/unrelated' }),
    ].join('\n')
  );
  assert.deepEqual(
    descendants.map(({ pid }) => pid),
    [11, 12]
  );

  const snapshot = {
    schema: 'dnaforge.process-tree-snapshot/v1',
    root: {
      pid: 10,
      ppid: 1,
      startedAt,
      stat: 'S',
      command: '/tmp/DNAForge.app/Contents/MacOS/DNAForge --user-data-dir=/tmp/profile',
    },
    descendants,
  };
  assert.deepEqual(decodeProcessSnapshot(encodeProcessSnapshot(snapshot)), snapshot);
});

test('quit stability waits for a transient child and then requires quiet', async () => {
  let probes = 0;
  let nowMs = 0;
  assert.equal(
    await waitForQuitStability(123, {
      timeoutMs: 50,
      stabilityMs: 3,
      intervalMs: 1,
      now: () => nowMs,
      sleep: async (delayMs) => {
        nowMs += delayMs;
      },
      sampleState: () => {
        probes += 1;
        if (probes === 1) return { rootAlive: true, remainingProcesses: [] };
        if (probes <= 4) {
          return {
            rootAlive: false,
            remainingProcesses: [{ pid: 456, command: '/Applications/DNAForge' }],
          };
        }
        return { rootAlive: false, remainingProcesses: [] };
      },
    }),
    true
  );
  assert.equal(nowMs, 7);
  assert.equal(probes, 8);
});

test('quit stability resets quiet time after reappearance', async () => {
  let probes = 0;
  let nowMs = 0;
  assert.equal(
    await waitForQuitStability(123, {
      timeoutMs: 50,
      stabilityMs: 4,
      intervalMs: 1,
      now: () => nowMs,
      sleep: async (delayMs) => {
        nowMs += delayMs;
      },
      sampleState: () => {
        probes += 1;
        if (probes === 3) {
          return {
            rootAlive: false,
            remainingProcesses: [{ pid: 456, command: '/Applications/DNAForge' }],
          };
        }
        return { rootAlive: false, remainingProcesses: [] };
      },
    }),
    true
  );
  assert.equal(nowMs, 7, 'a reappearance must restart the full four-millisecond quiet window');
  assert.equal(probes, 8);
});

test('quit stability rejects persistent and repeatedly reappearing survivors at the deadline', async () => {
  let persistentNowMs = 0;
  assert.equal(
    await waitForQuitStability(123, {
      timeoutMs: 8,
      stabilityMs: 3,
      intervalMs: 1,
      now: () => persistentNowMs,
      sleep: async (delayMs) => {
        persistentNowMs += delayMs;
      },
      sampleState: () => ({
        rootAlive: false,
        remainingProcesses: [{ pid: 456, command: '/Applications/DNAForge' }],
      }),
    }),
    false
  );

  let probes = 0;
  let nowMs = 0;
  assert.equal(
    await waitForQuitStability(123, {
      now: () => nowMs,
      sleep: async (delayMs) => {
        nowMs += delayMs;
      },
      timeoutMs: 12,
      stabilityMs: 5,
      intervalMs: 1,
      sampleState: () => {
        probes += 1;
        return {
          rootAlive: false,
          remainingProcesses:
            probes % 3 === 0 ? [{ pid: 456, command: '/Applications/DNAForge' }] : [],
        };
      },
    }),
    false
  );
});

test('captured ownership uses PID plus start identity and ignores PID reuse', () => {
  const root = {
    pid: 10,
    ppid: 1,
    startedAt: 'Sun Sep 21 08:00:00 2026',
    stat: 'S',
    command: '/tmp/DNAForge.app/Contents/MacOS/DNAForge',
  };
  const owned = {
    pid: 11,
    ppid: 10,
    startedAt: 'Sun Sep 21 08:00:01 2026',
    stat: 'S',
    command: '/usr/bin/old-owned-helper',
  };
  const snapshot = {
    schema: 'dnaforge.process-tree-snapshot/v1',
    root,
    descendants: [owned],
  };
  const reusedPid = {
    ...owned,
    ppid: 1,
    startedAt: 'Sun Sep 21 08:00:09 2026',
    command: '/usr/bin/unrelated',
  };
  assert.deepEqual(
    selectRelevantProcessInstances({
      snapshot,
      processes: [reusedPid],
      executable: root.command,
      profile: '/tmp/profile',
      bundlePath: '/tmp/DNAForge.app',
    }),
    []
  );
  const [survivor] = selectRelevantProcessInstances({
    snapshot,
    processes: [owned],
    executable: root.command,
    profile: '/tmp/profile',
    bundlePath: '/tmp/DNAForge.app',
  });
  assert.deepEqual(survivor.reasons, ['owned-descendant']);

  const scoped = findScopedProcesses(
    '/tmp/DNAForge.app/Contents/MacOS/DNAForge',
    '/tmp/profile',
    [
      '  12 /tmp/DNAForge.app/Contents/MacOS/DNAForge --flag',
      '  13 /tmp/sidecar --user-data-dir=/tmp/profile',
      '  14 /tmp/unrelated',
    ].join('\n')
  );
  assert.deepEqual(
    scoped.map(({ pid }) => pid),
    [12, 13]
  );
});

test('scoped lookup includes bundle-owned sidecars without profile arguments', () => {
  const bundle = '/tmp/DNAForge.app';
  const scoped = findScopedProcesses(
    `${bundle}/Contents/MacOS/DNAForge`,
    '/tmp/profile',
    [
      `  12 ${bundle}/Contents/MacOS/DNAForge`,
      `  13 ${bundle}/Contents/Resources/binaries/waypoint-api --port 49152`,
      `  14 ${bundle}/Contents/Frameworks/DNAForge Helper.app/Contents/MacOS/DNAForge Helper`,
      '  15 /tmp/unrelated/waypoint-api --port 49153',
    ].join('\n'),
    bundle
  );

  assert.deepEqual(
    scoped.map(({ pid }) => pid),
    [12, 13, 14]
  );
});

test('quit verification excludes another session using the identical packaged bundle', () => {
  const bundle = '/tmp/DNAForge.app';
  const root = {
    pid: 10,
    ppid: 1,
    startedAt: 'Tue Oct 6 15:35:53 2026',
    stat: 'S',
    command: `${bundle}/Contents/MacOS/DNAForge --user-data-dir=/tmp/owned-profile`,
  };
  const owned = {
    pid: 11,
    ppid: 10,
    startedAt: 'Tue Oct 6 15:35:55 2026',
    stat: 'S',
    command: `${bundle}/Contents/Resources/binaries/waypoint-api --port 49210`,
  };
  const unrelated = {
    pid: 12,
    ppid: 8,
    startedAt: 'Tue Oct 6 15:00:21 2026',
    stat: 'S',
    command: `${bundle}/Contents/Resources/binaries/waypoint-api --mcp-stdio --app-owned`,
  };
  const unrelatedMain = {
    ...unrelated,
    pid: 13,
    command: `${bundle}/Contents/MacOS/DNAForge --user-data-dir=/tmp/other-profile`,
  };
  const snapshot = { schema: 'dnaforge.process-tree-snapshot/v1', root, descendants: [owned] };
  assert.deepEqual(
    selectRelevantProcessInstances({
      snapshot,
      processes: [owned, unrelated, unrelatedMain],
      executable: `${bundle}/Contents/MacOS/DNAForge`,
      profile: '/tmp/owned-profile',
      bundlePath: bundle,
    }).map(({ pid }) => pid),
    [11]
  );
});

test('cleanup retains exact orphan ownership while excluding other clients and reused PIDs', async () => {
  const { selectCleanupProcessInstances } = await import('./process-exit-oracle.mjs');
  const root = {
    pid: 10,
    ppid: 1,
    startedAt: 'Tue Oct 6 15:35:53 2026',
    stat: 'S',
    command: '/tmp/DNAForge.app/Contents/MacOS/DNAForge --user-data-dir=/tmp/owned-profile',
  };
  const sidecar = {
    pid: 11,
    ppid: 10,
    startedAt: 'Tue Oct 6 15:35:55 2026',
    stat: 'S',
    command: '/tmp/DNAForge.app/Contents/Resources/binaries/waypoint-api --port 49210',
  };
  const other = {
    ...sidecar,
    pid: 12,
    ppid: 8,
    command: '/tmp/DNAForge.app/Contents/Resources/binaries/waypoint-api --mcp-stdio --app-owned',
  };
  const reused = { ...sidecar, startedAt: 'Tue Oct 6 15:40:00 2026' };
  const snapshot = { schema: 'dnaforge.process-tree-snapshot/v1', root, descendants: [sidecar] };
  assert.deepEqual(
    selectCleanupProcessInstances({
      processes: [sidecar, other],
      profile: '/tmp/owned-profile',
      snapshot,
    }).map(({ pid }) => pid),
    [11]
  );
  assert.deepEqual(
    selectCleanupProcessInstances({
      processes: [reused, other],
      profile: '/tmp/owned-profile',
      snapshot,
    }),
    []
  );
  assert.deepEqual(
    selectCleanupProcessInstances({
      processes: [root, sidecar, other],
      executable: '/tmp/DNAForge.app/Contents/MacOS/DNAForge',
      profile: '/tmp/owned-profile',
    }).map(({ pid }) => pid),
    [10, 11]
  );
});

test('real cleanup leaves a separate client of the same executable running', async () => {
  const { spawn, execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const profile = `/tmp/dnaforge-ownership-${process.pid}`;
  const owned = spawn(process.execPath, [
    '-e',
    'setInterval(() => {}, 1000)',
    '--',
    `--user-data-dir=${profile}`,
  ]);
  const other = spawn(process.execPath, [
    '-e',
    'setInterval(() => {}, 1000)',
    '/tmp/unrelated-client',
  ]);
  try {
    await new Promise((resolve) => setTimeout(resolve, 100));
    await promisify(execFile)(
      process.execPath,
      [
        'scripts/release/process-exit-oracle.mjs',
        'terminate-scoped',
        process.execPath,
        profile,
        '/tmp/DNAForge.app',
        '1',
      ],
      { encoding: 'utf8', timeout: 5000 }
    );
    assert.throws(
      () => process.kill(owned.pid, 0),
      (error) => error.code === 'ESRCH'
    );
    assert.doesNotThrow(() => process.kill(other.pid, 0));
  } finally {
    owned.kill();
    other.kill();
  }
});

test('a separate profile reader is neither a quit survivor nor a cleanup target', async () => {
  const { selectCleanupProcessInstances } = await import('./process-exit-oracle.mjs');
  const root = {
    pid: 10,
    ppid: 1,
    startedAt: 'Tue Oct 6 15:35:53 2026',
    stat: 'S',
    command: '/tmp/DNAForge.app/Contents/MacOS/DNAForge --user-data-dir=/tmp/owned-profile',
  };
  const reader = {
    pid: 20,
    ppid: 1,
    startedAt: 'Tue Oct 6 15:36:00 2026',
    stat: 'S',
    command: '/usr/bin/node inspect-db /tmp/owned-profile/dnaforge.db',
  };
  const snapshot = { schema: 'dnaforge.process-tree-snapshot/v1', root, descendants: [] };
  assert.deepEqual(
    selectRelevantProcessInstances({
      snapshot,
      processes: [reader],
      profile: '/tmp/owned-profile',
    }),
    []
  );
  assert.deepEqual(
    selectCleanupProcessInstances({ snapshot, processes: [reader], profile: '/tmp/owned-profile' }),
    []
  );
});
