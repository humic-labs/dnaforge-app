import { createHash } from 'node:crypto';
import path from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import type { SourceObject, SourceRelationship } from '../../shared/benchling-migration';
import { isExactProviderStableId } from '@waypoint/scientific-artifacts/shared/provider-object-reference';
import { canonicalExportSuffixSourceId } from './benchling-canonical-filename';
import {
  inspectNativeExportArchive,
  walkNativeExportArchive,
  type NativeExportArchiveEntry,
  type NativeExportArchiveEntryEvidence,
  type NativeExportArchiveLimits,
  type NativeExportArchiveSource,
  type ValidatedNativeExportArchive,
} from './native-export-archive';
import {
  classifyNativeRecord,
  hasVerifiedStrainLayout,
  type NativeRecordClassification,
} from './native-record-classifier';
import { traceNativeExportStage } from './native-export-stage-trace';
import { extractOligoClassificationEvidence } from './oligo-classification-evidence';
import { EMBEDDED_ENTRY_REFERENCE_RELATION_TYPE } from './relationship-resolver';
import {
  decodeHtmlEntities,
  parseLinkedomHtmlDocument,
  type LinkedomDocument,
  type LinkedomElement,
  type LinkedomNode,
} from './html-document';

export const BENCHLING_NATIVE_EXPORT_DECODER_VERSION = 'benchling-native-export-decoder.v3';
const STRUCTURED_ENTRY_LIMIT = 16 * 1024 * 1024;
const GENERIC_PREVIEW_LIMIT = 2_000;
const BENCHLING_ID = /\b(?:seq|etr|prt|prtn|ent|lib|bfi|efl|run)_[A-Za-z0-9]+\b/;
const BENCHLING_FOLDER_ID_PREFIXES = new Set(['lib']);
const BENCHLING_INTERNAL_LINK_ATTRIBUTE = 'data-internal-link';
const BENCHLING_INTERNAL_LINK_LIMIT = 4_096;
const BENCHLING_INTERNAL_LINK_TARGET_ID = /^(?:seq|etr|prt|prtn)_[A-Za-z0-9]{3,64}$/u;

export const BENCHLING_NATIVE_EXPORT_UNSUPPORTED_SUBSET = [
  'Encrypted or multi-disk archives, symlinks, special files, and compression methods other than stored or deflate are rejected; safe ZIP64 is accepted.',
  'XLSX registry tables are preserved as generic artifacts; CSV, TSV, JSON, and JSONL are the supported registry table subset.',
  'Multi-record GenBank files are not split; the first parsed record is imported and the immutable source file remains archived.',
  'Registry tables without a normalized benchling.registry-schema.v1 sidecar are preserved as generic artifacts, not claimed as native registry records.',
  'Protocol execution records require canonical ProtocolRun input JSON; malformed, non-JSON, and oversized execution payloads fail closed instead of becoming generic artifacts.',
  'Benchling-specific widget runtimes are not interpreted; their files and inline HTML are preserved as generic artifacts.',
] as const;

export async function verifiedStrainCompanionKeys(
  archive: ValidatedNativeExportArchive
): Promise<ReadonlySet<string>> {
  const htmlKeys = new Set(
    archive.entries.flatMap((entry) => {
      const sourceId = canonicalExportSuffixSourceId(entry.path);
      return !entry.isDirectory && sourceId?.startsWith('bfi_') && /\.html?$/iu.test(entry.path)
        ? [`${sourceId}\0${path.posix.dirname(entry.path)}`]
        : [];
    })
  );
  const candidates = new Map(
    archive.entries.flatMap((entry) => {
      const sourceId = canonicalExportSuffixSourceId(entry.path);
      if (
        entry.isDirectory ||
        !sourceId?.startsWith('bfi_') ||
        !isExactProviderStableId(sourceId) ||
        !/\.txt$/iu.test(entry.path)
      )
        return [];
      const key = `${sourceId}\0${path.posix.dirname(entry.path)}`;
      return htmlKeys.has(key) && entry.uncompressedSize <= STRUCTURED_ENTRY_LIMIT
        ? [[entry.path, key] as const]
        : [];
    })
  );
  const verifiedKeys = new Set<string>();
  if (candidates.size === 0) return verifiedKeys;
  await walkNativeExportArchive(
    archive,
    (entry) =>
      candidates.has(entry.path)
        ? { kind: 'full', maxBytes: STRUCTURED_ENTRY_LIMIT }
        : { kind: 'none' },
    (entry, bytes) => {
      const key = candidates.get(entry.path);
      if (!key || !bytes) return;
      let text: string;
      try {
        text = decodeUtf8(bytes, entry.path);
      } catch (error) {
        if (
          error instanceof NativeExportDecodeError &&
          error.code === 'native_export_text_not_utf8'
        )
          return;
        throw error;
      }
      if (hasVerifiedStrainLayout(text)) verifiedKeys.add(key);
    }
  );
  return verifiedKeys;
}

export type LocalNativeExportBundleAuthority = Readonly<{
  schema: 'dnaforge.benchling.local-native-export-authority.v1';
  logicalFilename: string;
  sha256: `sha256:${string}`;
}>;

export type LocalNativeExportDecodeContext = {
  snapshotId: string;
  capturedAt: string;
  archivePartId: string;
  sourceUrlPrefix: null;
  localBundleAuthority: LocalNativeExportBundleAuthority;
  selectedEntryPaths?: readonly string[];
  fallbackEntryPaths?: readonly string[];
  defaultMemberships?: never;
  selectedFileRoot?: never;
  directFolderItemAuthority?: never;
  folderTreeItemAuthority?: never;
};

export type NativeExportAttachmentEvidence = {
  sourceObjectId: string;
  sourceRef: string;
  entryPath: string;
  logicalFilename: string;
  mediaType: string;
  sha256: string;
  sizeBytes: number;
};

export type NativeExportUnsupportedEvidence = {
  entryPath: string;
  reason: string;
  preservedSourceObjectId: string;
};

export type DecodedLocalNativeExportEvidence = {
  snapshotId: string;
  capturedAt: string;
  sourceObjects: SourceObject[];
  manifest: {
    sourceObjectIds: string[];
    attachmentReferences: Array<{ sourceObjectId: string; sha256: string }>;
    membershipReferences: Array<{ sourceObjectId: string; collectionId: string }>;
  };
  archive: {
    logicalFilename: string;
    sha256: string;
    sizeBytes: number;
    totalCompressedEntryBytes: number;
    totalUncompressedEntryBytes: number;
  };
  entries: NativeExportArchiveEntryEvidence[];
  attachments: NativeExportAttachmentEvidence[];
  unsupported: NativeExportUnsupportedEvidence[];
  decoderVersion: typeof BENCHLING_NATIVE_EXPORT_DECODER_VERSION;
  localBundleAuthority: LocalNativeExportBundleAuthority;
};

export type DecodeLocalBenchlingNativeExportInput = {
  source: NativeExportArchiveSource;
  inspectedArchive?: ValidatedNativeExportArchive;
  context: LocalNativeExportDecodeContext;
  controlMetadata: { source: 'none' };
  archiveLimits?: Partial<NativeExportArchiveLimits>;
};

export type NativeExportDecodeProgress = Readonly<{
  completed: number;
  total: number;
}>;

export type NativeExportDecodeProgressListener = (progress: NativeExportDecodeProgress) => void;

