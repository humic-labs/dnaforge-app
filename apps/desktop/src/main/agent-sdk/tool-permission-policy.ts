import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import type { AgentShellSupervision } from '../../shared/agent-runtime-ipc';
import { isPathInsideBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import {
  parsePosixShellCommand,
  type ParsedShellCommand,
  type ParsedShellProgram,
} from './posix-shell-parser';

export type ToolPermissionClassification =
  | 'allow'
  | 'confirm-destructive-user-file'
  | 'confirm-shell-command';

export type ShellCommandRisk = 'read-only' | 'mutating' | 'destructive' | 'unknown';

export interface ShellCommandClassification {
  risk: ShellCommandRisk;
  operation: string;
  riskSummary: string;
}

export interface ClassifyToolCallInput {
  toolName: string;
  input: unknown;
  cwd: string | null;
  userRoots: readonly string[];
  scratchRoot: string;
  shellSupervision?: AgentShellSupervision;
  askBeforeWrites?: boolean;
  commandSandbox?: boolean;
}

const STRUCTURED_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const STRUCTURED_MOVE_TOOLS = new Set(['Move']);
const STRUCTURED_DELETE_TOOLS = new Set(['Delete']);

export function canonicalizePath(inputPath: string): string {
  const abs = resolve(inputPath);
  let cur = abs;
  const tail: string[] = [];
  for (let i = 0; i < 4096; i += 1) {
    if (existsSync(cur)) break;
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(basename(cur));
    cur = parent;
  }
  let real: string;
  try {
    real = realpathSync.native(cur);
  } catch {
    real = cur;
  }
  return tail.length > 0 ? join(real, ...tail) : real;
}

function extractStructuredTargetPath(toolName: string, input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const record = input as Record<string, unknown>;
  const raw = toolName === 'NotebookEdit' ? record.notebook_path : record.file_path;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : null;
}

function extractString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

const READ_ONLY_COMMANDS = new Set([
  'cat',
  'cut',
  'find',
  'grep',
  'head',
  'jq',
  'ls',
  'pwd',
  'rg',
  'sort',
  'stat',
  'tail',
  'uniq',
  'wc',
]);

const NON_DESTRUCTIVE_MUTATORS = new Set(['mkdir', 'touch']);

const DESTRUCTIVE_DELETE_COMMANDS = new Set(['rm', 'rmdir', 'unlink', 'shred']);
const DESTRUCTIVE_OVERWRITE_COMMANDS = new Set(['cp', 'mv', 'install']);
const READ_ONLY_GIT_SUBCOMMANDS = new Set([
  'status',
  'diff',
  'log',
  'show',
  'branch',
  'rev-parse',
  'ls-files',
  'grep',
]);

function resolvedCommandBaseName(word: string | undefined): string {
  if (!word) return '';
  const slash = Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\'));
  return word.slice(slash + 1).toLowerCase();
}

export function extractReadOnlyGitSubcommand(words: readonly string[]): string | null {
  if (resolvedCommandBaseName(words[0]) !== 'git') return null;
  let index = 1;
  while (index < words.length) {
    const token = words[index];
    if (token === '-C') {
      if (index + 1 >= words.length) return null;
      index += 2;
      continue;
    }
    if (token.startsWith('-')) return null;
    break;
  }
  const subcommand = words[index];
  if (!subcommand || !READ_ONLY_GIT_SUBCOMMANDS.has(subcommand)) return null;
  const rest = words.slice(index + 1);
  for (const arg of rest) {
    if (
      arg === '--ext-diff' ||
      arg === '--textconv' ||
      arg === '--output' ||
      arg.startsWith('--output=') ||
      arg === '-c' ||
      arg.startsWith('--config-env')
    ) {
      return null;
    }
  }
  if (subcommand === 'branch') {
    for (const arg of rest) {
      if (
        arg === '-d' ||
        arg === '-D' ||
        arg === '-m' ||
        arg === '-M' ||
        arg === '-c' ||
        arg === '-C' ||
        arg === '-f' ||
        arg === '--delete' ||
        arg === '--move' ||
        arg === '--copy' ||
        arg === '--force' ||
        arg === '--edit-description' ||
        arg === '--unset-upstream' ||
        arg === '--set-upstream-to' ||
        arg.startsWith('--set-upstream-to=') ||
        !arg.startsWith('-')
      ) {
        return null;
      }
    }
  }
  return subcommand;
}

function hasShortFlag(arg: string, disallowedChars: ReadonlySet<string>): boolean {
  if (!arg.startsWith('-') || arg.startsWith('--') || arg.length < 2) return false;
  for (let i = 1; i < arg.length; i += 1) {
    if (disallowedChars.has(arg[i])) return true;
  }
  return false;
}

const CURL_NON_READONLY_SHORT_FLAGS = new Set(['d', 'F', 'T', 'X', 'o', 'O', 'K', 'D', 'c', 'w']);
const CURL_WRITE_OUTPUT_SHORT_FLAGS = new Set(['o', 'O']);

function curlWritesOutputFile(args: readonly string[]): boolean {
  for (const arg of args) {
    if (
      arg === '--output' ||
      arg.startsWith('--output=') ||
      arg === '--remote-name' ||
      arg === '--remote-name-all'
    ) {
      return true;
    }
    if (hasShortFlag(arg, CURL_WRITE_OUTPUT_SHORT_FLAGS)) return true;
  }
  return false;
}

function curlIsReadOnly(args: readonly string[]): boolean {
  for (const arg of args) {
    if (
      arg === '--data' ||
      arg.startsWith('--data=') ||
      arg === '--data-raw' ||
      arg.startsWith('--data-raw=') ||
      arg === '--data-binary' ||
      arg.startsWith('--data-binary=') ||
      arg === '--data-urlencode' ||
      arg.startsWith('--data-urlencode=') ||
      arg === '--data-ascii' ||
      arg.startsWith('--data-ascii=') ||
      arg === '--json' ||
      arg.startsWith('--json=') ||
      arg === '--form' ||
      arg.startsWith('--form=') ||
      arg === '--form-string' ||
      arg.startsWith('--form-string=') ||
      arg === '--upload-file' ||
      arg.startsWith('--upload-file=') ||
      arg === '--request' ||
      arg.startsWith('--request=') ||
      arg === '--output' ||
      arg.startsWith('--output=') ||
      arg === '--remote-name' ||
      arg === '--remote-name-all' ||
      arg === '--config' ||
      arg.startsWith('--config=') ||
      arg === '--dump-header' ||
      arg.startsWith('--dump-header=') ||
      arg === '--cookie-jar' ||
      arg.startsWith('--cookie-jar=') ||
      arg === '--trace' ||
      arg.startsWith('--trace=') ||
      arg === '--trace-ascii' ||
      arg.startsWith('--trace-ascii=') ||
      arg === '--write-out' ||
      arg.startsWith('--write-out=')
    ) {
      return false;
    }
    if (hasShortFlag(arg, CURL_NON_READONLY_SHORT_FLAGS)) return false;
  }
  return true;
}

function wgetWritesOutputFile(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '-O' || arg === '--output-document') {
      const target = args[i + 1];
      if (target !== '-') return true;
      continue;
    }
    if (arg.startsWith('--output-document=')) {
      if (arg.slice('--output-document='.length) !== '-') return true;
      continue;
    }
    if (arg.startsWith('-O') && arg.length > 2) {
      if (arg.slice(2) !== '-') return true;
      continue;
    }
    if (
      arg === '-o' ||
      arg.startsWith('-o') ||
      arg === '--output-file' ||
      arg.startsWith('--output-file=')
    ) {
      return true;
    }
  }
  return false;
}

