import { sha256File } from '../../content-hash';
import { createHash } from 'node:crypto';
import { existsSync, type Stats } from 'node:fs';
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rename,
  rmdir,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import type {
  ImportSequenceContentRequest,
  ImportSequenceContentResult,
} from '../../../shared/workspace-git-types';
import {
  fromPackageRelative,
  parseSequencePackageDocument,
  sequencePackageMetaPaths,
  sequencePackagePaths,
  sequencePrimerArtifactLookupPaths,
  stripSequenceProductExtension,
} from '../../../db/sequence-package';
import { SharedProjectViewOnlyError } from '../../shared-project-write-access';
import { claimRegularFileNoClobber } from '../exclusive-file-claim';
import { commitAllIfDirty } from '../index';
import {
  assertPhysicalPackageMember,
  assertPhysicalWriteDestination,
} from '../package-member-boundary';
import {
  existingPlasmidPackageRootForProduct,
  inspectSequenceFileSha256,
  isConstructSequenceFile,
  materializeImportedSequencePackages,
  SequencePackageTargetChangedError,
  SequencePackageTargetExistsError,
  type ExpectedSequencePackageState,
} from '../sequence-package-import';
import {
  assertKnownImportDestination,
  claimEmptyDirectoryNoClobber,
  findManagedRepoRoot,
  physicalFileIdentity,
  requiredGitFilesForProducts,
  retainImportedPackages,
  rmdirIfIdentityMatches,
  unlinkIfIdentityMatches,
  validatedExpectedRelPath,
  type ImportFileIntoWorkspaceDeps,
  type PhysicalFileIdentity,
} from './fs-primitives';

type NativeSequenceCollisionPolicy = ImportSequenceContentRequest['collisionPolicy'] | 'keep-both';
type NativeSequenceRefusalCode = Extract<ImportSequenceContentResult, { kind: 'refused' }>['code'];

class NativeSequenceImportRefusal extends Error {
  constructor(
    readonly code: NativeSequenceRefusalCode,
    message: string
  ) {
    super(message);
    this.name = 'NativeSequenceImportRefusal';
  }
}

type NativeSequenceImportPlan =
  | {
      kind: 'create';
      logicalPath: string;
      collisionPolicy: 'refuse' | 'keep-both';
      replaced: boolean;
    }
  | {
      kind: 'replace-package';
      logicalPath: string;
      packageRoot: string;
      reserveLogicalPath: boolean;
      expectedPackage?: ExpectedSequencePackageState;
    }
  | {
      kind: 'replace-loose';
      logicalPath: string;
      existingState: { identity: PhysicalFileIdentity; sha256: string } | null;
    };

interface NativeSequenceImportOptions {
  collisionPolicy: NativeSequenceCollisionPolicy;
  requireConverted: boolean;
  reportCommitFailure: boolean;
  replacementRelPath?: string;
  beforeClaim?: (logicalPath: string) => Promise<void>;
}

function importSequenceRefused(
  code: NativeSequenceRefusalCode,
  error: string
): ImportSequenceContentResult {
  return {
    kind: 'refused',
    code,
    error,
    retriable: false,
    stateChanged: false,
    partialEffects: [],
  };
}

function importSequenceFailed(
  error: unknown,
  stateChanged: boolean | 'unknown',
  partialEffects: Extract<ImportSequenceContentResult, { kind: 'failed' }>['partialEffects'] = []
): ImportSequenceContentResult {
  return {
    kind: 'failed',
    code: 'IMPORT_FAILED',
    error:
      error instanceof Error
        ? error.message
        : 'The native sequence import failed with an unknown error.',
    retriable: false,
    stateChanged,
    partialEffects,
  };
}

async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function captureSequenceFileState(
  path: string,
  initial: Pick<Stats, 'dev' | 'ino'>,
  changedMessage: string
): Promise<{ identity: PhysicalFileIdentity; sha256: string }> {
  try {
    const sha256 = await inspectSequenceFileSha256(path);
    const confirmed = await lstat(path);
    if (confirmed.dev !== initial.dev || confirmed.ino !== initial.ino) {
      throw new Error('sequence file identity changed during validation');
    }
    return { identity: { dev: initial.dev, ino: initial.ino }, sha256 };
  } catch {
    throw new NativeSequenceImportRefusal('IMPORT_TARGET_EXISTS', changedMessage);
  }
}

async function removeEmptyCreatedDirectories(
  leaf: string,
  firstCreated: string | undefined
): Promise<boolean> {
  if (!firstCreated) return true;
  const stopAfter = dirname(firstCreated);
  let current = leaf;
  for (;;) {
    try {
      await rmdir(current);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!(code === 'ENOENT')) {
        if (code === 'ENOTEMPTY' || code === 'EEXIST') {
          return true;
        } else {
          throw error;
        }
      }
    }
    if (current === firstCreated) return true;
    const parent = dirname(current);
    if (parent === current || parent === stopAfter) return true;
    current = parent;
  }
}

