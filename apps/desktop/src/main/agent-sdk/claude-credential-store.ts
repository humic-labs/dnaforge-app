// @vendor-credential-boundary: probe
import { execFile } from 'node:child_process';
import { constants as fsConstants, promises as fs } from 'node:fs';
import { platform } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { nodeAwareSpawn } from './cli-layout';
import type { AgentAuthStatus } from '../../shared/agent-runtime-ipc';

const execFileAsync = promisify(execFile);

export type ClaudeCredentialStore = 'system' | 'file';

export interface ClaudeCredentialStoreResolution {
  cliPath: string;
  store: ClaudeCredentialStore;
  auth: AgentAuthStatus | null;
}

interface ActiveStore {
  cliPath: string;
  store: ClaudeCredentialStore;
  directory: string | null;
}

const STATUS_TIMEOUT_MS = 15_000;
const FILE_STORE_DIRECTORY_NAME = 'claude-credential-store';

let active: ActiveStore | null = null;
const pending = new Map<string, Promise<ClaudeCredentialStoreResolution>>();

function fileStoreDirectoryCandidates(): string[] {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  return [
    ...(resourcesPath ? [join(resourcesPath, FILE_STORE_DIRECTORY_NAME)] : []),
    join(__dirname, '../../resources', FILE_STORE_DIRECTORY_NAME),
    join(__dirname, '../../../resources', FILE_STORE_DIRECTORY_NAME),
  ];
}

export async function claudeFileStoreDirectory(): Promise<string | null> {
  if (platform() !== 'darwin') return null;
  for (const directory of fileStoreDirectoryCandidates()) {
    if (directory.includes('.asar')) continue;
    try {
      await fs.access(join(directory, 'security'), fsConstants.X_OK);
      return directory;
    } catch {}
  }
  return null;
}

export function withClaudeCredentialStore(
  env: Record<string, string>,
  directory: string | null
): Record<string, string> {
  if (!directory) return env;
  const pathKey = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  const segments = (env[pathKey] ?? '').split(delimiter).filter((segment) => segment.length > 0);
  return {
    ...env,
    [pathKey]: [directory, ...segments.filter((segment) => segment !== directory)].join(delimiter),
  };
}

export function activeClaudeCredentialStoreDirectory(): string | null {
  return active?.store === 'file' ? active.directory : null;
}

export function activeClaudeCredentialStore(cliPath?: string): ClaudeCredentialStore | null {
  if (!active) return null;
  if (cliPath !== undefined && active.cliPath !== cliPath) return null;
  return active.store;
}

export function parseClaudeAuthStatus(result: {
  code: number;
  stdout: string;
  stderr: string;
}): AgentAuthStatus | null {
  try {
    const parsed = JSON.parse(result.stdout) as { loggedIn?: unknown };
    if (parsed.loggedIn === true) return 'authenticated';
    if (parsed.loggedIn === false) return 'unauthenticated';
  } catch {}
  const combined = `${result.stdout}\n${result.stderr}`.toLowerCase();
  if (combined.includes('not logged') || combined.includes('not signed')) return 'unauthenticated';
  if (result.code === 0 && combined.includes('logged')) return 'authenticated';
  return null;
}

async function runClaudeAuthStatus(
  cliPath: string,
  env: Record<string, string>
): Promise<AgentAuthStatus | null> {
  try {
    const spawnable = nodeAwareSpawn(cliPath, ['auth', 'status', '--json'], env);
    const { stdout, stderr } = await execFileAsync(spawnable.file, spawnable.args, {
      timeout: STATUS_TIMEOUT_MS,
      env: spawnable.env,
    });
    return parseClaudeAuthStatus({ code: 0, stdout, stderr });
  } catch (err) {
    const failure = err as { code?: unknown; stdout?: unknown; stderr?: unknown; killed?: unknown };
    if (failure.killed === true) return null;
    if (typeof failure.stdout !== 'string' && typeof failure.stderr !== 'string') return null;
    return parseClaudeAuthStatus({
      code: typeof failure.code === 'number' ? failure.code : 1,
      stdout: typeof failure.stdout === 'string' ? failure.stdout : '',
      stderr: typeof failure.stderr === 'string' ? failure.stderr : '',
    });
  }
}

async function resolve(
  cliPath: string,
  baseEnv: Record<string, string>
): Promise<ClaudeCredentialStoreResolution> {
  const systemAuth = await runClaudeAuthStatus(cliPath, baseEnv);
  if (systemAuth !== 'authenticated') {
    const directory = await claudeFileStoreDirectory();
    if (directory) {
      const fileAuth = await runClaudeAuthStatus(
        cliPath,
        withClaudeCredentialStore(baseEnv, directory)
      );
      if (fileAuth === 'authenticated') {
        active = { cliPath, store: 'file', directory };
        return { cliPath, store: 'file', auth: fileAuth };
      }
    }
  }
  active = { cliPath, store: 'system', directory: null };
  return { cliPath, store: 'system', auth: systemAuth };
}

export function resolveClaudeCredentialStore(
  cliPath: string,
  baseEnv: Record<string, string>
): Promise<ClaudeCredentialStoreResolution> {
  const inFlight = pending.get(cliPath);
  if (inFlight) return inFlight;
  const resolution = resolve(cliPath, baseEnv).finally(() => {
    pending.delete(cliPath);
  });
  pending.set(cliPath, resolution);
  return resolution;
}

export async function ensureClaudeCredentialStore(
  cliPath: string,
  baseEnv: Record<string, string>
): Promise<ClaudeCredentialStore> {
  const current = activeClaudeCredentialStore(cliPath);
  if (current) return current;
  return (await resolveClaudeCredentialStore(cliPath, baseEnv)).store;
}