type NativeExportPackageLinkEvidence = {
  archiveEntryPaths: ReadonlySet<string>;
  attachmentReferences: ReadonlySet<string>;
};

type AttachmentOwner = {
  ownerPath: string;
  sourceRef: string;
  mediaType?: string;
};

export class NativeExportDecodeError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly entryPath?: string
  ) {
    super(message);
    this.name = 'NativeExportDecodeError';
  }
}

export async function decodeBenchlingNativeExport(
  input: DecodeLocalBenchlingNativeExportInput,
  onProgress?: NativeExportDecodeProgressListener
): Promise<DecodedLocalNativeExportEvidence> {
  const context = validateContext(input.context);
  const localBundleAuthority = context.localBundleAuthority;
  if (input.controlMetadata?.source !== 'none') {
    throw new NativeExportDecodeError(
      'native_export_control_metadata_invalid',
      'The local archive decoder requires the source-only metadata policy.'
    );
  }
  traceNativeExportStage('decode_first_inspect_start');
  const archive = input.inspectedArchive
    ? matchingInspectedLocalArchive(input.source, input.inspectedArchive, input.archiveLimits)
    : await inspectNativeExportArchive(input.source, input.archiveLimits);
  traceNativeExportStage('decode_first_inspect_complete', { count: archive.entries.length });
  if (
    archive.logicalFilename !== localBundleAuthority.logicalFilename ||
    archive.sha256 !== localBundleAuthority.sha256
  ) {
    throw new NativeExportDecodeError(
      'native_export_local_bundle_authority_invalid',
      'Local export authority does not match the verified archive.'
    );
  }
  const catalogByPath = new Map(archive.entries.map((entry) => [entry.path, entry]));
  const attachmentOwners = planAttachmentOwners(archive.entries);
  const selectedLocalEntryPaths = context.selectedEntryPaths
    ? new Set(context.selectedEntryPaths)
    : null;
  const fallbackEntryPaths = context.fallbackEntryPaths
    ? new Set(context.fallbackEntryPaths)
    : new Set<string>();
  if (
    fallbackEntryPaths.size !== (context.fallbackEntryPaths?.length ?? 0) ||
    [...fallbackEntryPaths].some(
      (entryPath) =>
        !selectedLocalEntryPaths?.has(entryPath) ||
        !catalogByPath.get(entryPath) ||
        catalogByPath.get(entryPath)?.isDirectory
    )
  ) {
    throw new NativeExportDecodeError(
      'native_export_fallback_selection_invalid',
      'Fallback entries must be distinct selected files in the verified ZIP.'
    );
  }
  const progressTotal = selectedLocalEntryPaths?.size ?? 0;
  const progressedEntryPaths = new Set<string>();
  let progressCompleted = 0;
  if (progressTotal > 0) onProgress?.({ completed: 0, total: progressTotal });
  if (selectedLocalEntryPaths) {
    planLocalFlatSiblingAttachments(archive.entries, selectedLocalEntryPaths, attachmentOwners);
  }
  const attachmentPaths = new Set(
    [...attachmentOwners]
      .filter(
        ([, owners]) =>
          !selectedLocalEntryPaths ||
          owners.some((owner) => selectedLocalEntryPaths.has(owner.ownerPath))
      )
      .map(([entryPath]) => entryPath)
  );
  const packageLinkEvidence: NativeExportPackageLinkEvidence = {
    archiveEntryPaths: new Set(
      archive.entries
        .filter((entry) => !entry.isDirectory)
        .map((entry) => normalizePackageLinkPath(entry.path))
        .filter((entryPath): entryPath is string => entryPath !== null)
    ),
    attachmentReferences: new Set(
      [...attachmentOwners.values()]
        .flatMap((owners) => owners.map((owner) => normalizePackageLinkPath(owner.sourceRef)))
        .filter((sourceRef): sourceRef is string => sourceRef !== null)
    ),
  };
  const sourceObjects: SourceObject[] = [];
  const sourceObjectByEntry = new Map<string, SourceObject[]>();
  const entryEvidence: NativeExportArchiveEntryEvidence[] = [];
  const attachmentEvidence: NativeExportAttachmentEvidence[] = [];
  const unsupported: NativeExportUnsupportedEvidence[] = [];

  traceNativeExportStage('decode_walk_start', { count: archive.entries.length });
  await walkNativeExportArchive(
    archive,
    (entry) =>
      isControlPath(entry.path)
        ? { kind: 'none' }
        : selectedLocalEntryPaths &&
            !selectedLocalEntryPaths.has(entry.path) &&
            !attachmentPaths.has(entry.path)
          ? { kind: 'none' }
          : capturePolicy(entry, attachmentPaths.has(entry.path)),
    (evidence, captured) => {
      entryEvidence.push(evidence);
      if (selectedLocalEntryPaths?.has(evidence.path) && !progressedEntryPaths.has(evidence.path)) {
        progressedEntryPaths.add(evidence.path);
        progressCompleted += 1;
        if (progressCompleted === progressTotal || progressCompleted % 64 === 0) {
          onProgress?.({ completed: progressCompleted, total: progressTotal });
        }
      }
      if (isControlPath(evidence.path)) return;
      const owners = (attachmentOwners.get(evidence.path) ?? []).filter(
        (owner) => !selectedLocalEntryPaths || selectedLocalEntryPaths.has(owner.ownerPath)
      );
      if (owners.length > 0) {
        for (const owner of owners) {
          attachmentEvidence.push({
            sourceObjectId: owner.ownerPath,
            sourceRef: owner.sourceRef,
            entryPath: evidence.path,
            logicalFilename: path.posix.basename(evidence.path),
            mediaType: owner.mediaType ?? mediaTypeForPath(evidence.path),
            sha256: evidence.sha256,
            sizeBytes: evidence.actualSize,
          });
        }
        return;
      }
      if (selectedLocalEntryPaths && !selectedLocalEntryPaths.has(evidence.path)) return;

      const decodeInput = {
        evidence,
        captured,
        context,
        archiveSha256: archive.sha256,
        packageLinkEvidence,
      };
      let decoded: ReturnType<typeof decodeEntry>;
      if (fallbackEntryPaths.has(evidence.path)) {
        decoded = forcedFileFallback(decodeInput, 'best_effort_fallback');
      } else {
        try {
          decoded = decodeEntry(decodeInput);
        } catch (error) {
          if (
            !(error instanceof NativeExportDecodeError) ||
            error.entryPath !== evidence.path ||
            error.code !== 'native_export_text_not_utf8'
          ) {
            throw error;
          }
          decoded = forcedFileFallback(decodeInput, error.code);
        }
      }
      sourceObjects.push(...decoded.objects);
      sourceObjectByEntry.set(evidence.path, decoded.objects);
      unsupported.push(...decoded.unsupported);
    }
  );
  traceNativeExportStage('decode_walk_complete', { count: entryEvidence.length });
  if (progressTotal > 0 && progressCompleted !== progressTotal) {
    onProgress?.({ completed: progressCompleted, total: progressTotal });
  }

  if (!selectedLocalEntryPaths) assertUniqueSourceObjects(sourceObjects);
  const scopedSourceObjects = [...sourceObjects];
  const scopedObjectIds = new Set(scopedSourceObjects.map((sourceObject) => sourceObject.id));
  const scopedSourceObjectByEntry = selectedLocalEntryPaths
    ? new Map(
        [...sourceObjectByEntry].filter(
          ([entryPath, objects]) => selectedLocalEntryPaths.has(entryPath) && objects.length > 0
        )
      )
    : scopedSourceObjectsByEntry(sourceObjectByEntry, scopedSourceObjects);
  const scopedAttachmentEvidence = attachmentEvidence.filter(
    (attachment) => (scopedSourceObjectByEntry.get(attachment.sourceObjectId)?.length ?? 0) > 0
  );
  const scopedUnsupported = unsupported.filter((entry) =>
    scopedObjectIds.has(entry.preservedSourceObjectId)
  );
  bindAttachments(scopedSourceObjectByEntry, scopedAttachmentEvidence);
  const sortedObjects = scopedSourceObjects.sort(compareSourceObjects);
  const sortedAttachments = scopedAttachmentEvidence
    .map((attachment) => ({
      ...attachment,
      sourceObjectId:
        sourceObjectByEntry.get(attachment.sourceObjectId)?.[0]?.id ?? attachment.sourceObjectId,
    }))
    .sort(compareAttachments);
  const sourceObjectIds = sortedObjects.map((object) => object.id);
  return {
    snapshotId: context.snapshotId,
    capturedAt: context.capturedAt,
    sourceObjects: sortedObjects,
    manifest: {
      sourceObjectIds,
      attachmentReferences: sortedAttachments.map((attachment) => ({
        sourceObjectId: attachment.sourceObjectId,
        sha256: attachment.sha256,
      })),
      membershipReferences: sortedObjects.flatMap((sourceObject) =>
        sourceObject.memberships.map((collectionId) => ({
          sourceObjectId: sourceObject.id,
          collectionId,
        }))
      ),
    },
    archive: {
      logicalFilename: archive.logicalFilename,
      sha256: archive.sha256,
      sizeBytes: archive.sizeBytes,
      totalCompressedEntryBytes: archive.totalCompressedEntryBytes,
      totalUncompressedEntryBytes: archive.totalUncompressedEntryBytes,
    },
    entries: entryEvidence.sort((left, right) => left.path.localeCompare(right.path)),
    attachments: sortedAttachments,
    unsupported: scopedUnsupported.sort((left, right) =>
      left.entryPath.localeCompare(right.entryPath)
    ),
    decoderVersion: BENCHLING_NATIVE_EXPORT_DECODER_VERSION,
    localBundleAuthority,
  };
}

