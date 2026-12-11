import {
  ChildProcess,
  execFile,
  spawn,
  type ChildProcessByStdio,
  type ExecFileException,
} from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, win32 } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';

interface OwnedElectronQuery {
  processList: string;
  electronMain: string;
  sidecarPort?: string;
  currentPid?: number;
}

interface OwnedSidecarQuery {
  processList: string;
  sidecarPort: string;
  currentPid?: number;
}

interface ObservableChildProcess {
  spawnfile?: string;
  kill?(signal: NodeJS.Signals): boolean;
  exitCode?: number | null;
  signalCode?: NodeJS.Signals | null;
  stdout?: { closed?: boolean } | null;
  stderr?: { closed?: boolean } | null;
  stdio?: Array<{ closed?: boolean } | null | undefined>;
  once(event: 'close', listener: () => void): unknown;
  removeListener(event: 'close', listener: () => void): unknown;
}

export interface ChildProcessCloseObservation {
  hasClosed(): boolean;
  wait(timeoutMs: number): Promise<boolean>;
  dispose(): void;
}

interface ChildProcessCloseTimeouts {
  gracefulRequestMs: number;
  naturalCloseMs: number;
  termMs: number;
  finalCloseMs: number;
}

interface CloseObservedChildProcessOptions {
  process: ObservableChildProcess & { pid?: number };
  retainedStdio?: ReadonlyArray<{ closed?: boolean } | null | undefined>;

  closeObservation?: ChildProcessCloseObservation;
  ownedGeneration?: E2eElectronGeneration;
  requestGracefulClose(): Promise<unknown>;

  signalRetainedGroup?(pid: number, signal: 'SIGTERM' | 'SIGKILL'): boolean;

  signalProcessTree?(pid: number, signal: NodeJS.Signals): void;
  timeouts?: Partial<ChildProcessCloseTimeouts> & {
    killMs?: number;
  };
}

export interface ChildProcessCloseFailure {
  primaryPresent: boolean;
  primary: unknown;
  primaryStage: string;
  secondary: Array<{ stage: string; value: unknown }>;
  releaseObserved: boolean;
}

const childProcessCloseFailures = new WeakMap<ObservableChildProcess, ChildProcessCloseFailure>();
const childCloseOperations = new WeakMap<ObservableChildProcess, Promise<void>>();
const closeObservationOwners = new WeakMap<ChildProcessCloseObservation, ObservableChildProcess>();

export function readChildProcessCloseFailure(
  process: ObservableChildProcess
): Readonly<ChildProcessCloseFailure> | undefined {
  return childProcessCloseFailures.get(process);
}

const DEFAULT_CHILD_PROCESS_CLOSE_TIMEOUTS: ChildProcessCloseTimeouts = {
  gracefulRequestMs: 5_000,
  naturalCloseMs: 5_000,
  termMs: 2_000,
  finalCloseMs: 2_000,
};

function childProcessHasExited(process: ObservableChildProcess): boolean {
  return process.exitCode != null || process.signalCode != null;
}

function signalRetainedGroup(
  child: ObservableChildProcess,
  pid: number,
  signal: 'SIGTERM' | 'SIGKILL'
): boolean {
  if (!child.kill) throw new Error('Retained child has no stop handle.');
  if (!(child instanceof ChildProcess)) return child.kill(signal);
  try {
    globalThis.process.kill(-pid, signal);
    return true;
  } catch (value) {
    if ((value as NodeJS.ErrnoException)?.code !== 'ESRCH') throw value;
    return child.kill(signal);
  }
}

