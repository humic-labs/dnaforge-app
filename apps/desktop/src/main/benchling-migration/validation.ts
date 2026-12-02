import { createHash } from 'node:crypto';
import { basename } from 'node:path';

import {
  BENCHLING_MIGRATION_REPORT_VERSION,
  isLocalNativeFolderZipInventory,
  migrationRunSourceIdentityHash,
  type MigrationIssue,
  type MigrationRun,
  type ProjectionReceipt,
  type ProviderRequestClass,
  type RelationshipResolution,
  type RelationshipResolutionClass,
  type SourceObject,
  type SourceSnapshot,
  type ValidationReportV2,
  type ValidationDirectFolderImportScopeEvidence,
  type ValidationLinkedItemRecoveryAttemptEvidence,
  type ValidationLinkedItemRecoveryEvidence,
  type ValidationSection,
} from '../../shared/benchling-migration';
import {
  assertScopedFolderBoundary,
  mergeWorkspaceAppendFolderAuthority,
  type CollectionProjection,
  type ScopedFolderMetadata,
} from './collection-projection';
import { collectProjectionFormulaEvidence } from './formula-evidence';
import {
  exactRelationshipResolutionCaptureConflict,
  inferredSelectedSnapshotOrganizationBaseUrl,
} from './relationship-resolver';
import { buildLinkedItemRecoveryEvidence } from './linked-item-recovery-plan';
import { summarizeProviderReferenceOutcomes } from './provider-reference-report';
import {
  benchlingOrganizationBaseUrlFromSourceUrl,
  sourceBindingOrganizationBaseUrl,
} from './source-identity';
import type { WorkspaceAppendHierarchyCapture } from './store';
import type { ProjectionIntegrityEvidence } from './projection-writer';
import { isSafeWorkspaceRelativePath } from './safe-workspace-path';
export { isSafeWorkspaceRelativePath } from './safe-workspace-path';

export type MigrationRenderCheck = {
  sourceObjectId: string;
  passed: boolean;
  message?: string;
};

export type ArchiveIntegrityEvidence = {
  manifestEntries: Array<{
    manifestId: string;
    archivePartId: string | null;
    sourceObjectId: string | null;
    entryPath: string;
    sha256: string;
    sizeBytes: number;
    containerSha256?: string;
    containerSizeBytes?: number;
    containerPartId?: string;
  }>;
  snapshotParts: Array<{
    partId: string;
    kind: SourceSnapshot['parts'][number]['kind'];
    sourceJobId: string | null;
    sourceObjectId: string | null;
    sha256: string;
    sizeBytes: number;
  }>;
};

export type GenerateValidationReportInput = {
  run: MigrationRun;
  snapshot: SourceSnapshot;
  sourceObjects: SourceObject[];
  archiveIntegrity: ArchiveIntegrityEvidence;
  archiveIntegrityFailures?: Array<{
    evidenceId: string;
    message: string;
  }>;
  collectionProjection: CollectionProjection | null;
  scopedFolders: ScopedFolderMetadata[];
  workspaceAppendHierarchyCaptures?: readonly WorkspaceAppendHierarchyCapture[];
  expectedRenderObjectIds: string[];
  renderChecks: MigrationRenderCheck[];
  resolutions: RelationshipResolution[];
  receipts: ProjectionReceipt[];
  projectionIntegrity?: ProjectionIntegrityEvidence;
  priorLinkedItemRecoveryEvidence?: ValidationLinkedItemRecoveryEvidence | null;
  linkedItemRecoveryAttempts?: readonly ValidationLinkedItemRecoveryAttemptEvidence[];
  nativeImportAction?: {
    actionId: string;
    destinationChanges?: import('../../shared/benchling-migration').NativeImportReceipt['destinationChanges'];
    selectedSourceObjectIds?: readonly string[];
    failedFiles?: readonly Readonly<{ fileName: string; reason: string }>[];
    history: import('../../shared/benchling-migration').NativeImportReceipt['history'];
    decisions: readonly import('../../shared/benchling-import-decision').ImportDecision[];
    providerVersionConflictCount: number;
    externalSourceIds: readonly string[];
  };
  uninstalledSupplementalSourceIds?: ReadonlySet<string>;
  materializedSourceIds?: ReadonlySet<string>;
  nativeMembershipAuthority?: readonly {
    sourceObjectId: string;
    folderSourceIds: readonly string[];
  }[];
  generatedAt?: string;
};

const SHA256_HEX = /^[0-9a-f]{64}$/i;

const RESOLUTION_CLASSES: RelationshipResolutionClass[] = [
  'exact',
  'heuristic',
  'ambiguous',
  'unresolved',
  'external',
  'source_broken',
];

const PROVIDER_REQUEST_CLASSES: ProviderRequestClass[] = [
  'export_submit',
  'export_task_status',
  'gmail_receipt_page',
  'export_archive_metadata',
  'export_archive_range',
  'export_archive_download',
  'folder_scope_discovery',
  'targeted_read',
];