function forcedFileFallback(
  input: Parameters<typeof decodeEntry>[0],
  reasonCode: string
): { objects: SourceObject[]; unsupported: NativeExportUnsupportedEvidence[] } {
  const reason =
    reasonCode === 'best_effort_fallback'
      ? 'The editable record did not pass import validation.'
      : `This file could not become an editable record (${reasonCode}).`;
  const object = genericObject(input, null, reason);
  return {
    objects: [object],
    unsupported: [unsupportedEvidence(object, input.evidence.path, reasonCode)],
  };
}

function matchingInspectedLocalArchive(
  source: NativeExportArchiveSource,
  inspected: ValidatedNativeExportArchive,
  archiveLimits?: Partial<NativeExportArchiveLimits>
): ValidatedNativeExportArchive {
  if (
    archiveLimits !== undefined ||
    source.kind !== 'local_path' ||
    inspected.source.kind !== 'local_path' ||
    path.resolve(source.localPath) !== path.resolve(inspected.source.localPath) ||
    source.logicalFilename !== inspected.logicalFilename ||
    source.expectedSha256 !== inspected.sha256 ||
    source.expectedSizeBytes !== inspected.sizeBytes ||
    source.duplicateSupportEntryPolicy !== inspected.source.duplicateSupportEntryPolicy
  ) {
    throw new NativeExportDecodeError(
      'native_export_local_bundle_authority_invalid',
      'The inspected local archive does not match the requested decoder source.'
    );
  }
  return inspected;
}

function scopedSourceObjectsByEntry(
  sourceObjectByEntry: ReadonlyMap<string, SourceObject[]>,
  scopedSourceObjects: readonly SourceObject[]
): Map<string, SourceObject[]> {
  const scopedObjectById = new Map(
    scopedSourceObjects.map((sourceObject) => [sourceObject.id, sourceObject] as const)
  );
  return new Map(
    [...sourceObjectByEntry]
      .map(
        ([entryPath, objects]) =>
          [
            entryPath,
            objects
              .map((sourceObject) => scopedObjectById.get(sourceObject.id))
              .filter((sourceObject): sourceObject is SourceObject => sourceObject !== undefined),
          ] as const
      )
      .filter(([, objects]) => objects.length > 0)
  );
}