export function observeChildProcessClose(
  process: ObservableChildProcess,
  retainedStdio?: ReadonlyArray<{ closed?: boolean } | null | undefined>
): ChildProcessCloseObservation {
  const actualStdio = retainedStdio ?? process.stdio;
  const streams = actualStdio ? [...actualStdio] : [process.stdout, process.stderr];
  const streamsKnown = actualStdio
    ? streams.length >= 3
    : streams.every((stream) => stream !== undefined);
  const streamsHaveClosed = () =>
    streamsKnown && streams.every((stream) => stream === null || stream?.closed === true);
  let closed = false;
  let resolveClosed: (() => void) | null = null;
  const closedPromise = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  const markClosed = (): void => {
    if (closed) return;
    closed = true;
    resolveClosed?.();
  };
  const hasClosed = (): boolean => {
    if (!closed && childProcessHasExited(process) && streamsHaveClosed()) {
      markClosed();
    }
    return closed;
  };

  if (childProcessHasExited(process) && streamsHaveClosed()) {
    markClosed();
  } else {
    process.once('close', markClosed);

    if (childProcessHasExited(process) && streamsHaveClosed()) {
      process.removeListener('close', markClosed);
      markClosed();
    }
  }

  const observation: ChildProcessCloseObservation = {
    hasClosed,
    wait: async (timeoutMs) => {
      if (hasClosed()) return true;
      let timeout: NodeJS.Timeout | undefined;
      const result = await Promise.race([
        closedPromise.then(() => true),
        new Promise<false>((resolve) => {
          timeout = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]);
      if (timeout) clearTimeout(timeout);
      return result || hasClosed();
    },
    dispose: () => {
      process.removeListener('close', markClosed);
    },
  };
  closeObservationOwners.set(observation, process);
  return observation;
}

async function waitAtMost(action: () => Promise<unknown>, timeoutMs: number): Promise<void> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      Promise.resolve().then(action),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export function closeObservedChildProcess(
  options: CloseObservedChildProcessOptions
): Promise<void> {
  if (
    options.closeObservation &&
    closeObservationOwners.get(options.closeObservation) !== options.process
  ) {
    return Promise.reject(
      new Error('Electron E2E close observation does not belong to the retained child.')
    );
  }
  if (options.ownedGeneration && options.ownedGeneration.child !== options.process) {
    return Promise.reject(
      new Error('Electron E2E owned generation does not belong to the retained child.')
    );
  }
  const existing = childCloseOperations.get(options.process);
  if (existing) return existing;
  const closing = Promise.resolve().then(() => closeRetainedChildProcess(options));
  childCloseOperations.set(options.process, closing);
  return closing;
}

async function closeRetainedChildProcess({
  process,
  retainedStdio,
  closeObservation,
  ownedGeneration,
  requestGracefulClose,
  signalRetainedGroup: signalGroup = (pid, signal) => signalRetainedGroup(process, pid, signal),
  timeouts: timeoutOverrides,
}: CloseObservedChildProcessOptions): Promise<void> {
  const timeouts = {
    ...DEFAULT_CHILD_PROCESS_CLOSE_TIMEOUTS,
    ...timeoutOverrides,
    finalCloseMs:
      timeoutOverrides?.finalCloseMs ??
      timeoutOverrides?.killMs ??
      DEFAULT_CHILD_PROCESS_CLOSE_TIMEOUTS.finalCloseMs,
  };
  let observation: ChildProcessCloseObservation | undefined;
  let gracefulRequested = false;
  const failure: ChildProcessCloseFailure = {
    primaryPresent: false,
    primary: undefined,
    primaryStage: '',
    secondary: [],
    releaseObserved: false,
  };
  const remember = (stage: string, value: unknown): void => {
    if (!failure.primaryPresent) {
      failure.primaryPresent = true;
      failure.primary = value;
      failure.primaryStage = stage;
      childProcessCloseFailures.set(process, failure);
    } else if (failure.secondary.length < 8) {
      failure.secondary.push({ stage, value });
    }
  };
  const requestClose = async (): Promise<void> => {
    try {
      await requestGracefulClose();
    } catch (value) {
      remember('graceful close', value);
    }
  };
  try {
    observation = closeObservation ?? observeChildProcessClose(process, retainedStdio);
    if (!observation.hasClosed()) {
      gracefulRequested = true;
      await waitAtMost(requestClose, timeouts.gracefulRequestMs);
      if (!(await observation.wait(timeouts.naturalCloseMs))) {
        const pid = process.pid;
        if (!Number.isInteger(pid) || !pid || pid <= 0) {
          remember(
            'missing PID',
            new Error('Electron E2E close unresolved: no retained child PID.')
          );
        } else {
          if (ownedGeneration || !childProcessHasExited(process)) {
            try {
              const accepted = ownedGeneration
                ? await signalObservedGenerationGroups(ownedGeneration, 'SIGTERM')
                : signalGroup(pid, 'SIGTERM');
              if (!accepted) remember('SIGTERM not accepted', false);
            } catch (value) {
              remember('SIGTERM', value);
            }
          }
          if (!(await observation.wait(timeouts.termMs))) {
            let killFailure: { present: boolean; value: unknown } = {
              present: false,
              value: undefined,
            };
            if (ownedGeneration || !childProcessHasExited(process)) {
              try {
                if (ownedGeneration)
                  await signalObservedGenerationGroups(ownedGeneration, 'SIGKILL');
                else signalGroup(pid, 'SIGKILL');
              } catch (value) {
                killFailure = { present: true, value };
              }
            }
            if (!(await observation.wait(timeouts.finalCloseMs))) {
              const streams = retainedStdio ?? process.stdio ?? [];
              const open = streams.flatMap((stream, index) =>
                stream && stream.closed !== true ? [index] : []
              );
              const exit = process.exitCode ?? process.signalCode ?? 'none';
              remember(
                'unresolved close',
                new Error(
                  `Electron E2E child close/stdio release was not observed (exit: ${exit}; open stdio: ${open.join(', ') || 'none'}).`
                )
              );
              if (killFailure.present) remember('group KILL', killFailure.value);
            }
          }
        }
      }
    }
  } catch (value) {
    remember('close observation', value);
    if (!gracefulRequested) {
      gracefulRequested = true;
      try {
        await waitAtMost(requestClose, timeouts.gracefulRequestMs);
      } catch (secondary) {
        remember('graceful close wait', secondary);
      }
    }
  } finally {
    try {
      failure.releaseObserved = observation?.hasClosed() === true;
      if (failure.releaseObserved) observation?.dispose();
    } catch (value) {
      remember('close observer cleanup', value);
    }
  }
  if (failure.primaryPresent) throw failure.primary;
}

export function e2eOwnedElectronPids({
  processList,
  electronMain,
  sidecarPort,
  currentPid = process.pid,
}: OwnedElectronQuery): number[] {
  const ownershipFlag = `--e2e-owned-sidecar-port=${sidecarPort}`;
  const found = new Set<number>();
  for (const line of processList.split('\n')) {
    const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const command = match[2];
    const executable = command.trimStart().split(/\s+/u)[0] ?? '';
    if (
      Number.isInteger(pid) &&
      pid !== currentPid &&
      basename(executable).toLowerCase() === 'electron' &&
      command.includes(electronMain) &&
      (sidecarPort === undefined || command.includes(ownershipFlag))
    ) {
      found.add(pid);
    }
  }
  return [...found];
}

interface ProcessInspectionOptions {
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

interface GenerationInspectionOptions extends ProcessInspectionOptions {
  identityOnly?: boolean;
}

class ProcessInspectionTimeoutError extends Error {
  readonly command: string;

  constructor(command: string, args: string[], timeoutMs: number, queryPid?: number) {
    super(
      `Electron E2E inspection timed out after ${timeoutMs}ms: ` +
        `${command} ${args.join(' ')} (query PID ${queryPid ?? 'unavailable'})`
    );
    this.command = command;
  }
}

function inspectProcesses(
  command: string,
  args: string[],
  { timeoutMs = 5_000, env = process.env }: ProcessInspectionOptions = {}
): Promise<string> {
  return new Promise((resolve, reject) => {
    type QueryChild = ReturnType<typeof execFile>;
    let child: QueryChild | undefined;
    let stdin: QueryChild['stdin'] | undefined;
    let stdout: QueryChild['stdout'] | undefined;
    let stderr: QueryChild['stderr'] | undefined;
    let streamsRetained = false;
    let custodyReady = false;
    let childClosed = false;
    let released = false;
    let callbackSeen = false;
    let callbackClassified = false;
    let callbackError: ExecFileException | null = null;
    let capturedStdout = '';
    let capturedStderr = '';
    let resultStdout = '';
    let queryPid: number | undefined;
    let termAttempted = false;
    let hasPrimary = false;
    let primary: unknown;
    let primaryStage = '';
    let diagnosticAttempted = false;
    let deadline: NodeJS.Timeout | undefined;
    let observation: NodeJS.Timeout | undefined;
    const secondary: Array<{ stage: string; value: unknown }> = [];
    const removals: Array<() => void> = [];
    const remember = (stage: string, value: unknown): void => {
      if (!hasPrimary) {
        hasPrimary = true;
        primary = value;
        primaryStage = stage;
      } else if (secondary.length < 8) {
        secondary.push({ stage, value });
      }
    };
    const drain = (): void => {
      for (const stream of [stdout, stderr]) {
        try {
          stream?.resume();
        } catch (error) {
          remember('output drain', error);
        }
      }
    };
    const requestTerm = (): void => {
      const query = child;
      if (!query || released || termAttempted) return;
      try {
        if (query.killed || query.exitCode != null || query.signalCode != null) return;
      } catch (error) {
        remember('signal state', error);
      }
      termAttempted = true;
      try {
        if (!query.kill('SIGTERM')) remember('SIGTERM not accepted', false);
      } catch (error) {
        remember('SIGTERM', error);
      }
    };
    const fail = (stage: string, value: unknown): void => {
      if (released) return;

      remember(stage, value);
      requestTerm();
      drain();
    };
    const reportAttentionOnce = (): void => {
      if (diagnosticAttempted) return;
      diagnosticAttempted = true;
      try {
        console.error('Electron E2E inspection custody requires attention', {
          command,
          queryPid: queryPid ?? 'unavailable',
          custody: released ? 'released' : 'retained',
          primaryStage,
          secondaryStages: secondary.map(({ stage }) => stage),
        });
      } catch (error) {
        remember('attention diagnostic retired', error);
      }
    };
    const finish = (): void => {
      released = true;

      for (const remove of removals) {
        try {
          remove();
        } catch (error) {
          remember('listener removal', error);
        }
      }
      try {
        if (deadline) clearTimeout(deadline);
      } catch (error) {
        remember('deadline removal', error);
      }
      try {
        if (observation) clearTimeout(observation);
      } catch (error) {
        remember('observation removal', error);
      }

      if (hasPrimary) reject(primary);
      else resolve(resultStdout);
      if (secondary.length > 0) reportAttentionOnce();
    };
    const observeRelease = (): void => {
      if (released || !custodyReady) return;
      try {
        const query = child;
        if (query && streamsRetained) {
          if (childClosed) {
            if ((callbackSeen && callbackClassified) || hasPrimary) finish();
            return;
          }
          const actualStreams = [stdin, stdout, stderr];
          const allClosed = actualStreams.every(
            (stream) => stream == null || stream.closed === true
          );

          const exited = query.exitCode != null || query.signalCode != null;

          const captureComplete = allClosed && ((callbackSeen && callbackClassified) || hasPrimary);
          if (exited && captureComplete) {
            finish();
            return;
          }
        }
      } catch (error) {
        fail('release observation', error);
      }
      if (hasPrimary) reportAttentionOnce();
    };
    const classifyCallback = (): void => {
      if (!custodyReady || !callbackSeen || callbackClassified || released) return;
      callbackClassified = true;
      try {
        if (
          command === 'lsof' &&
          callbackError?.code === 1 &&
          !callbackError.killed &&
          !callbackError.signal &&
          capturedStdout.trim() === '' &&
          capturedStderr.trim() === ''
        ) {
          resultStdout = '';
        } else if (callbackError) {
          fail(
            'command callback',
            new Error(`Electron E2E inspection failed: ${command} ${args.join(' ')}`, {
              cause: callbackError,
            })
          );
        } else {
          resultStdout = capturedStdout;
        }
      } catch (error) {
        fail('callback interpretation', error);
      }
    };
    const onError = (error: unknown): void => {
      fail('query or stream error', error);
      observeRelease();
    };
    const onClose = (): void => {
      childClosed = true;
      observeRelease();
    };
    const tick = (): void => {
      observation = undefined;
      if (released) return;
      observeRelease();
      if (!released) {
        try {
          observation = setTimeout(tick, 25);
        } catch (error) {
          fail('observation scheduling', error);
          reportAttentionOnce();
        }
      }
    };
    try {
      child = execFile(
        command,
        args,
        { encoding: 'utf8', env, maxBuffer: 4 * 1024 * 1024 },
        (error, output, errorOutput) => {
          if (released) return;
          callbackError = error;
          capturedStdout = output;
          capturedStderr = errorOutput;
          callbackSeen = true;
          if (custodyReady) {
            classifyCallback();
            observeRelease();
          }
        }
      );
    } catch (error) {
      reject(error);
      return;
    }
    const query = child;
    try {
      stdin = query.stdin;
      stdout = query.stdout;
      stderr = query.stderr;
      streamsRetained = true;
    } catch (error) {
      fail('stdio retention', error);
    }

    try {
      removals.push(() => query.removeListener('error', onError));
      query.on('error', onError);
    } catch (error) {
      fail('child error listener', error);
    }
    try {
      removals.push(() => query.removeListener('close', onClose));
      query.on('close', onClose);
    } catch (error) {
      fail('child close listener', error);
    }
    for (const stream of [stdin, stdout, stderr]) {
      if (!stream) continue;
      try {
        removals.push(() => stream.removeListener('error', onError));
        stream.on('error', onError);
      } catch (error) {
        fail('stream error listener', error);
      }
      for (const event of ['end', 'close'] as const) {
        try {
          removals.push(() => stream.removeListener(event, observeRelease));
          stream.on(event, observeRelease);
        } catch (error) {
          fail('stream release listener', error);
        }
      }
    }
    try {
      queryPid = query.pid;
    } catch (error) {
      fail('query PID metadata', error);
    }
    try {
      observation = setTimeout(tick, 25);
    } catch (error) {
      fail('initial observation', error);
    }
    try {
      deadline = setTimeout(() => {
        if (released) return;
        try {
          const timeout = new ProcessInspectionTimeoutError(command, args, timeoutMs, queryPid);
          fail('deadline', timeout);
        } catch (error) {
          fail('deadline diagnostic', error);
        }
        observeRelease();
      }, timeoutMs);
    } catch (error) {
      fail('deadline setup', error);
    }
    custodyReady = true;
    classifyCallback();
    observeRelease();
  });
}

export async function readE2eProcessList(options?: ProcessInspectionOptions): Promise<string> {
  if (process.platform === 'win32') return '';
  return inspectProcesses('ps', ['-axo', 'pid=,command='], options);
}

export interface E2eProcessCensusRow {
  pid: number;
  ppid: number;
  pgid: number;
  state?: string;
  startedAt: string | null;
  command: string;
}

interface E2eProcessIdentity {
  pid: number;
  ppid: number;
  pgid: number;
  state?: string;
  startedAt: string;
  role: 'main' | 'renderer' | 'sidecar' | 'worker';
}

interface ExternalProfileIdentity extends Omit<E2eProcessIdentity, 'role'> {
  role: 'unowned-crashpad' | 'unowned-profile-group-member';
}

interface CrashpadImagePin {
  path: string;
  dev: bigint;
  ino: bigint;
  uid: bigint;
  mode: bigint;
  size: bigint;
  mtimeNs: bigint;
  sha256: string;
}

export interface VerifiedExternalCrashpad {
  readonly identity: ExternalProfileIdentity;
  readonly imagePath: string;
  readonly imageSha256: string;
}

const verifiedExternalCrashpad = new WeakMap<VerifiedExternalCrashpad, E2eElectronGeneration>();

function physicalImagePin(path: string): CrashpadImagePin {
  const physical = realpathSync(path);
  const before = statSync(physical, { bigint: true });
  if (!before.isFile() || (before.mode & 0o022n) !== 0n)
    throw new Error('Electron E2E Crashpad image is not a trusted regular file.');
  const sha256 = createHash('sha256').update(readFileSync(physical)).digest('hex');
  const after = statSync(physical, { bigint: true });
  for (const key of ['dev', 'ino', 'uid', 'mode', 'size', 'mtimeNs'] as const) {
    if (before[key] !== after[key]) throw new Error('Electron E2E Crashpad image changed.');
  }
  return {
    path: physical,
    dev: before.dev,
    ino: before.ino,
    uid: before.uid,
    mode: before.mode,
    size: before.size,
    mtimeNs: before.mtimeNs,
    sha256,
  };
}

export function verifyE2eExternalCrashpad(
  generation: E2eElectronGeneration,
  row: E2eProcessCensusRow,
  mappedFiles: string
): VerifiedExternalCrashpad {
  const uid = process.getuid?.();
  if (
    uid === undefined ||
    !generation.declaredProfile ||
    !generation.child.spawnfile ||
    !row.startedAt ||
    ![row.pid, row.ppid, row.pgid].every((n) => Number.isSafeInteger(n) && n > 0)
  )
    throw new Error('Electron E2E external profile identity is incomplete.');
  const electron = realpathSync(generation.child.spawnfile);
  const macLayout = basename(electron) === 'Electron' && basename(dirname(electron)) === 'MacOS';
  const linuxLayout = basename(electron) === 'electron';
  if (!macLayout && !linuxLayout)
    throw new Error('Electron E2E expected Crashpad installation is unknown.');

  const imagePath = join(
    dirname(electron),
    macLayout
      ? '../Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler'
      : 'chrome_crashpad_handler'
  );
  const image = physicalImagePin(imagePath);
  if (linuxLayout && (image.path !== imagePath || (image.mode & 0o111n) === 0n))
    throw new Error('Electron E2E Linux Crashpad image is not a physical installed executable.');
  if (generation.crashpadImage) {
    const previous = generation.crashpadImage;
    for (const key of ['path', 'dev', 'ino', 'uid', 'mode', 'size', 'mtimeNs', 'sha256'] as const)
      if (image[key] !== previous[key])
        throw new Error('Electron E2E pinned Crashpad image changed.');
  } else generation.crashpadImage = image;
  const profile = realpathSync(generation.declaredProfile);
  const profileStat = lstatSync(generation.declaredProfile);
  if (
    profile !== generation.declaredProfile ||
    !profileStat.isDirectory() ||
    profileStat.isSymbolicLink() ||
    profileStat.uid !== uid ||
    (profileStat.mode & 0o077) !== 0
  )
    throw new Error('Electron E2E external profile is not the admitted private directory.');
  const database = join(profile, 'Crashpad');
  const databaseStat = lstatSync(database);
  if (
    !databaseStat.isDirectory() ||
    databaseStat.isSymbolicLink() ||
    databaseStat.uid !== uid ||
    realpathSync(database) !== database
  )
    throw new Error('Electron E2E Crashpad database is not physically inside the private profile.');
  const argument = `--database=${database}`;
  const escaped = argument.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  if (
    (row.command.match(/(?:^|\s)--database(?:=|\s|$)/gu) ?? []).length !== 1 ||
    !new RegExp(`(?:^|\\s)${escaped}(?=\\s|$)`, 'u').test(row.command)
  )
    throw new Error('Electron E2E Crashpad database argument is not exact.');
  let pid: number | undefined;
  let processUid: number | undefined;
  const mappings: Array<Record<string, string>> = [];
  let current: Record<string, string> | undefined;
  for (const line of mappedFiles.split('\n')) {
    if (!line) continue;
    const kind = line[0];
    const value = line.slice(1);
    if (kind === 'p') {
      if (pid !== undefined || !/^\d+$/u.test(value))
        throw new Error('Electron E2E mapped PID is ambiguous.');
      pid = Number(value);
    } else if (kind === 'u') {
      if (processUid !== undefined || !/^\d+$/u.test(value))
        throw new Error('Electron E2E mapped user is ambiguous.');
      processUid = Number(value);
    } else if (kind === 'f') {
      current = { f: value };
      mappings.push(current);
    } else if (current && ['t', 'D', 'i', 'n'].includes(kind)) {
      if (current[kind] !== undefined)
        throw new Error('Electron E2E mapped file field is ambiguous.');
      current[kind] = value;
    }
  }
  if (pid !== row.pid || processUid !== uid)
    throw new Error('Electron E2E mapped process or user does not match.');

  const matched = mappings.filter((entry) => {
    if (entry.f !== 'txt' || entry.t !== 'REG' || !entry.n || !entry.D || !entry.i) return false;
    try {
      return (
        (!linuxLayout || entry.n === image.path) &&
        realpathSync(entry.n) === image.path &&
        BigInt(entry.D) === image.dev &&
        BigInt(entry.i) === image.ino
      );
    } catch {
      return false;
    }
  });
  if (matched.length !== 1)
    throw new Error('Electron E2E actual mapped Crashpad image is absent or ambiguous.');
  const after = physicalImagePin(image.path);
  for (const key of ['path', 'dev', 'ino', 'uid', 'mode', 'size', 'mtimeNs', 'sha256'] as const)
    if (after[key] !== image[key])
      throw new Error('Electron E2E Crashpad image changed during mapped verification.');
  const proof = Object.freeze({
    identity: Object.freeze({
      pid: row.pid,
      ppid: row.ppid,
      pgid: row.pgid,
      startedAt: row.startedAt,
      ...(row.state ? { state: row.state } : {}),
      role: 'unowned-crashpad' as const,
    }),
    imagePath: image.path,
    imageSha256: image.sha256,
  });
  verifiedExternalCrashpad.set(proof, generation);
  return proof;
}

interface WindowsElectronGeneration {
  readonly electronPid: number;
  readonly guardianPid: number;
  readonly guardianExecutable: string;
  readonly electronMain: string;
  absent: boolean;
}

export interface E2eElectronGeneration {
  child: CloseObservedChildProcessOptions['process'];
  stdio: ReadonlyArray<{ closed?: boolean } | null | undefined>;
  ownerPid: number;
  windows?: WindowsElectronGeneration;
  ownerGroup?: number;
  declaredProfile?: string;
  main?: E2eProcessIdentity;
  known: Map<number, E2eProcessIdentity>;
  groups: Set<number>;
  current: E2eProcessIdentity[];

  unboundProfileRows?: E2eProcessCensusRow[];
  crashpadImage?: CrashpadImagePin;
  externalProfileParticipants: Map<number, ExternalProfileIdentity>;
  externalProfileGroups: Set<number>;
  currentExternalProfileParticipants: ExternalProfileIdentity[];
  samples: number;
  lastSampleAt?: number;
  lastSampleIdentityOnly?: boolean;
  state: 'binding' | 'observing' | 'held' | 'released';
  failure: ChildProcessCloseFailure;
  pending?: Promise<void>;
  pendingIdentityOnly?: boolean;
  recoveredIdentityTimeout?: ProcessInspectionTimeoutError;
}

export function parseE2eProcessCensus(output: string): E2eProcessCensusRow[] {
  const rows: E2eProcessCensusRow[] = [];
  const seen = new Set<number>();
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const fields = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/u.exec(line);
    if (!fields) throw new Error('Electron E2E numeric process census is incomplete.');
    const [pid, ppid, pgid] = fields.slice(1, 4).map(Number);
    if (
      ![pid, ppid, pgid].every((value) => Number.isSafeInteger(value) && value >= 0) ||
      seen.has(pid)
    ) {
      throw new Error('Electron E2E numeric process census has invalid or duplicate identity.');
    }
    seen.add(pid);

    const start =
      /^(?:(\S+)\s+)?([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})(?:\s+(.*))?$/u.exec(
        fields[4]
      );
    rows.push({
      pid,
      ppid,
      pgid,
      ...(start?.[1] ? { state: start[1] } : {}),
      startedAt: start ? start[2].replace(/\s+/gu, ' ') : null,
      command: start?.[3] ?? '',
    });
  }
  return rows;
}

export async function readE2eProcessCensus(
  options: GenerationInspectionOptions = {}
): Promise<E2eProcessCensusRow[]> {
  if (process.platform === 'win32')
    throw new Error('Electron E2E generation census requires POSIX.');
  return parseE2eProcessCensus(
    await inspectProcesses(
      'ps',
      ['-axo', `pid=,ppid=,pgid=,stat=,lstart=,${options.identityOnly ? 'comm' : 'command'}=`],
      {
        ...options,
        env: { ...(options.env ?? process.env), LC_ALL: 'C' },
      }
    )
  );
}

export function retainE2eElectronGeneration(
  child: E2eElectronGeneration['child'],
  stdio: E2eElectronGeneration['stdio'],
  declaredProfile?: string,
  windows?: Omit<WindowsElectronGeneration, 'absent'>
): E2eElectronGeneration {
  return {
    child,
    stdio: [...stdio],
    ownerPid: process.pid,
    windows: windows && { ...windows, absent: false },
    declaredProfile,
    known: new Map(),
    groups: new Set(),
    current: [],
    externalProfileParticipants: new Map(),
    externalProfileGroups: new Set(),
    currentExternalProfileParticipants: [],
    samples: 0,
    state: 'binding',
    failure: {
      primaryPresent: false,
      primary: undefined,
      primaryStage: '',
      secondary: [],
      releaseObserved: false,
    },
  };
}

export function holdE2eElectronGeneration(
  generation: E2eElectronGeneration,
  stage: string,
  value: unknown
): void {
  generation.state = 'held';
  generation.failure.releaseObserved = false;
  if (!generation.failure.primaryPresent) {
    generation.failure.primaryPresent = true;
    generation.failure.primary = value;
    generation.failure.primaryStage = stage;
  } else if (generation.failure.secondary.length < 8)
    generation.failure.secondary.push({ stage, value });
}

function generationIdentity(row: E2eProcessCensusRow, mainPid: number): E2eProcessIdentity {
  if (!row.startedAt || row.pid <= 0 || row.pgid <= 0)
    throw new Error('Electron E2E family identity is incomplete.');
  return {
    pid: row.pid,
    ppid: row.ppid,
    pgid: row.pgid,
    startedAt: row.startedAt,
    ...(row.state ? { state: row.state } : {}),

    role:
      row.pid === mainPid
        ? 'main'
        : /--type=renderer\b/u.test(row.command)
          ? 'renderer'
          : /(?:uvicorn|waypoint-api|run_server\.py)/u.test(row.command)
            ? 'sidecar'
            : 'worker',
  };
}

export function observeE2eElectronGeneration(
  generation: E2eElectronGeneration,
  rows: readonly E2eProcessCensusRow[],
  externalProofs: readonly VerifiedExternalCrashpad[] = [],
  identityOnly = false
): void {
  if (generation.failure.primaryPresent) throw generation.failure.primary;
  try {
    if (identityOnly && !generation.main)
      throw new Error('Electron E2E identity monitoring requires a complete generation binding.');
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    if (byPid.size !== rows.length)
      throw new Error('Electron E2E generation census has duplicate PIDs.');
    if (!generation.main) {
      const pid = generation.child.pid;
      const main = pid ? byPid.get(pid) : undefined;
      const owner = byPid.get(generation.ownerPid);
      if (
        !Number.isSafeInteger(pid) ||
        !main ||
        !owner?.startedAt ||
        main.ppid !== generation.ownerPid ||
        main.pgid !== main.pid ||
        main.pgid === owner.pgid ||
        childProcessHasExited(generation.child) ||
        generation.stdio.length < 3 ||
        generation.stdio.some((stream) => stream === undefined)
      ) {
        throw new Error(
          'Electron E2E retained child lacks an observed separate generation binding.'
        );
      }
      generation.main = generationIdentity(main, main.pid);
      generation.ownerGroup = owner.pgid;
      generation.known.set(main.pid, generation.main);
      generation.groups.add(main.pgid);
    }
    if (generation.child.pid !== generation.main.pid)
      throw new Error('Electron E2E retained child binding changed.');
    for (const known of generation.known.values()) {
      const current = byPid.get(known.pid);
      if (current && current.startedAt !== known.startedAt) {
        throw new Error('Electron E2E known process identity was reused or lost its start time.');
      }
    }
    for (const known of generation.externalProfileParticipants.values()) {
      const current = byPid.get(known.pid);
      if (current && (current.startedAt !== known.startedAt || current.pgid !== known.pgid))
        throw new Error('Electron E2E external profile identity was reused or changed.');
    }
    const selected = new Set<number>();
    let changed = true;
    while (changed) {
      changed = false;
      for (const row of rows) {
        if (
          !selected.has(row.pid) &&
          (generation.known.has(row.pid) ||
            selected.has(row.ppid) ||
            generation.groups.has(row.pgid))
        ) {
          selected.add(row.pid);
          changed = true;
        }
      }
      for (const pid of selected) {
        const row = byPid.get(pid)!;
        if (!generation.groups.has(row.pgid)) {
          const leader = byPid.get(row.pgid);
          if (
            row.pgid === generation.ownerGroup ||
            !leader ||
            leader.pid !== leader.pgid ||
            !selected.has(leader.pid)
          ) {
            throw new Error('Electron E2E descendant group has no observed owned leader.');
          }
          generation.groups.add(row.pgid);
          changed = true;
        }
      }
    }
    const current = [...selected].map((pid) => {
      const identity = generationIdentity(byPid.get(pid)!, generation.main!.pid);
      if (identity.role === 'worker' && generation.known.get(pid)?.role === 'renderer')
        identity.role = 'renderer';
      return identity;
    });
    for (const proof of externalProofs) {
      if (verifiedExternalCrashpad.get(proof) !== generation) continue;
      const actual = byPid.get(proof.identity.pid);
      if (
        !actual ||
        actual.ppid !== proof.identity.ppid ||
        actual.pgid !== proof.identity.pgid ||
        actual.startedAt !== proof.identity.startedAt
      )
        throw new Error(
          'Electron E2E external profile identity changed after mapped verification.'
        );
      if (selected.has(actual.pid)) continue;
      if (generation.groups.has(actual.pgid) || actual.pgid === generation.ownerGroup)
        throw new Error('Electron E2E external profile group identity is ambiguous.');
      generation.externalProfileParticipants.set(actual.pid, proof.identity);
      generation.externalProfileGroups.add(actual.pgid);
    }

    const unboundProfileRows = generation.declaredProfile
      ? rows.filter(
          (row) =>
            row.pid !== generation.ownerPid &&
            !selected.has(row.pid) &&
            generation.externalProfileParticipants.get(row.pid)?.role !== 'unowned-crashpad' &&
            row.command.includes(generation.declaredProfile!)
        )
      : [];
    if (unboundProfileRows.length > 0) {
      generation.unboundProfileRows = unboundProfileRows.slice(0, 8).map((row) => ({ ...row }));
      const facts = generation.unboundProfileRows.map(({ pid, ppid, pgid, startedAt }) => ({
        pid,
        ppid,
        pgid,
        startedAt,
        matchKind: 'declared-profile-substring',
      }));
      const mappingFailures = generation.failure.secondary
        .filter(({ stage }) => stage === 'external profile mapped verification')
        .map(({ value }) => (value instanceof Error ? value.message : 'Unknown verification error'))
        .join('; ')
        .slice(0, 2_048);
      throw new Error(
        'Electron E2E declared profile process has no observed family binding. ' +
          JSON.stringify(facts) +
          (mappingFailures ? ` Mapped verification failed: ${mappingFailures}` : '')
      );
    }
    const externalCurrent: ExternalProfileIdentity[] = [];
    for (const row of rows) {
      if (
        !generation.externalProfileParticipants.has(row.pid) &&
        !generation.externalProfileGroups.has(row.pgid)
      )
        continue;
      if (
        selected.has(row.pid) ||
        row.pgid === generation.ownerGroup ||
        generation.groups.has(row.pgid)
      )
        throw new Error('Electron E2E external profile participant overlaps an owned group.');
      if (
        !row.startedAt ||
        ![row.pid, row.ppid, row.pgid].every((n) => Number.isSafeInteger(n) && n > 0)
      )
        throw new Error('Electron E2E external profile identity is incomplete.');
      const identity: ExternalProfileIdentity = {
        pid: row.pid,
        ppid: row.ppid,
        pgid: row.pgid,
        startedAt: row.startedAt,
        ...(row.state ? { state: row.state } : {}),
        role:
          generation.externalProfileParticipants.get(row.pid)?.role ??
          'unowned-profile-group-member',
      };
      generation.externalProfileParticipants.set(row.pid, identity);
      externalCurrent.push(identity);
    }
    generation.currentExternalProfileParticipants = externalCurrent;
    for (const identity of current) generation.known.set(identity.pid, identity);
    generation.current = current;
    generation.samples += 1;
    generation.lastSampleAt = Date.now();
    generation.lastSampleIdentityOnly = identityOnly;
    generation.state = 'observing';
    generation.failure.releaseObserved = false;
  } catch (value) {
    holdE2eElectronGeneration(generation, 'generation census', value);
    throw value;
  }
}

async function observeWindowsElectronGeneration(
  generation: E2eElectronGeneration,
  binding: WindowsElectronGeneration,
  options: GenerationInspectionOptions
): Promise<void> {
  const shellPid = generation.child.pid;
  if (
    !shellPid ||
    win32.basename(generation.child.spawnfile ?? '').toLowerCase() !== 'cmd.exe' ||
    new Set([shellPid, generation.ownerPid, binding.guardianPid, binding.electronPid]).size !== 4
  ) {
    throw new Error('Electron E2E Windows fixture lacks a distinct shell and guardian binding.');
  }
  const expected = new Map([
    [shellPid, generation.ownerPid],
    [binding.guardianPid, shellPid],
    [binding.electronPid, binding.guardianPid],
  ]);
  const readParents = () =>
    readE2eWindowsGuardianParents(binding.guardianExecutable, [...expected.keys()], options);
  let parents = await readParents();
  const closing = childProcessHasExited(generation.child);
  if (
    [...parents].some(([pid, parent]) => expected.get(pid) !== parent) ||
    (!closing && parents.size !== expected.size)
  ) {
    throw new Error('Electron E2E Windows fixture process chain changed during observation.');
  }

  if (!options.identityOnly) {
    const matches = await currentWindowsOwnedElectronPids(
      binding.electronMain,
      undefined,
      options.timeoutMs ?? 5_000,
      () => (childProcessHasExited(generation.child) ? binding.electronPid : undefined)
    );
    if (
      matches.length === 0 &&
      parents.has(binding.electronPid) &&
      childProcessHasExited(generation.child)
    ) {
      const settledParents = await readParents();
      if ([...settledParents].every(([pid, parent]) => parents.get(pid) === parent))
        parents = settledParents;
    }
    if (
      matches.some((pid) => pid !== binding.electronPid) ||
      matches.length !== Number(parents.has(binding.electronPid))
    ) {
      throw new Error(
        'Electron E2E Windows fixture main process differs from the retained chain. ' +
          JSON.stringify({
            retainedElectronPresent: parents.has(binding.electronPid),
            matchingElectronCount: matches.length,
            retainedElectronMatches: matches.includes(binding.electronPid),
            shellExited: childProcessHasExited(generation.child),
          })
      );
    }
  }

  binding.absent = childProcessHasExited(generation.child) && parents.size === 0;
  generation.samples += 1;
  generation.lastSampleAt = Date.now();
  generation.lastSampleIdentityOnly = options.identityOnly === true;
  generation.state = 'observing';
  generation.failure.releaseObserved = false;
}

export function sampleE2eElectronGeneration(
  generation: E2eElectronGeneration,
  options: GenerationInspectionOptions = {}
): Promise<void> {
  if (generation.pending) {
    if (!options.identityOnly && generation.pendingIdentityOnly)
      return generation.pending.then(() => sampleE2eElectronGeneration(generation, options));
    return generation.pending;
  }
  if (generation.failure.primaryPresent) return Promise.reject(generation.failure.primary);
  const pending = Promise.resolve().then(async () => {
    try {
      if (generation.windows) {
        try {
          await observeWindowsElectronGeneration(generation, generation.windows, options);
        } catch (value) {
          if (
            !(value instanceof ProcessInspectionTimeoutError) ||
            win32.basename(value.command).toLowerCase() !== 'powershell.exe'
          ) {
            throw value;
          }
          console.warn(
            'Electron E2E Windows process query timed out and released. Checking the generation again.'
          );
          await observeWindowsElectronGeneration(generation, generation.windows, options);
        }
        return;
      }
      if (options.identityOnly && !generation.main)
        throw new Error('Electron E2E identity monitoring requires a complete generation binding.');
      let rows: E2eProcessCensusRow[];
      try {
        rows = await readE2eProcessCensus(options);
      } catch (error) {
        if (
          process.platform !== 'darwin' ||
          !options.identityOnly ||
          generation.recoveredIdentityTimeout ||
          !(error instanceof ProcessInspectionTimeoutError) ||
          error.command !== 'ps'
        )
          throw error;
        generation.recoveredIdentityTimeout = error;
        console.warn(
          'Repeating the released macOS identity query with full process details.',
          error.message
        );
        options = { ...options, identityOnly: false };
        rows = await readE2eProcessCensus(options);
      }
      const proofs: VerifiedExternalCrashpad[] = [];
      if (
        !options.identityOnly &&
        (process.platform === 'darwin' || process.platform === 'linux') &&
        generation.declaredProfile &&
        generation.child.spawnfile
      ) {
        const candidates = rows.filter(
          (row) =>
            !generation.known.has(row.pid) &&
            !generation.externalProfileParticipants.has(row.pid) &&
            row.command.includes(generation.declaredProfile!) &&
            /(?:^|\s)--database=/u.test(row.command)
        );
        for (const row of candidates.slice(0, 8)) {
          try {
            const mapped = await inspectProcesses(
              'lsof',
              [
                '-nP',
                '-l',
                ...(process.platform === 'darwin' ? ['-O'] : []),
                '-a',
                '-p',
                String(row.pid),
                '-d',
                'txt',
                '-F',
                'pufDitn',
              ],
              options
            );
            proofs.push(verifyE2eExternalCrashpad(generation, row, mapped));
          } catch (value) {
            if (generation.failure.secondary.length < 8)
              generation.failure.secondary.push({
                stage: 'external profile mapped verification',
                value,
              });
          }
        }
        if (proofs.length > 0) rows = await readE2eProcessCensus(options);
      }
      observeE2eElectronGeneration(generation, rows, proofs, options.identityOnly === true);
    } catch (value) {
      if (!generation.failure.primaryPresent)
        holdE2eElectronGeneration(generation, 'generation census', value);
      throw value;
    }
  });
  generation.pending = pending;
  generation.pendingIdentityOnly = options.identityOnly === true;
  const clear = () => {
    if (generation.pending === pending) {
      generation.pending = undefined;
      generation.pendingIdentityOnly = undefined;
    }
  };
  void pending.then(clear, clear);
  return pending;
}

export function assertE2eElectronGenerationReleased(generation: E2eElectronGeneration): void {
  if (generation.failure.primaryPresent) throw generation.failure.primary;
  try {
    if (
      (generation.windows ? !generation.windows.absent : !generation.main) ||
      generation.samples < 2 ||
      generation.pending ||
      generation.lastSampleIdentityOnly ||
      generation.current.length > 0 ||
      generation.currentExternalProfileParticipants.length > 0 ||
      !childProcessHasExited(generation.child) ||
      generation.stdio.length < 3 ||
      !generation.stdio.every((stream) => stream === null || stream?.closed === true)
    ) {
      throw new Error(
        'Electron E2E owned generation or retained stdio release remains unresolved.'
      );
    }
    generation.state = 'released';
    generation.failure.releaseObserved = true;
  } catch (value) {
    holdE2eElectronGeneration(generation, 'generation release', value);
    throw value;
  }
}

export async function waitForE2eElectronGenerationRelease(
  generation: E2eElectronGeneration,
  options: ProcessInspectionOptions & { releaseTimeoutMs?: number; pollMs?: number } = {}
): Promise<void> {
  const releaseTimeoutMs = options.releaseTimeoutMs ?? 5_000;
  const pollMs = options.pollMs ?? 100;
  if (
    !Number.isSafeInteger(releaseTimeoutMs) ||
    releaseTimeoutMs < 0 ||
    !Number.isSafeInteger(pollMs) ||
    pollMs <= 0
  ) {
    const value = new Error('Electron E2E generation release observation window is invalid.');
    holdE2eElectronGeneration(generation, 'generation release window', value);
    throw value;
  }
  const deadline = Date.now() + releaseTimeoutMs;
  for (;;) {
    await sampleE2eElectronGeneration(generation, options);
    if (
      (generation.windows === undefined || generation.windows.absent) &&
      generation.current.length === 0 &&
      generation.currentExternalProfileParticipants.length === 0
    ) {
      assertE2eElectronGenerationReleased(generation);
      return;
    }
    if (Date.now() >= deadline) {
      const value = new Error(
        'Electron E2E known family/group members survived the natural release window.'
      );
      holdE2eElectronGeneration(generation, 'surviving generation', value);
      throw value;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, pollMs));
  }
}

export async function signalObservedGenerationGroups(
  generation: E2eElectronGeneration,
  signal: 'SIGTERM' | 'SIGKILL'
): Promise<boolean> {
  if (generation.windows) return false;
  if (
    !(generation.child instanceof ChildProcess) ||
    !generation.main ||
    generation.ownerPid !== globalThis.process.pid ||
    generation.child.pid !== generation.main.pid ||
    generation.ownerGroup === undefined ||
    generation.groups.has(generation.ownerGroup)
  ) {
    throw new Error('Electron E2E owned generation has no safe stop binding.');
  }
  await sampleE2eElectronGeneration(generation);
  const groups = new Set(generation.current.map(({ pgid }) => pgid));
  for (const group of groups) {
    if (!generation.groups.has(group) || group === generation.ownerGroup)
      throw new Error('Electron E2E stop target is outside the retained generation.');
    try {
      globalThis.process.kill(-group, signal);
    } catch (value) {
      const code = (value as NodeJS.ErrnoException)?.code;
      if (code === 'ESRCH') continue;
      if (code !== 'EPERM') throw value;
      await sampleE2eElectronGeneration(generation);
      const members = generation.current.filter((identity) => identity.pgid === group);
      for (const member of members) {
        await sampleE2eElectronGeneration(generation);
        const current = generation.current.find((identity) => identity.pid === member.pid);
        if (!current) continue;
        if (
          current.pid <= 1 ||
          current.pid === generation.ownerPid ||
          current.pgid !== group ||
          current.startedAt !== member.startedAt ||
          generation.known.get(current.pid)?.startedAt !== current.startedAt
        )
          throw new Error('Electron E2E refused-group stop target changed its owned identity.');
        try {
          globalThis.process.kill(current.pid, signal);
        } catch (memberError) {
          if ((memberError as NodeJS.ErrnoException)?.code !== 'ESRCH') throw memberError;
        }
      }
    }
  }
  return true;
}

async function inspectWindowsProcesses(
  script: string,
  options?: ProcessInspectionOptions
): Promise<unknown> {
  const env = options?.env ?? process.env;
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT;
  if (!systemRoot || !win32.isAbsolute(systemRoot)) {
    throw new Error('Electron E2E Windows process inspection requires an absolute SystemRoot.');
  }
  const command = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const output = await inspectProcesses(
    command,
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    options
  );
  return JSON.parse(output);
}

export async function readE2eWindowsGuardianParents(
  guardianExecutable: string,
  pids: readonly number[],
  options?: ProcessInspectionOptions
): Promise<Map<number, number>> {
  if (
    process.platform !== 'win32' ||
    pids.length < 1 ||
    pids.length > 3 ||
    new Set(pids).size !== pids.length ||
    pids.some((pid) => !Number.isSafeInteger(pid) || pid < 1 || pid > 0xffffffff)
  ) {
    throw new Error('Electron E2E Windows chain inspection requires valid native PIDs.');
  }
  if (!win32.isAbsolute(guardianExecutable)) {
    throw new Error('Electron E2E Windows chain inspection requires the absolute guardian path.');
  }
  const output = await inspectProcesses(
    guardianExecutable,
    ['--snapshot-parents', ...pids.map(String)],
    options
  );
  const rows: unknown = JSON.parse(output);
  if (!Array.isArray(rows))
    throw new Error('Electron E2E Windows chain inspection did not return a list.');
  const parents = new Map<number, number>();
  for (const row of rows) {
    const pid: unknown = row?.ProcessId;
    const parent: unknown = row?.ParentProcessId;
    if (
      typeof pid !== 'number' ||
      !pids.includes(pid) ||
      parents.has(pid) ||
      typeof parent !== 'number' ||
      !Number.isSafeInteger(parent) ||
      parent < 0 ||
      parent > 0xffffffff
    ) {
      throw new Error('Electron E2E Windows chain inspection returned an invalid parent identity.');
    }
    parents.set(pid, parent);
  }
  return parents;
}

export async function readE2eWindowsParentPid(pid: number): Promise<number | null> {
  if (process.platform !== 'win32' || !Number.isSafeInteger(pid) || pid < 1 || pid > 0xffffffff) {
    throw new Error('Electron E2E Windows parent inspection requires a valid native PID.');
  }
  const parents = await inspectWindowsProcesses(
    [
      "$ErrorActionPreference = 'Stop'",
      `$parents = @(Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = ${pid}' | ForEach-Object { $_.ParentProcessId })`,
      'ConvertTo-Json -InputObject $parents -Compress',
    ].join('\n')
  );
  if (!Array.isArray(parents) || parents.length > 1) {
    throw new Error('Electron E2E Windows parent inspection returned an invalid parent PID list.');
  }
  if (parents.length === 0) return null;
  const parent: unknown = parents[0];
  if (
    typeof parent !== 'number' ||
    !Number.isSafeInteger(parent) ||
    parent < 0 ||
    parent > 0xffffffff
  ) {
    throw new Error('Electron E2E Windows parent inspection returned an invalid parent PID.');
  }
  return parent;
}

export async function readE2eTcpListenerPids(
  port: string,
  options?: ProcessInspectionOptions
): Promise<number[]> {
  if (process.platform === 'win32') {
    const portNumber = Number(port);
    if (!/^\d{1,5}$/u.test(port) || portNumber < 1 || portNumber > 65535) {
      throw new Error('Electron E2E Windows listener port is invalid.');
    }
    const script = [
      "$ErrorActionPreference = 'Stop'",
      '$owners = @(Get-NetTCPConnection | Where-Object {',
      `  $_.State -eq 'Listen' -and $_.LocalPort -eq ${portNumber}`,
      '} | ForEach-Object { $_.OwningProcess })',
      'ConvertTo-Json -InputObject $owners -Compress',
    ].join('\n');
    const owners = await inspectWindowsProcesses(script, options);
    if (!Array.isArray(owners)) {
      throw new Error('Electron E2E Windows listener inspection did not return a PID list.');
    }
    const pids = new Set<number>();
    for (const pid of owners) {
      if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 1 || pid > 0xffffffff) {
        throw new Error(
          'Electron E2E Windows listener inspection returned an invalid listener PID.'
        );
      }
      pids.add(pid);
    }
    return [...pids];
  }
  const output = await inspectProcesses(
    'lsof',
    [
      '-nP',
      '-l',
      ...(process.platform === 'darwin' ? ['-O'] : []),
      `-iTCP:${port}`,
      '-sTCP:LISTEN',
      '-t',
    ],
    options
  );
  return [...new Set(output.split(/\s+/).filter(Boolean).map(Number))].filter(
    (pid) => Number.isInteger(pid) && pid > 0
  );
}

