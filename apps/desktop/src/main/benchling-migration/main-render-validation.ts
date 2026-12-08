import { validateMigrationRenderItems } from '../../shared/benchling-migration-render-checks';
import { parseMigrationJsonRecord } from '../../shared/benchling-migration-registry-validation';
import { access, readFile } from 'node:fs/promises';
import {
  notebookPackageRootForMetaPath,
  parseNotebookPackageDocument,
} from '../../db/notebook-package';
import { readCanonicalNotebookPackage } from '../../db/notebook-package-migration';
import { parseScientificDocument } from '../../features/scientific-document/model';
import {
  type MigrationRenderValidationRequest,
  type MigrationRenderValidationResponse,
} from '../../shared/benchling-migration-render-validation';
import { notebookDocumentModelSchema } from '../../shared/notebook-model/document';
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
  return validateMigrationRenderItems(input, () => {
    const fs = deps.fs ?? nodeRenderValidationFs;
    return {
      fs,
      validateNotebook: (path) => validateNotebook(path, fs),
      validateScientificDocument: (path) => validateScientificDocument(path, fs),
      validateHtml: (path) => validateHtml(path, fs),
    };
  });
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

async function validateScientificDocument(path: string, fs: MainRenderValidationFs): Promise<void> {
  const document = parseScientificDocument(path, await fs.readTextFile(path));
  if (!document.title.trim()) {
    throw new Error('The scientific document editor parsed an empty title.');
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