function decodeEntry(input: {
  evidence: NativeExportArchiveEntryEvidence;
  captured: Uint8Array | null;
  context: LocalNativeExportDecodeContext;
  archiveSha256: string;
  packageLinkEvidence: NativeExportPackageLinkEvidence;
}): { objects: SourceObject[]; unsupported: NativeExportUnsupportedEvidence[] } {
  const { evidence } = input;
  const extension = path.posix.extname(evidence.path).toLowerCase();
  if (!input.captured) {
    const generic = genericObject(input, null, 'Entry exceeded the structured parser subset.');
    return {
      objects: [generic],
      unsupported: [unsupportedEvidence(generic, evidence.path, 'structured_entry_too_large')],
    };
  }
  const text = decodeUtf8(input.captured, evidence.path);
  const classifierBase = sourceObjectBase(
    input,
    path.posix.basename(input.evidence.path, extension)
  );
  const classification = classifyNativeRecord({
    sourceObject: classifierBase,
    rawText: text,
    rawSha256: input.evidence.sha256,
    rawSizeBytes: input.evidence.actualSize,
    rawAccess: {
      archivePartId: input.context.archivePartId,
      entryPath: input.evidence.path,
    },
  });
  if (classification.classification === 'benchling_strain') {
    return {
      objects: [classifiedNativeRecord(classifierBase, classification)],
      unsupported: [],
    };
  }
  if (classification.classification === 'dna_sequence_needs_sequence') {
    const native = classifiedNativeRecord(classifierBase, classification);
    const metadata = classification.parsedContent.genbankMetadata;
    return {
      objects: [
        {
          ...native,
          name: humanReadableSequenceName(
            input.evidence.path,
            metadata.locus.name,
            metadata.definition
          ),
        },
      ],
      unsupported: [],
    };
  }
  if (classification.classification === 'unsupported') {
    const generic = genericObject(input, text, classification.reason);
    return {
      objects: [generic],
      unsupported: [
        unsupportedEvidence(
          generic,
          evidence.path,
          `native_record_classifier:${classification.reason}`
        ),
      ],
    };
  }
  try {
    if (extension === '.gb' || extension === '.gbk' || extension === '.genbank') {
      return { objects: [decodeGenBank(input, text)], unsupported: [] };
    }
    if (['.fa', '.fasta', '.fna', '.ffn', '.faa'].includes(extension)) {
      return { objects: decodeFasta(input, text, extension), unsupported: [] };
    }
    if (extension === '.html' || extension === '.htm') {
      return { objects: [decodeHtml(input, text)], unsupported: [] };
    }
    const generic = genericObject(input, text, 'No supported native parser matched this entry.');
    return {
      objects: [generic],
      unsupported: [unsupportedEvidence(generic, evidence.path, 'unsupported_native_entry')],
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const generic = genericObject(input, text, `Native parse exception: ${reason}`);
    return {
      objects: [generic],
      unsupported: [unsupportedEvidence(generic, evidence.path, `parse_exception:${reason}`)],
    };
  }
}

function classifiedNativeRecord(
  base: SourceObject,
  classification: Extract<
    NativeRecordClassification,
    { classification: 'benchling_strain' | 'dna_sequence_needs_sequence' }
  >
): SourceObject {
  return {
    ...base,
    sourceType: classification.classification === 'benchling_strain' ? 'strain' : 'dna_sequence',
    name:
      classification.classification === 'benchling_strain'
        ? classification.parsedContent.displayName
        : base.name,
    metadata: {
      ...base.metadata,
      nativeRecordClassification: {
        classifierVersion: classification.converterVersion,
        converterId: classification.converterId,
        originalSourceType: classification.originalSourceType,
        providerObjectClass: classification.providerObjectClass,
        normalizedNativeKind: classification.normalizedNativeKind,
        rawSha256: classification.rawSha256,
        rawSizeBytes: classification.rawSizeBytes,
        rawAccess: classification.rawAccess,
      },
    },
    content: classification.parsedContent,
  };
}

function decodeGenBank(input: Parameters<typeof decodeEntry>[0], text: string): SourceObject {
  const parsed = parseGenBankFull(text, { featurePolicy: 'preserve' });
  if (!parsed.sequence) throw new Error('GenBank record has no sequence.');
  const moleculeType = /^LOCUS\s+.*\bbp\s+RNA\b/im.test(text) ? 'RNA' : 'DNA';
  const base = sourceObjectBase(
    input,
    humanReadableSequenceName(input.evidence.path, parsed.name, parsed.description)
  );
  return {
    ...base,
    sourceType: moleculeType === 'RNA' ? 'rna_sequence' : 'dna_sequence',
    content: {
      moleculeType,
      bases: parsed.sequence.toUpperCase(),
      topology: parsed.circular ? 'circular' : 'linear',
      description: parsed.description,
      sizeBytes: input.evidence.actualSize,
      sha256: input.evidence.sha256,
      rawAccess: {
        archivePartId: input.context.archivePartId,
        entryPath: input.evidence.path,
      },
      annotations: parsed.annotations.map((annotation) => ({
        type: annotation.type,
        label: annotation.label ?? annotation.name,
        start: annotation.start,
        end: annotation.end,
        strand: annotation.direction,
        color: annotation.color,
        qualifiers: annotation.qualifiers ?? {},
        translations: annotation.qualifiers?.translation ?? [],
        ...(annotation.segments ? { segments: annotation.segments } : {}),
      })),
    },
  };
}

function humanReadableSequenceName(
  entryPath: string,
  parsedName: string,
  parsedDescription: string | undefined
): string {
  const extension = path.posix.extname(entryPath);
  const stem = path.posix.basename(entryPath, extension).trim();
  const withoutSuffix = stem
    .replace(new RegExp(`\\s*\\(${BENCHLING_ID.source}\\)\\s*$`, 'u'), '')
    .trim();
  if (withoutSuffix && !new RegExp(`^${BENCHLING_ID.source}$`, 'u').test(withoutSuffix)) {
    return withoutSuffix;
  }
  const description = parsedDescription?.trim().replace(/\.$/u, '').trim();
  if (description && !new RegExp(`^${BENCHLING_ID.source}$`, 'u').test(description)) {
    return description;
  }
  return parsedName;
}

function decodeFasta(
  input: Parameters<typeof decodeEntry>[0],
  text: string,
  extension: string
): SourceObject[] {
  const records = parseFasta(text);
  return records.map((record, index) => {
    const recordInput =
      index === 0
        ? input
        : {
            ...input,
            evidence: { ...input.evidence, path: `${input.evidence.path}#${index + 1}` },
          };
    const base = sourceObjectBase(recordInput, record.name);
    if (record.gapCharacterCount > 0) {
      base.metadata = {
        ...base.metadata,
        fastaGapCharactersStripped: record.gapCharacterCount,
        alignedSequence: record.alignedSequence,
        warnings: [
          `FASTA sequence contained ${record.gapCharacterCount} alignment gap character(s) that were stripped from the linear sequence.`,
        ],
      };
    }
    const benchlingProteinIdentity = /^(?:prt|prtn)_[A-Za-z0-9]+$/u.test(base.stableId);
    const protein = extension === '.faa' || benchlingProteinIdentity;
    if (protein) {
      return {
        ...base,
        id: benchlingProteinIdentity
          ? base.id
          : stableIdFrom(record.id, recordInput.evidence.path, input.evidence.sha256),
        stableId: benchlingProteinIdentity
          ? base.stableId
          : stableIdFrom(record.id, recordInput.evidence.path, input.evidence.sha256),
        sourceType: 'protein',
        content: { aminoAcids: record.sequence.toUpperCase(), description: record.description },
      };
    }
    const rna = /U/i.test(record.sequence);
    return {
      ...base,
      id: stableIdFrom(record.id, recordInput.evidence.path, input.evidence.sha256),
      stableId: stableIdFrom(record.id, recordInput.evidence.path, input.evidence.sha256),
      sourceType: rna ? 'rna_sequence' : 'dna_sequence',
      content: {
        moleculeType: rna ? 'RNA' : 'DNA',
        bases: record.sequence.toUpperCase(),
        topology: 'linear',
        description: record.description,
        annotations: [],
      },
    };
  });
}

function decodeHtml(input: Parameters<typeof decodeEntry>[0], html: string): SourceObject {
  const name = firstHtmlHeading(html) ?? path.posix.basename(input.evidence.path);
  const base = sourceObjectBase(input, name);
  base.metadata.classificationEvidence = extractOligoClassificationEvidence({
    html,
    sourceObjectId: base.id,
    sourceEntryPath: input.evidence.path,
    sourceEntrySha256: input.evidence.sha256,
  });
  const relationships = mergeRelationships(
    base.relationships,
    relationshipsFromHtml(base.id, html, {
      entryPath: input.evidence.path,
      sourceUrlPrefix: input.context.sourceUrlPrefix,
      packageLinkEvidence: input.packageLinkEvidence,
    })
  );
  if (/^prt_/.test(base.id)) {
    const steps = protocolStepsFromHtml(html, input.evidence.sha256);
    return {
      ...base,
      sourceType: 'protocol',
      relationships,
      content: {
        versionId: `native-export:${input.evidence.sha256}`,
        overviewHtml: protocolOverviewFromHtml(html),
        steps,
        inputs: [],
        outputs: [],
        attachments: [],
      },
    };
  }
  return {
    ...base,
    sourceType: 'notebook_entry',
    relationships,
    content: { html, attachments: [] },
  };
}

function genericObject(
  input: Parameters<typeof decodeEntry>[0],
  text: string | null,
  reason: string
): SourceObject {
  const base = sourceObjectBase(input, path.posix.basename(input.evidence.path));
  return {
    ...base,
    sourceType: 'unsupported_object',
    metadata: {
      ...base.metadata,
      nativeParseException: reason,
    },
    content: {
      preview: text?.slice(0, GENERIC_PREVIEW_LIMIT) ?? '',
      mediaType: mediaTypeForPath(input.evidence.path),
      sizeBytes: input.evidence.actualSize,
      sha256: input.evidence.sha256,
      rawAccess: {
        archivePartId: input.context.archivePartId,
        entryPath: input.evidence.path,
      },
    },
  };
}

function sourceObjectBase(
  input: Parameters<typeof decodeEntry>[0],
  inferredName: string
): SourceObject {
  const stableId = stableIdFrom(undefined, input.evidence.path, input.evidence.sha256);
  const localBundleAuthority = input.context.localBundleAuthority;
  return {
    id: stableId,
    stableId,
    sourceType: 'notebook',
    name: inferredName,
    aliases: [],
    sourceUrl: localBundleProvenanceUrn(localBundleAuthority.sha256, stableId),
    sourcePath: input.evidence.path,
    attachmentHashes: [],
    memberships: [],
    metadata: {
      nativeExport: {
        decoderVersion: BENCHLING_NATIVE_EXPORT_DECODER_VERSION,
        contentFamily: 'notebook',
        archiveSha256: input.archiveSha256,
        entryPath: input.evidence.path,
        entrySha256: input.evidence.sha256,
        entrySizeBytes: input.evidence.actualSize,
        identityMethod: 'entry_evidence',
        sourceUrlMethod: 'local_export_provenance_urn',
        localBundleProvenance: {
          schema: localBundleAuthority.schema,
          logicalFilename: localBundleAuthority.logicalFilename,
          sha256: localBundleAuthority.sha256,
        },
      },
    },
    content: null,
    relationships: [],
  };
}

function hasAttachmentPathSegment(sourcePath: string): boolean {
  const attachmentSegments = new Set(['attachments', 'assets', 'files']);
  return sourcePath
    .split('/')
    .slice(0, -1)
    .some((segment) => attachmentSegments.has(segment.toLowerCase()));
}

function bindAttachments(
  objectByEntry: Map<string, SourceObject[]>,
  attachments: NativeExportAttachmentEvidence[]
): void {
  const byOwner = new Map<string, NativeExportAttachmentEvidence[]>();
  for (const attachment of attachments) {
    const list = byOwner.get(attachment.sourceObjectId) ?? [];
    list.push(attachment);
    byOwner.set(attachment.sourceObjectId, list);
  }
  for (const [ownerPath, values] of byOwner) {
    const owner = objectByEntry.get(ownerPath)?.[0];
    if (!owner) continue;
    const sorted = values.sort(compareAttachments);
    owner.attachmentHashes = sortedUnique(sorted.map((entry) => entry.sha256));
    if (isRecord(owner.content)) {
      owner.content.attachments = sorted.map((entry) => ({
        sourceRef: entry.sourceRef,
        sha256: entry.sha256,
        fileName: entry.logicalFilename,
        mediaType: entry.mediaType,
      }));
    }
  }
}

function planAttachmentOwners(entries: NativeExportArchiveEntry[]): Map<string, AttachmentOwner[]> {
  const result = new Map<string, AttachmentOwner[]>();
  const htmlEntries = entries.filter((entry) => !entry.isDirectory && /\.html?$/i.test(entry.path));
  for (const html of htmlEntries) {
    const directory = path.posix.dirname(html.path);
    const stem = path.posix.basename(html.path, path.posix.extname(html.path));
    const prefixes = [`${directory}/attachments/`, `${directory}/${stem}_attachments/`];
    for (const entry of entries) {
      if (entry.isDirectory) continue;
      if (prefixes.some((prefix) => entry.path.startsWith(prefix))) {
        addAttachmentOwner(result, entry.path, {
          ownerPath: html.path,
          sourceRef: path.posix.relative(directory, entry.path),
        });
      }
    }
  }
  const siblingImageOwners = new Map<string, AttachmentOwner[]>();
  for (const html of htmlEntries) {
    if (hasAttachmentPathSegment(html.path) || result.has(html.path)) continue;
    const directory = path.posix.dirname(html.path);
    const stem = path.posix.basename(html.path, path.posix.extname(html.path));
    const exportedSiblingPrefix = `${stem} `;
    for (const entry of entries) {
      if (
        entry.isDirectory ||
        result.has(entry.path) ||
        path.posix.dirname(entry.path) !== directory ||
        !isInlineNotebookImagePath(entry.path) ||
        !path.posix.basename(entry.path).startsWith(exportedSiblingPrefix)
      ) {
        continue;
      }
      const owners = siblingImageOwners.get(entry.path) ?? [];
      owners.push({
        ownerPath: html.path,
        sourceRef: path.posix.basename(entry.path),
        mediaType: mediaTypeForPath(entry.path),
      });
      siblingImageOwners.set(entry.path, owners);
    }
  }
  for (const [entryPath, owners] of siblingImageOwners) {
    if (owners.length !== 1) {
      throw new NativeExportDecodeError(
        'native_export_sibling_image_owner_ambiguous',
        `Notebook sibling image ${entryPath} matches ${owners.length} HTML owners.`,
        entryPath
      );
    }
    addAttachmentOwner(result, entryPath, owners[0]);
  }
  return result;
}

function planLocalFlatSiblingAttachments(
  entries: readonly NativeExportArchiveEntry[],
  selectedEntryPaths: ReadonlySet<string>,
  target: Map<string, AttachmentOwner[]>
): void {
  const owners = [...selectedEntryPaths].sort().map((ownerPath) => ({
    ownerPath,
    directory: path.posix.dirname(ownerPath),
    siblingPrefix: `${path.posix.basename(ownerPath, path.posix.extname(ownerPath))} `,
  }));
  for (const entry of entries) {
    if (entry.isDirectory || selectedEntryPaths.has(entry.path)) continue;
    const directory = path.posix.dirname(entry.path);
    const basename = path.posix.basename(entry.path);
    const matchingOwners = owners.filter(
      (owner) => owner.directory === directory && basename.startsWith(owner.siblingPrefix)
    );
    if (matchingOwners.length === 0) continue;
    if (matchingOwners.length !== 1) {
      throw new NativeExportDecodeError(
        'native_export_local_sibling_attachment_owner_ambiguous',
        `Local Folder sibling attachment ${entry.path} matches ${matchingOwners.length} canonical owners.`,
        entry.path
      );
    }
    const owner = matchingOwners[0];
    const existingOwners = target.get(entry.path) ?? [];
    const ownerSourceId = canonicalExportSuffixSourceId(owner.ownerPath);
    if (
      existingOwners.some(
        (candidate) =>
          candidate.ownerPath !== owner.ownerPath &&
          (!ownerSourceId || canonicalExportSuffixSourceId(candidate.ownerPath) !== ownerSourceId)
      )
    ) {
      throw new NativeExportDecodeError(
        'native_export_local_sibling_attachment_owner_conflict',
        `Local Folder sibling attachment ${entry.path} conflicts with existing ownership evidence.`,
        entry.path
      );
    }
    addAttachmentOwner(target, entry.path, {
      ownerPath: owner.ownerPath,
      sourceRef: basename,
      mediaType: mediaTypeForPath(entry.path),
    });
  }
}

function isInlineNotebookImagePath(entryPath: string): boolean {
  return /\.(?:png|jpe?g|gif|webp)$/iu.test(entryPath);
}

function addAttachmentOwner(
  target: Map<string, AttachmentOwner[]>,
  entryPath: string,
  owner: AttachmentOwner
): void {
  const owners = target.get(entryPath) ?? [];
  if (!owners.some((candidate) => candidate.ownerPath === owner.ownerPath)) owners.push(owner);
  target.set(entryPath, owners);
}

function capturePolicy(
  entry: NativeExportArchiveEntry,
  attachment: boolean
): { kind: 'none' } | { kind: 'prefix' | 'full'; maxBytes: number } {
  if (attachment) return { kind: 'none' };
  const extension = path.posix.extname(entry.path).toLowerCase();
  const structured = [
    '.gb',
    '.gbk',
    '.genbank',
    '.fa',
    '.fasta',
    '.fna',
    '.ffn',
    '.faa',
    '.html',
    '.htm',
  ].includes(extension);
  if (structured) {
    return entry.uncompressedSize <= STRUCTURED_ENTRY_LIMIT
      ? { kind: 'full', maxBytes: STRUCTURED_ENTRY_LIMIT }
      : { kind: 'none' };
  }
  if (isTextPath(entry.path)) return { kind: 'prefix', maxBytes: GENERIC_PREVIEW_LIMIT };
  return { kind: 'none' };
}

function protocolStepsFromHtml(
  html: string,
  entryHash: string
): Array<{ sourceStepId: string; title: string; html: string }> {
  const document = parseLinkedomHtmlDocument(html);
  const sections = [...document.querySelectorAll('section[data-benchling-step-id]')].filter(
    (section) => Boolean(section.getAttribute('data-benchling-step-id')?.trim())
  );
  if (sections.length === 0) {
    return [
      {
        sourceStepId: `step-${entryHash.slice(-12)}`,
        title: firstHeadingInContainer(document) ?? 'Imported protocol',
        html,
      },
    ];
  }
  return sections.map((section, index) => ({
    sourceStepId: section.getAttribute('data-benchling-step-id')?.trim() || `step-${index + 1}`,
    title: firstHeadingInContainer(section) ?? `Step ${index + 1}`,
    html: section.innerHTML,
  }));
}

function protocolOverviewFromHtml(html: string): string {
  const document = parseLinkedomHtmlDocument(html);
  const overview = document.querySelector('section[data-benchling-overview]');
  return overview ? overview.innerHTML : '<p>Imported from Benchling native HTML.</p>';
}

function relationshipsFromHtml(
  sourceObjectId: string,
  html: string,
  context: {
    entryPath: string;
    sourceUrlPrefix: string | null;
    packageLinkEvidence: NativeExportPackageLinkEvidence;
  }
): SourceRelationship[] {
  const result: SourceRelationship[] = [];
  const seen = new Set<string>();
  const relationshipEvidence = relationshipEvidenceFromHtml(html);
  for (const anchor of relationshipEvidence.anchors) {
    const classified = anchor.href === null ? null : classifyHtmlAnchorTarget(anchor.href, context);
    const captured = capturedAnchorTarget(classified, anchor.internalLinkTargetId);
    if (!captured) continue;
    const { targetSourceIds, targetUrl, relationType } = captured;
    const identity = `${targetSourceIds.join(',')}\0${targetUrl ?? ''}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push({
      id: `rel_${sha256(`${sourceObjectId}:${identity}`).slice(0, 20)}`,
      sourceObjectId,
      ...(targetSourceIds.length === 1 ? { targetSourceId: targetSourceIds[0] } : {}),
      ...(targetUrl ? { targetUrl } : {}),
      relationType,
      direction: 'outbound',
      evidence: [
        ...targetSourceIds.map((value) => ({ kind: 'stable_id' as const, value })),
        ...(targetUrl ? [{ kind: 'url' as const, value: targetUrl }] : []),
      ],
    });
  }
  for (const title of relationshipEvidence.embeddedEntryCardTitles) {
    const normalizedTitle = normalizeEmbeddedEntryTitle(title);
    const identity = `${EMBEDDED_ENTRY_REFERENCE_RELATION_TYPE}\0${normalizedTitle}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push({
      id: `rel_${sha256(`${sourceObjectId}:${identity}`).slice(0, 20)}`,
      sourceObjectId,
      relationType: EMBEDDED_ENTRY_REFERENCE_RELATION_TYPE,
      direction: 'outbound',
      evidence: [{ kind: 'name', value: title }],
    });
  }
  return result;
}

export function relationshipsFromStandaloneBenchlingHtml(
  sourceObjectId: string,
  html: string,
  entryPath: string
): SourceRelationship[] {
  return relationshipsFromHtml(sourceObjectId, html, {
    entryPath,
    sourceUrlPrefix: null,
    packageLinkEvidence: {
      archiveEntryPaths: new Set<string>(),
      attachmentReferences: new Set<string>(),
    },
  }).filter(
    (relationship) =>
      (relationship.relationType === 'references' &&
        relationship.targetSourceId !== sourceObjectId) ||
      relationship.relationType === EMBEDDED_ENTRY_REFERENCE_RELATION_TYPE
  );
}

type NativeExportAnchorEvidence = {
  href: string | null;
  internalLinkTargetId: string | null;
};

const HTML_IGNORED_RELATIONSHIP_ELEMENTS = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'template',
  'noscript',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'plaintext',
]);