export function generateValidationReport(input: GenerateValidationReportInput): ValidationReportV2 {
  const localBundle = isLocalBundleRun(input.run);
  const sourceObjects = [...input.sourceObjects].sort(compareSourceObjects);
  const stableIdentityById = new Map(
    sourceObjects.map((sourceObject) => [sourceObject.id, sourceObject.stableId])
  );
  const sourceObjectIds = new Set(sourceObjects.map((sourceObject) => sourceObject.id));
  const receipts = [...input.receipts].sort((left, right) =>
    compareBySourceIdentity(left, right, stableIdentityById, 'id')
  );
  const resolutions = [...input.resolutions].sort((left, right) =>
    compareBySourceIdentity(left, right, stableIdentityById, 'relationshipId')
  );
  const linkedItemRecoveryEvidence = buildLinkedItemRecoveryEvidence({
    run: input.run,
    sourceObjects,
    resolutions,
    priorEvidence: input.priorLinkedItemRecoveryEvidence,
    attempts: input.linkedItemRecoveryAttempts,
  });
  const benchlingOrigin =
    linkedItemRecoveryEvidence?.organizationBaseUrl ??
    immutableRelationshipBenchlingOrigin(input.run) ??
    (localBundle
      ? inferredSelectedSnapshotOrganizationBaseUrl(
          sourceObjects.flatMap((source) => source.relationships)
        )
      : undefined);
  const renderChecks = [...input.renderChecks].sort((left, right) =>
    compareBySourceIdentity(left, right, stableIdentityById, 'message')
  );

  const globalIssues: MigrationIssue[] = [];
  validateRunAndSnapshot(input.run, input.snapshot, globalIssues);
  for (const failure of input.archiveIntegrityFailures ?? []) {
    globalIssues.push({
      code: 'hash_mismatch',
      message: failure.message,
      blocking: true,
      details: { evidenceId: failure.evidenceId },
    });
  }

  const sourceObjectIssues = validateUniqueSourceObjects(sourceObjects);
  const projectionIssues = validateProjections(input.run, sourceObjects, sourceObjectIds, receipts);
  const htmlOnlyNotebooks = validateHtmlOnlyNotebookSources(sourceObjects, receipts);
  sourceObjectIssues.push(...htmlOnlyNotebooks.captureIssues);
  projectionIssues.push(...htmlOnlyNotebooks.projectionIssues);

  const attachmentReferences = new Set(
    sourceObjects.flatMap((sourceObject) =>
      sourceObject.attachmentHashes.map(
        (hash) => `${sourceObject.id}\0${canonicalSha256Hex(hash) ?? `invalid:${hash}`}`
      )
    )
  );
  const attachmentActual = attachmentReferences.size;
  const supplementalLocalObjectIds = new Set(
    input.snapshot.parts
      .filter((part) => part.kind === 'supplemental_local_export' && part.sourceObjectId !== null)
      .map((part) => part.sourceObjectId as string)
  );
  const initialSourceObjectIds = new Set(input.snapshot.initialSourceObjectIds);
  const uninstalledSupplementalIds = input.uninstalledSupplementalSourceIds ?? new Set<string>();
  if (
    uninstalledSupplementalIds.size > 0 &&
    (!localBundle ||
      [...uninstalledSupplementalIds].some(
        (id) =>
          initialSourceObjectIds.has(id) ||
          !supplementalLocalObjectIds.has(id) ||
          sourceObjectIds.has(id) ||
          receipts.some((receipt) => receipt.sourceObjectId === id)
      ))
  )
    throw new Error('Uninstalled supplemental source identity is invalid.');
  if (
    (input.materializedSourceIds?.size || input.nativeMembershipAuthority !== undefined) &&
    (!localBundle || input.run.state !== 'unlocked' || !input.nativeImportAction)
  )
    throw new Error('Current memberships require a completed local import action.');
  const currentInitialCount = input.snapshot.expectedSourceObjectCount;
  const supplementalNewObjectIds = new Set(
    [...supplementalLocalObjectIds].filter(
      (sourceObjectId) =>
        !initialSourceObjectIds.has(sourceObjectId) &&
        !uninstalledSupplementalIds.has(sourceObjectId)
    )
  );
  const supplementalAttachmentCount = new Set(
    sourceObjects
      .filter((sourceObject) => supplementalNewObjectIds.has(sourceObject.id))
      .flatMap((sourceObject) =>
        sourceObject.attachmentHashes.map(
          (hash) => `${sourceObject.id}\0${canonicalSha256Hex(hash) ?? `invalid:${hash}`}`
        )
      )
  ).size;
  const expectedAttachmentCount =
    input.snapshot.expectedAttachmentCount + supplementalAttachmentCount;
  const attachmentIssues = countIssues('attachments', expectedAttachmentCount, attachmentActual);
  const archivedBlobHashes = new Set(
    input.archiveIntegrity.manifestEntries
      .map((entry) => canonicalSha256Hex(entry.sha256))
      .filter((hash): hash is string => hash !== null)
  );
  for (const sourceObject of sourceObjects) {
    for (const attachmentHash of sourceObject.attachmentHashes) {
      const normalizedAttachmentHash = canonicalSha256Hex(attachmentHash);
      if (!normalizedAttachmentHash || !archivedBlobHashes.has(normalizedAttachmentHash)) {
        attachmentIssues.push({
          code: 'hash_mismatch',
          message: `Attachment ${attachmentHash} on ${sourceObject.stableId} is absent from the immutable archive.`,
          blocking: true,
          sourceObjectId: sourceObject.id,
          details: { attachmentHash },
        });
      }
    }
  }

  const membershipActual = new Set(
    sourceObjects.flatMap((sourceObject) =>
      sourceObject.memberships.map((membership) => `${sourceObject.id}\0${membership}`)
    )
  );
  const supplementalMembershipCount = new Set(
    sourceObjects
      .filter((sourceObject) => supplementalNewObjectIds.has(sourceObject.id))
      .flatMap((sourceObject) =>
        sourceObject.memberships.map((membership) => `${sourceObject.id}\0${membership}`)
      )
  ).size;
  const expectedMembershipCount = input.nativeMembershipAuthority
    ? new Set(
        input.nativeMembershipAuthority.flatMap((source) =>
          source.folderSourceIds.map((folder) => `${source.sourceObjectId}\0${folder}`)
        )
      ).size
    : (input.workspaceAppendHierarchyCaptures?.length ?? 0) > 0
      ? membershipActual.size
      : input.snapshot.expectedMembershipCount + supplementalMembershipCount;
  const membershipIssues = countIssues(
    'memberships',
    expectedMembershipCount,
    membershipActual.size
  );
  if (input.nativeMembershipAuthority) {
    const expectedSources = new Set(
      input.nativeMembershipAuthority.map((source) => source.sourceObjectId)
    );
    const expectedPairs = new Set(
      input.nativeMembershipAuthority.flatMap((source) =>
        source.folderSourceIds.map((folder) => `${source.sourceObjectId}\0${folder}`)
      )
    );
    if (
      expectedSources.size !== input.nativeMembershipAuthority.length ||
      expectedSources.size !== sourceObjectIds.size ||
      [...sourceObjectIds].some((id) => !expectedSources.has(id)) ||
      [...membershipActual].some((pair) => !expectedPairs.has(pair)) ||
      [...expectedPairs].some((pair) => !membershipActual.has(pair))
    )
      throw new Error('Current native memberships do not match the action authority.');
  }

  const targetedReadObjectIds = new Set(
    input.snapshot.parts
      .filter((part) => part.kind === 'targeted_read' && part.sourceObjectId !== null)
      .map((part) => part.sourceObjectId)
  );
  const additiveOneHopObjectIds = new Set([...targetedReadObjectIds, ...supplementalNewObjectIds]);
  const selectedFileSourceId = input.run.scope.kind === 'file' ? input.run.scope.source.id : null;
  const selectedFileSourceObjectIds = new Set(
    localBundle
      ? sourceObjects.map((sourceObject) => sourceObject.id)
      : selectedFileSourceId
        ? sourceObjects
            .filter(
              (sourceObject) =>
                sourceObject.id === selectedFileSourceId ||
                sourceObject.stableId === selectedFileSourceId
            )
            .map((sourceObject) => sourceObject.id)
        : []
  );
  const relationshipValidatedSourceObjects = sourceObjects.filter((sourceObject) =>
    input.run.scope.kind === 'file'
      ? selectedFileSourceObjectIds.has(sourceObject.id) &&
        !supplementalNewObjectIds.has(sourceObject.id)
      : !additiveOneHopObjectIds.has(sourceObject.id)
  );
  const relationshipValidatedSourceObjectIds = new Set(
    relationshipValidatedSourceObjects.map((sourceObject) => sourceObject.id)
  );
  const relationshipValidation = validateRelationships(
    relationshipValidatedSourceObjects,
    resolutions.filter((resolution) =>
      relationshipValidatedSourceObjectIds.has(resolution.sourceObjectId)
    ),
    {
      targetSourceObjects: sourceObjects,
      allowUnresolvedPlaceholders: localBundle,
      benchlingOrigin,
      selectedSnapshotStableIdsAreAuthoritative: localBundle,
    }
  );
  const hashValidation = validateHashes(
    input.snapshot,
    sourceObjects,
    receipts,
    input.archiveIntegrity,
    input.projectionIntegrity
  );
  const renderValidation = validateRendering(
    renderChecks,
    sourceObjectIds,
    input.expectedRenderObjectIds
  );

  const targetedReadSourceObjectIds = new Set(
    input.snapshot.parts
      .filter((part) => part.kind === 'targeted_read' && part.sourceObjectId !== null)
      .map((part) => part.sourceObjectId as string)
  );
  const capturedScopeSourceObjectIds = localBundle
    ? new Set(
        sourceObjects
          .filter((sourceObject) => initialSourceObjectIds.has(sourceObject.id))
          .map((sourceObject) => sourceObject.id)
      )
    : new Set(
        [...targetedReadSourceObjectIds].filter((sourceObjectId) =>
          selectedFileSourceObjectIds.has(sourceObjectId)
        )
      );
  if (currentInitialCount !== capturedScopeSourceObjectIds.size) {
    sourceObjectIssues.push({
      code: 'validation_failed',
      message: `Snapshot expected ${currentInitialCount} current scoped source objects, but durable captures enumerate ${capturedScopeSourceObjectIds.size}.`,
      blocking: true,
      details: {
        snapshotExpected: currentInitialCount,
        capturedExpected: capturedScopeSourceObjectIds.size,
      },
    });
  }
  const expectedSourceObjectCount = localBundle
    ? currentInitialCount + supplementalNewObjectIds.size
    : targetedReadSourceObjectIds.size;
  sourceObjectIssues.push(
    ...countIssues('source objects', expectedSourceObjectCount, sourceObjects.length)
  );
  const sourceObjectsSection = section(
    expectedSourceObjectCount,
    sourceObjects.length,
    sortIssues(sourceObjectIssues, stableIdentityById)
  );
  const attachmentsSection = section(
    expectedAttachmentCount,
    attachmentActual,
    sortIssues(attachmentIssues, stableIdentityById)
  );
  const membershipsSection = section(
    expectedMembershipCount,
    membershipActual.size,
    sortIssues(membershipIssues, stableIdentityById)
  );
  const relationshipsSection = {
    ...section(
      relationshipValidation.expected,
      relationshipValidation.actual,
      sortIssues(relationshipValidation.issues, stableIdentityById)
    ),
    countsByClass: relationshipValidation.countsByClass,
  };
  const projectionsSection = {
    ...section(
      sourceObjects.length,
      receipts.length,
      sortIssues(projectionIssues, stableIdentityById)
    ),
    native: receipts.filter((receipt) => receipt.projection === 'native').length,
    nativeRepresentations: {
      dnaSequence: receipts.filter((receipt) => receipt.nativeRepresentation === 'dna_sequence')
        .length,
      strain: receipts.filter((receipt) => receipt.nativeRepresentation === 'strain').length,
      needsSequence: receipts.filter(
        (receipt) => receipt.nativeRepresentation === 'dna_sequence_needs_sequence'
      ).length,
    },
    portableFile: receipts.filter((receipt) => receipt.projection === 'portable_file').length,
    adapterStaging: input.collectionProjection?.collections.length ?? 0,
    fallback: receipts.filter(
      (receipt) => receipt.projection === 'fallback' || receipt.projection === 'artifact'
    ).length,
    artifact: receipts.filter(
      (receipt) => receipt.projection === 'artifact' || receipt.projection === 'fallback'
    ).length,
    exceptions: receipts.filter((receipt) => receipt.exception !== null).length,
  };
  const hashesSection = section(
    hashValidation.expectedCount,
    hashValidation.validCount,
    sortIssues(hashValidation.issues, stableIdentityById)
  );
  const renderingSection = section(
    new Set(input.expectedRenderObjectIds).size,
    renderValidation.passedCount,
    sortIssues(renderValidation.issues, stableIdentityById)
  );

  const exportJobsSection: ValidationReportV2['exportJobs'] = {
    ...section(0, 0, []),
    planned: 0,
    captured: 0,
    failedWithSuccessfulReplacement: 0,
    jobs: [],
  };
  const gmailReceiptConfirmationsSection: NonNullable<
    ValidationReportV2['gmailReceiptConfirmations']
  > = {
    ...section(0, 0, []),
    evidence: [],
  };
  const providerTasksSection: NonNullable<ValidationReportV2['providerTasks']> = {
    ...section(0, 0, []),
    observations: 0,
    jobs: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    actionRequired: 0,
    evidence: [],
  };
  const providerActivitySection: NonNullable<ValidationReportV2['providerActivity']> = {
    ...section(0, 0, []),
    issuedCommands: 0,
    unmatchedCommands: 0,
    networkRequests: 0,
    cacheHits: 0,
    coverageGaps: 0,
    countsAreExact: true,
    countsAreBounded: true,
    networkRequestUpperBound: 0,
    cacheHitUpperBound: 0,
    unboundedCoverageGaps: 0,
    networkRequestsByClass: emptyProviderRequestClassCounts(),
    cacheHitsByClass: emptyProviderRequestClassCounts(),
    networkRequestUpperBoundsByClass: emptyProviderRequestClassCounts(),
    cacheHitUpperBoundsByClass: emptyProviderRequestClassCounts(),
    evidence: [],
    commandJournal: [],
    reconciliationResolutions: [],
    opaqueRedirectResolutions: [],
    readOnlyCountUncertainties: [],
  };
  const snapshotPartsSection = validateSnapshotParts(input);
  const formulaSection = validateFormulas(sourceObjects, receipts);
  const exceptionSection = validateNativeConversionExceptions(receipts);
  const collectionSection = validateCollections(
    input.run,
    sourceObjects,
    receipts,
    input.scopedFolders,
    input.collectionProjection,
    input.resolutions,
    benchlingOrigin,
    input.workspaceAppendHierarchyCaptures ?? [],
    input.materializedSourceIds ?? new Set()
  );
  const directFolderImportScopeSection = validateDirectFolderImportScope({
    run: input.run,
    sourceObjects,
    receipts,
    resolutions,
    collectionProjection: input.collectionProjection,
    benchlingOrigin,
    workspaceAppendHierarchyCaptures: input.workspaceAppendHierarchyCaptures ?? [],
  });
  const scopedBoundarySection = validateScopedBoundary(input);
  const localExportSection = validateLocalExport(input);
  const linkedItemRecoverySection = linkedItemRecoveryEvidence
    ? {
        ...section(
          linkedItemRecoveryEvidence.relationshipCount,
          linkedItemRecoveryEvidence.targets.reduce(
            (total, target) => total + target.relationshipCount,
            0
          ),
          []
        ),
        evidence: linkedItemRecoveryEvidence,
      }
    : null;

  const issues = sortIssues(
    [
      ...globalIssues,
      ...sourceObjectsSection.issues,
      ...attachmentsSection.issues,
      ...membershipsSection.issues,
      ...relationshipsSection.issues,
      ...projectionsSection.issues,
      ...hashesSection.issues,
      ...renderingSection.issues,
      ...snapshotPartsSection.issues,
      ...formulaSection.issues,
      ...exceptionSection.issues,
      ...collectionSection.issues,
      ...(directFolderImportScopeSection?.issues ?? []),
      ...scopedBoundarySection.issues,
      ...(localExportSection?.issues ?? []),
    ],
    stableIdentityById
  );

  return {
    version: BENCHLING_MIGRATION_REPORT_VERSION,
    ...(input.nativeImportAction ? { nativeImport: nativeImportReceipt(input) } : {}),
    converterVersions: { ...input.run.converterVersions },
    runId: input.run.id,
    scope: input.run.scope,
    snapshotId: input.snapshot.id,
    accountHash: input.snapshot.accountHash,
    generatedAt: input.generatedAt ?? input.run.updatedAt,
    passed: !issues.some((issue) => issue.blocking),
    sourceObjects: sourceObjectsSection,
    attachments: attachmentsSection,
    memberships: membershipsSection,
    relationships: relationshipsSection,
    projections: projectionsSection,
    hashes: hashesSection,
    rendering: renderingSection,
    exportJobs: exportJobsSection,
    gmailReceiptConfirmations: gmailReceiptConfirmationsSection,
    providerTasks: providerTasksSection,
    providerActivity: providerActivitySection,
    snapshotParts: snapshotPartsSection,
    formulas: formulaSection,
    nativeConversionExceptions: exceptionSection,
    collections: collectionSection,
    ...(directFolderImportScopeSection
      ? { directFolderImportScope: directFolderImportScopeSection }
      : {}),
    scopedBoundary: scopedBoundarySection,
    ...(localExportSection ? { localExport: localExportSection } : {}),
    ...(linkedItemRecoverySection ? { linkedItemRecovery: linkedItemRecoverySection } : {}),
    providerReferences: summarizeProviderReferenceOutcomes({ sourceObjects, resolutions }),
    ...(input.projectionIntegrity?.destinationIntegrity
      ? { destinationIntegrity: input.projectionIntegrity.destinationIntegrity }
      : {}),
    issues,
  };
}

