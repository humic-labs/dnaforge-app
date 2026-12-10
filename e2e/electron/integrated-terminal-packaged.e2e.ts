// @electron-lane manual: requires the exact local packaged app named by WAYPOINT_APP_PATH
/* eslint-disable no-empty-pattern -- Playwright requires fixture destructuring; these tests own their native launcher. */
import { test, expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { writeTelemetrySuppressionFence } from '@waypoint/analytics-policy/telemetry-suppression-fence';
import { createTestWorkspace } from './fixtures/git-workspace';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';
import { preserveTerminalClipboard } from './helpers/terminal-clipboard-snapshot';

const appPath = process.env.WAYPOINT_APP_PATH ? resolve(process.env.WAYPOINT_APP_PATH) : null;
const electron = "process.getBuiltinModule('module').createRequire(process.execPath)('electron')";
test.skip(process.platform !== 'darwin', 'Requires the real macOS application bundle.');
if (process.platform === 'darwin' && !appPath) throw new Error('WAYPOINT_APP_PATH is required.');

function terminalLauncher(page: Page) {
  return page.getByTestId('new-terminal-tab').or(page.getByTestId('terminal-toggle'));
}
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}
async function sessions(page: Page) {
  return page.evaluate(() => window.electronAPI.terminal!.list());
}
async function command(page: Page, text: string) {
  const pane = page.getByTestId('terminal-pane').first();
  await pane.locator('textarea').focus();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await sessions(page))[0]?.commands.at(-1)?.command).toBe(text);
  await expect
    .poll(async () => (await sessions(page))[0]?.commands.at(-1)?.finishedAt)
    .toBeTruthy();
}
async function terminalAction(page: Page, name: string) {
  const action = page.getByRole('button', { name, exact: true });
  if (!(await action.isVisible())) {
    const terminalTab = page.getByRole('tab', { name: /^Terminal(?:\s|$)/ }).first();
    if (await terminalTab.isVisible()) await terminalTab.click();
    else await terminalLauncher(page).click();
    await expect(page.getByTestId('terminal-pane').first()).toBeVisible();
  }
  if (!(await action.isVisible()))
    await page.getByLabel('Terminal actions', { exact: true }).click();
  await action.click();
}

