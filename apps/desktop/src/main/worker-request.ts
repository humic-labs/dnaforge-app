import type { DedicatedWorkerLikeV1 } from './ipc/process-worker';

type WorkerReply<T> = { value: T } | { error: Error };

type WorkerRequestOptions<Message, Result> = {
  reply(message: Message): WorkerReply<Result> | undefined;
  exitError(code: number): Error;
  waitForTermination?: boolean;
  cancellation?: { signal?: AbortSignal; error(): Error };
  timeout?: { ms: number; message: string };
};

export function runWorkerRequest<Message, Result>(
  worker: DedicatedWorkerLikeV1,
  request: unknown,
  options: WorkerRequestOptions<Message, Result>
): Promise<Result> {
  return runWorkerSession(worker, options, () => worker.postMessage(request));
}

export function runWorkerSession<Message, Result>(
  worker: DedicatedWorkerLikeV1,
  options: WorkerRequestOptions<Message, Result>,
  post: (onError: (error: Error) => void) => void
): Promise<Result> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const { cancellation, timeout } = options;

    const finish = (outcome: WorkerReply<Result>) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      worker.removeListener('message', onMessage);
      worker.removeListener('error', onError);
      worker.removeListener('exit', onExit);
      cancellation?.signal?.removeEventListener('abort', onAbort);
      const settle = () => {
        if ('error' in outcome) reject(outcome.error);
        else resolve(outcome.value);
      };
      const termination = worker.terminate().catch(() => undefined);
      if (options.waitForTermination === false) settle();
      else void termination.then(settle);
    };
    const onMessage = (message: Message) => {
      const outcome = options.reply(message);
      if (outcome) finish(outcome);
    };
    const onError = (error: Error) => finish({ error });
    const onExit = (code: number) => onError(options.exitError(code));
    const onAbort = () => {
      if (cancellation) onError(cancellation.error());
    };

    if (timeout) {
      timer = setTimeout(() => onError(new Error(timeout.message)), timeout.ms);
      timer.unref?.();
    }
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
    cancellation?.signal?.addEventListener('abort', onAbort, { once: true });
    if (cancellation?.signal?.aborted) onAbort();
    else post(onError);
  });
}
