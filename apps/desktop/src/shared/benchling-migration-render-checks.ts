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

export async function validateMigrationRenderItems(
  input: MigrationRenderValidationRequest,
  createItemCheck: (
    request: MigrationRenderValidationRequest
  ) => (item: MigrationRenderValidationItem) => Promise<void>
): Promise<MigrationRenderValidationResponse> {
  const request = parseMigrationRenderValidationRequest(input);
  const check = createItemCheck(request);
  const checks: MigrationRenderValidationResponse['checks'] = new Array(request.items.length);
  let nextIndex = 0;
  const validateNext = async (): Promise<void> => {
    while (nextIndex < request.items.length) {
      const index = nextIndex++;
      const item = request.items[index];
      try {
        await check(item);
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

export function assertProductRoute(
  path: string,
  expected: ReturnType<typeof getTabTypeForFile>
): void {
  const actual = getTabTypeForFile(path);
  if (actual !== expected) {
    throw new Error(`Product routing selected ${actual}, not ${expected}.`);
  }
}

export function migrationRenderDestinationPath(
  workspaceRoot: string,
  destinationPath: string
): string {
  if (!isSafeMigrationDestinationPath(destinationPath)) {
    throw new Error('Projection path is unsafe.');
  }
  const separator = workspaceRoot.includes('\\') && !workspaceRoot.includes('/') ? '\\' : '/';
  const root = workspaceRoot.replace(/[/\\]+$/, '');
  return `${root}${separator}${destinationPath.replace(/\//g, separator)}`;
}
