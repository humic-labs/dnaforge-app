import { validateMigrationRenderItems } from '../../shared/benchling-migration-render-checks';
import { parseMigrationJsonRecord } from '../../shared/benchling-migration-registry-validation';
import { getSchema } from '@tiptap/core';
import { parseWorkspaceArtifact } from '../../db/workspace-artifacts';
import { notebookPackageRootForMetaPath } from '../../db/notebook-package';
import { readCanonicalNotebookPackage } from '../../db/notebook-package-migration';
import { parseScientificDocument } from '../scientific-document/model';
import { getBaseExtensions, MentionExtension, EmbedNode } from '../page/editor/extensions/index';
import { platform, type PlatformBridge } from '../../platform';
import {
  BENCHLING_MIGRATION_RENDER_VALIDATION_VERSION,
  parseMigrationRenderValidationRequest,
  type MigrationRenderSurface,
  type MigrationRenderValidationRequest,
  type MigrationRenderValidationResponse,
} from '../../shared/benchling-migration-render-validation';

type RendererValidationDeps = {
  fs: Pick<PlatformBridge['fs'], 'readFile' | 'readTextFile'>;
  renderSandboxedHtml?: (html: string) => Promise<void>;
};

let notebookSchema: ReturnType<typeof getSchema> | null = null;

export function installMigrationRenderValidationProbe(): () => void {
  const bridge = platform().benchlingMigration;
  const activeRequests = new Set<string>();
  return bridge.onRenderValidationRequest((payload) => {
    let request: MigrationRenderValidationRequest;
    try {
      request = parseMigrationRenderValidationRequest(payload);
    } catch {
      return;
    }
    if (activeRequests.has(request.requestId)) return;
    activeRequests.add(request.requestId);
    void (async () => {
      let response: MigrationRenderValidationResponse;
      try {
        response = await validateMigrationRenderRequest(request, { fs: platform().fs });
      } catch (error) {
        response = failedResponse(request, error);
      }
      await bridge.respondRenderValidation(request.requestId, response);
    })()
      .catch((error: unknown) => {
        console.error('[BenchlingMigration] renderer validation response failed', error);
      })
      .finally(() => activeRequests.delete(request.requestId));
  });
}

export function validateMigrationRenderRequest(
  input: MigrationRenderValidationRequest,
  deps: RendererValidationDeps
): Promise<MigrationRenderValidationResponse> {
  return validateMigrationRenderItems(input, () => ({
    get fs() {
      return deps.fs;
    },
    validateNotebook: (path) => validateNotebook(path, deps),
    validateScientificDocument: (path) => validateScientificDocument(path, deps),
    validateHtml: (path) => validateHtml(path, deps),
  }));
}

async function validateNotebook(path: string, deps: RendererValidationDeps): Promise<void> {
  const raw = await deps.fs.readTextFile(path);
  const artifact = parseWorkspaceArtifact(raw);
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
        exists: async () => true,
        readTextFile: (path) => deps.fs.readTextFile(path),
      },
      packageRoot,
      raw
    );
    content = canonical.parsed.content;
  }
  notebookSchema ??= getSchema([...getBaseExtensions(), MentionExtension, EmbedNode] as never);
  const schema = notebookSchema;
  const documentNode = schema.nodeFromJSON(content);
  if (documentNode.type.name !== 'doc') {
    throw new Error('The page editor did not produce a document root.');
  }
}

async function validateScientificDocument(
  path: string,
  deps: RendererValidationDeps
): Promise<void> {
  const document = parseScientificDocument(path, await deps.fs.readTextFile(path));
  if (!document.title.trim()) {
    throw new Error('The scientific document editor parsed an empty title.');
  }
}

async function validateHtml(path: string, deps: RendererValidationDeps): Promise<void> {
  const html = await deps.fs.readTextFile(path);
  if (!html.trim()) throw new Error('The HTML viewer parsed empty content.');
  await (deps.renderSandboxedHtml ?? renderSandboxedHtml)(html);
}

async function renderSandboxedHtml(html: string): Promise<void> {
  if (!globalThis.document?.body) throw new Error('The HTML renderer is unavailable.');
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', '');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.width = '1px';
  iframe.style.height = '1px';
  iframe.style.left = '-10000px';
  iframe.srcdoc = html;
  try {
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const timer = globalThis.setTimeout(
        () => rejectPromise(new Error('The sandboxed HTML viewer timed out.')),
        2_000
      );
      iframe.addEventListener(
        'load',
        () => {
          globalThis.clearTimeout(timer);
          resolvePromise();
        },
        { once: true }
      );
      iframe.addEventListener(
        'error',
        () => {
          globalThis.clearTimeout(timer);
          rejectPromise(new Error('The sandboxed HTML viewer failed to load.'));
        },
        { once: true }
      );
      document.body.append(iframe);
    });
  } finally {
    iframe.remove();
  }
}

function failedResponse(
  request: MigrationRenderValidationRequest,
  error: unknown
): MigrationRenderValidationResponse {
  const message = error instanceof Error ? error.message : 'Renderer validation failed.';
  return {
    version: BENCHLING_MIGRATION_RENDER_VALIDATION_VERSION,
    requestId: request.requestId,
    runId: request.runId,
    checks: request.items.map((item) => ({
      sourceObjectId: item.sourceObjectId,
      surface: item.surface,
      passed: false,
      message,
    })),
  };
}

const _allRenderSurfaces: Record<MigrationRenderSurface, true> = {
  sequence: true,
  notebook: true,
  protein: true,
  scientific_document: true,
  artifact: true,
  html: true,
  text: true,
  lims_registry: true,
};
void _allRenderSurfaces;
