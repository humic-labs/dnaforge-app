import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  cpSync,
  copyFileSync,
  constants,
  closeSync,
  openSync,
  readSync,
  readFileSync,
  rmSync,
  existsSync,
  statSync,
  lstatSync,
} from 'fs';
import { join, basename } from 'path';
import { homedir } from 'os';
import { execFileSync, execSync } from 'child_process';

const TEST_TMP_DIR = join(homedir(), '.waypoint-test');
mkdirSync(TEST_TMP_DIR, { recursive: true });

export interface TestWorkspace {
  dir: string;

  gbFile: string;
  primaryCoordinateDigest?: string;

  files: string[];

  git: (args: string) => string;
  commit: (message: string, ...addArgs: string[]) => void;

  editFile: (content: string) => void;

  readFile: () => string;

  cleanup: () => void;
}

const FIXTURES_DIR = join(__dirname, '../../../test-fixtures');

export const FIXTURE_FILES = {
  paperProtocolPdf: 'documents/paper-protocol-synthetic.pdf',

  paperReferenceGraphPdf: 'documents/paper-reference-graph-synthetic.pdf',

  smallCircular: 'sequences/circular/pUC19.gb',

  zoomLaneMorphCircular: 'sequences/circular/zoom-lane-morph-synthetic.gb',

  s288cBenchlingChromosome: 'genomes/yeast-S288C/S288C_chromosome_I.gb',

  largeCircular: 'sequences/circular/perf-medium-synthetic.gb',

  mg1655Complete: 'sequences/circular/ecoli-mg1655-complete.gb',

  homingEndoTargets: 'sequences/circular/homing-endo-targets-synthetic.gb',

  circularOriginSpanningCDS: 'sequences/circular/origin-spanning-synthetic.gb',

  circularOriginSpanningSplicedCDS: 'sequences/circular/origin-spanning-spliced-synthetic.gb',

  linearReference: 'sequences/linear/ecoli-mg1655-region.gb',

  mg1655AtpG: 'sequences/linear/mg1655-atpG-reference.gb',

  mg1655AtpD: 'sequences/linear/mg1655-atpD-reference.gb',

  mg1655AtpE: 'sequences/linear/mg1655-atpE-reference.gb',
  sfgfpMrna: 'sequences/linear/sfgfp-mrna-synthetic.gb',

  yeastChrIVGbff: 'genomes/yeast-chrIV/chrIV.gbff',

  alignmentRef: 'alignments/ecoli-region-variants/reference.gb',

  yeastChrIVCram: 'alignments/yeast-chriv-cram/reads.cram',

  yeastChrIVCrai: 'alignments/yeast-chriv-cram/reads.cram.crai',

  variant1: 'alignments/ecoli-region-variants/variant1.fasta',

  variant2: 'alignments/ecoli-region-variants/variant2.fasta',

  variant3: 'alignments/ecoli-region-variants/variant3.fasta',

  variant4: 'alignments/ecoli-region-variants/variant4.fasta',

  variant5: 'alignments/ecoli-region-variants/variant5.fasta',

  multiXrefThrL: 'sequences/linear/mg1655-thrL-multi-xref-synthetic.gb',

  linearSfgfpCds: 'sequences/linear/sfgfp-cds.gb',

  structureMg1655MioC: 'sequences/linear/structure-mg1655-mioc-ape-label.gb',

  structureS288cSeo1: 'sequences/linear/structure-s288c-seo1-ape-label.gb',

  puc19IndexedDir: 'indexed/pUC19',

  yeastChrIVIndexedDir: 'indexed/yeast-chrIV',

  structureS288cVps8: 'sequences/linear/structure-s288c-vps8-ape-label.gb',

  structureSynechococcusA0A0H3JZA8: 'sequences/linear/structure-synechococcus-a0a0h3jza8-trembl.gb',

  structureInternalStop: 'sequences/linear/structure-internal-stop-synthetic.gb',

  molecular1urnCif: 'molecular-data/1URN.cif',
  structure1fs0Pdb: 'structure-complexes/rcsb/1FS0.pdb',

  structure1fs0Cif: 'structure-complexes/rcsb/1FS0.cif',

  structure1fs0Bcif: 'structure-complexes/rcsb/1FS0.bcif',

  structure1bnaPdb: 'structure-complexes/rcsb/1BNA.pdb',

  codePython: 'code/example.py',

  codeTypeScript: 'code/example.ts',

  codeTsx: 'code/example.tsx',

  codeJavaScript: 'code/example.js',

  codeJson: 'code/config.json',

  codeMarkdown: 'code/example.md',

  codeShell: 'code/script.sh',

  codePlaintext: 'code/notes.txt',

  codeHtml: 'code/report.html',

  sampleImagePng: 'images/sample.png',

  sampleImageJpg: 'images/sample.jpg',

  sampleImageSvg: 'images/sample.svg',

  codeBinary: 'code/binary.bin',

  codePythonLarge: 'code/large-module.py',
} as const;

