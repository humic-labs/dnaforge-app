import { access, readFile } from 'node:fs/promises';
import {
  notebookPackageRootForMetaPath,
  parseNotebookPackageDocument,
} from '../../db/notebook-package';
import { readCanonicalNotebookPackage } from '../../db/notebook-package-migration';
import { parseScientificDocument } from '../../features/scientific-document/model';
import { parseFastaAminoAcidSequence } from '../../shared/amino-acid-sequence';
import {
  BENCHLING_MIGRATION_RENDER_VALIDATION_VERSION,
  isSafeMigrationDestinationPath,
  parseMigrationRenderValidationRequest,
  type MigrationRenderValidationItem,
  type MigrationRenderValidationRequest,
  type MigrationRenderValidationResponse,
} from '../../shared/benchling-migration-render-validation';
import { isForgePackageMetaPath } from '../../shared/forge-package-path';
import {
  classifyLimsEntityFieldIssues,
  isLimsFieldType,
  validateLimsEntityFields,
  type LimsEntity,
  type LimsFieldDefinition,
  type LimsRegisterEntityInput,
} from '@waypoint/scientific-artifacts/shared/lims';
import { notebookDocumentModelSchema } from '../../shared/notebook-model/document';
import {
  parseBinarySequenceFileAsAnnotated,
  parseTextSequenceFileAsAnnotated,
} from '../../shared/parse-sequence-file';
import { registryRepresentationForEntity } from '../../shared/registry-entity-opening';
import { MOLECULAR_DOCUMENT_FILE_SUFFIX } from '@waypoint/scientific-artifacts/shared/registry-file-types';
import {
  getStructureFileFormat,
  isSupportedSequencePath,
} from '../../shared/scientific-file-types';
import { scientificPackageKindForMetaPath } from '../../shared/scientific-package';
import { TABULAR_DATA_EXTENSIONS } from '../../shared/tabular-file-types';
import { parseLinkedomHtmlDocument } from './html-document';

export const MAIN_RENDER_VALIDATION_WORKER_JOB_SCHEMA =
  'dnaforge.benchling.main-render-validation-worker-job.v1' as const;
export const MAIN_RENDER_VALIDATION_WORKER_RESULT_SCHEMA =
  'dnaforge.benchling.main-render-validation-worker-result.v1' as const;

export type MainRenderValidationWorkerJob = Readonly<{
  schema: typeof MAIN_RENDER_VALIDATION_WORKER_JOB_SCHEMA;
  request: MigrationRenderValidationRequest;
}>;

export type MainRenderValidationFs = Readonly<{
  exists(path: string): Promise<boolean>;
  readFile(path: string): Promise<Uint8Array>;
  readTextFile(path: string): Promise<string>;
}>;

export type MainRenderValidationDeps = Readonly<{
  fs?: MainRenderValidationFs;
}>;

const RENDER_VALIDATION_CONCURRENCY = 16;

const nodeRenderValidationFs: MainRenderValidationFs = {
  async exists(path: string): Promise<boolean> {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  },
  async readFile(path: string): Promise<Uint8Array> {
    const buffer = await readFile(path);
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  },
  readTextFile(path: string): Promise<string> {
    return readFile(path, 'utf8');
  },
};

export async function validateMigrationRenderRequestInMain(
  input: MigrationRenderValidationRequest,
  deps: MainRenderValidationDeps = {}
): Promise<MigrationRenderValidationResponse> {
  const request = parseMigrationRenderValidationRequest(input);
  const fs = deps.fs ?? nodeRenderValidationFs;
  const checks: MigrationRenderValidationResponse['checks'] = new Array(request.items.length);
  let nextIndex = 0;
  const validateNext = async (): Promise<void> => {
    while (nextIndex < request.items.length) {
      const index = nextIndex++;
      const item = request.items[index];
      try {
        await validateOne(request, item, fs);
        checks[index] = {
          sourceObjectId: item.sourceObjectId,
          surface: item.surface,
          passed: true,
        };
      } catch (error) {
        checks[index] = {
          sourceObjectId: item.sourceObjectId,
          surface: item.surface,
          passed: false,
          message: error instanceof Error ? error.message : 'Destination could not be rendered.',
        };
      }
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(RENDER_VALIDATION_CONCURRENCY, request.items.length) },
      validateNext
    )
  );
  return {
    version: BENCHLING_MIGRATION_RENDER_VALIDATION_VERSION,
    requestId: request.requestId,
    runId: request.runId,
    checks,
  };
}

