import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';

import { detectClaudeCode as defaultDetectClaudeCode } from '../agent-sdk/detect';
import { claudeCliEnv, claudeSystemStoreEnv } from '../agent-sdk/subprocess-env';
import { ensureClaudeCredentialStore } from '../agent-sdk/claude-credential-store';

const SAFE_PLUGIN_ID = /^[A-Za-z0-9][A-Za-z0-9._@:/-]{0,159}$/;

function validPluginId(pluginId: string): boolean {
  return SAFE_PLUGIN_ID.test(pluginId) && !pluginId.includes('..');
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.map(record).filter((entry): entry is Record<string, unknown> => entry !== null)
    : [];
}

function safeText(value: unknown, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized && normalized.length <= 500 ? normalized : fallback;
}

function optionalText(value: unknown): string | null {
  const normalized = safeText(value);
  return normalized || null;
}

interface ClaudeCliRunner {
  (binaryPath: string, args: string[], cwd: string | null): Promise<string>;
}

export interface ClaudeCapabilityOperationDependencies {
  detectClaudeCode?: typeof defaultDetectClaudeCode;
  runCli?: ClaudeCliRunner;
}

export interface ClaudePluginCatalog {
  installed: Record<string, unknown>[];
  available: Record<string, unknown>[];
}

async function runClaudeCli(
  binaryPath: string,
  args: string[],
  cwd: string | null
): Promise<string> {
  await ensureClaudeCredentialStore(binaryPath, claudeSystemStoreEnv());
  return new Promise((resolve, reject) => {
    execFile(
      binaryPath,
      args,
      {
        ...(cwd ? { cwd } : {}),
        env: claudeCliEnv(),
        encoding: 'utf8',
        timeout: 20_000,
        maxBuffer: 12_000_000,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve(stdout);
          return;
        }
        const detail = safeText(stderr) || safeText(stdout) || 'Claude plugin command failed.';
        reject(new Error(detail));
      }
    );
  });
}

export async function listClaudePluginCatalog(
  binaryPath: string,
  cwd: string | null,
  runCli: ClaudeCliRunner = runClaudeCli
): Promise<ClaudePluginCatalog> {
  const output = await runCli(binaryPath, ['plugin', 'list', '--available', '--json'], cwd);
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error('Claude returned an invalid plugin catalog.');
  }
  const catalog = record(parsed);
  if (!catalog) throw new Error('Claude returned an invalid plugin catalog.');
  return {
    installed: records(catalog.installed),
    available: records(catalog.available),
  };
}

export function relevantClaudeInstalledPlugins(
  installed: readonly Record<string, unknown>[],
  cwd: string | null
): Record<string, unknown>[] {
  const relevant = installed.filter((plugin) => {
    const scope = plugin.scope;
    if (scope === 'user') return true;
    return (
      (scope === 'project' || scope === 'local') &&
      cwd !== null &&
      optionalText(plugin.projectPath) === cwd
    );
  });
  const rank = (plugin: Record<string, unknown>): number =>
    plugin.scope === 'local' ? 3 : plugin.scope === 'project' ? 2 : 1;
  const selected = new Map<string, Record<string, unknown>>();
  for (const plugin of relevant) {
    const id = optionalText(plugin.id);
    if (!id || !validPluginId(id)) continue;
    const current = selected.get(id);
    if (!current || rank(plugin) > rank(current)) selected.set(id, plugin);
  }
  return [...selected.values()];
}

interface ResolvedClaudePlugin {
  id: string;
  installed: Record<string, unknown> | null;
  available: Record<string, unknown> | null;
  scope: 'user' | 'project' | 'local';
}

async function withClaudePlugin<T>(
  pluginId: string,
  cwd: string | null,
  dependencies: ClaudeCapabilityOperationDependencies,
  operation: (
    plugin: ResolvedClaudePlugin,
    binaryPath: string,
    runCli: ClaudeCliRunner
  ) => Promise<T>
): Promise<T> {
  if (!validPluginId(pluginId)) throw new Error('Invalid Claude plugin id.');
  const detection = await (dependencies.detectClaudeCode ?? defaultDetectClaudeCode)();
  if (!detection.path) throw new Error('Claude Code is not installed.');
  if (detection.auth === 'unauthenticated') throw new Error('Sign in to Claude Code first.');
  const runner = dependencies.runCli ?? runClaudeCli;
  const catalog = await listClaudePluginCatalog(detection.path, cwd, runner);
  const installed =
    relevantClaudeInstalledPlugins(catalog.installed, cwd).find(
      (candidate) => optionalText(candidate.id) === pluginId
    ) ?? null;
  const available =
    catalog.available.find((candidate) => optionalText(candidate.pluginId) === pluginId) ?? null;
  if (!installed && !available) throw new Error('The selected Claude plugin no longer exists.');
  const rawScope = installed?.scope;
  const scope =
    rawScope === 'user' || rawScope === 'project' || rawScope === 'local'
      ? rawScope
      : cwd
        ? 'local'
        : 'user';
  return operation({ id: pluginId, installed, available, scope }, detection.path, runner);
}

export function resolveClaudePluginInstallPath(
  pluginId: string,
  workspacePath: string | null,
  dependencies: ClaudeCapabilityOperationDependencies = {}
): Promise<string> {
  return withClaudePlugin(pluginId, workspacePath, dependencies, async (plugin) => {
    const installPath = optionalText(plugin.installed?.installPath);
    if (!installPath || !isAbsolute(installPath) || plugin.installed?.enabled === false) {
      throw new Error('Enable the Claude plugin before selecting it for a turn.');
    }
    if (Array.isArray(plugin.installed?.errors) && plugin.installed.errors.length > 0) {
      throw new Error('Claude reported load errors for the selected plugin.');
    }
    return installPath;
  });
}
