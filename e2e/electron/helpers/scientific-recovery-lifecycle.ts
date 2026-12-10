import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';

const FORMAT = 'dnaforge.e2e3243-recovery-test-attempt';
const MARKER = '.dnaforge-disposable-scenario.json';
const ANNOTATION = 'e2e3243-recovery-attempt';
type RootKind = 'workspace' | 'profile';
type Status = 'running' | 'passed' | 'failed' | 'interrupted';
interface OwnedRoot {
  kind: RootKind;
  path: string;
  dev: number;
  ino: number;
  marker?: string;
}
interface OwnedFile {
  path: string;
  dev: number;
  ino: number;
  sha256: string;
}
interface DirectoryIdentity {
  dev: number;
  ino: number;
}
function directoryIdentity(path: string): DirectoryIdentity {
  const { dev, ino } = lstatSync(path);
  return { dev, ino };
}
interface Receipt {
  format: typeof FORMAT;
  version: 1;
  id: string;
  ownerPid: number;
  writerPids: number[];
  writerPort?: string;
  roots: OwnedRoot[];
  runtimeFiles: OwnedFile[];
  protectedRoots: string[];
  diagnostics: string;
  evidenceRoot: string;
  diagnosticsIdentity: DirectoryIdentity;
  evidenceIdentity: DirectoryIdentity;
  pin?: string;
  status: Status;
  cleanup: 'pending' | 'removed' | 'pinned' | 'refused';
  cleanupError?: string;
  trace: 'pending-reporter' | 'preserved' | 'unavailable';
  traces: { path: string; sha256: string }[];
}
export interface ScientificRecoveryLifecycleOptions {
  ledgerRoot?: string;
  captureRoot?: string;
  sourceCapture?: string;
  pin?: string;
  writerPort?: string;
  legacyMain?: string;

  parents?: Record<RootKind, string>;
}
const physical = (path: string) =>
  existsSync(path) ? realpathSync(path) : join(physical(dirname(path)), basename(path));