export type FixtureKey = keyof typeof FIXTURE_FILES;

const GIT_LFS_POINTER_HEADER = 'version https://git-lfs.github.com/spec/v1';

export function assertFixtureHydrated(fixture: FixtureKey, sourcePath: string): void {
  if (!statSync(sourcePath).isFile()) return;
  const handle = openSync(sourcePath, 'r');
  try {
    const buffer = Buffer.alloc(256);
    const bytesRead = readSync(handle, buffer, 0, buffer.length, 0);
    if (!buffer.subarray(0, bytesRead).toString('utf8').startsWith(GIT_LFS_POINTER_HEADER)) return;
  } finally {
    closeSync(handle);
  }
  throw new Error(
    `Fixture "${fixture}" is an unhydrated Git LFS pointer at ${sourcePath}. ` +
      `Hydrate it before running this test (local: git lfs pull --include="test-fixtures/${FIXTURE_FILES[fixture]}").`
  );
}

export function fixturePath(fixture: FixtureKey): string {
  return join(FIXTURES_DIR, FIXTURE_FILES[fixture]);
}

export function materializeFixtureFile(fixture: FixtureKey, destPath: string): void {
  const sourcePath = fixturePath(fixture);
  assertFixtureHydrated(fixture, sourcePath);
  try {
    copyFileSync(sourcePath, destPath, constants.COPYFILE_FICLONE);
  } catch {
    copyFileSync(sourcePath, destPath);
  }
}

function workspaceGit(cwd: string) {
  const options = { cwd, encoding: 'utf8', stdio: 'pipe' } as const;
  function git(args: string | readonly string[]): string {
    try {
      const output = typeof args === 'string'
        ? execSync(`git ${args}`, options)
        : execFileSync('git', args, options);
      return output.trim();
    } catch (err: unknown) {
      const e = err as { stderr?: Buffer };
      if (e.stderr?.toString().includes('does not have any commits')) return '';
      throw err;
    }
  }
  function commit(message: string, ...addArgs: string[]): void {
    git(['add', ...(addArgs.length ? addArgs : ['.'])]);
    git(['commit', '-m', message]);
  }
  return { git, commit };
}

export interface TestWorkspaceOptions {
  name?: string;
  onAllocated?: (path: string) => void;
  fixture?: FixtureKey;
  additionalFiles?: FixtureKey[];
  empty?: boolean;
}

