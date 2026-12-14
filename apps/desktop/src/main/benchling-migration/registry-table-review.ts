import { createHash } from 'node:crypto';
import { reviewedTableRowId } from './reviewed-table-source';
import {
  parseRegistryTableMappingDecision,
  type RegistryTableMappingDecision,
  type RegistryTableReviewCandidate,
} from '../../shared/benchling-registry-table-review';
import { classifyLimsEntityFieldIssues } from '@waypoint/scientific-artifacts/shared/lims';
import {
  isExactProviderStableId,
  providerObjectClassForStableId,
} from '@waypoint/scientific-artifacts/shared/provider-object-reference';
import { localBundleProvenanceUrn } from './native-export-decoder';
import {
  readNativeExportArchiveEntryPreviews,
  type ValidatedNativeExportArchive,
} from './native-export-archive';
import {
  parseRegistryDelimitedTable,
  readLocalRegistryTableSchemas,
  REGISTRY_TABLE_MAX_ENTRY_BYTES,
  REGISTRY_TABLE_MAX_TOTAL_BYTES,
  convertRegistryCell,
  registryRowRelationships,
  type RegistryTableRow,
} from './registry-table-input';

function suggestNameColumn({ headers, rows }: ReturnType<typeof decodeRegistryTable>) {
  const matches = headers.flatMap((header, index) =>
    /^(?:name|record name|display name|label)$/iu.test(header.trim()) ? [index] : []
  );
  if (matches.length !== 1 || rows.length === 0) return undefined;
  const [index] = matches;
  return rows.every((row) => row[index].trim() !== '') ? index : undefined;
}

export async function surveyRegistryTableReviews(
  archive: ValidatedNativeExportArchive,
  retain?: (entryPath: string, bytes: Uint8Array) => void
): Promise<readonly RegistryTableReviewCandidate[]> {
  const schemas = await readLocalRegistryTableSchemas(archive);
  const tables = archive.entries
    .filter(
      (entry) => !entry.isDirectory && /\.(csv|tsv)$/iu.test(entry.path) && !schemas.has(entry.path)
    )
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  if (tables.length > 100)
    throw new Error('Registry table review supports at most 100 tables per ZIP.');
  let captureBytes = 0;
  const limits = new Map<string, number>();
  for (const entry of tables) {
    if (
      entry.uncompressedSize <= REGISTRY_TABLE_MAX_ENTRY_BYTES &&
      captureBytes + entry.uncompressedSize <= REGISTRY_TABLE_MAX_TOTAL_BYTES
    ) {
      limits.set(entry.path, Math.max(1, entry.uncompressedSize));
      captureBytes += entry.uncompressedSize;
    } else {
      limits.set(entry.path, 0);
    }
  }
  const previews = await readNativeExportArchiveEntryPreviews(archive, limits);
  let previewBytes = 0;
  const candidates: RegistryTableReviewCandidate[] = [];
  for (const { path: entryPath } of tables) {
    const preview = previews.get(entryPath)!;
    const bytes = preview.bytes;
    const source = {
      archiveSha256: archive.sha256.replace(/^sha256:/u, ''),
      entryPath,
      entrySha256: preview.evidence.sha256.replace(/^sha256:/u, ''),
      entrySizeBytes: preview.evidence.actualSize,
    };
    if (preview.truncated) {
      candidates.push({
        ...source,
        status: 'unavailable',
        reason:
          'This table exceeds the record-conversion size limit. Keep it in the original ZIP, or split it into smaller exports.',
      });
      continue;
    }
    try {
      const table = decodeRegistryTable(entryPath, bytes);
      const previewRows = table.rows
        .slice(0, 3)
        .map((row) => row.map((cell) => (cell.length > 160 ? `${cell.slice(0, 159)}…` : cell)));
      const headers = table.headers.map((header) =>
        header.length > 512 ? `${header.slice(0, 511)}…` : header
      );
      previewBytes += Buffer.byteLength(JSON.stringify({ headers, previewRows }));
      if (previewBytes > 1024 * 1024)
        throw new Error(
          'This export exceeds the table preview limit. Keep this table in the original ZIP, or import it separately.'
        );
      retain?.(entryPath, bytes);
      candidates.push({
        ...source,
        status: 'ready',
        headers,
        suggestedNameColumn: suggestNameColumn(table),
        headersSha256: createHash('sha256').update(JSON.stringify(table.headers)).digest('hex'),
        rowCount: table.rows.length,
        previewRows,
      });
    } catch (error) {
      candidates.push({
        ...source,
        status: 'unavailable',
        reason: error instanceof Error ? error.message : 'This table could not be read.',
      });
    }
  }
  return candidates;
}