async function validateOne(
  request: MigrationRenderValidationRequest,
  item: MigrationRenderValidationItem,
  fs: MainRenderValidationFs
): Promise<void> {
  if (item.catalogRecord) {
    validateNativeCatalogRecord(item);
    return;
  }
  if (!isSafeMigrationDestinationPath(item.destinationPath)) {
    throw new Error('Projection path is unsafe.');
  }
  const path = joinWorkspacePath(request.workspaceRoot, item.destinationPath);

  switch (item.surface) {
    case 'sequence':
      assertProductRoute(path, 'sequence');
      await validateSequence(path, fs);
      return;
    case 'notebook':
      assertProductRoute(path, 'page');
      await validateNotebook(path, fs);
      return;
    case 'protein':
      assertProductRoute(path, 'protein');
      await validateProtein(path, fs);
      return;
    case 'scientific_document':
      assertProductRoute(path, 'scientific-document');
      await validateScientificDocument(path, fs);
      return;
    case 'artifact':
      assertProductRoute(path, 'text');
      await validateArtifact(path, item, fs);
      return;
    case 'html':
      assertProductRoute(path, 'html');
      await validateHtml(path, fs);
      return;
    case 'text':
      assertProductRoute(path, 'text');
      await validateText(path, fs);
      return;
    case 'lims_registry':
      await validateStagedLimsRecord(request, item, path, fs);
      return;
  }
}

function validateNativeCatalogRecord(
  item: Extract<MigrationRenderValidationItem, { catalogRecord: object }>
): void {
  const catalogRecord = item.catalogRecord;
  const fields: LimsFieldDefinition[] = (catalogRecord.schemaSnapshot?.fields ?? []).map((field) => {
    if (!isLimsFieldType(field.type)) {
      throw new Error(`Unsupported catalog field type: ${field.type}`);
    }
    return {
      ...field,
      type: field.type,
      ...(field.enumOptions ? { enumOptions: [...field.enumOptions] } : {}),
    };
  });
  const errors = classifyLimsEntityFieldIssues(
    catalogRecord.kind,
    catalogRecord.fields,
    fields
  ).malformed;
  if (errors.length) {
    throw new Error(`Native catalog fields are invalid: ${errors.join('; ')}`);
  }
  const entity: LimsEntity = {
    id: item.destinationObjectId,
    ...catalogRecord,
    schemaId: null,
    schemaRevisionId: '',
    registryId: null,
    registrationStatus: 'unresolved',
    domainStatus: null,
    workspaceId: null,
    actor: null,
    eventSeq: null,
    tombstone: false,
    createdAt: 0,
    updatedAt: 0,
    archivedAt: null,
  };
  const target = registryRepresentationForEntity(entity).openTarget;
  if (target.kind !== 'record_detail' || target.entityId !== item.destinationObjectId) {
    throw new Error('The native catalog target does not open in the record-detail surface.');
  }
}

async function validateProtein(path: string, fs: MainRenderValidationFs): Promise<void> {
  const sequence = parseFastaAminoAcidSequence(await fs.readTextFile(path));
  if (!sequence) {
    throw new Error('The protein viewer parser returned an empty amino-acid sequence.');
  }
}

async function validateSequence(path: string, fs: MainRenderValidationFs): Promise<void> {
  const lower = path.toLowerCase();
  const parsed =
    lower.endsWith('.dna') || lower.endsWith('.ab1') || lower.endsWith('.abi')
      ? parseBinarySequenceFileAsAnnotated(await fs.readFile(path), path)
      : parseTextSequenceFileAsAnnotated(await fs.readTextFile(path), path);
  if (parsed.sequence.length <= 0 || parsed.sequence.sequence.length !== parsed.sequence.length) {
    throw new Error('The sequence editor parser returned empty or inconsistent sequence content.');
  }
}

async function validateNotebook(path: string, fs: MainRenderValidationFs): Promise<void> {
  const raw = await fs.readTextFile(path);
  const artifact = parseNotebookPackageDocument(raw);
  if (artifact.kind !== 'notebook' || artifact.schema !== 'waypoint.notebook.v1') {
    throw new Error('The page route did not resolve a native notebook artifact.');
  }
  let content = artifact.content;
  const metadata = jsonRecord(raw, 'Notebook metadata is invalid.');
  if (metadata.formatVersion === 2) {
    const packageRoot = notebookPackageRootForMetaPath(path);
    if (!packageRoot) throw new Error('Native notebook metadata is outside a package.');
    const canonical = await readCanonicalNotebookPackage(
      {
        exists: (targetPath) => fs.exists(targetPath),
        readTextFile: (targetPath) => fs.readTextFile(targetPath),
      },
      packageRoot,
      raw
    );
    content = canonical.parsed.content;
  }
  const documentNode = notebookDocumentModelSchema().nodeFromJSON(content);
  documentNode.check();
  if (documentNode.type.name !== 'doc') {
    throw new Error('The page editor did not produce a document root.');
  }
}

