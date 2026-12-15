// @electron-lane manual: owned by terminal-windows-native.yml; the ordinary fixture census is POSIX-only
/* eslint-disable no-empty-pattern -- Playwright requires fixture destructuring; these tests own their native launcher. */
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { writeTelemetrySuppressionFence } from '@waypoint/analytics-policy/telemetry-suppression-fence';
import { createTestWorkspace } from './fixtures/git-workspace';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';
import { installTerminalCompletionProcessProbe } from './helpers/terminal-completion-process-probe';
import { serializeNotebookMarkdown } from '../../apps/desktop/src/db/notebook-markdown-codec';
import {
  buildNotebookPackageMetadata,
  serializeNotebookPackageMetadata,
} from '../../apps/desktop/src/db/notebook-package';

test.skip(process.platform !== 'win32', 'Requires real Windows PowerShell and ConPTY.');
const electron = "process.getBuiltinModule('module').createRequire(process.execPath)('electron')";

interface WindowsProcessIdentity {
  pid: number;
  startedAtTicks: string;
  executable: string;
}
function processIdentity(shellPath: string, pid: number): WindowsProcessIdentity | null {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid native shell PID.');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    `  $item = Get-Process -Id ${pid} -ErrorAction Stop`,
    '} catch {',
    "  if ($_.CategoryInfo.Category -eq 'ObjectNotFound') { 'null'; exit 0 }",
    '  throw',
    '}',
    '[ordered]@{ pid = $item.Id; startedAtTicks = $item.StartTime.ToUniversalTime().Ticks.ToString(); executable = $item.Path } | ConvertTo-Json -Compress',
  ].join('\n');
  const value: unknown = JSON.parse(
    execFileSync(
      shellPath,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      {
        encoding: 'utf8',
        timeout: 10_000,
      }
    ).trim()
  );
  if (value === null) return null;
  if (
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('pid' in value) ||
    value.pid !== pid ||
    !('startedAtTicks' in value) ||
    typeof value.startedAtTicks !== 'string' ||
    !/^\d{15,20}$/.test(value.startedAtTicks) ||
    !('executable' in value) ||
    typeof value.executable !== 'string' ||
    !value.executable
  )
    throw new Error('Windows returned an incomplete native process identity.');
  return { pid, startedAtTicks: value.startedAtTicks, executable: value.executable };
}
function activeProcess(
  shellPath: string,
  session: { pid: number; shellPath: string }
): WindowsProcessIdentity {
  const identity = processIdentity(shellPath, session.pid);
  if (!identity)
    throw new Error('The native terminal shell exited before its identity was observed.');
  expect(identity.executable.toLowerCase()).toBe(session.shellPath.toLowerCase());
  return identity;
}
async function sessions(page: Page) {
  return page.evaluate(() => window.electronAPI.terminal!.list());
}
async function command(page: Page, index: number, text: string) {
  await page.getByTestId('terminal-pane').nth(index).locator('textarea').focus();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await sessions(page))[index]?.commands.at(-1)?.command).toBe(text);
  await expect
    .poll(async () => (await sessions(page))[index]?.commands.at(-1)?.finishedAt)
    .toBeTruthy();
}

