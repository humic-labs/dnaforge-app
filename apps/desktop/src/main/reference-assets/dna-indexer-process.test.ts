import { describe, expect, it } from 'vitest';

import {
  assemblyFinalizeWorkerCount,
  execDnaIndexerFile,
  runDnaIndexerAssemblyIngestProcess,
} from './dna-indexer-process';

const GiB = 1024 ** 3;

describe('assemblyFinalizeWorkerCount', () => {
  it('uses half the cores when memory allows one worker per 4 GB', () => {
    expect(assemblyFinalizeWorkerCount(16, 64 * GiB)).toBe(8);
  });

  it('caps workers by memory on smaller machines', () => {
    expect(assemblyFinalizeWorkerCount(10, 16 * GiB)).toBe(4);
  });

  it('never drops below the helper default of two', () => {
    expect(assemblyFinalizeWorkerCount(2, 4 * GiB)).toBe(2);
  });
});

describe('execDnaIndexerFile streaming and timeouts', () => {
  it('streams stdout larger than 10 MiB without hitting maxBuffer limits', async () => {
    const { stdout } = await execDnaIndexerFile(
      process.execPath,
      ['-e', 'process.stdout.write("A".repeat(12 * 1024 * 1024))'],
      15_000
    );
    expect(stdout.length).toBe(12 * 1024 * 1024);
  });

  it('force-terminates processes exceeding timeoutMs', async () => {
    await expect(
      runDnaIndexerAssemblyIngestProcess({
        binary: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        timeoutMs: 150,
      })
    ).rejects.toThrow(/exceeded the 150 ms process deadline/i);
  });
});
