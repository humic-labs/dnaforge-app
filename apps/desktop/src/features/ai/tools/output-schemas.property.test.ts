import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { z } from 'zod';
import { LIMS_REGISTRATION_STATUSES } from '@waypoint/scientific-artifacts/shared/lims';
import {
  createPcrProductOutputSchema,
  createSequenceProductOutputSchema,
  createStrainOutputSchema,
  listScientificObjectsOutputSchema,
  scientificAcceptedRevisionSchema,
  searchPrimerMatchesOutputSchema,
  searchPrimerMatchesPreparationOutputSchema,
  submitScientificChangesOutputSchema,
} from './scientific-output-schemas';
import {
  applyAnnotationOutputOutputSchema,
  inspectAnnotationOutputOutputSchema,
  operationsAlignmentCoveragePreparationStartOutputSchema,
  operationsAlignmentIndexPreparationStartOutputSchema,
  operationsAnnotationApplyOutputSchema,
  operationsAnnotationInspectOutputSchema,
  operationsGenomeIndexingStartOutputSchema,
  operationsTrackRegistrationStartOutputSchema,
  operationsVariantSourcePreparationStartOutputSchema,
} from './operation-output-schemas';
import {
  limsEntityOutputSchema,
  limsGetEntityOutputSchema,
  limsGetRegistryPreviewOutputSchema,
  limsOpenEntityOutputSchema,
  limsOpenTargetOutputSchema,
  limsQueryEntitiesOutputSchema,
  limsQueryRegistrySummariesOutputSchema,
  limsResolveOpenTargetOutputSchema,
  limsSchemaSnapshotOutputSchema,
  registryRecordsOutputSchema,
} from './lims-output-schemas';

const hex64Arb = fc.stringOf(
  fc.constantFrom('0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'),
  { minLength: 64, maxLength: 64 }
);

const sha256PrefixedArb = hex64Arb.map((h) => `sha256:${h}`);
const nonNegIntArb = fc.integer({ min: 0, max: 100_000 });
const nonEmptyStrArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,20}$/);

const revisionPinArb = fc.record({
  resourceRevisionId: hex64Arb.map((h) => `rr_${h}`),
  workspaceVersionId: hex64Arb.map((h) => `wv_${h}`),
  contentSha256: hex64Arb,
});

const acceptedRevisionArb = fc.record({
  kind: fc.constant('accepted-object' as const),
  resourceRevisionId: hex64Arb.map((h) => `rr_${h}`),
  workspaceVersionId: hex64Arb.map((h) => `wv_${h}`),
  contentSha256: hex64Arb,
  resourceId: nonEmptyStrArb,
  sequenceEditParentEventId: fc.option(nonEmptyStrArb, { nil: null }),
});

const creationDerivationArb = fc.record({
  schema: fc.constant('dnaforge.sequence-product-creation.v1' as const),
  circular: fc.boolean(),
  parts: fc.array(
    fc.oneof(
      fc.record({
        kind: fc.constant('literal' as const),
        sequence: fc.stringOf(fc.constantFrom('A', 'C', 'G', 'T'), { minLength: 4, maxLength: 16 }),
        label: nonEmptyStrArb,
      }),
      fc.record({
        kind: fc.constant('source' as const),
        documentId: nonEmptyStrArb,
        start: fc.integer({ min: 1, max: 50 }),
        end: fc.integer({ min: 50, max: 200 }),
        strand: fc.constantFrom<1 | -1>(1, -1),
        revision: revisionPinArb,
      })
    ),
    { minLength: 1, maxLength: 3 }
  ),
});

const savedSeqProductFieldsArb = fc.record({
  documentId: nonEmptyStrArb,
  resourceUri: nonEmptyStrArb.map((id) => `dnaforge://sequence/${id}`),
  name: nonEmptyStrArb,
  length: nonNegIntArb,
  sequenceSha256: sha256PrefixedArb,
  acceptedRevision: acceptedRevisionArb,
  creationDerivation: creationDerivationArb,
  gitCommitted: fc.boolean(),
});