function nativeImportReceipt(
  input: GenerateValidationReportInput
): import('../../shared/benchling-migration').NativeImportReceipt {
  const action = input.nativeImportAction;
  if (!action) throw new Error('Native import receipt requires a durable action.');
  const versionChoice = action.decisions.find(
    (decision) => decision.kind === 'provider_version_conflict'
  );
  const selectedIds = new Set(
    action.selectedSourceObjectIds ?? input.sourceObjects.map((sourceObject) => sourceObject.id)
  );
  const selectedSources = new Map(
    input.sourceObjects
      .filter((sourceObject) => selectedIds.has(sourceObject.id))
      .map((sourceObject) => [sourceObject.id, sourceObject] as const)
  );
  const preserved = input.receipts
    .filter(
      (receipt) =>
        selectedIds.has(receipt.sourceObjectId) &&
        (receipt.projection === 'fallback' || receipt.projection === 'artifact')
    )
    .flatMap((receipt) => {
      const source = selectedSources.get(receipt.sourceObjectId);
      if (!source) return [];
      const fileName = basename((source.sourcePath ?? source.name).replaceAll('\\', '/'));
      return [{ fileName, reason: 'Could not become an editable record.' }];
    });
  return {
    actionId: action.actionId,
    ...(action.destinationChanges ? { destinationChanges: action.destinationChanges } : {}),
    fileOutcomes: {
      preserved,
      failed: action.failedFiles ?? [],
    },
    history: action.history,
    providerVersions: versionChoice
      ? { policy: versionChoice.policy, affectedCount: action.providerVersionConflictCount }
      : null,
    exactNativeMatches: action.decisions.flatMap((decision) =>
      decision.kind === 'unbound_exact_match'
        ? [
            {
              sourceObjectId: decision.sourceObjectId,
              candidateEntityId: decision.candidateEntityId,
              choice: decision.policy,
            },
          ]
        : []
    ),
    structuralDecisions: action.decisions.flatMap((decision) =>
      decision.kind === 'structural_path_conflict'
        ? [{ relativePath: decision.relativePath, choice: decision.policy }]
        : []
    ),
    externalSources: [...new Set(action.externalSourceIds)].sort().map((sourceId) => ({
      sourceId,
      state:
        (input.archiveIntegrityFailures?.length ?? 0) === 0
          ? 'verified_at_import'
          : 'verification_failed',
      checkedAt: input.generatedAt ?? input.run.updatedAt,
    })),
  };
}

function canonicalSha256Hex(value: string): string | null {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/^sha256:/u, '');
  return /^[a-f0-9]{64}$/u.test(normalized) ? normalized : null;
}

function validateRunAndSnapshot(
  run: MigrationRun,
  snapshot: SourceSnapshot,
  issues: MigrationIssue[]
): void {
  if (snapshot.runId !== run.id) {
    issues.push({
      code: 'internal_invariant',
      message: `Snapshot ${snapshot.id} belongs to run ${snapshot.runId}, not ${run.id}.`,
      blocking: true,
      details: { snapshotId: snapshot.id, snapshotRunId: snapshot.runId, runId: run.id },
    });
  }

  const localBundle = isLocalBundleRun(run);
  const sourceIdentityHash = migrationRunSourceIdentityHash(run);
  if (run.binding === null && !localBundle) {
    issues.push({
      code: 'identity_unverified',
      message: 'The migration run has no confirmed Benchling source binding.',
      blocking: true,
    });
    return;
  }
  if (localBundle && run.binding !== null) {
    issues.push({
      code: 'identity_mismatch',
      message: 'A provider-free local export cannot carry a Benchling account binding.',
      blocking: true,
    });
  }
  if (!sourceIdentityHash) {
    if (
      run.baseline?.kind === 'adopted_workspace' &&
      run.workspaceOrigin?.kind === 'adopted_existing' &&
      localBundle &&
      run.binding === null &&
      snapshot.initialSourceObjectIds.length === 0 &&
      snapshot.parts.length > 0 &&
      snapshot.parts.every((part) => part.kind === 'supplemental_local_export') &&
      snapshot.parts.some((part) => `sha256:${part.sha256}` === snapshot.accountHash)
    ) {
      return;
    }
    issues.push({
      code: 'identity_unverified',
      message: localBundle
        ? 'The local export run has no verified immutable artifact identity.'
        : 'The migration run has no immutable source identity.',
      blocking: true,
    });
    return;
  }
  if (snapshot.accountHash !== sourceIdentityHash) {
    issues.push({
      code: 'identity_mismatch',
      message: 'The source snapshot does not match the immutable migration source identity.',
      blocking: true,
      details: {
        expectedAccountHash: sourceIdentityHash,
        snapshotAccountHash: snapshot.accountHash,
      },
    });
  }
}

function isLocalBundleRun(run: MigrationRun): boolean {
  return run.scope.acquisition === 'local_bundle';
}

function immutableRelationshipBenchlingOrigin(run: MigrationRun): string | undefined {
  if (run.binding) {
    try {
      return sourceBindingOrganizationBaseUrl(run.binding);
    } catch {
      return undefined;
    }
  }

  const refs =
    run.scope.kind === 'file'
      ? [run.scope.source]
      : run.scope.kind === 'folder'
        ? [run.scope.folder]
        : run.scope.roots;
  const organizationBaseUrls = new Set<string>();
  for (const ref of refs) {
    try {
      organizationBaseUrls.add(benchlingOrganizationBaseUrlFromSourceUrl(ref.url));
    } catch {
      return undefined;
    }
  }
  return organizationBaseUrls.size === 1 ? [...organizationBaseUrls][0] : undefined;
}

function validateUniqueSourceObjects(sourceObjects: SourceObject[]): MigrationIssue[] {
  const issues: MigrationIssue[] = [];
  const idCounts = countValues(sourceObjects.map((sourceObject) => sourceObject.id));
  const stableIdCounts = countValues(sourceObjects.map((sourceObject) => sourceObject.stableId));

  for (const sourceObject of sourceObjects) {
    if (idCounts.get(sourceObject.id) !== 1) {
      issues.push({
        code: 'internal_invariant',
        message: `Source object ID ${sourceObject.id} appears more than once in the snapshot.`,
        blocking: true,
        sourceObjectId: sourceObject.id,
      });
    }
    if (stableIdCounts.get(sourceObject.stableId) !== 1) {
      issues.push({
        code: 'internal_invariant',
        message: `Stable source identity ${sourceObject.stableId} appears more than once.`,
        blocking: true,
        sourceObjectId: sourceObject.id,
      });
    }
  }

  return deduplicateIssues(issues);
}

