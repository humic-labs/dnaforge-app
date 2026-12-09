import { selectManagedSkills } from '../../shared/agent-capability-controls';
import type { AgentManagedSkill } from '../../shared/agent-capability-controls';
import type { AgentTransport } from '../../shared/agent-runtime-ipc';

export type InstalledSkillSourceKey = AgentTransport | 'dnaforge';

export interface InstalledSkillRow {
  key: string;
  name: string;
  description: string;
  enabled: boolean;
  toggleable: boolean;
  unavailableReason: string | null;
  managedSkill: AgentManagedSkill;
  runtimes: AgentTransport[];
  sourceKey: InstalledSkillSourceKey;
  sourceLabel: string;
}

export const RUNTIME_ORDER: readonly AgentTransport[] = ['codex-sdk', 'claude-agent-sdk'];

export function agentRuntimeLabel(provider: AgentTransport): string {
  if (provider === 'codex-sdk') return 'Codex';
  return 'Claude Code';
}

function canonicalSkillName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^[$/]+/u, '');
}

export function buildInstalledSkillRows(
  managedSkills: readonly AgentManagedSkill[],
  workspacePath?: string | null
): InstalledSkillRow[] {
  const effectiveManagedSkills = new Map<
    string,
    { skill: AgentManagedSkill; runtimes: AgentTransport[] }
  >();
  for (const provider of RUNTIME_ORDER) {
    for (const skill of selectManagedSkills(managedSkills, provider, workspacePath)) {
      const key = `${skill.provider}:${canonicalSkillName(skill.name)}`;
      const row = effectiveManagedSkills.get(key) ?? { skill, runtimes: [] };
      row.runtimes.push(provider);
      effectiveManagedSkills.set(key, row);
    }
  }
  const rows: InstalledSkillRow[] = [...effectiveManagedSkills.entries()].map(
    ([key, { skill, runtimes }]) => ({
      key: `app:${key}`,
      name: skill.name,
      description: skill.description,
      enabled: skill.enabled,
      toggleable: true,
      unavailableReason: null,
      managedSkill: skill,
      runtimes,
      sourceKey: skill.provider === 'all' ? 'dnaforge' : skill.provider,
      sourceLabel: skill.provider === 'all' ? 'DNAForge' : agentRuntimeLabel(skill.provider),
    })
  );

  return rows.sort(
    (left, right) =>
      left.name.localeCompare(right.name) || left.sourceLabel.localeCompare(right.sourceLabel)
  );
}
