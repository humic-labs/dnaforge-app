import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ELECTRON_APPLICATION_ROOT } from './electron-application-paths';

const requireApplication = createRequire(
  join(ELECTRON_APPLICATION_ROOT, 'apps/desktop/package.json')
);
const declaredVersion: unknown = requireApplication(
  './src/main/schema-version.ts'
).CURRENT_SCHEMA_VERSION;
if (
  typeof declaredVersion !== 'number' ||
  !Number.isSafeInteger(declaredVersion) ||
  declaredVersion < 1
) {
  throw new Error('The selected application does not declare a valid database schema version.');
}
export const CURRENT_SCHEMA_VERSION = declaredVersion;
