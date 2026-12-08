import { describe, expect, it, vi } from 'vitest';

import {
  grokPluginControlId,
  resolveClaudePluginInstallPath,
  resolveGrokPluginInstallPath,
  resolveGrokSkillSourcePath,
  resolveGrokSkillSourcePaths,
  relevantClaudeInstalledPlugins,
  type ClaudeCapabilityOperationDependencies,
  type GrokCapabilityCatalog,
  type GrokCapabilityOperationDependencies,
} from './provider-operations';

function grokDependencies(catalog: GrokCapabilityCatalog): {
  deps: GrokCapabilityOperationDependencies;
  runCli: ReturnType<typeof vi.fn>;
} {
  const runCli = vi.fn(async (_binaryPath: string, args: string[]) => {
    const command = args.join(' ');
    if (command.endsWith('inspect --json')) return JSON.stringify(catalog.inspection);
    if (command.endsWith('plugin list --json')) return JSON.stringify(catalog.installed);
    if (command.endsWith('plugin list --available --json')) {
      return JSON.stringify([...catalog.installed, ...catalog.available]);
    }
    return '';
  });
  return {
    runCli,
    deps: {
      detectGrok: vi.fn().mockResolvedValue({
        cli: 'installed',
        path: '/test/grok',
        auth: 'authenticated',
      }),
      runCli,
    },
  };
}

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
  it('gives same-name Grok marketplace plugins distinct stable control ids', () => {
    const official = grokPluginControlId({ name: 'laboratory', marketplace: 'xAI Official' });
    const internal = grokPluginControlId({ name: 'laboratory', marketplace: 'Internal Tools' });

    expect(official).toMatch(/^laboratory@[a-f0-9]{12}$/);
    expect(internal).toMatch(/^laboratory@[a-f0-9]{12}$/);
    expect(official).not.toBe(internal);
  });

  it('keeps Grok marketplace control ids valid for maximum-length native names', () => {
    const id = grokPluginControlId({ name: `a${'b'.repeat(159)}`, marketplace: 'Official' });

    expect(id).toMatch(/^grok-plugin-[a-f0-9]{32}$/);
    expect(id).toHaveLength(44);
  });

  it('resolves only enabled absolute Grok plugin and skill paths for a selected turn', async () => {
    const catalog: GrokCapabilityCatalog = {
      installed: [
        {
          status: 'installed',
          name: 'laboratory',
          marketplace: 'xAI Official',
          path: '/plugins/laboratory-repo',
        },
      ],
      available: [],
      inspection: {
        plugins: [
          {
            name: 'laboratory',
            path: '/plugins/laboratory-repo/plugins/laboratory',
            enabled: true,
          },
        ],
        skills: [
          {
            name: 'review-sequence',
            description: 'Review a sequence.',
            userInvocable: true,
            source: { type: 'project', path: '/skills/review-sequence/SKILL.md' },
          },
        ],
      },
    };
    const plugin = grokDependencies(catalog);
    await expect(
      resolveGrokPluginInstallPath(
        grokPluginControlId(catalog.installed[0])!,
        '/workspace',
        plugin.deps
      )
    ).resolves.toBe('/plugins/laboratory-repo/plugins/laboratory');

    const skill = grokDependencies(catalog);
    await expect(
      resolveGrokSkillSourcePath('review-sequence', '/workspace', skill.deps)
    ).resolves.toBe('/skills/review-sequence/SKILL.md');

    const skillSet = grokDependencies({
      ...catalog,
      inspection: {
        ...catalog.inspection,
        skills: [
          ...(Array.isArray(catalog.inspection.skills) ? catalog.inspection.skills : []),
          {
            name: 'search-sequences',
            description: 'Search sequences.',
            userInvocable: true,
            source: { type: 'user', path: '/skills/search-sequences/SKILL.md' },
          },
        ],
      },
    });
    await expect(
      resolveGrokSkillSourcePaths(
        ['review-sequence', 'search-sequences'],
        '/workspace',
        skillSet.deps
      )
    ).resolves.toEqual([
      { nativeId: 'review-sequence', sourcePath: '/skills/review-sequence/SKILL.md' },
      { nativeId: 'search-sequences', sourcePath: '/skills/search-sequences/SKILL.md' },
    ]);
    expect(skillSet.runCli).toHaveBeenCalledTimes(3);
  });

  it('refuses Grok plugin paths that are uninspected, disabled, ambiguous, or outside the install root', async () => {
    const installed = {
      status: 'installed',
      name: 'laboratory',
      marketplace: 'xAI Official',
      path: '/plugins/laboratory-repo',
    };
    const pluginId = grokPluginControlId(installed)!;
    for (const plugins of [
      [],
      [{ name: 'laboratory', path: '/plugins/laboratory-repo/plugin', enabled: false }],
      [
        { name: 'laboratory', path: '/plugins/laboratory-repo/one', enabled: true },
        { name: 'laboratory', path: '/plugins/laboratory-repo/two', enabled: true },
      ],
      [{ name: 'laboratory', path: '/plugins/laboratory-repository/escape', enabled: true }],
    ]) {
      const operation = grokDependencies({
        installed: [installed],
        available: [],
        inspection: { skills: [], plugins },
      });
      await expect(
        resolveGrokPluginInstallPath(pluginId, '/workspace', operation.deps)
      ).rejects.toThrow('Enable the Grok plugin');
    }
  });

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