function wgetIsReadOnly(args: readonly string[]): boolean {
  let writesToStdout = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '-O' || arg === '--output-document') {
      if (args[i + 1] !== '-') return false;
      writesToStdout = true;
      i += 1;
      continue;
    }
    if (arg === '-O-' || arg === '--output-document=-' || arg === '-qO-') {
      writesToStdout = true;
      continue;
    }
    if (
      arg === '--post-data' ||
      arg.startsWith('--post-data=') ||
      arg === '--post-file' ||
      arg.startsWith('--post-file=') ||
      arg === '--body-data' ||
      arg.startsWith('--body-data=') ||
      arg === '--body-file' ||
      arg.startsWith('--body-file=') ||
      arg === '--method' ||
      arg.startsWith('--method=') ||
      arg === '-P' ||
      arg.startsWith('-P') ||
      arg === '--directory-prefix' ||
      arg.startsWith('--directory-prefix=') ||
      arg === '-i' ||
      arg.startsWith('-i') ||
      arg === '--input-file' ||
      arg.startsWith('--input-file=') ||
      arg === '--save-cookies' ||
      arg.startsWith('--save-cookies=') ||
      arg === '--save-headers' ||
      arg === '-o' ||
      arg.startsWith('-o') ||
      arg === '--output-file' ||
      arg.startsWith('--output-file=') ||
      arg === '-a' ||
      arg.startsWith('-a') ||
      arg === '--append-output' ||
      arg.startsWith('--append-output=')
    ) {
      return false;
    }
  }
  return writesToStdout;
}

function findHasUnsafeArgs(args: readonly string[]): boolean {
  for (const arg of args) {
    if (
      arg === '-exec' ||
      arg === '-execdir' ||
      arg === '-ok' ||
      arg === '-okdir' ||
      arg === '-delete' ||
      arg === '-fprint' ||
      arg === '-fprint0' ||
      arg === '-fprintf' ||
      arg === '-fls'
    ) {
      return true;
    }
  }
  return false;
}