function relationshipEvidenceFromHtml(html: string): {
  anchors: NativeExportAnchorEvidence[];
  embeddedEntryCardTitles: string[];
} {
  const document = parseLinkedomHtmlDocument(html);
  const titles: string[] = [];
  const anchors: NativeExportAnchorEvidence[] = [];

  type WalkFrame = {
    nodes: ArrayLike<LinkedomNode>;
    index: number;
    card: { title: string | null; hasLinkEvidence: boolean } | null;
    ownsCard: boolean;
  };

  const stack: WalkFrame[] = [
    { nodes: document.childNodes, index: 0, card: null, ownsCard: false },
  ];

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame.index >= frame.nodes.length) {
      if (frame.ownsCard && frame.card && frame.card.title && !frame.card.hasLinkEvidence) {
        titles.push(frame.card.title);
      }
      stack.pop();
      continue;
    }

    const node = frame.nodes[frame.index++];
    if (node.nodeType !== 1) continue;
    const element = node as LinkedomElement;
    const tagName = (element.localName ?? element.tagName ?? element.nodeName).toLowerCase();
    if (HTML_IGNORED_RELATIONSHIP_ELEMENTS.has(tagName)) continue;

    let activeCard = frame.card;
    let ownsCard = false;

    if (tagName === 'a') {
      const href = element.getAttribute('href');
      const internalLinkTargetId = benchlingInternalLinkTargetId(
        element.getAttribute(BENCHLING_INTERNAL_LINK_ATTRIBUTE)
      );
      if (href !== null || internalLinkTargetId !== null) {
        anchors.push({ href, internalLinkTargetId });
        if (activeCard && (href?.trim() || internalLinkTargetId)) {
          activeCard.hasLinkEvidence = true;
        }
      }
    }

    const className = element.getAttribute('class') ?? '';
    const testComponent = (element.getAttribute('data-test-component') ?? '').trim().toLowerCase();
    const testElement = (element.getAttribute('data-test-element') ?? '').trim().toLowerCase();

    if (
      activeCard === null &&
      hasHtmlClassToken(className, 'note-entry') &&
      testComponent === 'notedroptarget' &&
      testElement === 'notelinkedfilepreview'
    ) {
      activeCard = { title: null, hasLinkEvidence: false };
      ownsCard = true;
    } else if (
      activeCard !== null &&
      activeCard.title === null &&
      (testElement === 'previewitemname' || hasHtmlClassToken(className, 'note-itemname'))
    ) {
      const title = (element.textContent ?? '').trim().replace(/\s+/gu, ' ');
      if (title) activeCard.title = title;
    }

    if (element.childNodes && element.childNodes.length > 0) {
      stack.push({
        nodes: element.childNodes,
        index: 0,
        card: activeCard,
        ownsCard,
      });
    } else if (ownsCard && activeCard?.title && !activeCard.hasLinkEvidence) {
      titles.push(activeCard.title);
    }
  }

  return { anchors, embeddedEntryCardTitles: titles };
}

