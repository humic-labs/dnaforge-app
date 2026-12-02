import {
  userMessagePayload,
  renderUserMessagePayload,
  userMessageValue,
} from '@waypoint/user-messages';
import { basename, dirname, relative, sep } from 'node:path';

import type { AgentApprovalPath, AgentApprovalRule } from '../../shared/agent-approval';
import { canonicalizePath, extractReadOnlyGitSubcommand } from './tool-permission-policy';
import { parsePosixShellCommand, type ParsedShellCommand } from './posix-shell-parser';

export interface ApprovalRoot {
  path: string;
  name: string;
}

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'fish', 'ksh', 'csh', 'tcsh']);
const SETUP_PROGRAMS = new Set(['cd', 'pushd', 'popd', 'export', 'set', 'source', '.']);
const NON_REUSABLE_APPROVAL_PROGRAMS = new Set([
  'awk',
  'aws',
  'az',
  'bash',
  'bun',
  'cargo',
  'chgrp',
  'chmod',
  'chown',
  'cmake',
  'command',
  'cp',
  'csh',
  'curl',
  'dash',
  'dd',
  'deno',
  'doas',
  'docker',
  'env',
  'eval',
  'exec',
  'find',
  'fish',
  'ftp',
  'gawk',
  'gcloud',
  'gh',
  'git',
  'go',
  'gzip',
  'install',
  'ksh',
  'kubectl',
  'ln',
  'lua',
  'make',
  'mv',
  'nawk',
  'nc',
  'ncat',
  'nohup',
  'node',
  'npm',
  'npx',
  'open',
  'osascript',
  'perl',
  'php',
  'pip',
  'pip3',
  'pipx',
  'pnpm',
  'podman',
  'python',
  'python2',
  'python3',
  'rm',
  'rmdir',
  'rsync',
  'ruby',
  'scp',
  'sed',
  'sftp',
  'sh',
  'shred',
  'socat',
  'sqlite3',
  'ssh',
  'su',
  'sudo',
  'tar',
  'tcsh',
  'tee',
  'telnet',
  'timeout',
  'truncate',
  'unlink',
  'unzip',
  'uv',
  'wget',
  'xargs',
  'yarn',
  'zip',
  'zsh',
]);

function containingRoot(path: string, roots: readonly ApprovalRoot[]): ApprovalRoot | null {
  let best: ApprovalRoot | null = null;
  for (const root of roots) {
    for (const rootPath of new Set([root.path, canonicalizePath(root.path)])) {
      const inside = path === rootPath || path.startsWith(`${rootPath}${sep}`);
      if (inside && (!best || rootPath.length > best.path.length)) {
        best = { path: rootPath, name: root.name };
      }
    }
  }
  return best;
}

export function displayApprovalPath(path: string, roots: readonly ApprovalRoot[]): string {
  const root = containingRoot(path, roots);
  if (!root) return path;
  const rest = relative(root.path, path);
  return rest ? `${root.name}/${rest.split(sep).join('/')}` : root.name;
}

export function approvalPath(path: string, roots: readonly ApprovalRoot[]): AgentApprovalPath {
  return { display: displayApprovalPath(path, roots), full: path };
}

export function displayApprovalCommand(command: string, roots: readonly ApprovalRoot[]): string {
  return roots
    .flatMap((root) => [root, { path: canonicalizePath(root.path), name: root.name }])
    .sort((left, right) => right.path.length - left.path.length)
    .reduce((text, root) => text.split(root.path).join(root.name), command);
}

function extractWrappedShellScript(cmd: ParsedShellCommand): string | null {
  const program = cmd.words[0] ? basename(cmd.words[0]).toLowerCase() : null;
  if (!program || !SHELLS.has(program)) return null;
  const flagIndex = cmd.words.findIndex((word, idx) => idx > 0 && /^-[a-z]*c$/.test(word));
  if (flagIndex < 0 || flagIndex + 1 >= cmd.words.length) return null;
  return cmd.words.slice(flagIndex + 1).join(' ');
}

