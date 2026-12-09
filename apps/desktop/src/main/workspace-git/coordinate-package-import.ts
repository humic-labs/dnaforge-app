import { isRecoveredComputeResultDirectory } from '../../shared/compute-result-path';
import { randomUUID } from 'node:crypto';
import { readdir, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  buildDefaultMolecularDocument,
  coordinateFileStem,
  packagedCoordinateFormat,
} from '../../shared/default-molecular-view';
import { binaryCoordinateText } from '../../shared/binary-coordinates';
import {
  MOLECULAR_DOCUMENT_SUFFIX,
  serializeMolecularDocument,
} from '../../shared/molecular-document';
import { readMolecularDocumentContent } from '../../shared/molecular-document-reader';
import {
  migrateMolecularFile,
  collectMolecularMigrationGitContent,
  molecularMigrationPathProtected,
  pendingMolecularMigrationSources,
  type MolecularMigrationKind,
  type MolecularMigrationOptions,
  type MolecularMigrationResult,
} from './molecular-migration-journal';
import { hasDocumentPackageMarker } from './migration-paths';
import {
  flushMigrationRefusalMemory,
  forgetMigrationRefusal,
  lookupRememberedRefusal,
  readRefusalFileIdentity,
  rememberMigrationRefusal,
} from './migration-refusal-memory';

export type CoordinatePackageResult =
  | { converted: true; productPath: string }
  | { converted: false; skippedReason?: string };

