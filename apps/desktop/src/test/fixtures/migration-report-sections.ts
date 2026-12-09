import type { ValidationSection } from '../../shared/benchling-migration';

export function migrationReportSections<Section extends ValidationSection>(section: Section) {
  return {
    sourceObjects: section,
    attachments: section,
    memberships: section,
    relationships: {
      ...section,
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
      native: 0,
      nativeRepresentations: { dnaSequence: 0, strain: 0, needsSequence: 0 },
      artifact: 0,
      exceptions: 0,
    },
    hashes: section,
    rendering: section,
    exportJobs: {
      ...section,
      planned: 0,
      captured: 0,
      failedWithSuccessfulReplacement: 0,
      jobs: [],
    },
    snapshotParts: {
      ...section,
      exportArchives: 0,
      targetedReads: 0,
      superseded: 0,
      parts: [],
    },
    formulas: { ...section, supported: 0, unsupported: 0, stale: 0, evidence: [] },
    nativeConversionExceptions: { ...section, evidence: [] },
    collections: {
      ...section,
      expectedMemberships: 0,
      actualMemberships: 0,
      selectedRootSourceIds: [],
      evidence: [],
    },
  };
}
