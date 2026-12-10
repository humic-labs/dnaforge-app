import { selectManagedSkills } from '../../shared/agent-capability-controls';
import type {
  AgentCapabilityControl,
  AgentCapabilitySnapshot,
  AgentManagedSkill,
} from '../../shared/agent-capability-controls';
import type { AgentTransport } from '../../shared/agent-runtime-ipc';

export interface NativeInstalledSkill {
  control: AgentCapabilityControl;
  snapshot: AgentCapabilitySnapshot;
}

export type InstalledSkillSourceKey = AgentTransport | 'dnaforge';

export interface InstalledSkillRow {
  key: string;
  name: string;
  description: string;
  enabled: boolean;
  toggleable: boolean;
  unavailableReason: string | null;
  managedSkill: AgentManagedSkill | null;
  nativeSkill: NativeInstalledSkill | null;
  runtimes: AgentTransport[];
  sourceKey: InstalledSkillSourceKey;
  sourceLabel: string;
}

const RUNTIME_ORDER: AgentTransport[] = ['codex-sdk', 'claude-agent-sdk'];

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
  providerSnapshots: readonly AgentCapabilitySnapshot[],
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
      nativeSkill: null,
      runtimes,
      sourceKey: skill.provider === 'all' ? 'dnaforge' : skill.provider,
      sourceLabel: skill.provider === 'all' ? 'DNAForge' : agentRuntimeLabel(skill.provider),
    })
  );

  for (const snapshot of providerSnapshots) {
    for (const control of snapshot.controls) {
      if (control.kind !== 'skill' || control.source?.startsWith('dnaforge-skill:')) continue;
      const policyDisabled = control.dnaforgePolicy?.enabled === false;
      const providerAvailable =
        control.availability.state === 'supported' && control.stages.invocable;
      rows.push({
        key: `native:${control.provider}:${control.id}`,
        name: control.label,
        description: control.description,
        enabled: providerAvailable && !policyDisabled,
        toggleable: policyDisabled || providerAvailable,
        unavailableReason:
          !policyDisabled && !providerAvailable
            ? (control.availability.reason ?? 'Enable this skill in its CLI before using it here.')
            : null,
        managedSkill: null,
        nativeSkill: { control, snapshot },
        runtimes: [control.provider],
        sourceKey: control.provider,
        sourceLabel: agentRuntimeLabel(control.provider),
      });
    }
  }

  return rows.sort(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      Number(Boolean(right.managedSkill)) - Number(Boolean(left.managedSkill)) ||
      left.sourceLabel.localeCompare(right.sourceLabel)
  );
}