async function validateScientificDocument(
  path: string,
  fs: MainRenderValidationFs
): Promise<void> {
  const document = parseScientificDocument(path, await fs.readTextFile(path));
  if (!document.title.trim()) {
    throw new Error('The scientific document editor parsed an empty title.');
  }
}

async function validateArtifact(
  path: string,
  item: MigrationRenderValidationItem,
  fs: MainRenderValidationFs
): Promise<void> {
  const text = await fs.readTextFile(path);
  if (!text.trim()) throw new Error('The artifact text surface parsed empty content.');
  if (
    (item.projection !== 'artifact' && item.projection !== 'fallback') ||
    !text.includes('Native conversion exception')
  ) {
    throw new Error('Artifact fallback is missing its Native conversion exception badge.');
  }
}

async function validateHtml(path: string, fs: MainRenderValidationFs): Promise<void> {
  const html = await fs.readTextFile(path);
  if (!html.trim()) throw new Error('The HTML viewer parsed empty content.');
  const document = parseLinkedomHtmlDocument(html);
  if (!document || document.childNodes.length === 0) {
    throw new Error('The HTML viewer failed to parse document content.');
  }
}

async function validateText(path: string, fs: MainRenderValidationFs): Promise<void> {
  if (!(await fs.readTextFile(path)).trim()) {
    throw new Error('The text editor parsed empty content.');
  }
}

async function validateStagedLimsRecord(
  request: MigrationRenderValidationRequest,
  item: MigrationRenderValidationItem,
  path: string,
  fs: MainRenderValidationFs
): Promise<void> {
  const document = jsonRecord(await fs.readTextFile(path), 'Registry projection is not JSON.');
  if (
    document.kind !== 'waypoint.benchling-registry-projection' ||
    document.converterId !== 'benchling-registry-v1' ||
    (document.version !== 1 && document.version !== 2)
  ) {
    throw new Error('The staged LIMS registry projection has an unsupported contract.');
  }
  if (document.version === 2 && document.destinationWorkspaceId !== request.workspaceId) {
    throw new Error('The staged LIMS record belongs to another destination project.');
  }
  if (!Array.isArray(document.records) || !Array.isArray(document.schemas)) {
    throw new Error('The staged LIMS projection is missing records or schemas.');
  }
  const matches = document.records
    .map((value) => record(value, 'Staged LIMS record must be an object.'))
    .filter(
      (entry) =>
        entry.sourceObjectId === item.sourceObjectId &&
        entry.destinationEntityId === item.destinationObjectId
    );
  if (matches.length !== 1) {
    throw new Error(
      `The staged LIMS projection contains ${matches.length} matching records; exactly one is required.`
    );
  }
  const projectedRecord = matches[0];
  const schemaMatches = document.schemas
    .map((value) => record(value, 'Staged LIMS schema must be an object.'))
    .filter((schema) => schema.sourceRevisionId === projectedRecord.sourceSchemaRevisionId);
  if (schemaMatches.length !== 1) {
    throw new Error('The staged LIMS record does not resolve to exactly one schema revision.');
  }
  const schemaMaterialization = record(
    schemaMatches[0].materialization,
    'Staged LIMS schema is missing materialization.'
  );
  const defineSchema = record(
    schemaMaterialization.defineSchema,
    'Staged LIMS schema is missing its native definition.'
  );
  if (!Array.isArray(defineSchema.fields)) {
    throw new Error('Staged LIMS schema fields must be an array.');
  }
  const materialization = record(
    projectedRecord.materialization,
    'Staged LIMS record is missing materialization.'
  );
  const registerEntity = record(
    materialization.registerEntity,
    'Staged LIMS record is missing its native registration input.'
  ) as unknown as LimsRegisterEntityInput;
  if (
    typeof registerEntity.kind !== 'string' ||
    typeof registerEntity.name !== 'string' ||
    !registerEntity.name.trim() ||
    !registerEntity.fields ||
    typeof registerEntity.fields !== 'object' ||
    Array.isArray(registerEntity.fields)
  ) {
    throw new Error('Staged LIMS native registration input is incomplete.');
  }
  const fieldErrors = validateLimsEntityFields(
    registerEntity.kind,
    registerEntity.fields,
    defineSchema.fields as LimsFieldDefinition[]
  );
  if (fieldErrors.length > 0) {
    throw new Error(`Staged LIMS fields are invalid: ${fieldErrors.join('; ')}`);
  }

  const entity: LimsEntity = {
    id: item.destinationObjectId,
    kind: registerEntity.kind,
    schemaId:
      typeof defineSchema.id === 'string'
        ? defineSchema.id
        : typeof schemaMatches[0].destinationSchemaId === 'string'
          ? schemaMatches[0].destinationSchemaId
          : null,
    schemaRevisionId:
      typeof registerEntity.schemaRevisionId === 'string'
        ? registerEntity.schemaRevisionId
        : String(schemaMatches[0].destinationSchemaRevisionId ?? ''),
    name: registerEntity.name,
    registryId:
      typeof projectedRecord.desiredRegistryId === 'string'
        ? projectedRecord.desiredRegistryId
        : null,
    fields: registerEntity.fields,
    registrationStatus: registerEntity.registrationStatus ?? 'registered',
    domainStatus: registerEntity.domainStatus ?? null,
    workspaceId: null,
    actor: null,
    eventSeq: null,
    tombstone: false,
    createdAt: 0,
    updatedAt: 0,
    archivedAt: null,
  };
  const target = registryRepresentationForEntity(entity).openTarget;
  if (target.kind === 'missing_entity' || target.entityId !== item.destinationObjectId) {
    throw new Error('The LIMS open-target resolver rejected the staged native record.');
  }
}

