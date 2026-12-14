import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, type Page } from '@playwright/test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { AgentMcpServerLaunchShape } from '../../../apps/desktop/src/shared/agent-runtime-ipc';
import { API_DIR } from './electron-application-paths';
import { useStdioClient as withStdioClient } from './mcp-client-lifecycle';

interface DevMcpStdioOptions {
  apiUrl: string;
  sessionToken: string;
  agentIdentity: string;
  capabilities: readonly string[];
  turnId?: string;
  repoRoot?: string;
}

interface DevMcpStdioEntrypoint {
  command: string;
  args: [string, '--mcp-stdio'];
  cwd: string;
}

function resolveDevPython(apiDir: string): string {
  const candidates =
    process.platform === 'win32'
      ? [
          join(apiDir, '.venv', 'Scripts', 'python.exe'),
          join(apiDir, '.venv', 'Scripts', 'python3.exe'),
        ]
      : [join(apiDir, '.venv', 'bin', 'python3'), join(apiDir, '.venv', 'bin', 'python')];
  const python = candidates.find(existsSync);
  if (!python) {
    throw new Error(
      `DNAForge API Python environment is missing. Checked: ${candidates.join(', ')}. ` +
        'Run apps/api setup before the Electron E2E suite.'
    );
  }
  return python;
}

export function resolveDevMcpStdioEntrypoint(repoRoot?: string): DevMcpStdioEntrypoint {
  const apiDir = repoRoot === undefined ? API_DIR : resolve(repoRoot, 'apps/api');
  const runServer = join(apiDir, 'run_server.py');
  if (!existsSync(runServer)) {
    throw new Error(`DNAForge MCP entrypoint is missing: ${runServer}`);
  }
  return {
    command: resolveDevPython(apiDir),
    args: [runServer, '--mcp-stdio'],
    cwd: apiDir,
  };
}

const probedEntrypoints = new Set<string>();

export function assertDevMcpStdioLaunchAvailable(repoRoot?: string): void {
  const entrypoint = resolveDevMcpStdioEntrypoint(repoRoot);
  const probeKey = `${entrypoint.command}\0${entrypoint.args[0]}`;
  if (probedEntrypoints.has(probeKey)) return;

  const probe = spawnSync(entrypoint.command, entrypoint.args, {
    cwd: entrypoint.cwd,
    encoding: 'utf8',
    input: '',
    timeout: 20_000,
  });
  const output = `${probe.stdout || ''}\n${probe.stderr || ''}`;
  if (probe.error || probe.status !== 0) {
    throw new Error(
      `DNAForge dev sidecar must import and enter --mcp-stdio before the test. ` +
        `status=${String(probe.status)} error=${probe.error?.message ?? 'none'} ` +
        `output=${output.trim() || '<empty>'}`
    );
  }
  probedEntrypoints.add(probeKey);
}

export function createDevMcpStdioTransport(options: DevMcpStdioOptions): StdioClientTransport {
  const entrypoint = resolveDevMcpStdioEntrypoint(options.repoRoot);
  return new StdioClientTransport({
    command: entrypoint.command,
    args: entrypoint.args,
    cwd: entrypoint.cwd,
    env: {
      DNAFORGE_API_URL: options.apiUrl,
      DNAFORGE_MCP_SESSION_TOKEN: options.sessionToken,
      DNAFORGE_MCP_AGENT_IDENTITY: options.agentIdentity,
      DNAFORGE_MCP_GRANT_CAPABILITIES: JSON.stringify(options.capabilities),
      ...(options.turnId ? { DNAFORGE_MCP_TURN_ID: options.turnId } : {}),
    },
  });
}

export async function createElectronMcpStdioTransport(
  page: Page,
  options: { sessionAuthority?: 'managed' | 'snapshot' } = {}
): Promise<StdioClientTransport> {
  let launch: AgentMcpServerLaunchShape | undefined;
  await expect
    .poll(
      async () => {
        try {
          launch = await page.evaluate(async () => {
            const probe = (
              window as unknown as {
                electronAPI?: {
                  agentSdk?: {
                    getMcpBridgeLaunchForTest?: () => Promise<AgentMcpServerLaunchShape>;
                  };
                };
              }
            ).electronAPI?.agentSdk?.getMcpBridgeLaunchForTest;
            if (!probe) {
              throw new Error('Disposable Electron MCP bridge probe is unavailable.');
            }
            return probe();
          });
          return true;
        } catch (error) {
          if (
            error instanceof Error &&
            error.message.includes('Electron main has no active CLI MCP bridge provider.')
          ) {
            return false;
          }
          throw error;
        }
      },
      { timeout: 30_000, message: 'Electron main must install its real CLI MCP bridge provider.' }
    )
    .toBe(true);
  if (!launch) throw new Error('Electron main did not return its CLI MCP bridge launch.');
  if (launch.serverName !== 'dnaforge') {
    throw new Error(`Unexpected Electron MCP server name: ${launch.serverName}`);
  }
  return new StdioClientTransport({
    command: launch.command,
    args: launch.args,
    env: {
      ...launch.env,
      ...(options.sessionAuthority === 'snapshot'
        ? { DNAFORGE_MCP_SESSION_AUTHORITY_PATH: '', DNAFORGE_MCP_SESSION_AUTHORITY_OWNER: '' }
        : {}),
    },
  });
}

export async function withLocalMcpGrant(
  page: Page,
  client: Client,
  run: () => Promise<void>,
  options: { label: string; scopes?: readonly string[] }
): Promise<void> {
  const apiUrl = await page.evaluate(() => window.electronAPI.config.getApiUrl());
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
      timeout: 30_000,
    })
    .toBe('ready');
  await expect
    .poll(
      async () =>
        page.evaluate(async (url) => {
          try {
            return (await fetch(`${url}/agent-grants`)).ok;
          } catch {
            return false;
          }
        }, apiUrl),
      { timeout: 30_000 }
    )
    .toBe(true);
  const grant = await page.evaluate(
    async ({ apiUrl, label, scopes }) => {
      const route = scopes ? 'api-keys' : 'local-mcp';
      const response = await fetch(`${apiUrl}/agent-grants/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label, ...(scopes ? { scopes } : {}) }),
      });
      if (!response.ok) throw new Error(`Local MCP grant creation failed: ${response.status}`);
      return response.json() as Promise<{ ok: boolean; apiKey: string; grant: { id: string } }>;
    },
    { apiUrl, label: options.label, scopes: options.scopes }
  );
  if (!grant.ok || !grant.apiKey || !grant.grant?.id)
    throw new Error('Local MCP grant creation returned no usable credential.');
  const entrypoint = resolveDevMcpStdioEntrypoint();
  try {
    return await withStdioClient(
      client,
      new StdioClientTransport({
        command: entrypoint.command,
        args: entrypoint.args,
        cwd: entrypoint.cwd,
        env: { DNAFORGE_API_URL: apiUrl, DNAFORGE_MCP_API_KEY: grant.apiKey },
      }),
      run,
      options
    );
  } finally {
    await page.evaluate(
      async ({ apiUrl, id }) => {
        const response = await fetch(`${apiUrl}/agent-grants/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        if (!response.ok) throw new Error(`Local MCP grant revocation failed: ${response.status}`);
      },
      { apiUrl, id: grant.grant.id }
    );
  }
}
