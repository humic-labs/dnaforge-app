import { describe, expect, it } from 'vitest';

import { mapClaudeCommands, mapClaudePlugins, mapCodexCatalog } from './provider-adapters';

describe('agent capability provider adapters', () => {
  it('maps Claude supported commands without treating their argument hint as instructions', () => {
    expect(
      mapClaudeCommands([
        {
          name: 'review',
          description: 'Review the current changes.',
          argumentHint: '<focus>',
          aliases: ['inspect'],
        },
      ])
    ).toMatchObject([
      {
        nativeId: 'review',
        kind: 'command',
        label: '/review',
        description: 'Review the current changes. Arguments: <focus>',
        source: 'claude-supportedCommands',
      },
    ]);
  });

  it('separates Claude skills and filters installed plugins to the active workspace', () => {
    expect(
      mapClaudeCommands(
        [
          { name: 'review', description: 'Review changes.' },
          { name: 'tdd', description: 'Write a failing test first.' },
        ],
        ['tdd']
      )
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'command', nativeId: 'review', label: '/review' }),
        expect.objectContaining({ kind: 'skill', nativeId: 'tdd', label: 'tdd' }),
      ])
    );

    const plugins = mapClaudePlugins(
      {
        installed: [
          {
            id: 'feature-dev@official',
            scope: 'local',
            enabled: true,
            version: '2.0.0',
            projectPath: '/workspace',
          },
          {
            id: 'wrong-worktree@official',
            scope: 'local',
            enabled: true,
            projectPath: '/other-worktree',
          },
          {
            id: 'broken@local',
            scope: 'user',
            enabled: true,
            errors: ['load failed'],
          },
        ],
        available: [
          {
            pluginId: 'feature-dev@official',
            name: 'Feature development',
            description: 'Build features.',
            marketplaceName: 'official',
          },
          {
            pluginId: 'available@official',
            name: 'Available plugin',
            description: 'Available to install.',
            marketplaceName: 'official',
          },
        ],
      },
      '/workspace'
    );

    expect(plugins.map((plugin) => plugin.nativeId)).toEqual([
      'feature-dev@official',
      'broken@local',
      'available@official',
    ]);
    expect(plugins[0]).toMatchObject({
      availability: { state: 'supported' },
      stages: { invocable: true },
      providerPlugin: {
        installed: true,
        enabled: true,
        scope: 'local',
        toggleable: true,
        updatable: true,
      },
    });
    expect(plugins[1]).toMatchObject({
      availability: { state: 'disabled-by-policy', reason: 'Claude reported 1 plugin load error.' },
    });
    expect(plugins[2]).toMatchObject({
      providerPlugin: { installed: false, enabled: false, installable: true, updatable: false },
    });
  });

  it('keeps long Claude marketplace descriptions inside the shared descriptor limit', () => {
    const [plugin] = mapClaudePlugins(
      {
        installed: [],
        available: [
          {
            pluginId: 'verbose@official',
            name: 'Verbose plugin',
            description: 'x'.repeat(800),
            marketplaceName: 'official',
          },
        ],
      },
      '/workspace'
    );

    expect(plugin.description).toHaveLength(480);
    expect(plugin.description.endsWith('\u2026')).toBe(true);
  });

  it('maps Codex skills, manageable plugins, and threads as separate control kinds', () => {
    const controls = mapCodexCatalog({
      skills: {
        data: [
          {
            cwd: '/workspace',
            errors: [],
            skills: [
              {
                name: 'tdd',
                description: 'Test first.',
                path: '/private/skill/path',
                scope: 'repo',
                enabled: true,
              },
            ],
          },
        ],
      },
      plugins: {
        marketplaces: [
          {
            name: 'local',
            plugins: [
              {
                id: 'laboratory-tools',
                name: 'Laboratory tools',
                installed: true,
                enabled: false,
                version: '1.3.0',
                localVersion: '1.2.0',
                installPolicy: 'AVAILABLE',
                availability: 'AVAILABLE',
              },
              {
                id: 'sequence-search',
                name: 'Sequence search',
                installed: false,
                enabled: false,
                version: '2.0.0',
                installPolicy: 'AVAILABLE',
                availability: 'AVAILABLE',
              },
            ],
          },
        ],
      },
      memoryResetSupported: true,
    });

    expect(controls.map((control) => [control.kind, control.nativeId])).toEqual([
      ['skill', 'tdd'],
      ['plugin', 'laboratory-tools'],
      ['plugin', 'sequence-search'],
      ['memory', 'reset'],
    ]);
    expect(controls[0]).toMatchObject({
      detailSourcePath: '/private/skill/path/SKILL.md',
    });
    expect(controls[1].availability.state).toBe('disabled-by-policy');
    expect(controls[1].providerPlugin).toEqual({
      installed: true,
      updateAvailable: true,
      installable: true,
      removable: true,
      marketplace: 'local',
    });
    expect(controls[2].providerPlugin).toEqual({
      installed: false,
      updateAvailable: false,
      installable: true,
      removable: false,
      marketplace: 'local',
    });
    expect(controls[3]).toMatchObject({
      source: 'codex-memory-reset',
      stages: { invocable: false },
    });
  });
});