type ProductRouteTabType =
  | 'table'
  | 'structure'
  | 'page'
  | 'design'
  | 'primer'
  | 'scientific-document'
  | 'protein'
  | 'sequence'
  | 'image'
  | 'pdf'
  | 'html'
  | 'text';

const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'webp',
  'bmp',
  'ico',
  'tiff',
  'tif',
]);
const HTML_EXTENSIONS = new Set(['html', 'htm']);
const PDF_EXTENSIONS = new Set(['pdf']);

function productTabTypeForPath(path: string): ProductRouteTabType {
  if (isForgePackageMetaPath(path, 'table.json')) return 'table';
  const normalized = path.replace(/\\/g, '/');
  const filename = normalized.split('/').pop() ?? normalized;
  const lowerFilename = filename.toLowerCase();
  const lastDot = lowerFilename.lastIndexOf('.');
  const ext =
    lastDot > 0 && lastDot < lowerFilename.length - 1 ? lowerFilename.slice(lastDot + 1) : null;

  if (lowerFilename.endsWith(MOLECULAR_DOCUMENT_FILE_SUFFIX)) return 'structure';
  if (lowerFilename.endsWith('.wpnote.json')) return 'page';
  if (lowerFilename.endsWith('.wpdesign.json')) return 'design';
  if (lowerFilename.endsWith('.primer.json')) return 'primer';
  if (
    lowerFilename.endsWith('.dnaforge-protocol.json') ||
    lowerFilename.endsWith('.dnaforge-protocol-run.json')
  ) {
    return 'scientific-document';
  }
  if (scientificPackageKindForMetaPath(path)) return 'scientific-document';
  if (lowerFilename.endsWith('.faa')) return 'protein';
  if (lowerFilename === 'notebook.json' && normalized.includes('/.forge/')) return 'page';
  if (getStructureFileFormat(path) !== null) return 'structure';
  if (isSupportedSequencePath(path)) return 'sequence';
  if (ext && IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (ext && PDF_EXTENSIONS.has(ext)) return 'pdf';
  if (ext && HTML_EXTENSIONS.has(ext)) return 'html';
  if (ext && TABULAR_DATA_EXTENSIONS.has(ext)) return 'table';
  return 'text';
}

function assertProductRoute(path: string, expected: ProductRouteTabType): void {
  const actual = productTabTypeForPath(path);
  if (actual !== expected) {
    throw new Error(`Product routing selected ${actual}, not ${expected}.`);
  }
}

function joinWorkspacePath(workspaceRoot: string, destinationPath: string): string {
  const separator = workspaceRoot.includes('\\') && !workspaceRoot.includes('/') ? '\\' : '/';
  const root = workspaceRoot.replace(/[/\\]+$/, '');
  return `${root}${separator}${destinationPath.replace(/\//g, separator)}`;
}

function jsonRecord(text: string, message: string): Record<string, unknown> {
  try {
    return record(JSON.parse(text), message);
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message);
    throw error;
  }
}

function record(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}
