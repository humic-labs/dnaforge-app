import { entityKindLabel } from '@waypoint/scientific-artifacts/shared/entity-types';
import type {
  AminoAcidSequenceRef,
  DnaSequenceRef,
  FileDnaSequenceRef,
  LimsEntity,
  LimsRegistryOpenTarget,
  LimsRegistrySummary,
  ProteinSequenceRef,
} from '@waypoint/scientific-artifacts/shared/lims';
import {
  MANAGED_SEQUENCE_DOCUMENT_FIELD,
  readManagedSequenceDocumentRef,
} from '@waypoint/scientific-artifacts/shared/managed-sequence-document';
import { isSafeWorkspaceRelativePath } from '@waypoint/scientific-artifacts/shared/path-boundary';
import { PRIMER_ARTIFACT_SCHEMA } from '@waypoint/scientific-artifacts/shared/primer-artifact-schema';
import {
  ENTITY_RECORD_ARTIFACT_CURRENT_SCHEMA,
  ENTITY_RECORD_ARTIFACT_SUFFIX,
} from '@waypoint/scientific-artifacts/shared/registry-file-types';

type RegistryOpeningEntity = Pick<
  LimsEntity,
  'id' | 'kind' | 'name' | 'fields' | 'registrationStatus' | 'workspaceId'
>;

type RegistryRepresentation = LimsRegistrySummary['representation'] & {
  openTarget: LimsRegistryOpenTarget;
};

export function registryRepresentationForEntity(
  entity: RegistryOpeningEntity,
  sequence: DnaSequenceRef | undefined = entity.fields.sequence as DnaSequenceRef | undefined
): RegistryRepresentation {
  if (entity.kind === 'molecular-document') {
    return {
      kind: 'molecular_document',
      label: entityKindLabel('molecular-document'),
      canOpen: true,
      openTarget: {
        kind: 'molecular_document',
        ...registryOpenIdentity(entity),
      },
    };
  }
  if (entity.kind === 'track-view') {
    return {
      kind: 'track_view',
      label: 'Saved Track view',
      canOpen: true,
      openTarget: {
        kind: 'track_view',
        ...registryOpenIdentity(entity),
      },
    };
  }
  const artifact = entity.fields.artifact as
    | { schema?: unknown; relativePath?: unknown }
    | undefined;
  if (
    artifact?.schema === PRIMER_ARTIFACT_SCHEMA &&
    typeof artifact.relativePath === 'string' &&
    isSafeWorkspaceRelativePath(artifact.relativePath)
  ) {
    return {
      kind: 'primer',
      label: 'Saved oligo',
      canOpen: true,
      openTarget: {
        kind: 'primer',
        ...registryOpenIdentity(entity),
        workspaceId: entity.workspaceId,
        artifactRelativePath: artifact.relativePath,
      },
    };
  }
  const managedSequence = readManagedSequenceDocumentRef(
    entity.fields[MANAGED_SEQUENCE_DOCUMENT_FIELD]
  );
  if (managedSequence) {
    return {
      kind: 'file_sequence',
      label: 'Managed DNA sequence',
      canOpen: true,
      openTarget: {
        kind: 'managed_sequence',
        ...registryOpenIdentity(entity),
        registrationStatus: entity.registrationStatus,
        document: managedSequence,
      },
    };
  }

  if (entity.kind === 'protein') {
    const proteinSequence = entity.fields.sequence as
      | AminoAcidSequenceRef
      | ProteinSequenceRef
      | undefined;
    if (proteinSequence?.mode === 'file' || proteinSequence?.mode === 'inline') {
      return registryProteinRepresentation(entity, proteinSequence);
    }
    return detailRepresentation(
      entity,
      'unresolved',
      'Unresolved protein sequence',
      'unresolved_sequence'
    );
  }
  if (sequence?.mode === 'file') {
    if (typeof sequence.documentId !== 'string' || !sequence.documentId.trim()) {
      return detailRepresentation(
        entity,
        'unresolved',
        'Sequence identity needs repair',
        'unresolved_sequence'
      );
    }
    const topologyLabel = sequence.topology === 'circular' ? 'Circular' : 'Linear';

    const label =
      entity.kind === 'chromosome'
        ? `${topologyLabel} chromosome`
        : `${topologyLabel} DNA sequence`;
    return {
      kind: 'file_sequence',
      label,
      canOpen: true,
      openTarget: sequenceFileOpenTarget(entity, sequence),
    };
  }
  if (
    entity.kind === 'notebook' &&
    typeof entity.fields.packagePath === 'string' &&
    entity.fields.packagePath.trim()
  ) {
    const packagePath = entity.fields.packagePath;
    return {
      kind: 'notebook',
      label: 'Notebook entry',
      canOpen: true,
      openTarget: {
        kind: 'notebook',
        ...registryOpenIdentity(entity),
        filePath: packagePath,
      },
    };
  }
  if (
    artifact?.schema === ENTITY_RECORD_ARTIFACT_CURRENT_SCHEMA &&
    typeof artifact.relativePath === 'string' &&
    artifact.relativePath.toLowerCase().endsWith(ENTITY_RECORD_ARTIFACT_SUFFIX) &&
    isSafeWorkspaceRelativePath(artifact.relativePath) &&
    entity.workspaceId !== null
  ) {
    return {
      kind: 'record_file',
      label: 'Saved record',
      canOpen: true,
      openTarget: {
        kind: 'record_file',
        ...registryOpenIdentity(entity),
        workspaceId: entity.workspaceId,
        artifactRelativePath: artifact.relativePath,
      },
    };
  }

  if (entity.kind === 'genome' && (!sequence || sequence.mode === 'unresolved')) {
    return detailRepresentation(entity, 'genome_assembly', 'Assembly', 'unresolved_sequence');
  }
  return registryDetailRepresentation(
    entity,
    sequence,
    entity.kind === 'chromosome'
      ? 'Chromosome (no sequence file)'
      : entity.kind === 'dna_sequence'
        ? 'Needs sequence'
        : 'Unresolved sequence'
  );
}