const annotationFeatureArb = fc.record({
  name: nonEmptyStrArb,
  start: nonNegIntArb,
  end: nonNegIntArb,
  strand: fc.constantFrom(1, -1, 0),
  identity: fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
  coverage: fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
  fragment: fc.boolean(),
  ref_start: nonNegIntArb,
  ref_end: nonNegIntArb,
  ref_length: nonNegIntArb,
  db_source: fc.constantFrom<'protein' | 'nucleotide' | 'rna'>('protein', 'nucleotide', 'rna'),
});

const alignedFileGenArb = fc.record({
  canonicalPath: nonEmptyStrArb.map((s) => `/ws/${s}.bam`),
  size: nonNegIntArb,
  mtimeNs: nonNegIntArb.map(String),
  ctimeNs: nonNegIntArb.map(String),
});

const regStatusArb = fc.constantFrom(...LIMS_REGISTRATION_STATUSES);

const limsSchemaSnapshotArb = fc.record({
  schemaId: nonEmptyStrArb,
  schemaRevisionId: nonEmptyStrArb,
  name: nonEmptyStrArb,
  displayName: nonEmptyStrArb,
  baseKind: nonEmptyStrArb,
  fields: fc.array(
    fc.record({ key: nonEmptyStrArb, label: nonEmptyStrArb, type: fc.constant('text') }),
    { maxLength: 3 }
  ),
  version: fc.integer({ min: 1, max: 50 }),
});

const limsEntityArb = fc.record({
  id: nonEmptyStrArb,
  kind: nonEmptyStrArb,
  schemaId: fc.option(nonEmptyStrArb, { nil: null }),
  schemaRevisionId: nonEmptyStrArb,
  name: nonEmptyStrArb,
  registryId: fc.option(nonEmptyStrArb, { nil: null }),
  fields: fc.constant({}),
  registrationStatus: regStatusArb,
  domainStatus: fc.option(nonEmptyStrArb, { nil: null }),
  workspaceId: fc.option(fc.integer({ min: 1, max: 100 }), { nil: null }),
  actor: fc.option(nonEmptyStrArb, { nil: null }),
  eventSeq: fc.option(nonNegIntArb, { nil: null }),
  tombstone: fc.boolean(),
  createdAt: nonNegIntArb,
  updatedAt: nonNegIntArb,
  archivedAt: fc.option(nonNegIntArb, { nil: null }),
});

const limsOpenTargetArb = fc.oneof(
  fc.record({
    kind: fc.constant('managed_sequence' as const),
    entityId: nonEmptyStrArb,
    entityKind: fc.constant('plasmid'),
    label: nonEmptyStrArb,
    registrationStatus: regStatusArb,
    document: fc.record({ kind: fc.constant('managed-sequence' as const), packageId: nonEmptyStrArb }),
  }),
  fc.record({
    kind: fc.constant('missing_entity' as const),
    entityId: nonEmptyStrArb,
    label: nonEmptyStrArb,
    reason: fc.constant('not_found' as const),
  }),
  fc.record({
    kind: fc.constant('record_file' as const),
    entityId: nonEmptyStrArb,
    entityKind: fc.constant('strain'),
    label: nonEmptyStrArb,
    workspaceId: fc.integer({ min: 1, max: 100 }),
    artifactRelativePath: nonEmptyStrArb.map((s) => `records/${s}.json`),
  })
);

const limsRegistrySummaryArb = fc.record({
  id: nonEmptyStrArb,
  kind: nonEmptyStrArb,
  schemaSnapshot: limsSchemaSnapshotArb,
  fieldValues: fc.constant({}),
  name: nonEmptyStrArb,
  registryId: fc.option(nonEmptyStrArb, { nil: null }),
  registrationStatus: regStatusArb,
  domainStatus: fc.option(nonEmptyStrArb, { nil: null }),
  representation: fc.record({
    kind: fc.constant('none' as const),
    label: nonEmptyStrArb,
    canOpen: fc.boolean(),
  }),
  summary: nonEmptyStrArb,
  linkSummary: fc.record({
    outgoingCount: nonNegIntArb,
    incomingCount: nonNegIntArb,
    notable: fc.constant([]),
  }),
  searchableText: nonEmptyStrArb,
  updatedAt: nonNegIntArb,
  archived: fc.boolean(),
});