async function restoreSequenceImportBackup(
  backupPath: string,
  targetPath: string,
  expected: PhysicalFileIdentity
): Promise<boolean> {
  const current = await lstatOrNull(backupPath);
  if (!current || current.dev !== expected.dev || current.ino !== expected.ino) return false;
  if (current.isSymbolicLink()) {
    await symlink(await readlink(backupPath), targetPath);
  } else if (current.isFile()) {
    await claimRegularFileNoClobber(backupPath, targetPath);
  } else {
    return false;
  }
  return unlinkIfIdentityMatches(backupPath, expected);
}

async function captureExpectedSequencePackageState(
  packageRoot: string,
  expectedStem: string,
  packageStat: Stats
): Promise<ExpectedSequencePackageState> {
  if (!packageStat.isDirectory()) {
    throw new NativeSequenceImportRefusal(
      'IMPORT_INVALID_PACKAGE',
      `Cannot replace "${expectedStem}": its package destination is not a managed sequence package.`
    );
  }

  const markerPath =
    sequencePackageMetaPaths(packageRoot).find((path) => existsSync(path)) ??
    sequencePackagePaths(packageRoot).metaPath;
  let markerStat: Stats;
  let markerBytes: Buffer;
  let record: ReturnType<typeof parseSequencePackageDocument>;
  try {
    await assertPhysicalPackageMember(packageRoot, markerPath);
    markerStat = await lstat(markerPath);
    if (!markerStat.isFile()) throw new Error('the package marker is not a physical file');
    markerBytes = await readFile(markerPath);
    const confirmedMarkerStat = await lstat(markerPath);
    if (confirmedMarkerStat.dev !== markerStat.dev || confirmedMarkerStat.ino !== markerStat.ino) {
      throw new NativeSequenceImportRefusal(
        'IMPORT_TARGET_EXISTS',
        `Cannot replace "${expectedStem}": its package marker changed while replacement was starting.`
      );
    }
    record = parseSequencePackageDocument(markerBytes.toString('utf8'));
  } catch (error) {
    if (error instanceof NativeSequenceImportRefusal) throw error;
    throw new NativeSequenceImportRefusal(
      'IMPORT_INVALID_PACKAGE',
      `Cannot replace "${expectedStem}": the existing managed package record is invalid (${
        error instanceof Error ? error.message : 'unknown error'
      }).`
    );
  }

  const productFile = record.product.file;
  if (stripSequenceProductExtension(productFile) !== expectedStem) {
    throw new NativeSequenceImportRefusal(
      'IMPORT_PRODUCT_MISMATCH',
      `Cannot replace "${expectedStem}": the existing package describes a different product ("${productFile}").`
    );
  }
  const productPath = sequencePackagePaths(packageRoot, { productFile }).productPath;
  try {
    await assertPhysicalWriteDestination(packageRoot, productPath);
  } catch (error) {
    throw new NativeSequenceImportRefusal(
      'IMPORT_INVALID_PACKAGE',
      `Cannot replace "${expectedStem}": the existing package product is not safe to update (${
        error instanceof Error ? error.message : 'unknown error'
      }).`
    );
  }
  const productStat = await lstatOrNull(productPath);
  if (!productStat) {
    throw new NativeSequenceImportRefusal(
      'IMPORT_PRODUCT_MISSING',
      `Cannot replace "${expectedStem}": the existing package product is missing ("${productFile}").`
    );
  }
  if (!productStat.isFile() && !productStat.isSymbolicLink()) {
    throw new NativeSequenceImportRefusal(
      'IMPORT_INVALID_PACKAGE',
      `Cannot replace "${expectedStem}": the existing package product is not a file.`
    );
  }
  const productState = await captureSequenceFileState(
    productPath,
    productStat,
    `Cannot replace "${expectedStem}": its product changed while replacement was starting.`
  );
  const generatedMemberFiles = [
    ...record.members
      .filter((member) => member.role === 'primer-export')
      .map((member) => member.path),
    record.assembly?.primers?.csv,
    record.assembly?.primers?.fasta,
  ]
    .filter((path): path is string => typeof path === 'string' && path.length > 0)
    .flatMap((path) => sequencePrimerArtifactLookupPaths(path))
    .map((path) => path.replace(/\\/g, '/'));
  const generatedMembers: ExpectedSequencePackageState['generatedMembers'] = [];
  for (const file of [...new Set(generatedMemberFiles)]) {
    let memberPath: string;
    try {
      memberPath = fromPackageRelative(file, packageRoot);
      await assertPhysicalPackageMember(packageRoot, memberPath);
    } catch (error) {
      throw new NativeSequenceImportRefusal(
        'IMPORT_INVALID_PACKAGE',
        `Cannot replace "${expectedStem}": a generated package member is not safe to update (${
          error instanceof Error ? error.message : 'unknown error'
        }).`
      );
    }
    const memberStat = await lstatOrNull(memberPath);
    if (!memberStat) {
      generatedMembers.push({ file, identity: null, sha256: null });
      continue;
    }
    if (!memberStat.isFile()) {
      throw new NativeSequenceImportRefusal(
        'IMPORT_INVALID_PACKAGE',
        `Cannot replace "${expectedStem}": a generated package member is not a file ("${file}").`
      );
    }
    const memberState = await captureSequenceFileState(
      memberPath,
      memberStat,
      `Cannot replace "${expectedStem}": a generated package member changed while replacement was starting.`
    );
    generatedMembers.push({
      file,
      identity: memberState.identity,
      sha256: memberState.sha256,
    });
  }
  const confirmedPackageStat = await lstatOrNull(packageRoot);
  if (
    !confirmedPackageStat ||
    confirmedPackageStat.dev !== packageStat.dev ||
    confirmedPackageStat.ino !== packageStat.ino
  ) {
    throw new NativeSequenceImportRefusal(
      'IMPORT_TARGET_EXISTS',
      `Cannot replace "${expectedStem}": its package changed while replacement was starting.`
    );
  }

  return {
    rootIdentity: { dev: packageStat.dev, ino: packageStat.ino },
    markerFile: relative(packageRoot, markerPath).split(sep).join('/'),
    markerIdentity: { dev: markerStat.dev, ino: markerStat.ino },
    markerSha256: createHash('sha256').update(markerBytes).digest('hex'),
    productIdentity: productState.identity,
    productSha256: productState.sha256,
    generatedMembers,
    id: record.id,
    productFile,
  };
}

