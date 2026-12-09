// @vitest-environment node

import { describe, expect, it } from 'vitest';

import type { AgentManagedSkill } from '../../shared/agent-capability-controls';
import { buildInstalledSkillRows, RUNTIME_ORDER } from './skill-library-model';

const managedSkill: AgentManagedSkill = {
  id: 'managed-sequence-audit',
  name: 'sequence-audit',
  description: 'Audit a biological sequence.',
  instructions: 'Inspect every sequence region.',
  provider: 'all',
  scope: 'global',
  workspacePath: null,
  directoryPath: '/dnaforge/skills/sequence-audit',
  enabled: true,
  hasSupportingFiles: false,
  origin: 'catalog',
  source: {
    packId: 'bioconductor',
    packName: 'Bioconductor AI Agent Skills',
    publisher: 'Bioconductor',
    repositoryUrl: 'https://github.com/Bioconductor/ai-agent-skills',
    skillPath: 'skills/sequence-audit',
    revision: 'a'.repeat(40),
    version: '1.0.0',
    license: 'MIT',
    additionalLicenses: [],
    compatibility: null,
  },
  contentDigest: 'b'.repeat(64),
  createdAt: 1,
  updatedAt: 1,
};

describe('buildInstalledSkillRows', () => {
  it('uses shared scope/host precedence while showing disabled winners and their actual host coverage', () => {
    const disabled = {
      ...managedSkill,
      id: 'workspace-disabled',
      scope: 'workspace' as const,
      workspacePath: '/a',
      enabled: false,
    };
    const codex = {
      ...disabled,
      id: 'workspace-codex',
      provider: 'codex-sdk' as const,
      enabled: true,
    };
    const rows = buildInstalledSkillRows([managedSkill, disabled, codex], '/a');
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.managedSkill.id === disabled.id)).toMatchObject({
      enabled: false,
      runtimes: ['claude-agent-sdk'],
    });
    expect(rows.find((row) => row.managedSkill.id === codex.id)).toMatchObject({
      enabled: true,
      runtimes: ['codex-sdk'],
    });
    expect(buildInstalledSkillRows([managedSkill, disabled], '/b')[0].managedSkill.id).toBe(
      managedSkill.id
    );
  });

  it('covers all configured runtimes for a universal managed skill', () => {
    const rows = buildInstalledSkillRows([managedSkill]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'sequence-audit',
      enabled: true,
      managedSkill,
      runtimes: [...RUNTIME_ORDER],
      sourceKey: 'dnaforge',
      sourceLabel: 'DNAForge',
    });
  });

  it('preserves the CLI association for same-named managed skills', () => {
    const codexSkill = {
      ...managedSkill,
      id: 'managed-codex-sequence-audit',
      provider: 'codex-sdk' as const,
    };
    const claudeSkill = {
      ...managedSkill,
      id: 'managed-claude-sequence-audit',
      provider: 'claude-agent-sdk' as const,
      updatedAt: 2,
    };

    const rows = buildInstalledSkillRows([codexSkill, claudeSkill]);

    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'app:codex-sdk:sequence-audit',
          managedSkill: codexSkill,
          runtimes: ['codex-sdk'],
          sourceKey: 'codex-sdk',
          sourceLabel: 'Codex',
        }),
        expect.objectContaining({
          key: 'app:claude-agent-sdk:sequence-audit',
          managedSkill: claudeSkill,
          runtimes: ['claude-agent-sdk'],
          sourceKey: 'claude-agent-sdk',
          sourceLabel: 'Claude Code',
        }),
      ])
    );
  });

  it('uses the workspace app copy as the effective canonical row', () => {
    const workspaceSkill = {
      ...managedSkill,
      id: 'workspace-sequence-audit',
      scope: 'workspace' as const,
      workspacePath: '/workspace',
      enabled: false,
      updatedAt: 2,
    };
    const [row] = buildInstalledSkillRows([managedSkill, workspaceSkill], '/workspace');

    expect(row.managedSkill.id).toBe('workspace-sequence-audit');
    expect(row.enabled).toBe(false);
  });
});
