import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from '../fixtures/webgl-electron';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { _electron, expect, type ElectronApplication, type Page } from '@playwright/test';

import { fixturePath, type TestWorkspace } from '../fixtures/git-workspace';

import { snapshotDirectory } from './fixtures';

import { frameAssemblyLocus } from './pileup-payload';

export const PUC19_LENGTH_BP = 2_686;
export const PUC19_CONTIG = 'puc19';
export const READ_START_BP = 650;
export const READ_COUNT = 32;
export const READ_LENGTH_BP = 100;

export interface JourneyApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userData: string;
  readonly referenceCacheRoot: string;
}

interface RawReferenceFixture {
  readonly directory: string;
  readonly fastaPath: string;
  readonly gff3Path: string;
  readonly initialDirectorySnapshot: Readonly<Record<string, string>>;
}

export function requireRuntimePrerequisites(): void {
  try {
    execFileSync('samtools', ['--version'], { stdio: 'ignore' });
  } catch {
    throw new Error('WAYPOINT_CUSTOM_REFERENCE_PILEUP_E2E requires samtools on PATH.');
  }
  for (const fixture of [
    fixturePath('puc19IndexedDir'),
    join(fixturePath('puc19IndexedDir'), 'pUC19.fa'),
    join(fixturePath('puc19IndexedDir'), 'pUC19.gff3.gz'),
  ]) {
    if (!existsSync(fixture)) {
      throw new Error(`Required hydrated pUC19 fixture is missing: ${fixture}`);
    }
  }
}

export function createRawReferenceFixture(workspaceRoot: string): RawReferenceFixture {
  const directory = join(workspaceRoot, 'raw-reference-source');
  mkdirSync(directory, { recursive: false });
  const fastaPath = join(directory, 'pUC19.fa');
  const gff3Path = join(directory, 'pUC19.gff3');
  const indexedFixtureRoot = fixturePath('puc19IndexedDir');
  copyFileSync(join(indexedFixtureRoot, 'pUC19.fa'), fastaPath);
  writeFileSync(gff3Path, gunzipSync(readFileSync(join(indexedFixtureRoot, 'pUC19.gff3.gz'))));

  const initialDirectorySnapshot = snapshotDirectory(directory);
  expect(Object.keys(initialDirectorySnapshot).sort()).toEqual(['pUC19.fa', 'pUC19.gff3']);
  return { directory, fastaPath, gff3Path, initialDirectorySnapshot };
}

export async function frameReadLocus(page: Page): Promise<void> {
  await frameAssemblyLocus(page, {
    start: READ_START_BP - 150,
    end: READ_START_BP + READ_COUNT * 3 + READ_LENGTH_BP + 150,
  });
}

export async function launchJourneyApp(
  workspace: TestWorkspace,
  options: Readonly<{ userData?: string; envOverrides?: NodeJS.ProcessEnv }> = {},
  sandboxFlagFirst = false
): Promise<JourneyApp> {
  const userData =
    options.userData ??
    createWebGLUserData('custom-reference-pileup', {
      sidecarMode: 'isolated',
    });
  const referenceCacheRoot = join(userData, 'reference-assets');
  let app: ElectronApplication | null = null;
  try {
    const appArgs = [
      ELECTRON_MAIN,
      `--workspace=${workspace.dir}`,
      `--user-data-dir=${userData}`,
      '--e2e',
    ];
    const sandboxArgs = process.env.CI ? ['--no-sandbox'] : [];
    app = await _electron.launch({
      args: sandboxFlagFirst ? [...sandboxArgs, ...appArgs] : [...appArgs, ...sandboxArgs],
      env: {
        ...createWebGLElectronEnv(),
        DNAFORGE_REFERENCE_ASSET_ROOT: referenceCacheRoot,
        ...options.envOverrides,
      },
      timeout: 30_000,
    });
    const page = await app.firstWindow();
    await prepareWebGLPage(page);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1680, 1200);
    });

    await page.waitForFunction(
      () =>
        typeof (
          window as unknown as {
            __test?: { mountFolderInPlace?: unknown };
          }
        ).__test?.mountFolderInPlace === 'function',
      null,
      { timeout: 30_000 }
    );
    await page.evaluate(async (workspaceRoot) => {
      const bridge = (
        window as unknown as {
          __test: { mountFolderInPlace: (path: string) => Promise<void> };
        }
      ).__test;
      await bridge.mountFolderInPlace(workspaceRoot);
    }, workspace.dir);
    await page.waitForFunction(
      (workspaceRoot) =>
        (
          window as unknown as {
            __test?: { getWorkspaceRootPaths?: () => string[] };
          }
        ).__test
          ?.getWorkspaceRootPaths?.()
          .includes(workspaceRoot) ?? false,
      workspace.dir,
      { timeout: 30_000 }
    );

    await page.evaluate(() => {
      const runtime = window as unknown as {
        __webglExposeForTests?: boolean;
        __webglTraceStart?: () => unknown;
      };
      runtime.__webglExposeForTests = true;
      runtime.__webglTraceStart?.();
    });
    return { app, page, userData, referenceCacheRoot };
  } catch (error) {
    await cleanupWebGLElectron(app, userData);
    throw error;
  }
}
