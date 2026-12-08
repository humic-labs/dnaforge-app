import {
  assertProductRoute,
  migrationRenderDestinationPath,
  validateMigrationRenderItems,
} from '../../shared/benchling-migration-render-checks';
import {
  parseMigrationJsonRecord,
  validateStagedLimsRecord,
} from '../../shared/benchling-migration-registry-validation';
import { access, readFile } from 'node:fs/promises';
import {
  notebookPackageRootForMetaPath,
  parseNotebookPackageDocument,
} from '../../db/notebook-package';
import { readCanonicalNotebookPackage } from '../../db/notebook-package-migration';
import { parseScientificDocument } from '../../features/scientific-document/model';
import { parseFastaAminoAcidSequence } from '../../shared/amino-acid-sequence';
import {
  type MigrationRenderValidationItem,
  type MigrationRenderValidationRequest,
  type MigrationRenderValidationResponse,
} from '../../shared/benchling-migration-render-validation';
import {
  classifyLimsEntityFieldIssues,
  isLimsFieldType,
  type LimsEntity,
  type LimsFieldDefinition,
} from '@waypoint/scientific-artifacts/shared/lims';
import { notebookDocumentModelSchema } from '../../shared/notebook-model/document';
import {
  parseBinarySequenceFileAsAnnotated,
  parseTextSequenceFileAsAnnotated,
} from '../../shared/parse-sequence-file';
import { registryRepresentationForEntity } from '../../shared/registry-entity-opening';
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

export function validateMigrationRenderRequestInMain(
  input: MigrationRenderValidationRequest,
  deps: MainRenderValidationDeps = {}
): Promise<MigrationRenderValidationResponse> {
  return validateMigrationRenderItems(input, (request) => {
    const fs = deps.fs ?? nodeRenderValidationFs;
    return (item) => validateOne(request, item, fs);
  });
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
  const path = migrationRenderDestinationPath(request.workspaceRoot, item.destinationPath);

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
      validateStagedLimsRecord(request, item, await fs.readTextFile(path));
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
  const metadata = parseMigrationJsonRecord(raw, 'Notebook metadata is invalid.');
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
