import { spawn } from 'node:child_process';
import { availableParallelism, totalmem } from 'node:os';

export const DNA_INDEXER_ASSEMBLY_INGEST_TIMEOUT_MS = 5 * 60 * 1_000;

export async function runDnaIndexerAssemblyIngestProcess(input: {
  readonly binary: string;
  readonly args: readonly string[];
  readonly timeoutMs?: number;
}): Promise<string> {
  const timeoutMs = input.timeoutMs ?? DNA_INDEXER_ASSEMBLY_INGEST_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new Error('dna-indexer assembly ingestion timeout must be a positive integer.');
  }
  try {
    const { stdout } = await execDnaIndexerFile(input.binary, input.args, timeoutMs, {
      DNA_INDEXER_FINALIZE_WORKERS:
        process.env.DNA_INDEXER_FINALIZE_WORKERS ?? String(assemblyFinalizeWorkerCount()),
    });
    return stdout;
  } catch (error) {
    if (isForceKilledChildProcess(error)) {
      throw new Error(
        `dna-indexer assembly ingestion exceeded the ${timeoutMs} ms process deadline and was force-terminated.`,
        { cause: error }
      );
    }
    throw error;
  }
}

export function execDnaIndexerFile(
  binary: string,
  args: readonly string[],
  timeoutMs: number,
  env?: Readonly<Record<string, string>>
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [...args], {
      ...(env ? { env: { ...process.env, ...env } } : {}),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    const finishError = (error: Error & { killed?: boolean; signal?: NodeJS.Signals | null; code?: number | null; stdout?: string; stderr?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };

    child.stdout.on('data', (chunk: Buffer | string) => {
      stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    child.on('error', (error) => {
      finishError(error);
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (timedOut || signal === 'SIGKILL') {
        const error = new Error(
          `Command failed: ${binary} (killed with ${signal ?? 'SIGKILL'})`
        ) as Error & {
          killed?: boolean;
          signal?: NodeJS.Signals | null;
          code?: number | null;
          stdout?: string;
          stderr?: string;
        };
        error.killed = true;
        error.signal = 'SIGKILL';
        error.code = code;
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      if (code !== 0) {
        const error = new Error(
          `Command failed with exit code ${code ?? 'unknown'}: ${stderr || stdout}`
        ) as Error & {
          killed?: boolean;
          signal?: NodeJS.Signals | null;
          code?: number | null;
          stdout?: string;
          stderr?: string;
        };
        error.killed = false;
        error.signal = signal;
        error.code = code;
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function isForceKilledChildProcess(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === 'object' &&
    'killed' in error &&
    (error as { killed?: unknown }).killed === true &&
    'signal' in error &&
    (error as { signal?: unknown }).signal === 'SIGKILL'
  );
}

export function assemblyFinalizeWorkerCount(
  cores = availableParallelism(),
  memoryBytes = totalmem()
): number {
  const byMemory = Math.floor(memoryBytes / (4 * 1024 ** 3));
  return Math.max(2, Math.min(Math.floor(cores / 2), byMemory));
}