export function registryProteinRepresentation(
  entity: RegistryOpeningEntity,
  sequence: Extract<ProteinSequenceRef | AminoAcidSequenceRef, { mode: 'file' | 'inline' }>
): RegistryRepresentation {
  return {
    kind: 'protein_sequence',
    label: 'Protein sequence',
    canOpen: true,
    openTarget: {
      kind: 'protein_sequence',
      ...registryOpenIdentity(entity),
      ...(sequence.mode === 'file' ? { filePath: sequence.relPath } : {}),
      registrationStatus: entity.registrationStatus,
    },
  };
}

export function registryDetailRepresentation(
  entity: RegistryOpeningEntity,
  sequence: Exclude<DnaSequenceRef, { mode: 'file' }> | undefined,
  unresolvedLabel = 'Unresolved sequence'
): RegistryRepresentation {
  if (sequence?.mode === 'inline') {
    return {
      kind: 'inline_sequence',
      label: entity.kind === 'oligo' ? 'Oligo sequence' : 'Stored sequence',
      canOpen: false,
      openTarget: {
        kind: 'record_detail',
        ...registryOpenIdentity(entity),
        reason: 'inline_sequence',
        inlineSequence: {
          length: sequence.length,
          topology: sequence.topology,
          contentHash: sequence.contentHash,
        },
      },
    };
  }
  if (sequence?.mode === 'unresolved') {
    return detailRepresentation(entity, 'unresolved', unresolvedLabel, 'unresolved_sequence');
  }
  if (entity.kind === 'strain') {
    return detailRepresentation(entity, 'strain_evidence', 'Strain evidence', 'strain_evidence');
  }
  if (entity.kind === 'organism') {
    return detailRepresentation(entity, 'organism_record', 'Organism record', 'organism_record');
  }
  return detailRepresentation(entity, 'none', 'Record metadata', 'no_primary_representation');
}

export function sequenceFileOpenTarget(
  entity: RegistryOpeningEntity,
  sequence: FileDnaSequenceRef
): LimsRegistryOpenTarget {
  if (typeof sequence.documentId !== 'string' || !sequence.documentId.trim())
    return recordDetailOpenTarget(entity, 'unresolved_sequence');
  return {
    kind: 'sequence_file',
    ...registryOpenIdentity(entity),
    documentId: sequence.documentId,
    registrationStatus: entity.registrationStatus,
    sequence: registryFileSequenceMetadata(sequence),
    source: typeof entity.fields.source === 'string' ? entity.fields.source : undefined,
  };
}

export function registryFileSequenceMetadata(sequence: FileDnaSequenceRef) {
  return {
    topology: sequence.topology,
    length: sequence.length,
    contentHash: sequence.contentHash,
    fileContentHash: sequence.fileContentHash,
    normalizedSequenceHash: sequence.normalizedSequenceHash,
    sourceFormat: sequence.sourceFormat,
    sequenceId: sequence.sequenceId,
    sizeBytes: sequence.sizeBytes,
    modifiedAt: sequence.modifiedAt,
  };
}

function detailRepresentation(
  entity: RegistryOpeningEntity,
  kind: RegistryRepresentation['kind'],
  label: string,
  reason: Extract<LimsRegistryOpenTarget, { kind: 'record_detail' }>['reason']
): RegistryRepresentation {
  return { kind, label, canOpen: false, openTarget: recordDetailOpenTarget(entity, reason) };
}

function registryOpenIdentity(entity: RegistryOpeningEntity) {
  return { entityId: entity.id, entityKind: entity.kind, label: entity.name };
}

export function recordDetailOpenTarget(
  entity: RegistryOpeningEntity,
  reason: Extract<LimsRegistryOpenTarget, { kind: 'record_detail' }>['reason']
): LimsRegistryOpenTarget {
  return {
    kind: 'record_detail',
    ...registryOpenIdentity(entity),
    reason,
  };
}
