import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import { createFileTestDb, createTestDb, openFileTestDb } from '../__tests__/test-db';
import {
  isValidationReportV2,
  type MigrationRun,
  type ProjectionReceipt,
  type RelationshipResolution,
  type SourceSnapshot,
  type MigrationScope,
  type SourceSnapshotPart,
  type SourceObject,
  type ValidationReport,
} from '../../shared/benchling-migration';
import { transitionMigrationRun } from './state-machine';
import { scientificSourceObjectSha256 } from './recovered-source-object';
import { projectionSourceHash } from './projection';
import {
  MigrationStore,
  RecoveredSourceObjectContentConflictError,
  type LinkedItemRecoveryArtifact,
  type LinkedItemRecoveryAttempt,
  type LinkedItemRecoveryCapture,
  type WorkspaceAppendHierarchyCapture,
} from './store';

function makeRun(overrides: Partial<MigrationRun> = {}): MigrationRun {
  return {
    version: 1,
    id: 'run-1',
    workspaceId: 'workspace-1',
    workspacePath: '/tmp/workspace-1/repo',
    displayName: 'Benchling import',
    scope: {
      version: 1,
      kind: 'file',
      source: {
        id: 'seq_1',
        url: 'https://example.benchling.com/example/seq_1',
        objectType: 'dna_sequence',
      },
    },
    binding: null,
    state: 'draft',
    resumeState: null,
    attempt: 0,
    converterVersions: { artifact: '1' },
    createdAt: '2026-07-17T00:00:00.000Z',
    updatedAt: '2026-07-17T00:00:00.000Z',
    startedAt: null,
    unlockedAt: null,
    lastError: null,
    ...overrides,
  };
}

function makeReceipt(
  overrides: Partial<Extract<ProjectionReceipt, { destination?: undefined }>> = {}
): ProjectionReceipt {
  return {
    id: 'receipt-1',
    runId: 'run-1',
    sourceObjectId: 'seq_1',
    destinationObjectId: 'sequence/seq_1',
    destinationPath: 'Benchling Imports/sequence__seq_1.gb',
    projection: 'native',
    converterId: 'genbank',
    converterVersion: '1',
    sourceHash: 'a'.repeat(64),
    destinationHash: 'b'.repeat(64),
    warnings: [],
    exception: null,
    createdAt: '2026-07-17T00:00:01.000Z',
    ...overrides,
  };
}

function makeReadyLocalRecoveryRun(): MigrationRun {
  return makeRun({
    scope: {
      version: 1,
      kind: 'folder',
      folder: {
        id: 'lib_local_recovery',
        url: 'https://benchling.com/example/f_/lib_local_recovery/',
        objectType: 'folder',
      },
      includeChildren: false,
      includeArchived: false,
      acquisition: 'local_bundle',
    },
    binding: null,
    state: 'ready_to_unlock',
    startedAt: '2026-08-13T10:00:00.000Z',
    updatedAt: '2026-08-13T10:00:05.000Z',
    localExportArtifact: {
      schema: 'dnaforge.benchling.local-export-artifact.v1',
      format: 'zip',
      logicalFilename: 'original.zip',
      sha256: `sha256:${'1'.repeat(64)}`,
      sizeBytes: 1_000,
      immutableLocalPath: '/private/archive/original',
      capturedAt: '2026-08-13T10:00:01.000Z',
      archive: {
        entryCount: 10,
        totalCompressedEntryBytes: 800,
        totalUncompressedEntryBytes: 1_600,
      },
      resources: [],
    },
  });
}

function makeRecoveryIntake(index: number) {
  return {
    schema: 'dnaforge.benchling.local-export-intake.v1',
    sourcePath: `/Users/scientist/Downloads/supplement-${index}.zip`,
    logicalFilename: `supplement-${index}.zip`,
    format: 'zip',
    selectedAt: `2026-08-13T10:01:0${index}.000Z`,
    sourceIdentity: {
      deviceId: '1',
      inode: String(100 + index),
      sizeBytes: 100 + index,
      modifiedTimeNs: String(1_000 + index),
      changedTimeNs: String(2_000 + index),
    },
    plannedResources: [],
    plannedCopyBytes: 100 + index,
  } as const;
}

function makeRecoveryAttempt(
  overrides: Partial<LinkedItemRecoveryAttempt> = {}
): LinkedItemRecoveryAttempt {
  const descriptors = [makeRecoveryIntake(1), makeRecoveryIntake(2)];
  return {
    schema: 'dnaforge.benchling.linked-item-recovery-attempt.v1',
    id: 'linked-recovery-attempt-1',
    runId: 'run-1',
    mode: 'linked_item_recovery',
    state: 'copying',
    resumeState: null,
    recoveryPlan: {
      schema: 'dnaforge.benchling.linked-item-recovery-validation.v1',
      organizationBaseUrl: 'https://benchling.com/example',
      relationshipCount: 1,
      uniqueTargetCount: 1,
      folderCount: 1,
      recoveredUniqueObjectCount: 0,
      remainingUniqueObjectCount: 1,
      repairedRelationshipCount: 0,
      remainingRelationshipCount: 1,
      folders: [
        {
          sourceId: 'lib_EXAMPLE1',
          name: 'Example folder',
          sourceUrl: 'https://benchling.com/example/f/lib_EXAMPLE1-example-folder',
          targetCount: 1,
          relationshipCount: 1,
          countsByType: {
            dna_rna_sequence: 1,
            protein: 0,
            protocol: 0,
            other: 0,
          },
          recoveredTargetCount: 0,
        },
      ],
      targets: [
        {
          sourceId: 'seq_EXAMPLE1',
          name: 'Example sequence',
          sourceUrl:
            'https://benchling.com/example/f/lib_EXAMPLE1-example-folder/seq_EXAMPLE1-example-sequence',
          objectType: 'dna_rna_sequence',
          folderId: 'lib_EXAMPLE1',
          relationshipCount: 1,
          relationshipIds: ['rel_EXAMPLE1'],
          recovered: false,
        },
      ],
      attempts: [],
    },
    intakeDescriptors: descriptors,
    fileResults: [],
    artifactIds: [],
    selectedFileCount: descriptors.length,
    processedFileCount: 0,
    recoveredUniqueObjectCount: 0,
    repairedRelationshipCount: 0,
    retainedExistingObjectCount: 0,
    retainedExistingObjects: [],
    corroboratedExistingObjectCount: 0,
    pendingImportDecision: null,
    pendingImportDecisionResumeState: null,
    versionConflictResolution: { kind: 'none' },
    createdAt: '2026-08-13T10:01:00.000Z',
    updatedAt: '2026-08-13T10:01:00.000Z',
    completedAt: null,
    safeFailure: null,
    ...overrides,
  };
}

function makeRecoveryArtifact(
  overrides: Partial<
    Extract<
      LinkedItemRecoveryArtifact,
      { schema: 'dnaforge.benchling.linked-item-recovery-artifact.v1' }
    >
  > = {}
): Extract<
  LinkedItemRecoveryArtifact,
  { schema: 'dnaforge.benchling.linked-item-recovery-artifact.v1' }
> {
  return {
    schema: 'dnaforge.benchling.linked-item-recovery-artifact.v1',
    id: 'linked-recovery-artifact-1',
    runId: 'run-1',
    attemptId: 'linked-recovery-attempt-1',
    fileIndex: 0,
    artifact: {
      schema: 'dnaforge.benchling.local-export-artifact.v1',
      format: 'zip',
      logicalFilename: 'supplement-1.zip',
      sha256: `sha256:${'2'.repeat(64)}`,
      sizeBytes: 101,
      immutableLocalPath: '/private/archive/supplement-1',
      capturedAt: '2026-08-13T10:01:02.000Z',
      archive: {
        entryCount: 2,
        totalCompressedEntryBytes: 80,
        totalUncompressedEntryBytes: 160,
      },
      resources: [],
    },
    ...overrides,
  };
}

function makeAppendHierarchyCapture(
  overrides: Partial<WorkspaceAppendHierarchyCapture> = {}
): WorkspaceAppendHierarchyCapture {
  return {
    schema: 'dnaforge.benchling.workspace-append-hierarchy-capture.v1',
    id: 'workspace-append-hierarchy-capture-1',
    runId: 'run-1',
    attemptId: 'linked-recovery-attempt-1',
    artifactId: 'linked-recovery-artifact-1',
    artifactSha256: `sha256:${'2'.repeat(64)}`,
    destinationRootSourceId: 'lib_local_recovery',
    zipRootName: 'Selected Root',
    folders: [
      {
        sourceId: 'local_folder_dfa1f4dc02a6b986cfb6e54c',
        name: 'Alpha',
        parentSourceId: 'lib_local_recovery',
        archiveRelativePath: 'Alpha',
      },
    ],
    memberships: [
      {
        sourceObjectId: 'bfi_APPENDREGISTRY',
        folderSourceId: 'local_folder_dfa1f4dc02a6b986cfb6e54c',
      },
      {
        sourceObjectId: 'seq_APPEND',
        folderSourceId: 'local_folder_dfa1f4dc02a6b986cfb6e54c',
      },
    ],
    capturedAt: '2026-08-13T10:01:04.000Z',
    ...overrides,
  };
}