export async function readReviewedRegistryTableRows({
  archive,
  decisions,
  actionId,
}: {
  archive: ValidatedNativeExportArchive;
  decisions: readonly RegistryTableMappingDecision[];
  actionId: string;
}): Promise<readonly RegistryTableRow[]> {
  const entries = new Map<string, Uint8Array>();
  const candidates = await surveyRegistryTableReviews(archive, (path, bytes) =>
    entries.set(path, bytes)
  );
  const byPath = new Map<string, RegistryTableMappingDecision>();
  for (const raw of decisions) {
    const decision = parseRegistryTableMappingDecision(raw);
    if (decision.source.archiveSha256 !== archive.sha256.replace(/^sha256:/u, ''))
      throw new Error('Registry table review does not match this ZIP. Select the ZIP again.');
    if (byPath.has(decision.source.entryPath))
      throw new Error('Registry table has duplicate reviewed mappings.');
    byPath.set(decision.source.entryPath, decision);
  }
  if (byPath.size !== candidates.length)
    throw new Error('Review every registry table before importing.');
  const selected: Array<{
    candidate: Extract<RegistryTableReviewCandidate, { status: 'ready' }>;
    decision: RegistryTableMappingDecision & {
      outcome: Extract<RegistryTableMappingDecision['outcome'], { kind: 'records' }>;
    };
  }> = [];
  for (const candidate of candidates) {
    const decision = byPath.get(candidate.entryPath);
    if (
      !decision ||
      decision.source.entrySha256 !== candidate.entrySha256 ||
      decision.source.entrySizeBytes !== candidate.entrySizeBytes
    )
      throw new Error('Registry table source changed after review. Select the ZIP again.');
    if (decision.outcome.kind === 'source_only') continue;
    if (candidate.status !== 'ready')
      throw new Error('This registry table can only be retained as source.');
    if (
      decision.outcome.headersSha256 !== candidate.headersSha256 ||
      decision.outcome.rowCount !== candidate.rowCount ||
      decision.outcome.columns.length !== candidate.headers.length
    )
      throw new Error('Registry table columns or rows changed after review.');
    selected.push({ candidate, decision: { ...decision, outcome: decision.outcome } });
  }
  const result: RegistryTableRow[] = [];
  const identities = new Set<string>();
  let resultBytes = 0;
  for (const { candidate, decision } of selected) {
    const table = decodeRegistryTable(candidate.entryPath, entries.get(candidate.entryPath)!);
    const mapped = decision.outcome.columns.flatMap((column, index) =>
      column.kind === 'field'
        ? [
            {
              index,
              sourceFieldId: `column-${index + 1}`,
              definition: { key: `column_${index + 1}`, label: column.label, type: column.type },
            },
          ]
        : []
    );
    const fields = mapped.map(({ sourceFieldId, definition }) => ({ sourceFieldId, definition }));
    const schema = {
      sourceSchemaId: `local-table-schema-${digest(candidate.entryPath).slice(0, 24)}`,
      sourceRevisionId: `local-table-revision-${digest(JSON.stringify(fields)).slice(0, 24)}`,
      name: 'reviewed_table_record',
      displayName:
        candidate.entryPath
          .split('/')
          .pop()
          ?.replace(/\.(csv|tsv)$/iu, '') || 'Imported record',
      fields,
    };
    const definitions = fields.map(({ definition }) => definition);
    const nameIndex = decision.outcome.columns.findIndex((column) => column.kind === 'name');
    const providerIndex = decision.outcome.columns.findIndex(
      (column) => column.kind === 'provider_id'
    );
    for (const [index, cells] of table.rows.entries()) {
      const rowOrdinal = index + 1;
      const name = cells[nameIndex]?.trim();
      if (!name) throw new Error(`Registry table row ${rowOrdinal} has no Name value.`);
      const id =
        providerIndex < 0
          ? reviewedTableRowId(candidate.entryPath, candidate.entrySha256, rowOrdinal)
          : cells[providerIndex].trim();
      if (
        providerIndex >= 0 &&
        (!isExactProviderStableId(id) || providerObjectClassForStableId(id) !== 'registry_entity')
      )
        throw new Error(
          `Registry table row ${rowOrdinal} does not contain a valid Benchling registry ID.`
        );
      if (identities.has(id))
        throw new Error('Registry table rows contain duplicate record identities.');
      identities.add(id);
      const fieldValues: Record<string, unknown> = {};
      const rowRelations = registryRowRelationships(id, candidate.entryPath);
      for (const { index: columnIndex, sourceFieldId, definition } of mapped) {
        const value = cells[columnIndex];
        const { key, type } = definition;
        if (value === '' && type !== 'text' && type !== 'long_text') {
          fieldValues[key] = null;
          continue;
        }
        if (type === 'record_relationship') {
          const target = value.trim();
          if (!isExactProviderStableId(target) || providerObjectClassForStableId(target) === null)
            throw new Error(
              `Registry table row ${rowOrdinal}, column ${columnIndex + 1} requires an exact Benchling target ID.`
            );
          rowRelations.add(key, sourceFieldId, target);
        } else fieldValues[key] = convertRegistryCell(value, definition);
      }
      const issues = classifyLimsEntityFieldIssues(schema.name, fieldValues, definitions);
      if (issues.malformed.length)
        throw new Error(`Registry table row ${rowOrdinal}: ${issues.malformed.join('; ')}`);
      const row: RegistryTableRow = {
        entryPath: candidate.entryPath,
        sourceObject: {
          id,
          stableId: id,
          sourceType: 'registry_record',
          schemaId: schema.sourceSchemaId,
          name,
          aliases: [],
          sourceUrl: localBundleProvenanceUrn(archive.sha256, id),
          sourcePath: candidate.entryPath,
          attachmentHashes: [],
          memberships: [],
          relationships: rowRelations.relationships,
          metadata: {
            nativeExport: {
              decoderVersion: 'benchling-reviewed-table.v1',
              contentFamily: 'registry',
              archiveSha256: archive.sha256,
              entryPath: candidate.entryPath,
              entrySha256: candidate.entrySha256,
              entrySizeBytes: candidate.entrySizeBytes,
              identityMethod:
                providerIndex < 0 ? 'reviewed_local_table_row' : 'explicit_registry_row_id',
              sourceUrlMethod: 'local_export_provenance_urn',
              localBundleProvenance: {
                schema: 'dnaforge.benchling.local-native-export-authority.v1',
                logicalFilename: archive.logicalFilename,
                sha256: archive.sha256,
              },
            },
            benchlingRegistry: {
              version: 1,
              inputAuthority: 'reviewed_local_table',
              schemaRevision: schema,
              fieldValues,
              relationshipFields: rowRelations.relationshipFields,
              reviewedTable: { actionId, rowOrdinal, headers: table.headers, cells, decision },
              sourceSchemaDefinition: schema,
              incomplete: issues.incomplete,
            },
          },
          content: { fieldValues, originalRow: { headers: table.headers, cells } },
        },
      };
      resultBytes += Buffer.byteLength(JSON.stringify(row));
      if (resultBytes > 64 * 1024 * 1024 || result.length >= 20000)
        throw new Error(
          'Reviewed registry records exceed the import size limit. Split this table into smaller exports.'
        );
      result.push(row);
    }
  }
  return result;
}

function decodeRegistryTable(path: string, bytes: Uint8Array) {
  return parseRegistryDelimitedTable(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    /\.tsv$/iu.test(path) ? '\t' : ','
  );
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