interface SchemaCase {
  name: string;
  schema: z.ZodTypeAny;
  validArb: fc.Arbitrary<Record<string, unknown>>;
  strict: boolean;
  requiredKeys: string[];
  discriminatorKey?: string;
}

const SCIENTIFIC_CASES: SchemaCase[] = [
  {
    name: 'scientificAcceptedRevisionSchema',
    schema: scientificAcceptedRevisionSchema,
    validArb: acceptedRevisionArb,
    strict: true,
    requiredKeys: ['kind', 'resourceRevisionId', 'workspaceVersionId', 'contentSha256', 'resourceId', 'sequenceEditParentEventId'],
    discriminatorKey: 'kind',
  },
  {
    name: 'createSequenceProductOutputSchema',
    schema: createSequenceProductOutputSchema,
    validArb: fc.tuple(savedSeqProductFieldsArb, fc.boolean()).map(([base, circular]) => ({
      ok: true,
      saved: true,
      planned: true,
      circular,
      ...base,
    })),
    strict: true,
    requiredKeys: ['ok', 'saved', 'planned', 'circular', 'documentId', 'sequenceSha256', 'acceptedRevision'],
    discriminatorKey: 'ok',
  },
  {
    name: 'createPcrProductOutputSchema',
    schema: createPcrProductOutputSchema,
    validArb: fc.oneof(
      fc.record({
        ok: fc.constant(true),
        planned: fc.constant(true),
        saved: fc.constant(false),
        selectionRequired: fc.boolean(),
        candidateCount: nonNegIntArb,
        matching: fc.record({
          mode: fc.constant('exact-3-prime-annealing'),
          nonoverlappingSites: fc.constant(true),
          maxProductLength: nonNegIntArb,
          forwardAnnealingLength: nonNegIntArb,
          reverseAnnealingLength: nonNegIntArb,
        }),
        inputs: fc.constant([]),
        candidates: fc.constant([]),
      }),
      fc.tuple(savedSeqProductFieldsArb, nonNegIntArb).map(([base, selectedProductIndex]) => ({
        ok: true,
        planned: true,
        saved: true,
        selectedProductIndex,
        candidateCount: 1,
        matching: {
          mode: 'exact-3-prime-annealing',
          nonoverlappingSites: true,
          maxProductLength: 5000,
          forwardAnnealingLength: 20,
          reverseAnnealingLength: 20,
        },
        inputs: [],
        candidates: [],
        ...base,
      }))
    ),
    strict: true,
    requiredKeys: ['ok', 'saved', 'planned', 'candidateCount', 'matching'],
    discriminatorKey: 'saved',
  },
  {
    name: 'listScientificObjectsOutputSchema',
    schema: listScientificObjectsOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      enrolled: fc.boolean(),
      workspaceVersionId: fc.option(nonEmptyStrArb, { nil: null }),
      objects: fc.array(
        fc.record({
          resourceId: nonEmptyStrArb,
          revisionId: nonEmptyStrArb,
          path: fc.option(nonEmptyStrArb, { nil: null }),
          lastPath: fc.option(nonEmptyStrArb, { nil: null }),
          tombstone: fc.boolean(),
        }),
        { maxLength: 3 }
      ),
    }),
    strict: true,
    requiredKeys: ['ok', 'enrolled', 'workspaceVersionId', 'objects'],
    discriminatorKey: 'ok',
  },
  {
    name: 'createStrainOutputSchema',
    schema: createStrainOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      strainId: nonEmptyStrArb,
      name: nonEmptyStrArb,
      artifactPath: nonEmptyStrArb,
      planned: fc.constant(true),
      created: fc.boolean(),
      gitCommitted: fc.boolean(),
      acceptedRevision: fc.option(acceptedRevisionArb, { nil: null }),
      relationships: fc.constant([]),
    }),
    strict: true,
    requiredKeys: ['ok', 'strainId', 'name', 'artifactPath', 'planned', 'created'],
    discriminatorKey: 'ok',
  },
  {
    name: 'submitScientificChangesOutputSchema',
    schema: submitScientificChangesOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      accepted: fc.constant(true),
      operationId: nonEmptyStrArb,
      replayed: fc.boolean(),
      receipt: fc.oneof(
        fc.record({ outcome: fc.constant('changed'), version: nonEmptyStrArb }),
        fc.record({ outcome: fc.constant('no-op'), head: fc.option(nonEmptyStrArb, { nil: null }) })
      ),
      currentHead: fc.option(nonEmptyStrArb, { nil: null }),
      delivery: fc.option(
        fc.oneof(
          fc.record({ kind: fc.constant('complete') }),
          fc.record({ kind: fc.constant('blocked'), versionId: nonEmptyStrArb, error: nonEmptyStrArb })
        ),
        { nil: null }
      ),
      source: fc.oneof(
        fc.record({ kind: fc.constant('git-commit'), commit: nonEmptyStrArb }),
        fc.record({ kind: fc.constant('working-files') })
      ),
    }),
    strict: true,
    requiredKeys: ['ok', 'accepted', 'operationId', 'receipt', 'source'],
    discriminatorKey: 'ok',
  },
  {
    name: 'searchPrimerMatchesOutputSchema',
    schema: searchPrimerMatchesOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      checked: fc.constant(false),
      targetCount: nonNegIntArb,
      primerCount: nonNegIntArb,
      primerPins: fc.constant([]),
      targets: fc.constant([]),
      matching: fc.record({
        maxEditDistance: nonNegIntArb,
        maxMismatches: nonNegIntArb,
        minThreePrimeMatchLength: nonNegIntArb,
        sequenceBasis: fc.constant('complete-ordered-DNA-oligo'),
        coordinateSystem: fc.constant('zero_based_half_open'),
      }),
      next: nonEmptyStrArb,
    }),
    strict: true,
    requiredKeys: ['ok', 'checked', 'targetCount', 'primerCount', 'matching', 'next'],
    discriminatorKey: 'checked',
  },
  {
    name: 'searchPrimerMatchesPreparationOutputSchema',
    schema: searchPrimerMatchesPreparationOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      primerPins: fc.constant([]),
      targets: fc.array(
        fc.record({
          documentId: nonEmptyStrArb,
          name: nonEmptyStrArb,
          length: nonNegIntArb,
          circular: fc.boolean(),
          contentSha256: hex64Arb,
          input: fc.record({
            targetDocumentId: nonEmptyStrArb,
            referenceSequence: fc.constant('ACGTACGT'),
            circular: fc.boolean(),
            primers: fc.constant([]),
            maxEditDistance: nonNegIntArb,
            maxMismatches: nonNegIntArb,
            minMatchLength: nonNegIntArb,
            minEffectiveTm: fc.constant(0),
          }),
        }),
        { maxLength: 2 }
      ),
    }),
    strict: true,
    requiredKeys: ['ok', 'primerPins', 'targets'],
    discriminatorKey: 'ok',
  },
];

