import { EventEmitter } from 'node:events';
import { readdirSync } from 'node:fs';
import path from 'node:path';

import type { ResolvedCodexAppServerBinary } from './app-server-binary';
import type { SpawnLike } from './app-server-launcher';
import type { SupervisedChild } from './app-server-supervisor';

export const BINARY: ResolvedCodexAppServerBinary = {
  path: '/pinned/codex-app-server',
  version: '0.148.0',
  versionOutput: 'codex-app-server 0.148.0',
  triple: 'aarch64-apple-darwin',
  packageVersion: '0.9.0',
  sha256: 'a'.repeat(64),
};

export function runtimeDirs(dir: string): string[] {
  try {
    return readdirSync(path.join(dir, 'hosted-codex-runtime'));
  } catch {
    return [];
  }
}

export function initializeResult(codexHome: string | undefined) {
  return { userAgent: 'dnaforge/0.148.0', codexHome, platformFamily: 'unix', platformOs: 'macos' };
}

type Message = Record<string, unknown>;
type Send = (...frames: Message[]) => void;
type SpawnOptions = Parameters<SpawnLike>[2];
type SpawnCall = SpawnOptions & { command: string; args: readonly string[] };

export class FakeAppServerChild extends EventEmitter implements SupervisedChild {
  readonly stdout = new EventEmitter();
  constructor(
    readonly stdin: SupervisedChild['stdin'],
    readonly killed: string[] = []
  ) {
    super();
  }
  kill(signal: NodeJS.Signals | number = 'SIGTERM') {
    this.killed.push(String(signal));
  }
}

export function fakeAppServer(
  behavior: {
    reply?: (request: Message, env: NodeJS.ProcessEnv) => Message | undefined;
    afterReply?: (request: Message) => void;
    throwOnSpawn?: Error;
    exitImmediately?: boolean;
    silent?: boolean;
  } = {}
) {
  const state = {
    spawnedWith: null as SpawnCall | null,
    requests: [] as Message[],
    killed: [] as string[],
    exitChild: (_code: number): void => {},
    send: (() => {}) as Send,
  };
  const spawn: SpawnLike = (command, args, options) => {
    if (behavior.throwOnSpawn) throw behavior.throwOnSpawn;
    state.spawnedWith = { command, args: [...args], ...options };
    const send: Send = (...frames) =>
      void child.stdout.emit(
        'data',
        Buffer.from(frames.map((frame) => JSON.stringify(frame) + '\n').join(''))
      );
    const child = new FakeAppServerChild(
      {
        write(chunk) {
          if (behavior.silent) return;
          const request: Message = JSON.parse(chunk);
          state.requests.push(request);
          const payload = behavior.reply
            ? behavior.reply(request, options.env)
            : { jsonrpc: '2.0', id: request.id, result: initializeResult(options.env.CODEX_HOME) };
          if (payload === undefined) return;
          queueMicrotask(() => {
            send(payload);
            behavior.afterReply?.(request);
          });
        },
      },
      state.killed
    );
    state.send = send;
    state.exitChild = (code) => void child.emit('exit', code, null);
    if (behavior.exitImmediately) queueMicrotask(() => child.emit('exit'));
    return child;
  };
  return { spawn, state };
}