function allPrograms(command: string, depth = 0): string[] {
  if (depth > 4) return [];
  const parsed = parsePosixShellCommand(command);
  if (!parsed.ok) return [];
  const names: string[] = [];
  for (const cmd of parsed.commands) {
    const program = cmd.words[0] ? basename(cmd.words[0]) : null;
    if (!program) continue;
    const wrapped = extractWrappedShellScript(cmd);
    if (wrapped !== null) {
      const inner = allPrograms(wrapped, depth + 1);
      if (inner.length > 0) {
        names.push(...inner);
        continue;
      }
    }
    names.push(program);
  }
  return names;
}

export function commandPrograms(command: string): string[] {
  const programs = allPrograms(command);
  const tools = programs.filter((program) => !SETUP_PROGRAMS.has(program));
  return [...new Set(tools.length > 0 ? tools : programs)].sort();
}

export function commandProgram(command: string): string | null {
  const programs = allPrograms(command);
  return programs.find((program) => !SETUP_PROGRAMS.has(program)) ?? programs[0] ?? null;
}

function exactCommandRule(command: string): AgentApprovalRule {
  return { key: `command-exact:${command}`, label: 'this exact command' };
}

function collectReusableRuleScopes(command: string, depth = 0): string[] | null {
  if (depth > 4) return null;
  const parsed = parsePosixShellCommand(command);
  if (
    !parsed.ok ||
    parsed.commands.length === 0 ||
    parsed.hasCommandSubstitution ||
    parsed.hasProcessSubstitution ||
    parsed.hasSubshellOrGroup ||
    parsed.hasBackground ||
    parsed.hasOutputRedirection ||
    parsed.hasHereDoc ||
    parsed.hasEnvAssignments ||
    parsed.hasParameterExpansionInCommand
  ) {
    return null;
  }

  const scopes: string[] = [];
  for (const cmd of parsed.commands) {
    if (cmd.assignments.length > 0 || cmd.words.length === 0) return null;
    const rawProgram = basename(cmd.words[0]);
    const normalizedProgram = rawProgram.toLowerCase();
    if (SETUP_PROGRAMS.has(normalizedProgram)) {
      if (normalizedProgram === 'source' || normalizedProgram === '.') return null;
      continue;
    }
    const wrapped = extractWrappedShellScript(cmd);
    if (wrapped !== null) {
      const inner = collectReusableRuleScopes(wrapped, depth + 1);
      if (!inner || inner.length === 0) return null;
      scopes.push(...inner);
      continue;
    }
    if (normalizedProgram === 'git') {
      const subcommand = extractReadOnlyGitSubcommand(cmd.words);
      if (!subcommand) return null;
      scopes.push(`git:${subcommand}`);
      continue;
    }
    if (
      normalizedProgram === 'sort' &&
      cmd.words
        .slice(1)
        .some(
          (arg) =>
            arg === '-o' ||
            arg === '--output' ||
            arg.startsWith('--output=') ||
            (arg.startsWith('-') && !arg.startsWith('--') && arg.includes('o'))
        )
    ) {
      return null;
    }
    if (NON_REUSABLE_APPROVAL_PROGRAMS.has(normalizedProgram)) return null;
    scopes.push(rawProgram);
  }
  return scopes.length > 0 ? [...new Set(scopes)].sort() : null;
}

export function commandApprovalRule(command: string): AgentApprovalRule {
  const scopes = collectReusableRuleScopes(command);
  if (!scopes) return exactCommandRule(command);
  const displayPrograms = scopes.map((scope) =>
    scope.startsWith('git:') ? `git ${scope.slice(4)}` : scope
  );
  const message = userMessagePayload('approval.commandScope', {
    programs: userMessageValue(displayPrograms.join(' + ')),
  });
  return {
    key: `command:${scopes.join('+')}`,
    label: renderUserMessagePayload(message),
    catalogMessage: message,
  };
}

export function writeApprovalRule(path: string, roots: readonly ApprovalRoot[]): AgentApprovalRule {
  const root = containingRoot(path, roots);
  const folder = root?.path ?? dirname(path);
  const message = userMessagePayload('approval.writeScope', {
    folder: userMessageValue(root?.name ?? displayApprovalPath(folder, roots)),
  });
  return {
    key: `write:${folder}`,
    label: renderUserMessagePayload(message),
    catalogMessage: message,
  };
}

export function permissionApprovalRule(kind: string): AgentApprovalRule {
  return { key: `permission:${kind}`, label: `${kind} access` };
}
