import type {
  CodeExecutionResult,
  CodeExecutionResultVerificationStatus,
  HashedFileRecord,
  HashedFileRecordKind,
  OutputVerificationDiff,
  RuntimeResolution,
  RuntimeResolutionLockStatus,
  RuntimeResolutionRuntime,
} from '@waypoint/api-client';

export const CODE_EXECUTION_RECEIPT_FILENAME = '.dnaforge-run.json';
export const MAX_INTERACTIVE_HTML_BYTES = 20 * 1024 * 1024;

export const RUNNABLE_SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.py',
  '.r',
  '.sh',
  '.js',
  '.mjs',
  '.jl',
]);

const NAMED_INTERACTIVE_ARTIFACT_SUFFIXES = ['.dnaforge-view.html', '.dnaforge-plot.html'] as const;

const EXTERNAL_HTML_REF_PATTERNS: readonly RegExp[] = [
  /\b(?:src|href|data)\s*=\s*["']?\s*(?:https?:)?\/\//i,
  /\bfetch\s*\([^)]*(?:https?:\/\/|["'`]\/\/)/i,
  /\bXMLHttpRequest\b[\s\S]{0,256}?(?:https?:\/\/|["'`]\/\/)/i,
  /\.open\s*\([^)]*(?:https?:\/\/|["'`]\/\/)/i,
  /@import\s+(?:url\s*\(\s*)?["']?\s*(?:https?:)?\/\//i,
  /\burl\s*\(\s*["']?\s*(?:https?:)?\/\//i,
  /\bimport\s*(?:\(\s*|[\s\S]{0,120}?\bfrom\s*)["'`]\s*(?:https?:)?\/\//i,
  /\b(?:WebSocket|EventSource)\s*\([^)]*(?:wss?|https?):\/\//i,
];

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const RUNTIME_KINDS = new Set<RuntimeResolutionRuntime>(['uv', 'pixi', 'direct']);
const LOCK_STATUSES = new Set<RuntimeResolutionLockStatus>(['locked', 'inline_pinned', 'unpinned']);
const VERIFICATION_STATUSES = new Set<CodeExecutionResultVerificationStatus>([
  'first_run',
  'verified_identical',
  'output_changed',
  'unverified_environment',
]);
const ARTIFACT_KINDS = new Set<HashedFileRecordKind>([
  'interactive_view',
  'table',
  'image',
  'sequence',
  'structure',
  'data',
  'file',
]);

export interface CodeExecutionReceipt extends CodeExecutionResult {
  readonly inputs: HashedFileRecord[];
  readonly outputs: HashedFileRecord[];
  readonly interactiveViews: HashedFileRecord[];
  readonly stdoutTail: string;
  readonly stderrTail: string;
}

export interface VerificationBadgeMeta {
  readonly label: string;
  readonly tone: 'success' | 'neutral' | 'warning' | 'error';
}

function preferredSeparator(filePath: string): '/' | '\\' {
  return filePath.includes('\\') && !filePath.includes('/') ? '\\' : '/';
}

function splitParentAndBase(filePath: string): {
  readonly parent: string;
  readonly base: string;
  readonly sep: '/' | '\\';
  readonly isRootSlash: boolean;
} {
  const sep = preferredSeparator(filePath);
  const trimmed = filePath.replace(/[\\/]+$/, '');
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (index < 0) {
    return { parent: '', base: trimmed, sep, isRootSlash: false };
  }
  if (index === 0) {
    return { parent: trimmed[0], base: trimmed.slice(1), sep, isRootSlash: true };
  }
  return {
    parent: trimmed.slice(0, index),
    base: trimmed.slice(index + 1),
    sep,
    isRootSlash: false,
  };
}

function stemOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot > 0 ? filename.slice(0, dot) : filename;
}

function extensionOf(filePath: string): string {
  const { base } = splitParentAndBase(filePath);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

function joinWithSeparator(
  parent: string,
  sep: '/' | '\\',
  isRootSlash: boolean,
  ...parts: string[]
): string {
  const tail = parts.join(sep);
  if (!parent) return tail;
  if (isRootSlash) return `${parent}${tail}`;
  return `${parent}${sep}${tail}`;
}

function utf8ByteLengthExceeds(text: string, maxBytes: number): boolean {
  if (text.length > maxBytes) return true;
  if (text.length * 3 <= maxBytes) return false;
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
    if (bytes > maxBytes) return true;
  }
  return false;
}

function normalizePath(value: string): string {
  const collapsed = value.replace(/\\/g, '/').replace(/\/+/g, '/');
  const trimmed = collapsed.length > 1 ? collapsed.replace(/\/$/, '') : collapsed;
  return trimmed.replace(/^\/private\/(var|tmp)(?=\/|$)/, '/$1');
}

function normalizeRelativePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.\//, '').replace(/\/$/, '');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isOptionalNullableString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === 'string';
}

function isOptionalNullableSha256(value: unknown): value is string | null | undefined {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && SHA256_PATTERN.test(value))
  );
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function parseHashedFileRecord(value: unknown): HashedFileRecord | null {
  if (!isPlainRecord(value)) return null;
  if (
    !isNonEmptyString(value.relativePath) ||
    !isNonEmptyString(value.absolutePath) ||
    typeof value.sha256 !== 'string' ||
    !SHA256_PATTERN.test(value.sha256) ||
    typeof value.sizeBytes !== 'number' ||
    !Number.isInteger(value.sizeBytes) ||
    value.sizeBytes < 0 ||
    typeof value.kind !== 'string' ||
    !ARTIFACT_KINDS.has(value.kind as HashedFileRecordKind)
  ) {
    return null;
  }
  if (
    value.interactiveOfflineSafe !== undefined &&
    value.interactiveOfflineSafe !== null &&
    typeof value.interactiveOfflineSafe !== 'boolean'
  ) {
    return null;
  }
  return {
    relativePath: value.relativePath,
    absolutePath: value.absolutePath,
    sha256: value.sha256,
    sizeBytes: value.sizeBytes,
    kind: value.kind as HashedFileRecordKind,
    interactiveOfflineSafe: value.interactiveOfflineSafe ?? null,
  };
}

function parseHashedFileList(value: unknown): HashedFileRecord[] | null {
  if (!Array.isArray(value)) return null;
  const parsed: HashedFileRecord[] = [];
  for (const item of value) {
    const record = parseHashedFileRecord(item);
    if (!record) return null;
    parsed.push(record);
  }
  return parsed;
}

function parseRuntimeResolution(value: unknown): RuntimeResolution | null {
  if (!isPlainRecord(value)) return null;
  if (
    typeof value.runtime !== 'string' ||
    !RUNTIME_KINDS.has(value.runtime as RuntimeResolutionRuntime) ||
    !isNonEmptyString(value.executable) ||
    !isStringArray(value.command) ||
    typeof value.lockStatus !== 'string' ||
    !LOCK_STATUSES.has(value.lockStatus as RuntimeResolutionLockStatus) ||
    !isOptionalNullableString(value.manifestPath) ||
    !isOptionalNullableSha256(value.manifestSha256) ||
    !isOptionalNullableString(value.lockfilePath) ||
    !isOptionalNullableSha256(value.lockfileSha256) ||
    (value.lockCreated !== undefined && typeof value.lockCreated !== 'boolean')
  ) {
    return null;
  }
  return {
    runtime: value.runtime as RuntimeResolutionRuntime,
    executable: value.executable,
    command: [...value.command],
    manifestPath: value.manifestPath ?? null,
    manifestSha256: value.manifestSha256 ?? null,
    lockfilePath: value.lockfilePath ?? null,
    lockfileSha256: value.lockfileSha256 ?? null,
    lockStatus: value.lockStatus as RuntimeResolutionLockStatus,
    lockCreated: value.lockCreated ?? false,
  };
}

function parseVerificationDiff(value: unknown): OutputVerificationDiff | null | undefined {
  if (value === undefined || value === null) return value;
  if (!isPlainRecord(value)) return undefined;
  if (!isOptionalNullableString(value.comparedReceiptId)) return undefined;
  const added = value.added === undefined ? [] : isStringArray(value.added) ? value.added : null;
  const removed =
    value.removed === undefined ? [] : isStringArray(value.removed) ? value.removed : null;
  const changed =
    value.changed === undefined ? [] : isStringArray(value.changed) ? value.changed : null;
  const unchanged =
    value.unchanged === undefined ? [] : isStringArray(value.unchanged) ? value.unchanged : null;
  if (!added || !removed || !changed || !unchanged) return undefined;
  return {
    comparedReceiptId: value.comparedReceiptId ?? null,
    added: [...added],
    removed: [...removed],
    changed: [...changed],
    unchanged: [...unchanged],
  };
}

function parseStringMap(value: unknown): Record<string, string> | undefined | null {
  if (value === undefined) return undefined;
  if (!isPlainRecord(value)) return null;
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') return null;
    result[key] = entry;
  }
  return result;
}

export function isRunnableCodeArtifactFile(filePath: string): boolean {
  const ext = extensionOf(filePath);
  return ext.length > 0 && RUNNABLE_SCRIPT_EXTENSIONS.has(ext);
}

export function isNamedInteractiveArtifactFile(filePath: string): boolean {
  const lower = splitParentAndBase(filePath).base.toLowerCase();
  return NAMED_INTERACTIVE_ARTIFACT_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

export function isSelfContainedInteractiveHtml(html: string): boolean {
  if (typeof html !== 'string') return false;
  if (utf8ByteLengthExceeds(html, MAX_INTERACTIVE_HTML_BYTES)) return false;
  return !EXTERNAL_HTML_REF_PATTERNS.some((pattern) => pattern.test(html));
}

export function defaultOutputDirForScript(scriptPath: string): string {
  const { parent, base, sep, isRootSlash } = splitParentAndBase(scriptPath);
  return joinWithSeparator(parent, sep, isRootSlash, '.dnaforge-outputs', stemOf(base));
}

export function defaultReceiptPathForScript(scriptPath: string): string {
  const outputDir = defaultOutputDirForScript(scriptPath);
  const sep = preferredSeparator(scriptPath);
  return `${outputDir}${sep}${CODE_EXECUTION_RECEIPT_FILENAME}`;
}

export function siblingReceiptPath(filePath: string): string {
  const { parent, sep, isRootSlash } = splitParentAndBase(filePath);
  return joinWithSeparator(parent, sep, isRootSlash, CODE_EXECUTION_RECEIPT_FILENAME);
}

export function validateCodeExecutionReceipt(value: unknown): CodeExecutionReceipt | null {
  if (!isPlainRecord(value)) return null;
  if (
    !isNonEmptyString(value.runId) ||
    !isNonEmptyString(value.workspaceRoot) ||
    !isNonEmptyString(value.scriptPath) ||
    typeof value.scriptSha256 !== 'string' ||
    !SHA256_PATTERN.test(value.scriptSha256) ||
    !isNonEmptyString(value.workingDir) ||
    !isNonEmptyString(value.outputDir) ||
    !isNonEmptyString(value.provenanceFingerprint) ||
    !isOptionalNullableString(value.receiptPath) ||
    typeof value.verificationStatus !== 'string' ||
    !VERIFICATION_STATUSES.has(value.verificationStatus as CodeExecutionResultVerificationStatus) ||
    typeof value.exitCode !== 'number' ||
    !Number.isInteger(value.exitCode) ||
    typeof value.durationMs !== 'number' ||
    !Number.isInteger(value.durationMs) ||
    value.durationMs < 0
  ) {
    return null;
  }
  if (
    (value.stdoutTail !== undefined && typeof value.stdoutTail !== 'string') ||
    (value.stderrTail !== undefined && typeof value.stderrTail !== 'string')
  ) {
    return null;
  }

  const runtime = parseRuntimeResolution(value.runtime);
  if (!runtime) return null;

  const outputs = parseHashedFileList(value.outputs);
  if (!outputs) return null;

  const inputs = value.inputs === undefined ? [] : parseHashedFileList(value.inputs);
  if (!inputs) return null;

  const interactiveViews =
    value.interactiveViews === undefined
      ? outputs.filter((item) => item.kind === 'interactive_view')
      : parseHashedFileList(value.interactiveViews);
  if (!interactiveViews) return null;

  const verificationDiff =
    value.verificationDiff === undefined
      ? null
      : parseVerificationDiff(value.verificationDiff);
  if (verificationDiff === undefined) return null;

  const deterministicEnvApplied = parseStringMap(value.deterministicEnvApplied);
  if (deterministicEnvApplied === null) return null;

  return {
    runId: value.runId,
    workspaceRoot: value.workspaceRoot,
    scriptPath: value.scriptPath,
    scriptSha256: value.scriptSha256,
    workingDir: value.workingDir,
    outputDir: value.outputDir,
    receiptPath: value.receiptPath ?? null,
    runtime,
    inputs,
    outputs,
    interactiveViews,
    verificationStatus: value.verificationStatus as CodeExecutionResultVerificationStatus,
    verificationDiff,
    exitCode: value.exitCode,
    durationMs: value.durationMs,
    stdoutTail: value.stdoutTail ?? '',
    stderrTail: value.stderrTail ?? '',
    ...(deterministicEnvApplied ? { deterministicEnvApplied } : {}),
    provenanceFingerprint: value.provenanceFingerprint,
  };
}

export function parseCodeExecutionReceipt(raw: string): CodeExecutionReceipt | null {
  try {
    return validateCodeExecutionReceipt(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function findMatchingOutputRecord(
  receipt: CodeExecutionReceipt,
  filePath: string
): HashedFileRecord | null {
  const target = normalizePath(filePath);
  const outputDir = normalizePath(receipt.outputDir);
  for (const record of receipt.outputs) {
    if (normalizePath(record.absolutePath) === target) {
      return record;
    }
    const underOutputDir = normalizePath(
      `${outputDir}/${normalizeRelativePath(record.relativePath)}`
    );
    if (underOutputDir === target) {
      return record;
    }
  }
  return null;
}

export function verificationBadgeMeta(
  status: CodeExecutionResultVerificationStatus
): VerificationBadgeMeta {
  switch (status) {
    case 'verified_identical':
      return { label: 'Byte-identical verified', tone: 'success' };
    case 'first_run':
      return { label: 'First run', tone: 'neutral' };
    case 'output_changed':
      return { label: 'Output changed', tone: 'warning' };
    case 'unverified_environment':
      return { label: 'Unverified env', tone: 'warning' };
  }
}

export function runtimeBadgeLabel(
  runtime: Pick<RuntimeResolution, 'runtime' | 'lockStatus'>
): string {
  const lockLabel =
    runtime.lockStatus === 'inline_pinned' ? 'inline' : runtime.lockStatus;
  return `${runtime.runtime} · ${lockLabel}`;
}

export function formatExecutionDuration(durationMs: number): string {
  if (durationMs < 1000) return `${Math.max(0, Math.round(durationMs))} ms`;
  return `${(durationMs / 1000).toFixed(1)} s`;
}

export function sortOutputArtifacts(
  outputs: readonly HashedFileRecord[]
): HashedFileRecord[] {
  return [...outputs].sort((left, right) => {
    const leftInteractive = left.kind === 'interactive_view' ? 0 : 1;
    const rightInteractive = right.kind === 'interactive_view' ? 0 : 1;
    return leftInteractive - rightInteractive;
  });
}
