import { app } from 'electron';
import {
  getAdmittedProjectRoots,
  getDialogGrantedPaths,
  getDialogWritablePaths,
} from '../admitted-project-roots';
import { lstat, realpath } from 'fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'path';
import {
  isPathInsideAnyBoundary,
  isPathInsideBoundary,
} from '@waypoint/scientific-artifacts/shared/path-boundary';
import type { AdmittedReadPathAdmission } from '../../shared/admitted-file-read';
import { QUICK_LOOK_PACKAGE_STORE_DIRECTORY } from '../../shared/file-associations';
import { resolveReferenceAssetCacheRoot } from '../reference-assets/reference-asset-cache-root';
import { assertReferenceAssetRuntimeWriteAllowed } from '../reference-assets/reference-asset-runtime-boundary';
import {
  acquireQuickLookRendererMutationLease,
  isQuickLookPromotionMutationBlocked,
} from '../workspace-git';
import { getProtectedCredentialRoots } from './keyring';

const PROTECTED_USER_DATA_ENTRIES = new Set<string>([
  'credentials',
  'cookies',
  'cookies-journal',
  'network',
  'local storage',
  'session storage',
  'indexeddb',
  'partitions',
  'preferences',
  'local state',
  'sharedstorage',
  'webstorage',
  'trust tokens',
  'transportsecurity',
  'dips',
  'dips-wal',
  'dips-shm',
  'singletonlock',
  'singletoncookie',
  'singletonsocket',
  'service worker',
  'blob_storage',
  'databases',
  'file system',
  'dawncache',
  'gpucache',
  'code cache',
  'cache',
  'preview-ownership.json',
  'telemetry-consent.json',
]);

const PROTECTED_USER_DATA_DB_PATTERN =
  /^(?:(?:dnaforge|waypoint)\.db(?:[.-].*)?|.*\.(?:db|db-wal|db-shm|db-journal|sqlite|sqlite3|sqlite-wal|sqlite-shm))$/i;

const PROTECTED_HOME_RELATIVE_PATHS = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.gpg',
  '.kube',
  '.docker',
  '.azure',
  '.gcloud',
  '.config/gcloud',
  '.config/gh',
  '.config/op',
  '.config/1Password',
  '.password-store',
  '.pki',
  '.claude',
  '.codex',
  '.grok',
  '.cargo',
  '.npm',
  '.local/share/keyrings',
  '.mozilla',
  'Library/Keychains',
  'Library/Cookies',
  'Library/Safari',
  'Library/Mail',
  'Library/Messages',
  'Library/Group Containers',
  'Library/Application Support/Google/Chrome',
  'Library/Application Support/Firefox',
  'Library/Application Support/BraveSoftware',
  'Library/Application Support/Microsoft Edge',
  'Library/Application Support/1Password',
  'AppData/Local/Google/Chrome',
  'AppData/Local/Microsoft/Credentials',
  'AppData/Roaming/Microsoft/Protect',
  'AppData/Roaming/Microsoft/Credentials',
  '.zshrc',
  '.zshenv',
  '.zprofile',
  '.zlogin',
  '.zlogout',
  '.bashrc',
  '.bash_profile',
  '.bash_login',
  '.bash_logout',
  '.profile',
  '.cshrc',
  '.tcshrc',
  '.kshrc',
  '.shinit',
  '.gitconfig',
  '.git-credentials',
  '.netrc',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  '.pypirc',
  '.vault-token',
  '.env',
  '.curlrc',
  '.wgetrc',
  '.bash_history',
  '.zsh_history',
  '.python_history',
  '.node_repl_history',
  '.lesshst',
  '.psql_history',
  '.mysql_history',
  '.viminfo',
].map((entry) => entry.toLowerCase());

let allowedRoots: string[] | null = null;
let canonicalAllowedRoots: Promise<readonly string[]> | null = null;

function getDefaultAllowedRoots(): string[] {
  if (!allowedRoots) {
    allowedRoots = [app.getPath('userData'), app.getPath('home')];
  }
  return allowedRoots;
}

