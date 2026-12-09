import { describe, expect, it, vi } from 'vitest';

import {
  resolveClaudePluginInstallPath,
  relevantClaudeInstalledPlugins,
  type ClaudeCapabilityOperationDependencies,
} from './provider-operations';

function claudeDependencies(catalog: unknown): {
  deps: ClaudeCapabilityOperationDependencies;
  runCli: ReturnType<typeof vi.fn>;
} {
  const runCli = vi.fn().mockResolvedValueOnce(JSON.stringify(catalog)).mockResolvedValue('');
  return {
    runCli,
    deps: {
      detectClaudeCode: vi.fn().mockResolvedValue({
        cli: 'installed',
        path: '/test/claude',
        auth: 'authenticated',
      }),
      runCli,
    },
  };
}

describe('provider capability operations', () => {
  it('keeps user plugins and only the current workspace Claude plugin instance', () => {
    expect(
      relevantClaudeInstalledPlugins(
        [
          { id: 'shared@official', scope: 'user' },
          { id: 'feature@official', scope: 'local', projectPath: '/workspace' },
          { id: 'other@official', scope: 'local', projectPath: '/other' },
        ],
        '/workspace'
      ).map((plugin) => plugin.id)
    ).toEqual(['shared@official', 'feature@official']);
  });

  it('refuses a relative Claude plugin path for a selected turn', async () => {
    const operation = claudeDependencies({
      installed: [
        {
          id: 'feature@official',
          scope: 'local',
          enabled: true,
          projectPath: '/workspace',
          installPath: 'relative/plugin',
        },
      ],
      available: [{ pluginId: 'feature@official' }],
    });

    await expect(
      resolveClaudePluginInstallPath('feature@official', '/workspace', operation.deps)
    ).rejects.toThrow('Enable the Claude plugin');
  });
});