function makeRecoveredSourceObject(overrides: Partial<SourceObject> = {}): SourceObject {
  return {
    id: 'seq_recovered',
    stableId: 'seq_recovered',
    sourceType: 'dna_sequence',
    name: 'Recovered plasmid',
    aliases: [],
    sourceUrl: 'https://benchling.com/example/seq_recovered',
    sourcePath: 'Recovered plasmid (seq_recovered).gb',
    attachmentHashes: [],
    memberships: [],
    metadata: {
      nativeExport: { entryPath: 'Recovered plasmid (seq_recovered).gb' },
      linkedItemRecovery: { supplementaryExportSha256: `sha256:${'2'.repeat(64)}` },
    },
    content: { sequence: 'ATGC' },
    relationships: [],
    ...overrides,
  };
}

function makeBoundRun(overrides: Partial<MigrationRun> = {}): MigrationRun {
  return makeRun({
    binding: {
      version: 1,
      benchlingOrigin: 'https://example.benchling.com',
      benchlingAccountId: 'usr_1',
      benchlingAccountEmail: 'scientist@example.edu',
      benchlingOrganizationId: 'wrk_1',
      benchlingOrganizationName: 'Example Lab',
      chromePairingId: 'pairing-1',
      accountHash: 'sha256:account',
      confirmedAt: '2026-07-17T00:00:00Z',
    },
    ...overrides,
  });
}

function makeReport(): ValidationReport {
  const section = { expected: 1, actual: 1, passed: true, issues: [] };
  return {
    version: 1,
    runId: 'run-1',
    scope: makeRun().scope,
    snapshotId: 'snapshot-1',
    accountHash: 'sha256:account',
    generatedAt: '2026-07-17T00:00:02.000Z',
    passed: true,
    sourceObjects: section,
    attachments: { ...section, expected: 0, actual: 0 },
    memberships: { ...section, expected: 0, actual: 0 },
    relationships: {
      ...section,
      expected: 0,
      actual: 0,
      countsByClass: {
        exact: 0,
        heuristic: 0,
        ambiguous: 0,
        unresolved: 0,
        external: 0,
        source_broken: 0,
      },
    },
    projections: {
      ...section,
      native: 1,
      nativeRepresentations: { dnaSequence: 1, strain: 0, needsSequence: 0 },
      artifact: 0,
      exceptions: 0,
    },
    hashes: section,
    rendering: section,
    issues: [],
  };
}