async function strictReplacementPlan(logicalPath: string): Promise<NativeSequenceImportPlan> {
  const extension = extname(logicalPath);
  const stem = basename(logicalPath).slice(0, -extension.length);
  const packageRoot = join(dirname(logicalPath), stem);
  const [looseStat, packageStat] = await Promise.all([
    lstatOrNull(logicalPath),
    lstatOrNull(packageRoot),
  ]);

  if (looseStat && packageStat) {
    throw new NativeSequenceImportRefusal(
      'IMPORT_DUPLICATE_TARGET',
      `Cannot replace "${stem}": both a loose import artifact and its managed package exist.`
    );
  }
  if (packageStat) {
    return {
      kind: 'replace-package',
      logicalPath,
      packageRoot,
      reserveLogicalPath: true,
      expectedPackage: await captureExpectedSequencePackageState(packageRoot, stem, packageStat),
    };
  }
  if (looseStat) {
    if (!looseStat.isFile() && !looseStat.isSymbolicLink()) {
      throw new NativeSequenceImportRefusal(
        'IMPORT_INVALID_PACKAGE',
        `Cannot replace "${stem}": the existing destination is not a file.`
      );
    }
    return {
      kind: 'replace-loose',
      logicalPath,
      existingState: await captureSequenceFileState(
        logicalPath,
        looseStat,
        `Cannot replace "${stem}": the loose destination changed while replacement was starting.`
      ),
    };
  }
  return { kind: 'create', logicalPath, collisionPolicy: 'refuse', replaced: false };
}

async function uiReplacementPlan(
  targetRoot: string,
  replacementRelPath: string,
  logicalFileName: string
): Promise<NativeSequenceImportPlan> {
  const relPath = validatedExpectedRelPath(targetRoot, replacementRelPath);
  if (!relPath) throw new Error('A replacement path is required.');
  const replacementPath = join(targetRoot, relPath);
  const candidatePackageRoot = dirname(replacementPath);
  const recognizedPackageRoot = await existingPlasmidPackageRootForProduct(replacementPath);
  const packageRoot =
    recognizedPackageRoot ??
    (sequencePackageMetaPaths(candidatePackageRoot).some((path) => existsSync(path))
      ? candidatePackageRoot
      : null);
  if (packageRoot) {
    const packageStat = await lstat(packageRoot);
    const expectedStem = stripSequenceProductExtension(basename(replacementPath));
    return {
      kind: 'replace-package',
      logicalPath: join(dirname(packageRoot), logicalFileName),
      packageRoot,
      reserveLogicalPath: false,
      expectedPackage: await captureExpectedSequencePackageState(
        packageRoot,
        expectedStem,
        packageStat
      ),
    };
  }
  const existing = await lstatOrNull(replacementPath);
  return {
    kind: 'replace-loose',
    logicalPath: replacementPath,
    existingState: existing
      ? await captureSequenceFileState(
          replacementPath,
          existing,
          'The loose destination changed while replacement was starting.'
        )
      : null,
  };
}

type NativeSequenceImportRequest = Omit<ImportSequenceContentRequest, 'collisionPolicy'>;
type NativeSequenceMaterialization = Awaited<
  ReturnType<typeof materializeImportedSequencePackages>
>;