function validateHtmlOnlyNotebookSources(
  sourceObjects: SourceObject[],
  receipts: ProjectionReceipt[]
): { captureIssues: MigrationIssue[]; projectionIssues: MigrationIssue[] } {
  const captureIssues: MigrationIssue[] = [];
  const projectionIssues: MigrationIssue[] = [];

  for (const sourceObject of sourceObjects) {
    const nativeExport = recordValue(sourceObject.metadata.nativeExport);
    const notebookAuthority = [
      nativeExport?.selectedFileRootEvidence,
      nativeExport?.directFolderItemEvidence,
      nativeExport?.folderTreeItemEvidence,
    ]
      .map(recordValue)
      .find((evidence) => evidence?.objectType === 'notebook_entry');
    if (!nativeExport || !notebookAuthority) continue;
    const content = recordValue(sourceObject.content);
    const isPdfBackedNotebook =
      nativeExport.primaryRepresentation === 'pdf' ||
      notebookAuthority.primaryRepresentation === 'pdf' ||
      (sourceObject.sourceType === 'unsupported_object' &&
        content?.mediaType === 'application/pdf');
    if (!isPdfBackedNotebook) continue;

    captureIssues.push({
      code: 'required_target_missing',
      message: `Notebook ${sourceObject.id} is PDF-backed; HTML is required for import.`,
      blocking: true,
      sourceObjectId: sourceObject.id,
      details: {
        reason: 'notebook_html_required',
        receivedRepresentation: 'pdf',
        preservedSourceRetained: true,
      },
    });

    const sourceReceipts = receipts.filter((receipt) => receipt.sourceObjectId === sourceObject.id);
    for (const receipt of sourceReceipts) {
      projectionIssues.push({
        code: 'projection_failed',
        message: `PDF-backed notebook ${sourceObject.id} must not have a destination projection.`,
        blocking: true,
        sourceObjectId: sourceObject.id,
        details: {
          reason: 'notebook_html_required',
          receiptId: receipt.id,
          projection: receipt.projection,
        },
      });
    }
  }

  return { captureIssues, projectionIssues };
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function validateProjections(
  run: MigrationRun,
  sourceObjects: SourceObject[],
  sourceObjectIds: Set<string>,
  receipts: ProjectionReceipt[]
): MigrationIssue[] {
  const issues: MigrationIssue[] = [];
  const receiptsBySource = new Map<string, ProjectionReceipt[]>();
  for (const receipt of receipts) {
    const sourceReceipts = receiptsBySource.get(receipt.sourceObjectId) ?? [];
    sourceReceipts.push(receipt);
    receiptsBySource.set(receipt.sourceObjectId, sourceReceipts);

    if (receipt.runId !== run.id) {
      issues.push({
        code: 'internal_invariant',
        message: `Projection receipt ${receipt.id} belongs to run ${receipt.runId}, not ${run.id}.`,
        blocking: true,
        sourceObjectId: receipt.sourceObjectId,
        details: { receiptId: receipt.id, receiptRunId: receipt.runId, runId: run.id },
      });
    }

    if (!sourceObjectIds.has(receipt.sourceObjectId)) {
      issues.push({
        code: 'projection_failed',
        message: `Projection receipt ${receipt.id} references an object outside the captured snapshot.`,
        blocking: true,
        sourceObjectId: receipt.sourceObjectId,
        details: { receiptId: receipt.id },
      });
    }

    const physicalDestinationPath = receiptPhysicalDestinationPath(receipt);
    const destinationIsSafe =
      receipt.destination?.kind === 'catalog-record'
        ? receipt.destination.parentRelativePath === '' ||
          isSafeWorkspaceRelativePath(receipt.destination.parentRelativePath)
        : physicalDestinationPath !== null && isSafeWorkspaceRelativePath(physicalDestinationPath);
    if (!destinationIsSafe) {
      issues.push({
        code: 'projection_failed',
        message: `Projection destination for ${receipt.sourceObjectId} escapes the staging workspace.`,
        blocking: true,
        sourceObjectId: receipt.sourceObjectId,
        details: { destinationPath: physicalDestinationPath, receiptId: receipt.id },
      });
    }

    if (receipt.exception !== null) {
      issues.push({
        code: 'projection_failed',
        message: `Native conversion exception: ${receipt.exception}`,
        blocking: false,
        sourceObjectId: receipt.sourceObjectId,
        details: {
          converterId: receipt.converterId,
          projection: receipt.projection,
          receiptId: receipt.id,
        },
      });
    }
  }

  for (const sourceObject of sourceObjects) {
    const receiptCount = receiptsBySource.get(sourceObject.id)?.length ?? 0;
    if (receiptCount !== 1) {
      issues.push({
        code: 'projection_failed',
        message:
          receiptCount === 0
            ? `Source object ${sourceObject.stableId} has no projection receipt.`
            : `Source object ${sourceObject.stableId} has ${receiptCount} projection receipts; exactly one is required.`,
        blocking: true,
        sourceObjectId: sourceObject.id,
        details: { receiptCount },
      });
    }
  }

  return issues;
}

function receiptPhysicalDestinationPath(receipt: ProjectionReceipt): string | null {
  switch (receipt.destination?.kind) {
    case 'file':
      return receipt.destination.relativePath;
    case 'package':
      return receipt.destination.primaryRelativePath;
    case 'catalog-record':
      return null;
    default:
      return receipt.destinationPath;
  }
}

function emptyProviderRequestClassCounts(): Record<ProviderRequestClass, number> {
  return Object.fromEntries(
    PROVIDER_REQUEST_CLASSES.map((requestClass) => [requestClass, 0])
  ) as Record<ProviderRequestClass, number>;
}

function validateSnapshotParts(
  input: GenerateValidationReportInput
): ValidationReportV2['snapshotParts'] {
  const parts = [...input.snapshot.parts].sort((left, right) => left.id.localeCompare(right.id));
  const partsById = uniqueMap(parts, (part) => part.id);
  const sourceObjectIds = new Set(input.sourceObjects.map((sourceObject) => sourceObject.id));
  const successorCounts = countValues(
    parts.map((part) => part.supersedesPartId).filter((partId): partId is string => partId !== null)
  );
  const issues: MigrationIssue[] = [];
  let validCount = 0;

  for (const part of parts) {
    const partIssues: MigrationIssue[] = [];
    if (!SHA256_HEX.test(part.sha256) || part.sizeBytes < 0 || !Number.isInteger(part.sizeBytes)) {
      partIssues.push(
        blockingValidation(`Snapshot part ${part.id} has invalid immutable blob evidence.`, {
          partId: part.id,
        })
      );
    }
    if (!Number.isFinite(Date.parse(part.capturedAt))) {
      partIssues.push(blockingValidation(`Snapshot part ${part.id} has no valid capture time.`));
    }
    if (part.kind === 'local_export') {
      const artifact = localExportValidationArtifact(input.run);
      const artifactHash = artifact ? canonicalSha256Hex(artifact.sha256) : null;
      if (
        !isLocalBundleRun(input.run) ||
        !artifact ||
        part.sourceJobId !== null ||
        part.sourceObjectId !== null ||
        part.sha256 !== artifactHash ||
        part.sizeBytes !== artifact.sizeBytes
      ) {
        partIssues.push(
          blockingValidation(
            `Local export part ${part.id} does not match its immutable local artifact.`,
            { partId: part.id }
          )
        );
      }
    } else if (part.kind === 'export_archive') {
      partIssues.push(
        blockingValidation(`Archive part ${part.id} is not bound to its export job.`, {
          partId: part.id,
          sourceJobId: part.sourceJobId,
        })
      );
    } else if (part.kind === 'supplemental_local_export') {
      if (
        !isLocalBundleRun(input.run) ||
        part.sourceJobId !== null ||
        !part.sourceObjectId ||
        (!sourceObjectIds.has(part.sourceObjectId) &&
          !input.uninstalledSupplementalSourceIds?.has(part.sourceObjectId))
      ) {
        partIssues.push(
          blockingValidation(
            `Supplementary local-export part ${part.id} is not bound to one captured local object.`,
            { partId: part.id, sourceObjectId: part.sourceObjectId }
          )
        );
      }
    } else if (!part.sourceObjectId || !sourceObjectIds.has(part.sourceObjectId)) {
      partIssues.push(
        blockingValidation(`Targeted-read part ${part.id} has no captured source object.`, {
          partId: part.id,
          sourceObjectId: part.sourceObjectId,
        })
      );
    }
    if (part.supersedesPartId) {
      const predecessor = partsById.get(part.supersedesPartId);
      if (
        !predecessor ||
        predecessor.kind !== part.kind ||
        Date.parse(predecessor.capturedAt) >= Date.parse(part.capturedAt) ||
        (successorCounts.get(predecessor.id) ?? 0) !== 1
      ) {
        partIssues.push(
          blockingValidation(
            `Snapshot supersession ${part.id} -> ${part.supersedesPartId} is invalid.`,
            {
              partId: part.id,
              supersedesPartId: part.supersedesPartId,
            }
          )
        );
      }
    }
    if (!partIssues.some((issue) => issue.blocking)) validCount += 1;
    issues.push(...partIssues);
  }

  return {
    ...section(parts.length, validCount, deduplicateIssues(issues)),
    exportArchives: parts.filter((part) => part.kind === 'export_archive').length,
    targetedReads: parts.filter((part) => part.kind === 'targeted_read').length,
    localExports: parts.filter((part) => part.kind === 'local_export').length,
    supplementalLocalExports: parts.filter((part) => part.kind === 'supplemental_local_export')
      .length,
    superseded: parts.filter((part) => part.supersedesPartId !== null).length,
    parts: parts.map((part) => ({
      partId: part.id,
      kind: part.kind,
      sourceJobId: part.sourceJobId,
      sourceObjectId: part.sourceObjectId,
      sha256: part.sha256,
      sizeBytes: part.sizeBytes,
      capturedAt: part.capturedAt,
      supersedesPartId: part.supersedesPartId,
    })),
  };
}

function validateLocalExport(
  input: GenerateValidationReportInput
): NonNullable<ValidationReportV2['localExport']> | null {
  if (!isLocalBundleRun(input.run)) return null;
  const artifact = localExportValidationArtifact(input.run);
  if (!artifact) return null;

  const issues: MigrationIssue[] = [];
  const digest = canonicalSha256Hex(artifact.sha256);
  const localParts = input.snapshot.parts.filter((part) => part.kind === 'local_export');
  let resourceBytes = 0;
  let resourcesValid = true;
  const resourceKeys = new Set<string>();
  for (const resource of artifact.resources) {
    const key = `${resource.sourceRef}\0${resource.relativePath}`;
    if (
      resourceKeys.has(key) ||
      !resource.sourceRef.trim() ||
      !resource.relativePath.trim() ||
      resource.relativePath.includes('\\') ||
      resource.relativePath.split('/').some((segment) => segment === '..') ||
      !resource.logicalFilename.trim() ||
      canonicalSha256Hex(resource.sha256) === null ||
      !Number.isSafeInteger(resource.sizeBytes) ||
      resource.sizeBytes < 0 ||
      !resource.mediaType.trim() ||
      !resource.immutableLocalPath.trim() ||
      resource.sizeBytes > Number.MAX_SAFE_INTEGER - resourceBytes
    ) {
      resourcesValid = false;
      continue;
    }
    resourceKeys.add(key);
    resourceBytes += resource.sizeBytes;
  }

  const artifactShapeValid =
    artifact.schema === 'dnaforge.benchling.local-export-artifact.v1' &&
    (artifact.format === 'zip' || artifact.format === 'html') &&
    artifact.logicalFilename.trim().length > 0 &&
    !/[\\/]/u.test(artifact.logicalFilename) &&
    !artifact.logicalFilename.includes('\0') &&
    digest !== null &&
    artifact.sha256 === `sha256:${digest}` &&
    Number.isSafeInteger(artifact.sizeBytes) &&
    artifact.sizeBytes > 0 &&
    Number.isFinite(Date.parse(artifact.capturedAt)) &&
    artifact.immutableLocalPath.trim().length > 0 &&
    ((artifact.format === 'zip' && artifact.archive !== null && artifact.resources.length === 0) ||
      (artifact.format === 'html' && artifact.archive === null));
  if (!artifactShapeValid || !resourcesValid) {
    issues.push(
      blockingValidation('The local export artifact metadata is malformed or incomplete.')
    );
  }

  const expectedSourceId = digest ? `local-export-${digest}` : null;
  const expectedSourceUrl = digest ? `urn:dnaforge:benchling-local-export:sha256:${digest}` : null;
  const scopeMatchesLocalArtifact =
    input.run.binding === null &&
    migrationRunSourceIdentityHash(input.run) === artifact.sha256 &&
    (input.run.scope.kind === 'file'
      ? input.run.scope.source.id === expectedSourceId &&
        input.run.scope.source.url === expectedSourceUrl
      : artifact.format === 'zip' &&
        (input.run.scope.kind === 'folder'
          ? input.run.scope.includeChildren === false
          : input.run.scope.includeChildren === true && input.run.scope.roots.length === 1));
  if (!scopeMatchesLocalArtifact) {
    issues.push(blockingValidation('The local export does not match its provider-free scope.'));
  }
  if (
    localParts.length !== 1 ||
    !digest ||
    localParts[0]?.sha256 !== digest ||
    localParts[0]?.sizeBytes !== artifact.sizeBytes ||
    localParts[0]?.sourceJobId !== null ||
    localParts[0]?.sourceObjectId !== null
  ) {
    issues.push(
      blockingValidation('The local export requires one exact immutable local snapshot part.')
    );
  }
  for (const warning of input.snapshot.localExportWarnings ?? []) {
    issues.push({
      code: 'local_export_warning',
      message: warning,
      blocking: false,
    });
  }
  const inventory = input.snapshot.localNativeFolderZipInventory;
  const folderScope = input.run.scope.kind === 'folder' || input.run.scope.kind === 'folder_tree';
  if (folderScope) {
    const originalLocalPartIds = new Set(
      input.snapshot.parts.filter((part) => part.kind === 'local_export').map((part) => part.id)
    );
    const persistedLocalAttachmentEntryCount = input.archiveIntegrity.manifestEntries.filter(
      (entry) =>
        entry.sourceObjectId !== null &&
        entry.archivePartId !== null &&
        entry.entryPath.startsWith('local-bundle/') &&
        originalLocalPartIds.has(entry.archivePartId)
    ).length;
    const scope = input.run.scope;
    const expectedRootId =
      scope.kind === 'folder'
        ? scope.folder.id
        : scope.kind === 'folder_tree' && scope.roots.length === 1
          ? scope.roots[0]?.id
          : null;
    if (
      !isLocalNativeFolderZipInventory(inventory) ||
      inventory.canonicalObjects.importedTotal !== input.snapshot.expectedSourceObjectCount ||
      inventory.selectedAttachments.total !== persistedLocalAttachmentEntryCount ||
      (inventory.selectedAttachments.uniqueOwnerContentTotal !== undefined &&
        inventory.selectedAttachments.uniqueOwnerContentTotal !==
          input.snapshot.expectedAttachmentCount) ||
      inventory.canonicalObjects.importedMembershipTotal !==
        input.snapshot.expectedMembershipCount ||
      inventory.rootBinding.selectedStableFolderId !== expectedRootId
    ) {
      issues.push(
        blockingValidation(
          'The native Folder ZIP inventory does not match the persisted scope and snapshot counts.'
        )
      );
    }
  } else if (inventory !== undefined) {
    issues.push(blockingValidation('A File import cannot contain Folder ZIP inventory evidence.'));
  }

  return {
    ...section(1, issues.some((issue) => issue.blocking) ? 0 : 1, deduplicateIssues(issues)),
    evidence: {
      schema: 'dnaforge.benchling.local-export-validation.v1',
      format: artifact.format,
      logicalFilename: artifact.logicalFilename,
      sha256: artifact.sha256,
      sizeBytes: artifact.sizeBytes,
      resourceCount: artifact.resources.length,
      resourceBytes,
      networkRequests: 0,
      ...(folderScope && isLocalNativeFolderZipInventory(inventory)
        ? { nativeFolderZipInventory: inventory }
        : {}),
    },
  };
}

function localExportValidationArtifact(run: MigrationRun): MigrationRun['localExportArtifact'] {
  if (run.externalZipSource) {
    const source = run.externalZipSource;
    return {
      schema: 'dnaforge.benchling.local-export-artifact.v1',
      format: 'zip',
      logicalFilename: source.displayName,
      sha256: source.zipSha256,
      sizeBytes: source.sizeBytes,
      immutableLocalPath: source.originalPath,
      capturedAt: source.selectedAt,
      archive: {
        entryCount: run.externalZipEntries?.length ?? 0,
        totalCompressedEntryBytes: source.sizeBytes,
        totalUncompressedEntryBytes: (run.externalZipEntries ?? []).reduce(
          (total, entry) => total + entry.sizeBytes,
          0
        ),
      },
      resources: [],
    };
  }
  return run.localExportArtifact;
}

function validateFormulas(
  sourceObjects: readonly SourceObject[],
  receipts: readonly ProjectionReceipt[]
): ValidationReportV2['formulas'] {
  const expected = sourceObjects.flatMap((sourceObject) =>
    collectProjectionFormulaEvidence(sourceObject).map((entry) => ({
      sourceObjectId: sourceObject.id,
      ...entry,
    }))
  );
  const expectedByKey = uniqueMap(expected, formulaEvidenceKey);
  const evidence = receipts.flatMap((receipt) =>
    (receipt.formulaEvidence ?? []).map((entry) => ({
      sourceObjectId: receipt.sourceObjectId,
      receiptId: receipt.id,
      ...entry,
    }))
  );
  const evidenceCounts = countValues(evidence.map(formulaEvidenceKey));
  const issues: MigrationIssue[] = [];
  let validCount = 0;

  for (const expectedEntry of expected) {
    const key = formulaEvidenceKey(expectedEntry);
    const matching = evidence.filter((entry) => formulaEvidenceKey(entry) === key);
    if (matching.length !== 1) {
      issues.push({
        code: 'validation_failed',
        message: `Formula ${expectedEntry.locator} on ${expectedEntry.sourceObjectId} has ${matching.length} projection evidence records; exactly one is required.`,
        blocking: true,
        sourceObjectId: expectedEntry.sourceObjectId,
        details: { locator: expectedEntry.locator, formula: expectedEntry.formula },
      });
      continue;
    }
    const projected = matching[0];
    if (
      projected.compatibility !== expectedEntry.compatibility ||
      projected.stale !== expectedEntry.stale ||
      (projected.compatibility === 'supported' && projected.stale)
    ) {
      issues.push({
        code: 'validation_failed',
        message: `Formula ${expectedEntry.locator} has inconsistent compatibility evidence.`,
        blocking: true,
        sourceObjectId: expectedEntry.sourceObjectId,
      });
      continue;
    }
    validCount += 1;
  }
  for (const projected of evidence) {
    const key = formulaEvidenceKey(projected);
    if (!expectedByKey.has(key)) {
      issues.push({
        code: 'internal_invariant',
        message: `Formula evidence ${projected.locator} has no durable source formula.`,
        blocking: true,
        sourceObjectId: projected.sourceObjectId,
      });
    } else if ((evidenceCounts.get(key) ?? 0) > 1) {
      issues.push({
        code: 'internal_invariant',
        message: `Formula evidence ${projected.locator} is duplicated.`,
        blocking: true,
        sourceObjectId: projected.sourceObjectId,
      });
    }
  }

  for (const projected of evidence) {
    if (projected.compatibility === 'unsupported') {
      issues.push({
        code: 'validation_failed',
        message: `Unsupported formula ${projected.formula} is preserved without native recalculation.`,
        blocking: false,
        sourceObjectId: projected.sourceObjectId,
        details: { locator: projected.locator, stale: projected.stale },
      });
    }
    if (projected.stale) {
      issues.push({
        code: 'validation_failed',
        message: `Formula result at ${projected.locator} is preserved and visibly stale.`,
        blocking: false,
        sourceObjectId: projected.sourceObjectId,
        details: { formula: projected.formula },
      });
    }
  }

  return {
    ...section(expected.length, validCount, deduplicateIssues(issues)),
    supported: evidence.filter((entry) => entry.compatibility === 'supported').length,
    unsupported: evidence.filter((entry) => entry.compatibility === 'unsupported').length,
    stale: evidence.filter((entry) => entry.stale).length,
    evidence: [...evidence].sort(
      (left, right) =>
        left.sourceObjectId.localeCompare(right.sourceObjectId) ||
        left.locator.localeCompare(right.locator)
    ),
  };
}

function validateNativeConversionExceptions(
  receipts: readonly ProjectionReceipt[]
): ValidationReportV2['nativeConversionExceptions'] {
  const evidence = receipts
    .filter((receipt) => receipt.exception !== null)
    .map((receipt) => {
      const prominentlyLabeled = receipt.warnings.some((warning) =>
        warning.startsWith('Native conversion exception:')
      );
      return {
        sourceObjectId: receipt.sourceObjectId,
        receiptId: receipt.id,
        converterId: receipt.converterId,
        message: receipt.exception as string,
        preservedAs: receipt.projection,
        prominentlyLabeled,
      };
    })
    .sort((left, right) => left.sourceObjectId.localeCompare(right.sourceObjectId));
  const issues: MigrationIssue[] = [];
  let validCount = 0;
  for (const exception of evidence) {
    if (
      (exception.preservedAs !== 'artifact' && exception.preservedAs !== 'fallback') ||
      !exception.prominentlyLabeled
    ) {
      issues.push({
        code: 'projection_failed',
        message: `Native conversion exception for ${exception.sourceObjectId} is not a prominently labeled artifact.`,
        blocking: true,
        sourceObjectId: exception.sourceObjectId,
        details: { receiptId: exception.receiptId },
      });
    } else {
      validCount += 1;
    }
  }
  return {
    ...section(evidence.length, validCount, issues),
    evidence,
  };
}

function validateScopedBoundary(
  input: GenerateValidationReportInput
): NonNullable<ValidationReportV2['scopedBoundary']> {
  if (input.run.scope.kind === 'file') {
    return { ...section(0, 0, []), evidence: null };
  }

  if (isLocalBundleRun(input.run)) {
    try {
      const sourceIdentityHash = migrationRunSourceIdentityHash(input.run);
      if (!sourceIdentityHash) {
        throw new Error('Local Folder import has no immutable artifact source identity.');
      }
      assertScopedFolderBoundary({
        scope: input.run.scope,
        sourceAccountHash: sourceIdentityHash,
        capturedAt: input.snapshot.createdAt,
        folders: input.scopedFolders,
      });
      return { ...section(1, 1, []), evidence: null };
    } catch (error) {
      return {
        ...section(1, 0, [
          blockingValidation('Local Folder hierarchy failed final validation.', {
            evidenceError: error instanceof Error ? error.message : 'Unknown hierarchy error.',
          }),
        ]),
        evidence: null,
      };
    }
  }
  return {
    ...section(1, 0, [blockingValidation('Only local Benchling export runs are supported.')]),
    evidence: null,
  };
}

function groupBy<T>(values: readonly T[], key: (value: T) => string): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const value of values) {
    const itemKey = key(value);
    const group = grouped.get(itemKey) ?? [];
    group.push(value);
    grouped.set(itemKey, group);
  }
  return grouped;
}

function canonicalValidationJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalValidationJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => compareValidationCodeUnits(left, right))
      .map(([key, nested]) => `${JSON.stringify(key)}:${canonicalValidationJson(nested)}`)
      .join(',')}}`;
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error('Direct Folder validation evidence is not canonical JSON.');
  }
  return serialized;
}

function compareValidationCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function validateDirectFolderImportScope(input: {
  run: MigrationRun;
  sourceObjects: readonly SourceObject[];
  receipts: readonly ProjectionReceipt[];
  resolutions: readonly RelationshipResolution[];
  collectionProjection: CollectionProjection | null;
  benchlingOrigin: string | undefined;
  workspaceAppendHierarchyCaptures: readonly WorkspaceAppendHierarchyCapture[];
}): NonNullable<ValidationReportV2['directFolderImportScope']> | undefined {
  if (input.run.scope.kind !== 'folder') return undefined;

  const selectedRootId = input.run.scope.folder.id;
  const appendedSelectedSourceIds = new Set(
    input.workspaceAppendHierarchyCaptures.flatMap((capture) =>
      capture.memberships.map((membership) => membership.sourceObjectId)
    )
  );
  const selectedSourceObjects = input.sourceObjects.filter(
    (sourceObject) =>
      sourceObject.memberships.includes(selectedRootId) ||
      appendedSelectedSourceIds.has(sourceObject.id)
  );
  const selectedSourceObjectIds = sortedUniqueSourceIds(
    selectedSourceObjects.map((sourceObject) => sourceObject.id)
  );
  const selectedIdentityIds = new Set(
    selectedSourceObjects.flatMap((sourceObject) => [sourceObject.id, sourceObject.stableId])
  );
  const selectedRelationships = new Map(
    selectedSourceObjects.flatMap((sourceObject) =>
      sourceObject.relationships.map((relationship) => [relationship.id, relationship] as const)
    )
  );

  const approvedDependencyIds = new Set<string>();
  for (const resolution of input.resolutions) {
    const relationship = selectedRelationships.get(resolution.relationshipId);
    const targetIdentity = resolution.targetSourceId?.trim();
    if (
      !relationship ||
      resolution.classification !== 'exact' ||
      !targetIdentity ||
      selectedIdentityIds.has(targetIdentity) ||
      exactRelationshipResolutionCaptureConflict({
        relationship,
        resolution,
        sourceObjects: input.sourceObjects,
        benchlingOrigin: input.benchlingOrigin,
        selectedSnapshotStableIdsAreAuthoritative: isLocalBundleRun(input.run),
      }) !== null
    ) {
      continue;
    }
    const targets = input.sourceObjects.filter(
      (sourceObject) =>
        sourceObject.id === targetIdentity || sourceObject.stableId === targetIdentity
    );
    if (targets.length === 1 && !selectedIdentityIds.has(targets[0].id)) {
      approvedDependencyIds.add(targets[0].id);
    }
  }
  const approvedOneHopDependencySourceObjectIds = sortedUniqueSourceIds([...approvedDependencyIds]);

  const issues: MigrationIssue[] = [];
  const projection = input.collectionProjection;
  const importedDependencyIds = new Set<string>();
  if (!projection) {
    issues.push(
      blockingValidation('Direct Folder import scope is missing its native collection projection.')
    );
  } else {
    const receiptsBySourceObjectId = groupBy(input.receipts, (receipt) => receipt.sourceObjectId);
    const dependencyMemberships = projection.objectMemberships.filter(
      (membership) => membership.scopeRole === 'one_hop_dependency'
    );
    for (const membership of dependencyMemberships) {
      const matchingReceipts = receiptsBySourceObjectId.get(membership.sourceObjectId) ?? [];
      if (
        matchingReceipts.length === 1 &&
        matchingReceipts[0].destinationObjectId === membership.destinationObjectId
      ) {
        importedDependencyIds.add(membership.sourceObjectId);
      }
    }

    const projectedSelectedIds = sortedUniqueSourceIds(projection.selectedSourceObjectIds);
    const projectedDependencyIds = sortedUniqueSourceIds(
      projection.oneHopDependencySourceObjectIds
    );
    const dependencyMembershipIds = sortedUniqueSourceIds(
      dependencyMemberships.map((membership) => membership.sourceObjectId)
    );
    const projectionListsAreCanonical =
      canonicalValidationJson(projection.selectedSourceObjectIds) ===
        canonicalValidationJson(projectedSelectedIds) &&
      canonicalValidationJson(projection.oneHopDependencySourceObjectIds) ===
        canonicalValidationJson(projectedDependencyIds);
    if (
      !projectionListsAreCanonical ||
      canonicalStrings(projectedSelectedIds) !== canonicalStrings(selectedSourceObjectIds) ||
      canonicalStrings(projectedDependencyIds) !==
        canonicalStrings(approvedOneHopDependencySourceObjectIds) ||
      canonicalStrings(dependencyMembershipIds) !== canonicalStrings(projectedDependencyIds)
    ) {
      issues.push(
        blockingValidation(
          'Direct Folder projected scope does not match the exact reviewed one-hop authority.',
          {
            selectedSourceObjectIds,
            projectedSelectedSourceObjectIds: projectedSelectedIds,
            approvedOneHopDependencySourceObjectIds,
            projectedOneHopDependencySourceObjectIds: projectedDependencyIds,
            dependencyMembershipSourceObjectIds: dependencyMembershipIds,
          }
        )
      );
    }
  }

  const importedOneHopDependencySourceObjectIds = sortedUniqueSourceIds([...importedDependencyIds]);
  if (
    canonicalStrings(importedOneHopDependencySourceObjectIds) !==
    canonicalStrings(approvedOneHopDependencySourceObjectIds)
  ) {
    issues.push(
      blockingValidation(
        'Direct Folder imported one-hop dependencies do not exactly match the approved dependency set.',
        {
          approvedOneHopDependencySourceObjectIds,
          importedOneHopDependencySourceObjectIds,
        }
      )
    );
  }

  const evidence: ValidationDirectFolderImportScopeEvidence = {
    schema: 'dnaforge.migration.direct-folder-import-scope.v1',
    selectedSourceObjectIds,
    approvedOneHopDependencySourceObjectIds,
    importedOneHopDependencySourceObjectIds,
  };
  return {
    ...section(
      approvedOneHopDependencySourceObjectIds.length,
      importedOneHopDependencySourceObjectIds.length,
      deduplicateIssues(issues)
    ),
    evidence,
  };
}

function sortedUniqueSourceIds(sourceObjectIds: readonly string[]): string[] {
  return [...new Set(sourceObjectIds)].sort(compareValidationCodeUnits);
}

function validateCollections(
  run: MigrationRun,
  sourceObjects: readonly SourceObject[],
  receipts: readonly ProjectionReceipt[],
  scopedFolders: readonly ScopedFolderMetadata[],
  projection: CollectionProjection | null,
  resolutions: readonly RelationshipResolution[],
  benchlingOrigin: string | undefined,
  workspaceAppendHierarchyCaptures: readonly WorkspaceAppendHierarchyCapture[],
  materializedSourceIds: ReadonlySet<string>
): ValidationReportV2['collections'] {
  const issues: MigrationIssue[] = [];
  const selectedRootSourceIds = scopeRootIds(run);
  const sourceIdentityHash = migrationRunSourceIdentityHash(run);
  if (run.scope.kind === 'file') {
    if (projection || scopedFolders.length > 0 || workspaceAppendHierarchyCaptures.length > 0) {
      issues.push(
        blockingValidation('File migration unexpectedly contains folder collection evidence.')
      );
    }
    return {
      ...section(0, projection?.collections.length ?? 0, issues),
      expectedMemberships: 0,
      actualMemberships: 0,
      selectedRootSourceIds: [],
      evidence: [],
    };
  }

  let folderAuthority;
  try {
    folderAuthority = mergeWorkspaceAppendFolderAuthority({
      scope: run.scope,
      sourceAccountHash: migrationRunSourceIdentityHash(run) ?? '',
      scopedFolders,
      captures: workspaceAppendHierarchyCaptures,
    });
  } catch (error) {
    issues.push(
      blockingValidation(
        error instanceof Error
          ? `Workspace append folder authority is invalid: ${error.message}`
          : 'Workspace append folder authority is invalid.'
      )
    );
    folderAuthority = { folders: scopedFolders, appendedFolderIds: new Set<string>() };
  }
  const authorizedFolders = folderAuthority.folders;
  const folderById = uniqueMap(authorizedFolders, (folder) => folder.ref.id);
  const expectedFolderIds = expectedCollectionFolderIds(
    run,
    folderById,
    folderAuthority.appendedFolderIds,
    issues
  );
  if (!projection) {
    issues.push(blockingValidation('Selected folder scope is missing native collection evidence.'));
    return {
      ...section(expectedFolderIds.size, 0, issues),
      expectedMemberships: expectedCollectionMemberships(sourceObjects, expectedFolderIds).length,
      actualMemberships: 0,
      selectedRootSourceIds,
      evidence: [],
    };
  }

  if (
    projection.scopeKind !== run.scope.kind ||
    projection.sourceAccountHash !== sourceIdentityHash ||
    canonicalStrings(projection.selectedRootSourceIds) !== canonicalStrings(selectedRootSourceIds)
  ) {
    issues.push(
      blockingValidation('Collection projection does not match the confirmed scope binding.')
    );
  }

  const receiptBySourceId = uniqueMap(receipts, (receipt) => receipt.sourceObjectId);
  const collectionsBySourceId = uniqueMap(
    projection.collections,
    (collection) => collection.provenance.sourceFolderId
  );
  const destinationCollectionIds = new Set(
    projection.collections.map((collection) => collection.id)
  );
  let validCollections = 0;
  for (const folderId of expectedFolderIds) {
    const folder = folderById.get(folderId);
    const collection = collectionsBySourceId.get(folderId);
    if (
      !folder ||
      !folder.childrenEnumerated ||
      folder.sourceAccountHash !== sourceIdentityHash ||
      !collection ||
      collection.provenance.sourceAccountHash !== sourceIdentityHash
    ) {
      issues.push(
        blockingValidation(`Folder ${folderId} is missing complete native collection evidence.`, {
          sourceFolderId: folderId,
        })
      );
    } else {
      const expectedParentId =
        folder.parentFolderId && expectedFolderIds.has(folder.parentFolderId)
          ? (collectionsBySourceId.get(folder.parentFolderId)?.id ?? null)
          : null;
      const expectedChildIds = authorizedFolders
        .filter(
          (candidate) =>
            candidate.parentFolderId === folderId && expectedFolderIds.has(candidate.ref.id)
        )
        .map((candidate) => collectionsBySourceId.get(candidate.ref.id)?.id)
        .filter((id): id is string => id !== undefined)
        .sort();
      const expectedExcludedIds =
        run.scope.kind === 'folder'
          ? authorizedFolders
              .filter(
                (candidate) =>
                  candidate.parentFolderId === folderId && !expectedFolderIds.has(candidate.ref.id)
              )
              .map((candidate) => candidate.ref.id)
              .sort()
          : [];
      if (
        collection.parentCollectionId !== expectedParentId ||
        canonicalStrings(collection.childCollectionIds) !== canonicalStrings(expectedChildIds) ||
        canonicalStrings(
          collection.excludedChildFolders.map((candidate) => candidate.sourceFolderId)
        ) !== canonicalStrings(expectedExcludedIds)
      ) {
        issues.push(
          blockingValidation(
            `Collection ${collection.id} does not reproduce its folder boundary.`,
            {
              sourceFolderId: folderId,
            }
          )
        );
      } else {
        validCollections += 1;
      }
    }
  }
  for (const sourceFolderId of collectionsBySourceId.keys()) {
    if (!expectedFolderIds.has(sourceFolderId)) {
      issues.push(
        blockingValidation(`Collection evidence escaped selected scope at ${sourceFolderId}.`, {
          sourceFolderId,
        })
      );
    }
  }

  const expectedMembershipPairs = expectedCollectionMemberships(sourceObjects, expectedFolderIds);
  let validMemberships = 0;
  const membershipBySourceId = uniqueMap(
    projection.objectMemberships,
    (membership) => membership.sourceObjectId
  );
  if (isLocalBundleRun(run)) {
    const selectedLocalObjects = sourceObjects.filter(
      (sourceObject) =>
        materializedSourceIds.has(sourceObject.id) ||
        sourceObject.memberships.some((membership) => expectedFolderIds.has(membership))
    );
    const selectedRelationships = new Map<string, SourceObject['relationships'][number]>();
    for (const sourceObject of selectedLocalObjects) {
      for (const relationship of sourceObject.relationships) {
        selectedRelationships.set(relationship.id, relationship);
      }
    }
    const exactDirectTargetIdentities = new Set(
      resolutions.flatMap((resolution) => {
        const selectedRelationship = selectedRelationships.get(resolution.relationshipId);
        return selectedRelationship?.sourceObjectId === resolution.sourceObjectId &&
          resolution.classification === 'exact' &&
          !resolution.requiresTargetedRead &&
          resolution.targetSourceId?.trim() &&
          exactRelationshipResolutionCaptureConflict({
            relationship: selectedRelationship,
            resolution,
            sourceObjects,
            benchlingOrigin,
            selectedSnapshotStableIdsAreAuthoritative: true,
          }) === null
          ? [resolution.targetSourceId.trim()]
          : [];
      })
    );
    const dependencyLocalObjects = sourceObjects.filter(
      (sourceObject) =>
        !selectedLocalObjects.includes(sourceObject) &&
        (exactDirectTargetIdentities.has(sourceObject.id) ||
          exactDirectTargetIdentities.has(sourceObject.stableId))
    );
    const expectedSelectedSourceObjectIds = selectedLocalObjects.map(
      (sourceObject) => sourceObject.id
    );
    const expectedDependencySourceObjectIds = dependencyLocalObjects.map(
      (sourceObject) => sourceObject.id
    );
    if (
      canonicalStrings(projection.selectedSourceObjectIds) !==
        canonicalStrings(expectedSelectedSourceObjectIds) ||
      canonicalStrings(projection.oneHopDependencySourceObjectIds) !==
        canonicalStrings(expectedDependencySourceObjectIds) ||
      membershipBySourceId.size !== sourceObjects.length ||
      selectedLocalObjects.length + dependencyLocalObjects.length !== sourceObjects.length
    ) {
      issues.push(
        blockingValidation(
          'Local Folder collection projection does not exactly cover its decoded source objects.'
        )
      );
    }
    for (const sourceObject of sourceObjects) {
      const sourceMembershipIds = [...new Set(sourceObject.memberships)].sort();
      const membership = membershipBySourceId.get(sourceObject.id);
      const dependency = dependencyLocalObjects.includes(sourceObject);
      const validMembershipCardinality = dependency
        ? sourceMembershipIds.length === 0 && sourceObject.relationships.length === 0
        : materializedSourceIds.has(sourceObject.id) || sourceMembershipIds.length > 0;
      if (
        sourceMembershipIds.length !== sourceObject.memberships.length ||
        !validMembershipCardinality ||
        !sourceMembershipIds.every((sourceFolderId) => expectedFolderIds.has(sourceFolderId)) ||
        !membership ||
        canonicalStrings(membership.sourceMembershipIds) !==
          canonicalStrings(sourceMembershipIds) ||
        membership.omittedSourceMembershipIds.length !== 0 ||
        membership.destinationCollectionIds.length !== sourceMembershipIds.length ||
        membership.scopeRole !== (dependency ? 'one_hop_dependency' : 'selected')
      ) {
        issues.push({
          code: 'validation_failed',
          message: `Local source object ${sourceObject.id} does not have the exact selected-scope memberships.`,
          blocking: true,
          sourceObjectId: sourceObject.id,
        });
      }
    }
  }
  const actualMemberships = projection.objectMemberships.reduce(
    (count, membership) => count + membership.destinationCollectionIds.length,
    0
  );
  for (const pair of expectedMembershipPairs) {
    const membership = membershipBySourceId.get(pair.sourceObjectId);
    const receipt = receiptBySourceId.get(pair.sourceObjectId);
    const collection = collectionsBySourceId.get(pair.sourceFolderId);
    if (
      !membership ||
      !receipt ||
      membership.destinationObjectId !== receipt.destinationObjectId ||
      !membership.sourceMembershipIds.includes(pair.sourceFolderId) ||
      !collection ||
      !membership.destinationCollectionIds.includes(collection.id) ||
      !collection.memberObjectIds.includes(receipt.destinationObjectId)
    ) {
      issues.push({
        code: 'validation_failed',
        message: `Collection membership ${pair.sourceObjectId} -> ${pair.sourceFolderId} is missing durable projection evidence.`,
        blocking: true,
        sourceObjectId: pair.sourceObjectId,
        details: { sourceFolderId: pair.sourceFolderId },
      });
    } else {
      validMemberships += 1;
    }
  }
  for (const collection of projection.collections) {
    for (const childId of collection.childCollectionIds) {
      if (!destinationCollectionIds.has(childId)) {
        issues.push(
          blockingValidation(`Collection ${collection.id} references missing child ${childId}.`)
        );
      }
    }
    if (
      collection.parentCollectionId &&
      !destinationCollectionIds.has(collection.parentCollectionId)
    ) {
      issues.push(
        blockingValidation(
          `Collection ${collection.id} references missing parent ${collection.parentCollectionId}.`
        )
      );
    }
  }
  issues.push(
    ...countIssues('collection memberships', expectedMembershipPairs.length, actualMemberships)
  );
  if (validMemberships !== expectedMembershipPairs.length) {
    issues.push(
      blockingValidation(
        `Only ${validMemberships} of ${expectedMembershipPairs.length} collection memberships have complete bidirectional evidence.`
      )
    );
  }

  return {
    ...section(expectedFolderIds.size, validCollections, deduplicateIssues(issues)),
    expectedMemberships: expectedMembershipPairs.length,
    actualMemberships,
    selectedRootSourceIds,
    evidence: projection.collections
      .map((collection) => ({
        sourceFolderId: collection.provenance.sourceFolderId,
        destinationCollectionId: collection.id,
        parentCollectionId: collection.parentCollectionId,
        childCollectionIds: [...collection.childCollectionIds].sort(),
        memberObjectIds: [...collection.memberObjectIds].sort(),
        excludedChildFolderIds: collection.excludedChildFolders
          .map((folder) => folder.sourceFolderId)
          .sort(),
      }))
      .sort((left, right) => left.sourceFolderId.localeCompare(right.sourceFolderId)),
  };
}

function validateRelationships(
  sourceObjects: SourceObject[],
  resolutions: RelationshipResolution[],
  options: Readonly<{
    targetSourceObjects: readonly SourceObject[];
    allowUnresolvedPlaceholders?: boolean;
    benchlingOrigin: string | undefined;
    selectedSnapshotStableIdsAreAuthoritative?: boolean;
  }>
): {
  expected: number;
  actual: number;
  countsByClass: Record<RelationshipResolutionClass, number>;
  issues: MigrationIssue[];
} {
  const relationships = sourceObjects.flatMap((sourceObject) => sourceObject.relationships);
  const relationshipsById = new Map(
    relationships.map((relationship) => [relationship.id, relationship] as const)
  );
  const relationshipIds = new Set(relationshipsById.keys());
  const resolutionCounts = countValues(resolutions.map((resolution) => resolution.relationshipId));
  const issues: MigrationIssue[] = [];
  const countsByClass = Object.fromEntries(
    RESOLUTION_CLASSES.map((classification) => [classification, 0])
  ) as Record<RelationshipResolutionClass, number>;

  for (const resolution of resolutions) {
    countsByClass[resolution.classification] += 1;

    if (!relationshipIds.has(resolution.relationshipId)) {
      issues.push({
        code: 'internal_invariant',
        message: `Relationship resolution ${resolution.relationshipId} has no captured source relationship.`,
        blocking: true,
        sourceObjectId: resolution.sourceObjectId,
        relationshipId: resolution.relationshipId,
      });
    }

    const capturedRelationship = relationshipsById.get(resolution.relationshipId);
    if (capturedRelationship) {
      const captureConflict = exactRelationshipResolutionCaptureConflict({
        relationship: capturedRelationship,
        resolution,
        sourceObjects: options.targetSourceObjects,
        benchlingOrigin: options.benchlingOrigin,
        selectedSnapshotStableIdsAreAuthoritative:
          options.selectedSnapshotStableIdsAreAuthoritative,
      });
      if (captureConflict) {
        issues.push({
          code: 'internal_invariant',
          message: `Exact relationship resolution ${resolution.relationshipId} conflicts with its immutable source capture: ${captureConflict}.`,
          blocking: true,
          sourceObjectId: resolution.sourceObjectId,
          relationshipId: resolution.relationshipId,
        });
      }
    }

    if ((resolutionCounts.get(resolution.relationshipId) ?? 0) !== 1) {
      issues.push({
        code: 'internal_invariant',
        message: `Relationship ${resolution.relationshipId} has multiple resolution records.`,
        blocking: true,
        sourceObjectId: resolution.sourceObjectId,
        relationshipId: resolution.relationshipId,
      });
    }

    if (resolution.classification === 'heuristic' || resolution.classification === 'ambiguous') {
      issues.push({
        code: 'validation_failed',
        message: `Internal relationship ${resolution.relationshipId} is ${resolution.classification}; exact evidence or explicit source-broken evidence is required.`,
        blocking: true,
        sourceObjectId: resolution.sourceObjectId,
        relationshipId: resolution.relationshipId,
        details: {
          classification: resolution.classification,
          candidateSourceIds: resolution.candidateSourceIds,
          reason: resolution.reason,
        },
      });
    }

    if (resolution.classification === 'unresolved') {
      issues.push({
        code: 'required_target_missing',
        message: options.allowUnresolvedPlaceholders
          ? `Relationship ${resolution.relationshipId} is retained as an offline placeholder; the selected local export did not include its target.`
          : resolution.requiresTargetedRead
            ? `Readable Benchling target for relationship ${resolution.relationshipId} was not acquired.`
            : `Internal relationship ${resolution.relationshipId} remains unresolved.`,
        blocking: !options.allowUnresolvedPlaceholders,
        sourceObjectId: resolution.sourceObjectId,
        relationshipId: resolution.relationshipId,
        details: {
          reason: resolution.reason,
          ...(options.allowUnresolvedPlaceholders ? { preservedAsPlaceholder: true } : {}),
        },
      });
    }
  }

  for (const relationship of relationships) {
    if (!resolutionCounts.has(relationship.id)) {
      issues.push({
        code: 'required_target_missing',
        message: `Relationship ${relationship.id} has no resolution evidence.`,
        blocking: true,
        sourceObjectId: relationship.sourceObjectId,
        relationshipId: relationship.id,
      });
    }
  }

  return {
    expected: relationships.length,
    actual: resolutions.length,
    countsByClass,
    issues: deduplicateIssues(issues),
  };
}

function validateHashes(
  snapshot: SourceSnapshot,
  sourceObjects: SourceObject[],
  receipts: ProjectionReceipt[],
  archiveIntegrity: ArchiveIntegrityEvidence,
  projectionIntegrity?: ProjectionIntegrityEvidence
): { expectedCount: number; validCount: number; issues: MigrationIssue[] } {
  const preservedRawSources = sourceObjects.flatMap((sourceObject) => {
    if (!isRecord(sourceObject.content)) return [];
    const rawAccess = sourceObject.content.rawAccess;
    if (!Object.prototype.hasOwnProperty.call(sourceObject.content, 'rawAccess')) return [];
    const value = sourceObject.content.sha256;
    const sizeBytes = sourceObject.content.sizeBytes;
    return [
      {
        value: typeof value === 'string' ? value : '',
        label: `preserved raw source on ${sourceObject.stableId}`,
        sourceObjectId: sourceObject.id,
        stableId: sourceObject.stableId,
        archivePartId:
          isRecord(rawAccess) && typeof rawAccess.archivePartId === 'string'
            ? rawAccess.archivePartId
            : '',
        entryPath:
          isRecord(rawAccess) && typeof rawAccess.entryPath === 'string' ? rawAccess.entryPath : '',
        sizeBytes: Number.isSafeInteger(sizeBytes) && (sizeBytes as number) >= 0 ? sizeBytes : -1,
      },
    ];
  });
  const hashes: Array<{ value: string; label: string; sourceObjectId?: string }> = [
    ...[...snapshot.parts]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((part) => ({
        value: part.sha256,
        label: `snapshot part ${part.id}`,
        sourceObjectId: part.sourceObjectId ?? undefined,
      })),
    ...sourceObjects.flatMap((sourceObject) =>
      sourceObject.attachmentHashes.map((value, index) => ({
        value: canonicalSha256Hex(value) ?? value,
        label: `attachment ${index + 1} on ${sourceObject.stableId}`,
        sourceObjectId: sourceObject.id,
      }))
    ),
    ...preservedRawSources.map(({ value, label, sourceObjectId }) => ({
      value: canonicalSha256Hex(value) ?? value,
      label,
      sourceObjectId,
    })),
    ...receipts.flatMap((receipt) => [
      {
        value: receipt.sourceHash,
        label: `source hash on receipt ${receipt.id}`,
        sourceObjectId: receipt.sourceObjectId,
      },
      {
        value: receipt.destinationHash,
        label: `destination hash on receipt ${receipt.id}`,
        sourceObjectId: receipt.sourceObjectId,
      },
    ]),
    ...(projectionIntegrity?.destinationIntegrity
      ? [
          {
            value: projectionIntegrity.destinationIntegrity.receiptLedgerSha256,
            label: 'canonical projection receipt ledger hash',
          },
          ...projectionIntegrity.destinationIntegrity.artifacts.map((artifact) => ({
            value: artifact.sha256,
            label: `destination artifact hash for ${artifact.path}`,
          })),
        ]
      : []),
  ];

  const issues: MigrationIssue[] = [];
  let validCount = 0;
  for (const hash of hashes) {
    if (SHA256_HEX.test(hash.value)) {
      validCount += 1;
    } else {
      issues.push({
        code: 'hash_mismatch',
        message: `Invalid SHA-256 for ${hash.label}.`,
        blocking: true,
        sourceObjectId: hash.sourceObjectId,
        details: { value: hash.value },
      });
    }
  }

  const manifestEntriesByRawSource = new Map<string, ArchiveIntegrityEvidence['manifestEntries']>();
  for (const entry of archiveIntegrity.manifestEntries) {
    const key = rawManifestAssociationKey(
      entry.sourceObjectId,
      entry.archivePartId,
      entry.entryPath,
      canonicalSha256Hex(entry.sha256),
      entry.sizeBytes
    );
    const entries = manifestEntriesByRawSource.get(key) ?? [];
    entries.push(entry);
    manifestEntriesByRawSource.set(key, entries);
  }
  const snapshotPartById = new Map(
    archiveIntegrity.snapshotParts.map((part) => [part.partId, part])
  );
  for (const preserved of preservedRawSources) {
    const normalized = canonicalSha256Hex(preserved.value);
    const preservedSizeBytes = typeof preserved.sizeBytes === 'number' ? preserved.sizeBytes : null;
    const manifestMatches =
      manifestEntriesByRawSource.get(
        rawManifestAssociationKey(
          preserved.sourceObjectId,
          preserved.archivePartId,
          preserved.entryPath,
          normalized,
          preservedSizeBytes
        )
      ) ?? [];
    const manifestMatch = manifestMatches.length === 1 ? manifestMatches[0] : null;
    const candidatePartIds = new Set([
      preserved.archivePartId,
      ...(manifestMatch?.containerPartId ? [manifestMatch.containerPartId] : []),
    ]);
    const partMatches = [...candidatePartIds]
      .map((partId) => snapshotPartById.get(partId))
      .filter(
        (part): part is ArchiveIntegrityEvidence['snapshotParts'][number] => part !== undefined
      );
    const part = partMatches.length === 1 ? partMatches[0] : null;
    const nestedSupplementalAssociationValid =
      part !== null &&
      manifestMatch !== null &&
      part.kind === 'supplemental_local_export' &&
      part.partId === manifestMatch.containerPartId &&
      part.sourceObjectId === preserved.sourceObjectId &&
      canonicalSha256Hex(part.sha256) === canonicalSha256Hex(manifestMatch.containerSha256 ?? '') &&
      part.sizeBytes === manifestMatch.containerSizeBytes;
    const nestedLocalExportAssociationValid =
      part !== null &&
      manifestMatch !== null &&
      part.kind === 'local_export' &&
      part.partId === manifestMatch.containerPartId &&
      part.sourceObjectId === null &&
      canonicalSha256Hex(part.sha256) === canonicalSha256Hex(manifestMatch.containerSha256 ?? '') &&
      part.sizeBytes === manifestMatch.containerSizeBytes;
    const directPartAssociationValid =
      part !== null &&
      (part.kind === 'export_archive'
        ? part.sourceObjectId === null
        : part.sourceObjectId === preserved.sourceObjectId &&
          canonicalSha256Hex(part.sha256) === normalized &&
          part.sizeBytes === preservedSizeBytes);
    const partAssociationValid =
      nestedSupplementalAssociationValid ||
      nestedLocalExportAssociationValid ||
      directPartAssociationValid;
    if (
      !normalized ||
      preserved.archivePartId.length === 0 ||
      preserved.entryPath.length === 0 ||
      preservedSizeBytes === null ||
      preservedSizeBytes < 0 ||
      manifestMatches.length !== 1 ||
      !partAssociationValid
    ) {
      issues.push({
        code: 'hash_mismatch',
        message: `Preserved raw source ${preserved.entryPath || '(missing path)'} on ${preserved.stableId} is not exactly linked to one verified archive manifest entry and parent part.`,
        blocking: true,
        sourceObjectId: preserved.sourceObjectId,
        details: {
          archivePartId: preserved.archivePartId,
          entryPath: preserved.entryPath,
          sha256: preserved.value,
          sizeBytes: preservedSizeBytes,
          manifestMatchCount: manifestMatches.length,
          snapshotPartMatchCount: partMatches.length,
          manifestContainerPartId: manifestMatch?.containerPartId ?? null,
          manifestContainerSha256: manifestMatch?.containerSha256 ?? null,
          manifestContainerSizeBytes: manifestMatch?.containerSizeBytes ?? null,
          snapshotPartKind: part?.kind ?? null,
          snapshotPartSha256: part?.sha256 ?? null,
          snapshotPartSizeBytes: part?.sizeBytes ?? null,
        },
      });
    }
  }

  for (const failure of projectionIntegrity?.failures ?? []) {
    issues.push({
      code: 'hash_mismatch',
      message: failure.message,
      blocking: true,
      ...(failure.sourceObjectId ? { sourceObjectId: failure.sourceObjectId } : {}),
      details: {
        receiptId: failure.receiptId,
        destinationPath: failure.destinationPath,
      },
    });
  }
  issues.push(...countIssues('hashes', hashes.length, validCount, 'hash_mismatch'));
  return { expectedCount: hashes.length, validCount, issues };
}

function rawManifestAssociationKey(
  sourceObjectId: string | null,
  archivePartId: string | null,
  entryPath: string,
  sha256: string | null,
  sizeBytes: number | null
): string {
  return JSON.stringify([sourceObjectId, archivePartId, entryPath, sha256, sizeBytes]);
}

function validateRendering(
  renderChecks: MigrationRenderCheck[],
  sourceObjectIds: Set<string>,
  expectedRenderObjectIds: string[]
): { passedCount: number; issues: MigrationIssue[] } {
  const issues: MigrationIssue[] = [];
  let passedCount = 0;
  const expectedIds = new Set(expectedRenderObjectIds);
  const checkCounts = countValues(renderChecks.map((check) => check.sourceObjectId));

  for (const sourceObjectId of expectedIds) {
    if (!sourceObjectIds.has(sourceObjectId)) {
      issues.push({
        code: 'validation_failed',
        message: `Required render target ${sourceObjectId} is outside the captured snapshot.`,
        blocking: true,
        sourceObjectId,
      });
    } else if ((checkCounts.get(sourceObjectId) ?? 0) !== 1) {
      issues.push({
        code: 'validation_failed',
        message: `Required render target ${sourceObjectId} has ${checkCounts.get(sourceObjectId) ?? 0} checks; exactly one is required.`,
        blocking: true,
        sourceObjectId,
      });
    }
  }

  for (const check of renderChecks) {
    const referencesCapturedObject = sourceObjectIds.has(check.sourceObjectId);
    const wasExpected = expectedIds.has(check.sourceObjectId);
    if (
      check.passed &&
      referencesCapturedObject &&
      wasExpected &&
      checkCounts.get(check.sourceObjectId) === 1
    ) {
      passedCount += 1;
    }
    if (!referencesCapturedObject) {
      issues.push({
        code: 'validation_failed',
        message: `Render check references unknown source object ${check.sourceObjectId}.`,
        blocking: true,
        sourceObjectId: check.sourceObjectId,
      });
    } else if (!wasExpected) {
      issues.push({
        code: 'validation_failed',
        message: `Render check for ${check.sourceObjectId} was not in the deterministic validation sample.`,
        blocking: true,
        sourceObjectId: check.sourceObjectId,
      });
    } else if (!check.passed) {
      issues.push({
        code: 'validation_failed',
        message: check.message ?? `Destination render failed for ${check.sourceObjectId}.`,
        blocking: true,
        sourceObjectId: check.sourceObjectId,
      });
    }
  }

  return { passedCount, issues };
}

function expectedCollectionFolderIds(
  run: MigrationRun,
  folderById: ReadonlyMap<string, ScopedFolderMetadata>,
  appendedFolderIds: ReadonlySet<string>,
  issues: MigrationIssue[]
): Set<string> {
  const rootIds = scopeRootIds(run);
  for (const rootId of rootIds) {
    if (!folderById.has(rootId)) {
      issues.push(
        blockingValidation(`Selected folder ${rootId} is absent from the persisted scope boundary.`)
      );
    }
  }
  if (run.scope.kind === 'folder') return new Set([...rootIds, ...appendedFolderIds]);
  if (run.scope.kind === 'file') return new Set();

  const roots = new Set(rootIds);
  const included = new Set<string>();
  for (const folder of folderById.values()) {
    let current: ScopedFolderMetadata | undefined = folder;
    const visited = new Set<string>();
    while (current) {
      if (visited.has(current.ref.id)) {
        issues.push(blockingValidation(`Folder boundary contains a cycle at ${current.ref.id}.`));
        break;
      }
      visited.add(current.ref.id);
      if (roots.has(current.ref.id)) {
        included.add(folder.ref.id);
        break;
      }
      current = current.parentFolderId ? folderById.get(current.parentFolderId) : undefined;
    }
  }
  return included;
}

function scopeRootIds(run: MigrationRun): string[] {
  if (run.scope.kind === 'file') return [];
  if (run.scope.kind === 'folder') return [run.scope.folder.id];
  return [...new Set(run.scope.roots.map((root) => root.id))].sort();
}

function expectedCollectionMemberships(
  sourceObjects: readonly SourceObject[],
  expectedFolderIds: ReadonlySet<string>
): Array<{ sourceObjectId: string; sourceFolderId: string }> {
  return sourceObjects
    .flatMap((sourceObject) =>
      [...new Set(sourceObject.memberships)]
        .filter((sourceFolderId) => expectedFolderIds.has(sourceFolderId))
        .map((sourceFolderId) => ({ sourceObjectId: sourceObject.id, sourceFolderId }))
    )
    .sort(
      (left, right) =>
        left.sourceObjectId.localeCompare(right.sourceObjectId) ||
        left.sourceFolderId.localeCompare(right.sourceFolderId)
    );
}

function formulaEvidenceKey(entry: {
  sourceObjectId: string;
  locator: string;
  formula: string;
}): string {
  return `${entry.sourceObjectId}\0${entry.locator}\0${entry.formula}`;
}

function canonicalStrings(values: readonly string[]): string {
  return JSON.stringify([...new Set(values)].sort());
}

function uniqueMap<T>(values: readonly T[], key: (value: T) => string): Map<string, T> {
  return new Map(values.map((value) => [key(value), value]));
}

function blockingValidation(message: string, details?: Record<string, unknown>): MigrationIssue {
  return {
    code: 'validation_failed',
    message,
    blocking: true,
    ...(details ? { details } : {}),
  };
}

function blockingInvariant(message: string, details?: Record<string, unknown>): MigrationIssue {
  return {
    code: 'internal_invariant',
    message,
    blocking: true,
    ...(details ? { details } : {}),
  };
}

function section(expected: number, actual: number, issues: MigrationIssue[]): ValidationSection {
  return {
    expected,
    actual,
    passed: expected === actual && !issues.some((issue) => issue.blocking),
    issues: [...issues],
  };
}

function countIssues(
  label: string,
  expected: number,
  actual: number,
  code: MigrationIssue['code'] = 'validation_failed'
): MigrationIssue[] {
  if (expected === actual) return [];
  return [
    {
      code,
      message: `Expected ${expected} ${label}, but validated ${actual}.`,
      blocking: true,
      details: { expected, actual },
    },
  ];
}

function countValues(values: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function compareSourceObjects(left: SourceObject, right: SourceObject): number {
  return left.stableId.localeCompare(right.stableId) || left.id.localeCompare(right.id);
}

function compareBySourceIdentity<T extends { sourceObjectId: string }>(
  left: T,
  right: T,
  stableIdentityById: Map<string, string>,
  tieBreaker: keyof T
): number {
  const leftIdentity = stableIdentityById.get(left.sourceObjectId) ?? left.sourceObjectId;
  const rightIdentity = stableIdentityById.get(right.sourceObjectId) ?? right.sourceObjectId;
  return (
    leftIdentity.localeCompare(rightIdentity) ||
    String(left[tieBreaker] ?? '').localeCompare(String(right[tieBreaker] ?? ''))
  );
}

function sortIssues(
  issues: MigrationIssue[],
  stableIdentityById: Map<string, string>
): MigrationIssue[] {
  return [...issues].sort((left, right) => {
    const leftIdentity = left.sourceObjectId
      ? (stableIdentityById.get(left.sourceObjectId) ?? left.sourceObjectId)
      : '';
    const rightIdentity = right.sourceObjectId
      ? (stableIdentityById.get(right.sourceObjectId) ?? right.sourceObjectId)
      : '';
    return (
      leftIdentity.localeCompare(rightIdentity) ||
      (left.relationshipId ?? '').localeCompare(right.relationshipId ?? '') ||
      left.code.localeCompare(right.code) ||
      left.message.localeCompare(right.message)
    );
  });
}

function deduplicateIssues(issues: MigrationIssue[]): MigrationIssue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = [issue.code, issue.sourceObjectId, issue.relationshipId, issue.message].join('\0');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