export async function readE2eWindowsSidecarPids(port: string): Promise<number[]> {
  const listeners = await readE2eTcpListenerPids(port);
  const rows = await inspectWindowsProcesses(
    [
      "$ErrorActionPreference = 'Stop'",
      `$rows = @(Get-CimInstance -ClassName Win32_Process -Filter "Name LIKE 'python%.exe' OR Name = 'uvicorn.exe'" | Select-Object ProcessId, CommandLine)`,
      'ConvertTo-Json -InputObject $rows -Compress',
    ].join('\n')
  );
  if (!Array.isArray(rows))
    throw new Error('Electron E2E Windows sidecar inspection did not return a list.');
  const pids = new Set(listeners);
  for (const row of rows) {
    const pid: unknown = row?.ProcessId;
    const command: unknown = row?.CommandLine;
    if (
      typeof pid !== 'number' ||
      !Number.isSafeInteger(pid) ||
      pid < 1 ||
      pid > 0xffffffff ||
      typeof command !== 'string' ||
      !command.trim()
    ) {
      throw new Error('Electron E2E Windows sidecar inspection returned an incomplete identity.');
    }
    const args = [...command.matchAll(/"([^"]*)"|[^\s"]+/gu)].map((match) => match[1] ?? match[0]);
    const executable = win32.basename(args[0] ?? '').toLowerCase();
    const serverIndex =
      executable === 'uvicorn.exe' ? 1 : args[1] === '-m' && args[2] === 'uvicorn' ? 3 : -1;
    if (serverIndex < 0 || args[serverIndex] !== 'src.main:app') continue;
    const options = args.slice(serverIndex + 1);
    if (
      options.includes(`--port=${port}`) ||
      options.some((option, i) => option === '--port' && options[i + 1] === port)
    )
      pids.add(pid);
  }
  return [...pids];
}

