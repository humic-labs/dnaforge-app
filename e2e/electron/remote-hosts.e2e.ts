// @electron-lane linux
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import {
  assertFixtureLaunchCustody,
  closeAndVerifyExited,
  launchFixtureElectron,
} from './electron-fixtures';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import type { RemoteHostsPort } from '../../apps/desktop/src/shared/remote-hosts';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

async function waitForFirstRunWorkspaceRoots(page: Page): Promise<void> {
  await expect
    .poll(
      async () =>
        (
          await page.evaluate(() => {
            const store = (
              window as unknown as {
                __workspaceStore?: { getState: () => { folders: { path: string }[] } };
              }
            ).__workspaceStore;
            return (store?.getState().folders ?? [])
              .map((folder) => folder.path)
              .filter((path) => path.includes('managed-workspaces'));
          })
        ).some((root) => existsSync(join(root, 'sequences'))),
      { timeout: 40_000, intervals: [500, 1000, 2000] }
    )
    .toBe(true);
}

function matchingHostRoots(before: ReadonlySet<string>, sshPath: string, target: string): string[] {
  return readdirSync('/tmp')
    .filter((name) => name.startsWith('df-host-') && !before.has(name))
    .map((name) => join('/tmp', name))
    .filter((root) => {
      try {
        const script = readFileSync(join(root, 'Sign in.command'), 'utf8');
        return script.includes(sshPath) && script.includes(`'${target}'`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      }
    });
}

function pidIsAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error('Expected one owned login PID.');
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

function closeFailedHostFixture(root: string | null, sshPath: string, target: string): void {
  if (!root || !existsSync(root)) return;
  writeFileSync(join(root, 'cancelled'), '', { mode: 0o600 });
  const pidPath = join(root, 'login.pid');
  if (existsSync(pidPath)) {
    const pid = Number(readFileSync(pidPath, 'utf8'));
    const controlPath = join(root, 'control');
    try {
      if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error('Login PID was not written.');
      const command = execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
        encoding: 'utf8',
        timeout: 1_000,
      });
      if (command.includes(controlPath) && command.includes(target)) process.kill(pid, 'SIGTERM');
    } catch {}
  }
  try {
    execFileSync(sshPath, ['-S', join(root, 'control'), '-O', 'exit', target], {
      timeout: 2_000,
    });
  } catch {}
}

async function launchRemoteHostsApp(
  userData: string,
  extraEnv: NodeJS.ProcessEnv = {}
): Promise<ElectronApplication> {
  assertFixtureLaunchCustody();
  return launchFixtureElectron(userData, {
    args: [
      ...(process.env.CI ? ['--no-sandbox'] : []),
      ELECTRON_MAIN,
      `--user-data-dir=${userData}`,
    ],
    env: {
      ...createWebGLElectronEnv(),
      DNAFORGE_BACKGROUND_WINDOW: '1',
      ...extraEnv,
    },
  });
}

async function cleanupRemoteHostsApp(
  app: ElectronApplication | null,
  userData: string
): Promise<void> {
  if (app) await closeAndVerifyExited(app);
  assertFixtureLaunchCustody();
  await cleanupWebGLElectron(null, userData);
}

