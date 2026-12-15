import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_ELECTRON_E2E_API_PORT = 8099;
const WORKTREE_E2E_PORT_OFFSET = 1000;

interface ElectronE2eApiPortInputs {
  readonly env: NodeJS.ProcessEnv;
  readonly worktreeEnvText?: string;
}

function apiPortFromEnvText(text: string | undefined): string | undefined {
  return text?.match(/^API_PORT\s*=\s*(\d+)\s*$/mu)?.[1];
}

function requireValidPort(rawPort: string, source: string): number {
  if (!/^\d{1,5}$/u.test(rawPort)) {
    throw new Error(`Invalid Electron E2E API port from ${source}: ${rawPort}`);
  }
  const port = Number(rawPort);
  if (port < 1024 || port > 65_535) {
    throw new Error(`Invalid Electron E2E API port from ${source}: ${rawPort}`);
  }
  return port;
}

export function resolveElectronE2eApiPort({
  env,
  worktreeEnvText,
}: ElectronE2eApiPortInputs): string {
  const explicit = env.ELECTRON_E2E_API_PORT?.trim() || env.WAYPOINT_E2E_API_PORT?.trim();
  if (explicit) return String(requireValidPort(explicit, 'explicit E2E override'));

  const worktreePort = apiPortFromEnvText(worktreeEnvText);
  const inheritedPort = env.API_PORT?.trim();
  const basePort = worktreePort
    ? requireValidPort(worktreePort, 'worktree .env.local')
    : inheritedPort
      ? requireValidPort(inheritedPort, 'inherited API_PORT')
      : null;
  if (basePort === null) return String(DEFAULT_ELECTRON_E2E_API_PORT);

  const isolatedPort = basePort + WORKTREE_E2E_PORT_OFFSET;
  if (isolatedPort > 65_535) {
    throw new Error(
      `Electron E2E API port derived from ${basePort} exceeds 65535 after the ` +
        `${WORKTREE_E2E_PORT_OFFSET}-port isolation offset`
    );
  }
  return String(isolatedPort);
}

const worktreeEnvPath = join(__dirname, '../../../.env.local');
const worktreeEnvText = existsSync(worktreeEnvPath)
  ? readFileSync(worktreeEnvPath, 'utf8')
  : undefined;

export const ELECTRON_E2E_API_PORT = resolveElectronE2eApiPort({
  env: process.env,
  worktreeEnvText,
});