test('packaged terminal preserves private state, native paste, filename links and restarted shells', async ({}, testInfo) => {
  if (!appPath) throw new Error('WAYPOINT_APP_PATH is required.');
  const workspace = createTestWorkspace({ name: 'terminal packaged spaces' });
  const file = join(workspace.dir, 'docs', 'packaged-target.txt');
  mkdirSync(dirname(file));
  writeFileSync(file, 'FIRST\nSECOND\nTHIRD\n');
  const original = readFileSync(file);
  const fixtureRoot = join(homedir(), '.waypoint-test');
  mkdirSync(fixtureRoot, { recursive: true });
  const root = mkdtempSync(join(fixtureRoot, 'terminal-packaged-profile-'));
  const userData = join(root, 'profile');
  mkdirSync(userData);
  writeTelemetrySuppressionFence({
    userDataPath: userData,
    reason: 'packaged_validation_test',
    expiresAtMs: Date.now() + 3_600_000,
  });
  const checkpoint = join(userData, 'terminal-sessions.v1.json');
  const restoreClipboard = await test.step('Preserve native clipboard formats', () =>
    preserveTerminalClipboard());
  let current: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  const pageErrors: string[] = [];
  const protocol: string[] = [];
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    DNAFORGE_BACKGROUND_WINDOW: '1',
    WAYPOINT_TEST: '1',
    DNAFORGE_OFFLINE_ANNOTATION: '1',
  };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'DESKTOP_DEV_PORT', 'DNAFORGE_DEV_PORT'])
    delete environment[key];
  const launch = async (inherited: string) => {
    const session = await launchPackagedElectronOverCdp({
      executablePath: join(appPath, 'Contents/MacOS/DNAForge'),
      args: [`--user-data-dir=${userData}`, `--workspace=${workspace.dir}`],
      env: { ...environment, DNAFORGE_PACKAGED_INHERITED: inherited },
      timeoutMs: 90_000,
    });
    session.page.on('pageerror', (error) => pageErrors.push(error.message));
    session.page.on('console', (message) => {
      const value = message.text();
      if (value.startsWith('[E2E3347_TERMINAL_PROTOCOL]')) {
        protocol.push(value);
        if (protocol.length > 150) protocol.shift();
      }
    });
    await expect(terminalLauncher(session.page)).toBeVisible();
    expect(await session.evaluateMain<boolean>(`${electron}.app.isPackaged`)).toBe(true);
    expect(await session.page.evaluate(() => typeof window.__test)).toBe('undefined');
    await session.evaluateMain(`(() => {
      const { app, BrowserWindow, webContents } = ${electron};
      let samples = 0;
      const record = (stage, event) => console.info('[E2E3347_NATIVE_QUIT]', JSON.stringify({
        stage,
        atMs: Date.now(),
        defaultPrevented: event?.defaultPrevented ?? null,
        windows: BrowserWindow.getAllWindows().map(window => ({
          id: window.id,
          destroyed: window.isDestroyed(),
          visible: window.isVisible(),
        })),
        contents: webContents.getAllWebContents().map(contents => ({
          id: contents.id,
          type: contents.getType(),
          destroyed: contents.isDestroyed(),
        })),
      }));
      app.once('before-quit', event => {
        record('before-quit', event);
        const timer = setInterval(() => {
          record('exit-pending');
          if (++samples >= 5) clearInterval(timer);
        }, 1000);
        timer.unref();
      });
      app.once('will-quit', event => record('will-quit', event));
      app.once('quit', event => record('quit', event));
      for (const window of BrowserWindow.getAllWindows()) {
        window.once('close', event => record('window-close', event));
        window.once('closed', () => record('window-closed'));
      }
    })()`);
    return session;
  };
  let closeIndex = 0;
  const closeCleanly = async (session: Awaited<ReturnType<typeof launch>>) => {
    const child = session.app.process();
    const index = ++closeIndex;
    const processState = testInfo.outputPath(`native-quit-${index}-process.json`);
    mkdirSync(dirname(processState), { recursive: true });
    const timer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
      const observation: Record<string, unknown> = { atMs: Date.now(), pid: child.pid };
      try {
        observation.process = execFileSync(
          '/bin/ps',
          ['-p', String(child.pid), '-o', 'pid=,ppid=,pgid=,stat=,etime=,comm='],
          { encoding: 'utf8', timeout: 1000 }
        ).trim();
        execFileSync(
          '/usr/bin/sample',
          [String(child.pid), '1', '1', '-file', testInfo.outputPath(`native-quit-${index}.txt`)],
          { timeout: 3000, stdio: 'ignore' }
        );
      } catch (error) {
        observation.error = String(error);
      } finally {
        writeFileSync(processState, JSON.stringify(observation, null, 2) + '\n');
      }
    }, 4000);
    try {
      await session.app.close();
    } finally {
      clearTimeout(timer);
    }
    expect(child.signalCode).toBeNull();
    expect(child.exitCode).toBe(0);
  };
  let passed = false;
  try {
    current = await launch('before');
    let page = current.page;
    await page.evaluate(
      async (home) =>
        window.electronAPI.terminal!.configureProfiles({
          profiles: [
            {
              id: 'packaged-bash',
              name: 'Packaged Bash',
              path: '/bin/bash',
              args: ['-i'],
              env: {
                HOME: home,
                PS1: 'PACKAGED_PROMPT> ',
                DNAFORGE_PACKAGED_EXPLICIT: 'profile-override',
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_CONFIG_GLOBAL: '/dev/null',
              },
            },
          ],
          defaultProfileId: 'packaged-bash',
        }),
      workspace.dir
    );

    await page.reload();
    await page.evaluate(() => {
      let pending = '';
      window.electronAPI.terminal!.subscribe((event) => {
        if (event.kind !== 'data') return;
        pending = (pending + event.data).slice(-64_000);
        const marker = '\u001b]633;';
        while (pending) {
          const start = pending.indexOf(marker);
          if (start === -1) {
            pending = pending.slice(-(marker.length - 1));
            break;
          }
          const end = pending.indexOf('\u0007', start + marker.length);
          if (end === -1) {
            pending = pending.slice(start);
            break;
          }
          const parts = pending.slice(start + marker.length, end).split(';');
          pending = pending.slice(end + 1);
          console.info(
            '[E2E3347_TERMINAL_PROTOCOL]',
            JSON.stringify({
              op: parts[0],
              atMs: Date.now(),
              ...(parts[0] === 'E'
                ? {
                    nonceLength: parts.at(-1)?.length ?? 0,
                    commandLength: parts.slice(1, -1).join(';').length,
                  }
                : {}),
            })
          );
        }
      });
    });
    await terminalLauncher(page).click();
    await expect.poll(async () => (await sessions(page))[0]?.profileId).toBe('packaged-bash');
    await expect.poll(async () => (await sessions(page))[0]?.shellState).toBe('prompt');
    await expect
      .poll(async () => {
        await page.getByTestId('terminal-pane').first().locator('textarea').focus();
        await page
          .getByTestId('terminal-pane')
          .first()
          .locator('.dnaforge-terminal-emulator .xterm-screen')
          .click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'View terminal output', exact: true }).click();
        const output = await page
          .getByRole('textbox', { name: 'Accessible terminal output', exact: true })
          .inputValue();
        await page.getByRole('button', { name: 'Close terminal output', exact: true }).click();
        return output;
      })
      .toContain('PACKAGED_PROMPT>');
    const first = (await sessions(page))[0]!;
    await command(page, "printf 'PACKAGED_%s\\n' 'READY'");
    await current.evaluateMain(
      `${electron}.clipboard.writeText("printf 'CONTEXT_%s\\\\n' 'PASTE'")`
    );
    await page.getByTestId('terminal-pane').first().locator('textarea').focus();
    await page.keyboard.press('Meta+v');
    await page.keyboard.press('Enter');
    await expect
      .poll(async () => (await sessions(page))[0]?.commands.at(-1)?.command)
      .toBe("printf 'CONTEXT_%s\\n' 'PASTE'");
    await expect.poll(async () => (await sessions(page))[0]?.commands.at(-1)?.exitCode).toBe(0);
    await command(page, "printf '%s\\n' 'packaged-target.txt:2:2'");
    await page.getByTestId('terminal-pane').first().locator('textarea').focus();
    await page.keyboard.press('Meta+Alt+o');
    const links = page.getByRole('dialog', { name: 'Open detected terminal link', exact: true });
    await links.getByRole('combobox').fill('packaged-target.txt:2:2');
    await expect(links.getByRole('option')).toHaveCount(1);
    await links.getByRole('combobox').press('Enter');
    await expect(
      page.getByRole('textbox', { name: 'Code editor for packaged-target.txt', exact: true })
    ).toBeFocused();
    await expect(
      page.locator(
        '.cm-editor:has([aria-label="Code editor for packaged-target.txt"]) .cm-activeLineGutter'
      )
    ).toHaveText('2');
    expect(readFileSync(file).equals(original)).toBe(true);
    await terminalAction(page, 'Split terminal');
    await expect.poll(async () => (await sessions(page)).length).toBe(2);
    const before = await sessions(page);
    await expect
      .poll(() => {
        try {
          return JSON.parse(readFileSync(checkpoint, 'utf8')).version;
        } catch {
          return null;
        }
      })
      .toBe(2);
    const raw = readFileSync(checkpoint, 'utf8');
    expect(raw).not.toContain('PACKAGED_');
    expect(raw).not.toContain('profile-override');
    expect(JSON.parse(raw).payload).toEqual(expect.any(String));
    await closeCleanly(current);
    current = undefined;
    for (const session of before) await expect.poll(() => alive(session.pid)).toBe(false);
    current = await launch('after');
    page = current.page;
    await expect
      .poll(async () => (await sessions(page)).map((session) => session.id).sort())
      .toEqual(before.map((session) => session.id).sort());
    const restored = await sessions(page);
    for (const session of restored) {
      expect(before.some((old) => old.pid === session.pid)).toBe(false);
      expect(alive(session.pid)).toBe(true);
    }
    await expect
      .poll(
        async () => (await sessions(page)).find((session) => session.id === first.id)?.shellState
      )
      .toBe('prompt');
    await page.getByTestId('terminal-pane').first().locator('textarea').focus();
    await terminalAction(page, 'View terminal output');
    await expect(
      page.getByRole('textbox', { name: 'Accessible terminal output', exact: true })
    ).toHaveValue(/PACKAGED_READY[\s\S]*CONTEXT_PASTE/);
    await page.getByRole('button', { name: 'Close terminal output', exact: true }).click();
    await command(
      page,
      'printf \'ENV_%s_%s\\n\' "$DNAFORGE_PACKAGED_INHERITED" "$DNAFORGE_PACKAGED_EXPLICIT"'
    );
    await expect(page.getByTestId('terminal-pane').first()).toContainText(
      'ENV_after_profile-override'
    );
    await page.screenshot({ path: testInfo.outputPath('packaged-terminal.png') });
    expect(pageErrors).toEqual([]);
    await expect(
      page.locator('[data-terminal-view-id] [role="alert"], [data-terminal-surface] [role="alert"]')
    ).toHaveCount(0);
    await closeCleanly(current);
    current = undefined;
    for (const session of restored) await expect.poll(() => alive(session.pid)).toBe(false);
    await testInfo.attach('package-receipt.json', {
      body: JSON.stringify({
        appPath,
        asarSha256: createHash('sha256')
          .update(readFileSync(join(appPath, 'Contents/Resources/app.asar')))
          .digest('hex'),
        shellIds: restored.map((session) => session.id),
        checkpointVersion: 2,
        pageErrors,
      }),
      contentType: 'application/json',
    });
    passed = true;
  } catch (error) {
    if (current) {
      const native = await sessions(current.page).catch(() => []);
      const knownFixture =
        native.length > 0 && native.every((session) => session.profileId === 'packaged-bash');
      await testInfo
        .attach('terminal-failure.json', {
          body: JSON.stringify({
            sessions: native.map(
              ({ profileId, shellPath, status, shellState, integration, exitCode, commands }) => ({
                profileId,
                shellPath,
                status,
                shellState,
                integration,
                exitCode,
                commandCount: commands.length,
                ...(knownFixture ? { lastCommand: commands.at(-1) } : {}),
              })
            ),
            terminalText: knownFixture
              ? await current.page
                  .locator('[data-testid="terminal-pane"] .xterm-rows')
                  .allTextContents()
                  .then((rows) => rows.map((row) => row.slice(-16_000)))
                  .catch(() => [])
              : 'Omitted: the active profile was not the isolated fixture.',
            mainOutput: current.mainOutput(),
            pageErrors,
            protocol,
          }),
          contentType: 'application/json',
        })
        .catch(() => undefined);
    }
    throw error;
  } finally {
    await current?.app.close();
    await restoreClipboard();
    if (passed) {
      workspace.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  }
});