async function prepareNativeSequenceImportPlan(
  request: NativeSequenceImportRequest,
  deps: ImportFileIntoWorkspaceDeps,
  options: NativeSequenceImportOptions
): Promise<NativeSequenceImportPlan> {
  const target = await realpath(request.targetRoot);
  if (!(await stat(target)).isDirectory()) {
    throw new NativeSequenceImportRefusal(
      'IMPORT_INVALID_DESTINATION',
      'Import target is not a directory.'
    );
  }
  await assertKnownImportDestination(request.targetRoot, deps);

  const requestedRelPath = validatedExpectedRelPath(request.targetRoot, request.relativePath);
  if (!requestedRelPath) {
    throw new NativeSequenceImportRefusal(
      'IMPORT_INVALID_DESTINATION',
      'A sequence destination is required.'
    );
  }
  const requestedPath = join(request.targetRoot, requestedRelPath);
  const requestedFileName = basename(requestedPath);
  if (!isConstructSequenceFile(requestedFileName)) {
    throw new NativeSequenceImportRefusal(
      'IMPORT_CONVERSION_REQUIRED',
      'The native sequence importer accepts GenBank or nucleotide FASTA destinations.'
    );
  }
  if (options.collisionPolicy !== 'replace') {
    return {
      kind: 'create',
      logicalPath: requestedPath,
      collisionPolicy: options.collisionPolicy,
      replaced: false,
    };
  }
  return options.replacementRelPath
    ? uiReplacementPlan(request.targetRoot, options.replacementRelPath, requestedFileName)
    : strictReplacementPlan(requestedPath);
}

async function sequenceImportSetupFailure(
  error: unknown,
  destinationDirectory: string,
  firstCreatedDirectory: string | undefined,
  recoveryNote: string
): Promise<ImportSequenceContentResult> {
  const directoriesCleaned = await removeEmptyCreatedDirectories(
    destinationDirectory,
    firstCreatedDirectory
  ).catch(() => false);
  return importSequenceFailed(
    error,
    directoriesCleaned ? false : 'unknown',
    directoriesCleaned ? [] : [{ kind: 'sequence-import-recovery-retained', note: recoveryNote }]
  );
}

class NativeSequenceImportTransaction {
  private readonly stagePath: string;
  private readonly expectedSourceSha256: string;
  private stageIdentity: PhysicalFileIdentity | undefined;
  private reservationPath: string | undefined;
  private reservationIdentity: PhysicalFileIdentity | undefined;
  private reservationKind: 'directory' | 'file' = 'directory';
  private backupPath: string | undefined;
  private backupIdentity: PhysicalFileIdentity | undefined;
  private packageRoots: string[] = [];
  private productPaths: string[] = [];
  private keepLooseResult = false;
  private materializationAttempted = false;
  private committed = false;

  constructor(
    private readonly request: NativeSequenceImportRequest,
    private readonly deps: ImportFileIntoWorkspaceDeps,
    private readonly options: NativeSequenceImportOptions,
    private plan: NativeSequenceImportPlan,
    private readonly destinationDirectory: string,
    private readonly firstCreatedDirectory: string | undefined,
    private readonly stageRoot: string
  ) {
    this.stagePath = join(stageRoot, 'source');
    this.expectedSourceSha256 = createHash('sha256').update(request.content, 'utf8').digest('hex');
  }

  async run(): Promise<ImportSequenceContentResult> {
    try {
      await this.stageSource();
      await this.options.beforeClaim?.(this.plan.logicalPath);
      await this.claimDestination();
      if (this.plan.kind === 'replace-package')
        await retainImportedPackages(this.deps, this.request.targetRoot, [this.plan.packageRoot]);
      const materialized = await this.materializeSource();
      await this.acceptMaterialization(materialized);
      await retainImportedPackages(this.deps, this.request.targetRoot, this.packageRoots);
      const settlementFailure = await this.settleImport();
      return settlementFailure ?? (await this.commitAndBuildResult());
    } catch (error) {
      return this.handleFailure(error);
    }
  }

  private async stageSource(): Promise<void> {
    await writeFile(this.stagePath, this.request.content, { encoding: 'utf8', flag: 'wx' });
    this.stageIdentity = await physicalFileIdentity(this.stagePath);
  }

  private async claimDestination(): Promise<void> {
    await this.backUpLooseDestination();
    if (this.plan.kind === 'create' && this.plan.collisionPolicy === 'keep-both') {
      await this.reserveKeepBothDestination();
      return;
    }
    if (this.plan.kind !== 'replace-package' || this.plan.reserveLogicalPath) {
      await this.reserveExactDestination();
    }
  }