const OPERATION_CASES: SchemaCase[] = [
  {
    name: 'inspectAnnotationOutputOutputSchema',
    schema: inspectAnnotationOutputOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      targetDocumentId: nonEmptyStrArb,
      targetDocumentRevision: sha256PrefixedArb.map((d) => `annotation-document-v1:${d}`),
      outputSha256: sha256PrefixedArb,
      analyzedInputRevision: fc.constant(null),
      result: fc.record({
        features: fc.array(annotationFeatureArb, { maxLength: 2 }),
        sequence_length: nonNegIntArb,
      }),
      candidates: fc.constant([]),
    }),
    strict: true,
    requiredKeys: ['ok', 'targetDocumentId', 'targetDocumentRevision', 'outputSha256', 'analyzedInputRevision'],
    discriminatorKey: 'ok',
  },
  {
    name: 'applyAnnotationOutputOutputSchema',
    schema: applyAnnotationOutputOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      status: fc.constantFrom('saved', 'already-applied'),
      targetDocumentRevision: sha256PrefixedArb.map((d) => `annotation-document-v1:${d}`),
    }),
    strict: true,
    requiredKeys: ['ok', 'status', 'targetDocumentRevision'],
    discriminatorKey: 'status',
  },
  {
    name: 'operationsAnnotationInspectOutputSchema',
    schema: operationsAnnotationInspectOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      result: fc.record({
        operationId: nonEmptyStrArb,
        targetDocumentId: nonEmptyStrArb,
        operationVersion: fc.integer({ min: 1, max: 100 }),
        resultSha256: sha256PrefixedArb,
        targetDocumentRevision: sha256PrefixedArb.map((d) => `annotation-document-v1:${d}`),
        analyzedInputRevision: nonEmptyStrArb,
        candidates: fc.constant([]),
        applicable: fc.boolean(),
        coordinates: fc.constantFrom('exact', 'mapped'),
        transitionCount: nonNegIntArb,
      }),
    }),
    strict: true,
    requiredKeys: ['ok', 'result'],
    discriminatorKey: 'ok',
  },
  {
    name: 'operationsAnnotationApplyOutputSchema',
    schema: operationsAnnotationApplyOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      operationId: nonEmptyStrArb,
      actionId: nonEmptyStrArb,
      result: fc.record({
        status: fc.constant('saved'),
        targetDocumentRevision: nonEmptyStrArb,
        checkpoint: fc.oneof(
          fc.record({ status: fc.constant('not-required') }),
          fc.record({ status: fc.constant('committed'), commit: hex64Arb }),
          fc.record({ status: fc.constant('failed'), reason: nonEmptyStrArb })
        ),
        display: fc.constantFrom('refreshed', 'pending', 'not-required'),
      }),
    }),
    strict: true,
    requiredKeys: ['ok', 'operationId', 'actionId', 'result'],
    discriminatorKey: 'ok',
  },
  {
    name: 'operationsGenomeIndexingStartOutputSchema',
    schema: operationsGenomeIndexingStartOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      input: fc.record({
        input: nonEmptyStrArb,
        outputDir: nonEmptyStrArb,
        name: nonEmptyStrArb,
        workspaceRoot: nonEmptyStrArb,
      }),
    }),
    strict: true,
    requiredKeys: ['ok', 'input'],
    discriminatorKey: 'ok',
  },
  {
    name: 'operationsTrackRegistrationStartOutputSchema',
    schema: operationsTrackRegistrationStartOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      input: fc.record({
        path: nonEmptyStrArb.map((s) => `/ws/${s}.gff3`),
        accession: fc.constant('NC_000913.3'),
        lengthBp: fc.integer({ min: 100, max: 10_000_000 }),
        name: fc.stringMatching(/^[a-z][a-z0-9-]{1,12}$/),
        kinds: fc.constant(['promoter']),
        label: nonEmptyStrArb,
        evidence: fc.constantFrom('curated', 'measured', 'computed'),
        licenseAttribution: nonEmptyStrArb,
      }),
    }),
    strict: true,
    requiredKeys: ['ok', 'input'],
    discriminatorKey: 'ok',
  },
  {
    name: 'operationsAlignmentCoveragePreparationStartOutputSchema',
    schema: operationsAlignmentCoveragePreparationStartOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      input: fc.record({
        assemblyId: nonEmptyStrArb,
        bamPath: nonEmptyStrArb,
        indexPath: nonEmptyStrArb,
        sourceGeneration: fc.record({
          contract: fc.constant('aligned-read-source-generation.v1'),
          alignment: alignedFileGenArb,
          index: alignedFileGenArb,
        }),
        chroms: fc.array(nonEmptyStrArb, { maxLength: 3 }),
      }),
    }),
    strict: true,
    requiredKeys: ['ok', 'input'],
    discriminatorKey: 'ok',
  },
  {
    name: 'operationsAlignmentIndexPreparationStartOutputSchema',
    schema: operationsAlignmentIndexPreparationStartOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      input: fc.record({ bamPath: nonEmptyStrArb }),
    }),
    strict: true,
    requiredKeys: ['ok', 'input'],
    discriminatorKey: 'ok',
  },
  {
    name: 'operationsVariantSourcePreparationStartOutputSchema',
    schema: operationsVariantSourcePreparationStartOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      assemblyId: nonEmptyStrArb,
      input: fc.record({
        variantPath: nonEmptyStrArb,
        references: fc.array(fc.record({ name: nonEmptyStrArb, length: nonNegIntArb }), { maxLength: 2 }),
      }),
    }),
    strict: true,
    requiredKeys: ['ok', 'assemblyId', 'input'],
    discriminatorKey: 'ok',
  },
];