describe('MigrationStore', () => {
  it('uses a scientific fingerprint that ignores acquisition-only provenance', () => {
    const base: SourceObject = {
      id: 'seq_REQ123',
      stableId: 'seq_REQ123',
      sourceType: 'dna_sequence',
      name: 'DNA',
      aliases: [],
      sourceUrl: 'https://benchling.com/org/f/lib_A/folder/seq_REQ123-dna',
      sourcePath: 'A (seq_REQ123).gb',
      attachmentHashes: [],
      memberships: [],
      metadata: {
        nativeExport: { archiveSha256: 'first' },
        linkedItemRecovery: { supplementaryExportSha256: 'first' },
        nativeRecordClassification: {
          classifierVersion: 'v1',
          rawSha256: 'same',
          rawAccess: { archivePartId: 'initial', entryPath: 'A (seq_REQ123).gb' },
        },
      },
      content: { moleculeType: 'DNA', bases: 'ACGT', topology: 'linear', annotations: [] },
      relationships: [],
    };
    const second = {
      ...base,
      sourcePath: 'renamed/A (seq_REQ123).gb',
      metadata: {
        nativeExport: { archiveSha256: 'second' },
        linkedItemRecovery: { supplementaryExportSha256: 'second' },
        nativeRecordClassification: {
          classifierVersion: 'v1',
          rawSha256: 'same',
          rawAccess: {
            archivePartId: 'supplemental',
            entryPath: 'renamed/A (seq_REQ123).gb',
          },
        },
      },
    };
    expect(scientificSourceObjectSha256(base)).toBe(scientificSourceObjectSha256(second));
  });

  it('uses stable indexed keys between bounded batches while preserving durable order', async () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const run = makeReadyLocalRecoveryRun();
    store.saveRun(run);
    const objects = [3, 1, 5, 2, 4].map((index) =>
      makeRecoveredSourceObject({
        id: `seq_recovered_${index}`,
        stableId: `seq_recovered_${index}`,
        name: `Recovered plasmid ${index}`,
      })
    );
    for (const sourceObject of objects) store.putSourceObject(run.id, sourceObject);
    let yieldCount = 0;

    await expect(
      store.listSourceObjectsCooperatively(run.id, {
        batchSize: 2,
        yieldToEventLoop: async () => {
          yieldCount += 1;
        },
      })
    ).resolves.toEqual(objects);
    expect(yieldCount).toBe(2);

    await expect(store.listSourceObjectsCooperatively(run.id, { batchSize: 0 })).rejects.toThrow(
      'positive safe integer'
    );
  });

  it('reopens only a preserved local ZIP invariant failure for retry', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const failedRun = makeReadyLocalRecoveryRun();
    const failed: MigrationRun = {
      ...failedRun,
      state: 'failed',
      lastError: {
        code: 'internal_invariant',
        message: 'Migration execution failed internally.',
        blocking: true,
      },
    };
    store.saveRun(failed);
    const retry: MigrationRun = {
      ...failed,
      state: 'parsing',
      updatedAt: '2026-08-13T10:00:06.000Z',
      lastError: null,
    };

    store.recoverRun(failed, { type: 'retry_preserved_local_zip', now: retry.updatedAt });

    expect(store.getRun()).toEqual(retry);
    expect(() =>
      store.recoverRun(failed, { type: 'retry_preserved_local_zip', now: retry.updatedAt })
    ).toThrow('compare-and-set');
  });

  it('rejects private provider locators embedded inside arbitrary persisted issue text', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    for (const message of [
      '{"providerTaskId":"123e4567-e89b-12d3-a456-426614174000"}',
      'Provider failed at /1/api/tasks/123e4567-e89b-12d3-a456-426614174000.',
      'Legacy receipt task:123e4567-e89b-12d3-a456-426614174000 was unavailable.',
    ]) {
      expect(() =>
        store.saveRun(
          makeRun({
            state: 'action_required',
            lastError: {
              code: 'internal_invariant',
              message,
              blocking: true,
            },
          })
        )
      ).toThrow(/provider task|provider-task|provider locator|provider/i);
    }
    expect(store.getRun()).toBeNull();
  });

  it('atomically replaces a complete offline resolution set without changing another run', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const resolution = (id: string): RelationshipResolution => ({
      relationshipId: id,
      sourceObjectId: 'etr_SOURCE01',
      targetSourceId: null,
      relationType: 'references',
      classification: 'unresolved',
      evidence: [],
      candidateSourceIds: [],
      requiresTargetedRead: false,
      reason: 'Not imported',
    });
    store.putRelationshipResolutions('run-1', [resolution('old'), resolution('retained')]);
    store.putRelationshipResolution('run-2', resolution('other'));
    store.putRelationshipResolutions('run-1', [resolution('retained'), resolution('new')]);
    expect(
      store
        .listRelationshipResolutions('run-1')
        .map((entry) => entry.relationshipId)
        .sort()
    ).toEqual(['new', 'retained']);
    db.exec(
      "CREATE TRIGGER fail_test_resolution BEFORE INSERT ON relationship_resolution WHEN NEW.relationship_id='stop' BEGIN SELECT RAISE(ABORT, 'test interruption'); END"
    );
    expect(() =>
      store.putRelationshipResolutions('run-1', [resolution('partial'), resolution('stop')])
    ).toThrow('test interruption');
    expect(
      store
        .listRelationshipResolutions('run-1')
        .map((entry) => entry.relationshipId)
        .sort()
    ).toEqual(['new', 'retained']);
    store.commitLocalOfflineResolution({ runId: 'run-1', resolutions: [], runs: [] });
    expect(store.listRelationshipResolutions('run-1')).toEqual([]);
    expect(store.listRelationshipResolutions('run-2')).toEqual([resolution('other')]);
  });

  it('rejects private provider locators in relationship resolution evidence and reason', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const statusPath = '/1/api/tasks/123e4567-e89b-12d3-a456-426614174000';
    const resolution: RelationshipResolution = {
      relationshipId: 'relationship-1',
      sourceObjectId: 'seq_1',
      targetSourceId: null,
      relationType: 'references',
      classification: 'unresolved',
      evidence: [],
      candidateSourceIds: [],
      requiresTargetedRead: false,
      reason: 'No stable target identity is available.',
    };

    for (const unsafeResolution of [
      {
        ...resolution,
        evidence: [{ kind: 'url' as const, value: statusPath }],
      },
      {
        ...resolution,
        reason: `Provider lookup failed at ${statusPath}.`,
      },
    ]) {
      expect(() => store.putRelationshipResolution('run-1', unsafeResolution)).toThrow(
        /provider task status path/iu
      );
    }
    expect(store.listRelationshipResolutions('run-1')).toEqual([]);
  });

  it('rejects private provider locators in projection receipt warnings and exceptions', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const statusPath = '/1/api/tasks/123e4567-e89b-12d3-a456-426614174000';

    for (const unsafeReceipt of [
      makeReceipt({ warnings: [`Provider lookup failed at ${statusPath}.`] }),
      makeReceipt({ exception: `Provider lookup failed at ${statusPath}.` }),
    ]) {
      expect(() => store.appendProjectionReceipt(unsafeReceipt)).toThrow(
        /provider task status path/iu
      );
    }
    expect(store.listProjectionReceipts('run-1')).toEqual([]);
  });

  it('persists one run and enforces legal durable transitions', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const run = makeRun();
    store.saveRun(run);
    expect(store.getRun()).toEqual(run);

    const confirmed = transitionMigrationRun(run, 'identity_confirmation', '2026-07-17T00:00:01Z');
    store.saveRun(confirmed);
    expect(store.getRun()?.state).toBe('identity_confirmation');

    expect(() => store.saveRun({ ...confirmed, state: 'unlocked' })).toThrow(
      /illegal run transition/i
    );
    expect(() => store.saveRun({ ...confirmed, id: 'run-2' })).toThrow(/exactly one run/i);
  });

  it.each(['draft', 'ready_to_unlock'] as const)(
    'persists only projection-contract action-required recovery from %s',
    (state) => {
      using db = createTestDb();
      const store = new MigrationStore(db);
      const run = makeRun({ state });
      store.saveRun(run);

      expect(() =>
        store.saveRun({
          ...run,
          state: 'action_required',
          resumeState: state,
          updatedAt: '2026-07-17T00:00:01.000Z',
          lastError: {
            code: 'validation_failed',
            message: 'Validation did not pass.',
            blocking: true,
          },
        })
      ).toThrow(/illegal run transition/i);

      const recovery = transitionMigrationRun(run, 'action_required', '2026-07-17T00:00:02.000Z', {
        code: 'projection_contract_restart_required',
        message: 'Select the same original export again in a new migration.',
        blocking: true,
      });
      store.saveRun(recovery);
      expect(store.getRun()).toEqual(recovery);
    }
  );

  it('makes scope and the complete confirmed source binding immutable', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const run = makeRun({
      binding: {
        version: 1,
        benchlingOrigin: 'https://example.benchling.com',
        benchlingAccountId: 'usr_1',
        benchlingAccountEmail: 'scientist@example.edu',
        benchlingOrganizationId: 'wrk_1',
        benchlingOrganizationName: 'Example Lab',
        chromePairingId: 'pairing-1',
        gmailMailbox: 'scientist@example.edu',
        accountHash: 'sha256:one',
        confirmedAt: '2026-07-17T00:00:00Z',
      },
    });
    store.saveRun(run);
    expect(() =>
      store.saveRun({
        ...run,
        scope: { ...run.scope, source: { id: 'seq_2', url: 'https://x/seq_2' } },
      } as MigrationRun)
    ).toThrow(/scope.*immutable/i);
    expect(() =>
      store.saveRun({ ...run, binding: { ...run.binding!, accountHash: 'sha256:two' } })
    ).toThrow(/binding.*immutable/i);
    for (const binding of [
      { ...run.binding!, gmailMailbox: 'receipts@example.com' },
      { ...run.binding!, chromePairingId: 'pairing-2' },
      { ...run.binding!, benchlingOrganizationName: 'Renamed organization' },
      { ...run.binding!, confirmedAt: '2026-07-17T00:00:01Z' },
    ]) {
      expect(() => store.saveRun({ ...run, binding })).toThrow(/binding.*immutable/i);
    }
    expect(store.getRun()).toEqual(run);
  });

  it('makes provisional local intake authority immutable and erases it on terminal failure', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const scope = {
      version: 1,
      kind: 'file',
      acquisition: 'local_bundle',
      source: {
        id: 'local-export-pending-11111111-1111-4111-8111-111111111111',
        url: 'urn:dnaforge:benchling-local-export:pending:11111111-1111-4111-8111-111111111111',
        objectType: 'notebook',
      },
    } as const;
    const descriptor = {
      schema: 'dnaforge.benchling.local-export-intake.v1',
      sourcePath: '/Users/secret/Downloads/export.html',
      logicalFilename: 'export.html',
      format: 'html',
      selectedAt: '2026-08-03T12:00:00.000Z',
      sourceIdentity: {
        deviceId: '1',
        inode: '2',
        sizeBytes: 10,
        modifiedTimeNs: '3',
        changedTimeNs: '4',
      },
      plannedResources: [],
      plannedCopyBytes: 10,
    } as const;
    const provisional = makeRun({ scope, localExportIntake: descriptor });
    store.saveRun(provisional);

    expect(() =>
      store.saveRun({
        ...provisional,
        localExportIntake: { ...descriptor, sourcePath: '/Users/secret/Downloads/other.html' },
      })
    ).toThrow(/restart authority is immutable/iu);

    const { localExportIntake: _removed, ...withoutIntake } = provisional;
    const failed = transitionMigrationRun(withoutIntake, 'failed', '2026-08-03T12:00:01.000Z', {
      code: 'migration_interrupted',
      message: 'The selected local export changed before copying completed.',
      blocking: true,
    });
    store.saveRun(failed);
    expect(store.getRun()).toEqual(failed);
    expect(JSON.stringify(store.getRun())).not.toContain('/Users/secret/Downloads');
  });

  it('CASes one selected Folder ZIP descriptor to one immutable artifact without changing scope', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const scope = {
      version: 1,
      kind: 'folder',
      folder: {
        id: 'lib_DemoFold',
        url: 'https://benchling.com/exampleuser/f_/DemoFold-arbr-lab-work/',
        objectType: 'folder',
      },
      includeChildren: false,
      includeArchived: false,
      acquisition: 'local_bundle',
    } as const;
    const descriptor = {
      schema: 'dnaforge.benchling.local-export-intake.v1',
      sourcePath: '/Users/secret/Downloads/arbr-lab-work.zip',
      logicalFilename: 'arbr-lab-work.zip',
      format: 'zip',
      selectedAt: '2026-08-03T12:00:00.000Z',
      sourceIdentity: {
        deviceId: '1',
        inode: '2',
        sizeBytes: 100,
        modifiedTimeNs: '3',
        changedTimeNs: '4',
      },
      plannedResources: [],
      plannedCopyBytes: 100,
    } as const;
    const planning = makeRun({ state: 'scope_planning', scope });
    store.saveRun(planning);
    const copying = { ...planning, localExportIntake: descriptor };
    store.saveRun(copying);
    expect(() =>
      store.saveRun({
        ...copying,
        localExportIntake: { ...descriptor, sourcePath: '/Users/secret/Downloads/other.zip' },
      })
    ).toThrow(/restart authority is immutable/iu);

    const artifact = {
      schema: 'dnaforge.benchling.local-export-artifact.v1',
      format: 'zip',
      logicalFilename: 'arbr-lab-work.zip',
      sha256: `sha256:${'a'.repeat(64)}`,
      sizeBytes: 100,
      immutableLocalPath: '/private/archive/a',
      capturedAt: '2026-08-03T12:00:01.000Z',
      archive: {
        entryCount: 2,
        totalCompressedEntryBytes: 50,
        totalUncompressedEntryBytes: 100,
      },
      resources: [],
    } as const;
    const { localExportIntake: _intake, ...withoutIntake } = copying;
    const accepted = { ...withoutIntake, localExportArtifact: artifact };
    store.saveRun(accepted);
    expect(store.getRun()).toEqual(accepted);
    expect(store.getRun()?.scope).toEqual(scope);
    expect(() =>
      store.saveRun({
        ...accepted,
        localExportArtifact: { ...artifact, sha256: `sha256:${'b'.repeat(64)}` },
      })
    ).toThrow(/artifact identity is immutable/iu);
    expect(() => store.saveRun({ ...accepted, localExportIntake: descriptor })).toThrow(
      /restart authority/iu
    );
    expect(store.getRun()).toEqual(accepted);
  });

  it('CASes one selected Folder ZIP descriptor to immutable external source evidence', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const scope: MigrationScope = {
      version: 1,
      kind: 'folder_tree',
      roots: [
        {
          id: 'local-export-folder-11111111-1111-4111-8111-111111111111',
          url: 'urn:dnaforge:benchling-local-export:pending:11111111-1111-4111-8111-111111111111',
          objectType: 'folder',
        },
      ],
      includeChildren: true,
      includeArchived: false,
      acquisition: 'local_bundle',
    } as const;
    const descriptor = {
      schema: 'dnaforge.benchling.local-export-intake.v1',
      sourcePath: '/Users/secret/Downloads/export.zip',
      logicalFilename: 'export.zip',
      format: 'zip',
      selectedAt: '2026-08-29T12:00:00.000Z',
      sourceIdentity: {
        deviceId: '1',
        inode: '2',
        sizeBytes: 100,
        modifiedTimeNs: '3',
        changedTimeNs: '4',
      },
      plannedResources: [],
      plannedCopyBytes: 100,
    } as const;
    const planning = makeRun({ state: 'scope_planning', scope });
    store.saveRun(planning);
    const copying = { ...planning, localExportIntake: descriptor };
    store.saveRun(copying);
    const source = {
      schema: 'dnaforge.benchling.external-zip-source.v1',
      sourceId: 'external-zip-aaaaaaaaaaaaaaaaaaaaaaaa',
      originalPath: descriptor.sourcePath,
      displayName: descriptor.logicalFilename,
      zipSha256: `sha256:${'a'.repeat(64)}`,
      sizeBytes: 100,
      selectedAt: descriptor.selectedAt,
    } as const;
    const entries = [
      {
        schema: 'dnaforge.benchling.external-zip-entry.v1',
        sourceId: source.sourceId,
        sourceObjectId: 'seq_EXTERNAL1',
        entryPath: 'Sequence (seq_EXTERNAL1).gb',
        entrySha256: `sha256:${'b'.repeat(64)}`,
        sizeBytes: 50,
        mediaType: 'chemical/x-genbank',
        role: 'source-record',
      },
    ] as const;
    const { localExportIntake: _intake, ...withoutIntake } = copying;
    const accepted = { ...withoutIntake, externalZipSource: source, externalZipEntries: entries };

    store.saveRun(accepted);

    expect(store.getRun()).toEqual(accepted);
    expect(() =>
      store.saveRun({
        ...accepted,
        externalZipSource: { ...source, originalPath: '/Users/secret/Downloads/other.zip' },
      })
    ).toThrow(/external ZIP source evidence is immutable/iu);
    expect(() => store.saveRun({ ...accepted, externalZipEntries: [] })).toThrow(
      /external ZIP source evidence is immutable/iu
    );
  });

  it('appends immutable snapshot parts idempotently', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const part: SourceSnapshotPart = {
      id: 'part-1',
      kind: 'export_archive',
      sha256: 'a'.repeat(64),
      sizeBytes: 10,
      capturedAt: '2026-07-17T00:00:00Z',
      sourceJobId: 'job-1',
      sourceObjectId: null,
      supersedesPartId: null,
    };
    store.appendSnapshotPart('run-1', part);
    store.appendSnapshotPart('run-1', part);
    expect(store.listSnapshotParts('run-1')).toEqual([part]);
    expect(() => store.appendSnapshotPart('run-1', { ...part, sizeBytes: 11 })).toThrow(
      /immutable migration record/i
    );
  });

  it('records a deterministic, non-forking snapshot supersession chain', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const original: SourceSnapshotPart = {
      id: 'target-v1',
      kind: 'targeted_read',
      sha256: 'a'.repeat(64),
      sizeBytes: 10,
      capturedAt: '2026-07-17T00:00:00Z',
      sourceJobId: null,
      sourceObjectId: 'seq_1',
      supersedesPartId: null,
    };
    const replacement: SourceSnapshotPart = {
      ...original,
      id: 'target-v2',
      sha256: 'b'.repeat(64),
      capturedAt: '2026-07-17T00:00:01Z',
      supersedesPartId: original.id,
    };
    const latest: SourceSnapshotPart = {
      ...replacement,
      id: 'target-v3',
      sha256: 'c'.repeat(64),
      capturedAt: '2026-07-17T00:00:02Z',
      supersedesPartId: replacement.id,
    };

    store.appendSnapshotPart('run-1', original);
    store.appendSnapshotPart('run-1', replacement);
    store.appendSnapshotPart('run-1', latest);
    expect(store.listSnapshotParts('run-1')).toEqual([original, replacement, latest]);

    expect(() =>
      store.appendSnapshotPart('run-1', {
        ...replacement,
        id: 'target-fork',
        sha256: 'd'.repeat(64),
      })
    ).toThrow(/already superseded/i);
  });

  it.each([
    {
      name: 'missing predecessor',
      replacement: { supersedesPartId: 'missing-part' },
      error: /cannot supersede missing part/i,
    },
    {
      name: 'different source object',
      replacement: { sourceObjectId: 'seq_2' },
      error: /different source object/i,
    },
    {
      name: 'non-increasing capture time',
      replacement: { capturedAt: '2026-07-17T00:00:00Z' },
      error: /must be captured after/i,
    },
  ])('rejects supersession with $name', ({ replacement, error }) => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const original: SourceSnapshotPart = {
      id: 'target-v1',
      kind: 'targeted_read',
      sha256: 'a'.repeat(64),
      sizeBytes: 10,
      capturedAt: '2026-07-17T00:00:00Z',
      sourceJobId: null,
      sourceObjectId: 'seq_1',
      supersedesPartId: null,
    };
    store.appendSnapshotPart('run-1', original);
    expect(() =>
      store.appendSnapshotPart('run-1', {
        ...original,
        id: 'target-v2',
        sha256: 'b'.repeat(64),
        capturedAt: '2026-07-17T00:00:01Z',
        supersedesPartId: original.id,
        ...replacement,
      })
    ).toThrow(error);
  });

  it('rejects cross-kind supersession and malformed snapshot parts', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const original: SourceSnapshotPart = {
      id: 'export-v1',
      kind: 'export_archive',
      sha256: 'a'.repeat(64),
      sizeBytes: 10,
      capturedAt: '2026-07-17T00:00:00Z',
      sourceJobId: 'job-1',
      sourceObjectId: null,
      supersedesPartId: null,
    };
    store.appendSnapshotPart('run-1', original);
    expect(() =>
      store.appendSnapshotPart('run-1', {
        id: 'target-v2',
        kind: 'targeted_read',
        sha256: 'b'.repeat(64),
        sizeBytes: 10,
        capturedAt: '2026-07-17T00:00:01Z',
        sourceJobId: null,
        sourceObjectId: 'seq_1',
        supersedesPartId: original.id,
      })
    ).toThrow(/different snapshot part kind/i);
    expect(() =>
      store.appendSnapshotPart('run-1', { ...original, id: 'bad-hash', sha256: 'not-a-hash' })
    ).toThrow(/SHA-256/i);
    expect(() =>
      store.appendSnapshotPart('run-1', {
        ...original,
        id: 'wrong-shape',
        sourceObjectId: 'seq_1',
      })
    ).toThrow(/one source job and no source object/i);
  });

  it('persists immutable source snapshot metadata and appends durable parts', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    store.saveRun(makeBoundRun());
    const firstPart: SourceSnapshotPart = {
      id: 'part-1',
      kind: 'export_archive',
      sha256: 'a'.repeat(64),
      sizeBytes: 10,
      capturedAt: '2026-07-17T00:00:01Z',
      sourceJobId: 'job-1',
      sourceObjectId: null,
      supersedesPartId: null,
    };
    const snapshot: SourceSnapshot = {
      version: 1,
      id: 'snapshot-1',
      runId: 'run-1',
      accountHash: 'sha256:account',
      createdAt: '2026-07-17T00:00:00Z',
      archiveManifestId: 'snapshot-1',
      initialSourceObjectIds: ['seq_1', 'seq_2'],
      expectedSourceObjectCount: 2,
      expectedAttachmentCount: 1,
      expectedMembershipCount: 1,
      localExportWarnings: ['Skipped one unsupported local export object.'],
      parts: [firstPart],
    };

    store.saveSourceSnapshot(snapshot);
    store.saveSourceSnapshot(snapshot);
    expect(store.getSourceSnapshot('run-1')).toEqual(snapshot);

    const secondPart: SourceSnapshotPart = {
      ...firstPart,
      id: 'part-2',
      kind: 'targeted_read',
      sha256: 'b'.repeat(64),
      capturedAt: '2026-07-17T00:00:02Z',
      sourceJobId: null,
      sourceObjectId: 'seq_2',
    };
    store.saveSourceSnapshot({ ...snapshot, parts: [firstPart, secondPart] });
    expect(store.getSourceSnapshot('run-1')?.parts).toEqual([firstPart, secondPart]);

    expect(() =>
      store.saveSourceSnapshot({
        ...snapshot,
        createdAt: '2026-07-17T00:00:03Z',
        parts: [firstPart, secondPart],
      })
    ).toThrow(/snapshot metadata.*immutable/i);
    expect(() =>
      store.saveSourceSnapshot({ ...snapshot, accountHash: 'sha256:different' })
    ).toThrow(/immutable source identity/i);
    expect(() => store.saveSourceSnapshot({ ...snapshot, expectedAttachmentCount: -1 })).toThrow(
      /attachment count must be non-negative/i
    );
    expect(() => store.saveSourceSnapshot({ ...snapshot, localExportWarnings: [''] })).toThrow(
      /local export warnings are invalid/i
    );
  });

  it.each(['unsupported version', 'invalid record'])(
    'keeps the schema intact after a refused open: %s',
    (reason) => {
      using db = createTestDb();
      new MigrationStore(db).close();
      db.exec('DROP INDEX idx_migration_telemetry_terminal_run');
      if (reason === 'unsupported version') {
        db.exec("UPDATE migration_meta SET value = '99' WHERE key = 'schema_version'");
      } else {
        db.exec("INSERT INTO relationship_resolution VALUES ('r', 'invalid', 'invalid JSON')");
      }
      const version = db.pragma('schema_version', { simple: true });
      expect(() => new MigrationStore(db)).toThrow(
        reason === 'unsupported version' ? /Unsupported/ : SyntaxError
      );
      expect(db.pragma('schema_version', { simple: true })).toBe(version);
    }
  );

  it('upgrades an intact schema-v2 database to v3 and creates recovery tables', () => {
    using db = createTestDb();
    const original = new MigrationStore(db);
    const run = makeRun();
    original.saveRun(run);
    original.close();
    db.exec(`
      DROP TABLE workspace_append_hierarchy_capture;
      DROP TABLE linked_item_recovery_capture;
      DROP TABLE linked_item_recovery_artifact;
      DROP TABLE linked_item_recovery_attempt;
      DROP TABLE projection_receipt_revision;
      UPDATE migration_meta SET value = '2' WHERE key = 'schema_version';
    `);

    const upgraded = new MigrationStore(db);
    expect(upgraded.getRun()).toEqual(run);
    expect(
      db.prepare("SELECT value FROM migration_meta WHERE key = 'schema_version'").get()
    ).toEqual({ value: '3' });
    expect(
      db
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type = 'table'
             AND name IN (
               'linked_item_recovery_attempt',
               'linked_item_recovery_artifact',
               'linked_item_recovery_capture',
               'projection_receipt_revision',
               'workspace_append_hierarchy_capture'
             )
           ORDER BY name`
        )
        .all()
    ).toEqual([
      { name: 'linked_item_recovery_artifact' },
      { name: 'linked_item_recovery_attempt' },
      { name: 'linked_item_recovery_capture' },
      { name: 'projection_receipt_revision' },
      { name: 'workspace_append_hierarchy_capture' },
    ]);
  });

  it('reads an attempt written before append existed as a linked-item recovery', () => {
    const db = createTestDb();
    const store = new MigrationStore(db);
    store.saveRun(makeReadyLocalRecoveryRun());
    const attempt = makeRecoveryAttempt();
    store.putLinkedItemRecoveryAttempt(attempt);
    const {
      mode: _omittedMode,
      versionConflictResolution: _omittedVersionConflictResolution,
      ...legacyAttempt
    } = attempt;
    db.prepare('UPDATE linked_item_recovery_attempt SET body_json = ? WHERE id = ?').run(
      JSON.stringify(legacyAttempt),
      attempt.id
    );

    expect(store.getLinkedItemRecoveryAttempt('run-1', attempt.id)).toEqual({
      ...attempt,
      mode: 'linked_item_recovery',
    });
    store.close();
  });

  it('refuses an append-shaped attempt that claims to be a recovery without a plan', () => {
    const db = createTestDb();
    const store = new MigrationStore(db);
    store.saveRun(makeReadyLocalRecoveryRun());

    expect(() =>
      store.putLinkedItemRecoveryAttempt(makeRecoveryAttempt({ recoveryPlan: null }))
    ).toThrow(/requires a recovery plan/);
    expect(() =>
      store.putLinkedItemRecoveryAttempt(
        makeRecoveryAttempt({ mode: 'workspace_append', recoveryPlan: null })
      )
    ).not.toThrow();
    store.close();
  });

  it('persists restartable multi-file recovery attempts with rejected files counted as processed', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    store.saveRun(makeReadyLocalRecoveryRun());
    const initial = makeRecoveryAttempt();
    const artifact = makeRecoveryArtifact();
    store.putLinkedItemRecoveryAttempt(initial);
    store.appendLinkedItemRecoveryArtifact(artifact);
    const parsing: LinkedItemRecoveryAttempt = {
      ...initial,
      state: 'parsing',
      artifactIds: [artifact.id],
      fileResults: [
        { fileIndex: 0, outcome: 'accepted', artifactId: artifact.id, failure: null },
        {
          fileIndex: 1,
          outcome: 'rejected',
          artifactId: null,
          failure: {
            code: 'unsafe_archive',
            message: 'One selected ZIP was not a safe archive.',
            retryable: true,
          },
        },
      ],
      processedFileCount: 2,
      updatedAt: '2026-08-13T10:01:03.000Z',
    };
    store.putLinkedItemRecoveryAttempt(parsing);
    const reconciling = {
      ...parsing,
      state: 'reconciling' as const,
      recoveredUniqueObjectCount: 1,
      updatedAt: '2026-08-13T10:01:04.000Z',
    };
    store.putLinkedItemRecoveryAttempt(reconciling);
    const validating = {
      ...reconciling,
      state: 'validating' as const,
      repairedRelationshipCount: 2,
      updatedAt: '2026-08-13T10:01:05.000Z',
    };
    store.putLinkedItemRecoveryAttempt(validating);
    const completed = {
      ...validating,
      state: 'completed' as const,
      updatedAt: '2026-08-13T10:01:06.000Z',
      completedAt: '2026-08-13T10:01:06.000Z',
    };
    store.putLinkedItemRecoveryAttempt(completed);
    store.close();

    const reopened = new MigrationStore(db);
    expect(reopened.getLinkedItemRecoveryAttempt('run-1', initial.id)).toEqual(completed);
    expect(reopened.listLinkedItemRecoveryAttempts('run-1')).toEqual([completed]);
    expect(
      reopened.getLinkedItemRecoveryArtifactBySha256('run-1', artifact.artifact.sha256)
    ).toEqual(artifact);
    expect(reopened.listLinkedItemRecoveryArtifacts('run-1', initial.id)).toEqual([artifact]);
    const retry = makeRecoveryAttempt({
      id: 'linked-recovery-attempt-2',
      createdAt: '2026-08-13T10:02:00.000Z',
      updatedAt: '2026-08-13T10:02:00.000Z',
    });
    reopened.putLinkedItemRecoveryAttempt(retry);
    reopened.putLinkedItemRecoveryAttempt({
      ...retry,
      artifactIds: [artifact.id],
      fileResults: [{ fileIndex: 0, outcome: 'accepted', artifactId: artifact.id, failure: null }],
      processedFileCount: 1,
      updatedAt: '2026-08-13T10:02:01.000Z',
    });
    expect(reopened.listLinkedItemRecoveryArtifacts('run-1', retry.id)).toEqual([artifact]);
    expect(reopened.getActiveLinkedItemRecoveryAttempt('run-1')).toMatchObject({ id: retry.id });
    const failedRetry: LinkedItemRecoveryAttempt = {
      ...retry,
      artifactIds: [artifact.id],
      fileResults: [{ fileIndex: 0, outcome: 'accepted', artifactId: artifact.id, failure: null }],
      processedFileCount: 1,
      state: 'failed',
      resumeState: 'copying',
      safeFailure: {
        code: 'copy_failed',
        message: 'One selected ZIP could not be copied.',
        retryable: true,
      },
      updatedAt: '2026-08-13T10:02:02.000Z',
    };
    reopened.putLinkedItemRecoveryAttempt(failedRetry);
    expect(reopened.getActiveLinkedItemRecoveryAttempt('run-1')).toBeNull();
    expect(() =>
      reopened.putLinkedItemRecoveryAttempt({
        ...failedRetry,
        state: 'copying',
        resumeState: null,
        safeFailure: null,
        updatedAt: '2026-08-13T10:02:03.000Z',
      })
    ).toThrow(/terminal.*immutable/iu);
    expect(() =>
      reopened.putLinkedItemRecoveryAttempt({
        ...completed,
        state: 'validating',
        completedAt: null,
        updatedAt: '2026-08-13T10:01:07.000Z',
      })
    ).toThrow(/terminal.*immutable/iu);
  });

  it('round-trips one immutable append hierarchy tied to its accepted artifact', () => {
    const db = createTestDb();
    const store = new MigrationStore(db);
    store.saveRun(makeReadyLocalRecoveryRun());
    const initial = makeRecoveryAttempt({ mode: 'workspace_append', recoveryPlan: null });
    const artifact = makeRecoveryArtifact();
    store.putLinkedItemRecoveryAttempt(initial);
    store.appendLinkedItemRecoveryArtifact(artifact);
    store.putLinkedItemRecoveryAttempt({
      ...initial,
      state: 'parsing',
      artifactIds: [artifact.id],
      fileResults: [{ fileIndex: 0, outcome: 'accepted', artifactId: artifact.id, failure: null }],
      processedFileCount: 1,
      updatedAt: '2026-08-13T10:01:03.000Z',
    });
    const existingObject = makeRecoveredSourceObject({
      id: 'seq_APPEND',
      stableId: 'seq_APPEND',
      memberships: ['lib_local_recovery'],
    });
    const existingRegistryObject = makeRecoveredSourceObject({
      id: 'bfi_APPENDREGISTRY',
      stableId: 'bfi_APPENDREGISTRY',
      sourceType: 'notebook_entry',
      memberships: ['lib_local_recovery'],
    });
    store.putSourceObject('run-1', existingRegistryObject);
    store.putSourceObject('run-1', existingObject);
    const scientificHashBefore = scientificSourceObjectSha256(existingObject);
    const capture = makeAppendHierarchyCapture();

    expect(store.appendWorkspaceAppendHierarchyCapture(capture)).toEqual(capture);
    expect(store.appendWorkspaceAppendHierarchyCapture(capture)).toEqual(capture);
    expect(store.getWorkspaceAppendHierarchyCapture(capture.runId, capture.artifactId)).toEqual(
      capture
    );
    expect(store.listWorkspaceAppendHierarchyCaptures(capture.runId)).toEqual([capture]);
    expect(store.listSourceObjects(capture.runId)).toEqual([
      {
        ...existingRegistryObject,
        memberships: ['lib_local_recovery', 'local_folder_dfa1f4dc02a6b986cfb6e54c'],
      },
      {
        ...existingObject,
        memberships: ['lib_local_recovery', 'local_folder_dfa1f4dc02a6b986cfb6e54c'],
      },
    ]);
    expect(
      scientificSourceObjectSha256(
        store
          .listSourceObjects(capture.runId)
          .find((sourceObject) => sourceObject.id === existingObject.id)!
      )
    ).toBe(scientificHashBefore);
    expect(() =>
      store.appendWorkspaceAppendHierarchyCapture({
        ...capture,
        capturedAt: '2026-08-13T10:01:05.000Z',
      })
    ).toThrow(/immutable/i);
    expect(() =>
      store.appendWorkspaceAppendHierarchyCapture({
        ...capture,
        id: 'workspace-append-hierarchy-wrong-attempt',
        attemptId: 'missing-attempt',
      })
    ).toThrow(/attempt evidence/i);
    expect(() =>
      store.appendWorkspaceAppendHierarchyCapture({
        ...capture,
        id: 'workspace-append-hierarchy-wrong-artifact',
        artifactId: 'missing-artifact',
      })
    ).toThrow(/artifact evidence/i);

    store.close();
    const reopened = new MigrationStore(db);
    expect(reopened.listWorkspaceAppendHierarchyCaptures(capture.runId)).toEqual([capture]);
    reopened.close();
    const corrupted = {
      ...capture,
      folders: [{ ...capture.folders[0], parentSourceId: 'missing-parent' }],
    };
    db.prepare('UPDATE workspace_append_hierarchy_capture SET body_json = ? WHERE id = ?').run(
      JSON.stringify(corrupted),
      capture.id
    );
    const corruptReopen = new MigrationStore(db);
    expect(() => corruptReopen.listWorkspaceAppendHierarchyCaptures(capture.runId)).toThrow(
      /folder evidence is invalid/i
    );
    corruptReopen.close();
  });

  it.each(['memory', 'legacy-reopen'] as const)(
    'atomically adds exact recovered scientific content without changing snapshot metadata in %s',
    (persistence) => {
      const file =
        persistence === 'legacy-reopen' ? createFileTestDb('legacy-capture-upgrade') : null;
      let db = file?.db ?? createTestDb();
      let store = new MigrationStore(db);
      if (file) {
        const definition = db
          .prepare("SELECT sql FROM sqlite_master WHERE name='linked_item_recovery_capture'")
          .get();
        if (
          !definition ||
          typeof definition !== 'object' ||
          !('sql' in definition) ||
          typeof definition.sql !== 'string'
        )
          throw new Error('Missing capture schema');
        const oldSchema = definition.sql
          .replace(
            'UNIQUE (run_id, attempt_id, artifact_id, source_object_id)',
            'UNIQUE (run_id, artifact_id, source_object_id)'
          )
          .replace(
            'UNIQUE (run_id, attempt_id, snapshot_part_id)',
            'UNIQUE (run_id, snapshot_part_id)'
          );
        expect(oldSchema).not.toBe(definition.sql);
        expect(
          db.prepare('SELECT count(*) AS count FROM linked_item_recovery_capture').get()
        ).toEqual({ count: 0 });
        db.exec('DROP TABLE linked_item_recovery_capture');
        db.exec(oldSchema);
      }
      const run = makeReadyLocalRecoveryRun();
      store.saveRun(run);
      const originalPart: SourceSnapshotPart = {
        id: 'local-export-original',
        kind: 'local_export',
        sha256: '1'.repeat(64),
        sizeBytes: run.localExportArtifact!.sizeBytes,
        capturedAt: run.localExportArtifact!.capturedAt,
        sourceJobId: null,
        sourceObjectId: null,
        supersedesPartId: null,
      };
      const snapshot: SourceSnapshot = {
        version: 1,
        id: 'snapshot-1',
        runId: run.id,
        accountHash: run.localExportArtifact!.sha256,
        createdAt: run.localExportArtifact!.capturedAt,
        archiveManifestId: 'snapshot-1',
        initialSourceObjectIds: ['seq_1'],
        expectedSourceObjectCount: 1,
        expectedAttachmentCount: 0,
        expectedMembershipCount: 0,
        parts: [originalPart],
      };
      store.saveSourceSnapshot(snapshot);
      const attempt = makeRecoveryAttempt({
        selectedFileCount: 1,
        intakeDescriptors: [makeRecoveryIntake(1)],
      });
      const artifact = makeRecoveryArtifact();
      store.putLinkedItemRecoveryAttempt(attempt);
      store.appendLinkedItemRecoveryArtifact(artifact);
      store.putLinkedItemRecoveryAttempt({
        ...attempt,
        state: 'parsing',
        artifactIds: [artifact.id],
        fileResults: [
          { fileIndex: 0, outcome: 'accepted', artifactId: artifact.id, failure: null },
        ],
        processedFileCount: 1,
        updatedAt: '2026-08-13T10:01:03.000Z',
      });
      const sourceObject = makeRecoveredSourceObject();
      const capture: LinkedItemRecoveryCapture = {
        schema: 'dnaforge.benchling.linked-item-recovery-capture.v1',
        id: 'linked-recovery-capture-1',
        runId: run.id,
        attemptId: attempt.id,
        artifactId: artifact.id,
        sourceObjectId: sourceObject.id,
        sourceStableId: sourceObject.stableId,
        sourceScientificContentSha256: scientificSourceObjectSha256(sourceObject),
        snapshotPartId: 'supplemental-local-export-1',
        capturedAt: '2026-08-13T10:01:04.000Z',
      };
      const supplementalPart: SourceSnapshotPart = {
        id: capture.snapshotPartId,
        kind: 'supplemental_local_export',
        sha256: artifact.artifact.sha256.slice('sha256:'.length),
        sizeBytes: artifact.artifact.sizeBytes,
        capturedAt: capture.capturedAt,
        sourceJobId: null,
        sourceObjectId: sourceObject.id,
        supersedesPartId: null,
      };
      const { parts: _originalParts, ...metadataBefore } = store.getSourceSnapshot(run.id)!;

      expect(
        store.commitLinkedItemRecoveryCapture({
          capture,
          snapshotPart: supplementalPart,
          sourceObject,
        })
      ).toEqual({ sourceObjectInserted: true });
      expect(
        store.commitLinkedItemRecoveryCapture({
          capture,
          snapshotPart: supplementalPart,
          sourceObject,
        })
      ).toEqual({ sourceObjectInserted: false });
      const restoredSnapshot = store.getSourceSnapshot(run.id)!;
      const { parts: restoredParts, ...metadataAfter } = restoredSnapshot;
      expect(metadataAfter).toEqual(metadataBefore);
      expect(restoredParts).toEqual([originalPart, supplementalPart]);
      expect(store.listLinkedItemRecoveryCaptures(run.id, attempt.id)).toEqual([capture]);
      expect(store.listSourceObjects(run.id)).toContainEqual(sourceObject);

      expect(
        store.putRecoveredSourceObjectExact(run.id, {
          ...sourceObject,
          sourceUrl: 'https://benchling.com/example/another-route/seq_recovered',
          sourcePath: 'another/path.gb',
          metadata: {
            nativeExport: { entryPath: 'another/path.gb' },
            linkedItemRecovery: { supplementaryExportSha256: `sha256:${'3'.repeat(64)}` },
          },
        })
      ).toBe('unchanged');
      expect(() =>
        store.putRecoveredSourceObjectExact(run.id, {
          ...sourceObject,
          content: { sequence: 'ATGA' },
        })
      ).toThrow(RecoveredSourceObjectContentConflictError);
      expect(store.listSnapshotParts(run.id)).toEqual([originalPart, supplementalPart]);
      expect(store.listLinkedItemRecoveryCaptures(run.id)).toEqual([capture]);
      if (file) {
        const firstAttempt = store.getLinkedItemRecoveryAttempt(run.id, attempt.id)!;
        store.putLinkedItemRecoveryAttempt({
          ...firstAttempt,
          state: 'reconciling',
          updatedAt: '2026-08-13T10:01:04.000Z',
        });
        store.putLinkedItemRecoveryAttempt({
          ...firstAttempt,
          state: 'validating',
          updatedAt: '2026-08-13T10:01:05.000Z',
        });
        store.putLinkedItemRecoveryAttempt({
          ...firstAttempt,
          state: 'completed',
          updatedAt: '2026-08-13T10:01:06.000Z',
          completedAt: '2026-08-13T10:01:06.000Z',
        });
        const secondAttempt = makeRecoveryAttempt({ id: 'linked-recovery-attempt-2' });
        store.putLinkedItemRecoveryAttempt(secondAttempt);
        store.putLinkedItemRecoveryAttempt({
          ...secondAttempt,
          state: 'parsing',
          artifactIds: [artifact.id],
          fileResults: [
            { fileIndex: 0, outcome: 'duplicate', artifactId: artifact.id, failure: null },
          ],
          processedFileCount: 1,
          updatedAt: '2026-08-13T10:01:03.000Z',
        });
        const secondCapture = {
          ...capture,
          id: 'capture-second-occurrence',
          attemptId: secondAttempt.id,
        };
        const firstBody = db
          .prepare('SELECT body_json FROM linked_item_recovery_capture WHERE id=?')
          .get(capture.id);
        expect(() =>
          store.commitLinkedItemRecoveryCapture({
            capture: secondCapture,
            snapshotPart: supplementalPart,
            sourceObject,
          })
        ).toThrow(/UNIQUE constraint/);
        store.close();
        db.close();
        db = openFileTestDb(file.dbPath);
        store = new MigrationStore(db);
        expect(
          db
            .prepare('SELECT body_json FROM linked_item_recovery_capture WHERE id=?')
            .get(capture.id)
        ).toEqual(firstBody);
        expect(store.getSourceSnapshot(run.id)).toEqual(restoredSnapshot);
        expect(store.listLinkedItemRecoveryCaptures(run.id)).toEqual([capture]);
        for (let retry = 0; retry < 2; retry++)
          expect(
            store.commitLinkedItemRecoveryCapture({
              capture: secondCapture,
              snapshotPart: supplementalPart,
              sourceObject,
            })
          ).toEqual({ sourceObjectInserted: false });
        expect(store.listLinkedItemRecoveryCaptures(run.id)).toEqual([capture, secondCapture]);
        expect(store.listSnapshotParts(run.id)).toEqual([originalPart, supplementalPart]);
        expect(() =>
          store.commitLinkedItemRecoveryCapture({
            capture: { ...secondCapture, id: 'conflicting-capture' },
            snapshotPart: supplementalPart,
            sourceObject,
          })
        ).toThrow(/UNIQUE constraint/);
        expect(db.pragma('foreign_key_check')).toEqual([]);
        expect(
          db
            .prepare(
              "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_linked_item_recovery_capture_attempt'"
            )
            .get()
        ).toEqual({ name: 'idx_linked_item_recovery_capture_attempt' });
        store.close();
        db.close();
        db = openFileTestDb(file.dbPath);
        store = new MigrationStore(db);
        expect(store.listLinkedItemRecoveryCaptures(run.id)).toEqual([capture, secondCapture]);
        expect(store.getSourceSnapshot(run.id)).toEqual(restoredSnapshot);
      }
      store.close();
      db.close();
      file?.cleanup();
    }
  );

  it('completes only an unresolved zero-base sequence and rejects every other changed source', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const run = makeReadyLocalRecoveryRun();
    store.saveRun(run);
    const unresolved = makeRecoveredSourceObject({
      content: {
        kind: 'dna_sequence_needs_sequence',
        moleculeType: 'DNA',
        bases: '',
        topology: 'linear',
        annotations: [],
        genbankMetadata: { sourceFields: [] },
      },
    });
    const complete = makeRecoveredSourceObject({
      content: {
        moleculeType: 'DNA',
        bases: 'ATGC',
        topology: 'linear',
        annotations: [],
      },
    });
    store.putSourceObject(run.id, unresolved);

    expect(
      store.putRecoveredSourceObjectForSupplementalImport(run.id, complete, {
        kind: 'complete_needs_sequence',
        expectedExistingScientificContentSha256: scientificSourceObjectSha256(unresolved),
      })
    ).toBe('completed_needs_sequence');
    expect(store.listSourceObjects(run.id)).toContainEqual(complete);
    expect(
      store.putRecoveredSourceObjectForSupplementalImport(run.id, complete, { kind: 'exact' })
    ).toBe('unchanged');
    expect(() =>
      store.putRecoveredSourceObjectForSupplementalImport(
        run.id,
        {
          ...complete,
          content: { ...(complete.content as Record<string, unknown>), bases: 'TTTT' },
        },
        {
          kind: 'complete_needs_sequence',
          expectedExistingScientificContentSha256: scientificSourceObjectSha256(unresolved),
        }
      )
    ).toThrow(RecoveredSourceObjectContentConflictError);
  });

  it('pins each receipt to its original source through replacement and restart', () => {
    using file = createFileTestDb('projection-source-snapshots');
    let db = file.db;
    let store = new MigrationStore(db);
    store.saveRun(makeRun());
    const first = makeRecoveredSourceObject({ id: 'seq_1' });
    const second = { ...first, name: 'Changed source', content: { bases: 'TTTT' } };
    const receipt = makeReceipt({ sourceHash: projectionSourceHash(first) });
    store.putSourceObject(receipt.runId, first);
    store.appendProjectionReceipt(receipt);
    store.putSourceObject(receipt.runId, second);
    const revision = makeReceipt({
      id: 'receipt-2',
      sourceHash: projectionSourceHash(second),
      createdAt: '2026-08-31T01:00:00.000Z',
    });
    store.appendProjectionReceiptRevision({ receipt: revision, supersedesReceiptId: receipt.id });
    store.appendProjectionReceipt(receipt);
    store.close();
    db.close();
    db = openFileTestDb(file.dbPath);
    store = new MigrationStore(db);
    expect(store.getProjectionReceiptSource(receipt.runId, receipt.id)).toEqual(first);
    expect(store.getProjectionReceiptSource(receipt.runId, revision.id)).toEqual(second);
    expect(store.getProjectionReceiptSource('other-run', receipt.id)).toBeNull();
    store.close();
    db.close();
  });

  it('upgrades only exact available legacy receipt sources and preserves existing pins', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const first = makeRecoveredSourceObject({ id: 'seq_1' });
    const second = { ...first, content: { bases: 'TTTT' } };
    const base = makeReceipt({ sourceHash: projectionSourceHash(first) });
    store.putSourceObject(base.runId, first);
    store.appendProjectionReceipt(base);
    const revision = {
      ...base,
      id: 'receipt-2',
      sourceHash: projectionSourceHash(second),
      createdAt: '2026-08-31T01:00:00.000Z',
    };
    store.putSourceObject(base.runId, second);
    store.appendProjectionReceiptRevision({ receipt: revision, supersedesReceiptId: base.id });
    db.exec('DELETE FROM projection_receipt_source; DELETE FROM projection_source_blob');
    store.pinAvailableProjectionReceiptSources('other-run');
    expect(store.getProjectionReceiptSource(base.runId, revision.id)).toBeNull();
    store.pinAvailableProjectionReceiptSources(base.runId);
    expect(store.getProjectionReceiptSource(base.runId, base.id)).toBeNull();
    expect(store.getProjectionReceiptSource(base.runId, revision.id)).toEqual(second);
    store.putSourceObject(base.runId, first);
    store.pinAvailableProjectionReceiptSources(base.runId);
    expect(store.getProjectionReceiptSource(base.runId, base.id)).toEqual(first);
    expect(store.getProjectionReceiptSource(base.runId, revision.id)).toEqual(second);
    const rereadSources = vi.spyOn(store, 'listSourceObjects');
    store.pinAvailableProjectionReceiptSources(base.runId);
    expect(rereadSources).not.toHaveBeenCalled();
    rereadSources.mockRestore();
    expect(db.prepare('SELECT count(*) AS count FROM projection_receipt_source').get()).toEqual({
      count: 2,
    });
    store.close();
  });

  it('rejects a source pin reassigned to a different valid generation', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const first = makeRecoveredSourceObject({ id: 'seq_1' });
    const receipt = makeReceipt({ sourceHash: projectionSourceHash(first) });
    store.putSourceObject(receipt.runId, first);
    store.appendProjectionReceipt(receipt);
    const second = { ...first, content: { bases: 'TTTT' } };
    store.putSourceObject(receipt.runId, second);
    const revision = makeReceipt({
      id: 'receipt-2',
      sourceHash: projectionSourceHash(second),
      createdAt: '2026-08-31T01:00:00.000Z',
    });
    store.appendProjectionReceiptRevision({ receipt: revision, supersedesReceiptId: receipt.id });
    db.prepare('UPDATE projection_receipt_source SET sha256=? WHERE receipt_id=?').run(
      revision.sourceHash,
      receipt.id
    );
    expect(() => store.getProjectionReceiptSource(receipt.runId, receipt.id)).toThrow(
      /snapshot.*integrity/i
    );
    expect(store.getProjectionReceiptSource(receipt.runId, revision.id)).toEqual(second);
  });

  it('rejects corrupted shared source bytes before committing a second receipt', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const source = makeRecoveredSourceObject({ id: 'seq_1' });
    const receipt = makeReceipt({ sourceHash: projectionSourceHash(source) });
    store.putSourceObject(receipt.runId, source);
    store.appendProjectionReceipt(receipt);
    db.prepare('UPDATE projection_source_blob SET body_json=? WHERE sha256=?').run(
      JSON.stringify({ ...source, name: 'Changed bytes' }),
      receipt.sourceHash
    );
    const revision = {
      ...receipt,
      id: 'receipt-2',
      createdAt: '2026-08-31T01:00:00.000Z',
    };
    expect(() =>
      store.appendProjectionReceiptRevision({
        receipt: revision,
        supersedesReceiptId: receipt.id,
        sourceSnapshot: source,
      })
    ).toThrow(/snapshot.*integrity/i);
    expect(store.listProjectionReceipts(receipt.runId)).toEqual([receipt]);
    expect(db.prepare('SELECT count(*) AS count FROM projection_receipt_source').get()).toEqual({
      count: 1,
    });
  });

  it('rolls back a receipt and revision when their source snapshot does not match', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const source = makeRecoveredSourceObject({ id: 'seq_1' });
    store.putSourceObject('run-1', source);
    expect(() => store.appendProjectionReceipt(makeReceipt())).toThrow(/source snapshot/);
    expect(store.listProjectionReceiptHistory('run-1')).toEqual([]);
    const receipt = makeReceipt({ sourceHash: projectionSourceHash(source) });
    store.appendProjectionReceipt(receipt);
    const revision = makeReceipt({ id: 'receipt-2', createdAt: '2026-08-31T01:00:00.000Z' });
    expect(() =>
      store.appendProjectionReceiptRevision({ receipt: revision, supersedesReceiptId: receipt.id })
    ).toThrow(/source snapshot/);
    expect(store.listProjectionReceipts('run-1')).toEqual([receipt]);
    expect(db.prepare('SELECT count(*) AS count FROM projection_source_blob').get()).toEqual({
      count: 1,
    });
  });

  it('keeps projection revisions append-only while returning only active receipts', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const base = makeReceipt();
    const other = makeReceipt({
      id: 'receipt-other',
      sourceObjectId: 'seq_other',
      destinationObjectId: 'sequence/seq_other',
      destinationPath: 'Benchling Imports/sequence__seq_other.gb',
    });
    store.appendProjectionReceipt(base);
    store.appendProjectionReceipt(other);
    const persistedBaseBody = (
      db.prepare('SELECT body_json FROM projection_receipt WHERE id = ?').get(base.id) as {
        body_json: string;
      }
    ).body_json;
    const revision = makeReceipt({
      id: 'receipt-1-revision-1',
      sourceHash: 'c'.repeat(64),
      destinationHash: 'd'.repeat(64),
      warnings: ['Recovered linked object.'],
      createdAt: '2026-08-13T10:02:00.000Z',
    });
    store.appendProjectionReceiptRevision({
      receipt: revision,
      supersedesReceiptId: base.id,
    });
    store.appendProjectionReceiptRevision({
      receipt: revision,
      supersedesReceiptId: base.id,
    });

    expect(store.listProjectionReceiptHistory('run-1')).toEqual([
      { receipt: base, supersedesReceiptId: null },
      { receipt: revision, supersedesReceiptId: base.id },
      { receipt: other, supersedesReceiptId: null },
    ]);
    expect(store.listProjectionReceipts('run-1')).toEqual([revision, other]);
    expect(
      (
        db.prepare('SELECT body_json FROM projection_receipt WHERE id = ?').get(base.id) as {
          body_json: string;
        }
      ).body_json
    ).toBe(persistedBaseBody);
    expect(() =>
      store.appendProjectionReceiptRevision({
        receipt: makeReceipt({
          id: 'receipt-bad-destination',
          destinationPath: 'changed/path.gb',
          createdAt: '2026-08-13T10:03:00.000Z',
        }),
        supersedesReceiptId: revision.id,
      })
    ).toThrow(/destination ID, and destination path/iu);
    expect(() =>
      store.appendProjectionReceiptRevision({
        receipt: makeReceipt({
          id: 'receipt-fork',
          createdAt: '2026-08-13T10:03:00.000Z',
        }),
        supersedesReceiptId: base.id,
      })
    ).toThrow(/active receipt/iu);
    store.close();
    const reopened = new MigrationStore(db);
    expect(reopened.listProjectionReceipts('run-1')).toEqual([revision, other]);
  });

  it('enforces one immutable base projection receipt per source object', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const receipt = makeReceipt();
    store.appendProjectionReceipt(receipt);
    store.appendProjectionReceipt(receipt);
    expect(store.listProjectionReceipts('run-1')).toEqual([receipt]);
    expect(() =>
      store.appendProjectionReceipt(
        makeReceipt({ id: 'receipt-2', destinationObjectId: 'different' })
      )
    ).toThrow(/different projection receipt/i);
  });

  it('allows only a Needs sequence receipt to advance to native DNA at the same identity', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    const unresolved = makeReceipt({
      id: 'receipt-unresolved',
      destinationObjectId: 'sequence-provider-identity',
      destinationPath: 'Benchling Imports/Empty DNA__identity/.forge/benchling-native-record.json',
      nativeRepresentation: 'dna_sequence_needs_sequence',
    });
    const complete = makeReceipt({
      id: 'receipt-complete',
      destinationObjectId: unresolved.destinationObjectId,
      destinationPath: 'Benchling Imports/Empty DNA__identity/Empty DNA__identity.gb',
      nativeRepresentation: 'dna_sequence',
      createdAt: '2026-08-13T10:02:00.000Z',
    });
    store.appendProjectionReceipt(unresolved);

    expect(() =>
      store.appendProjectionReceiptRevision({
        receipt: complete,
        supersedesReceiptId: unresolved.id,
      })
    ).not.toThrow();
    expect(store.listProjectionReceipts('run-1')).toEqual([complete]);
    expect(() =>
      store.appendProjectionReceiptRevision({
        receipt: {
          ...complete,
          id: 'receipt-invalid-path-change',
          destinationPath: 'Benchling Imports/elsewhere/changed.gb',
          createdAt: '2026-08-13T10:03:00.000Z',
        },
        supersedesReceiptId: complete.id,
      })
    ).toThrow(/destination ID, and destination path/iu);
  });

  it('persists validation reports', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    store.saveRun(makeRun());
    const report = makeReport();
    store.saveValidationReport(report);
    expect(store.getValidationReport('run-1')).toEqual(report);
  });

  it('rejects main-only paths on validation-report write and reopen boundaries', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    store.saveRun(makeRun());
    const sentinel = '/Users/private/must-not-cross-validation-report-store/export.html';
    expect(() =>
      store.saveValidationReport({
        ...makeReport(),
        sourcePath: sentinel,
      } as unknown as ValidationReport)
    ).toThrow('renderer privacy boundary');

    const report = makeReport();
    store.saveValidationReport(report);
    db.prepare('UPDATE validation_report SET body_json = ? WHERE run_id = ?').run(
      JSON.stringify({
        ...report,
        sourceObjects: {
          ...report.sourceObjects,
          evidence: { immutableLocalPath: sentinel },
        },
      }),
      report.runId
    );
    expect(() => store.getValidationReport(report.runId)).toThrow('renderer privacy boundary');
  });

  it('keeps a version-choice checkpoint active and makes its policy immutable', () => {
    const db = createTestDb();
    const store = new MigrationStore(db);
    store.saveRun(makeReadyLocalRecoveryRun());
    const initial = makeRecoveryAttempt();
    store.putLinkedItemRecoveryAttempt(initial);
    const parsing: LinkedItemRecoveryAttempt = {
      ...initial,
      state: 'parsing',
      updatedAt: '2026-08-13T10:01:01.000Z',
    };
    store.putLinkedItemRecoveryAttempt(parsing);
    const firstConflict = {
      sourceObjectId: 'seq_EXAMPLE1',
      stableId: 'seq_EXAMPLE1',
      name: 'Example sequence',
      expectedPriorScientificContentSha256: null,
    };
    const awaiting: LinkedItemRecoveryAttempt = {
      ...parsing,
      state: 'awaiting_conflict_resolution',
      pendingImportDecision: {
        kind: 'provider_version_conflict',
        conflicts: [
          {
            sourceObjectId: firstConflict.sourceObjectId,
            stableId: firstConflict.stableId,
            displayName: firstConflict.name,
          },
        ],
      },
      pendingImportDecisionResumeState: 'parsing',
      versionConflictResolution: { kind: 'awaiting_choice', firstConflict },
      updatedAt: '2026-08-13T10:01:02.000Z',
    };
    store.putLinkedItemRecoveryAttempt(awaiting);

    expect(store.getActiveLinkedItemRecoveryAttempt('run-1')).toEqual(awaiting);
    expect(() =>
      store.putLinkedItemRecoveryAttempt(
        makeRecoveryAttempt({
          id: 'second-active-attempt',
          createdAt: '2026-08-13T10:01:03.000Z',
          updatedAt: '2026-08-13T10:01:03.000Z',
        })
      )
    ).toThrow();

    const resolved: LinkedItemRecoveryAttempt = {
      ...awaiting,
      state: 'parsing',
      pendingImportDecision: null,
      pendingImportDecisionResumeState: null,
      versionConflictResolution: {
        kind: 'resolved',
        policy: 'use_incoming',
        conflicts: [firstConflict],
      },
      updatedAt: '2026-08-13T10:01:05.000Z',
    };
    store.putLinkedItemRecoveryAttempt(resolved);
    expect(() =>
      store.putLinkedItemRecoveryAttempt({
        ...resolved,
        versionConflictResolution: {
          kind: 'resolved',
          policy: 'keep_existing',
          conflicts: [firstConflict],
        },
        updatedAt: '2026-08-13T10:01:06.000Z',
      })
    ).toThrow('changed its version-conflict decision');
    store.close();

    const failedDb = createTestDb();
    const failedStore = new MigrationStore(failedDb);
    failedStore.saveRun(makeReadyLocalRecoveryRun());
    failedStore.putLinkedItemRecoveryAttempt(initial);
    failedStore.putLinkedItemRecoveryAttempt(parsing);
    failedStore.putLinkedItemRecoveryAttempt(awaiting);
    expect(() =>
      failedStore.putLinkedItemRecoveryAttempt({
        ...awaiting,
        state: 'failed',
        resumeState: 'awaiting_conflict_resolution',
        safeFailure: {
          code: 'decode_failed',
          message: 'DNAForge could not finish this linked-item export batch. You can retry it.',
          retryable: true,
        },
        updatedAt: '2026-08-13T10:01:04.000Z',
      })
    ).not.toThrow();
    failedStore.close();
  });

  it('reads a persisted legacy v1 validation report unchanged', () => {
    using db = createTestDb();
    const store = new MigrationStore(db);
    store.saveRun(makeRun());
    const legacy = makeReport();

    store.saveValidationReport(legacy);

    const restored = store.getValidationReport('run-1');
    expect(restored).toEqual(legacy);
    expect(isValidationReportV2(restored!)).toBe(false);
  });
});