const contains = (root: string, path: string) => {
  const suffix = relative(root, path);
  return (
    suffix === '' || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`))
  );
};
function flush(path: string): void {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function atomicJson(path: string, value: unknown, firstOnly = false): void {
  const staging = `${path}.${randomUUID()}.pending`;
  writeFileSync(staging, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
  try {
    flush(staging);
    if (firstOnly) {
      try {
        linkSync(staging, path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    } else renameSync(staging, path);
    flush(dirname(path));
  } finally {
    if (existsSync(staging)) unlinkSync(staging);
  }
}
function options(input: ScientificRecoveryLifecycleOptions) {
  const ledgerRoot = physical(
    resolve(input.ledgerRoot ?? join(homedir(), '.waypoint-test', 'e2e3243-recovery-attempts'))
  );
  const captureRoot = input.captureRoot ? physical(resolve(input.captureRoot)) : undefined;
  if (input.sourceCapture) {
    const source = physical(resolve(input.sourceCapture));
    if (
      [ledgerRoot, ...(captureRoot ? [captureRoot] : [])].some(
        (destination) => contains(source, destination) || contains(destination, source)
      )
    )
      throw new Error('Recovery test diagnostics cannot overlap the protected source capture.');
  }
  if (input.writerPort && !/^\d{4,5}$/u.test(input.writerPort))
    throw new Error('Recovery test writer port is invalid.');
  const parents = input.parents ?? {
    workspace: join(homedir(), '.waypoint-test'),
    profile: join(realpathSync(tmpdir()), 'dnaforge-electron-test-profiles'),
  };
  return {
    ...input,
    ledgerRoot,
    captureRoot,
    legacyEnvPath: input.legacyMain
      ? join(dirname(physical(resolve(input.legacyMain))), '.env.local')
      : undefined,
    parents: {
      workspace: physical(resolve(parents.workspace)),
      profile: physical(resolve(parents.profile)),
    },
  };
}
function readReceipt(path: string, sourceCapture?: string): Receipt {
  if (realpathSync(path) !== resolve(path) || !lstatSync(path).isFile())
    throw new Error('Recovery test ownership receipt is an alias.');
  const receipt = JSON.parse(readFileSync(path, 'utf8')) as Receipt;
  if (
    receipt.format !== FORMAT ||
    receipt.version !== 1 ||
    !/^[0-9a-f-]{36}$/u.test(receipt.id) ||
    basename(dirname(path)) !== receipt.id ||
    !Number.isSafeInteger(receipt.ownerPid) ||
    receipt.ownerPid < 1 ||
    !Array.isArray(receipt.roots) ||
    !Array.isArray(receipt.runtimeFiles) ||
    !Array.isArray(receipt.writerPids) ||
    !Array.isArray(receipt.protectedRoots)
  )
    throw new Error('Recovery test ownership receipt is invalid.');
  const ledger = dirname(dirname(path));
  const expected =
    receipt.evidenceRoot === ledger
      ? join(ledger, receipt.id, 'diagnostics')
      : join(receipt.evidenceRoot, `attempt-${receipt.id}`, 'diagnostics');
  const protectedRoots = [
    ...receipt.protectedRoots,
    ...receipt.roots.map((root) => root.path),
    ...(sourceCapture ? [physical(resolve(sourceCapture))] : []),
    join(homedir(), 'Library', 'Application Support'),
  ];
  if (
    basename(path) !== 'ownership.json' ||
    receipt.diagnostics !== expected ||
    !isAbsolute(receipt.evidenceRoot) ||
    protectedRoots.some(
      (root) => contains(receipt.evidenceRoot, root) || contains(root, receipt.evidenceRoot)
    )
  )
    throw new Error('Recovery test diagnostic receipt points at a protected or foreign directory.');
  for (const [directory, identity] of [
    [receipt.diagnostics, receipt.diagnosticsIdentity],
    [receipt.evidenceRoot, receipt.evidenceIdentity],
  ] as const) {
    const stat = lstatSync(directory);
    if (
      !identity ||
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      realpathSync(directory) !== directory ||
      stat.dev !== identity.dev ||
      stat.ino !== identity.ino
    )
      throw new Error('Recovery test diagnostic directory identity changed.');
  }
  return receipt;
}
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}
function validateRoot(root: OwnedRoot, receipt: Receipt, config: ReturnType<typeof options>): void {
  if (
    !['workspace', 'profile'].includes(root.kind) ||
    !isAbsolute(root.path) ||
    dirname(root.path) !== config.parents[root.kind] ||
    !(
      root.kind === 'workspace' ? /^waypoint-e2e-scientific-recovery-/u : /^electron-userdata-/u
    ).test(basename(root.path)) ||
    [
      ...receipt.protectedRoots,
      receipt.diagnostics,
      receipt.evidenceRoot,
      config.ledgerRoot,
      ...(config.sourceCapture ? [physical(resolve(config.sourceCapture))] : []),
      join(homedir(), 'Library', 'Application Support'),
    ].some(
      (protectedRoot) => contains(root.path, protectedRoot) || contains(protectedRoot, root.path)
    )
  )
    throw new Error(`Recovery cleanup refuses a source, default, or unknown root: ${root.path}`);
  const stat = lstatSync(root.path, { throwIfNoEntry: false });
  if (!stat) return;
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    realpathSync(root.path) !== root.path ||
    stat.dev !== root.dev ||
    stat.ino !== root.ino
  )
    throw new Error(`Recovery cleanup root identity changed or became an alias: ${root.path}`);
  if (root.kind === 'profile') {
    const marker = join(root.path, MARKER);
    if (
      !existsSync(marker) ||
      lstatSync(marker).isSymbolicLink() ||
      readFileSync(marker, 'utf8') !== root.marker
    )
      throw new Error(`Recovery cleanup refuses an unowned profile: ${root.path}`);
  }
}
function removeOwnedRoots(
  receipt: Receipt,
  config: ReturnType<typeof options>,
  current = false
): void {
  if (receipt.pin) {
    receipt.cleanup = 'pinned';
    return;
  }
  if ((!current || receipt.ownerPid !== process.pid) && alive(receipt.ownerPid))
    throw new Error(`Recovery cleanup refuses live attempt owner ${receipt.ownerPid}`);
  for (const pid of receipt.writerPids) {
    if (alive(pid)) throw new Error(`Recovery cleanup refuses live writer ${pid}`);
  }
  for (const root of receipt.roots) validateRoot(root, receipt, config);
  for (const file of receipt.runtimeFiles) validateFile(file, config);
  const processes = execFileSync('ps', ['-ax', '-o', 'pid=,command='], {
    encoding: 'utf8',
    timeout: 5_000,
  });
  for (const line of processes.split('\n')) {
    const pid = Number(/^\s*(\d+)/u.exec(line)?.[1]);
    if (pid === process.pid) continue;
    if (
      [...receipt.roots, ...receipt.runtimeFiles].some((root) => line.includes(root.path)) ||
      (receipt.writerPort &&
        /(?:uvicorn|electron)/iu.test(line) &&
        new RegExp(
          `(?:--port(?:=|\\s+)|--e2e-owned-sidecar-port=)${receipt.writerPort}(?:\\s|$)`,
          'u'
        ).test(line))
    )
      throw new Error(`Recovery cleanup refuses an observed writer ${pid}`);
  }
  const handlePaths = receipt.roots.filter((root) => existsSync(root.path));
  const handleFiles = receipt.runtimeFiles.filter((file) => existsSync(file.path));
  if (handlePaths.length || handleFiles.length) {
    const handles = spawnSync(
      'lsof',
      [
        '-n',
        '-P',
        '-Fpn',
        ...handlePaths.flatMap((root) => ['+D', root.path]),
        ...handleFiles.map((file) => file.path),
      ],
      {
        encoding: 'utf8',
        timeout: 5_000,
      }
    );
    if (
      handles.error ||
      handles.signal ||
      (handles.status !== 0 && handles.status !== 1) ||
      handles.stderr.trim()
    )
      throw new Error('Recovery cleanup could not qualify open handles for the owned paths.');
    if (handles.stdout.trim())
      throw new Error('Recovery cleanup refuses live open-file/CWD handles in the owned paths.');
  }

  for (const file of receipt.runtimeFiles) {
    validateFile(file, config);
    rmSync(file.path, { force: true });
  }
  for (const root of receipt.roots) {
    validateRoot(root, receipt, config);
    rmSync(root.path, { recursive: true, force: true });
  }
  receipt.cleanup = 'removed';
}
function validateFile(file: OwnedFile, config: ReturnType<typeof options>): void {
  if (file.path !== config.legacyEnvPath)
    throw new Error('Recovery cleanup refuses an unknown runtime file.');
  const stat = lstatSync(file.path, { throwIfNoEntry: false });
  if (!stat) return;
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    realpathSync(file.path) !== file.path ||
    stat.dev !== file.dev ||
    stat.ino !== file.ino ||
    createHash('sha256').update(readFileSync(file.path)).digest('hex') !== file.sha256
  )
    throw new Error('Prior-app test environment file changed; preserve it for inspection.');
}

export function reconcileScientificRecoveryAttempts(
  input: ScientificRecoveryLifecycleOptions = {}
): string[] {
  const config = options(input),
    refused: string[] = [];
  if (!existsSync(config.ledgerRoot)) return refused;
  for (const entry of readdirSync(config.ledgerRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !/^[0-9a-f-]{36}$/u.test(entry.name))
      continue;
    const path = join(config.ledgerRoot, entry.name, 'ownership.json');
    if (!existsSync(path)) continue;
    let receipt: Receipt;
    try {
      receipt = readReceipt(path, config.sourceCapture);
    } catch (error) {
      refused.push(`${entry.name}: ${error}`);
      continue;
    }
    if (receipt.cleanup === 'removed' || receipt.pin) continue;
    if (alive(receipt.ownerPid)) {
      refused.push(`${receipt.id}: live owner`);
      continue;
    }
    if (receipt.status === 'running') {
      receipt.status = 'interrupted';
      receipt.trace = 'unavailable';
    }
    try {
      removeOwnedRoots(receipt, config);
      delete receipt.cleanupError;
    } catch (error) {
      receipt.cleanup = 'refused';
      receipt.cleanupError = String(error);
      refused.push(`${receipt.id}: ${error}`);
    }
    atomicJson(path, receipt);
    atomicJson(join(receipt.diagnostics, 'lifecycle.json'), receipt);
    if (receipt.status === 'interrupted') {
      atomicJson(join(receipt.diagnostics, 'result.json'), {
        status: 'interrupted',
        trace: receipt.trace,
        errors: [
          'Worker exited before completing fixture teardown; no completed trace is claimed.',
        ],
      });
      atomicJson(
        join(receipt.evidenceRoot, 'first-failure.json'),
        {
          receipt: path,
          diagnostics: receipt.diagnostics,
          trace: receipt.trace,
        },
        true
      );
    }
  }
  return refused;
}

export class ScientificRecoveryAttempt {
  readonly receiptPath: string;
  readonly diagnosticsPath: string;
  readonly annotation: { type: string; description: string };
  private readonly config: ReturnType<typeof options>;
  private readonly receipt: Receipt;
  constructor(input: ScientificRecoveryLifecycleOptions = {}) {
    this.config = options(input);
    if (input.pin && (!input.pin.trim() || ['1', 'true'].includes(input.pin.trim())))
      throw new Error('Name the required rollback fixture in DNAFORGE_SCIENTIFIC_RECOVERY_PIN.');
    mkdirSync(this.config.ledgerRoot, { recursive: true });
    const refused = reconcileScientificRecoveryAttempts(input);
    const id = randomUUID(),
      directory = join(this.config.ledgerRoot, id);
    mkdirSync(directory, { mode: 0o700 });
    const evidenceRoot = this.config.captureRoot ?? this.config.ledgerRoot;
    mkdirSync(evidenceRoot, { recursive: true });
    this.diagnosticsPath = join(
      this.config.captureRoot ? join(evidenceRoot, `attempt-${id}`) : directory,
      'diagnostics'
    );
    mkdirSync(this.diagnosticsPath, { recursive: true, mode: 0o700 });
    this.receiptPath = join(directory, 'ownership.json');
    this.annotation = { type: ANNOTATION, description: this.receiptPath };
    this.receipt = {
      format: FORMAT,
      version: 1,
      id,
      ownerPid: process.pid,
      writerPids: [],
      ...(input.writerPort ? { writerPort: input.writerPort } : {}),
      roots: [],
      runtimeFiles: [],
      protectedRoots: input.sourceCapture ? [physical(resolve(input.sourceCapture))] : [],
      diagnostics: this.diagnosticsPath,
      evidenceRoot,
      diagnosticsIdentity: directoryIdentity(this.diagnosticsPath),
      evidenceIdentity: directoryIdentity(evidenceRoot),
      ...(input.pin ? { pin: input.pin.trim() } : {}),
      status: 'running',
      cleanup: 'pending',
      trace: input.captureRoot ? 'pending-reporter' : 'unavailable',
      traces: [],
    };
    this.save();
    atomicJson(join(evidenceRoot, 'latest-attempt.json'), {
      receipt: this.receiptPath,
      diagnostics: this.diagnosticsPath,
    });
    if (refused.length) this.writeDiagnostic('stale-cleanup-refusals.json', refused);
  }
  private save(): void {
    if (existsSync(this.receiptPath)) readReceipt(this.receiptPath, this.config.sourceCapture);
    atomicJson(this.receiptPath, this.receipt);
  }
  registerRoot(kind: RootKind, path: string): void {
    if (physical(dirname(resolve(path))) !== this.config.parents[kind])
      throw new Error('Cannot register a source, default, or unknown recovery test root.');
    const canonical = realpathSync(path),
      stat = lstatSync(path);
    if (lstatSync(path).isSymbolicLink())
      throw new Error('Cannot register an aliased recovery test root.');
    const root: OwnedRoot = { kind, path: canonical, dev: stat.dev, ino: stat.ino };
    if (kind === 'profile') {
      root.marker = readFileSync(join(canonical, MARKER), 'utf8');
      const marker = JSON.parse(root.marker) as { purpose?: string; canonicalPath?: string };
      if (marker.purpose !== 'disposable-scenario' || marker.canonicalPath !== canonical)
        throw new Error('Cannot register an unknown application profile.');
    }
    validateRoot(root, this.receipt, this.config);
    if (!this.receipt.roots.some((entry) => entry.path === canonical))
      this.receipt.roots.push(root);
    this.save();
  }
  registerWriter(pid: number | undefined): void {
    if (!pid || !Number.isSafeInteger(pid))
      throw new Error('Recovery writer has no process identity.');
    if (!this.receipt.writerPids.includes(pid)) this.receipt.writerPids.push(pid);
    this.save();
  }
  registerTemporaryFile(path: string): void {
    const stat = lstatSync(path),
      file = {
        path: realpathSync(path),
        dev: stat.dev,
        ino: stat.ino,
        sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
      };
    validateFile(file, this.config);
    this.receipt.runtimeFiles.push(file);
    this.save();
  }
  removeTemporaryFile(path: string): void {
    const file = this.receipt.runtimeFiles.find((entry) => entry.path === path);
    if (!file) throw new Error('Recovery cleanup has no ownership of this runtime file.');
    validateFile(file, this.config);
    rmSync(file.path, { force: true });
    this.receipt.runtimeFiles = this.receipt.runtimeFiles.filter((entry) => entry !== file);
    this.save();
  }
  writeDiagnostic(name: string, value: unknown): void {
    if (basename(name) !== name || !name.endsWith('.json'))
      throw new Error('Invalid recovery diagnostic name.');
    readReceipt(this.receiptPath, this.config.sourceCapture);
    atomicJson(join(this.diagnosticsPath, name), value);
  }
  finish(status: Exclude<Status, 'running'>, errors: unknown[]): void {
    this.receipt.status = status;
    this.writeDiagnostic('result.json', { status, errors });
    const journey = join(this.diagnosticsPath, 'journey.json');
    if (existsSync(journey) && status !== 'passed')
      this.writeDiagnostic('journey.json', {
        ...JSON.parse(readFileSync(journey, 'utf8')),
        status,
      });
    try {
      removeOwnedRoots(this.receipt, this.config, true);
      delete this.receipt.cleanupError;
    } catch (error) {
      this.receipt.cleanup = 'refused';
      this.receipt.cleanupError = String(error);
      this.save();
      throw error;
    }
    this.save();
    this.writeDiagnostic('lifecycle.json', this.receipt);
  }
}

export default class ScientificRecoveryLifecycleReporter implements Reporter {
  onTestEnd(test: TestCase, result: TestResult): void {
    const path = test.annotations.find((item) => item.type === ANNOTATION)?.description;
    if (!path) return;
    const receipt = readReceipt(path, process.env.DNAFORGE_SCIENTIFIC_RECOVERY_SOURCE);
    for (const [index, attachment] of result.attachments.entries()) {
      if (!attachment.path || !existsSync(attachment.path)) continue;
      const stat = lstatSync(attachment.path);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
      const name = `${index}-${attachment.name.replace(/[^a-zA-Z0-9_-]/gu, '_')}${extname(attachment.path)}`;
      const target = join(receipt.diagnostics, name),
        staging = `${target}.${randomUUID()}.pending`;
      copyFileSync(attachment.path, staging);
      flush(staging);
      renameSync(staging, target);
      flush(receipt.diagnostics);
      if (attachment.name === 'trace')
        receipt.traces.push({
          path: target,
          sha256: createHash('sha256').update(readFileSync(target)).digest('hex'),
        });
    }
    receipt.trace = receipt.traces.length ? 'preserved' : 'unavailable';
    receipt.status =
      result.status === 'passed'
        ? 'passed'
        : result.status === 'interrupted'
          ? 'interrupted'
          : 'failed';
    atomicJson(join(receipt.diagnostics, 'result.json'), {
      status: receipt.status,
      errors: result.errors,
    });
    atomicJson(path, receipt);
    atomicJson(join(receipt.diagnostics, 'lifecycle.json'), receipt);
    if (receipt.status !== 'passed')
      atomicJson(
        join(receipt.evidenceRoot, 'first-failure.json'),
        { receipt: path, diagnostics: receipt.diagnostics, trace: receipt.trace },
        true
      );
  }
}