export function benchlingInternalLinkTargetId(raw: string | null | undefined): string | null {
  if (!raw || raw.length > BENCHLING_INTERNAL_LINK_LIMIT) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(decodeHtmlEntities(raw));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const id = (payload as { id?: unknown }).id;
  if (typeof id !== 'string') return null;
  const targetSourceId = id.trim();
  return BENCHLING_INTERNAL_LINK_TARGET_ID.test(targetSourceId) ? targetSourceId : null;
}

function capturedAnchorTarget(
  classified: ReturnType<typeof classifyHtmlAnchorTarget>,
  internalLinkTargetId: string | null
): {
  targetSourceIds: string[];
  targetUrl?: string;
  relationType: 'references' | 'external_reference';
} | null {
  if (classified && 'targetSourceId' in classified) {
    const hrefTargetId = classified.targetSourceId;
    return {
      targetSourceIds:
        internalLinkTargetId && internalLinkTargetId !== hrefTargetId
          ? sortedUnique([hrefTargetId, internalLinkTargetId])
          : [hrefTargetId],
      targetUrl: classified.targetUrl,
      relationType: 'references',
    };
  }
  if (!internalLinkTargetId) {
    if (!classified) return null;
    return {
      targetSourceIds: [],
      targetUrl: classified.targetUrl,
      relationType: classified.relationType,
    };
  }
  if (classified?.relationType === 'external_reference' && !classified.withinBenchlingAuthority) {
    return {
      targetSourceIds: [],
      targetUrl: classified.targetUrl,
      relationType: classified.relationType,
    };
  }
  return { targetSourceIds: [internalLinkTargetId], relationType: 'references' };
}

