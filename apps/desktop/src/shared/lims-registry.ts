import type {
  DnaSequenceRef,
  LimsEntity,
  LimsLink,
  LimsRegistryLinkedEntitySummary,
  LimsRegistrySort,
  LimsRegistrySummary,
} from '@waypoint/scientific-artifacts/shared/lims';

export const LIMS_ENTITY_QUERY_HARD_MAX = 50_000;

export function startOfDayMs(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function endOfDayMs(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

export interface RegistrySortKey {
  name: string;
  id: string;
  updatedAt: number;
  kind: string;
  registrationStatus: string;
  registryId: string | null;
}

export function compareRegistryIds(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function compareRegistrySummaries(
  a: RegistrySortKey,
  b: RegistrySortKey,
  sort: LimsRegistrySort
): number {
  const tie = a.id.localeCompare(b.id);
  switch (sort) {
    case 'name_asc':
      return a.name.localeCompare(b.name) || tie;
    case 'name_desc':
      return b.name.localeCompare(a.name) || tie;
    case 'kind_asc':
      return a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name) || tie;
    case 'kind_desc':
      return b.kind.localeCompare(a.kind) || a.name.localeCompare(b.name) || tie;
    case 'status_asc':
      return (
        a.registrationStatus.localeCompare(b.registrationStatus) ||
        a.name.localeCompare(b.name) ||
        tie
      );
    case 'status_desc':
      return (
        b.registrationStatus.localeCompare(a.registrationStatus) ||
        a.name.localeCompare(b.name) ||
        tie
      );
    case 'registry_id_asc':
      return compareRegistryIds(a.registryId, b.registryId) || tie;
    case 'registry_id_desc':
      return compareRegistryIds(b.registryId, a.registryId) || tie;
    case 'updated_asc':
      return a.updatedAt - b.updatedAt || tie;
    case 'updated_desc':
    default:
      return b.updatedAt - a.updatedAt || tie;
  }
}

export function entitySequenceSearchText(entity: LimsEntity): string {
  const sequence = entity.fields.sequence as DnaSequenceRef | undefined;
  if (!sequence) return '';
  if (sequence.mode === 'inline') return sequence.bases ?? '';
  if (sequence.mode === 'file') {
    return [sequence.sourceFormat, sequence.topology].filter(Boolean).join(' ');
  }
  return '';
}

export function registrySequenceSummary(
  sequence: DnaSequenceRef | undefined
): LimsRegistrySummary['sequenceSummary'] {
  return sequence?.mode === 'file'
    ? {
        topology: sequence.topology,
        length: sequence.length,
        sourceFormat: sequence.sourceFormat,
        contentHash: sequence.contentHash,
        fileContentHash: sequence.fileContentHash,
        normalizedSequenceHash: sequence.normalizedSequenceHash,
      }
    : sequence?.mode === 'inline'
      ? {
          topology: sequence.topology,
          length: sequence.length,
          inlineBases: sequence.bases,
          contentHash: sequence.contentHash,
        }
      : undefined;
}

export function registryLinkSummary(
  links: { outgoing: LimsLink[]; incoming: LimsLink[] },
  nameOf: (entityId: string) => string
): LimsRegistrySummary['linkSummary'] {
  const notable = [
    ...links.incoming.map((link) => ({
      type: link.type,
      label: nameOf(link.fromEntityId),
      entityId: link.fromEntityId,
    })),
    ...links.outgoing.map((link) => ({
      type: link.type,
      label: nameOf(link.toEntityId),
      entityId: link.toEntityId,
    })),
  ]
    .sort((a, b) => a.type.localeCompare(b.type) || a.label.localeCompare(b.label))
    .slice(0, 8);

  return {
    outgoingCount: links.outgoing.length,
    incomingCount: links.incoming.length,
    notable,
  };
}

export function linkedEntitySummary(entity: LimsEntity): LimsRegistryLinkedEntitySummary['entity'] {
  return {
    id: entity.id,
    kind: entity.kind,
    name: entity.name,
    registrationStatus: entity.registrationStatus,
    domainStatus: entity.domainStatus,
  };
}

export function registryProjectFacets(
  entities: readonly LimsEntity[],
  projects: readonly { id: number; name: string }[]
) {
  const projectCounts = new Map<number, number>();
  for (const entity of entities) {
    if (entity.workspaceId !== null) {
      projectCounts.set(entity.workspaceId, (projectCounts.get(entity.workspaceId) ?? 0) + 1);
    }
  }
  return projects
    .filter((project) => projectCounts.has(project.id))
    .map((project) => ({
      workspaceId: project.id,
      name: project.name,
      count: projectCounts.get(project.id) ?? 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.workspaceId - b.workspaceId);
}