export function e2eUvicornSidecarPids({
  processList,
  sidecarPort,
  currentPid = process.pid,
}: OwnedSidecarQuery): number[] {
  const found = new Set<number>();
  for (const line of processList.split('\n')) {
    const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const arguments_ = match[2].trim().split(/\s+/u);
    const executable = basename(arguments_[0] ?? '').toLowerCase();
    const serverIndex =
      executable === 'uvicorn'
        ? 1
        : /^python(?:\d+(?:\.\d+)*)?$/u.test(executable) &&
            arguments_[1] === '-m' &&
            arguments_[2] === 'uvicorn'
          ? 3
          : -1;
    if (serverIndex < 0 || arguments_[serverIndex] !== 'src.main:app') continue;
    const options = arguments_.slice(serverIndex + 1);
    const portIndex = options.indexOf('--port');
    const matchesPort =
      (portIndex >= 0 && options[portIndex + 1] === sidecarPort) ||
      options.includes(`--port=${sidecarPort}`);
    if (Number.isInteger(pid) && pid !== currentPid && matchesPort) found.add(pid);
  }
  return [...found];
}

async function currentWindowsOwnedElectronPids(
  electronMain: string,
  sidecarPort: string | undefined,
  timeoutMs: number,
  exitingElectronPid?: () => number | undefined
): Promise<number[]> {
  const argument = (value: string) => {
    const literal = value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    return new RegExp(`(?:^|\\s)(?:"${literal}"|${literal})(?=\\s|$)`, 'iu');
  };
  const expectedMain = argument(electronMain);
  const expectedPort =
    sidecarPort === undefined ? undefined : argument(`--e2e-owned-sidecar-port=${sidecarPort}`);
  const deadline = performance.now() + timeoutMs;
  const readCommands = async (filter: string, remainingMs: number) => {
    const rows = await inspectWindowsProcesses(
      [
        "$ErrorActionPreference = 'Stop'",
        `$rows = @(Get-CimInstance -ClassName Win32_Process -Filter ${filter} | Select-Object ProcessId, CommandLine)`,
        'ConvertTo-Json -InputObject $rows -Compress',
      ].join('\n'),
      { timeoutMs: remainingMs }
    );
    if (!Array.isArray(rows)) {
      throw new Error('Electron E2E Windows process inspection did not return a process list.');
    }
    const commands = new Map<number, string | null>();
    for (const row of rows) {
      const pid: unknown = row?.ProcessId;
      const command: unknown = row?.CommandLine;
      if (
        typeof pid !== 'number' ||
        !Number.isSafeInteger(pid) ||
        pid < 1 ||
        pid > 0xffffffff ||
        commands.has(pid) ||
        (command !== null && typeof command !== 'string')
      ) {
        throw new Error('Electron E2E inspection returned an incomplete Windows process identity.');
      }
      commands.set(pid, command?.trim() ? command : null);
    }
    return commands;
  };
  const commands = await readCommands(`"Name = 'electron.exe'"`, timeoutMs);
  const incompletePids = [...commands]
    .filter(([, command]) => command === null)
    .map(([pid]) => pid);
  if (incompletePids.length) {
    const remainingMs = Math.floor(deadline - performance.now());
    if (remainingMs <= 0) {
      throw new Error('Electron E2E inspection returned an incomplete Windows process identity.');
    }
    const filter = incompletePids.map((pid) => `ProcessId = ${pid}`).join(' OR ');
    let rechecked = await readCommands(`'${filter}'`, remainingMs);
    const exitingPid = exitingElectronPid?.();
    if (
      exitingPid !== undefined &&
      incompletePids.length === 1 &&
      incompletePids[0] === exitingPid &&
      rechecked.size === 1 &&
      rechecked.get(exitingPid) === null
    ) {
      const remainingMs = Math.floor(deadline - performance.now());
      if (remainingMs > 0) rechecked = await readCommands(`'${filter}'`, remainingMs);
    }
    for (const [pid, command] of rechecked) {
      if (!incompletePids.includes(pid) || command === null) {
        throw new Error('Electron E2E inspection returned an incomplete Windows process identity.');
      }
    }
    for (const pid of incompletePids) {
      const command = rechecked.get(pid);
      if (command) commands.set(pid, command);
      else commands.delete(pid);
    }
  }
  return [...commands]
    .filter(
      ([pid, command]) =>
        pid !== process.pid &&
        command !== null &&
        expectedMain.test(command) &&
        (!expectedPort || expectedPort.test(command))
    )
    .map(([pid]) => pid);
}