export async function materializeCoordinatePackage(
  coordinatePath: string,
  options: MolecularMigrationOptions & {
    removeSource: (path: string) => Promise<unknown>;
    now?: () => number;
  }
): Promise<CoordinatePackageResult> {
  try {
    const result = await materializeCoordinatePackageWithJournal(coordinatePath, options);
    return result ? { converted: true, productPath: result.productPath } : { converted: false };
  } catch (error) {
    return {
      converted: false,
      skippedReason: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function materializeCoordinatePackageWithJournal(
  coordinatePath: string,
  options: MolecularMigrationOptions & {
    removeSource: (path: string) => Promise<unknown>;
    now?: () => number;
  }
): Promise<MolecularMigrationResult | null> {
  const fileName = basename(coordinatePath);
  const format = packagedCoordinateFormat(fileName);
  if (!format) return null;
  for (let directory = dirname(resolve(coordinatePath)); ; directory = dirname(directory)) {
    if (await hasDocumentPackageMarker(directory))
      throw new Error(`MOLECULAR_MIGRATION_PACKAGE_MEMBER: ${coordinatePath}`);
    if (dirname(directory) === directory) break;
  }
  const stem = coordinateFileStem(fileName);
  return migrateMolecularFile(
    coordinatePath,
    'coordinate',
    async (bytes) => {
      const content = serializeMolecularDocument(
        await buildDefaultMolecularDocument({
          name: stem,
          format,
          text:
            format === 'bcif'
              ? binaryCoordinateText(bytes)
              : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
          createdAt: (options.now ?? Date.now)(),
          documentId: randomUUID(),
          referenceId: randomUUID(),
        })
      );
      await readMolecularDocumentContent(content);
      return { content, productNames: molecularViewNames(stem) };
    },
    options
  );
}

const SKIPPED_ROOT_DIRECTORIES = new Set(['Structures', 'compute', 'node_modules']);
const MAX_TREE_ENTRIES = 50_000;
const MAX_TREE_DEPTH = 40;

function molecularViewNames(stem: string): string[] {
  return Array.from(
    { length: 1000 },
    (_, n) => `${n === 0 ? stem : `${stem} ${n + 1}`}${MOLECULAR_DOCUMENT_SUFFIX}`
  );
}

async function molecularMigrationCandidates(
  repoPath: string,
  kind: MolecularMigrationKind,
  options: MolecularMigrationOptions,
  result: MolecularTreeMigrationResult
): Promise<{ candidates: string[]; pendingSources: Set<string> }> {
  const candidates = new Set<string>();
  const pendingSources = new Set<string>();
  let visited = 0;
  const walk = async (directory: string, depth: number): Promise<void> => {
    const protectedDirectory = options.protectedPaths?.some((path) => {
      const member = relative(resolve(path), resolve(directory));
      return (
        member === '' || (!isAbsolute(member) && member !== '..' && !member.startsWith(`..${sep}`))
      );
    });
    if (depth > MAX_TREE_DEPTH || protectedDirectory || (await hasDocumentPackageMarker(directory)))
      return;
    try {
      for (const source of await pendingMolecularMigrationSources(directory, kind)) {
        candidates.add(source);
        pendingSources.add(source);
      }
      const completed = await collectMolecularMigrationGitContent(directory, kind, options);
      recordMutation(repoPath, result, completed.expectedContentSha256);
      result.skipped.push(...completed.skipped);
    } catch (error) {
      result.skipped.push({
        path: directory,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (++visited > MAX_TREE_ENTRIES) return;
      if (
        entry.name.startsWith('.') ||
        entry.name === 'node_modules' ||
        entry.name === 'test-fixtures' ||
        entry.name === '__pycache__'
      )
        continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (
          depth === 0 &&
          (SKIPPED_ROOT_DIRECTORIES.has(entry.name) ||
            isRecoveredComputeResultDirectory(entry.name))
        )
          continue;
        await walk(path, depth + 1);
      } else if (
        entry.isFile() &&
        !molecularMigrationPathProtected(path, options.protectedPaths) &&
        (kind === 'coordinate'
          ? packagedCoordinateFormat(entry.name)
          : extensionFreeMolecularViewPath(entry.name))
      ) {
        candidates.add(path);
      }
    }
  };
  await walk(repoPath, 0);
  return { candidates: [...candidates], pendingSources };
}

const TRANSIENT_MOLECULAR_REFUSAL_RE =
  /MOLECULAR_MIGRATION_(IDENTITY_OWNED|PROTECTED_PATH|SOURCE_CHANGED|FILE_CHANGED|DIRECTORY_CHANGED|RECEIPT_CHANGED|RESTORATION_CHANGED|ORIGINAL_CHANGED|COMPLETION_CHANGED|SOURCE_REAPPEARED|RETIREMENT_INCOMPLETE|PENDING_AMBIGUOUS)|DIRTY_|ELOCKED|EBUSY/u;

function isTransientMolecularRefusal(reason: string): boolean {
  return TRANSIENT_MOLECULAR_REFUSAL_RE.test(reason);
}

interface MolecularTreeMigrationResult {
  skipped: Array<{ path: string; reason: string; repeated?: true }>;
  mutatedGitFiles: string[];
  expectedContentSha256: Record<string, string | null>;
}

function recordMutation(
  repoPath: string,
  result: MolecularTreeMigrationResult,
  expectedContentSha256: Record<string, string | null>
): void {
  for (const [path, sha256] of Object.entries(expectedContentSha256)) {
    const member = relative(repoPath, path).split(sep).join('/');
    result.expectedContentSha256[member] = sha256;
  }
  result.mutatedGitFiles = Object.keys(result.expectedContentSha256);
}

export async function convertTreeToMolecularPackages(
  repoPath: string,
  options: MolecularMigrationOptions & {
    removeSource: (path: string) => Promise<unknown>;
    refusalStorePath?: string;
  }
): Promise<MolecularTreeMigrationResult & { converted: number }> {
  const result = {
    converted: 0,
    skipped: [],
    mutatedGitFiles: [],
    expectedContentSha256: {},
  } as MolecularTreeMigrationResult & { converted: number };
  const { candidates, pendingSources } = await molecularMigrationCandidates(
    repoPath,
    'coordinate',
    options,
    result
  );
  try {
    for (const path of candidates) {
      const identity = await readRefusalFileIdentity(path);
      const remembered = pendingSources.has(path)
        ? ({ status: 'changed' } as const)
        : await lookupRememberedRefusal('coordinate', path, identity, options.refusalStorePath);
      if (remembered.status === 'unchanged') {
        result.skipped.push({ path, reason: remembered.reason, repeated: true });
        continue;
      }
      try {
        const migration = await materializeCoordinatePackageWithJournal(path, options);
        if (migration) {
          await forgetMigrationRefusal('coordinate', path, options.refusalStorePath);
          result.converted += 1;
          recordMutation(repoPath, result, migration.expectedContentSha256);
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const hasPendingAttempt =
          pendingSources.has(path) ||
          (
            await pendingMolecularMigrationSources(dirname(path), 'coordinate').catch(
              (): string[] => []
            )
          ).includes(path);
        if (hasPendingAttempt || isTransientMolecularRefusal(reason)) {
          await forgetMigrationRefusal('coordinate', path, options.refusalStorePath);
          result.skipped.push({ path, reason });
        } else {
          const repeated = remembered.status === 'parent-changed' && remembered.reason === reason;
          result.skipped.push({ path, reason, ...(repeated ? { repeated: true } : {}) });
          await rememberMigrationRefusal(
            'coordinate',
            path,
            identity,
            reason,
            options.refusalStorePath
          );
        }
      }
    }
  } finally {
    await flushMigrationRefusalMemory(options.refusalStorePath);
  }
  return result;
}

const EXTENSION_NAMED_VIEW = /\.(pdb|ent|cif|mmcif|mcif|bcif)(\.dnaforge-molecular\.json)$/i;

export function extensionFreeMolecularViewPath(path: string): string | null {
  return EXTENSION_NAMED_VIEW.test(path) ? path.replace(EXTENSION_NAMED_VIEW, '$2') : null;
}

export async function renameExtensionNamedMolecularViews(
  repoPath: string,
  options: MolecularMigrationOptions & { refusalStorePath?: string } = {}
): Promise<MolecularTreeMigrationResult & { renamed: number }> {
  const result = {
    renamed: 0,
    skipped: [],
    mutatedGitFiles: [],
    expectedContentSha256: {},
  } as MolecularTreeMigrationResult & { renamed: number };
  const { candidates, pendingSources } = await molecularMigrationCandidates(
    repoPath,
    'extension-name',
    options,
    result
  );
  try {
    for (const path of candidates) {
      const identity = await readRefusalFileIdentity(path);
      const remembered = pendingSources.has(path)
        ? ({ status: 'changed' } as const)
        : await lookupRememberedRefusal('molecular-view', path, identity, options.refusalStorePath);
      if (remembered.status === 'unchanged') {
        result.skipped.push({ path, reason: remembered.reason, repeated: true });
        continue;
      }
      try {
        const migration = await migrateMolecularFile(
          path,
          'extension-name',
          async (bytes) => {
            const document = await readMolecularDocumentContent(
              bytes.toString('utf8'),
              bytes.byteLength
            );
            if (options.protectedEntityIds?.has(document.id))
              throw new Error('MOLECULAR_MIGRATION_IDENTITY_OWNED');
            const name = coordinateFileStem(document.name).trim() || document.name;
            const stem = basename(extensionFreeMolecularViewPath(path)!).slice(
              0,
              -MOLECULAR_DOCUMENT_SUFFIX.length
            );
            return {
              content: serializeMolecularDocument({ ...document, name }),
              productNames: molecularViewNames(stem),
            };
          },
          { ...options, removeSource: unlink }
        );
        await forgetMigrationRefusal('molecular-view', path, options.refusalStorePath);
        result.renamed += 1;
        recordMutation(repoPath, result, migration.expectedContentSha256);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const hasPendingAttempt =
          pendingSources.has(path) ||
          (
            await pendingMolecularMigrationSources(dirname(path), 'extension-name').catch(
              (): string[] => []
            )
          ).includes(path);
        if (hasPendingAttempt || isTransientMolecularRefusal(reason)) {
          await forgetMigrationRefusal('molecular-view', path, options.refusalStorePath);
          result.skipped.push({ path, reason });
        } else {
          const repeated = remembered.status === 'parent-changed' && remembered.reason === reason;
          result.skipped.push({ path, reason, ...(repeated ? { repeated: true } : {}) });
          await rememberMigrationRefusal(
            'molecular-view',
            path,
            identity,
            reason,
            options.refusalStorePath
          );
        }
      }
    }
  } finally {
    await flushMigrationRefusalMemory(options.refusalStorePath);
  }
  return result;
}