test('Windows native terminal runs PowerShell, interrupts, splits, revives and stops owned shells', async ({}, testInfo) => {
  const executablePath = process.env.DNAFORGE_TERMINAL_ELECTRON;
  const shellPath = process.env.DNAFORGE_TERMINAL_PWSH;
  if (!executablePath || !shellPath)
    throw new Error('The Windows proof requires exact Electron and PowerShell paths.');
  const workspace = createTestWorkspace({ name: 'terminal Windows spaces' });
  const parent = join(homedir(), '.waypoint-test');
  mkdirSync(parent, { recursive: true });
  const userData = mkdtempSync(join(parent, 'terminal-windows-profile-'));
  writeTelemetrySuppressionFence({
    userDataPath: userData,
    reason: 'packaged_validation_test',
    expiresAtMs: Date.now() + 3_600_000,
  });
  const environment: NodeJS.ProcessEnv = {
    ...process.env,

    NODE_ENV: 'test',
    WAYPOINT_TEST: '1',
    DNAFORGE_BACKGROUND_WINDOW: '1',
    DNAFORGE_OFFLINE_ANNOTATION: '1',
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  let current: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  const errors: string[] = [];
  let passed = false;
  const launch = async (inherited: string) => {
    const result = await launchPackagedElectronOverCdp({
      executablePath,
      args: [
        resolve('apps/desktop/out/main/index.js'),
        `--user-data-dir=${userData}`,
        `--workspace=${workspace.dir}`,
        '--e2e',
      ],
      env: { ...environment, DNAFORGE_WINDOWS_INHERITED: inherited },
      timeoutMs: 60_000,
    });
    result.page.on('pageerror', (error) => errors.push(error.message));
    expect(await result.evaluateMain('process.platform')).toBe('win32');
    expect(await result.evaluateMain(`${electron}.app.isPackaged`)).toBe(false);
    await expect(result.page.getByTestId('terminal-toggle')).toBeVisible();
    return result;
  };
  try {
    current = await launch('before');
    let page = current.page;
    await page.evaluate(
      async ({ path, home }) =>
        window.electronAPI.terminal!.configureProfiles({
          profiles: [
            {
              id: 'windows-pwsh',
              name: 'Windows proof PowerShell',
              path,
              args: [],
              env: { HOME: home, DNAFORGE_WINDOWS_EXPLICIT: 'profile-override' },
            },
          ],
          defaultProfileId: 'windows-pwsh',
        }),
      { path: shellPath, home: workspace.dir }
    );
    await page.reload();
    expect(
      await current.evaluateMain<boolean>(`(${installTerminalCompletionProcessProbe.toString()})()`)
    ).toBe(true);
    const terminalStream = await page.evaluateHandle(() => {
      const captured = { data: '', truncated: false };
      window.electronAPI.terminal!.subscribe((event) => {
        if (event.kind !== 'data' || captured.truncated) return;
        if (captured.data.length + event.data.length > 32_000) captured.truncated = true;
        else captured.data += event.data;
      });
      return captured;
    });
    await page.getByTestId('terminal-toggle').click();
    await expect.poll(async () => (await sessions(page))[0]?.profileId).toBe('windows-pwsh');
    await expect.poll(async () => (await sessions(page))[0]?.shellState).toBe('prompt');
    await command(page, 0, "Write-Output ('WINDOWS_' + 'READY')");
    expect((await sessions(page))[0]!.commands.at(-1)!.exitCode).toBe(0);
    const nativePolicy = await page.evaluate(async () => {
      const port = window.electronAPI.terminal!;
      return port.configureRuntimePolicy({
        ...(await port.runtimePolicy()),
        confirmBusyClose: true,
        notifyNonzeroExit: true,
        historyLimit: 0,
        unicodeVersion: '6',
        tabStopWidth: 4,
        locale: 'utf8',
      });
    });
    expect(nativePolicy.historyLimit).toBe(0);
    expect(
      await page.evaluate(async () => {
        const port = window.electronAPI.terminal!;
        return port.closeStatus((await port.list())[0]!.id);
      })
    ).toEqual({ requiresConfirmation: false });
    const firstPane = page.getByTestId('terminal-pane').first();
    await firstPane.locator('textarea').focus();
    const countBeforeSuggestion = (await sessions(page))[0]!.commands.length;
    await page.keyboard.type('Get-Chi');
    await page.keyboard.press('Control+Space');
    const suggestions = page.getByRole('listbox', { name: 'Terminal suggestions', exact: true });
    try {
      await suggestions
        .getByRole('option')
        .filter({ has: page.getByText('Get-ChildItem', { exact: true }) })
        .click();
    } catch (error) {
      try {
        const nativeProcesses = await current.evaluateMain<unknown[]>(
          "Object.getOwnPropertyDescriptor(globalThis, '__e2e3347CompletionProcesses')?.value ?? []"
        );
        await testInfo.attach('completion-native-child-at-ui-failure', {
          body: JSON.stringify(nativeProcesses, null, 2),
          contentType: 'application/json',
        });
        const diagnostic = await page.evaluate(async () => ({
          sessions: await window.electronAPI.terminal!.list(),
          popup: document.querySelector('[aria-label="Terminal suggestions"]')?.textContent,
        }));

        const stream = await terminalStream.evaluate((captured) => ({
          truncated: captured.truncated,
          data: captured.data
            // eslint-disable-next-line no-control-regex -- Match the native OSC frame to redact its nonce.
            .replace(/\x1b\]633;E;[^\x07\x1b]*(?:\x07|\x1b\\)/g, '\x1b]633;E;redacted\x07')
            // eslint-disable-next-line no-control-regex -- Drop an incomplete native OSC frame.
            .replace(/\x1b\][^\x07\x1b]*$/, ''),
        }));
        await testInfo.attach('completion-failure-state', {
          body: JSON.stringify(
            {
              ...diagnostic,
              stream,
              nativeProcesses,
            },
            null,
            2
          ),
          contentType: 'application/json',
        });
      } catch (diagnosticError) {
        console.warn('[terminal-completion-diagnostic]', String(diagnosticError).slice(0, 1000));
      }
      throw error;
    }
    await expect(suggestions).toHaveCount(0);
    const nativeCompletionProcesses = await current.evaluateMain<
      Array<{
        exitCode?: number | null;
        killed?: boolean;
        validJson?: boolean;
        hasGetChildItem?: boolean;
      }>
    >("Object.getOwnPropertyDescriptor(globalThis, '__e2e3347CompletionProcesses')?.value ?? []");
    await testInfo.attach('completion-native-child', {
      body: JSON.stringify(nativeCompletionProcesses, null, 2),
      contentType: 'application/json',
    });
    expect(
      nativeCompletionProcesses.some(
        (child) =>
          child.exitCode === 0 && child.killed !== true && child.validJson && child.hasGetChildItem
      )
    ).toBe(true);
    expect((await sessions(page))[0]!.commands).toHaveLength(countBeforeSuggestion);
    await page.keyboard.press('Enter');
    await expect
      .poll(async () => (await sessions(page))[0]!.commands.at(-1)?.command.trim())
      .toBe('Get-ChildItem');
    await expect
      .poll(async () => (await sessions(page))[0]!.commands.at(-1)?.finishedAt)
      .toBeTruthy();
    expect((await sessions(page))[0]!.commands.at(-1)!.exitCode).toBe(0);
    await command(page, 0, 'Get-ChidlItem');
    const feedback = (await sessions(page))[0]!.commands.at(-1)!;
    expect(feedback.exitCode).not.toBe(0);
    await firstPane
      .locator(`.dnaforge-terminal-command-decoration button[data-command-id="${feedback.id}"]`)
      .click();
    const feedbackActions = page.getByRole('dialog', {
      name: 'Terminal command actions',
      exact: true,
    });
    try {
      await feedbackActions.getByRole('button', { name: 'Run Get-ChildItem', exact: true }).click();
    } catch (error) {
      try {
        const output = await page.evaluate(async (commandId) => {
          const port = window.electronAPI.terminal!;
          const session = (await port.list())[0]!;
          return port.commandOutput(session.id, commandId);
        }, feedback.id);
        await testInfo.attach('powershell-correction-at-ui-failure', {
          body: JSON.stringify(
            {
              feedback,
              output,
              actions: await feedbackActions.innerText(),
              visibleTerminal: (await firstPane.innerText()).slice(-16_000),
            },
            null,
            2
          ),
          contentType: 'application/json',
        });
      } catch (diagnosticError) {
        console.warn('[terminal-correction-diagnostic]', String(diagnosticError).slice(0, 1000));
      }
      throw error;
    }
    await expect
      .poll(async () => (await sessions(page))[0]!.commands.at(-1)?.command)
      .toBe('Get-ChildItem');
    await expect
      .poll(async () => (await sessions(page))[0]!.commands.at(-1)?.finishedAt)
      .toBeTruthy();
    expect((await sessions(page))[0]!.commands.at(-1)!.exitCode).toBe(0);
    await page.getByRole('button', { name: 'Split terminal', exact: true }).click();
    await expect.poll(async () => (await sessions(page)).length).toBe(2);
    await expect.poll(async () => (await sessions(page))[1]?.shellState).toBe('prompt');
    expect((await sessions(page))[1]!.emulation).toEqual({ unicodeVersion: '6', tabStopWidth: 4 });
    expect((await sessions(page))[0]!.emulation).toEqual({ unicodeVersion: '11', tabStopWidth: 8 });
    expect(
      await page.evaluate(async () => {
        const port = window.electronAPI.terminal!;
        return port.history((await port.list())[1]!.id);
      })
    ).toEqual({ previousCommands: [], directories: [], shellCommands: [] });
    await page.getByTestId('terminal-pane').nth(1).locator('textarea').focus();
    await page.keyboard.type('Start-Sleep -Seconds 60');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await sessions(page))[1]?.shellState).toBe('command');
    expect(
      await page.evaluate(async () => {
        const port = window.electronAPI.terminal!;
        return port.closeStatus((await port.list())[1]!.id);
      })
    ).toEqual({ requiresConfirmation: true });
    await page.keyboard.press('Control+c');
    await expect.poll(async () => (await sessions(page))[1]?.shellState).toBe('prompt');
    const before = await sessions(page);
    const beforeIdentities = new Map(
      before.map((session) => [session.id, activeProcess(shellPath, session)])
    );
    const checkpoint = join(userData, 'terminal-sessions.v1.json');
    await expect
      .poll(() => {
        try {
          return JSON.parse(readFileSync(checkpoint, 'utf8')).version;
        } catch {
          return null;
        }
      })
      .toBe(2);
    const protectedStorage = await current.evaluateMain<boolean>(
      `${electron}.safeStorage.isEncryptionAvailable()`
    );
    const raw = readFileSync(checkpoint, 'utf8');
    expect(raw).not.toContain('profile-override');
    expect(raw).not.toContain('WINDOWS_READY');
    expect(JSON.parse(raw).payload).toEqual(protectedStorage ? expect.any(String) : null);
    await current.app.close();
    expect(current.app.process().signalCode).toBeNull();
    expect(current.app.process().exitCode).toBe(0);
    current = undefined;
    for (const identity of beforeIdentities.values())
      await expect
        .poll(
          () => processIdentity(shellPath, identity.pid)?.startedAtTicks === identity.startedAtTicks
        )
        .toBe(false);
    current = await launch('after');
    page = current.page;
    if (protectedStorage) {
      await expect
        .poll(async () => (await sessions(page)).map((session) => session.id))
        .toEqual(before.map((session) => session.id));
      for (const session of await sessions(page)) {
        expect(activeProcess(shellPath, session)).not.toEqual(beforeIdentities.get(session.id));
      }
      await command(
        page,
        0,
        "Write-Output ('ENV:' + $env:DNAFORGE_WINDOWS_INHERITED + ':' + $env:DNAFORGE_WINDOWS_EXPLICIT)"
      );
      const session = (await sessions(page))[0]!;
      const output = await page.evaluate(
        ({ id, commandId }) => window.electronAPI.terminal!.commandOutput(id, commandId),
        { id: session.id, commandId: session.commands.at(-1)!.id! }
      );
      expect(output).toContain('ENV:after:profile-override');
    } else {
      const previousIds = new Set(before.map((session) => session.id));
      for (const session of await sessions(page)) expect(previousIds.has(session.id)).toBe(false);
    }
    const after = await sessions(page);
    const afterIdentities = after.map((session) => activeProcess(shellPath, session));
    await page.screenshot({ path: testInfo.outputPath('windows-native-terminal.png') });
    await current.app.close();
    expect(current.app.process().signalCode).toBeNull();
    expect(current.app.process().exitCode).toBe(0);
    current = undefined;
    for (const identity of afterIdentities)
      await expect
        .poll(
          () => processIdentity(shellPath, identity.pid)?.startedAtTicks === identity.startedAtTicks
        )
        .toBe(false);
    expect(errors).toEqual([]);
    await testInfo.attach('native-platform-receipt', {
      body: JSON.stringify(
        {
          platform: process.platform,
          arch: process.arch,
          source: process.env.GITHUB_SHA,
          shellPath,
          protectedStorage,
          checkpointVersion: 2,
          followup: { nativePowerShellCompletion: true, powerShellFeedback: true, nativePolicy },
          sessions: before.map((session) => session.id),
          beforeProcessGenerations: [...beforeIdentities.values()],
          restoredProcessGenerations: afterIdentities,
        },
        null,
        2
      ),
      contentType: 'application/json',
    });
    passed = true;
  } finally {
    if (current) {
      await testInfo.attach('main-output', {
        body: current.mainOutput(),
        contentType: 'text/plain',
      });
      await current.app.close();
    }
    if (passed) {
      workspace.cleanup();
      rmSync(userData, { recursive: true, force: true });
    }
  }
});

