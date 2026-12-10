// @electron-lane linux
import { execFileSync } from 'node:child_process';

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';

import { dirname, isAbsolute, join } from 'node:path';

import { gunzipSync } from 'node:zlib';

import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { createTestWorkspace, fixturePath, type TestWorkspace } from './fixtures/git-workspace';

import {
  createFakeSshBoundary,
  fakeSshProcessHasExited,
  readFakeSshProcesses,
  readFakeSshForwards,
} from './fixtures/fake-ssh-boundary';

import {
  loopbackPortIsReleased,
  processLoopbackListenerUrls,
} from './fixtures/loopback-port-state';

import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';

import { createUnindexedBamFixture, snapshotDirectory } from './custom-reference-import/fixtures';

import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

import {
  frameAssemblyLocus,
  isPositiveCoverageAndExactReads,
  readPileupTruth,
} from './custom-reference-import/pileup-payload';

import { API_DIR } from './helpers/electron-application-paths';
import { waitForViewerAlive } from './indexed-view/harness';

const PUC19_LENGTH_BP = 2686;

const PUC19_CONTIG = 'puc19';

const READ_START_BP = 650;

const READ_COUNT = 32;

const READ_LENGTH_BP = 100;

interface RawReferenceFixture {
  readonly directory: string;
  readonly fastaPath: string;
  readonly gff3Path: string;
  readonly initialDirectorySnapshot: Readonly<Record<string, string>>;
}

interface JourneyApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userData: string;
  readonly referenceCacheRoot: string;
}

interface RemotePileupLane {
  readonly trackId: string;
  readonly bamUrl: string;
  readonly indexPath: string;
  readonly sessionId: string | null;
  readonly locator: {
    readonly contract: string;
    readonly endpointId: string;
    readonly target: string;
    readonly alignmentPath: string;
    readonly indexPath: string;
  };
}