function sortHasOutputFlag(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === '-o' || arg === '--output' || arg.startsWith('--output=')) return true;
    if (arg.startsWith('-') && !arg.startsWith('--') && arg.includes('o')) return true;
  }
  return false;
}

function gitCommandIsDestructive(args: readonly string[]): boolean {
  let index = 0;
  while (index < args.length) {
    const token = args[index];
    if (token === '-C' || token === '-c') {
      index += 2;
      continue;
    }
    if (token.startsWith('-')) {
      index += 1;
      continue;
    }
    break;
  }
  const subcommand = args[index];
  const rest = args.slice(index + 1);
  if (subcommand === 'reset' && rest.includes('--hard')) return true;
  if (subcommand === 'clean' && rest.some((arg) => arg === '--force' || /^-[a-zA-Z]*f/.test(arg))) {
    return true;
  }
  if (subcommand === 'checkout' && rest.includes('--')) return true;
  if (subcommand === 'restore') return true;
  if (subcommand === 'stash' && (rest[0] === 'drop' || rest[0] === 'clear')) return true;
  if (
    subcommand === 'branch' &&
    rest.some((arg) => arg === '-d' || arg === '-D' || arg === '--delete')
  ) {
    return true;
  }
  return false;
}

function classifyDestructiveCommand(cmd: ParsedShellCommand): ShellCommandClassification | null {
  const name = resolvedCommandBaseName(cmd.words[0]);
  const args = cmd.words.slice(1);
  if (DESTRUCTIVE_DELETE_COMMANDS.has(name)) {
    return {
      risk: 'destructive',
      operation: 'Delete files',
      riskSummary: 'This command can delete files or directories.',
    };
  }
  if (
    name === 'truncate' ||
    (name === 'dd' && args.some((arg) => /^of=/i.test(arg))) ||
    (name === 'sed' &&
      args.some(
        (arg) =>
          arg === '--in-place' ||
          arg.startsWith('--in-place=') ||
          (arg.startsWith('-') && !arg.startsWith('--') && arg.slice(1).includes('i'))
      )) ||
    (name === 'perl' &&
      args.some((arg) => arg.startsWith('-') && !arg.startsWith('--') && arg.slice(1).includes('i'))) ||
    (name === 'find' && args.includes('-delete'))
  ) {
    return {
      risk: 'destructive',
      operation: 'Overwrite file contents',
      riskSummary: 'This command can replace or erase existing file contents.',
    };
  }
  if (
    (name === 'tee' && !args.some((arg) => arg === '-a' || arg === '--append')) ||
    DESTRUCTIVE_OVERWRITE_COMMANDS.has(name) ||
    (name === 'curl' && curlWritesOutputFile(args)) ||
    (name === 'wget' && wgetWritesOutputFile(args))
  ) {
    return {
      risk: 'destructive',
      operation: 'Write or overwrite files',
      riskSummary: 'This command can overwrite an existing file.',
    };
  }
  if (
    (name === 'git' && gitCommandIsDestructive(args)) ||
    (name === 'rsync' && args.includes('--delete'))
  ) {
    return {
      risk: 'destructive',
      operation: 'Discard file changes',
      riskSummary: 'This command can discard or delete existing file changes.',
    };
  }
  return null;
}

function commandIsReadOnly(cmd: ParsedShellCommand): boolean {
  if (cmd.assignments.length > 0 || cmd.words.length === 0) return false;
  if (cmd.redirections.some((redir) => redir.isOutputWrite)) return false;
  const name = resolvedCommandBaseName(cmd.words[0]);
  const args = cmd.words.slice(1);
  if (name === 'curl') return curlIsReadOnly(args);
  if (name === 'wget') return wgetIsReadOnly(args);
  if (name === 'git') return extractReadOnlyGitSubcommand(cmd.words) !== null;
  if (name === 'find') return !findHasUnsafeArgs(args);
  if (name === 'sort') return !sortHasOutputFlag(args);
  return READ_ONLY_COMMANDS.has(name);
}

function hasUnsafeShellConstructs(parsed: ParsedShellProgram): boolean {
  return (
    !parsed.ok ||
    parsed.commands.length === 0 ||
    parsed.hasCommandSubstitution ||
    parsed.hasProcessSubstitution ||
    parsed.hasSubshellOrGroup ||
    parsed.hasBackground ||
    parsed.hasHereDoc ||
    parsed.hasEnvAssignments ||
    parsed.hasParameterExpansionInCommand
  );
}