function hasHtmlClassToken(className: string, expected: string): boolean {
  const normalized = expected.toLowerCase();
  return className.split(/\s+/u).some((token) => token.toLowerCase() === normalized);
}

function normalizeEmbeddedEntryTitle(value: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en-US');
}

function classifyHtmlAnchorTarget(
  rawHref: string,
  context: {
    entryPath: string;
    sourceUrlPrefix: string | null;
    packageLinkEvidence: NativeExportPackageLinkEvidence;
  }
):
  | { targetUrl: string; targetSourceId: string; relationType: 'references' }
  | {
      targetUrl: string;
      relationType: 'external_reference';
      withinBenchlingAuthority: boolean;
    }
  | null {
  const targetUrl = decodeHtmlEntities(rawHref).trim();
  if (!targetUrl || targetUrl.startsWith('#')) return null;

  const hasScheme = /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(targetUrl);
  const protocolRelative = targetUrl.startsWith('//');
  if (!hasScheme && !protocolRelative) {
    if (matchesPackageLocalPath(targetUrl, context.entryPath, context.packageLinkEvidence, true)) {
      return null;
    }
    if (!targetUrl.startsWith('/')) return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return null;
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password
  ) {
    return null;
  }

  parsed.search = '';
  parsed.hash = '';
  const durableTargetUrl = parsed.toString();

  const targetSourceId = exactBenchlingIdFromPath(parsed.pathname);
  const withinBenchlingAuthority = isBenchlingWebHost(parsed.hostname);
  if (targetSourceId && withinBenchlingAuthority) {
    return { targetUrl: durableTargetUrl, targetSourceId, relationType: 'references' };
  }
  return {
    targetUrl: durableTargetUrl,
    relationType: 'external_reference',
    withinBenchlingAuthority,
  };
}

function matchesPackageLocalPath(
  value: string,
  entryPath: string,
  evidence: NativeExportPackageLinkEvidence,
  includeEntryRelative: boolean
): boolean {
  const pathOnly = value.split(/[?#]/u, 1)[0];
  if (!pathOnly) return true;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathOnly);
  } catch {
    decodedPath = pathOnly;
  }
  const candidates = [normalizePackageLinkPath(decodedPath)];
  if (includeEntryRelative) {
    candidates.push(
      normalizePackageLinkPath(path.posix.join(path.posix.dirname(entryPath), decodedPath))
    );
  }
  return candidates.some(
    (candidate) =>
      candidate !== null &&
      (evidence.archiveEntryPaths.has(candidate) || evidence.attachmentReferences.has(candidate))
  );
}

function normalizePackageLinkPath(value: string): string | null {
  const normalized = path.posix
    .normalize(value.replace(/\\/gu, '/'))
    .replace(/^\/+|^(?:\.\/)+/gu, '')
    .toLowerCase();
  return !normalized || normalized === '.' || normalized.startsWith('../') ? null : normalized;
}

function exactBenchlingIdFromPath(value: string): string | null {
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(value);
  } catch {
    decodedPath = value;
  }
  const matches = decodedPath.match(new RegExp(BENCHLING_ID.source, 'gu')) ?? [];
  const unique = sortedUnique(matches);
  const nonFolder = unique.filter(
    (candidate) => !BENCHLING_FOLDER_ID_PREFIXES.has(candidate.split('_', 1)[0])
  );
  const candidates = nonFolder.length > 0 ? nonFolder : unique;
  return candidates.length === 1 ? candidates[0] : null;
}

function isBenchlingWebHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/u, '');
  return normalized === 'benchling.com' || normalized.endsWith('.benchling.com');
}

function parseFasta(text: string): Array<{
  id: string | null;
  name: string;
  description: string;
  sequence: string;
  alignedSequence: string;
  gapCharacterCount: number;
}> {
  const records: Array<{
    id: string | null;
    name: string;
    description: string;
    sequence: string;
    alignedSequence: string;
    gapCharacterCount: number;
  }> = [];
  let current: {
    id: string | null;
    name: string;
    description: string;
    sequence: string;
    alignedSequence: string;
    gapCharacterCount: number;
  } | null = null;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (line.startsWith('>')) {
      if (current) records.push(current);
      const header = line.slice(1).trim();
      if (!header) throw new Error('FASTA header is empty.');
      const [first, ...rest] = header.split(/\s+/);
      const benchlingId = first.match(BENCHLING_ID)?.[0] ?? null;
      current = {
        id: benchlingId ?? first,
        name: benchlingId && rest.length > 0 ? rest.join(' ') : header,
        description: rest.join(' '),
        sequence: '',
        alignedSequence: '',
        gapCharacterCount: 0,
      };
    } else if (line.trim()) {
      if (!current) throw new Error('FASTA sequence precedes its header.');
      const compact = line.replace(/\s+/g, '');
      if (!/^[A-Za-z*.-]+$/.test(compact))
        throw new Error('FASTA contains unsupported characters.');
      const unaligned = compact.replace(/[.-]+/g, '');
      current.alignedSequence += compact;
      current.gapCharacterCount += compact.length - unaligned.length;
      current.sequence += unaligned;
    }
  }
  if (current) records.push(current);
  if (records.length === 0 || records.some((record) => !record.sequence)) {
    throw new Error('FASTA has no complete records.');
  }
  return records;
}

