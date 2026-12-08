import { createHash } from 'node:crypto';
import type { ExternalZipEntryEvidence, SourceObject } from '../../shared/benchling-migration';
import type { ContentBlobReceipt } from './content-archive';
import { dnaScientificFingerprint } from './native-exact-match';
import type { NativeExportAttachmentEvidence } from './native-export-decoder';

type LinkedItemRecoveryDecodedAttachment =
  | Readonly<{
      kind: 'archived';
      evidence: NativeExportAttachmentEvidence;
      blob: ContentBlobReceipt;
    }>
  | Readonly<{
      kind: 'external';
      evidence: NativeExportAttachmentEvidence;
      entry: ExternalZipEntryEvidence;
    }>;

export type LinkedItemRecoveryDecodedObject = Readonly<{
  sourceObject: SourceObject;
  sourceContentSha256: `sha256:${string}`;
  canonicalEntryPath: string;
  canonicalEntrySha256: string;
  attachments: readonly LinkedItemRecoveryDecodedAttachment[];
}>;

export function scientificSourceObjectSha256(sourceObject: SourceObject): `sha256:${string}` {
  const directDnaFingerprint = dnaScientificFingerprint(sourceObject);
  if (directDnaFingerprint) return directDnaFingerprint;
  const metadata = { ...sourceObject.metadata };
  delete metadata.nativeExport;
  delete metadata.linkedItemRecovery;
  delete metadata.workspaceAppend;
  const registry = metadata.benchlingRegistry;
  if (
    registry &&
    typeof registry === 'object' &&
    !Array.isArray(registry) &&
    'inputAuthority' in registry &&
    registry.inputAuthority === 'reviewed_local_table'
  ) {
    const science = { ...registry } as Record<string, unknown>;
    delete science.reviewedTable;
    metadata.benchlingRegistry = science;
  }
  if (
    metadata.nativeRecordClassification &&
    typeof metadata.nativeRecordClassification === 'object' &&
    !Array.isArray(metadata.nativeRecordClassification)
  ) {
    const scientificClassification = {
      ...(metadata.nativeRecordClassification as Record<string, unknown>),
    };
    delete scientificClassification.rawAccess;
    metadata.nativeRecordClassification = scientificClassification;
  }
  const content: unknown =
    sourceObject.content &&
    typeof sourceObject.content === 'object' &&
    !Array.isArray(sourceObject.content)
      ? { ...(sourceObject.content as Record<string, unknown>) }
      : sourceObject.content;
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    const contentRecord = content as Record<string, unknown>;
    delete contentRecord.rawAccess;
    delete contentRecord.sha256;
    delete contentRecord.sizeBytes;
  }
  const scientific = {
    ...sourceObject,
    content,
    sourceUrl: '',
    sourcePath: undefined,
    memberships: [],
    relationships: [],
    metadata,
  };
  return `sha256:${createHash('sha256').update(canonicalJson(scientific)).digest('hex')}`;
}

function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
