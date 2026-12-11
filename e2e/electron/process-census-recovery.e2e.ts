// @electron-lane macos-gpu
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  assertE2eElectronGenerationReleased,
  retainE2eElectronGeneration,
  sampleE2eElectronGeneration,
} from './helpers/e2e-owned-processes';

for (const fullQuery of ['succeeds', 'times out', 'sees a reused process ID'] as const) {
  test(`released macOS process query is repeated once when the full query ${fullQuery}`, async ({}, info) => {
    expect(process.platform).toBe('darwin');
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { detached: true });
    const closed = once(child, 'close');
    const generation = retainE2eElectronGeneration(child, child.stdio);
    try {
      await sampleE2eElectronGeneration(generation);
      expect(generation.main?.pid).toBe(child.pid);
      child.stdin.end();
      await closed;
      const shim = info.outputPath('ps');
      const history = info.outputPath('ps-calls');
      const actualPs = '/bin/ps';
      const fullAction =
        fullQuery === 'times out'
          ? 'exec /bin/sleep 10'
          : fullQuery === 'sees a reused process ID'
            ? `"${actualPs}" "$@" || exit 1
printf '%s %s %s S Wed Jan  1 00:00:00 2020 /bin/sleep\\n' "$OLD_PID" "$OWNER_PID" "$OLD_PID"`
            : `exec "${actualPs}" "$@"`;
      writeFileSync(
        shim,
        `#!/bin/sh
printf '%s\\n' "$2" >> "$QUERY_HISTORY"
case "$2" in
  *,comm=) exec /bin/sleep 10 ;;
esac
${fullAction}
`,
        { mode: 0o700 }
      );
      const env = {
        ...process.env,
        PATH: [dirname(shim), process.env.PATH].join(delimiter),
        QUERY_HISTORY: history,
        OLD_PID: String(child.pid),
        OWNER_PID: String(process.pid),
      };
      const observation = sampleE2eElectronGeneration(generation, {
        identityOnly: true,
        timeoutMs: 750,
        env,
      });
      if (fullQuery === 'succeeds') {
        await observation;
        expect(generation.lastSampleIdentityOnly).toBe(false);
        assertE2eElectronGenerationReleased(generation);
      } else {
        const reason = fullQuery === 'times out' ? /timed out.*command=/ : /reused/;
        await expect(observation).rejects.toThrow(reason);
        expect(generation.state).toBe('held');
        await expect(sampleE2eElectronGeneration(generation, { env })).rejects.toThrow(reason);
      }
      expect(readFileSync(history, 'utf8').trim().split('\n')).toEqual([
        'pid=,ppid=,pgid=,stat=,lstart=,comm=',
        'pid=,ppid=,pgid=,stat=,lstart=,command=',
      ]);
    } finally {
      child.stdin.end();
      await closed;
    }
  });
}