export async function currentOwnedElectronPids(
  electronMain: string,
  sidecarPort: string | undefined,
  launchProcess?: () => ChildProcessByStdio<null, Readable, null>,
  timeoutMs = 5_000
): Promise<number[]> {
  if (process.platform === 'win32' && !launchProcess) {
    return currentWindowsOwnedElectronPids(electronMain, sidecarPort, timeoutMs);
  }
  const child = launchProcess
    ? launchProcess()
    : spawn('ps', ['-axo', 'pid=,command='], { stdio: ['ignore', 'pipe', 'ignore'] });

  let stdout: Readable | undefined;
  let stdio: Array<{ closed?: boolean } | null | undefined> | undefined;
  let lines: ReturnType<typeof createInterface> | undefined;
  let reader: Promise<void> | undefined;
  let deadline: NodeJS.Timeout | undefined;
  let observation: NodeJS.Timeout | undefined;
  let childClosed = false;
  let closeCode: number | null | undefined;
  let released = false;
  let termAttempted = false;
  let hasPrimary = false;
  let primary: unknown;
  const secondary: Array<{ stage: string; value: unknown }> = [];
  const removals: Array<() => void> = [];
  const owned = new Set<number>();
  let resolveReleased!: () => void;
  const release = new Promise<void>((resolve) => {
    resolveReleased = resolve;
  });
  const remember = (stage: string, value: unknown): void => {
    if (!hasPrimary) {
      hasPrimary = true;
      primary = value;
    } else if (secondary.length < 8) {
      secondary.push({ stage, value });
    }
  };
  const fail = (stage: string, value: unknown): void => {
    remember(stage, value);
    if (!released && !termAttempted) {
      termAttempted = true;
      try {
        if (!child.kill('SIGTERM') && secondary.length < 8) {
          secondary.push({ stage: 'SIGTERM', value: 'not accepted' });
        }
      } catch (error) {
        remember('SIGTERM', error);
      }
    }

    try {
      stdout?.resume();
    } catch (error) {
      remember('stdout drain', error);
    }
  };
  const observeRelease = (): void => {
    if (released) return;
    try {
      const output = stdout;
      const streams = stdio;
      if (!output || !streams) return;
      const allClosed = streams.every((stream) => stream == null || stream.closed === true);
      const streamsReleased = streams.every(
        (stream) =>
          stream == null || stream.closed === true || (stream === output && output.readableEnded)
      );
      const exitCode = child.exitCode;
      const exited = exitCode != null || child.signalCode != null;
      if (streamsReleased && (childClosed || (exited && allClosed))) {
        if (closeCode === undefined) closeCode = exitCode;
        released = true;
        resolveReleased();
      }
    } catch (error) {
      fail('release observation', error);
    }
  };
  const onError = (error: unknown): void => fail('query error', error);
  const onClose = (code: number | null): void => {
    childClosed = true;
    closeCode = code;
    observeRelease();
  };
  try {
    stdout = child.stdout;
    stdio = [...child.stdio];
  } catch (error) {
    fail('stdio retention', error);
  }

  try {
    removals.push(() => child.removeListener('error', onError));
    child.on('error', onError);
    removals.push(() => child.removeListener('close', onClose));
    child.on('close', onClose);
  } catch (error) {
    fail('child listener setup', error);
  }
  try {
    if (stdout) {
      removals.push(() => stdout?.removeListener('error', onError));
      stdout.on('error', onError);
      removals.push(() => stdout?.removeListener('end', observeRelease));
      stdout.on('end', observeRelease);
      removals.push(() => stdout?.removeListener('close', observeRelease));
      stdout.on('close', observeRelease);
    }
  } catch (error) {
    fail('stream listener setup', error);
  }
  try {
    observation = setInterval(observeRelease, 25);
    deadline = setTimeout(() => {
      try {
        fail(
          'deadline',
          new Error(
            `Electron E2E inspection timed out after ${timeoutMs}ms: ps (query PID ${child.pid ?? 'unavailable'})`
          )
        );
      } catch (error) {
        fail('deadline diagnostic', error);
      }
    }, timeoutMs);
    if (stdout) {
      lines = createInterface({ input: stdout, crlfDelay: Infinity });
      const retainedLines = lines;
      removals.push(() => retainedLines.removeListener('error', onError));
      retainedLines.on('error', onError);
      reader = (async () => {
        try {
          for await (const line of retainedLines) {
            for (const pid of e2eOwnedElectronPids({
              processList: line,
              electronMain,
              sidecarPort,
            })) {
              owned.add(pid);
            }
          }
        } catch (error) {
          fail('line iteration', error);
        }
      })();
    }
  } catch (error) {
    fail('reader setup', error);
  }
  observeRelease();
  await release;

  try {
    lines?.close();
  } catch (error) {
    remember('reader close', error);
  }
  if (!hasPrimary && reader) await reader;
  for (const remove of removals) {
    try {
      remove();
    } catch (error) {
      remember('listener removal', error);
    }
  }
  try {
    if (deadline) clearTimeout(deadline);
  } catch (error) {
    remember('deadline removal', error);
  }
  try {
    if (observation) clearInterval(observation);
  } catch (error) {
    remember('observation removal', error);
  }
  if (secondary.length > 0) {
    try {
      console.error(
        'Electron E2E query secondary failure stages after release',
        secondary.map(({ stage }) => stage)
      );
    } catch {}
  }
  if (hasPrimary) throw primary;
  if (closeCode !== 0) throw new Error(`Process enumeration exited with code ${closeCode}`);
  return [...owned];
}

