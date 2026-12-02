import path from 'node:path';

import type { SourceObject } from '../../shared/benchling-migration';
import type { RegistryTableMappingDecision } from '../../shared/benchling-registry-table-review';
import { canonicalExportSuffixIdentity } from './benchling-canonical-filename';
import type { VerifiedLocalBenchlingZipExport } from './local-export-bundle';
import {
  inspectNativeExportArchive,
  type ValidatedNativeExportArchive,
} from './native-export-archive';
import {
  verifiedStrainCompanionKeys,
  type DecodedLocalNativeExportEvidence,
  type DecodeLocalBenchlingNativeExportInput,
} from './native-export-decoder';
import { decodeLocalNativeExportInDedicatedWorker } from './native-export-decoder-worker-client';
import { readLocalRegistryTableRows } from './registry-table-input';
import { readReviewedRegistryTableRows } from './registry-table-review';

export type BenchlingZipCanonicalEntry = Readonly<{
  path: string;
  sourceId: string;
  source:
    | Readonly<{ kind: 'canonical-file' }>
    | Readonly<{ kind: 'registry-row'; object: SourceObject }>;
}>;

export type BenchlingZipSelectionPolicy =
  | Readonly<{ mode: 'append'; excludedEntryPaths?: ReadonlySet<string> }>
  | Readonly<{ mode: 'target_ids'; targetIds: ReadonlySet<string> }>
  | Readonly<{ mode: 'full_bundle'; selectedEntryPaths?: readonly string[] }>;

export type InspectedBenchlingZipCanonicalEntries = Readonly<{
  inspected: ValidatedNativeExportArchive;
  canonicalEntries: readonly BenchlingZipCanonicalEntry[];
  registryRows: readonly Readonly<{ entryPath: string; sourceObject: SourceObject }>[];
}>;

export type BenchlingZipArchiveDecodeInput = Readonly<{
  artifact: VerifiedLocalBenchlingZipExport;
  snapshotId: string;
  archivePartId: string;
  capturedAt: string;
  selection: BenchlingZipSelectionPolicy;
  preinspected?: InspectedBenchlingZipCanonicalEntries;
  includeRegistryTables?: boolean;
  reviewedTables?: Readonly<{
    decisions: readonly RegistryTableMappingDecision[];
    actionId: string;
  }>;
  fallbackEntryPaths?: readonly string[];
  validateSelected?: (entries: readonly BenchlingZipCanonicalEntry[]) => void;
  decodeNativeExport?: (
    input: DecodeLocalBenchlingNativeExportInput,
    onProgress?: (progress: Readonly<{ completed: number; total: number }>) => void
  ) => Promise<DecodedLocalNativeExportEvidence>;
  onProgress?: (progress: Readonly<{ completed: number; total: number }>) => void;
}>;

export type BenchlingZipArchiveDecodeResult = Readonly<{
  inspected: ValidatedNativeExportArchive;
  allCanonicalEntries: readonly BenchlingZipCanonicalEntry[];
  selectedEntries: readonly BenchlingZipCanonicalEntry[];
  registryRows: readonly Readonly<{ entryPath: string; sourceObject: SourceObject }>[];
  decoded: DecodedLocalNativeExportEvidence | null;
}>;

export function preferStructuredBenchlingFileRepresentations<
  T extends Readonly<{ path: string; sourceId: string }>,
>(entries: readonly T[], verifiedStrainKeys: ReadonlySet<string>): T[] {
  const htmlKeys = new Set(
    entries
      .filter(
        (entry) =>
          entry.sourceId.startsWith('bfi_') &&
          ['.html', '.htm'].includes(path.posix.extname(entry.path).toLowerCase())
      )
      .map((entry) => `${entry.sourceId}\0${path.posix.dirname(entry.path)}`)
  );
  return entries.filter((entry) => {
    if (!entry.sourceId.startsWith('bfi_')) return true;
    const key = `${entry.sourceId}\0${path.posix.dirname(entry.path)}`;
    const extension = path.posix.extname(entry.path).toLowerCase();
    return verifiedStrainKeys.has(key)
      ? !['.html', '.htm'].includes(extension)
      : extension !== '.txt' || !htmlKeys.has(key);
  });
}

