import { parseFastaAminoAcidSequence } from './amino-acid-sequence';
import {
  parseBinarySequenceFileAsAnnotated,
  parseTextSequenceFileAsAnnotated,
} from './parse-sequence-file';
import {
  validateNativeCatalogRecord,
  validateStagedLimsRecord,
} from './benchling-migration-registry-validation';
import { getTabTypeForFile } from './file-tab-type';
import {
  BENCHLING_MIGRATION_RENDER_VALIDATION_VERSION,
  isSafeMigrationDestinationPath,
  parseMigrationRenderValidationRequest,
  type MigrationRenderValidationItem,
  type MigrationRenderValidationRequest,
  type MigrationRenderValidationResponse,
} from './benchling-migration-render-validation';

const RENDER_VALIDATION_CONCURRENCY = 16;

interface MigrationRenderRuntime {
  fs: {
    readFile(path: string): Promise<Uint8Array | ArrayBuffer>;
    readTextFile(path: string): Promise<string>;
  };
  validateNotebook(path: string): Promise<void>;
  validateScientificDocument(path: string): Promise<void>;
  validateHtml(path: string): Promise<void>;
}

export async function validateMigrationRenderItems(
  input: MigrationRenderValidationRequest,
  createRuntime: () => MigrationRenderRuntime
): Promise<MigrationRenderValidationResponse> {
  const request = parseMigrationRenderValidationRequest(input);
  const runtime = createRuntime();
  const checks: MigrationRenderValidationResponse['checks'] = new Array(request.items.length);
  let nextIndex = 0;
  const validateNext = async (): Promise<void> => {
    while (nextIndex < request.items.length) {
      const index = nextIndex++;
      const item = request.items[index];
      try {
        await validateOne(request, item, runtime);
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
  runtime: MigrationRenderRuntime
): Promise<void> {
  if (item.catalogRecord) {
    validateNativeCatalogRecord(item);
    return;
  }
  const path = migrationRenderDestinationPath(request.workspaceRoot, item.destinationPath);

  switch (item.surface) {
    case 'sequence':
      assertProductRoute(path, 'sequence');
      await validateSequence(path, runtime);
      return;
    case 'notebook':
      assertProductRoute(path, 'page');
      await runtime.validateNotebook(path);
      return;
    case 'protein':
      assertProductRoute(path, 'protein');
      await validateProtein(path, runtime);
      return;
    case 'scientific_document':
      assertProductRoute(path, 'scientific-document');
      await runtime.validateScientificDocument(path);
      return;
    case 'artifact':
      assertProductRoute(path, 'text');
      await validateArtifact(path, item, runtime);
      return;
    case 'html':
      assertProductRoute(path, 'html');
      await runtime.validateHtml(path);
      return;
    case 'text':
      assertProductRoute(path, 'text');
      await validateText(path, runtime);
      return;
    case 'lims_registry':
      validateStagedLimsRecord(request, item, await runtime.fs.readTextFile(path));
      return;
  }
}

async function validateProtein(path: string, runtime: MigrationRenderRuntime): Promise<void> {
  const sequence = parseFastaAminoAcidSequence(await runtime.fs.readTextFile(path));
  if (!sequence) {
    throw new Error('The protein viewer parser returned an empty amino-acid sequence.');
  }
}

async function validateSequence(path: string, runtime: MigrationRenderRuntime): Promise<void> {
  const lower = path.toLowerCase();
  const parsed =
    lower.endsWith('.dna') || lower.endsWith('.ab1') || lower.endsWith('.abi')
      ? parseBinarySequenceFileAsAnnotated(await runtime.fs.readFile(path), path)
      : parseTextSequenceFileAsAnnotated(await runtime.fs.readTextFile(path), path);
  if (parsed.sequence.length <= 0 || parsed.sequence.sequence.length !== parsed.sequence.length) {
    throw new Error('The sequence editor parser returned empty or inconsistent sequence content.');
  }
}

async function validateArtifact(
  path: string,
  item: MigrationRenderValidationItem,
  runtime: MigrationRenderRuntime
): Promise<void> {
  const text = await runtime.fs.readTextFile(path);
  if (!text.trim()) throw new Error('The artifact text surface parsed empty content.');
  if (
    (item.projection !== 'artifact' && item.projection !== 'fallback') ||
    !text.includes('Native conversion exception')
  ) {
    throw new Error('Artifact fallback is missing its Native conversion exception badge.');
  }
}

async function validateText(path: string, runtime: MigrationRenderRuntime): Promise<void> {
  if (!(await runtime.fs.readTextFile(path)).trim()) {
    throw new Error('The text editor parsed empty content.');
  }
}

function assertProductRoute(path: string, expected: ReturnType<typeof getTabTypeForFile>): void {
  const actual = getTabTypeForFile(path);
  if (actual !== expected) {
    throw new Error(`Product routing selected ${actual}, not ${expected}.`);
  }
}

function migrationRenderDestinationPath(workspaceRoot: string, destinationPath: string): string {
  if (!isSafeMigrationDestinationPath(destinationPath)) {
    throw new Error('Projection path is unsafe.');
  }
  const separator = workspaceRoot.includes('\\') && !workspaceRoot.includes('/') ? '\\' : '/';
  const root = workspaceRoot.replace(/[/\\]+$/, '');
  return `${root}${separator}${destinationPath.replace(/\//g, separator)}`;
}