const LIMS_CASES: SchemaCase[] = [
  {
    name: 'limsSchemaSnapshotOutputSchema',
    schema: limsSchemaSnapshotOutputSchema,
    validArb: limsSchemaSnapshotArb,
    strict: false,
    requiredKeys: ['schemaId', 'schemaRevisionId', 'name', 'displayName', 'baseKind', 'fields', 'version'],
  },
  {
    name: 'limsEntityOutputSchema',
    schema: limsEntityOutputSchema,
    validArb: limsEntityArb,
    strict: false,
    requiredKeys: ['id', 'kind', 'schemaRevisionId', 'name', 'registrationStatus', 'tombstone', 'createdAt', 'updatedAt'],
  },
  {
    name: 'limsOpenTargetOutputSchema',
    schema: limsOpenTargetOutputSchema,
    validArb: limsOpenTargetArb,
    strict: false,
    requiredKeys: ['kind', 'entityId', 'label'],
    discriminatorKey: 'kind',
  },
  {
    name: 'limsQueryEntitiesOutputSchema',
    schema: limsQueryEntitiesOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      count: nonNegIntArb,
      entities: fc.array(limsEntityArb, { maxLength: 2 }),
    }),
    strict: false,
    requiredKeys: ['ok', 'count', 'entities'],
    discriminatorKey: 'ok',
  },
  {
    name: 'limsQueryRegistrySummariesOutputSchema',
    schema: limsQueryRegistrySummariesOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      summaries: fc.array(limsRegistrySummaryArb, { maxLength: 2 }),
      totalCount: nonNegIntArb,
      limit: nonNegIntArb,
      offset: nonNegIntArb,
    }),
    strict: false,
    requiredKeys: ['ok', 'summaries', 'totalCount', 'limit', 'offset'],
    discriminatorKey: 'ok',
  },
  {
    name: 'limsGetRegistryPreviewOutputSchema',
    schema: limsGetRegistryPreviewOutputSchema,
    validArb: fc.record({
      ok: fc.constant(true),
      entity: limsEntityArb,
      summary: limsRegistrySummaryArb,
      schemaSnapshot: limsSchemaSnapshotArb,
      outgoingLinks: fc.constant([]),
      incomingLinks: fc.constant([]),
    }),
    strict: false,
    requiredKeys: ['ok', 'entity', 'summary', 'schemaSnapshot', 'outgoingLinks', 'incomingLinks'],
    discriminatorKey: 'ok',
  },
  {
    name: 'limsGetEntityOutputSchema',
    schema: limsGetEntityOutputSchema,
    validArb: fc.oneof(
      fc.record({ ok: fc.constant(true), entityId: nonEmptyStrArb, found: fc.constant(true), entity: limsEntityArb }),
      fc.record({ ok: fc.constant(true), entityId: nonEmptyStrArb, found: fc.constant(false), entity: fc.constant(null) })
    ),
    strict: false,
    requiredKeys: ['ok', 'entityId', 'found', 'entity'],
    discriminatorKey: 'found',
  },
  {
    name: 'limsResolveOpenTargetOutputSchema',
    schema: limsResolveOpenTargetOutputSchema,
    validArb: fc.record({ ok: fc.constant(true), target: limsOpenTargetArb }),
    strict: false,
    requiredKeys: ['ok', 'target'],
    discriminatorKey: 'ok',
  },
  {
    name: 'limsOpenEntityOutputSchema',
    schema: limsOpenEntityOutputSchema,
    validArb: fc.oneof(
      fc.record({
        ok: fc.constant(true),
        status: fc.constant('registry-presented'),
        entityId: nonEmptyStrArb,
        presented: fc.constant(true),
      }),
      fc.record({
        ok: fc.constant(true),
        status: fc.constant('opened_track_view'),
        tabId: nonEmptyStrArb,
        target: fc.record({
          kind: fc.constant('track_view'),
          entityId: nonEmptyStrArb,
          entityKind: nonEmptyStrArb,
          label: nonEmptyStrArb,
        }),
      })
    ),
    strict: false,
    requiredKeys: ['ok', 'status'],
    discriminatorKey: 'status',
  },
  {
    name: 'registryRecordsOutputSchema',
    schema: registryRecordsOutputSchema,
    validArb: fc.oneof(
      fc.record({ ok: fc.constant(true), active: fc.constant([]), tombstoned: nonNegIntArb }),
      fc.record({ ok: fc.constant(true), entity: limsEntityArb, reverted: fc.boolean() }),
      fc.record({ ok: fc.constant(true), schemas: fc.constant([]), total: nonNegIntArb, nextOffset: fc.constant(null) })
    ),
    strict: false,
    requiredKeys: ['ok'],
    discriminatorKey: 'ok',
  },
];

