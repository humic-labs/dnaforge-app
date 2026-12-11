import { parentPort } from 'node:worker_threads';
import { preferCurrentThread } from './thread-scheduling.cjs';

export type SingleWorkerReply<Payload> =
  | Readonly<{ type: 'result' } & Payload>
  | Readonly<{ type: 'error'; error: { name: string; message: string } }>;

export function serveSingleWorkerRequest<Job, Payload extends object>(
  workerName: string,
  run: (job: Job) => Payload | Promise<Payload>
): void {
  preferCurrentThread('userInitiated');
  const port = parentPort;
  if (!port) throw new Error(`${workerName} worker started without a parent port.`);

  port.once('message', async (job: Job) => {
    try {
      const pending = run(job);
      const payload = pending instanceof Promise ? await pending : pending;
      port.postMessage({ type: 'result', ...payload } satisfies SingleWorkerReply<Payload>);
    } catch (error) {
      const normalized = error instanceof Error ? error : new Error(String(error));
      port.postMessage({
        type: 'error',
        error: { name: normalized.name, message: normalized.message },
      } satisfies SingleWorkerReply<Payload>);
    }
  });
}