export function classifyShellCommand(command: string): ShellCommandClassification {
  const normalized = command.trim();
  if (!normalized) {
    return {
      risk: 'unknown',
      operation: 'Run shell command',
      riskSummary: 'DNAForge could not determine what this empty or malformed command would do.',
    };
  }
  const parsed = parsePosixShellCommand(normalized);

  for (const cmd of parsed.commands) {
    const destructive = classifyDestructiveCommand(cmd);
    if (destructive) return destructive;
  }

  if (/\b(?:rm|rmdir|unlink|shred)\b/i.test(normalized)) {
    return {
      risk: 'destructive',
      operation: 'Delete files',
      riskSummary: 'This command can delete files or directories.',
    };
  }

  if (/\bopen\s*\([^)]*,\s*['"][wax]/i.test(normalized)) {
    return {
      risk: 'destructive',
      operation: 'Overwrite file contents',
      riskSummary: 'This command can replace or erase existing file contents.',
    };
  }

  if (parsed.hasOutputRedirection) {
    return {
      risk: 'destructive',
      operation: 'Write or overwrite files',
      riskSummary: 'This command can overwrite an existing file.',
    };
  }

  if (hasUnsafeShellConstructs(parsed)) {
    return {
      risk: 'unknown',
      operation: 'Run shell command',
      riskSummary: 'DNAForge could not prove whether this command changes files.',
    };
  }

  if (parsed.commands.every(commandIsReadOnly)) {
    return {
      risk: 'read-only',
      operation: 'Run read-only shell command',
      riskSummary: 'This command reads data and does not modify files.',
    };
  }

  if (
    parsed.commands.every(
      (cmd) =>
        commandIsReadOnly(cmd) ||
        (cmd.assignments.length === 0 &&
          cmd.words.length > 0 &&
          NON_DESTRUCTIVE_MUTATORS.has(resolvedCommandBaseName(cmd.words[0])))
    )
  ) {
    return {
      risk: 'mutating',
      operation: 'Run file-changing shell command',
      riskSummary:
        'This command may create files or change metadata, but is not classified as destructive.',
    };
  }

  return {
    risk: 'unknown',
    operation: 'Run shell command',
    riskSummary: 'DNAForge could not prove whether this command changes files.',
  };
}

export function classifyToolCall({
  toolName,
  input,
  userRoots,
  scratchRoot,
  shellSupervision = 'always',
  askBeforeWrites = false,
  commandSandbox = false,
}: ClassifyToolCallInput): ToolPermissionClassification {
  const canonScratch = canonicalizePath(scratchRoot);
  const canonUserRoots = userRoots.map((root) => canonicalizePath(root));
  const insideScratch = (candidate: string): boolean =>
    isPathInsideBoundary(candidate, canonScratch);
  const insideAnyUserRoot = (candidate: string): boolean =>
    canonUserRoots.some((root) => isPathInsideBoundary(candidate, root));

  if (
    askBeforeWrites &&
    (STRUCTURED_WRITE_TOOLS.has(toolName) ||
      STRUCTURED_MOVE_TOOLS.has(toolName) ||
      STRUCTURED_DELETE_TOOLS.has(toolName))
  ) {
    return 'confirm-destructive-user-file';
  }

  if (STRUCTURED_WRITE_TOOLS.has(toolName)) {
    const target = extractStructuredTargetPath(toolName, input);
    if (!target) return 'confirm-destructive-user-file';
    const canon = canonicalizePath(target);
    if (insideScratch(canon)) return 'allow';
    if (!insideAnyUserRoot(canon)) return 'confirm-destructive-user-file';
    if (existsSync(canon) && insideAnyUserRoot(canon)) return 'confirm-destructive-user-file';
    return 'allow';
  }

  if (STRUCTURED_MOVE_TOOLS.has(toolName) || STRUCTURED_DELETE_TOOLS.has(toolName)) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return 'confirm-destructive-user-file';
    }
    const record = input as Record<string, unknown>;
    const source = extractString(record, toolName === 'Move' ? 'source_path' : 'path');
    if (!source) return 'confirm-destructive-user-file';
    const candidates = [canonicalizePath(source)];
    if (toolName === 'Move') {
      const destination = extractString(record, 'destination_path');
      if (!destination) return 'confirm-destructive-user-file';
      candidates.push(canonicalizePath(destination));
    }
    if (candidates.every(insideScratch)) return 'allow';
    return 'confirm-destructive-user-file';
  }

  if (toolName === 'Bash' || toolName === 'ProcessStart') {
    const record = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
    const command = typeof record.command === 'string' ? record.command : '';
    if (shellSupervision === 'auto') return 'allow';
    if (shellSupervision === 'always') return 'confirm-shell-command';
    if (commandSandbox && record.dangerouslyDisableSandbox === true) return 'confirm-shell-command';
    const risk = classifyShellCommand(command).risk;
    if (risk === 'destructive' || risk === 'unknown') return 'confirm-shell-command';
    return 'allow';
  }

  return 'allow';
}