export function getAllowedRoots(): string[] {
  return [
    ...getDefaultAllowedRoots(),
    ...getAdmittedProjectRoots(),
    ...getDialogGrantedPaths(),
    ...getDialogWritablePaths(),
  ];
}

export interface SafePathOptions {
  requireAbsolute?: boolean;
  errorPrefix?: string;
}

export async function resolveCanonicalPath(filePath: string): Promise<string> {
  let ancestor = resolve(filePath);
  const missingSegments: string[] = [];

  for (;;) {
    try {
      const canonicalAncestor = await realpath(ancestor);
      return resolve(canonicalAncestor, ...missingSegments);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;

      try {
        await lstat(ancestor);
      } catch (lstatError) {
        if ((lstatError as NodeJS.ErrnoException).code === 'ENOENT') {
          const parent = dirname(ancestor);
          if (parent === ancestor) throw error;
          missingSegments.unshift(basename(ancestor));
          ancestor = parent;
          continue;
        }
        throw lstatError;
      }
      return resolve(await realpath(ancestor), ...missingSegments);
    }
  }
}

async function getCanonicalAllowedRoots(): Promise<readonly string[]> {
  canonicalAllowedRoots ??= Promise.all(
    getDefaultAllowedRoots().map((root) => resolveCanonicalPath(root))
  );
  return [
    ...(await canonicalAllowedRoots),
    ...getAdmittedProjectRoots(),
    ...getDialogGrantedPaths(),
    ...getDialogWritablePaths(),
  ];
}

async function assertNotProtectedPath(candidatePath: string): Promise<void> {
  const [canonicalUserData, canonicalHome, ...canonicalCredentialRoots] = await Promise.all([
    resolveCanonicalPath(app.getPath('userData')),
    resolveCanonicalPath(app.getPath('home')),
    ...getProtectedCredentialRoots().map((root) => resolveCanonicalPath(root)),
  ]);

  if (isPathInsideAnyBoundary(candidatePath, canonicalCredentialRoots)) {
    throw new Error(`Path access denied: ${candidatePath}`);
  }

  if (
    isPathInsideBoundary(candidatePath, canonicalUserData) &&
    candidatePath !== canonicalUserData
  ) {
    const rel = relative(canonicalUserData, candidatePath).replace(/\\/g, '/');
    const firstSegment = rel.split('/')[0] ?? '';
    const firstLower = firstSegment.toLowerCase();
    if (
      PROTECTED_USER_DATA_ENTRIES.has(firstLower) ||
      PROTECTED_USER_DATA_DB_PATTERN.test(firstSegment)
    ) {
      throw new Error(`Path access denied: ${candidatePath}`);
    }
  }

  if (isPathInsideBoundary(candidatePath, canonicalHome) && candidatePath !== canonicalHome) {
    const relLower = relative(canonicalHome, candidatePath).replace(/\\/g, '/').toLowerCase();
    for (const protectedEntry of PROTECTED_HOME_RELATIVE_PATHS) {
      if (relLower === protectedEntry || relLower.startsWith(`${protectedEntry}/`)) {
        throw new Error(`Path access denied: ${candidatePath}`);
      }
    }
  }
}

export async function assertSafePath(
  filePath: string,
  options: SafePathOptions = {}
): Promise<string> {
  if (options.requireAbsolute && !isAbsolute(filePath)) {
    const prefix = options.errorPrefix ? `[${options.errorPrefix}] ` : '';
    throw new Error(`${prefix}Path must be absolute: ${filePath}`);
  }

  const [candidatePath, roots] = await Promise.all([
    resolveCanonicalPath(filePath),
    getCanonicalAllowedRoots(),
  ]);
  assertInsideAllowedRoots(candidatePath, roots);
  await assertNotProtectedPath(candidatePath);
  return candidatePath;
}

function stringPaths(values: readonly string[]): string[] {
  return values.filter((value) => typeof value === 'string' && value.length > 0);
}