  private async backUpLooseDestination(): Promise<void> {
    if (this.plan.kind !== 'replace-loose' || !this.plan.existingState) return;

    const expected = this.plan.existingState;
    const beforeMove = await lstatOrNull(this.plan.logicalPath);
    if (!this.identitiesMatch(beforeMove, expected.identity)) {
      throw new NativeSequenceImportRefusal(
        'IMPORT_TARGET_EXISTS',
        'The loose destination changed while replacement was starting. Nothing was replaced.'
      );
    }
    if (beforeMove?.isSymbolicLink()) {
      let unchanged = false;
      try {
        unchanged = (await inspectSequenceFileSha256(this.plan.logicalPath)) === expected.sha256;
      } catch {
        unchanged = false;
      }
      if (!unchanged) {
        throw new NativeSequenceImportRefusal(
          'IMPORT_TARGET_EXISTS',
          'The loose destination changed while replacement was starting. Nothing was replaced.'
        );
      }
    }
    this.backupPath = join(this.stageRoot, 'previous');
    const renameFile = this.deps.sequenceImportFileOps?.rename ?? rename;
    await renameFile(this.plan.logicalPath, this.backupPath);
    const moved = await lstat(this.backupPath);
    this.backupIdentity = { dev: moved.dev, ino: moved.ino };
    let movedContentMatches = !moved.isFile();
    if (moved.isFile()) {
      try {
        movedContentMatches =
          (await inspectSequenceFileSha256(this.backupPath)) === expected.sha256;
      } catch {
        movedContentMatches = false;
      }
    }
    if (this.identitiesMatch(this.backupIdentity, expected.identity) && movedContentMatches) return;

    if (!(await this.restoreBackup())) {
      throw new Error('The destination changed during replacement and its recovery was retained.');
    }
    throw new NativeSequenceImportRefusal(
      'IMPORT_TARGET_EXISTS',
      'The destination changed while replacement was starting. Nothing was replaced.'
    );
  }