export function createTestWorkspace(options?: TestWorkspaceOptions): TestWorkspace {
  const { name, fixture = 'smallCircular', additionalFiles = [] } = options ?? {};

  const dir = mkdtempSync(join(TEST_TMP_DIR, `waypoint-e2e-${name ?? 'test'}-`));
  const identity = lstatSync(dir);
  if (
    !identity.isDirectory() ||
    identity.isSymbolicLink() ||
    (process.platform !== 'win32' &&
      (typeof process.getuid !== 'function' || identity.uid !== process.getuid()))
  ) {
    throw new Error('Allocated workspace is not an owned directory; retain exact path.');
  }
  options?.onAllocated?.(dir);

  const current = lstatSync(dir);
  if (
    !current.isDirectory() ||
    current.isSymbolicLink() ||
    current.uid !== identity.uid ||
    current.dev !== identity.dev ||
    current.ino !== identity.ino ||
    current.mode !== identity.mode
  ) {
    throw new Error('Allocated workspace identity changed before fixture writes.');
  }
  const { git, commit } = workspaceGit(dir);
  const copiedFiles: string[] = [];

  const primarySrc = join(FIXTURES_DIR, FIXTURE_FILES[fixture]);
  const primaryName = basename(FIXTURE_FILES[fixture]);
  const gbFile = join(dir, primaryName);
  if (!options?.empty) {
    if (!existsSync(primarySrc)) {
      throw new Error(`Fixture file not found: ${primarySrc}. Run from monorepo root.`);
    }
    assertFixtureHydrated(fixture, primarySrc);
    cpSync(primarySrc, gbFile);
    copiedFiles.push(gbFile);
  }

  for (const key of additionalFiles) {
    const src = join(FIXTURES_DIR, FIXTURE_FILES[key]);
    if (!existsSync(src)) {
      throw new Error(`Fixture file not found: ${src}`);
    }
    assertFixtureHydrated(key, src);
    const dest = join(dir, basename(FIXTURE_FILES[key]));
    cpSync(src, dest);
    copiedFiles.push(dest);
  }

  git('init');
  git('config --local core.autocrlf false');
  git('config user.email "test@waypoint.dev"');
  git('config user.name "DNAForge Test"');
  git('add .');
  git('commit --allow-empty -m "Initial version"');

  const workspace: TestWorkspace = {
    dir,
    gbFile,
    files: copiedFiles,
    git,
    commit,
    editFile: (content: string) => writeFileSync(workspace.gbFile, content),
    readFile: () => readFileSync(workspace.gbFile, 'utf-8'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
  return workspace;
}

export function workspaceFixture(
  options: TestWorkspaceOptions,
  prepare?: (workspace: TestWorkspace) => void | Promise<void>
) {
  // eslint-disable-next-line no-empty-pattern
  return async ({}, use: (workspace: TestWorkspace) => Promise<void>) => {
    const workspace = createTestWorkspace(options);
    try {
      if (prepare) await prepare(workspace);
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  };
}

export function createStagedWorkspace(options?: {
  name?: string;
  fixture?: FixtureKey;
}): TestWorkspace {
  const { name, fixture = 'smallCircular' } = options ?? {};
  const dir = mkdtempSync(join(TEST_TMP_DIR, `waypoint-e2e-${name ?? 'staged'}-`));
  const { git, commit } = workspaceGit(dir);

  const primarySrc = join(FIXTURES_DIR, FIXTURE_FILES[fixture]);
  if (!existsSync(primarySrc)) {
    throw new Error(`Fixture file not found: ${primarySrc}`);
  }
  assertFixtureHydrated(fixture, primarySrc);
  const primaryName = basename(FIXTURE_FILES[fixture]);
  const gbFile = join(dir, primaryName);
  cpSync(primarySrc, gbFile);

  git('init');
  git('config user.email "test@waypoint.dev"');
  git('config user.name "DNAForge Test"');

  writeFileSync(join(dir, '.gitkeep'), '');
  git('add .gitkeep');
  git('commit -m "init"');
  git(`add "${gbFile}"`);

  return {
    dir,
    gbFile,
    files: [gbFile],
    git,
    commit,
    editFile: (content: string) => writeFileSync(gbFile, content),
    readFile: () => readFileSync(gbFile, 'utf-8'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