export async function inspectBenchlingZipCanonicalEntries(input: {
  artifact: VerifiedLocalBenchlingZipExport;
  includeRegistryTables?: boolean;
  reviewedTables?: Readonly<{
    decisions: readonly RegistryTableMappingDecision[];
    actionId: string;
  }>;
}): Promise<{
  inspected: ValidatedNativeExportArchive;
  canonicalEntries: BenchlingZipCanonicalEntry[];
  registryRows: Array<{ entryPath: string; sourceObject: SourceObject }>;
}> {
  const inspected = await inspectNativeExportArchive(input.artifact.nativeExportDecoderSource);
  const fileCandidates: BenchlingZipCanonicalEntry[] = inspected.entries
    .filter((entry) => !entry.isDirectory)
    .flatMap((entry) => {
      const identity = canonicalExportSuffixIdentity(entry.path);
      return identity
        ? [
            {
              path: entry.path,
              sourceId: identity.sourceId,
              source: { kind: 'canonical-file' as const },
            },
          ]
        : [];
    })
    .sort((left, right) => compareText(left.path, right.path));

  const verifiedStrainKeys = await verifiedStrainCompanionKeys(inspected);
  const preferredFiles = preferStructuredBenchlingFileRepresentations(
    fileCandidates,
    verifiedStrainKeys
  );

  const registryRows = input.includeRegistryTables
    ? [
        ...(await readLocalRegistryTableRows(inspected)),
        ...(input.reviewedTables
          ? await readReviewedRegistryTableRows({
              archive: inspected,
              decisions: input.reviewedTables.decisions,
              actionId: input.reviewedTables.actionId,
            })
          : []),
      ]
    : [];

  const canonicalEntries: BenchlingZipCanonicalEntry[] = [
    ...preferredFiles,
    ...registryRows.map(
      (row): BenchlingZipCanonicalEntry => ({
        path: row.entryPath,
        sourceId: row.sourceObject.stableId,
        source: { kind: 'registry-row', object: row.sourceObject },
      })
    ),
  ];

  return { inspected, canonicalEntries, registryRows };
}

export async function decodeBenchlingZipArchive(
  input: BenchlingZipArchiveDecodeInput
): Promise<BenchlingZipArchiveDecodeResult> {
  const { inspected, canonicalEntries, registryRows } =
    input.preinspected ??
    (await inspectBenchlingZipCanonicalEntries({
      artifact: input.artifact,
      includeRegistryTables: input.includeRegistryTables ?? true,
      reviewedTables: input.reviewedTables,
    }));

  const selectedEntries = selectEntries(canonicalEntries, input.selection);
  input.validateSelected?.(selectedEntries);

  const selectedEntryPaths =
    input.selection.mode === 'full_bundle' && input.selection.selectedEntryPaths
      ? [...new Set(input.selection.selectedEntryPaths)]
      : [...new Set(selectedEntries.map((entry) => entry.path))];

  if (selectedEntries.length === 0 && input.selection.mode !== 'full_bundle') {
    return {
      inspected,
      allCanonicalEntries: canonicalEntries,
      selectedEntries,
      registryRows,
      decoded: null,
    };
  }

  const decodeNativeExport =
    input.decodeNativeExport ??
    ((decoderInput, onProgress) =>
      decodeLocalNativeExportInDedicatedWorker(decoderInput, undefined, onProgress));

  const decoded = await decodeNativeExport(
    {
      source: input.artifact.nativeExportDecoderSource,
      inspectedArchive: inspected,
      controlMetadata: { source: 'none' },
      context: {
        snapshotId: input.snapshotId,
        capturedAt: input.capturedAt,
        archivePartId: input.archivePartId,
        sourceUrlPrefix: null,
        localBundleAuthority: {
          schema: 'dnaforge.benchling.local-native-export-authority.v1',
          logicalFilename: input.artifact.logicalFilename,
          sha256: input.artifact.sha256,
        },
        ...(selectedEntryPaths.length > 0 ? { selectedEntryPaths } : {}),
        ...(input.fallbackEntryPaths ? { fallbackEntryPaths: input.fallbackEntryPaths } : {}),
      },
    },
    input.onProgress
  );

  return {
    inspected,
    allCanonicalEntries: canonicalEntries,
    selectedEntries,
    registryRows,
    decoded,
  };
}

function selectEntries(
  entries: readonly BenchlingZipCanonicalEntry[],
  policy: BenchlingZipSelectionPolicy
): BenchlingZipCanonicalEntry[] {
  switch (policy.mode) {
    case 'append': {
      const excluded = policy.excludedEntryPaths;
      return excluded?.size ? entries.filter((entry) => !excluded.has(entry.path)) : [...entries];
    }
    case 'target_ids':
      return entries.filter((entry) => policy.targetIds.has(entry.sourceId));
    case 'full_bundle': {
      if (!policy.selectedEntryPaths) return [...entries];
      const allowed = new Set(policy.selectedEntryPaths);
      return entries.filter((entry) => allowed.has(entry.path));
    }
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