function validateContext(context: LocalNativeExportDecodeContext): LocalNativeExportDecodeContext {
  requiredText(context.snapshotId, 'snapshot ID');
  requiredText(context.archivePartId, 'archive part ID');
  requiredTimestamp(context.capturedAt, 'capture time');
  if (context.sourceUrlPrefix !== null) {
    throw new NativeExportDecodeError(
      'native_export_local_bundle_authority_invalid',
      'Local export decode cannot carry a provider source URL prefix.'
    );
  }
  const authority = context.localBundleAuthority;
  if (
    authority?.schema !== 'dnaforge.benchling.local-native-export-authority.v1' ||
    !requiredText(authority.logicalFilename, 'local export filename') ||
    !/^sha256:[a-f0-9]{64}$/u.test(authority.sha256)
  ) {
    throw new NativeExportDecodeError(
      'native_export_local_bundle_authority_invalid',
      'Local export authority is invalid.'
    );
  }
  const selectedEntryPaths = validateLocalSelectedEntryPaths(context.selectedEntryPaths);
  const fallbackEntryPaths = validateLocalSelectedEntryPaths(context.fallbackEntryPaths);
  return {
    snapshotId: context.snapshotId,
    capturedAt: context.capturedAt,
    archivePartId: context.archivePartId,
    sourceUrlPrefix: null,
    localBundleAuthority: {
      schema: authority.schema,
      logicalFilename: authority.logicalFilename,
      sha256: authority.sha256,
    },
    ...(selectedEntryPaths ? { selectedEntryPaths } : {}),
    ...(fallbackEntryPaths ? { fallbackEntryPaths } : {}),
  };
}

function validateLocalSelectedEntryPaths(value: readonly string[] | undefined): string[] | null {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length === 0) {
    throw new NativeExportDecodeError(
      'native_export_local_bundle_authority_invalid',
      'Local export selected entry paths must be a non-empty array.'
    );
  }
  const paths = value.map((entryPath) => {
    const candidate = requiredText(entryPath, 'local export selected entry path');
    if (
      candidate.includes('\\') ||
      candidate.startsWith('/') ||
      path.posix.normalize(candidate) !== candidate
    ) {
      throw new NativeExportDecodeError(
        'native_export_local_bundle_authority_invalid',
        'Local export selected entry paths must be normalized archive-relative paths.'
      );
    }
    return candidate;
  });
  if (new Set(paths).size !== paths.length) {
    throw new NativeExportDecodeError(
      'native_export_local_bundle_authority_invalid',
      'Local export selected entry paths must be unique.'
    );
  }
  return paths.sort();
}

function isControlPath(entryPath: string): boolean {
  return (
    /(^|\/)benchling-export-manifest\.json$/i.test(entryPath) ||
    /(^|\/)(?:schema|[^/]+\.schema)\.json$/i.test(entryPath)
  );
}

function isTextPath(entryPath: string): boolean {
  return /\.(?:txt|csv|tsv|json|jsonl|html?|gbk?|genbank|fa|fasta|fna|ffn|faa|md|xml)$/i.test(
    entryPath
  );
}

function stableIdFrom(
  value: string | null | undefined,
  entryPath: string,
  entryHash: string
): string {
  const explicit = value?.match(BENCHLING_ID)?.[0] ?? value?.trim();
  if (explicit) return explicit;
  const canonicalSuffixId = canonicalExportSuffixSourceId(entryPath);
  if (canonicalSuffixId) return canonicalSuffixId;
  const pathId = entryPath.match(BENCHLING_ID)?.[0];
  return pathId ?? artifactIdentity(entryPath, entryHash);
}

function artifactIdentity(entryPath: string, entryHash: string): string {
  return `artifact_${sha256(`${entryPath}\0${entryHash}`).slice(0, 24)}`;
}

export function localBundleProvenanceUrn(sha256: string, sourceObjectId: string): string {
  const digest = requiredSha256(sha256, 'local export SHA-256').slice('sha256:'.length);
  const objectId = requiredText(sourceObjectId, 'local source object ID');
  return `urn:dnaforge:benchling-local-export:sha256:${digest}#${encodeURIComponent(objectId)}`;
}

function firstHeadingInContainer(container: LinkedomDocument | LinkedomElement): string | null {
  const heading = container.querySelector('h1, h2, h3, h4, h5, h6');
  const text = (heading?.textContent ?? '').replace(/\s+/gu, ' ').trim();
  return text || null;
}

function firstHtmlHeading(html: string): string | null {
  return firstHeadingInContainer(parseLinkedomHtmlDocument(html));
}

function mergeRelationships(
  left: SourceRelationship[],
  right: SourceRelationship[]
): SourceRelationship[] {
  const byId = new Map([...left, ...right].map((relationship) => [relationship.id, relationship]));
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function mediaTypeForPath(entryPath: string): string {
  const extension = path.posix.extname(entryPath).toLowerCase();
  return (
    (
      {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.svg': 'image/svg+xml',
        '.pdf': 'application/pdf',
        '.html': 'text/html',
        '.csv': 'text/csv',
        '.json': 'application/json',
      } as Record<string, string>
    )[extension] ?? 'application/octet-stream'
  );
}

function compareSourceObjects(left: SourceObject, right: SourceObject): number {
  return (
    left.stableId.localeCompare(right.stableId) ||
    (left.sourcePath ?? '').localeCompare(right.sourcePath ?? '')
  );
}
function compareAttachments(
  left: NativeExportAttachmentEvidence,
  right: NativeExportAttachmentEvidence
): number {
  return (
    left.sourceObjectId.localeCompare(right.sourceObjectId) ||
    left.entryPath.localeCompare(right.entryPath)
  );
}
function unsupportedEvidence(
  object: SourceObject,
  entryPath: string,
  reason: string
): NativeExportUnsupportedEvidence {
  return { entryPath, reason, preservedSourceObjectId: object.id };
}
function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => requiredText(value, 'text value')))].sort();
}
function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function decodeUtf8(value: Uint8Array, entryPath: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(value).replace(/^\uFEFF/, '');
  } catch {
    throw new NativeExportDecodeError(
      'native_export_text_not_utf8',
      `Entry ${entryPath} is not valid UTF-8.`,
      entryPath
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0'))
    throw new NativeExportDecodeError('native_export_text_invalid', `${label} is required.`);
  return value.trim();
}
function requiredTimestamp(value: unknown, label: string): string {
  const text = requiredText(value, label);
  if (!Number.isFinite(Date.parse(text)))
    throw new NativeExportDecodeError(
      'native_export_timestamp_invalid',
      `${label} must be an ISO timestamp.`
    );
  return new Date(text).toISOString();
}
function requiredSha256(value: unknown, label: string): string {
  const text = requiredText(value, label).toLowerCase();
  const normalized = text.startsWith('sha256:') ? text : `sha256:${text}`;
  if (!/^sha256:[a-f0-9]{64}$/.test(normalized))
    throw new NativeExportDecodeError('native_export_hash_invalid', `${label} must be SHA-256.`);
  return normalized;
}
function assertUniqueSourceObjects(objects: SourceObject[]): void {
  const ids = new Set<string>();
  for (const object of objects) {
    if (ids.has(object.id))
      throw new NativeExportDecodeError(
        'native_export_source_identity_duplicate',
        `Decoded source identity ${object.id} is duplicated.`
      );
    ids.add(object.id);
  }
}