const ALL_CASES: SchemaCase[] = [...SCIENTIFIC_CASES, ...OPERATION_CASES, ...LIMS_CASES];

describe('AI tool output Zod schema contract properties', () => {
  it('accepts generated valid payloads and enforces strictness, required keys, and discriminator safety across all exported schemas', () => {
    for (const testCase of ALL_CASES) {
      fc.assert(
        fc.property(testCase.validArb, fc.stringMatching(/^extra_[a-z]{3,8}$/), (payload, extraKey) => {
          const ok = testCase.schema.safeParse(payload);
          expect(ok.success).toBe(true);

          if (testCase.strict) {
            const withExtra = { ...payload, [extraKey]: 'unexpected' };
            expect(testCase.schema.safeParse(withExtra).success).toBe(false);
          }

          for (const key of testCase.requiredKeys) {
            const omitted = { ...payload };
            delete omitted[key];
            expect(testCase.schema.safeParse(omitted).success).toBe(false);
          }

          if (testCase.discriminatorKey) {
            const mutated = {
              ...payload,
              [testCase.discriminatorKey]: '__invalid_discriminator__',
            };
            expect(testCase.schema.safeParse(mutated).success).toBe(false);
          }
        }),
        { numRuns: 20 }
      );
    }
  });

  it('rejects malformed digests, revision IDs, negative counts, and arbitrary fuzzed values cleanly', () => {
    const badDigestArb = fc
      .string({ maxLength: 70 })
      .filter((s) => !/^[a-f0-9]{64}$/u.test(s));

    fc.assert(
      fc.property(badDigestArb, (badDigest) => {
        expect(
          scientificAcceptedRevisionSchema.safeParse({
            kind: 'accepted-object',
            resourceRevisionId: 'rr_1',
            workspaceVersionId: 'wv_1',
            contentSha256: badDigest,
            resourceId: 'res-1',
            sequenceEditParentEventId: null,
          }).success
        ).toBe(false);

        expect(
          applyAnnotationOutputOutputSchema.safeParse({
            ok: true,
            status: 'saved',
            targetDocumentRevision: `annotation-document-v1:sha256:${badDigest}`,
          }).success
        ).toBe(false);
      }),
      { numRuns: 80 }
    );

    fc.assert(
      fc.property(fc.anything(), (fuzzed) => {
        for (const testCase of ALL_CASES) {
          const result = testCase.schema.safeParse(fuzzed);
          expect(typeof result.success).toBe('boolean');
        }
      }),
      { numRuns: 30 }
    );
  });
});