  private async reserveKeepBothDestination(): Promise<void> {
    const extension = extname(this.plan.logicalPath);
    const baseStem = basename(this.plan.logicalPath).slice(0, -extension.length);
    for (let suffix = 0; suffix <= 1000; suffix += 1) {
      const candidateName =
        suffix === 0 ? `${baseStem}${extension}` : `${baseStem} (${suffix})${extension}`;
      const candidatePath = join(dirname(this.plan.logicalPath), candidateName);
      try {
        const identity = await this.claimReservationDirectory(candidatePath);
        this.plan = { ...this.plan, logicalPath: candidatePath };
        this.recordDirectoryReservation(candidatePath, identity);
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    throw new Error('No collision-free sequence destination is available.');
  }

  private async reserveExactDestination(): Promise<void> {
    try {
      const identity = await this.claimReservationDirectory(this.plan.logicalPath);
      this.recordDirectoryReservation(this.plan.logicalPath, identity);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const replacingPackage = this.plan.kind === 'replace-package';
      throw new NativeSequenceImportRefusal(
        replacingPackage ? 'IMPORT_DUPLICATE_TARGET' : 'IMPORT_TARGET_EXISTS',
        replacingPackage
          ? 'A loose artifact appeared beside the package while replacement was starting.'
          : `A sequence destination named "${basename(
              this.plan.logicalPath,
              extname(this.plan.logicalPath)
            )}" already exists.`
      );
    }
  }

  private async claimReservationDirectory(path: string): Promise<PhysicalFileIdentity> {
    const createDirectory =
      this.deps.sequenceImportFileOps?.mkdir ??
      (async (directoryPath: string) => {
        await mkdir(directoryPath);
      });
    return claimEmptyDirectoryNoClobber(path, createDirectory);
  }

  private recordDirectoryReservation(path: string, identity: PhysicalFileIdentity): void {
    this.reservationPath = path;
    this.reservationIdentity = identity;
    this.reservationKind = 'directory';
  }

  private async materializeSource(): Promise<NativeSequenceMaterialization> {
    this.materializationAttempted = true;
    const materialize =
      this.deps.sequencePackageMaterializer ?? materializeImportedSequencePackages;
    try {
      return await materialize(this.stagePath, this.deps.sequencePackageFileOps, {
        expectedSourceSha256: this.expectedSourceSha256,
        ...(this.plan.kind === 'replace-package'
          ? {
              overwritePackageRoot: this.plan.packageRoot,
              ...(this.plan.expectedPackage
                ? { expectedOverwritePackage: this.plan.expectedPackage }
                : {}),
            }
          : {}),
        logicalFileName: basename(this.plan.logicalPath),
        destinationDirectory: dirname(this.plan.logicalPath),
        ...(this.plan.kind === 'create' || this.plan.kind === 'replace-loose'
          ? { packageCollisionPolicy: this.packageCollisionPolicy() }
          : {}),
      });
    } catch (error) {
      if (!(await this.canFallBackToLooseFile())) throw error;
      console.warn(
        `[importContent] could not package ${relative(
          this.request.targetRoot,
          this.plan.logicalPath
        )}; publishing the owned source bytes as a loose file instead:`,
        error
      );
      return {
        packages: [],
        converted: false,
        untouchedPath: this.stagePath,
        skippedReason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private packageCollisionPolicy(): 'exact' | 'keep-both' {
    return this.plan.kind === 'create' && this.plan.collisionPolicy === 'keep-both'
      ? 'keep-both'
      : 'exact';
  }

  private async canFallBackToLooseFile(): Promise<boolean> {
    if (this.options.requireConverted || this.plan.kind === 'replace-package') return false;
    return this.stageMatchesRequest();
  }

  private async acceptMaterialization(materialized: NativeSequenceMaterialization): Promise<void> {
    this.packageRoots = materialized.packages.map((pkg) => pkg.packageRoot);
    this.productPaths = materialized.packages.map((pkg) => pkg.productPath);
    if (materialized.converted && this.productPaths.length > 0) return;

    if (this.options.requireConverted || this.plan.kind === 'replace-package') {
      throw new NativeSequenceImportRefusal(
        'IMPORT_CONVERSION_REQUIRED',
        materialized.skippedReason ?? 'The sequence could not be represented as a managed package.'
      );
    }
    await this.publishLooseFile();
  }

  private async publishLooseFile(): Promise<void> {
    if (!(await this.stageMatchesRequest())) {
      throw new Error('The staged sequence content changed before it could be published.');
    }
    await this.releaseDirectoryReservation();
    const linkFile = this.deps.sequenceImportFileOps?.link ?? link;
    const claim = await claimRegularFileNoClobber(this.stagePath, this.plan.logicalPath, {
      link: linkFile,
    });
    this.reservationPath = this.plan.logicalPath;
    this.reservationIdentity = claim.identity;
    this.reservationKind = 'file';
    if (!(await this.fileMatchesRequest(this.plan.logicalPath, claim.identity))) {
      throw new NativeSequenceImportRefusal(
        'IMPORT_TARGET_EXISTS',
        'The staged sequence content changed while the loose destination was being published.'
      );
    }
    this.keepLooseResult = true;
  }

  private async stageMatchesRequest(): Promise<boolean> {
    return this.fileMatchesRequest(this.stagePath, this.stageIdentity);
  }

  private async fileMatchesRequest(
    path: string,
    expectedIdentity: PhysicalFileIdentity | undefined
  ): Promise<boolean> {
    const identityBeforeRead = await lstatOrNull(path);
    if (!this.identitiesMatch(identityBeforeRead, expectedIdentity)) return false;
    const currentSha256 = await sha256File(path);
    const identityAfterRead = await lstatOrNull(path);
    return (
      this.identitiesMatch(identityAfterRead, expectedIdentity) &&
      currentSha256 === this.expectedSourceSha256
    );
  }

  private async releaseDirectoryReservation(): Promise<void> {
    if (
      !this.reservationPath ||
      !this.reservationIdentity ||
      this.reservationKind !== 'directory'
    ) {
      return;
    }
    const released = await rmdirIfIdentityMatches(this.reservationPath, this.reservationIdentity);
    if (!released) {
      throw new Error('The loose destination claim changed before it could be published.');
    }
    this.reservationPath = undefined;
    this.reservationIdentity = undefined;
  }

  private async settleImport(): Promise<ImportSequenceContentResult | undefined> {
    return this.keepLooseResult ? this.settleLooseImport() : this.settlePackageImport();
  }

  private async settlePackageImport(): Promise<ImportSequenceContentResult | undefined> {
    if (await this.cleanup(true)) return undefined;
    return {
      kind: 'failed',
      code: 'IMPORT_FAILED',
      error:
        'The package was created, but private import recovery files could not be fully retired.',
      retriable: false,
      stateChanged: true,
      partialEffects: [
        { kind: 'sequence-packages-created', count: this.packageRoots.length },
        {
          kind: 'sequence-import-recovery-retained',
          note: 'Private recovery data could not be retired without risking bytes owned by another writer.',
        },
      ],
      packageRoots: this.packageRoots,
      packageProductPaths: this.productPaths,
    };
  }

  private async settleLooseImport(): Promise<ImportSequenceContentResult | undefined> {
    await this.assertLooseReservationStillOwned();
    if (await this.cleanupPrivateLooseRecovery()) return undefined;
    return {
      kind: 'failed',
      code: 'IMPORT_FAILED',
      error:
        'The loose import was created, but private import recovery files could not be fully retired.',
      retriable: false,
      stateChanged: true,
      partialEffects: [
        {
          kind: 'sequence-import-recovery-retained',
          note: 'Private recovery data could not be retired without risking bytes owned by another writer.',
        },
      ],
    };
  }

  private async assertLooseReservationStillOwned(): Promise<void> {
    if (!this.reservationPath || !this.reservationIdentity) {
      throw new Error('The loose import reached settlement without an owned destination claim.');
    }
    const currentReservation = await lstatOrNull(this.reservationPath);
    if (!this.identitiesMatch(currentReservation, this.reservationIdentity)) {
      throw new Error('The claimed loose destination changed before import settlement.');
    }
  }

  private async cleanupPrivateLooseRecovery(): Promise<boolean> {
    let complete = true;
    if (this.stageIdentity) {
      complete =
        (await unlinkIfIdentityMatches(this.stagePath, this.stageIdentity).catch(() => false)) &&
        complete;
    }
    if (this.backupPath && this.backupIdentity) {
      complete =
        (await unlinkIfIdentityMatches(this.backupPath, this.backupIdentity).catch(() => false)) &&
        complete;
    }
    return (await this.removeStageRoot()) && complete;
  }

  private async commitAndBuildResult(): Promise<ImportSequenceContentResult> {
    const destPath = this.productPaths[0] ?? this.plan.logicalPath;
    const relPath = relative(this.request.targetRoot, destPath);
    const commitFailure = await this.commitManagedWorkspace(relPath);
    if (commitFailure) return commitFailure;

    return {
      kind: 'imported',
      destPath,
      relPath,
      packageRoots: this.packageRoots,
      packageProductPaths: this.productPaths,
      committed: this.committed,
      replaced: this.plan.kind !== 'create' || this.plan.replaced,
      stateChanged: true,
      partialEffects: [],
    };
  }

  private async commitManagedWorkspace(
    relPath: string
  ): Promise<ImportSequenceContentResult | undefined> {
    const repoRoot = findManagedRepoRoot(this.request.targetRoot);
    if (!repoRoot) return undefined;
    try {
      const commit = this.deps.commitAllIfDirty ?? commitAllIfDirty;
      const oid = await commit(repoRoot, `Import ${relPath}`, {
        forceInclude: requiredGitFilesForProducts(this.productPaths),
      });
      this.committed = oid !== null;
      return undefined;
    } catch (error) {
      if (!this.options.reportCommitFailure) {
        console.warn(
          `[importContent] wrote ${relPath} but commit failed (will reconcile later):`,
          error
        );
        return undefined;
      }
      return {
        kind: 'failed',
        code: 'IMPORT_COMMIT_FAILED',
        error: `The managed sequence package was created, but its repository commit failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
        retriable: false,
        stateChanged: true,
        partialEffects: [{ kind: 'sequence-packages-created', count: this.packageRoots.length }],
        packageRoots: this.packageRoots,
        packageProductPaths: this.productPaths,
      };
    }
  }

  private async handleFailure(error: unknown): Promise<ImportSequenceContentResult> {
    const materializedEffects = this.packageRoots.length > 0;
    const restored = await this.restoreForFailure();
    const cleaned = await this.cleanup(false);
    const directoriesCleaned = await this.cleanupCreatedDirectoriesAfterFailure(
      materializedEffects,
      restored,
      cleaned
    );

    if (this.canReportCleanRefusal(error, restored, cleaned, directoriesCleaned)) {
      return importSequenceRefused(error.code, error.message);
    }
    if (
      error instanceof SequencePackageTargetExistsError &&
      restored &&
      cleaned &&
      directoriesCleaned
    ) {
      return importSequenceRefused(
        'IMPORT_TARGET_EXISTS',
        `A managed sequence package named "${basename(error.packageRoot)}" already exists.`
      );
    }
    if (
      error instanceof SequencePackageTargetChangedError &&
      restored &&
      cleaned &&
      directoriesCleaned
    ) {
      return importSequenceRefused(
        'IMPORT_TARGET_EXISTS',
        'The managed sequence package changed while replacement was starting. Nothing was replaced.'
      );
    }
    return this.buildFailedResult(
      error,
      materializedEffects,
      restored,
      cleaned,
      directoriesCleaned
    );
  }

  private async restoreForFailure(): Promise<boolean> {
    if (!this.backupIdentity) return true;
    if (this.reservationPath && this.reservationIdentity) {
      const removed = await this.removeOwnedReservation();
      if (removed) this.reservationIdentity = undefined;
    }
    return this.restoreBackup();
  }

  private async cleanupCreatedDirectoriesAfterFailure(
    materializedEffects: boolean,
    restored: boolean,
    cleaned: boolean
  ): Promise<boolean> {
    if (materializedEffects || !restored || !cleaned) return true;
    return removeEmptyCreatedDirectories(
      this.destinationDirectory,
      this.firstCreatedDirectory
    ).catch(() => false);
  }

  private canReportCleanRefusal(
    error: unknown,
    restored: boolean,
    cleaned: boolean,
    directoriesCleaned: boolean
  ): error is NativeSequenceImportRefusal {
    return (
      error instanceof NativeSequenceImportRefusal &&
      restored &&
      cleaned &&
      directoriesCleaned &&
      this.packageRoots.length === 0
    );
  }

  private buildFailedResult(
    error: unknown,
    materializedEffects: boolean,
    restored: boolean,
    cleaned: boolean,
    directoriesCleaned: boolean
  ): ImportSequenceContentResult {
    const recoveryRetained = !restored || !cleaned || !directoriesCleaned;
    return {
      kind: 'failed',
      code: 'IMPORT_FAILED',
      error:
        error instanceof Error
          ? error.message
          : 'The native sequence import failed with an unknown error.',
      retriable: false,
      stateChanged: materializedEffects
        ? true
        : this.materializationAttempted
          ? 'unknown'
          : restored && cleaned && directoriesCleaned
            ? false
            : 'unknown',
      partialEffects: [
        ...(materializedEffects
          ? [{ kind: 'sequence-packages-created' as const, count: this.packageRoots.length }]
          : []),
        ...(recoveryRetained
          ? [
              {
                kind: 'sequence-import-recovery-retained' as const,
                note: 'Recovery data was retained because ownership could not be proven for cleanup.',
              },
            ]
          : []),
      ],
      ...(materializedEffects
        ? { packageRoots: this.packageRoots, packageProductPaths: this.productPaths }
        : {}),
    };
  }

  private async cleanup(removeBackup: boolean): Promise<boolean> {
    let complete = true;
    if (this.reservationPath && this.reservationIdentity) {
      complete = (await this.removeOwnedReservation()) && complete;
    }
    if (this.stageIdentity) {
      complete =
        (await unlinkIfIdentityMatches(this.stagePath, this.stageIdentity).catch((error) => {
          console.warn(
            `[native-sequence-import] Failed to unlink staged source ${this.stagePath}:`,
            error instanceof Error ? error.message : String(error)
          );
          return false;
        })) && complete;
    }
    if (removeBackup && this.backupPath && this.backupIdentity) {
      complete =
        (await unlinkIfIdentityMatches(this.backupPath, this.backupIdentity).catch((error) => {
          console.warn(
            `[native-sequence-import] Failed to unlink backup ${this.backupPath}:`,
            error instanceof Error ? error.message : String(error)
          );
          return false;
        })) && complete;
    }
    return (await this.removeStageRoot()) && complete;
  }

  private async removeOwnedReservation(): Promise<boolean> {
    if (!this.reservationPath || !this.reservationIdentity) return true;
    return (
      this.reservationKind === 'directory'
        ? rmdirIfIdentityMatches(this.reservationPath, this.reservationIdentity)
        : unlinkIfIdentityMatches(this.reservationPath, this.reservationIdentity)
    ).catch((error) => {
      console.warn(
        `[native-sequence-import] Failed to release owned reservation ${this.reservationPath}:`,
        error instanceof Error ? error.message : String(error)
      );
      return false;
    });
  }

  private async removeStageRoot(): Promise<boolean> {
    try {
      await rmdir(this.stageRoot);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
      console.warn(
        `[native-sequence-import] Failed to remove stage root ${this.stageRoot}:`,
        error instanceof Error ? error.message : String(error)
      );
      return false;
    }
  }

  private async restoreBackup(): Promise<boolean> {
    if (!this.backupPath || !this.backupIdentity) return true;
    try {
      const restored = await restoreSequenceImportBackup(
        this.backupPath,
        this.plan.logicalPath,
        this.backupIdentity
      );
      if (restored) this.backupIdentity = undefined;
      return restored;
    } catch (error) {
      console.warn(
        `[native-sequence-import] Failed to restore backup ${this.backupPath}:`,
        error instanceof Error ? error.message : String(error)
      );
      return false;
    }
  }

  private identitiesMatch(
    actual: Pick<Stats, 'dev' | 'ino'> | PhysicalFileIdentity | null | undefined,
    expected: PhysicalFileIdentity | undefined
  ): boolean {
    return Boolean(
      actual && expected && actual.dev === expected.dev && actual.ino === expected.ino
    );
  }
}

export async function runNativeSequenceContentImport(
  request: NativeSequenceImportRequest,
  deps: ImportFileIntoWorkspaceDeps,
  options: NativeSequenceImportOptions
): Promise<ImportSequenceContentResult> {
  let plan: NativeSequenceImportPlan;
  try {
    plan = await prepareNativeSequenceImportPlan(request, deps, options);
  } catch (error) {
    return error instanceof NativeSequenceImportRefusal
      ? importSequenceRefused(error.code, error.message)
      : importSequenceRefused(
          'IMPORT_INVALID_DESTINATION',
          error instanceof SharedProjectViewOnlyError
            ? error.message
            : 'The sequence destination is not a valid path inside an open writable workspace.'
        );
  }

  const destinationDirectory = dirname(plan.logicalPath);
  let firstCreatedDirectory: string | undefined;
  try {
    await assertPhysicalWriteDestination(request.targetRoot, plan.logicalPath);
    firstCreatedDirectory = await mkdir(destinationDirectory, { recursive: true });
    await assertPhysicalWriteDestination(request.targetRoot, plan.logicalPath);
  } catch (error) {
    return sequenceImportSetupFailure(
      error,
      destinationDirectory,
      firstCreatedDirectory,
      'A destination directory could not be proven empty during setup cleanup.'
    );
  }

  let stageRoot: string;
  try {
    stageRoot = await mkdtemp(join(destinationDirectory, '.dnaforge-sequence-import-'));
  } catch (error) {
    return sequenceImportSetupFailure(
      error,
      destinationDirectory,
      firstCreatedDirectory,
      'A destination directory could not be proven empty after staging failed.'
    );
  }

  return new NativeSequenceImportTransaction(
    request,
    deps,
    options,
    plan,
    destinationDirectory,
    firstCreatedDirectory,
    stageRoot
  ).run();
}

export async function importSequenceContentIntoWorkspaceRoot(
  request: ImportSequenceContentRequest,
  deps: ImportFileIntoWorkspaceDeps
): Promise<ImportSequenceContentResult> {
  return runNativeSequenceContentImport(request, deps, {
    collisionPolicy: request.collisionPolicy,
    requireConverted: true,
    reportCommitFailure: true,
  });
}