async function reviewNotebookConflict(page: Page) {
  const status = page.getByTestId('notebook-sync-status');
  await expect(status).toBeVisible();
  const dialog = page.getByRole('dialog', { name: 'Notebook changes', exact: true });
  if (!(await dialog.isVisible())) await status.click();
  await expect(
    dialog.getByText('This notebook changed outside DNAForge. Choose which version to keep.', {
      exact: true,
    })
  ).toBeVisible();
  return dialog;
}

test('Windows native canvas cycles within its pane and preserves Save, Discard and Cancel through restart', async ({}, testInfo) => {
  test.setTimeout(180_000);
  const executablePath = process.env.DNAFORGE_TERMINAL_ELECTRON;
  const shellPath = process.env.DNAFORGE_TERMINAL_PWSH;
  if (!executablePath || !shellPath)
    throw new Error('Windows canvas proof requires the existing native runner paths.');
  const workspace = createTestWorkspace({ name: 'Windows native canvas spaces' });
  const titles = ['Windows Save proof', 'Windows Discard proof', 'Windows Other pane'];
  const markdownPaths = titles.map((title, index) => {
    const root = join(workspace.dir, title);
    mkdirSync(join(root, '.forge'), { recursive: true });
    const id = `windows-cv2-${index}`;
    const markdownFileName = `${title}.md`;
    const serialized = serializeNotebookMarkdown({
      identity: { id, title, formatVersion: 2 },
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: `ORIGINAL_WINDOWS_${index}` }] },
        ],
      },
    });
    writeFileSync(
      join(root, '.forge', 'notebook.json'),
      serializeNotebookPackageMetadata(
        buildNotebookPackageMetadata({ id, title, markdownFileName })
      )
    );
    const path = join(root, markdownFileName);
    writeFileSync(path, serialized.markdown);
    for (const payload of serialized.payloads) {
      const payloadPath = join(root, payload.relativePath);
      mkdirSync(dirname(payloadPath), { recursive: true });
      writeFileSync(payloadPath, payload.content);
    }
    return path;
  });
  workspace.git('add .');
  workspace.git('commit -m "Seed native Windows canvas notebooks"');
  const parent = join(homedir(), '.waypoint-test');
  mkdirSync(parent, { recursive: true });
  const userData = mkdtempSync(join(parent, 'canvas-windows-profile-'));
  writeTelemetrySuppressionFence({
    userDataPath: userData,
    reason: 'packaged_validation_test',
    expiresAtMs: Date.now() + 3_600_000,
  });
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'test',
    WAYPOINT_TEST: '1',
    DNAFORGE_ALLOW_SCENARIO_MUTATION: '1',
    DNAFORGE_BACKGROUND_WINDOW: '1',
    DNAFORGE_OFFLINE_ANNOTATION: '1',
    POSTHOG_API_KEY: '',
    POSTHOG_HOST: 'http://127.0.0.1:1',
    VITE_POSTHOG_API_KEY: '',
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  let current: Awaited<ReturnType<typeof launchPackagedElectronOverCdp>> | undefined;
  let passed = false;
  const errors: string[] = [];
  const launch = async () => {
    const result = await launchPackagedElectronOverCdp({
      executablePath,
      args: [
        resolve('apps/desktop/out/main/index.js'),
        `--user-data-dir=${userData}`,
        `--workspace=${workspace.dir}`,
        '--e2e',
      ],
      env: environment,
      timeoutMs: 60_000,
    });
    result.page.on('pageerror', (error) => errors.push(error.message));
    expect(await result.evaluateMain('process.platform')).toBe('win32');
    expect(await result.evaluateMain(`${electron}.app.getPath('userData')`)).toBe(userData);
    await expect(result.page.getByTestId('files-button')).toBeVisible();
    return result;
  };
  try {
    current = await launch();
    let page = current.page;
    const open = async (title: string) => {
      await page.locator(`[data-testid="file-tree-item"][data-entry-name="${title}"]`).dblclick();
      const target = page.getByRole('tab', { name: new RegExp(title) });
      await expect(target).toHaveAttribute('aria-selected', 'true');
      const id = await target.getAttribute('data-tab-id');
      if (!id) throw new Error('Native Windows notebook did not own a canvas tab.');
      return id;
    };
    const ids: string[] = [];
    for (const title of titles) ids.push(await open(title));
    const tab = (id: string) => page.locator(`[role="tab"][data-tab-id="${id}"]`);
    await tab(ids[2]).click({ button: 'right' });
    await page
      .getByTestId('tab-context-menu')
      .getByRole('menuitem', { name: 'Split Down', exact: true })
      .click();
    await tab(ids[0]).click();
    await page.keyboard.press('Control+Tab');
    await expect(tab(ids[1])).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Control+Tab');
    await expect(tab(ids[0])).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Control+Shift+Tab');
    await expect(tab(ids[1])).toHaveAttribute('aria-selected', 'true');
    await expect(tab(ids[2])).toHaveAttribute('aria-selected', 'true');
    await page.evaluate(() => {
      const consume = (event: KeyboardEvent) => {
        if (!event.ctrlKey || event.key !== 'Tab') return;
        event.preventDefault();
        window.removeEventListener('keydown', consume, { capture: true });
      };
      window.addEventListener('keydown', consume, { capture: true });
    });
    await page.keyboard.press('Control+Tab');
    await expect(tab(ids[1])).toHaveAttribute('aria-selected', 'true');
    await tab(ids[2]).click();
    await page.keyboard.press('Control+Tab');
    await expect(tab(ids[2])).toHaveAttribute('aria-selected', 'true');
    await expect(tab(ids[1])).toHaveAttribute('aria-selected', 'true');
    await tab(ids[1]).click({ button: 'right' });
    await expect(page.getByTestId('tab-context-menu')).toBeVisible();
    await page.keyboard.press('Control+Tab');
    await expect(tab(ids[1])).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await tab(ids[2]).click({ button: 'right' });
    await page
      .getByTestId('tab-context-menu')
      .getByRole('menuitem', { name: 'Join All Panes', exact: true })
      .click();
    for (const id of ids) await expect(tab(id)).toBeVisible();
    for (const [index, resolution] of [
      [0, 'save'],
      [1, 'discard'],
    ] as const) {
      await tab(ids[index]).click();
      const editor = page.locator('.ProseMirror:visible');
      await expect(editor).toHaveCount(1);
      const original = readFileSync(markdownPaths[index], 'utf8');
      await editor.click();
      await page.keyboard.press('End');
      await page.keyboard.type(` LOCAL_WINDOWS_${resolution}`);
      await expect(editor).toContainText(`LOCAL_WINDOWS_${resolution}`);
      await page.keyboard.press('Control+Tab');
      await expect(tab(ids[index])).toHaveAttribute('aria-selected', 'true');
      const external = original.replace(`ORIGINAL_WINDOWS_${index}`, `EXTERNAL_WINDOWS_${index}`);
      const temporary = markdownPaths[index] + `.external-${process.pid}`;
      writeFileSync(temporary, external);
      renameSync(temporary, markdownPaths[index]);
      await reviewNotebookConflict(page);
      const close = async () => {
        await tab(ids[index]).hover();
        await tab(ids[index]).locator('[data-testid^="tab-close-"]').click();
        await expect(
          page.getByRole('dialog', { name: 'Do you want to save changes?' })
        ).toBeVisible();
      };
      await close();
      await page.keyboard.press('Control+Tab');
      await expect(tab(ids[index])).toHaveAttribute('aria-selected', 'true');
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(editor).toContainText(`LOCAL_WINDOWS_${resolution}`);
      if (resolution === 'save') {
        await close();
        await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(tab(ids[index])).toBeVisible();
        expect(readFileSync(markdownPaths[index], 'utf8')).toBe(external);
        const conflict = await reviewNotebookConflict(page);
        await conflict.getByRole('button', { name: 'Keep my edits', exact: true }).click();
        await page.keyboard.press('Control+s');
        await expect
          .poll(() => readFileSync(markdownPaths[index], 'utf8'))
          .toContain('LOCAL_WINDOWS_save');
        await expect(tab(ids[index]).locator('[data-tab-dirty="true"]')).toHaveCount(0);
        await tab(ids[index]).hover();
        await tab(ids[index]).locator('[data-testid^="tab-close-"]').click();
      } else {
        await close();
        await page
          .getByRole('dialog')
          .getByRole('button', { name: "Don't Save", exact: true })
          .click();
        expect(readFileSync(markdownPaths[index], 'utf8')).toBe(external);
      }
      await expect(tab(ids[index])).toHaveCount(0);
    }
    const before = processIdentity(shellPath, current.app.process().pid);
    if (!before) throw new Error('Windows canvas process identity was unavailable before restart.');
    await current.app.close();
    expect(current.app.process().exitCode).toBe(0);
    current = undefined;
    await expect
      .poll(() => processIdentity(shellPath, before.pid)?.startedAtTicks === before.startedAtTicks)
      .toBe(false);
    current = await launch();
    page = current.page;
    await expect(tab(ids[2])).toBeVisible();
    await open(titles[0]);
    await expect(page.locator('.ProseMirror:visible')).toContainText('LOCAL_WINDOWS_save');
    await open(titles[1]);
    await expect(page.locator('.ProseMirror:visible')).toContainText('EXTERNAL_WINDOWS_1');
    await expect(page.locator('.ProseMirror:visible')).not.toContainText('LOCAL_WINDOWS_discard');
    expect(errors).toEqual([]);
    await testInfo.attach('native-Windows-canvas-receipt', {
      body: JSON.stringify(
        {
          platform: process.platform,
          source: process.env.GITHUB_SHA,
          compiledMainSha256: createHash('sha256')
            .update(readFileSync(resolve('apps/desktop/out/main/index.js')))
            .digest('hex'),
          beforeProcess: before,
          currentProcess: processIdentity(shellPath, current.app.process().pid),
          paneCycleAndMenuGuards: true,
          cancelRetainedEdits: true,
          conflictingSaveRefused: true,
          savedContentReopened: true,
          discardPreservedExternalAuthority: true,
        },
        null,
        2
      ),
      contentType: 'application/json',
    });
    passed = true;
  } finally {
    if (current) {
      await testInfo.attach('canvas-main-output', {
        body: current.mainOutput(),
        contentType: 'text/plain',
      });
      await current.app.close();
      expect(current.app.process().exitCode).toBe(0);
    }
    if (passed) {
      workspace.cleanup();
      rmSync(userData, { recursive: true, force: true });
    }
  }
});