export async function assertAdmittedReadPath(
  filePath: string,
  admission: AdmittedReadPathAdmission
): Promise<string> {
  const candidatePath = await assertSafePath(filePath);
  const projectRoots = stringPaths(admission.projectRoots);
  const grantedFiles = stringPaths(admission.grantedFiles);
  const canonicalRoots = await Promise.all(projectRoots.map((root) => resolveCanonicalPath(root)));
  if (isPathInsideAnyBoundary(candidatePath, canonicalRoots)) return candidatePath;
  for (const grant of grantedFiles) {
    const canonicalGrant = await resolveCanonicalPath(grant);
    if (candidatePath === canonicalGrant) return candidatePath;
  }
  throw new Error(
    `Path access denied: ${candidatePath} is outside the trusted project and is not an explicitly granted file.`
  );
}

export async function assertSafeWritablePath(
  filePath: string,
  options: SafePathOptions = {}
): Promise<string> {
  const candidatePath = await assertSafePath(filePath, options);
  const referenceAssetCacheRoot = await resolveCanonicalPath(
    resolveReferenceAssetCacheRoot({
      appDataRoot: app.getPath('appData'),
      env: process.env,
    })
  );
  assertReferenceAssetRuntimeWriteAllowed({
    referenceAssetCacheRoot,
    candidatePath,
  });
  for (const store of ['retained-file-blobs', 'track-view-reference-files']) {
    const retainedRoot = await resolveCanonicalPath(join(app.getPath('userData'), store));
    if (
      isPathInsideAnyBoundary(candidatePath, [retainedRoot]) ||
      isPathInsideAnyBoundary(retainedRoot, [candidatePath])
    )
      throw new Error('The saved entity source store is read-only.');
  }
  const quickLookStoreRoot = await resolveCanonicalPath(
    join(app.getPath('userData'), QUICK_LOOK_PACKAGE_STORE_DIRECTORY)
  );
  if (
    isPathInsideAnyBoundary(candidatePath, [quickLookStoreRoot]) ||
    isPathInsideAnyBoundary(quickLookStoreRoot, [candidatePath])
  ) {
    throw new Error(
      `Renderer mutation of the main-owned Quick Look store is denied: ${candidatePath}`
    );
  }
  if (isQuickLookPromotionMutationBlocked(candidatePath)) {
    throw new Error(
      `Renderer mutation of an active Quick Look promotion is denied: ${candidatePath}`
    );
  }
  const [canonicalHome, ...canonicalCredentialRoots] = await Promise.all([
    resolveCanonicalPath(app.getPath('home')),
    ...getProtectedCredentialRoots().map((root) => resolveCanonicalPath(root)),
  ]);
  if (
    candidatePath === canonicalHome ||
    canonicalCredentialRoots.some((root) => isPathInsideBoundary(root, candidatePath))
  ) {
    throw new Error(`Path access denied: ${candidatePath}`);
  }
  return candidatePath;
}

export interface SafeWritablePathRequest {
  readonly path: string;
  readonly options?: SafePathOptions;
}

export async function withSafeWritablePaths<T>(
  requests: readonly SafeWritablePathRequest[],
  operation: (paths: readonly string[]) => Promise<T>
): Promise<T> {
  const paths = await Promise.all(
    requests.map((request) => assertSafeWritablePath(request.path, request.options))
  );
  const release = acquireQuickLookRendererMutationLease(paths);
  try {
    return await operation(paths);
  } finally {
    release();
  }
}

export async function withSafeWritablePath<T>(
  filePath: string,
  operation: (path: string) => Promise<T>,
  options: SafePathOptions = {}
): Promise<T> {
  return withSafeWritablePaths([{ path: filePath, options }], ([path]) => operation(path));
}

function assertInsideAllowedRoots(candidatePath: string, roots: readonly string[]): void {
  if (!isPathInsideAnyBoundary(candidatePath, roots)) {
    throw new Error(`Path access denied: ${candidatePath}`);
  }
}
