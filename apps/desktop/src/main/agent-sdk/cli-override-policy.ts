import { basename, isAbsolute, win32 as pathWin32 } from 'node:path';
import {
  CLAUDE_VENDOR_SEGMENT,
  CODEX_VENDOR_SEGMENT,
  GROK_VENDOR_SEGMENT,
  isNodeEntrypoint,
} from './cli-layout';

export type AgentCliCommandName = 'claude' | 'codex' | 'grok';
export type AgentCliTransportName = 'claude-agent-sdk' | 'codex-sdk' | 'grok-acp';

const PROVIDER_COMMAND: Record<AgentCliTransportName, AgentCliCommandName> = {
  'claude-agent-sdk': 'claude',
  'codex-sdk': 'codex',
  'grok-acp': 'grok',
};

const PROVIDER_VENDOR_SEGMENT: Record<AgentCliCommandName, string> = {
  claude: CLAUDE_VENDOR_SEGMENT,
  codex: CODEX_VENDOR_SEGMENT,
  grok: GROK_VENDOR_SEGMENT,
};

const ALLOWED_BASENAME_PATTERN: Record<AgentCliCommandName, RegExp> = {
  claude: /^claude(?:[-_.][a-z0-9._-]+)?(?:\.(?:exe|com|cmd|bat))?$/i,
  codex: /^codex(?:[-_.][a-z0-9._-]+)?(?:\.(?:exe|com|cmd|bat))?$/i,
  grok: /^grok(?:[-_.][a-z0-9._-]+)?(?:\.(?:exe|com|cmd|bat))?$/i,
};

function hasPathTraversalSegment(candidate: string): boolean {
  return candidate.split(/[/\\]+/).some((segment) => segment === '..');
}

function isAbsoluteAnyPlatform(candidate: string): boolean {
  return (
    candidate.startsWith('/') ||
    /^[A-Za-z]:[\\/]/.test(candidate) ||
    candidate.startsWith('\\\\') ||
    isAbsolute(candidate)
  );
}

export function isTrustedVendorNodeEntrypoint(
  cmd: AgentCliCommandName,
  candidate: string
): boolean {
  const normalized = candidate.replace(/\\/gu, '/').toLowerCase();
  const vendor = PROVIDER_VENDOR_SEGMENT[cmd].toLowerCase();
  return normalized.includes(`/${vendor}/`);
}

export function validateAgentCliOverridePath(
  target: AgentCliTransportName | AgentCliCommandName,
  rawPath: unknown
): { ok: true; path: string } | { ok: false; error: string } {
  if (typeof rawPath !== 'string') {
    return { ok: false, error: 'Custom harness executable must be a string.' };
  }
  const normalized = rawPath.trim();
  if (
    normalized.length === 0 ||
    normalized.length > 4096 ||
    normalized.includes('\0') ||
    !isAbsoluteAnyPlatform(normalized)
  ) {
    return { ok: false, error: 'Custom harness executable must be an absolute path.' };
  }
  if (hasPathTraversalSegment(normalized)) {
    return { ok: false, error: 'Custom harness executable must not contain path traversal.' };
  }
  const cmd: AgentCliCommandName =
    target in PROVIDER_COMMAND
      ? PROVIDER_COMMAND[target as AgentCliTransportName]
      : (target as AgentCliCommandName);

  if (isNodeEntrypoint(normalized)) {
    if (!isTrustedVendorNodeEntrypoint(cmd, normalized)) {
      return {
        ok: false,
        error: `Custom harness executable for ${cmd} cannot run an arbitrary Node script.`,
      };
    }
    return { ok: true, path: normalized };
  }

  const base = normalized.includes('\\') ? pathWin32.basename(normalized) : basename(normalized);
  if (!ALLOWED_BASENAME_PATTERN[cmd].test(base)) {
    return {
      ok: false,
      error: `Custom harness executable "${base}" does not match the expected ${cmd} CLI binary.`,
    };
  }
  return { ok: true, path: normalized };
}
