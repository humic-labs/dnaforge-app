import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

export interface ClipboardProcessReceipt {
  pid: number | null;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  reaped: boolean;
  stdioClosed: boolean[];
}

export interface ClipboardReceiptIdentity {
  snapshotId: string;
  receiptPath: string;
  ownerPid: number;
  nativePid: number;
  pasteboardName: string;
}

export interface ClipboardSnapshotResult extends ClipboardProcessReceipt {
  restored: boolean;
  preservedNewCopy: boolean;
  reason?: string;
  durableReceipt: boolean;
  receipt: ClipboardReceiptIdentity;
  owner: ClipboardProcessReceipt;
}

export interface ClipboardPreservation {
  (): Promise<void>;
  claimSyntheticText(text: string): Promise<void>;
  receipt?: ClipboardReceiptIdentity;
  result?: ClipboardSnapshotResult;
}

export interface NativeClipboardPreservation extends ClipboardPreservation {
  receipt: ClipboardReceiptIdentity;
}

interface SnapshotOptions {
  ownedTexts?: readonly string[];
  namedPasteboard?: string;
}

interface SnapshotDependencies {
  spawn?: (command: string, args: string[]) => ChildProcessWithoutNullStreams;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isSignal(value: unknown): value is NodeJS.Signals {
  return typeof value === 'string' && Object.hasOwn(constants.signals, value);
}

function parseProcessReceipt(value: unknown): ClipboardProcessReceipt {
  if (
    !isRecord(value) ||
    !(value.pid === null || Number.isInteger(value.pid)) ||
    !(value.exitCode === null || Number.isInteger(value.exitCode)) ||
    !(value.signal === null || isSignal(value.signal)) ||
    typeof value.reaped !== 'boolean' ||
    !Array.isArray(value.stdioClosed) ||
    value.stdioClosed.length !== 3 ||
    value.stdioClosed.some((closed) => typeof closed !== 'boolean')
  )
    throw new Error('Invalid native clipboard process receipt.');
  return {
    pid: value.pid as number | null,
    exitCode: value.exitCode as number | null,
    signal: value.signal,
    reaped: value.reaped,
    stdioClosed: value.stdioClosed,
  };
}

function readDurableReceipt(identity: ClipboardReceiptIdentity) {
  const value: unknown = JSON.parse(readFileSync(identity.receiptPath, 'utf8'));
  if (
    !isRecord(value) ||
    value.schema !== 'dnaforge.clipboard-custody.v1' ||
    value.snapshotId !== identity.snapshotId ||
    value.ownerPid !== identity.ownerPid ||
    value.pasteboardName !== identity.pasteboardName ||
    value.expectedPasteboardName !== identity.pasteboardName ||
    value.generalPasteboardAccessed !==
      (identity.pasteboardName === 'Apple CFPasteboard general') ||
    value.nativeReady !== true ||
    value.protocolFailure !== false
  )
    throw new Error('Native clipboard durable receipt identity or outcome is invalid.');
  const native = parseProcessReceipt(value.nativeProcess);
  if (native.pid !== identity.nativePid)
    throw new Error('Native clipboard process identity changed.');
  if (value.outcome === null)
    return {
      native,
      outcome: { restored: false, preservedNewCopy: false, reason: 'missing-native-result' },
    };
  if (
    !isRecord(value.outcome) ||
    typeof value.outcome.restored !== 'boolean' ||
    typeof value.outcome.preservedNewCopy !== 'boolean'
  )
    throw new Error('Native clipboard durable outcome is invalid.');
  return {
    native,
    outcome: {
      restored: value.outcome.restored,
      preservedNewCopy: value.outcome.preservedNewCopy,
      ...(typeof value.outcome.reason === 'string' ? { reason: value.outcome.reason } : {}),
    },
  };
}

export async function preserveTerminalClipboard(
  options: SnapshotOptions = {},
  dependencies: SnapshotDependencies = {}
): Promise<NativeClipboardPreservation> {
  const allowed = options.ownedTexts === undefined ? null : new Set(options.ownedTexts);
  if (allowed && (allowed.size === 0 || [...allowed].some((value) => typeof value !== 'string')))
    throw new Error('Exact clipboard ownership requires synthetic text values.');
  if (
    options.namedPasteboard !== undefined &&
    (!allowed || !/^dnaforge-e2e-clipboard-[0-9a-f-]{36}$/.test(options.namedPasteboard))
  )
    throw new Error(
      'Named clipboard custody requires a unique synthetic pasteboard and fixed text.'
    );
  const snapshotId = randomUUID();
  const pasteboardName = options.namedPasteboard ?? 'Apple CFPasteboard general';
  const receiptPath = join(
    realpathSync(mkdtempSync(join(tmpdir(), 'dnaforge-clipboard-custody-'))),
    'receipt.json'
  );
  const nativeArgs = [join(__dirname, 'terminal-clipboard-snapshot.swift')];
  if (allowed) nativeArgs.push('--owned-texts=' + JSON.stringify([...allowed]));
  if (options.namedPasteboard) nativeArgs.push('--pasteboard-name=' + options.namedPasteboard);
  const args = [
    join(__dirname, 'terminal-clipboard-custody-owner.mjs'),
    JSON.stringify({
      snapshotId,
      receiptPath,
      nativeArgs,
      pasteboardName,
    }),
  ];
  const start: NonNullable<SnapshotDependencies['spawn']> =
    dependencies.spawn ??
    ((command, argv) => spawn(command, argv, { detached: true, stdio: ['pipe', 'pipe', 'pipe'] }));
  const child = start(process.execPath, args);
  let diagnostics = '';
  let spawnFailure: Error | undefined;
  let reaped = false;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text: string) => {
    diagnostics += text;
  });
  child.stdin.on('error', (error) => {
    spawnFailure ??= error;
  });
  const exited = new Promise<void>((resolve) => {
    child.once('error', (error) => {
      spawnFailure ??= error;
    });
    child.once('close', () => {
      reaped = true;
      resolve();
    });
  });
  const lines = createInterface({ input: child.stdout });
  const iterator = lines[Symbol.asyncIterator]();
  const processReceipt = (): ClipboardProcessReceipt => ({
    pid: child.pid ?? null,
    exitCode: child.exitCode,
    signal: child.signalCode,
    reaped,
    stdioClosed: [child.stdin.closed, child.stdout.closed, child.stderr.closed],
  });
  const readState = async (): Promise<Record<string, unknown>> => {
    const line = await iterator.next();
    try {
      const value: unknown = line.done ? null : JSON.parse(line.value);
      if (isRecord(value)) return value;
    } catch {
      throw new Error('Native clipboard snapshot returned invalid metadata.');
    }
    throw new Error('Native clipboard snapshot returned invalid metadata.');
  };
  let receipt: ClipboardReceiptIdentity;
  try {
    const ready = await readState();
    if (
      ready.ready !== true ||
      ready.ownerPid !== child.pid ||
      ready.snapshotId !== snapshotId ||
      ready.receiptPath !== receiptPath ||
      typeof ready.nativePid !== 'number' ||
      ready.pasteboardName !== pasteboardName ||
      ready.generalPasteboardAccessed !== (pasteboardName === 'Apple CFPasteboard general') ||
      ready.nativeProcessGroupId !== child.pid ||
      child.pid === undefined
    )
      throw new Error('Native clipboard snapshot refused before mutation.');
    receipt = {
      snapshotId,
      receiptPath,
      ownerPid: child.pid,
      nativePid: ready.nativePid,
      pasteboardName,
    };
  } catch (primary) {
    child.stdin.end();
    await exited;
    lines.close();
    const error =
      primary instanceof Error ? primary : new Error('Native clipboard startup failed.');
    Object.assign(error, {
      clipboardProcess: processReceipt(),
      clipboardReceipt: { snapshotId, receiptPath },
    });
    throw error;
  }
  let activeClaim: Promise<void> | null = null;
  let finishing: Promise<void> | null = null;
  const restore = (() => {
    finishing ??= (async () => {
      if (activeClaim) await activeClaim.catch(() => {});
      let state: Record<string, unknown> | undefined;
      let primary: unknown;
      let primaryPresent = false;
      try {
        child.stdin.end(JSON.stringify({ operation: 'restore' }) + '\n');
        state = await readState();
      } catch (error) {
        primaryPresent = true;
        primary = error;
      } finally {
        await exited;
        lines.close();
      }
      let native: ClipboardProcessReceipt = {
        pid: receipt.nativePid,
        exitCode: null,
        signal: null,
        reaped: false,
        stdioClosed: [false, false, false],
      };
      let outcome: { restored: boolean; preservedNewCopy: boolean; reason?: string } = {
        restored: false,
        preservedNewCopy: false,
      };
      let durableReceipt = false;
      try {
        const durable = readDurableReceipt(receipt);
        native = durable.native;
        outcome = { ...durable.outcome, reason: durable.outcome.reason };
        durableReceipt =
          state?.receiptWritten === true &&
          state.snapshotId === snapshotId &&
          state.receiptPath === receiptPath;
      } catch (error) {
        if (!primaryPresent) {
          primaryPresent = true;
          primary = error;
        }
      }
      restore.result = { ...outcome, ...native, durableReceipt, receipt, owner: processReceipt() };
      const acceptedForeignCopy =
        restore.result.preservedNewCopy && (!allowed || restore.result.reason === 'newer-copy');
      if (
        primaryPresent ||
        spawnFailure ||
        !durableReceipt ||
        child.exitCode !== 0 ||
        native.exitCode !== 0 ||
        !native.reaped ||
        !native.stdioClosed.every(Boolean) ||
        (!restore.result.restored && !acceptedForeignCopy) ||
        !restore.result.owner.stdioClosed.every(Boolean)
      ) {
        const error =
          primary instanceof Error
            ? primary
            : new Error('Native clipboard custody was not qualified. ' + diagnostics);
        Object.assign(error, { clipboardProcess: restore.result });
        throw error;
      }
    })();
    return finishing;
  }) as NativeClipboardPreservation;
  restore.receipt = receipt;
  restore.claimSyntheticText = (text) => {
    if (!allowed?.has(text))
      return Promise.reject(new Error('Clipboard claim is outside the fixed synthetic payloads.'));
    if (finishing || activeClaim)
      return Promise.reject(new Error('Clipboard protocol already has an active operation.'));
    const claim = (async () => {
      child.stdin.write(JSON.stringify({ operation: 'claim', text }) + '\n');
      if ((await readState()).claimed !== true)
        throw new Error('Native clipboard synthetic claim refused.');
    })();
    activeClaim = claim;
    void claim.then(
      () => {
        activeClaim = null;
      },
      () => {
        activeClaim = null;
      }
    );
    return claim;
  };
  return restore;
}