test('Remote hosts can be managed without a project, genome or file picker', async () => {
  test.setTimeout(120_000);
  const userData = createWebGLUserData('remote-hosts', { sidecarMode: 'isolated' });
  let app: ElectronApplication | null = null;
  try {
    app = await launchRemoteHostsApp(userData);
    const page = await app.firstWindow();
    await prepareWebGLPage(page);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.getByRole('button', { name: 'Remote hosts', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Remote hosts' })).toBeVisible();
    await page.getByLabel('SSH host', { exact: true }).fill('dnaforge-native-no-login.invalid');
    await page.getByLabel('Host name', { exact: true }).fill('Native saved host');
    await page.getByRole('button', { name: 'Save host', exact: true }).click();
    await expect(page.getByText('Native saved host', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Check access', exact: true }).click();
    await expect(page.getByText(/Sign in through Terminal to establish/i)).toBeVisible();
    await page.getByTestId('home-button').click();
    await page.getByRole('button', { name: 'Remote hosts', exact: true }).click();
    await expect(page.getByText('Native saved host', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await page.getByLabel('New host name', { exact: true }).fill('Native renamed host');
    await page.getByRole('button', { name: 'Save name', exact: true }).click();
    await expect(page.getByText('Native renamed host', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Forget', exact: true }).click();
    await page.getByRole('button', { name: 'Forget saved host', exact: true }).click();
    await expect(page.getByText(/No saved hosts yet/)).toBeVisible();
    await waitForFirstRunWorkspaceRoots(page);
    await page.evaluate(() => window.__test!.rebindRendererAgentBridgeForTest());
    await expect
      .poll(
        async () =>
          app!.evaluate(async () => {
            try {
              return (
                await (
                  globalThis as unknown as {
                    __waypointTest: {
                      sidecarRequest(path: string): Promise<{ status: number }>;
                    };
                  }
                ).__waypointTest.sidecarRequest('/mcp/caller')
              ).status;
            } catch {
              return 0;
            }
          }),
        { timeout: 30_000 }
      )
      .toBe(200);
    const savedByAgent = await app.evaluate(async () => {
      const bridge = (
        globalThis as unknown as {
          __waypointTest: { callRendererToolForTest(request: object): Promise<unknown> };
        }
      ).__waypointTest;
      return bridge.callRendererToolForTest({
        actionId: 'remote-host-native-save',
        turnId: 'remote-host-native-turn',
        toolName: 'manage_remote_host',
        args: {
          action: 'save',
          target: 'dnaforge-agent-no-login.invalid',
          displayName: 'Agent saved host',
        },
      });
    });
    expect(savedByAgent, JSON.stringify(savedByAgent)).toMatchObject({ ok: true });
    await expect(page.getByText('Agent saved host', { exact: true })).toBeVisible();
    const checkedByAgent = await app.evaluate(async () =>
      (
        globalThis as unknown as {
          __waypointTest: { callRendererToolForTest(request: object): Promise<unknown> };
        }
      ).__waypointTest.callRendererToolForTest({
        actionId: 'remote-host-native-check',
        turnId: 'remote-host-native-turn',
        toolName: 'get_remote_hosts',
        args: { target: 'dnaforge-agent-no-login.invalid' },
      })
    );
    expect(checkedByAgent, JSON.stringify(checkedByAgent)).toMatchObject({ ok: true });
    const profiles = await page.evaluate(async () =>
      (
        window as unknown as { electronAPI: { remoteHosts: RemoteHostsPort } }
      ).electronAPI.remoteHosts.list()
    );
    expect(profiles).toHaveLength(1);
    expect(profiles[0].profile.lastConnectedAt).toBeNull();
    expect(profiles[0].access.state).toBe('needs-authentication');
    expect(profiles[0].access.connection).toBe('none');
    const renamedByAgent = await app.evaluate(
      async (_electron, endpointId) =>
        (
          globalThis as unknown as {
            __waypointTest: { callRendererToolForTest(request: object): Promise<unknown> };
          }
        ).__waypointTest.callRendererToolForTest({
          actionId: 'remote-host-native-rename',
          turnId: 'remote-host-native-turn',
          toolName: 'manage_remote_host',
          args: { action: 'rename', endpointId, displayName: 'Agent renamed host' },
        }),
      profiles[0].profile.endpointId
    );
    expect(renamedByAgent).toMatchObject({ ok: true });
    await expect(page.getByText('Agent renamed host', { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
    await closeAndVerifyExited(app);
    app = await launchRemoteHostsApp(userData);
    const restoredPage = await app.firstWindow();
    await prepareWebGLPage(restoredPage);
    await restoredPage.getByRole('button', { name: 'Remote hosts', exact: true }).click();
    await expect(restoredPage.getByText('Agent renamed host', { exact: true })).toBeVisible();
    await expect(restoredPage.getByText('SSH access not checked', { exact: true })).toBeVisible();
  } finally {
    await cleanupRemoteHostsApp(app, userData);
  }
});

test('checking and ending access leave an external OpenSSH master alive', async () => {
  const target = process.env.DNAFORGE_REMOTE_HOST_LIVE_TARGET;
  const sshPath = process.env.DNAFORGE_REMOTE_HOST_LIVE_SSH;
  test.skip(!target || !sshPath, 'Requires the task-owned real OpenSSH fixture.');
  const root = mkdtempSync('/tmp/df-ext-');
  const socket = join(root, 'control');
  const wrapper = join(root, 'ssh');
  const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec ${quote(sshPath!)} -o ControlMaster=auto -o ControlPersist=600 -o ${quote(`ControlPath=${socket}`)} "$@"\n`,
    { mode: 0o700 }
  );
  const userData = createWebGLUserData('remote-hosts-external', { sidecarMode: 'isolated' });
  let app: ElectronApplication | null = null;
  try {
    execFileSync(wrapper, ['-o', 'BatchMode=yes', '-N', '-f', target!], { timeout: 5_000 });
    app = await launchRemoteHostsApp(userData, { DNAFORGE_SSH_PATH: wrapper });
    const page = await app.firstWindow();
    await prepareWebGLPage(page);
    const access = await page.evaluate(async (target) => {
      const api = (window as unknown as { electronAPI: { remoteHosts: RemoteHostsPort } })
        .electronAPI.remoteHosts;
      await api.save({ target, displayName: 'External shell' });
      const checked = await api.checkAccess(target);
      if (checked.connection !== 'external' || checked.state !== 'verified')
        throw new Error('External master was not verified.');
      await api.endConnection(target);
      return checked;
    }, target!);
    expect(access.connection).toBe('external');
    execFileSync(wrapper, ['-O', 'check', target!], { timeout: 2_000 });
    await cleanupRemoteHostsApp(app, userData);
    app = null;
    execFileSync(wrapper, ['-O', 'check', target!], { timeout: 2_000 });
  } finally {
    await cleanupRemoteHostsApp(app, userData);
    try {
      execFileSync(wrapper, ['-O', 'exit', target!], { timeout: 2_000 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('real OpenSSH Terminal login survives navigation and closing the file browser', async () => {
  const target = process.env.DNAFORGE_REMOTE_HOST_LIVE_TARGET;
  const sshPath = process.env.DNAFORGE_REMOTE_HOST_LIVE_SSH;
  test.skip(
    !target || !sshPath,
    'Requires the task-owned real OpenSSH fixture and native Terminal.'
  );
  const userData = createWebGLUserData('remote-hosts-real-ssh', { sidecarMode: 'isolated' });
  let app: ElectronApplication | null = null;
  try {
    app = await launchRemoteHostsApp(userData, { DNAFORGE_SSH_PATH: sshPath! });
    const page = await app.firstWindow();
    await prepareWebGLPage(page);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.getByRole('button', { name: 'Remote hosts', exact: true }).click();
    await page.getByLabel('SSH host', { exact: true }).fill(target!);
    await page.getByLabel('Host name', { exact: true }).fill('Real OpenSSH cluster');
    await page.getByRole('button', { name: 'Save host', exact: true }).click();
    await expect(page.getByText('Real OpenSSH cluster', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Sign in through Terminal', exact: true }).click();
    await expect(page.getByText(/^SSH access verified/)).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Sign in through Terminal', exact: true })
    ).toHaveCount(0);
    await page.getByRole('button', { name: 'Open Terminal', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Terminal requested' })).toBeVisible();
    await page.getByTestId('home-button').click();
    await page.getByRole('button', { name: 'Remote hosts', exact: true }).click();
    await expect(page.getByText(/^SSH access verified/)).toBeVisible();
    const accessAfterBrowser = await page.evaluate(async (target) => {
      const api = (
        window as unknown as {
          electronAPI: {
            remoteHosts: RemoteHostsPort;
            remoteGenomics: {
              openExplorer(input: {
                target: string;
                requestId: string;
              }): Promise<{ sessionId: string; homePath: string }>;
              listRemoteDirectory(id: string, path: string): Promise<{ path: string }>;
              closeExplorer(id: string): Promise<boolean>;
              connectAlignment(input: {
                target: string;
                requestId: string;
                alignmentPath: string;
              }): Promise<unknown>;
            };
          };
        }
      ).electronAPI;
      const explorer = await api.remoteGenomics.openExplorer({
        target,
        requestId: 'native-real-host-explorer',
      });
      const listing = await api.remoteGenomics.listRemoteDirectory(
        explorer.sessionId,
        explorer.homePath
      );
      if (listing.path !== explorer.homePath)
        throw new Error('Real file browser did not list the host home directory.');
      let protectedBorrow = false;
      try {
        await api.remoteHosts.endConnection(target);
      } catch {
        protectedBorrow = true;
      }
      if (!protectedBorrow)
        throw new Error('Ending host access interrupted an active file browser.');
      await api.remoteGenomics.closeExplorer(explorer.sessionId);
      let missingFileRejected = false;
      try {
        await api.remoteGenomics.connectAlignment({
          target,
          requestId: 'native-real-host-missing-file',
          alignmentPath: '/dnaforge-nonexistent-fixture.bam',
        });
      } catch {
        missingFileRejected = true;
      }
      if (!missingFileRejected) throw new Error('A missing remote BAM was accepted.');
      return api.remoteHosts.checkAccess(target);
    }, target!);
    expect(accessAfterBrowser.state).toBe('verified');
    expect(accessAfterBrowser.connection).toBe('dnaforge');
    expect(accessAfterBrowser.activeConsumers).toBe(0);
    await page.getByRole('button', { name: 'End DNAForge connection', exact: true }).click();
    await expect(page.getByText('SSH access not checked', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Check access', exact: true }).click();
    await expect(page.getByText(/Sign in through Terminal to establish/i)).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await cleanupRemoteHostsApp(app, userData);
  }
});

test('development termination closes its app-owned real OpenSSH connection', async () => {
  const target = process.env.DNAFORGE_REMOTE_HOST_LIVE_TARGET;
  const sshPath = process.env.DNAFORGE_REMOTE_HOST_LIVE_SSH;
  test.skip(
    process.platform !== 'darwin' || !target || !sshPath,
    'Requires the task-owned real OpenSSH fixture and native Terminal.'
  );
  const rootsBefore = new Set(readdirSync('/tmp').filter((name) => name.startsWith('df-host-')));
  const userData = createWebGLUserData('remote-hosts-termination', { sidecarMode: 'isolated' });
  let app: ElectronApplication | null = null;
  let ownedRoot: string | null = null;
  try {
    app = await launchRemoteHostsApp(userData, { DNAFORGE_SSH_PATH: sshPath! });
    const page = await app.firstWindow();
    await prepareWebGLPage(page);
    await page.getByRole('button', { name: 'Remote hosts', exact: true }).click();
    await page.getByLabel('SSH host', { exact: true }).fill(target!);
    await page.getByRole('button', { name: 'Save host', exact: true }).click();
    await page.getByRole('button', { name: 'Sign in through Terminal', exact: true }).click();
    await expect(page.getByText(/^SSH access verified/)).toBeVisible();
    const matchingRoots = matchingHostRoots(rootsBefore, sshPath!, target!);
    expect(matchingRoots).toHaveLength(1);
    ownedRoot = matchingRoots[0];
    const controlPath = join(ownedRoot, 'control');
    execFileSync(sshPath!, ['-S', controlPath, '-O', 'check', target!], { timeout: 2_000 });
    const nativeProcess = app.process();
    nativeProcess.kill('SIGTERM');
    await expect
      .poll(() => nativeProcess.exitCode !== null || nativeProcess.signalCode !== null)
      .toBe(true);
    await expect.poll(() => existsSync(controlPath)).toBe(false);
  } finally {
    closeFailedHostFixture(ownedRoot, sshPath!, target!);
    await cleanupRemoteHostsApp(app, userData);
  }
});

test('development termination cancels a pending real MFA Terminal login', async () => {
  const target = process.env.DNAFORGE_REMOTE_HOST_MFA_TARGET;
  const sshPath = process.env.DNAFORGE_REMOTE_HOST_LIVE_SSH;
  test.skip(
    process.platform !== 'darwin' || !target || !sshPath,
    'Requires the task-owned real OpenSSH/PAM fixture; no answers are entered.'
  );
  const rootsBefore = new Set(readdirSync('/tmp').filter((name) => name.startsWith('df-host-')));
  const userData = createWebGLUserData('remote-hosts-pending-termination', {
    sidecarMode: 'isolated',
  });
  let app: ElectronApplication | null = null;
  let ownedRoot: string | null = null;
  try {
    app = await launchRemoteHostsApp(userData, { DNAFORGE_SSH_PATH: sshPath! });
    const page = await app.firstWindow();
    await prepareWebGLPage(page);
    await page.getByRole('button', { name: 'Remote hosts', exact: true }).click();
    await page.getByLabel('SSH host', { exact: true }).fill(target!);
    await page.getByRole('button', { name: 'Save host', exact: true }).click();
    await page.getByRole('button', { name: 'Sign in through Terminal', exact: true }).click();
    await expect(page.getByText('Waiting for login in Terminal', { exact: true })).toBeVisible();
    await expect.poll(() => matchingHostRoots(rootsBefore, sshPath!, target!)).toHaveLength(1);
    ownedRoot = matchingHostRoots(rootsBefore, sshPath!, target!)[0];
    const pidPath = join(ownedRoot, 'login.pid');
    await expect
      .poll(() => {
        if (!existsSync(pidPath)) return false;
        const pid = Number(readFileSync(pidPath, 'utf8'));
        return Number.isSafeInteger(pid) && pid > 1;
      })
      .toBe(true);
    const loginPid = Number(readFileSync(pidPath, 'utf8'));
    expect(pidIsAlive(loginPid)).toBe(true);
    expect(existsSync(join(ownedRoot, 'control'))).toBe(false);
    const startedAt = Date.now();
    await expect.poll(() => Date.now() - startedAt, { timeout: 35_000 }).toBeGreaterThan(31_000);
    const pendingAccess = await page.evaluate(async (target) => {
      const api = (window as unknown as { electronAPI: { remoteHosts: RemoteHostsPort } })
        .electronAPI;
      return api.remoteHosts.checkAccess(target);
    }, target!);
    expect(pendingAccess.state).toBe('signing-in');
    expect(pendingAccess.lastFailure).toBeNull();
    expect(pidIsAlive(loginPid)).toBe(true);
    const nativeProcess = app.process();
    nativeProcess.kill('SIGTERM');
    await expect
      .poll(() => nativeProcess.exitCode !== null || nativeProcess.signalCode !== null)
      .toBe(true);
    await expect.poll(() => pidIsAlive(loginPid)).toBe(false);
    expect(existsSync(join(ownedRoot, 'control'))).toBe(false);
  } finally {
    closeFailedHostFixture(ownedRoot, sshPath!, target!);
    await cleanupRemoteHostsApp(app, userData);
  }
});

// eslint-disable-next-line no-empty-pattern -- Playwright requires fixture arguments to use object destructuring.
test('human completes real keyboard-interactive authentication in native Terminal', async ({}, testInfo) => {
  const target = process.env.DNAFORGE_REMOTE_HOST_MFA_TARGET;
  const sshPath = process.env.DNAFORGE_REMOTE_HOST_LIVE_SSH;
  test.skip(
    process.platform !== 'darwin' ||
      !target ||
      !sshPath ||
      process.env.DNAFORGE_REMOTE_HOST_MFA_MANUAL !== '1',
    'Opt-in: the person completes the task-owned OpenSSH/PAM fixture prompts in Terminal.'
  );
  test.setTimeout(15 * 60_000);
  const userData = createWebGLUserData('remote-hosts-interactive', { sidecarMode: 'isolated' });
  let app: ElectronApplication | null = null;
  try {
    app = await launchRemoteHostsApp(userData, { DNAFORGE_SSH_PATH: sshPath! });
    const page = await app.firstWindow();
    await prepareWebGLPage(page);
    await page.getByRole('button', { name: 'Remote hosts', exact: true }).click();
    await page.getByLabel('SSH host', { exact: true }).fill(target!);
    await page.getByLabel('Host name', { exact: true }).fill('Interactive OpenSSH fixture');
    await page.getByRole('button', { name: 'Save host', exact: true }).click();
    await expect(page.getByText('Interactive OpenSSH fixture', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Sign in through Terminal', exact: true }).click();
    await expect(page.getByText('Waiting for login in Terminal', { exact: true })).toBeVisible();
    console.log(`DNAFORGE_REMOTE_HOST_MANUAL_AUTH_READY: ${target}`);
    await expect(page.getByText(/^SSH access verified/)).toBeVisible({ timeout: 12 * 60_000 });
    const capability = await page.evaluate(async (target) => {
      const api = (
        window as unknown as {
          electronAPI: {
            remoteHosts: RemoteHostsPort;
            remoteGenomics: {
              openExplorer(input: { target: string; requestId: string }): Promise<unknown>;
            };
          };
        }
      ).electronAPI;
      let fileFailure = '';
      try {
        await api.remoteGenomics.openExplorer({
          target,
          requestId: 'no-python-after-interactive-login',
        });
      } catch (error) {
        fileFailure = String(error);
      }
      return { fileFailure, access: await api.remoteHosts.checkAccess(target) };
    }, target!);
    expect(capability.fileFailure).toMatch(/python/iu);
    expect(capability.access.state).toBe('verified');
    expect(capability.access.activeConsumers).toBe(0);
    await page.screenshot({ path: testInfo.outputPath('interactive-host-verified.png') });
    await testInfo.attach('interactive-protocol-receipt', {
      body: JSON.stringify({
        protocol: 'system OpenSSH + Linux PAM keyboard-interactive',
        nativeTerminalInput: 'human',
        prompts: 2,
        pythonUnavailableWithSshVerified: true,
        tcpForwardingAllowedByFixture: false,
        institutionMfaQualified: false,
      }),
      contentType: 'application/json',
    });
  } finally {
    await cleanupRemoteHostsApp(app, userData);
  }
});