export async function assertE2eStartupAvailable(
  electronMain: string,
  runtime: { apiPort: string; externallyOwned: boolean }
): Promise<void> {
  let electronPids: number[];
  let sidecarPids: number[] = [];
  try {
    if (process.platform === 'win32') {
      electronPids = await currentWindowsOwnedElectronPids(electronMain, undefined, 5_000);
      if (electronPids.length === 0 && !runtime.externallyOwned) {
        sidecarPids = await readE2eWindowsSidecarPids(runtime.apiPort);
      }
    } else {
      const processList = await readE2eProcessList();
      electronPids = e2eOwnedElectronPids({ processList, electronMain });
      if (electronPids.length === 0 && !runtime.externallyOwned) {
        const listeners = await readE2eTcpListenerPids(runtime.apiPort);
        sidecarPids = [
          ...new Set([
            ...listeners,
            ...e2eUvicornSidecarPids({ processList, sidecarPort: runtime.apiPort }),
          ]),
        ];
      }
    }
  } catch (cause) {
    throw new Error(
      `Electron E2E startup refused: could not inspect processes for :${runtime.apiPort}. ` +
        'Resolve the inspection error before retrying.',
      { cause }
    );
  }

  const conflicts = electronPids.length > 0 ? electronPids : sidecarPids;
  if (conflicts.length === 0) return;
  const kind = electronPids.length > 0 ? 'Electron' : 'sidecar or TCP listener';
  const shown = conflicts.slice(0, 10).join(', ');
  const extra = conflicts.length > 10 ? ` (+${conflicts.length - 10} more)` : '';
  throw new Error(
    `Electron E2E startup refused: existing ${kind} PIDs for :${runtime.apiPort}: ` +
      `${shown}${extra}. Close the previous run through its owner, then retry. ` +
      'No conflicting processes were signalled.'
  );
}

export async function stopE2eOwnedElectronProcesses(
  electronMain: string,
  sidecarPort: string
): Promise<void> {
  const survivors = await currentOwnedElectronPids(electronMain, undefined);
  if (survivors.length === 0) return;
  throw new Error(
    `Electron E2E refused prior-process cleanup on :${sidecarPort}: ` +
      `${survivors.slice(0, 10).join(', ')}. Return to the run retaining those child handles.`
  );
}