function requireRuntimePrerequisites(): void {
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

function createRawReferenceFixture(workspaceRoot: string): RawReferenceFixture {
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

async function launchJourneyApp(
  workspace: TestWorkspace,
  options: Readonly<{
    userData?: string;
    envOverrides?: NodeJS.ProcessEnv;
  }> = {}
): Promise<JourneyApp> {
  const userData =
    options.userData ??
    createWebGLUserData('custom-reference-pileup', {
      sidecarMode: 'isolated',
    });
  const referenceCacheRoot = join(userData, 'reference-assets');
  let app: ElectronApplication | null = null;
  try {
    app = await _electron.launch({
      args: [
        ...(process.env.CI ? ['--no-sandbox'] : []),
        ELECTRON_MAIN,
        `--workspace=${workspace.dir}`,
        `--user-data-dir=${userData}`,
        '--e2e',
      ],
      env: {
        ...createWebGLElectronEnv(),
        DNAFORGE_REFERENCE_ASSET_ROOT: referenceCacheRoot,
        ...options.envOverrides,
      },
      timeout: 30000,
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
            __test?: {
              mountFolderInPlace?: unknown;
            };
          }
        ).__test?.mountFolderInPlace === 'function',
      null,
      { timeout: 30000 }
    );
    await page.evaluate(async (workspaceRoot) => {
      const bridge = (
        window as unknown as {
          __test: {
            mountFolderInPlace: (path: string) => Promise<void>;
          };
        }
      ).__test;
      await bridge.mountFolderInPlace(workspaceRoot);
    }, workspace.dir);
    await page.waitForFunction(
      (workspaceRoot) =>
        (
          window as unknown as {
            __test?: {
              getWorkspaceRootPaths?: () => string[];
            };
          }
        ).__test
          ?.getWorkspaceRootPaths?.()
          .includes(workspaceRoot) ?? false,
      workspace.dir,
      { timeout: 30000 }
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

async function frameReadLocus(page: Page): Promise<void> {
  await frameAssemblyLocus(page, {
    start: READ_START_BP - 150,
    end: READ_START_BP + READ_COUNT * 3 + READ_LENGTH_BP + 150,
  });
}

async function readRemotePileupLane(
  page: Page,
  alignmentPath: string,
  target?: string
): Promise<RemotePileupLane | null> {
  return page.evaluate(
    ({ expectedAlignmentPath, expectedTarget }) => {
      const store = (
        window as unknown as {
          __laneContractStore?: {
            getState: () => {
              lanesByOwnerId: Record<
                string,
                Array<{
                  visible: boolean;
                  dataset: {
                    trackId: string;
                    source?: {
                      bamPath?: string;
                      indexPath?: string;
                      remote?: {
                        sessionId?: string;
                        locator?: {
                          contract: string;
                          endpointId: string;
                          target: string;
                          alignmentPath: string;
                          indexPath: string;
                        };
                      };
                    };
                  };
                }>
              >;
            };
          };
        }
      ).__laneContractStore;
      if (!store) return null;
      for (const lanes of Object.values(store.getState().lanesByOwnerId)) {
        const lane = lanes.find(
          (candidate) =>
            candidate.visible &&
            candidate.dataset.source?.remote?.locator?.alignmentPath === expectedAlignmentPath &&
            (!expectedTarget || candidate.dataset.source.remote.locator.target === expectedTarget)
        );
        const source = lane?.dataset.source;
        const locator = source?.remote?.locator;
        if (lane && source?.bamPath && source.indexPath && locator) {
          return {
            trackId: lane.dataset.trackId,
            bamUrl: source.bamPath,
            indexPath: source.indexPath,
            sessionId: source.remote?.sessionId ?? null,
            locator,
          };
        }
      }
      return null;
    },
    { expectedAlignmentPath: alignmentPath, expectedTarget: target }
  );
}

async function countRemotePileupLanes(page: Page): Promise<number> {
  return page.evaluate(() => {
    const store = (
      window as unknown as {
        __laneContractStore?: {
          getState: () => {
            lanesByOwnerId: Record<
              string,
              Array<{
                visible: boolean;
                dataset: {
                  source?: {
                    remote?: unknown;
                  };
                };
              }>
            >;
          };
        };
      }
    ).__laneContractStore;
    if (!store) return 0;
    return Object.values(store.getState().lanesByOwnerId)
      .flat()
      .filter((lane) => lane.visible && lane.dataset.source?.remote).length;
  });
}

// eslint-disable-next-line no-empty-pattern
test('tests, browses, restores, repairs, and hands off external authentication through the SSH process boundary', async ({}) => {
  test.setTimeout(4 * 60000);
  requireRuntimePrerequisites();
  const unintendedSidecarIndex = join(API_DIR, 'alignment.bam.bai');
  expect(existsSync(unintendedSidecarIndex)).toBe(false);
  const workspace = createTestWorkspace({ name: 'remote-ssh-pileup' });
  const rawReference = createRawReferenceFixture(workspace.dir);
  const remoteBam = createUnindexedBamFixture({
    workspaceRoot: workspace.dir,
    directoryName: 'remote-cluster-data',
    fileStem: 'pUC19-remote',
    contigs: [{ sourceSeqId: PUC19_CONTIG, lengthBp: PUC19_LENGTH_BP }],
    readContig: PUC19_CONTIG,
    readStartBp: READ_START_BP,
    readCount: READ_COUNT,
    readLengthBp: READ_LENGTH_BP,
  });
  const remoteIndexPath = `${remoteBam.bamPath}.bai`;
  execFileSync('samtools', ['index', '-b', remoteBam.bamPath, remoteIndexPath], {
    stdio: 'pipe',
  });
  expect(existsSync(remoteIndexPath)).toBe(true);
  const fakeSsh = createFakeSshBoundary(workspace.dir);
  let journey: JourneyApp | null = null;
  try {
    journey = await launchJourneyApp(workspace, {
      envOverrides: {
        DNAFORGE_SSH_PATH: fakeSsh.executablePath,
        DNAFORGE_FAKE_SSH_BRIDGE: fakeSsh.bridgePath,
        DNAFORGE_FAKE_SSH_LOG: fakeSsh.logPath,
        DNAFORGE_FAKE_SSH_FAIL_MARKER: fakeSsh.failureMarkerPath,
      },
    });
    const activeJourney = journey;
    await journey.page.evaluate(() => {
      const probe = window as unknown as { __retiredSshPromptReceived?: boolean };
      probe.__retiredSshPromptReceived = false;
      const unsubscribe = window.electronAPI.remoteGenomics.subscribeAuthPrompt((prompt) => {
        if (prompt.promptId !== 'retired-native-auth') return;
        probe.__retiredSshPromptReceived = true;
        unsubscribe();
      });
    });
    await journey.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('remoteGenomics:authPrompt', {
        promptId: 'retired-native-auth',
        requestId: 'retired-native-request',
        kind: 'secret',
        text: 'Verification code:',
      });
    });
    await journey.page.waitForFunction(
      () =>
        (window as unknown as { __retiredSshPromptReceived?: boolean }).__retiredSshPromptReceived
    );
    await journey.page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    await expect(journey.page.getByRole('dialog', { name: 'OpenSSH authentication' })).toHaveCount(
      0
    );
    await expect(journey.page.getByLabel('Answer', { exact: true })).toHaveCount(0);
    const pageErrors: string[] = [];
    journey.page.on('pageerror', (error) => pageErrors.push(error.message));
    await installOpenDialogQueue(journey.app, [[rawReference.directory]]);
    await journey.page.getByTestId('reference-picker-open').click();
    const referenceLibrary = journey.page.getByRole('region', {
      name: 'Reference genome library',
    });
    await expect(referenceLibrary).toBeVisible();
    await referenceLibrary.getByTestId('reference-import-custom').click();
    const addReferenceModal = journey.page.getByRole('dialog', { name: 'Add reference' });
    await expect(addReferenceModal).toBeVisible();
    await addReferenceModal.getByTestId('reference-import-browse').click();
    const indexedTab = journey.page.getByTestId('indexed-genome-tab');
    const importError = journey.page.getByTestId('reference-import-error');
    await expect
      .poll(
        async () => {
          if (await indexedTab.isVisible().catch(() => false)) return 'ready';
          if (await importError.isVisible().catch(() => false)) {
            return `error:${(await importError.textContent())?.trim() ?? 'unknown'}`;
          }
          return 'preparing';
        },
        {
          timeout: 120000,
          intervals: [100, 250, 500],
          message: 'waiting for the pUC19 reference needed by the remote BAM journey',
        }
      )
      .toBe('ready');
    await expect(journey.page.getByTestId('indexed-genome-identity')).toContainText('pUC19', {
      timeout: 60000,
    });
    expect(await waitForViewerAlive(journey.page, 60000)).toBe(true);
    await journey.page.evaluate(() => {
      (
        window as unknown as {
          __e2e119ExposePileupRows?: boolean;
        }
      ).__e2e119ExposePileupRows = true;
    });
    await journey.page.getByTestId('track-gutter-add').first().click();
    let dataDialog = journey.page.getByRole('dialog', { name: 'Add data' });
    await expect(dataDialog).toBeVisible();
    await dataDialog.getByRole('tab', { name: 'Remote cluster' }).click();
    await dataDialog.getByRole('textbox', { name: 'SSH target' }).fill('python-unavailable-hpc');
    await dataDialog.getByRole('button', { name: 'Manage Remote hosts', exact: true }).click();
    await expect(dataDialog).toHaveCount(0);
    await expect(journey.page.getByRole('heading', { name: 'Remote hosts' })).toBeVisible();
    await expect(journey.page.getByLabel('SSH host', { exact: true })).toHaveValue(
      'python-unavailable-hpc'
    );
    expect(
      existsSync(fakeSsh.logPath),
      'managing a host must not start a file or login session'
    ).toBe(false);
    await journey.page.getByTestId('files-button').click();
    await journey.page.getByTestId('track-gutter-add').first().click();
    dataDialog = journey.page.getByRole('dialog', { name: 'Add data' });
    await expect(dataDialog).toBeVisible();
    await dataDialog.getByRole('tab', { name: 'Remote cluster' }).click();
    await dataDialog.getByRole('textbox', { name: 'SSH target' }).fill('python-unavailable-hpc');
    const copiedCommand = 'ssh "python-unavailable-hpc"';
    const clipboardBefore = await journey.app.evaluate(({ clipboard }) => clipboard.readText());
    try {
      await dataDialog.getByText('Ordinary SSH command', { exact: true }).click();
      await dataDialog.getByRole('button', { name: 'Copy SSH command' }).click();
      await expect(dataDialog.getByRole('status')).toContainText('SSH command copied');
      await expect
        .poll(() =>
          activeJourney.app.evaluate(
            async ({ clipboard }, expected) => (await clipboard.readText()) === expected,
            copiedCommand
          )
        )
        .toBe(true);
      expect(existsSync(fakeSsh.logPath), 'copying must not launch an SSH process').toBe(false);
    } finally {
      await journey.app.evaluate(
        async ({ clipboard }, { previous, expected }) => {
          if ((await clipboard.readText()) === expected) await clipboard.writeText(previous);
        },
        { previous: clipboardBefore, expected: copiedCommand }
      );
    }
    await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
    await expect(dataDialog.getByRole('alert')).toContainText('does not provide Python 3');
    await expect(dataDialog.getByRole('button', { name: 'Copy SSH command' })).toBeEnabled();
    await expect(dataDialog.getByTestId('remote-directory-browser')).toHaveCount(0);
    await expect(
      dataDialog.getByRole('status').filter({ hasText: 'File access verified' })
    ).toHaveCount(0);
    await dataDialog.getByRole('textbox', { name: 'SSH target' }).fill('forward-denied-hpc');
    await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
    await expect(dataDialog.getByRole('alert')).toContainText('forward');
    await expect(dataDialog.getByRole('button', { name: 'Copy SSH command' })).toBeEnabled();
    const deniedForwardProcess = readFakeSshProcesses(fakeSsh.logPath, 'forward-denied-hpc')[0];
    await expect.poll(() => fakeSshProcessHasExited(deniedForwardProcess.pid)).toBe(true);
    await expect(dataDialog.getByTestId('remote-directory-browser')).toHaveCount(0);
    await dataDialog.getByRole('textbox', { name: 'SSH target' }).fill('silent-hpc');
    await dataDialog
      .getByRole('textbox', { name: 'Remote alignment path' })
      .fill(remoteBam.bamPath);
    await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
    await expect
      .poll(() =>
        existsSync(fakeSsh.logPath) ? readFakeSshProcesses(fakeSsh.logPath, 'silent-hpc').length : 0
      )
      .toBe(1);
    const silentTest = readFakeSshProcesses(fakeSsh.logPath, 'silent-hpc')[0];
    const silentControl = / -S ([^ ]+) -o ControlMaster=yes/u.exec(silentTest.args)?.[1];
    expect(silentControl).toBeDefined();
    expect(existsSync(dirname(silentControl!))).toBe(true);
    await expect(dataDialog.getByRole('button', { name: 'Connect and attach' })).toBeDisabled();
    await dataDialog.getByRole('button', { name: 'Cancel file browser connection' }).click();
    await expect(dataDialog.getByRole('status')).toContainText(
      'File browser connection cancelled.'
    );
    await expect.poll(() => fakeSshProcessHasExited(silentTest.pid)).toBe(true);
    await expect.poll(() => existsSync(dirname(silentControl!))).toBe(false);
    await expect(dataDialog.getByTestId('remote-directory-browser')).toHaveCount(0);
    await expect(dataDialog.getByRole('textbox', { name: 'Remote alignment path' })).toHaveValue(
      remoteBam.bamPath
    );
    await dataDialog.getByRole('button', { name: 'Connect and attach' }).click();
    await expect.poll(() => readFakeSshProcesses(fakeSsh.logPath, 'silent-hpc').length).toBe(2);
    const silentAttach = readFakeSshProcesses(fakeSsh.logPath, 'silent-hpc')[1];
    await expect(dataDialog.getByRole('textbox', { name: 'SSH target' })).toBeDisabled();
    await dataDialog.getByRole('button', { name: 'Cancel connection', exact: true }).click();
    await expect(dataDialog.getByTestId('add-bam-track-notice')).toContainText('cancelled');
    await expect.poll(() => fakeSshProcessHasExited(silentAttach.pid)).toBe(true);
    expect(await countRemotePileupLanes(journey.page)).toBe(0);
    await expect(
      dataDialog.getByRole('button', { name: 'Connect file browser', exact: true })
    ).toBeEnabled();
    await expect(dataDialog.getByRole('textbox', { name: 'Remote alignment path' })).toHaveValue(
      remoteBam.bamPath
    );
    await dataDialog.getByRole('textbox', { name: 'SSH target' }).fill('fake-hpc');
    await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
    await expect(dataDialog.getByRole('status')).toContainText(
      'SSH forwarding and Python 3 were verified'
    );
    await expect(
      dataDialog.getByRole('button', { name: 'Connect file browser', exact: true })
    ).toBeEnabled();
    const namedEndpoint = (
      await journey.page.evaluate(() => window.electronAPI.remoteGenomics.listEndpoints())
    ).find((endpoint) => endpoint.target === 'fake-hpc');
    if (!namedEndpoint) throw new Error('The tested fake-hpc endpoint was not recorded.');
    await dataDialog.getByRole('button', { name: 'Rename fake-hpc', exact: true }).click();
    await dataDialog.getByRole('textbox', { name: 'Connection name' }).fill('Lab cluster µ');
    await dataDialog.getByRole('button', { name: 'Save connection name', exact: true }).click();
    await expect(
      dataDialog.getByRole('button', { name: 'Lab cluster µ fake-hpc', exact: true })
    ).toBeVisible();
    await dataDialog
      .getByRole('textbox', { name: 'Remote directory' })
      .fill(dirname(remoteBam.bamPath));
    await dataDialog.getByRole('button', { name: 'Open folder', exact: true }).click();
    await dataDialog.getByRole('button', { name: 'Use alignment pUC19-remote.bam' }).click();
    await dataDialog.getByRole('button', { name: 'Use index pUC19-remote.bam.bai' }).click();
    await expect(dataDialog.getByRole('textbox', { name: 'Remote alignment path' })).toHaveValue(
      remoteBam.bamPath
    );
    await expect(dataDialog.getByRole('textbox', { name: 'Remote index path' })).toHaveValue(
      remoteIndexPath
    );
    await dataDialog.getByRole('button', { name: 'Connect and attach' }).click();
    await expect(dataDialog.getByTestId('add-bam-track-notice')).toContainText(
      'Streaming pUC19-remote.bam from Lab cluster µ',
      { timeout: 60000 }
    );
    await expect
      .poll(
        async () =>
          (await readRemotePileupLane(activeJourney.page, remoteBam.bamPath))?.sessionId ?? null,
        {
          timeout: 30000,
          message: 'waiting for an admitted SSH lease on the BAM lane',
        }
      )
      .not.toBeNull();
    const firstLane = await readRemotePileupLane(activeJourney.page, remoteBam.bamPath);
    if (!firstLane?.sessionId) {
      throw new Error(`Remote BAM lane has no live SSH session: ${JSON.stringify(firstLane)}`);
    }
    expect(firstLane.bamUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\//u);
    expect(isAbsolute(firstLane.indexPath)).toBe(true);
    expect(firstLane.indexPath).not.toMatch(/^https?:/u);
    expect(existsSync(firstLane.indexPath)).toBe(true);
    const firstSshInvocation = readFakeSshProcesses(fakeSsh.logPath, 'fake-hpc')[0].args;
    expect(firstSshInvocation).toMatch(
      /^-T -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=2 -o ClearAllForwardings=yes -S \/tmp\/dfs-ctrl-[^ /]+\/control -o ControlMaster=yes -o ControlPersist=no fake-hpc python3 -u -$/u
    );
    expect(readFakeSshForwards(fakeSsh.logPath, 'fake-hpc')).toHaveLength(2);
    expect(firstLane.locator).toMatchObject({
      contract: 'remote-alignment-locator.v1',
      target: 'fake-hpc',
      alignmentPath: remoteBam.bamPath,
      indexPath: remoteIndexPath,
    });
    await dataDialog.getByRole('button', { name: 'Disconnect file browser' }).click();
    await expect(dataDialog.getByTestId('remote-directory-browser')).toHaveCount(0);
    expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(firstLane);
    expect(
      fakeSshProcessHasExited(readFakeSshProcesses(fakeSsh.logPath, 'fake-hpc')[0].pid),
      'the attached track still owns the shared master'
    ).toBe(false);
    await dataDialog.getByRole('button', { name: 'Close data picker' }).click();
    await frameReadLocus(journey.page);
    await expect
      .poll(
        async () =>
          isPositiveCoverageAndExactReads(
            await readPileupTruth(activeJourney.page, firstLane.trackId),
            READ_COUNT
          ),
        {
          timeout: 90000,
          intervals: [250, 500, 1000],
          message: 'waiting for the SSH-streamed BAM to paint its exact read pileup',
        }
      )
      .toBe(true);

    await journey.page.getByTestId('track-gutter-add').first().click();
    dataDialog = journey.page.getByRole('dialog', { name: 'Add data' });
    await dataDialog.getByRole('tab', { name: 'Remote cluster' }).click();
    await dataDialog.getByRole('button', { name: 'Rename Lab cluster µ', exact: true }).click();
    await dataDialog.getByRole('textbox', { name: 'Connection name' }).fill('Reads archive µ');
    await dataDialog.getByRole('button', { name: 'Save connection name', exact: true }).click();
    await dataDialog.getByRole('button', { name: 'Reads archive µ fake-hpc', exact: true }).click();
    await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
    await expect(
      dataDialog.getByRole('button', { name: 'Connect file browser', exact: true })
    ).toBeEnabled();
    await dataDialog
      .getByRole('textbox', { name: 'Remote alignment path' })
      .fill(remoteBam.bamPath);
    await dataDialog.getByRole('textbox', { name: 'Remote index path' }).fill(remoteIndexPath);
    await dataDialog.getByRole('button', { name: 'Connect and attach' }).click();
    await expect(dataDialog.getByTestId('add-bam-track-notice')).toContainText('already attached');
    const retainedProfile = (
      await journey.page.evaluate(() => window.electronAPI.remoteGenomics.listEndpoints())
    ).find((endpoint) => endpoint.target === 'fake-hpc');
    expect(retainedProfile).toMatchObject({
      endpointId: namedEndpoint.endpointId,
      target: 'fake-hpc',
      displayName: 'Reads archive µ',
    });
    expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(firstLane);
    expect(await countRemotePileupLanes(journey.page)).toBe(1);
    await dataDialog.getByRole('button', { name: 'Forget Reads archive µ', exact: true }).click();
    await dataDialog.getByRole('button', { name: 'Keep recent connection', exact: true }).click();
    await expect(
      dataDialog.getByRole('button', { name: 'Reads archive µ fake-hpc', exact: true })
    ).toBeVisible();
    await dataDialog.getByRole('button', { name: 'Forget Reads archive µ', exact: true }).click();
    await dataDialog.getByRole('button', { name: 'Forget recent connection', exact: true }).click();
    await expect(
      dataDialog.getByRole('button', { name: 'Reads archive µ fake-hpc', exact: true })
    ).toHaveCount(0);
    expect(
      (await journey.page.evaluate(() => window.electronAPI.remoteGenomics.listEndpoints())).some(
        (endpoint) => endpoint.target === 'fake-hpc'
      )
    ).toBe(false);
    expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(firstLane);
    expect(existsSync(firstLane.indexPath)).toBe(true);
    const browserProcess = readFakeSshProcesses(fakeSsh.logPath, 'fake-hpc').at(-1);
    if (!browserProcess) throw new Error('The file browser did not start an owned SSH process.');
    const browserControl = / -S ([^ ]+) -o ControlMaster=yes/u.exec(browserProcess.args)?.[1];
    if (!browserControl) throw new Error('The file browser did not own an OpenSSH control path.');
    await dataDialog.getByRole('button', { name: 'Disconnect file browser' }).click();
    await expect(
      dataDialog.getByRole('status').filter({ hasText: 'File browser disconnected' })
    ).toBeVisible();
    await expect(dataDialog.getByTestId('remote-directory-browser')).toHaveCount(0);
    await expect.poll(() => fakeSshProcessHasExited(browserProcess.pid)).toBe(true);
    await expect.poll(() => existsSync(dirname(browserControl))).toBe(false);
    await expect(dataDialog.getByRole('textbox', { name: 'Remote alignment path' })).toHaveValue(
      remoteBam.bamPath
    );
    await expect(dataDialog.getByRole('textbox', { name: 'Remote index path' })).toHaveValue(
      remoteIndexPath
    );
    expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(firstLane);
    expect(existsSync(firstLane.indexPath)).toBe(true);
    await dataDialog.getByRole('button', { name: 'Close data picker' }).click();
    await frameReadLocus(journey.page);
    await expect
      .poll(async () =>
        isPositiveCoverageAndExactReads(
          await readPileupTruth(activeJourney.page, firstLane.trackId),
          READ_COUNT
        )
      )
      .toBe(true);
    await journey.page.getByRole('button', { name: 'Save view', exact: true }).click();
    await journey.page.getByRole('textbox', { name: 'Track view name' }).fill('Remote pUC19 reads');
    await journey.page.getByRole('button', { name: 'Save Track view', exact: true }).click();
    await expect(journey.page.getByRole('textbox', { name: 'Track view name' })).toHaveCount(0);
    const savedViews = await journey.page.evaluate(() => window.electronAPI.trackViews.list());
    expect(savedViews.errors).toEqual([]);
    expect(savedViews.views).toHaveLength(1);
    const savedView = savedViews.views[0];
    const savedBam = savedView.document.bamTracks[0];
    expect(savedBam.source).toMatchObject({
      bamPath: remoteBam.bamPath,
      indexPath: remoteIndexPath,
      remote: {
        contract: 'remote-alignment-locator.v1',
        target: 'fake-hpc',
        alignmentPath: remoteBam.bamPath,
        indexPath: remoteIndexPath,
      },
    });
    const serializedView = JSON.stringify(savedView.document);
    expect(serializedView).not.toContain('127.0.0.1');
    expect(serializedView).not.toContain('sessionId');
    expect(serializedView).not.toContain('dnaforge-remote-range.v1');
    const closingTab = journey.page
      .locator('[role="tab"][aria-selected="true"]')
      .filter({ hasText: 'Remote pUC19 reads' });
    await closingTab.getByRole('button', { name: /^Close /u }).click();
    const closeConfirmation = journey.page.getByRole('dialog', {
      name: 'Do you want to save changes?',
    });
    await expect
      .poll(async () => (await closeConfirmation.isVisible()) || !(await closingTab.isVisible()), {
        message: 'closing the saved remote view must remove its tab',
      })
      .toBe(true);
    if (await closeConfirmation.isVisible()) {
      await closeConfirmation.getByRole('button', { name: "Don't Save", exact: true }).click();
    }
    await expect
      .poll(() => existsSync(firstLane.indexPath), {
        timeout: 10000,
        message: 'closing the remote track must remove its session-scoped index cache',
      })
      .toBe(false);
    if (!(await referenceLibrary.isVisible())) {
      await journey.page.getByTestId('reference-picker-open').click();
    }
    await expect(referenceLibrary).toBeVisible();
    await referenceLibrary.getByTestId(`saved-track-view-${savedView.document.id}`).click();
    await expect(journey.page.locator('[role="tab"][aria-selected="true"]')).toContainText(
      'Remote pUC19 reads'
    );
    await expect
      .poll(
        async () =>
          (await readRemotePileupLane(activeJourney.page, remoteBam.bamPath))?.sessionId ?? null,
        { timeout: 60000, message: 'waiting for the saved remote locator to reconnect' }
      )
      .not.toBeNull();
    const restoredLane = await readRemotePileupLane(activeJourney.page, remoteBam.bamPath);
    if (!restoredLane?.sessionId) {
      throw new Error(
        `Restored remote BAM lane has no live SSH session: ${JSON.stringify(restoredLane)}`
      );
    }
    expect(restoredLane.trackId).toBe(firstLane.trackId);
    expect(restoredLane.locator).toEqual(firstLane.locator);
    expect(restoredLane.sessionId).not.toBe(firstLane.sessionId);
    expect(restoredLane.indexPath).not.toBe(firstLane.indexPath);
    expect(existsSync(restoredLane.indexPath)).toBe(true);
    await expect
      .poll(
        () =>
          readFileSync(fakeSsh.logPath, 'utf8')
            .split(/\r?\n/u)
            .filter((line) => /(?:^|\s)fake-hpc(?:\s|$)/u.test(line)).length,
        { timeout: 30000, message: 'waiting for a second SSH launch during saved-view restore' }
      )
      .toBeGreaterThanOrEqual(2);
    await frameReadLocus(journey.page);
    await expect
      .poll(
        async () =>
          isPositiveCoverageAndExactReads(
            await readPileupTruth(activeJourney.page, restoredLane.trackId),
            READ_COUNT
          ),
        { timeout: 60000, message: 'waiting for the reconnected remote pileup to repaint' }
      )
      .toBe(true);
    await journey.page
      .getByRole('button', { name: /^Connection details for /u })
      .first()
      .click();
    const details = journey.page.getByRole('dialog', { name: /^Connection details for /u });
    await expect(details).toContainText(remoteBam.bamPath);

    const invocationsBeforeInterruption = readFileSync(fakeSsh.logPath, 'utf8').split(/\r?\n/u);
    const ownedSshPid = invocationsBeforeInterruption
      .flatMap((line, index) => {
        if (!/^-T .* fake-hpc python3 -u -$/u.test(line)) return [];
        const pidLine = invocationsBeforeInterruption[index + 1];
        const pid = /^DNAFORGE_FAKE_SSH_PID (\d+)$/u.exec(pidLine ?? '')?.[1];
        return pid ? [Number(pid)] : [];
      })
      .at(-1);
    expect(ownedSshPid).toBeGreaterThan(1);
    writeFileSync(fakeSsh.failureMarkerPath, 'deny replacement authentication', 'utf8');
    process.kill(ownedSshPid!, 'SIGTERM');
    await expect(details.getByRole('status').first()).toContainText('Authentication needed');
    const blockedInvocations = readFileSync(fakeSsh.logPath, 'utf8');
    const blockedStatuses = await journey.page.evaluate(() =>
      window.electronAPI.remoteGenomics.listStatuses()
    );
    expect(blockedStatuses).toHaveLength(1);
    expect(blockedStatuses[0]).toMatchObject({
      state: 'needs-authentication',
      transportGeneration: 1,
      lastFailure: { code: 'authentication-required' },
    });
    const blockedRanges = await Promise.all(
      [0, 32, 64].map(async (start) => {
        const response = await journey.page.request.get(restoredLane.bamUrl, {
          headers: { Range: `bytes=${start}-${start + 15}` },
        });
        await response.body();
        return response.status();
      })
    );
    expect(blockedRanges).toEqual([503, 503, 503]);
    await details.getByRole('button', { name: 'Close connection details' }).click();
    await frameReadLocus(journey.page);
    await journey.page
      .getByRole('button', { name: /^Connection details for /u })
      .first()
      .click();
    await expect(details.getByRole('status').first()).toContainText('Authentication needed');
    expect(readFileSync(fakeSsh.logPath, 'utf8')).toBe(blockedInvocations);
    expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(restoredLane);
    expect(existsSync(restoredLane.indexPath)).toBe(true);
    rmSync(fakeSsh.failureMarkerPath);
    await details.getByRole('button', { name: 'Reconnect', exact: true }).click();
    await expect(details.getByRole('status').first()).toContainText('Connected');
    const resumedLane = await readRemotePileupLane(journey.page, remoteBam.bamPath);
    expect(resumedLane?.trackId).toBe(restoredLane.trackId);
    expect(resumedLane?.bamUrl).toBe(restoredLane.bamUrl);
    expect(resumedLane?.indexPath).toBe(restoredLane.indexPath);
    expect(await countRemotePileupLanes(journey.page)).toBe(1);
    await expect
      .poll(
        async () =>
          (
            await activeJourney.page.evaluate(() =>
              window.electronAPI.remoteGenomics.listStatuses()
            )
          )[0]?.transportGeneration
      )
      .toBe(2);
    await expect(details).toContainText('Opened pUC19-remote.bam again from fake-hpc.');
    await details.getByRole('button', { name: 'Close connection details' }).click();
    await frameReadLocus(journey.page);
    await expect
      .poll(async () =>
        isPositiveCoverageAndExactReads(
          await readPileupTruth(activeJourney.page, firstLane.trackId),
          READ_COUNT
        )
      )
      .toBe(true);
    await journey.page
      .getByRole('button', { name: /^Connection details for /u })
      .first()
      .click();
    await details.getByRole('button', { name: 'Edit source…' }).click();
    const laneBeforeCancelledEdit = await readRemotePileupLane(journey.page, remoteBam.bamPath);
    await details.getByRole('button', { name: 'Rename fake-hpc', exact: true }).click();
    await details.getByRole('textbox', { name: 'Connection name' }).fill('Repaired cluster µ');
    await details.getByRole('button', { name: 'Save connection name', exact: true }).click();
    await expect(
      details.getByRole('button', { name: 'Repaired cluster µ fake-hpc', exact: true })
    ).toBeVisible();
    await details.getByRole('button', { name: 'Close connection details' }).click();
    await journey.page
      .getByRole('button', { name: /^Connection details for /u })
      .first()
      .click();
    await details.getByRole('button', { name: 'Edit source…' }).click();
    await expect(
      details.getByRole('button', { name: 'Repaired cluster µ fake-hpc', exact: true })
    ).toBeVisible();
    expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(
      laneBeforeCancelledEdit
    );
    await details.getByRole('textbox', { name: 'SSH target' }).fill('silent-hpc');
    await details.getByRole('button', { name: 'Save and reconnect' }).click();
    await expect.poll(() => readFakeSshProcesses(fakeSsh.logPath, 'silent-hpc').length).toBe(3);
    const silentEdit = readFakeSshProcesses(fakeSsh.logPath, 'silent-hpc')[2];
    await details.getByRole('button', { name: 'Cancel connection', exact: true }).click();
    await expect(details.getByRole('alert')).toContainText('cancelled');
    await expect.poll(() => fakeSshProcessHasExited(silentEdit.pid)).toBe(true);
    expect(await readRemotePileupLane(journey.page, remoteBam.bamPath)).toEqual(
      laneBeforeCancelledEdit
    );
    expect(existsSync(restoredLane.indexPath)).toBe(true);
    expect(await countRemotePileupLanes(journey.page)).toBe(1);
    await details.getByRole('textbox', { name: 'SSH target' }).fill('fake-hpc');
    await details
      .getByRole('textbox', { name: 'Remote alignment path' })
      .fill('/missing/no-such-alignment.bam');
    await details.getByRole('button', { name: 'Save and reconnect' }).click();
    await expect(details.getByRole('alert')).toContainText('not found or is not readable');
    expect((await readRemotePileupLane(journey.page, remoteBam.bamPath))?.trackId).toBe(
      firstLane.trackId
    );
    expect(existsSync(restoredLane.indexPath)).toBe(true);
    const movedDirectory = join(workspace.dir, 'moved reads µ');
    mkdirSync(movedDirectory);
    const movedBamPath = join(movedDirectory, 'pUC19-remote.bam');
    const movedIndexPath = `${movedBamPath}.bai`;
    renameSync(remoteBam.bamPath, movedBamPath);
    renameSync(remoteIndexPath, movedIndexPath);
    await details.getByRole('textbox', { name: 'Remote alignment path' }).fill(movedBamPath);
    await details.getByRole('textbox', { name: 'Remote index path' }).fill(movedIndexPath);
    await details.getByRole('button', { name: 'Save and reconnect' }).click();
    await expect(details.getByRole('button', { name: 'Edit source…' })).toBeVisible();
    const repairedLane = await readRemotePileupLane(journey.page, movedBamPath, 'fake-hpc');
    expect(repairedLane?.trackId).toBe(firstLane.trackId);
    expect(repairedLane?.sessionId).not.toBe(restoredLane.sessionId);
    expect(await countRemotePileupLanes(journey.page)).toBe(1);
    await details.getByRole('button', { name: 'Close connection details' }).click();
    await frameReadLocus(journey.page);
    await expect
      .poll(
        async () =>
          isPositiveCoverageAndExactReads(
            await readPileupTruth(activeJourney.page, firstLane.trackId),
            READ_COUNT
          ),
        { timeout: 60000 }
      )
      .toBe(true);
    await journey.page.getByTestId('track-gutter-add').first().click();
    dataDialog = journey.page.getByRole('dialog', { name: 'Add data' });
    await dataDialog.getByRole('tab', { name: 'Remote cluster' }).click();
    await dataDialog.getByRole('textbox', { name: 'SSH target' }).fill('denied-hpc');
    await dataDialog.getByRole('textbox', { name: 'Remote alignment path' }).fill(movedBamPath);
    await dataDialog.getByRole('textbox', { name: 'Remote index path' }).fill(movedIndexPath);
    const laneCountBeforeFailure = await countRemotePileupLanes(journey.page);
    await dataDialog.getByRole('button', { name: 'Connect and attach' }).click();
    await expect(dataDialog.getByTestId('add-bam-track-notice')).toContainText(
      'institution’s supported login procedure',
      { timeout: 30000 }
    );
    expect(await countRemotePileupLanes(journey.page)).toBe(laneCountBeforeFailure);
    await dataDialog.getByRole('textbox', { name: 'SSH target' }).fill('institutional-hpc');
    await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
    await expect(dataDialog.getByRole('alert').last()).toContainText(
      'institution’s supported login procedure'
    );
    await expect(
      journey.page.getByRole('dialog', { name: 'OpenSSH authentication' })
    ).not.toBeVisible();
    await expect(dataDialog.getByTestId('ssh-terminal-login')).toContainText(
      'Sign in and check SSH access in Remote hosts'
    );
    await expect(
      dataDialog.getByRole('button', { name: 'Connect file browser', exact: true })
    ).toBeEnabled();
    expect(await countRemotePileupLanes(journey.page)).toBe(laneCountBeforeFailure);

    writeFileSync(
      `${fakeSsh.failureMarkerPath}.institutional-authenticated`,
      'external fixture login complete\n'
    );
    await dataDialog.getByRole('button', { name: 'Connect file browser', exact: true }).click();
    await expect(
      dataDialog.getByRole('status').filter({ hasText: 'File access verified' })
    ).toContainText('institutional-hpc');
    await expect(
      dataDialog.getByRole('button', { name: 'Connect file browser', exact: true })
    ).toBeEnabled();
    const authenticatedMaster = readFileSync(fakeSsh.logPath, 'utf8')
      .split(/\r?\n/u)
      .reverse()
      .find((line) => line.includes('ControlMaster=yes') && line.includes(' institutional-hpc '));
    const authenticatedControl = authenticatedMaster?.match(/ -S (\S+) /u)?.[1];
    expect(authenticatedControl).toMatch(/^\/tmp\/dfs-ctrl-[^/]+\/control$/u);
    expect(existsSync(`${authenticatedControl}.authenticated`)).toBe(true);
    const beforePromptedAttach = await processLoopbackListenerUrls(journey.app.process().pid!);
    await dataDialog.getByRole('button', { name: 'Connect and attach' }).click();
    await expect(dataDialog.getByTestId('add-bam-track-notice')).toContainText(
      'Streaming pUC19-remote.bam from institutional-hpc'
    );
    await expect(
      journey.page.getByRole('dialog', { name: 'OpenSSH authentication' })
    ).not.toBeVisible();
    const authenticatedClient = readFileSync(fakeSsh.logPath, 'utf8')
      .split(/\r?\n/u)
      .find((line) => line.includes('ControlMaster=no') && line.includes(' institutional-hpc '));
    expect(authenticatedClient).toContain(` -S ${authenticatedControl} `);
    expect(await countRemotePileupLanes(journey.page)).toBe(2);
    const promptedLane = await readRemotePileupLane(
      journey.page,
      movedBamPath,
      'institutional-hpc'
    );
    expect(promptedLane?.trackId).not.toBe(firstLane.trackId);
    const afterPromptedAttach = await processLoopbackListenerUrls(journey.app.process().pid!);
    const promptedRelayUrls = afterPromptedAttach.filter(
      (url) => !beforePromptedAttach.includes(url)
    );
    expect(promptedRelayUrls).toHaveLength(1);
    const secondAlignmentPath = join(dirname(movedBamPath), 'pUC19-second-remote.bam');
    copyFileSync(movedBamPath, secondAlignmentPath);
    await dataDialog
      .getByRole('textbox', { name: 'Remote alignment path' })
      .fill(secondAlignmentPath);
    await dataDialog.getByRole('button', { name: 'Connect and attach' }).click();
    await expect(dataDialog.getByTestId('add-bam-track-notice')).toContainText(
      'Streaming pUC19-second-remote.bam from institutional-hpc'
    );
    await expect(
      journey.page.getByRole('dialog', { name: 'OpenSSH authentication' })
    ).not.toBeVisible();
    const secondPromptedLane = await readRemotePileupLane(
      journey.page,
      secondAlignmentPath,
      'institutional-hpc'
    );
    expect(secondPromptedLane?.sessionId).not.toBe(promptedLane?.sessionId);
    expect(secondPromptedLane?.trackId).not.toBe(promptedLane?.trackId);
    expect(await countRemotePileupLanes(journey.page)).toBe(3);
    const secondRelayUrls = (await processLoopbackListenerUrls(journey.app.process().pid!)).filter(
      (url) => !afterPromptedAttach.includes(url)
    );
    expect(secondRelayUrls).toHaveLength(1);
    const sharedClients = readFileSync(fakeSsh.logPath, 'utf8')
      .split(/\r?\n/u)
      .filter(
        (line) =>
          line.includes('ControlMaster=no') && line.endsWith(' institutional-hpc python3 -u -')
      );
    expect(sharedClients).toHaveLength(2);
    for (const client of sharedClients) expect(client).toContain(` -S ${authenticatedControl} `);
    const sharedForwards = readFakeSshForwards(fakeSsh.logPath, 'institutional-hpc');

    expect(sharedForwards).toHaveLength(3);
    for (const forward of sharedForwards) expect(forward).toContain(` -S ${authenticatedControl} `);
    await dataDialog.getByRole('button', { name: 'Close data picker' }).click();
    expect(existsSync(`${authenticatedControl}.authenticated`)).toBe(true);
    await frameReadLocus(journey.page);
    await expect
      .poll(
        async () =>
          isPositiveCoverageAndExactReads(
            await readPileupTruth(activeJourney.page, promptedLane!.trackId),
            READ_COUNT
          ),
        { timeout: 60000 }
      )
      .toBe(true);
    await journey.page
      .getByRole('button', { name: /^Connection details for /u })
      .nth(1)
      .click();
    await expect(details).toContainText('institutional-hpc');
    await details.getByRole('button', { name: 'Remove track…' }).click();
    const removalConfirmation = journey.page.getByRole('alertdialog', {
      name: 'Remove track?',
      exact: true,
    });
    await removalConfirmation.getByRole('button', { name: 'Keep track', exact: true }).click();
    await expect(details).toBeVisible();
    expect(await countRemotePileupLanes(journey.page)).toBe(3);
    await details.getByRole('button', { name: 'Remove track…' }).click();
    await removalConfirmation.getByRole('button', { name: 'Remove track', exact: true }).click();
    await expect.poll(() => countRemotePileupLanes(activeJourney.page)).toBe(2);
    await expect.poll(() => existsSync(promptedLane!.indexPath)).toBe(false);
    await expect.poll(() => loopbackPortIsReleased(promptedRelayUrls[0])).toBe(true);
    expect(existsSync(`${authenticatedControl}.authenticated`)).toBe(true);
    await frameReadLocus(journey.page);
    await expect
      .poll(
        async () =>
          isPositiveCoverageAndExactReads(
            await readPileupTruth(activeJourney.page, secondPromptedLane!.trackId),
            READ_COUNT
          ),
        { timeout: 60000 }
      )
      .toBe(true);
    await journey.page
      .getByRole('button', { name: /^Connection details for /u })
      .last()
      .click();
    await details.getByRole('button', { name: 'Remove track…' }).click();
    await removalConfirmation.getByRole('button', { name: 'Remove track', exact: true }).click();
    await expect.poll(() => countRemotePileupLanes(activeJourney.page)).toBe(1);
    await expect.poll(() => existsSync(secondPromptedLane!.indexPath)).toBe(false);
    await expect.poll(() => loopbackPortIsReleased(secondRelayUrls[0])).toBe(true);
    await expect.poll(() => existsSync(`${authenticatedControl}.authenticated`)).toBe(false);
    expect(existsSync(repairedLane!.indexPath)).toBe(true);
    expect((await readRemotePileupLane(journey.page, movedBamPath, 'fake-hpc'))?.trackId).toBe(
      firstLane.trackId
    );
    expect(readFileSync(fakeSsh.logPath, 'utf8')).not.toContain('BatchMode=no');
    expect(readFileSync(fakeSsh.logPath, 'utf8')).not.toContain('fixture-password');
    expect(readFileSync(fakeSsh.logPath, 'utf8')).not.toContain('123456');
    expect(existsSync(unintendedSidecarIndex)).toBe(false);
    expect(pageErrors, 'uncaught renderer errors').toEqual([]);
  } finally {
    if (journey) {
      await restoreOpenDialog(journey.app).catch(() => undefined);
      await cleanupWebGLElectron(journey.app, journey.userData);
    }
    workspace.cleanup();
  }
});
