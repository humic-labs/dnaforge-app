// @electron-lane linux
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { randomUUID } from 'node:crypto';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:net';
import {
  terminalLauncher,
  workspaceTerminalTabs,
  newWorkspaceTerminalTab,
  newShellLabel,
} from './helpers/terminal-navigation';
import { preserveTerminalClipboard } from './helpers/terminal-clipboard-snapshot';
import {
  captureNativeClipboardFormats,
  restoreNativeClipboardFormats,
} from './helpers/native-clipboard-formats';
import type { TerminalSession } from '../../apps/desktop/src/shared/terminal-ipc';
import { isSupportedSequencePath } from '../../apps/desktop/src/shared/scientific-file-types';
import { waitForPackagedSequence } from './helpers/workspace-file-tree-readiness';
import { restoreNativeViewport } from './helpers/native-viewport-restore';

const outsideFixtureFolders = new Map<string, string[]>();

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use, testInfo) => {
    const workspace = createTestWorkspace({
      name: testInfo.title.startsWith('home-relative detected links')
        ? 'terminal-links'
        : 'terminal spaces',
    });
    const literalPath = join(workspace.dir, 'literal name;$(not-run).txt');
    const linkPath = join(workspace.dir, 'terminal-link.txt');
    const commandPath = join(workspace.dir, 'terminal-commands.txt');
    const emulationPath = join(workspace.dir, 'terminal-emulation.py');
    const mousePath = join(workspace.dir, 'terminal-mouse.txt');
    const scriptPath = join(workspace.dir, 'terminal script;$(not-run).sh');
    writeFileSync(scriptPath, "#!/bin/sh\nprintf 'RUN_FILE_%s\\n' 'SAVED'\n");
    chmodSync(scriptPath, 0o755);
    writeFileSync(literalPath, 'literal file contents');
    if (testInfo.title.startsWith('native completion')) {
      for (const name of ['literal!file.txt', '~root']) {
        const path = join(workspace.dir, name);
        writeFileSync(path, `LITERAL_RESULT:${name}\n`);
        workspace.files.push(path);
      }
    }
    writeFileSync(linkPath, ['FIRST', 'LINK_TARGET', 'THIRD', ''].join(String.fromCharCode(10)));
    writeFileSync(
      commandPath,
      ["printf 'EDITOR_%s\\n' 'SELECTED'", "printf 'EDITOR_%s\\n' 'CURRENT_LINE'", ''].join('\n')
    );
    writeFileSync(mousePath, 'ABCDEFGHIJ\n0123456789\n');
    if (testInfo.title.startsWith('word fallback')) {
      for (const relativePath of [
        'docs/deep/terminal-word-target.txt',
        'alpha/shared-link.txt',
        'beta/shared-link.txt',
        'docs/report[1]{x,y}.txt',
        'docs/report:final.txt',
        'docs/report',
      ]) {
        const path = join(workspace.dir, relativePath);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, 'FIRST_LINE\nSECOND_LINE\nTHIRD_LINE\n');
        workspace.files.push(path);
      }
    }
    writeFileSync(
      emulationPath,
      String.raw`import os, select, sys, termios, tty
fd = sys.stdin.fileno()
original = termios.tcgetattr(fd)
reply = b''
text = 'e\u0301\u6f22\u5b57\U0001f642'
try:
    tty.setraw(fd)
    os.write(sys.stdout.fileno(), ('\x1b[3J\x1b[2J\x1b[H' + text + '\x1b[6n').encode('utf-8'))
    while not reply.endswith(b'R') and len(reply) < 128:
        readable, _, _ = select.select([fd], [], [], 5)
        if not readable:
            break
        reply += os.read(fd, 128)
finally:
    termios.tcsetattr(fd, termios.TCSADRAIN, original)
print('\r\nCURSOR_HEX:' + reply.hex(), flush=True)
print('UNICODE_TEXT:' + text, flush=True)
`
    );
    workspace.files.push(literalPath, linkPath, commandPath, emulationPath, mousePath, scriptPath);
    workspace.git('add .');
    workspace.git('commit -m "Terminal file fixtures"');
    const previousZdotdir = process.env.ZDOTDIR;
    const fixtureZdotdir = mkdtempSync(join(tmpdir(), 'e2e3347-terminal-fixture-zsh-'));
    try {
      for (const file of ['.zshenv', '.zprofile', '.zshrc', '.zlogin'])
        writeFileSync(join(fixtureZdotdir, file), '');
      process.env.ZDOTDIR = fixtureZdotdir;
      await use(workspace);
    } finally {
      if (previousZdotdir === undefined) delete process.env.ZDOTDIR;
      else process.env.ZDOTDIR = previousZdotdir;
      rmSync(fixtureZdotdir, { recursive: true, force: true });
      for (const folder of outsideFixtureFolders.get(workspace.dir) ?? []) {
        rmSync(folder, { recursive: true, force: true });
      }
      outsideFixtureFolders.delete(workspace.dir);
      workspace.cleanup();
    }
  },
});

const inheritedReferenceRoot = process.env.DNAFORGE_REFERENCE_ASSET_ROOT;
let referenceRoot: string;
test.beforeAll(() => {
  referenceRoot = mkdtempSync(join(tmpdir(), 'e2e3347-terminal-reference-cache-'));
  process.env.DNAFORGE_REFERENCE_ASSET_ROOT = referenceRoot;
});
test.afterAll(() => {
  if (inheritedReferenceRoot === undefined) delete process.env.DNAFORGE_REFERENCE_ASSET_ROOT;
  else process.env.DNAFORGE_REFERENCE_ASSET_ROOT = inheritedReferenceRoot;
  if (referenceRoot) rmSync(referenceRoot, { recursive: true, force: true });
});

async function nativeSessions(page: Page): Promise<TerminalSession[]> {
  return page.evaluate(() => window.electronAPI.terminal!.list());
}

async function openDockTerminal(page: Page): Promise<void> {
  const restored = (await nativeSessions(page))[0];
  if (restored && !workspaceTerminalTabs)
    await expect(
      page.locator(`[data-testid="terminal-pane"][data-terminal-id="${restored.id}"]`)
    ).toBeAttached();
  if (workspaceTerminalTabs) {
    if (!(await page.getByTestId('terminal-pane').filter({ visible: true }).count())) {
      if (restored) await page.keyboard.press('Control+Backquote');
      else await terminalLauncher(page).click();
    }
  } else {
    if ((await page.getByTestId('terminal-dock').getAttribute('data-open')) !== 'true')
      await terminalLauncher(page).click();
    await expect(page.getByTestId('terminal-dock')).toHaveAttribute('data-open', 'true');
  }

  await expect(page.getByTestId('terminal-pane').filter({ visible: true }).first()).toBeVisible();
  await expect
    .poll(async () => (await nativeSessions(page)).some((session) => session.integration))
    .toBe(true);
  if (
    !workspaceTerminalTabs &&
    (await page.getByTestId('terminal-dock').getAttribute('data-presentation')) === 'editor'
  ) {
    await (await terminalControl(page, 'button', 'Move terminal to panel')).click();
    await expect(page.getByTestId('terminal-dock')).toHaveAttribute('data-presentation', 'panel');
  }
}

async function expectTerminalCount(page: Page, count: number) {
  if (workspaceTerminalTabs)
    await expect.poll(async () => (await nativeSessions(page)).length).toBe(count);
  else await expect(page.getByTestId('terminal-pane')).toHaveCount(count);
}

async function revealProjectFiles(page: Page) {
  const tree = page.getByRole('tree', { name: 'Project files' });
  if (!(await tree.isVisible())) await page.getByRole('button', { name: /^Explorer/ }).click();
  await expect(tree).toBeVisible();
}

async function chooseTerminalSetting(page: Page, name: string, option: string) {
  await page.getByRole('combobox', { name, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

const settingsReturnSurface = new WeakMap<Page, 'terminal' | 'documents'>();

async function terminalControl(
  page: Page,
  role: 'button' | 'combobox',
  name: string
): Promise<Locator> {
  if (await page.getByTestId('settings-panel').isVisible()) {
    const back =
      settingsReturnSurface.get(page) === 'terminal'
        ? page.getByTestId('terminal-toggle')
        : page.getByRole('button', { name: /^Explorer/ });
    if (name === 'Terminal settings') return back;
    await back.click();
  }
  const control = page.getByRole(role, { name, exact: true });
  if (!(await control.isVisible())) {
    settingsReturnSurface.set(
      page,
      (await page.getByTestId('terminal-workspace').isVisible()) ? 'terminal' : 'documents'
    );
    await page.getByLabel('Terminal actions', { exact: true }).click();
  }
  return control;
}

async function returnTerminalToMainWindow(floating: Page) {
  const returnControl = await terminalControl(floating, 'button', 'Return terminal to main window');
  await Promise.all([
    floating.waitForEvent('close'),
    returnControl.click().catch((error: unknown) => {
      if (
        !floating.isClosed() ||
        !(error instanceof Error) ||
        !error.message.includes('Target page, context or browser has been closed')
      )
        throw error;
    }),
  ]);
}

async function resizeAppWindowHeight(app: ElectronApplication, page: Page, delta: number) {
  const window = await app.browserWindow(page);
  await window.evaluate((target, change) => {
    const [width, height] = target.getContentSize();
    target.setContentSize(width!, height! + change);
  }, delta);
}

async function setRuntimePolicySwitch(page: Page, name: string, checked: boolean) {
  const control = page.getByRole('switch', { name, exact: true });
  await expect(control).toBeEnabled();
  if ((await control.isChecked()) !== checked) await control.click();
  await expect(control).toBeChecked({ checked });
}

async function terminalText(pane: Locator): Promise<string> {
  return pane.evaluate((element) => {
    const read = (element as HTMLElement & { __terminalReadViewport?: () => string })
      .__terminalReadViewport;
    if (!read) throw new Error('The rendered terminal viewport probe is unavailable.');
    return read();
  });
}

async function unwrappedViewportText(pane: Locator): Promise<string> {
  return (await terminalText(pane)).replaceAll('\n', '');
}

async function logicalTerminalText(pane: Locator): Promise<string> {
  return pane.evaluate((element) => {
    const read = (element as HTMLElement & { __terminalReadBuffer?: () => string })
      .__terminalReadBuffer;
    if (!read) throw new Error('The terminal buffer probe is unavailable in this test build.');
    return read();
  });
}

async function useDomRenderer(page: Page): Promise<void> {
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await page.getByRole('combobox', { name: 'Graphics acceleration', exact: true }).click();
  await page.getByRole('option', { name: 'Off', exact: true }).click();
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await expect(
    page.getByTestId('terminal-pane').first().locator('.dnaforge-terminal-emulator > .xterm')
  ).toHaveAttribute('data-terminal-renderer', 'dom');
}

async function useFixtureBash(page: Page, home: string, shellPath = '/bin/bash'): Promise<void> {
  await page.evaluate(
    async ({ directory, shellPath }) => {
      await window.electronAPI.terminal!.configureProfiles({
        profiles: [
          {
            id: 'fixture-bash',
            name: 'Fixture Bash',
            path: shellPath,
            args: ['-i'],
            env: { HOME: directory, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
          },
        ],
        defaultProfileId: 'fixture-bash',
      });
    },
    { directory: home, shellPath }
  );
  await page.reload();
}

async function useLifecycleDefaultShell(page: Page, home: string): Promise<void> {
  await page.evaluate(async (directory) => {
    const terminal = window.electronAPI.terminal!;
    const profile = (await terminal.profiles())[0];
    if (!profile) throw new Error('No native shell is available.');
    await terminal.configureProfiles({
      profiles: [
        {
          ...profile,
          id: 'lifecycle-default',
          name: 'Lifecycle default shell',
          env: {
            ...profile.env,
            HOME: directory,
            ZDOTDIR: directory,
            DNAFORGE_TERMINAL_LAUNCH_TEST: 'profile-override',
          },
        },
      ],
      defaultProfileId: 'lifecycle-default',
    });
  }, home);
  await page.reload();
}

async function command(page: Page, pane: Locator, text: string): Promise<void> {
  if (workspaceTerminalTabs) {
    if (!(await pane.isVisible())) await page.keyboard.press('Control+Backquote');
  } else if ((await page.getByTestId('terminal-dock').getAttribute('data-open')) === 'false') {
    await openDockTerminal(page);
  }
  await pane.locator('textarea').focus();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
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

function foregroundSleepPids(shellPid: number): number[] {
  return execFileSync('ps', ['-axo', 'pid=,ppid=,stat=,comm='], { encoding: 'utf8' })
    .split('\n')
    .flatMap((line) => {
      const [pid, parent, state, ...command] = line.trim().split(/\s+/);
      return Number(parent) === shellPid &&
        state?.includes('+') &&
        /(?:^|\/)sleep$/.test(command.join(' '))
        ? [Number(pid)]
        : [];
    });
}

test('sticky scroll preserves the styled command through scrolling, reload and alternate screens', async ({
  page,
}, testInfo) => {
  await openDockTerminal(page);
  await useDomRenderer(page);
  const pane = page.getByTestId('terminal-pane').first();
  await expect.poll(async () => (await nativeSessions(page))[0]?.shellState).toBe('prompt');
  const session = (await nativeSessions(page))[0]!;
  await command(page, pane, "PS1=$'\\e[31mPIN_PROMPT> \\e[0m'; PROMPT=$PS1");
  await expect
    .poll(async () => (await nativeSessions(page))[0]!.commands.at(-1)?.finishedAt)
    .toBeTruthy();
  await command(page, pane, "for i in {1..120}; do printf 'STICKY_%03d\\n' $i; done");
  await expect.poll(() => logicalTerminalText(pane)).toContain('STICKY_120');
  const sticky = pane.locator('.dnaforge-terminal-sticky-scroll');
  await expect(sticky).toBeVisible();
  await expect(sticky).toContainText('PIN_PROMPT>');
  let channels: number[] = [];
  await expect
    .poll(async () => {
      const color = await sticky
        .locator('.xterm-rows span')
        .filter({ hasText: 'PIN_PROMPT>' })
        .first()
        .evaluate((element) => getComputedStyle(element).color);
      channels = color.match(/\d+/g)?.map(Number) ?? [];
      return channels.length;
    })
    .toBeGreaterThanOrEqual(3);
  const [red, green, blue] = channels;
  expect(red).toBeGreaterThan(green + 80);
  expect(red).toBeGreaterThan(blue + 80);
  await sticky.click();
  await expect(sticky).toBeHidden();
  await expect.poll(() => terminalText(pane)).toContain('PIN_PROMPT>');
  const scroll = async (key: 'PageUp' | 'PageDown') => {
    await pane
      .getByRole('textbox', { name: 'Terminal input' })
      .evaluate((input: HTMLElement) => input.focus({ preventScroll: true }));
    await page.keyboard.press(`Shift+${key}`);
  };
  await scroll('PageDown');
  await expect(sticky).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('sticky-scroll.png') });
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await page
    .getByRole('switch', { name: 'Keep command visible while scrolling', exact: true })
    .uncheck();
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await scroll('PageDown');
  await expect(sticky).toBeHidden();
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await page
    .getByRole('switch', { name: 'Keep command visible while scrolling', exact: true })
    .check();
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await page.reload();
  await expect(pane).toBeVisible();
  await scroll('PageUp');
  await expect(sticky).toBeVisible();
  expect((await nativeSessions(page))[0]!.pid).toBe(session.pid);
  await command(page, pane, "printf '\\033[?1049h'; sleep 2; printf '\\033[?1049l'");
  await expect.poll(async () => (await nativeSessions(page))[0]!.alternateScreen).toBe(true);
  await expect(sticky).toBeHidden();
  await expect.poll(async () => (await nativeSessions(page))[0]!.alternateScreen).toBe(false);
  await scroll('PageUp');
  await expect(sticky).toBeVisible();
});

test('command decorations follow real status, actions, preferences, reload and clear', async ({
  page,
  electronApp,
}) => {
  await openDockTerminal(page);
  const pane = page.getByTestId('terminal-pane').first();
  const session = (await nativeSessions(page))[0]!;
  await expect.poll(async () => (await nativeSessions(page))[0]?.shellState).toBe('prompt');
  const text = "printf 'DECORATION_%s\\n' 'OK'";
  await command(page, pane, text);
  const detected = async () =>
    (await nativeSessions(page))[0]!.commands.find((item) => item.command === text);
  await expect.poll(async () => (await detected())?.finishedAt).toBeTruthy();
  const completed = (await detected())!;
  const marker = (id: string) =>
    pane.locator(`.dnaforge-terminal-command-decoration button[data-command-id="${id}"]`);
  await expect(marker(completed.id!)).toHaveAttribute('data-status', 'success');
  const clipboard = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
  try {
    await marker(completed.id!).click();
    const actions = page.getByRole('dialog', { name: 'Terminal command actions', exact: true });
    await actions.getByRole('button', { name: 'Copy command', exact: true }).click();
    await expect
      .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(text);
    await marker(completed.id!).click();
    await actions.getByRole('button', { name: 'View command output', exact: true }).click();
    const output = page.getByRole('dialog', { name: 'Terminal output', exact: true });
    await expect(
      output.getByRole('textbox', { name: 'Accessible terminal output', exact: true })
    ).toHaveValue('DECORATION_OK\n');
    await output.getByRole('button', { name: 'Close terminal output', exact: true }).click();
    await command(page, pane, 'sleep 2; false');
    await expect
      .poll(async () => (await nativeSessions(page))[0]!.commands.at(-1)?.command)
      .toBe('sleep 2; false');
    const failedId = (await nativeSessions(page))[0]!.commands.at(-1)!.id!;
    await expect(marker(failedId)).toHaveAttribute('data-status', 'running');
    await expect(marker(failedId)).toHaveAttribute('data-status', 'error');
    await expect(marker(failedId)).toHaveAttribute('aria-label', 'Exit code 1: sleep 2; false');
    await (await terminalControl(page, 'button', 'Terminal settings')).click();
    await chooseTerminalSetting(page, 'Command markers', 'Scrollbar');
    await (await terminalControl(page, 'button', 'Terminal settings')).click();
    await expect(marker(failedId)).toBeHidden();
    await expect(pane.locator('.xterm-decoration-overview-ruler')).toBeVisible();
    await (await terminalControl(page, 'button', 'Terminal settings')).click();
    await chooseTerminalSetting(page, 'Command markers', 'Gutter and scrollbar');
    await (await terminalControl(page, 'button', 'Terminal settings')).click();
    await expect(marker(failedId)).toBeVisible();
    await page.reload();
    await expect(marker(completed.id!)).toHaveAttribute('data-status', 'success');
    await expect(marker(failedId)).toHaveAttribute('data-status', 'error');
    expect((await nativeSessions(page))[0]!.pid).toBe(session.pid);
    await page.evaluate((id) => window.electronAPI.terminal!.clear(id), session.id);
    await expect(pane.locator('.dnaforge-terminal-command-decoration button')).toHaveCount(0);
    await command(page, pane, "printf 'AFTER_CLEAR_%s\\n' 'OK'");
    await expect.poll(() => logicalTerminalText(pane)).toContain('AFTER_CLEAR_OK');
  } finally {
    await page.evaluate((text) => window.electronAPI.clipboard.writeText(text), clipboard);
  }
});

test('live terminal groups reorder, join and unsplit without replacing their panes or processes', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDockTerminal(page);
  const first = page.getByTestId('terminal-pane').first();
  await command(page, first, "printf 'GROUP_%s\\n' 'FIRST'");
  await expect.poll(() => logicalTerminalText(first)).toContain('GROUP_FIRST');
  const firstSession = (await nativeSessions(page))[0]!;
  await first.locator('textarea').focus();
  await page.keyboard.type("printf 'MOVED_%s\\n' 'UNFINISHED'");
  await page.getByRole('button', { name: 'Split terminal', exact: true }).click();
  await expect(page.getByTestId('terminal-pane')).toHaveCount(2);
  const secondSession = (await nativeSessions(page))[1]!;
  const pane = (id: string) => page.locator(`[data-terminal-id="${id}"]`);
  const row = (id: string) => page.locator(`[data-terminal-tab-id="${id}"]`);
  await command(page, pane(secondSession.id), "printf 'GROUP_%s\\n' 'SECOND'");
  await page.getByRole('button', { name: newShellLabel, exact: true }).click();
  await expect(page.getByTestId('terminal-pane')).toHaveCount(3);
  const thirdSession = (await nativeSessions(page))[2]!;
  await command(page, pane(thirdSession.id), "printf 'GROUP_%s\\n' 'THIRD'");
  await expect.poll(() => logicalTerminalText(pane(thirdSession.id))).toContain('GROUP_THIRD');
  const order = () =>
    page
      .locator('[data-terminal-tab-id]')
      .evaluateAll((rows) => rows.map((element) => element.getAttribute('data-terminal-tab-id')));
  const afterTab = (id: string) =>
    row(id).evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return { x: bounds.width * 0.75, y: bounds.height / 2 };
    });
  await row(firstSession.id).dragTo(row(thirdSession.id), {
    targetPosition: await afterTab(thirdSession.id),
  });
  await expect.poll(order).toEqual([thirdSession.id, firstSession.id, secondSession.id]);
  await page.reload();
  await expect.poll(order).toEqual([thirdSession.id, firstSession.id, secondSession.id]);
  const mounted = await pane(firstSession.id).elementHandle();
  await row(thirdSession.id).getByRole('tab').click();
  await row(firstSession.id).dragTo(pane(thirdSession.id), { targetPosition: { x: 20, y: 20 } });
  await expect.poll(order).toEqual([firstSession.id, thirdSession.id, secondSession.id]);
  await row(firstSession.id).dragTo(row(thirdSession.id), {
    targetPosition: await afterTab(thirdSession.id),
  });
  await expect.poll(order).toEqual([thirdSession.id, firstSession.id, secondSession.id]);
  await expect(page.locator('[data-testid="terminal-pane"]:visible')).toHaveCount(2);
  expect(await mounted!.evaluate((element) => element.isConnected)).toBe(true);
  expect(
    await pane(firstSession.id).evaluate((element, previous) => element === previous, mounted)
  ).toBe(true);
  await pane(firstSession.id).locator('textarea').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => logicalTerminalText(pane(firstSession.id))).toContain('MOVED_UNFINISHED');
  await (await terminalControl(page, 'button', 'Unsplit terminal')).click();
  await expect.poll(order).toEqual([thirdSession.id, secondSession.id, firstSession.id]);
  expect(await mounted!.evaluate((element) => element.isConnected)).toBe(true);
  await page.reload();
  await expect.poll(order).toEqual([thirdSession.id, secondSession.id, firstSession.id]);
  const current = await nativeSessions(page);
  expect(current.map((session) => [session.id, session.pid])).toEqual(
    [firstSession, secondSession, thirdSession].map((session) => [session.id, session.pid])
  );
  await expect.poll(() => logicalTerminalText(pane(firstSession.id))).toContain('MOVED_UNFINISHED');
  await pane(firstSession.id).locator('textarea').focus();
  await page.keyboard.press(
    process.platform === 'darwin' ? 'Meta+Shift+BracketLeft' : 'Control+PageUp'
  );
  await expect(row(secondSession.id).getByRole('tab')).toHaveAttribute('aria-selected', 'true');
  await row(secondSession.id).getByRole('tab').focus();
  await page.keyboard.press('ArrowDown');
  await expect(row(firstSession.id).getByRole('tab')).toHaveAttribute('aria-selected', 'true');
  await expect(row(firstSession.id).getByRole('tab')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(row(secondSession.id).getByRole('tab')).toHaveAttribute('aria-selected', 'true');
  await expect(row(secondSession.id).getByRole('tab')).toBeFocused();
  await page.keyboard.press('Delete');
  await expect.poll(() => alive(secondSession.pid)).toBe(false);
  await expect(row(secondSession.id)).toHaveCount(0);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('terminal preferences, clipboard context menu and accessible output use the live shell', async ({
  page,
  electronApp,
}) => {
  expect(await page.evaluate(() => 'readText' in window.electronAPI.clipboard)).toBe(false);
  await page.waitForFunction(() => !navigator.userActivation.isActive);

  const cdp = await page.context().newCDPSession(page);
  try {
    const result = await cdp.send('Runtime.evaluate', {
      expression:
        "window.electronAPI.terminal.paste('no-session', true).then(() => null, error => error.message)",
      awaitPromise: true,
      returnByValue: true,
      userGesture: false,
    });
    expect(result.result.value).toContain('requires a user gesture');
  } finally {
    await cdp.detach();
  }

  const restoreNativeClipboard =
    process.platform === 'darwin' ? await preserveTerminalClipboard() : null;
  const originalClipboard = restoreNativeClipboard
    ? null
    : await electronApp.evaluate(captureNativeClipboardFormats);
  try {
    await openDockTerminal(page);
    await useDomRenderer(page);
    const pane = page.getByTestId('terminal-pane');
    await command(page, pane, "printf 'CONTROL_%s\\n' 'OUTPUT'");
    await expect.poll(() => logicalTerminalText(pane)).toContain('CONTROL_OUTPUT');
    const before = (await nativeSessions(page))[0]!;
    await (await terminalControl(page, 'button', 'Terminal settings')).click();
    await page.getByRole('textbox', { name: 'Font family', exact: true }).fill('Menlo, monospace');
    await chooseTerminalSetting(page, 'Cursor shape', 'Bar');
    await page.getByRole('switch', { name: 'Blink cursor', exact: true }).uncheck();
    await page.getByRole('spinbutton', { name: 'Line height', exact: true }).fill('1.3');
    await chooseTerminalSetting(page, 'Right click', 'Context menu');
    await page.getByRole('switch', { name: 'Copy on selection', exact: true }).check();
    await (await terminalControl(page, 'button', 'Terminal settings')).click();
    await pane.locator('textarea').focus();
    await expect(pane.locator('.xterm-cursor-bar')).toHaveCount(1);
    if (process.platform === 'darwin') await page.keyboard.press('Meta+a');
    else {
      await pane.locator('.dnaforge-terminal-emulator .xterm-screen').click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Select all terminal text', exact: true }).click();
    }
    await expect
      .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
      .toContain('CONTROL_OUTPUT');
    await pane.locator('.dnaforge-terminal-emulator .xterm-screen').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy terminal selection', exact: true }).click();
    await expect
      .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
      .toContain('CONTROL_OUTPUT');
    await page.evaluate(() =>
      window.electronAPI.clipboard!.writeText("printf 'CONTEXT_%s\\n' 'PASTE'")
    );
    await page.waitForFunction(() => !navigator.userActivation.isActive);

    const nativeRejection = await electronApp.evaluate(
      async ({ ipcMain, BrowserWindow }, input) => {
        type Handler = (
          event: { sender: Electron.WebContents; senderFrame: Electron.WebFrameMain },
          id: string,
          warn: boolean
        ) => Promise<string>;
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
          ._invokeHandlers;
        const windows = BrowserWindow.getAllWindows().filter(
          (window) => window.webContents.getURL() === input.url
        );
        if (!(handlers instanceof Map) || windows.length !== 1)
          throw new Error('Native paste test boundary unavailable.');
        const handler = handlers.get('terminal:paste');
        if (!handler) throw new Error('Native paste handler unavailable.');
        const sender = windows[0]!.webContents;
        return Promise.resolve()
          .then(() => handler({ sender, senderFrame: sender.mainFrame }, input.id, true))
          .then(
            () => null,
            (error) => String(error.message)
          );
      },
      { url: page.url(), id: before.id }
    );
    expect(nativeRejection).toContain('requires a user gesture');
    await pane.locator('.dnaforge-terminal-emulator .xterm-screen').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Paste into terminal', exact: true }).click();
    await pane.locator('textarea').focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => logicalTerminalText(pane)).toContain('CONTEXT_PASTE');
    await pane.locator('textarea').focus();
    await page.keyboard.press(
      process.platform === 'darwin'
        ? 'Meta+v'
        : process.platform === 'win32'
          ? 'Control+v'
          : 'Control+Shift+v'
    );
    await page.keyboard.press('Enter');
    await expect
      .poll(
        async () =>
          (await logicalTerminalText(pane)).split('\n').filter((line) => line === 'CONTEXT_PASTE')
            .length
      )
      .toBe(2);

    const staged = await page.evaluate(
      (id) => window.electronAPI.terminal!.paste(id, true),
      before.id
    );
    expect(staged).toMatch(/^[\da-f-]{36}$/);
    expect(
      (await logicalTerminalText(pane)).split('\n').filter((line) => line === 'CONTEXT_PASTE')
    ).toHaveLength(2);
    expect(
      await page.evaluate(({ id, token }) => window.electronAPI.terminal!.commitPaste(id, token), {
        id: before.id,
        token: staged,
      })
    ).toBe(true);
    await pane.locator('textarea').press('Enter');
    await expect
      .poll(
        async () =>
          (await logicalTerminalText(pane)).split('\n').filter((line) => line === 'CONTEXT_PASTE')
            .length
      )
      .toBe(3);
    await command(page, pane, "printf '\\033[?2004l'; cat");
    await expect.poll(async () => (await nativeSessions(page))[0]?.shellState).toBe('command');
    await electronApp.evaluate(({ clipboard }) =>
      clipboard.writeText('PRIVATE_MULTILINE\nSECOND_LINE\n')
    );
    await pane.locator('.dnaforge-terminal-emulator .xterm-screen').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Paste into terminal', exact: true }).click();
    const confirmation = page.getByRole('alertdialog', { name: 'Paste multiple lines?' });
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await logicalTerminalText(pane)).not.toContain('PRIVATE_MULTILINE');
    await pane.locator('.dnaforge-terminal-emulator .xterm-screen').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Paste into terminal', exact: true }).click();
    await confirmation.getByRole('button', { name: 'Paste', exact: true }).click();
    await expect.poll(() => logicalTerminalText(pane)).toContain('PRIVATE_MULTILINE');
    await pane.locator('textarea').press('Control+c');
    await expect.poll(async () => (await nativeSessions(page))[0]?.shellState).toBe('prompt');
    await (await terminalControl(page, 'button', 'View terminal output')).click();
    const output = page.getByRole('textbox', { name: 'Accessible terminal output', exact: true });
    await expect(output).toHaveValue(/CONTROL_OUTPUT[\s\S]*CONTEXT_PASTE/);
    await page.getByRole('button', { name: 'Close terminal output', exact: true }).click();
    await expect(pane.locator('textarea')).toBeFocused();
    expect((await nativeSessions(page))[0]?.pid).toBe(before.pid);
    await page.reload();
    await (await terminalControl(page, 'button', 'Terminal settings')).click();
    await expect(page.getByRole('combobox', { name: 'Cursor shape', exact: true })).toHaveText(
      'Bar'
    );
    await expect(page.getByRole('textbox', { name: 'Font family', exact: true })).toHaveValue(
      'Menlo, monospace'
    );
    await expect(
      page.getByRole('switch', { name: 'Copy on selection', exact: true })
    ).toBeChecked();
    await (await terminalControl(page, 'button', 'Terminal settings')).click();
    await openDockTerminal(page);
    await pane.locator('.dnaforge-terminal-emulator .xterm-screen').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Clear terminal buffer', exact: true }).click();
    await expect.poll(() => logicalTerminalText(pane)).not.toContain('CONTROL_OUTPUT');
    await page.reload();
    await command(page, page.getByTestId('terminal-pane'), "printf 'CLEAR_%s\\n' 'RECONNECTED'");
    await expect
      .poll(() => logicalTerminalText(page.getByTestId('terminal-pane')))
      .toContain('CLEAR_RECONNECTED');
    await expect
      .poll(() => logicalTerminalText(page.getByTestId('terminal-pane')))
      .not.toContain('CONTROL_OUTPUT');
    expect((await nativeSessions(page))[0]?.pid).toBe(before.pid);
    await expect(page.getByRole('alert')).toHaveCount(0);
  } finally {
    if (restoreNativeClipboard) await restoreNativeClipboard();
    else if (originalClipboard) {
      const owned = await electronApp.evaluate(async ({ clipboard }) => {
        const current = await clipboard.readText();
        return (
          current.includes('CONTROL_OUTPUT') ||
          current === "printf 'CONTEXT_%s\\n' 'PASTE'" ||
          current === 'PRIVATE_MULTILINE\nSECOND_LINE\n'
        );
      });
      if (owned) {
        await electronApp.evaluate(restoreNativeClipboardFormats, originalClipboard);
        expect(
          await electronApp.evaluate(captureNativeClipboardFormats),
          'Native clipboard formats should be restored after the terminal test'
        ).toEqual(originalClipboard);
      }
    }
  }
});

test('a floating shell remains durable after its original main window closes', async ({
  page,
  electronApp,
  relaunchElectron,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDockTerminal(page);
  const opened = electronApp.waitForEvent('window');
  await (await terminalControl(page, 'button', 'Move terminal to new window')).click();
  const floating = await opened;
  floating.on('pageerror', (error) => errors.push(error.message));
  await expect(floating.getByTestId('terminal-pane')).toHaveCount(1);
  const original = (await nativeSessions(floating))[0]!;
  await page.evaluate(() => window.close());
  await expect.poll(() => page.isClosed()).toBe(true);
  await command(
    floating,
    floating.getByTestId('terminal-pane'),
    "printf 'AFTER_MAIN_%s\\n' 'CLOSE'"
  );
  await expect
    .poll(() => logicalTerminalText(floating.getByTestId('terminal-pane')))
    .toContain('AFTER_MAIN_CLOSE');
  const nextApp = await relaunchElectron(workspace.dir, 'app');
  await expect
    .poll(() => nextApp.windows().some((candidate) => candidate.url().includes('terminal-window')))
    .toBe(true);
  const next = nextApp.windows().find((candidate) => candidate.url().includes('terminal-window'))!;
  next.on('pageerror', (error) => errors.push(error.message));
  await expect(next.getByTestId('terminal-pane')).toHaveCount(1);
  await expect(next.getByTestId('terminal-pane')).toBeVisible();
  await expect
    .poll(() => logicalTerminalText(next.getByTestId('terminal-pane')))
    .toContain('AFTER_MAIN_CLOSE');
  expect((await nativeSessions(next))[0]?.id).toBe(original.id);
  expect((await nativeSessions(next))[0]?.pid).not.toBe(original.pid);
  expect(alive(original.pid)).toBe(false);
  expect(errors).toEqual([]);
  await expect(next.getByRole('alert')).toHaveCount(0);
});

test('editor selection, current line and new-terminal execution preserve document bytes', async ({
  page,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const path = join(workspace.dir, 'terminal-commands.txt');
  const original = readFileSync(path, 'utf8');
  await page.getByRole('treeitem', { name: /terminal-commands/ }).dblclick();
  const editor = page.getByRole('textbox', {
    name: 'Code editor for terminal-commands.txt',
    exact: true,
  });
  await expect(editor).toBeVisible();
  await editor.focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
  await page.keyboard.press('Shift+ArrowDown');
  await page.getByRole('button', { name: 'Run Selection in Active Terminal', exact: true }).click();
  await expect(page.getByTestId('terminal-pane')).toHaveCount(1);
  const first = page.getByTestId('terminal-pane').first();
  await expect.poll(() => logicalTerminalText(first)).toContain('EDITOR_SELECTED');
  const originalSession = (await nativeSessions(page))[0]!;
  await expect.poll(async () => (await nativeSessions(page))[0]?.commands.at(-1)?.exitCode).toBe(0);
  await revealProjectFiles(page);
  await page.getByRole('treeitem', { name: /terminal-commands/ }).dblclick();
  await editor.focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
  await page.keyboard.press('ArrowDown');
  await page.getByRole('button', { name: 'Run Selection in Active Terminal', exact: true }).click();
  await expect.poll(() => logicalTerminalText(first)).toContain('EDITOR_CURRENT_LINE');
  expect((await nativeSessions(page))[0]?.pid).toBe(originalSession.pid);
  await command(page, first, 'sleep 30');
  await expect.poll(async () => (await nativeSessions(page))[0]?.shellState).toBe('command');
  await revealProjectFiles(page);
  await page.getByRole('treeitem', { name: /terminal-commands/ }).dblclick();
  await editor.focus();
  await page.getByRole('button', { name: 'Run Selection in New Terminal', exact: true }).click();
  await expectTerminalCount(page, 2);
  const created = (await nativeSessions(page)).find(
    (session) => session.id !== originalSession.id
  )!;
  await expect
    .poll(() => logicalTerminalText(page.locator(`[data-terminal-id="${created.id}"]`)))
    .toContain('EDITOR_CURRENT_LINE');
  expect((await nativeSessions(page))[0]?.commands.at(-1)?.command).toBe('sleep 30');
  expect(readFileSync(path, 'utf8')).toBe(original);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('live split terminals transfer to a native window with isolated input and return on close', async ({
  page,
  electronApp,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDockTerminal(page);
  await command(page, page.getByTestId('terminal-pane').first(), "printf 'WINDOW_%s\\n' 'ORIGIN'");
  await expect
    .poll(() => logicalTerminalText(page.getByTestId('terminal-pane').first()))
    .toContain('WINDOW_ORIGIN');
  await page.getByRole('button', { name: 'Split terminal', exact: true }).click();
  await expect(page.getByTestId('terminal-pane')).toHaveCount(2);
  const before = await nativeSessions(page);
  const opened = electronApp.waitForEvent('window');
  await (await terminalControl(page, 'button', 'Move terminal to new window')).click();
  const floating = await opened;
  floating.on('pageerror', (error) => errors.push(error.message));
  await expect(floating.getByTestId('terminal-pane')).toHaveCount(2);
  await expect(floating.getByTestId('terminal-pane').first()).toBeVisible();
  expect((await nativeSessions(floating)).map((session) => session.pid)).toEqual(
    before.map((session) => session.pid)
  );
  expect(await nativeSessions(page)).toEqual([]);
  await expect(
    page.evaluate((id) => window.electronAPI.terminal!.write(id, 'UNAUTHORIZED\r'), before[0]!.id)
  ).rejects.toThrow(/owner|window/i);
  await command(
    floating,
    floating.getByTestId('terminal-pane').nth(1),
    "printf 'FLOATING_%s\\n' 'INPUT'"
  );
  await expect
    .poll(() => logicalTerminalText(floating.getByTestId('terminal-pane').nth(1)))
    .toContain('FLOATING_INPUT');
  await returnTerminalToMainWindow(floating);
  await expect(page.getByTestId('terminal-pane')).toHaveCount(2);
  expect((await nativeSessions(page)).map((session) => session.pid)).toEqual(
    before.map((session) => session.pid)
  );
  await expect
    .poll(() => logicalTerminalText(page.getByTestId('terminal-pane').nth(1)))
    .toContain('FLOATING_INPUT');
  const reopened = electronApp.waitForEvent('window');
  await (await terminalControl(page, 'button', 'Move terminal to new window')).click();
  const second = await reopened;
  second.on('pageerror', (error) => errors.push(error.message));
  await expect(second.getByTestId('terminal-pane')).toHaveCount(2);
  await second.evaluate(() => window.close());
  await expect(page.getByTestId('terminal-pane')).toHaveCount(2);
  expect((await nativeSessions(page)).map((session) => session.pid)).toEqual(
    before.map((session) => session.pid)
  );
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('moving a running terminal into the editor and back preserves the process and unfinished input', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.getByRole('treeitem', { name: /terminal-link/ }).dblclick();
  await expect(page.locator('[data-tab-type="text"]')).toBeVisible();
  await openDockTerminal(page);
  const first = page.getByTestId('terminal-pane').first();

  await expect(first.locator('.dnaforge-terminal-emulator .xterm-screen')).toBeVisible();
  const originalElement = await first.elementHandle();
  const before = (await nativeSessions(page))[0]!;
  await first.locator('textarea').focus();
  await page.keyboard.type("printf 'MOVE_%s\\n' 'FINISHED'");
  if (!workspaceTerminalTabs)
    await (await terminalControl(page, 'button', 'Move terminal to editor')).click();
  const editor = page.getByTestId('terminal-editor');
  await expect(editor.getByTestId('terminal-pane')).toBeVisible();
  await page.locator('[data-tab-type="terminal"]').click({ button: 'right' });
  await page
    .getByTestId('tab-context-menu')
    .getByRole('menuitem', { name: 'Split Right', exact: true })
    .click();
  await page.locator('[data-tab-type="text"]').click();
  await expect(editor.getByTestId('terminal-pane')).toBeVisible();
  expect(
    await originalElement!.evaluate(
      (element) => element.closest('[data-testid="terminal-editor"]') !== null
    )
  ).toBe(true);
  expect((await nativeSessions(page))[0]?.pid).toBe(before.pid);
  await editor.locator('.dnaforge-terminal-emulator .xterm-screen').click();
  await expect(
    page.locator('[data-panel-focused="true"]').getByTestId('terminal-editor')
  ).toBeVisible();
  await page.keyboard.press('Enter');
  await expect
    .poll(() => logicalTerminalText(editor.getByTestId('terminal-pane')))
    .toContain('MOVE_FINISHED');
  if (workspaceTerminalTabs) {
    const strip = page
      .locator('[data-tab-bar]')
      .filter({ has: page.locator('[data-tab-type=text]') });
    const tab = page.locator('[data-tab-type=terminal]');
    const from = await tab.boundingBox();
    const to = await strip.boundingBox();
    expect(from).not.toBeNull();
    expect(to).not.toBeNull();
    const x = from!.x + from!.width / 2;
    const y = from!.y + from!.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
      await page.mouse.move(x + 12, y, { steps: 3 });
      await expect(page.locator('body')).toHaveCSS('cursor', 'grabbing');
      await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 12 });
    } finally {
      await page.mouse.up();
    }
    await expect(strip.locator('[data-tab-type=terminal]')).toHaveCount(1);
  } else {
    await (await terminalControl(page, 'button', 'Move terminal to panel')).click();
    await expect(page.getByTestId('terminal-editor')).toHaveCount(0);
  }
  await expect(first).toBeVisible();
  expect(
    await originalElement!.evaluate(
      (element, container) => element.closest(container) !== null,
      workspaceTerminalTabs
        ? '[data-testid="terminal-editor"]'
        : '[data-testid="terminal-workspace"]'
    )
  ).toBe(true);
  expect((await nativeSessions(page))[0]?.pid).toBe(before.pid);
  try {
    await expect
      .poll(async () => (await logicalTerminalText(first)).match(/MOVE_FINISHED/g)?.length ?? 0)
      .toBe(1);
  } catch (error) {
    const native = await page.evaluate((id) => window.electronAPI.terminal!.attach(id), before.id);
    console.log(
      '[terminal-move-diagnostic]',
      JSON.stringify({
        renderer: await logicalTerminalText(first),
        nativeReplay: native.replay,
        session: native.session,
      })
    );
    throw error;
  }
  await command(page, first, "printf 'BACK_%s\\n' 'IN_PANEL'");
  await expect.poll(() => logicalTerminalText(first)).toContain('BACK_IN_PANEL');
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('native application restart revives private split shells using the current environment', async ({
  page,
  workspace,
  relaunchElectron,
  electronApp,
}) => {
  const errors: string[] = [];
  const observe = (target: Page) => target.on('pageerror', (error) => errors.push(error.message));
  observe(page);
  await electronApp.evaluate(() => {
    process.env.DNAFORGE_TERMINAL_LAUNCH_TEST = 'original-application-launch';
    process.env.DNAFORGE_TERMINAL_INHERITED_TEST = 'old-private-value';
  });
  await useLifecycleDefaultShell(page, workspace.dir);
  await openDockTerminal(page);
  const first = page.getByTestId('terminal-pane').first();
  await command(page, first, "cd /tmp; printf 'RESTART_%s\\n' 'FIRST'");
  await expect.poll(() => logicalTerminalText(first)).toContain('RESTART_FIRST');
  await expect.poll(async () => (await nativeSessions(page))[0]?.cwd).toBe('/tmp');
  const firstSession = (await nativeSessions(page))[0]!;
  await page.locator(`[data-terminal-tab-id="${firstSession.id}"]`).getByRole('tab').dblclick();
  await page.getByRole('textbox', { name: 'Terminal name' }).fill('Restored analysis');
  await page.getByRole('textbox', { name: 'Terminal name' }).press('Enter');
  await page.getByRole('button', { name: 'Split terminal', exact: true }).click();
  await expect(page.getByTestId('terminal-pane')).toHaveCount(2);
  await command(page, page.getByTestId('terminal-pane').nth(1), "printf 'RESTART_%s\\n' 'SECOND'");
  await expect
    .poll(() => logicalTerminalText(page.getByTestId('terminal-pane').nth(1)))
    .toContain('RESTART_SECOND');
  const before = await nativeSessions(page);
  await expect
    .poll(async () => {
      const path = await electronApp.evaluate(({ app }) => app.getPath('userData'));
      const file = join(path, 'terminal-sessions.v1.json');
      if (!existsSync(file)) return false;
      const bytes = readFileSync(file, 'utf8');
      return (
        JSON.parse(bytes).version === 2 &&
        !bytes.includes('old-private-value') &&
        !bytes.includes('profile-override') &&
        !bytes.includes('RESTART_FIRST')
      );
    })
    .toBe(true);
  const next = await relaunchElectron(workspace.dir);
  observe(next);
  await expect(next.getByTestId('terminal-pane')).toHaveCount(2);
  await expect(next.getByTestId('terminal-pane').first()).toBeVisible();
  const after = await nativeSessions(next);
  expect(after.map((session) => session.id)).toEqual(before.map((session) => session.id));
  expect(after[0]?.title).toBe('Restored analysis');
  expect(after.map((session) => session.cwd)).toEqual(['/tmp', '/tmp']);
  for (const session of before) expect(alive(session.pid)).toBe(false);
  for (const session of after) {
    expect(alive(session.pid)).toBe(true);
    expect(before.map((previous) => previous.pid)).not.toContain(session.pid);
  }
  for (const [index, marker] of ['RESTART_FIRST', 'RESTART_SECOND'].entries())
    expect(
      (await logicalTerminalText(next.getByTestId('terminal-pane').nth(index))).match(
        new RegExp(marker, 'g')
      )
    ).toHaveLength(1);
  await command(
    next,
    next.getByTestId('terminal-pane').nth(1),
    'printf \'ENV:%s\\n\' "$DNAFORGE_TERMINAL_LAUNCH_TEST"'
  );
  await expect
    .poll(() => logicalTerminalText(next.getByTestId('terminal-pane').nth(1)))
    .toContain('ENV:profile-override');
  await command(
    next,
    next.getByTestId('terminal-pane').nth(1),
    'printf \'INHERITED:%s\\n\' "${DNAFORGE_TERMINAL_INHERITED_TEST-unset}"'
  );
  await expect
    .poll(() => logicalTerminalText(next.getByTestId('terminal-pane').nth(1)))
    .toContain('INHERITED:unset');
  expect(errors).toEqual([]);
  await expect(next.getByRole('alert')).toHaveCount(0);
});

test('native application restart retains closure after relaunching an exited split shell', async ({
  page: next,
  workspace,
  relaunchElectron,
}) => {
  const errors: string[] = [];
  const observe = (target: Page) => target.on('pageerror', (error) => errors.push(error.message));
  observe(next);
  await useLifecycleDefaultShell(next, workspace.dir);
  await openDockTerminal(next);
  await command(next, next.getByTestId('terminal-pane').first(), "printf 'LAYOUT_%s\\n' 'FIRST'");
  await expect
    .poll(() => logicalTerminalText(next.getByTestId('terminal-pane').first()))
    .toContain('LAYOUT_FIRST');
  await next.getByRole('button', { name: 'Split terminal', exact: true }).click();
  await expect(next.getByTestId('terminal-pane')).toHaveCount(2);
  await expect.poll(async () => (await nativeSessions(next))[1]?.shellState).toBe('prompt');
  const after = await nativeSessions(next);
  await next
    .getByRole('separator', { name: 'Resize terminal panes 1 and 2', exact: true })
    .press('ArrowRight');
  await expect
    .poll(() =>
      next.evaluate(
        () => JSON.parse(localStorage.getItem('dnaforge.terminal.layout.v1')!).groups[0].sizes
      )
    )
    .not.toEqual({ [after[0]!.id]: 50, [after[1]!.id]: 50 });
  const paneSizes = await next.evaluate(
    () =>
      JSON.parse(localStorage.getItem('dnaforge.terminal.layout.v1')!).groups[0].sizes as Record<
        string,
        number
      >
  );
  await command(
    next,
    next.getByTestId('terminal-pane').nth(1),
    "printf 'FRESH_%s\\n' 'SHELL'; exit 7"
  );
  await expect.poll(async () => (await nativeSessions(next))[1]?.exitCode).toBe(7);
  await (await terminalControl(next, 'button', 'Relaunch terminal')).click();
  await expect.poll(async () => (await nativeSessions(next))[1]?.status).toBe('running');
  await expect.poll(async () => (await nativeSessions(next))[1]?.shellState).toBe('prompt');
  await command(
    next,
    next.getByTestId('terminal-pane').nth(1),
    "printf 'RELAUNCHED_%s\\n' 'SHELL'"
  );
  await expect
    .poll(() => logicalTerminalText(next.getByTestId('terminal-pane').nth(1)))
    .toContain('RELAUNCHED_SHELL');
  const relaunched = (await nativeSessions(next))[1]!;
  expect(relaunched.pid).not.toBe(after[1]!.pid);
  expect(alive(after[1]!.pid)).toBe(false);
  await expect
    .poll(() =>
      next.evaluate(
        (id) =>
          JSON.parse(localStorage.getItem('dnaforge.terminal.layout.v1')!).groups[0].sizes[id],
        relaunched.id
      )
    )
    .toBeCloseTo(paneSizes[after[1]!.id]!, 1);
  expect((await nativeSessions(next))[0]!.pid).toBe(after[0]!.pid);
  const killed = (await nativeSessions(next))[1]!;
  await next
    .getByRole('button', { name: /Close terminal/ })
    .last()
    .click();
  await expect.poll(() => alive(killed.pid)).toBe(false);
  const final = await relaunchElectron(workspace.dir);
  observe(final);
  await expect(final.getByTestId('terminal-pane')).toHaveCount(1);
  expect((await nativeSessions(final)).map((session) => session.id)).toEqual([after[0]!.id]);
  expect(errors).toEqual([]);
  await expect(final.getByRole('alert')).toHaveCount(0);
});

test('native shell, splits, resize, interrupt and renderer reconnect through the product UI', async ({
  page,
  workspace,
  electronApp,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await useLifecycleDefaultShell(page, workspace.dir);
  await openDockTerminal(page);
  await expect(page.getByTestId('terminal-pane')).toHaveCount(1);
  const first = page.getByTestId('terminal-pane').first();
  await command(page, first, "printf 'TERMINAL_%s\\n' 'ONE'; printf 'CWD:%s\\n' \"$PWD\"");
  await expect.poll(() => terminalText(first)).toContain('TERMINAL_ONE');
  await expect.poll(() => terminalText(first)).toContain(`CWD:${workspace.dir}`);
  const original = (await nativeSessions(page))[0]!;
  expect(alive(original.pid)).toBe(true);
  await expect.poll(async () => (await nativeSessions(page))[0]?.integration).toBe(true);

  if (workspaceTerminalTabs) await page.getByTestId('home-button').click();
  else await page.getByRole('button', { name: 'Hide terminal', exact: true }).click();
  await expect(first).toBeHidden();
  await openDockTerminal(page);
  await expect.poll(() => terminalText(first)).toContain('TERMINAL_ONE');
  expect((await nativeSessions(page))[0]?.pid).toBe(original.pid);

  const beforeResize = (await nativeSessions(page))[0]!.rows;
  await resizeAppWindowHeight(electronApp, page, -80);
  await expect.poll(async () => (await nativeSessions(page))[0]?.rows).not.toBe(beforeResize);
  const resized = (await nativeSessions(page))[0]!;
  await command(page, first, "printf 'SIZE:'; stty size");
  await expect.poll(() => terminalText(first)).toContain(`SIZE:${resized.rows} ${resized.cols}`);

  await command(page, first, 'vi -u NONE -n');
  await expect.poll(async () => (await nativeSessions(page))[0]?.alternateScreen).toBe(true);
  await page.keyboard.press('i');
  await page.keyboard.type('INTERACTIVE_EDITOR_READY');
  await expect.poll(() => terminalText(first)).toContain('INTERACTIVE_EDITOR_READY');
  await page.keyboard.press('Escape');
  await page.keyboard.type(':q!');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await nativeSessions(page))[0]?.alternateScreen).toBe(false);
  await expect.poll(async () => (await nativeSessions(page))[0]?.shellState).toBe('prompt');
  await command(page, first, "printf 'RETURNED_%s\\n' 'FROM_EDITOR'");
  await expect.poll(() => terminalText(first)).toContain('RETURNED_FROM_EDITOR');

  await page.getByRole('button', { name: 'Split terminal', exact: true }).click();
  await expect(page.getByTestId('terminal-pane')).toHaveCount(2);
  const second = page.getByTestId('terminal-pane').nth(1);
  await command(page, second, "printf 'TERMINAL_%s\\n' 'TWO'");
  await expect.poll(() => terminalText(second)).toContain('TERMINAL_TWO');
  expect(await terminalText(first)).not.toContain('TERMINAL_TWO');

  await page.keyboard.press(process.platform === 'darwin' ? 'Alt+Meta+ArrowLeft' : 'Alt+ArrowLeft');
  await expect(first.locator('textarea')).toBeFocused();
  await (await terminalControl(page, 'button', 'Next terminal pane')).click();
  await expect(second.locator('textarea')).toBeFocused();
  const columnsBeforeSplitResize = (await nativeSessions(page))[0]!.cols;
  await page
    .getByRole('separator', { name: 'Resize terminal panes 1 and 2', exact: true })
    .press('ArrowRight');
  await expect
    .poll(async () => (await nativeSessions(page))[0]?.cols)
    .not.toBe(columnsBeforeSplitResize);
  await (
    await terminalControl(page, 'combobox', 'Terminal split arrangement')
  ).selectOption('vertical');
  await expect
    .poll(async () => {
      const top = await first.boundingBox();
      const bottom = await second.boundingBox();
      return Boolean(top && bottom && bottom.y >= top.y + top.height);
    })
    .toBe(true);

  await command(page, first, "printf 'STACKED_SIZE:'; stty size");
  await expect.poll(() => logicalTerminalText(first)).toMatch(/STACKED_SIZE:\d+ \d+/);
  const stackedSize = (await logicalTerminalText(first)).match(/STACKED_SIZE:(\d+) (\d+)/)!;
  const rowsBeforeSplitResize = Number(stackedSize[1]);
  await expect.poll(async () => (await nativeSessions(page))[0]?.rows).toBe(rowsBeforeSplitResize);
  const layoutDiagnostic = () =>
    page.evaluate(async () => ({
      sessions: (await window.electronAPI.terminal!.list()).map(({ cols, rows }) => ({
        cols,
        rows,
      })),
      panes: Array.from(document.querySelectorAll('[data-testid="terminal-pane"]')).map(
        (element) => ({
          outer: element.getBoundingClientRect().toJSON(),
          inner: element
            .querySelector('.dnaforge-terminal-emulator')
            ?.getBoundingClientRect()
            .toJSON(),
          screen: element
            .querySelector('.dnaforge-terminal-emulator .xterm-screen')
            ?.getBoundingClientRect()
            .toJSON(),
          rows: (element as HTMLElement & { __terminalReadViewport?: () => string })
            .__terminalReadViewport?.()
            .split('\n').length,
        })
      ),
      layout: localStorage.getItem('dnaforge.terminal.layout.v1'),
      handle: document.querySelector('[aria-label="Resize terminal panes 1 and 2"]')?.outerHTML,
    }));
  const beforeStackedResize = await layoutDiagnostic();
  await page
    .getByRole('separator', { name: 'Resize terminal panes 1 and 2', exact: true })
    .press('ArrowDown');
  try {
    await expect
      .poll(async () => (await nativeSessions(page)).map((session) => session.rows))
      .not.toEqual(beforeStackedResize.sessions.map((session) => session.rows));
    await expect
      .poll(async () => (await first.boundingBox())!.height)
      .toBeGreaterThan(beforeStackedResize.panes[0]!.outer.height);
  } catch (error) {
    console.log(
      '[terminal-stacked-size]',
      JSON.stringify({ before: beforeStackedResize, after: await layoutDiagnostic() })
    );
    throw error;
  }
  await (
    await terminalControl(page, 'combobox', 'Terminal split arrangement')
  ).selectOption('horizontal');
  expect((await nativeSessions(page))[0]?.pid).toBe(original.pid);

  await command(page, second, 'sleep 30');
  await expect
    .poll(async () => (await nativeSessions(page))[1]?.commands.at(-1)?.command)
    .toBe('sleep 30');
  const sleepingShell = (await nativeSessions(page))[1]!;
  await expect.poll(() => foregroundSleepPids(sleepingShell.pid).length).toBeGreaterThan(0);
  const foreground = foregroundSleepPids(sleepingShell.pid);
  await page.keyboard.press('Control+c');
  for (const pid of foreground) await expect.poll(() => alive(pid)).toBe(false);
  await expect.poll(async () => (await nativeSessions(page))[1]?.shellState).toBe('prompt');
  await command(page, second, "printf 'AFTER_%s\\n' 'INTERRUPT'");
  await expect.poll(() => terminalText(second)).toContain('AFTER_INTERRUPT');

  const beforeReload = await nativeSessions(page);
  await page.reload();
  await expect(page.getByTestId('terminal-pane')).toHaveCount(2);
  await expect
    .poll(() => logicalTerminalText(page.getByTestId('terminal-pane').nth(1)))
    .toContain('TERMINAL_TWO');
  await expect
    .poll(() => terminalText(page.getByTestId('terminal-pane').nth(1)))
    .toContain('AFTER_INTERRUPT');
  expect((await nativeSessions(page)).map((session) => session.pid)).toEqual(
    beforeReload.map((session) => session.pid)
  );
  expect(
    (await logicalTerminalText(page.getByTestId('terminal-pane').nth(1))).match(/TERMINAL_TWO/g)
  ).toHaveLength(1);

  for (let index = 0; index < 2; index += 1) {
    await page
      .getByRole('button', { name: /^Close terminal / })
      .first()
      .click();
  }
  await expect.poll(async () => (await nativeSessions(page)).length).toBe(0);
  for (const session of beforeReload) await expect.poll(() => alive(session.pid)).toBe(false);
  expect(errors.filter((error) => /terminal|xterm|pty/i.test(error))).toEqual([]);
  await expect(page.getByTestId('terminal-dock').getByRole('alert')).toHaveCount(0);
});

test('configured shell profiles, literal file drops and file links use the real app paths', async ({
  page,
  workspace,
}) => {
  const literalName = 'literal name;$(not-run).txt';
  const literalPath = join(workspace.dir, literalName);
  const linkPath = join(workspace.dir, 'terminal-link.txt');
  await openDockTerminal(page);
  await (await terminalControl(page, 'button', 'Manage terminal profiles')).click();
  await page.getByRole('textbox', { name: 'Shell profile name', exact: true }).fill('Fixture Bash');
  await page.getByRole('textbox', { name: 'Shell executable path', exact: true }).fill('/bin/bash');
  await page.getByRole('textbox', { name: 'Shell arguments', exact: true }).fill('-i');
  await page
    .getByRole('textbox', { name: 'Shell environment', exact: true })
    .fill('TERMINAL_PROFILE_VALUE=from-profile');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await expect(await terminalControl(page, 'combobox', 'Terminal shell profile')).toHaveValue(
    /custom-/
  );
  if (workspaceTerminalTabs) {
    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('combobox', { name: 'Terminal shell profile', exact: true })
    ).toBeHidden();
  }
  await page.keyboard.press('Control+Shift+Backquote');
  await expectTerminalCount(page, 2);
  await expect.poll(async () => (await nativeSessions(page))[1]?.shellState).toBe('prompt');
  const profiled = (await nativeSessions(page))[1]!;
  const pane = page.locator(`[data-testid="terminal-pane"][data-terminal-id="${profiled.id}"]`);
  await command(page, pane, 'printf \'PROFILE:%s\\n\' "$TERMINAL_PROFILE_VALUE"');
  await expect.poll(() => terminalText(pane)).toContain('PROFILE:from-profile');

  const profiledTabId = workspaceTerminalTabs
    ? await page.locator('[data-tab-type=terminal][aria-selected=true]').getAttribute('data-tab-id')
    : null;
  if (!workspaceTerminalTabs) {
    await page
      .locator(`[data-terminal-tab-id="${profiled.id}"]`)
      .getByRole('button', { name: 'Move terminal to tab', exact: true })
      .click();
  }
  await pane.locator('textarea').focus();
  await page.keyboard.type("printf 'DROP:%s\\n' ");
  const fileRow = page.getByTestId('file-tree-item').filter({ hasText: 'literal name;$(not-run)' });
  await expect(fileRow).toBeVisible();
  await fileRow.dragTo(pane);
  await page.keyboard.press('Enter');
  await expect.poll(() => logicalTerminalText(pane)).toContain(`DROP:${literalPath}`);
  expect(existsSync(literalPath)).toBe(true);
  expect(readFileSync(literalPath, 'utf8')).toBe('literal file contents');

  await command(page, pane, "printf 'terminal-link.%s:%s:%s\\n' 'txt' '2' '1'");
  await expect.poll(() => terminalText(pane)).toContain('terminal-link.txt:2:1');
  const screen = pane.locator('.dnaforge-terminal-emulator .xterm-screen');
  const screenBox = await screen.boundingBox();
  expect(screenBox).not.toBeNull();
  if (!screenBox) throw new Error('The terminal screen has no painted geometry.');
  const lines = (await terminalText(pane)).split('\n');
  const linkRow = lines.findIndex((line) => line.includes('terminal-link.txt:2:1'));
  const linkColumn = lines[linkRow]?.indexOf('terminal-link.txt:2:1') ?? -1;
  const sessionId = await pane.getAttribute('data-terminal-id');
  const session = (await nativeSessions(page)).find((session) => session.id === sessionId);
  if (linkRow < 0 || linkColumn < 0 || !session)
    throw new Error('The terminal link is outside the visible grid.');
  const linkPosition = {
    x: ((linkColumn + 'terminal-link.txt:2:1'.length / 2) * screenBox.width) / session.cols,
    y: ((linkRow + 0.5) * screenBox.height) / lines.length,
  };

  await screen.hover({ position: linkPosition });
  await expect
    .poll(() => screen.evaluate((element) => getComputedStyle(element).cursor))
    .toBe('pointer');
  await screen.click({ position: linkPosition, modifiers: ['Meta'] });
  await expect(page.getByTestId('code-editor-content')).toContainText('LINK_TARGET');
  await expect(page.getByText('Ln 2', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('textbox', { name: 'Code editor for terminal-link.txt', exact: true })
  ).toBeFocused();
  await expect(
    page.locator(
      '.cm-editor:has([aria-label="Code editor for terminal-link.txt"]) .cm-activeLineGutter'
    )
  ).toHaveText('2');
  expect(readFileSync(linkPath, 'utf8').split(String.fromCharCode(10))).toEqual([
    'FIRST',
    'LINK_TARGET',
    'THIRD',
    '',
  ]);

  if (workspaceTerminalTabs) {
    await page.locator(`[data-tab-id="${profiledTabId}"]`).click();
    await expect(pane).toBeVisible();
    await expect(page.getByTestId('explorer-workspace-surface')).toBeVisible();
  } else {
    await page.getByTestId('terminal-toggle').click();
    await expect(page.getByTestId('explorer-workspace-surface')).toBeHidden();
    await page.getByRole('button', { name: /^Explorer/ }).click();
    await expect(page.getByTestId('explorer-workspace-surface')).toBeVisible();
    await page.locator('[data-tab-type="terminal"]').click();
  }
  const columnsBeforeFontChange = (await nativeSessions(page))[1]?.cols;
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await page.getByRole('spinbutton', { name: 'Font size' }).fill('16');
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await expect
    .poll(async () => (await nativeSessions(page))[1]?.cols)
    .not.toBe(columnsBeforeFontChange);
  const configuration = await page.evaluate(() =>
    window.electronAPI.terminal!.profileConfiguration()
  );
  expect(configuration.profiles[0]?.env).toEqual({ TERMINAL_PROFILE_VALUE: 'from-profile' });
  await page.reload();
  await expect(await terminalControl(page, 'combobox', 'Terminal shell profile')).toHaveValue(
    configuration.defaultProfileId!
  );
  await expectTerminalCount(page, 2);
  await expect(page.getByTestId('terminal-dock').getByRole('alert')).toHaveCount(0);
});

test('large native output retains a contiguous bounded tail and remains interruptible', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDockTerminal(page);
  const pane = page.getByTestId('terminal-pane');
  await expect(pane.locator('.dnaforge-terminal-emulator .xterm-screen')).toBeVisible();
  const original = (await nativeSessions(page))[0]!;

  await command(
    page,
    pane,
    "awk 'BEGIN { for (i=0; i<30000; i++) printf \"FLOOD_%05d abcdefghijklmnopqrstuvwxyz0123456789\\n\", i }'; printf 'FLOOD_%s\\n' 'DONE'"
  );
  await expect.poll(() => logicalTerminalText(pane)).toContain('FLOOD_DONE');
  const retained = (await logicalTerminalText(pane))
    .split('\n')
    .filter((line) => /^FLOOD_\d{5} /.test(line));

  expect(retained.length).toBeLessThanOrEqual(10_000 + (await nativeSessions(page))[0]!.rows);
  expect(retained.length).toBeGreaterThanOrEqual(500);
  expect(retained.slice(-500)).toEqual(
    Array.from(
      { length: 500 },
      (_, index) =>
        `FLOOD_${String(29500 + index).padStart(5, '0')} abcdefghijklmnopqrstuvwxyz0123456789`
    )
  );
  await page.reload();
  await expect.poll(() => logicalTerminalText(pane)).toContain('FLOOD_DONE');
  expect(
    (await logicalTerminalText(pane))
      .split('\n')
      .filter((line) => /^FLOOD_\d{5} /.test(line))
      .slice(-500)
  ).toEqual(retained.slice(-500));
  await command(page, pane, 'yes LIVE_FLOOD');
  await expect
    .poll(async () => (await logicalTerminalText(pane)).match(/^LIVE_FLOOD$/gm)?.length ?? 0)
    .toBeGreaterThan(1000);
  await page.keyboard.press('Control+c');
  await command(page, pane, "printf 'RECOVERED_%s\\n' 'AFTER_FLOOD'");
  await expect.poll(() => logicalTerminalText(pane)).toContain('RECOVERED_AFTER_FLOOD');
  expect((await nativeSessions(page))[0]?.pid).toBe(original.pid);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('terminal search follows the live shell into editors and native windows', async ({
  page,
  electronApp,
}) => {
  const errors: string[] = [];
  const observe = (target: Page) => target.on('pageerror', (error) => errors.push(error.message));
  observe(page);
  await openDockTerminal(page);
  const pane = page.getByTestId('terminal-pane');
  await command(page, pane, "printf '\\033[3J\\033[H\\033[2JNeedle needle needles\\nneedle\\n'");
  await expect.poll(() => logicalTerminalText(pane)).toContain('Needle needle needles');
  const before = (await nativeSessions(page))[0]!;
  if (!workspaceTerminalTabs)
    await (await terminalControl(page, 'button', 'Move terminal to editor')).click();
  const editor = page.getByTestId('terminal-editor');
  const editorPane = editor.getByTestId('terminal-pane');
  await editorPane.locator('textarea').focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+Shift+f');
  const search = editor.getByRole('search', { name: 'Search terminal output' });
  await expect(search.getByRole('textbox', { name: 'Find terminal text' })).toBeVisible();
  const input = search.getByRole('textbox', { name: 'Find terminal text' });
  await expect(input).toBeFocused();
  await input.fill('needle');
  await expect(search.getByRole('status')).toHaveText(/of 4$/);
  const initial = await search.getByRole('status').textContent();
  await input.press('Enter');
  await expect(search.getByRole('status')).not.toHaveText(initial!);
  await input.press('Shift+Enter');
  await expect(search.getByRole('status')).toHaveText(initial!);
  await search.getByRole('button', { name: 'Match whole word' }).click();
  await expect(search.getByRole('status')).toHaveText(/of 3$/);
  await search.getByRole('button', { name: 'Match case' }).click();
  await expect(search.getByRole('status')).toHaveText(/of 2$/);
  await search.getByRole('button', { name: 'Use regular expression' }).click();
  await input.fill('^needle$');
  await expect(search.getByRole('status')).toHaveText('1 of 1');
  await input.fill('[');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await input.press('Escape');
  await expect(editorPane.locator('textarea')).toBeFocused();
  if (workspaceTerminalTabs) {
    await page.getByTestId('home-button').click();
    await expect(editorPane).toBeHidden();
    await page.keyboard.press('Control+Backquote');
    await expect(editorPane).toBeVisible();
  } else await (await terminalControl(page, 'button', 'Move terminal to panel')).click();
  await (await terminalControl(page, 'button', 'Find in terminal')).click();
  const panelSearch = page.getByRole('search', { name: 'Search terminal output' });
  await panelSearch.getByRole('textbox', { name: 'Find terminal text' }).fill('Needle');
  await expect(panelSearch.getByRole('status')).toHaveText('1 of 1');
  await panelSearch.getByRole('button', { name: 'Close terminal search' }).click();
  const opened = electronApp.waitForEvent('window');
  await (await terminalControl(page, 'button', 'Move terminal to new window')).click();
  const floating = await opened;
  observe(floating);
  await floating.getByTestId('terminal-pane').locator('textarea').focus();
  await floating.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+Shift+f');
  const floatingSearch = floating.getByRole('search', { name: 'Search terminal output' });
  await floatingSearch.getByRole('textbox', { name: 'Find terminal text' }).fill('Needle');
  await expect(floatingSearch.getByRole('status')).toHaveText(/of 4$/);
  await floatingSearch.getByRole('button', { name: 'Close terminal search' }).click();
  await command(
    floating,
    floating.getByTestId('terminal-pane'),
    "printf 'SEARCH_%s\\n' 'FINISHED'"
  );
  await expect
    .poll(() => logicalTerminalText(floating.getByTestId('terminal-pane')))
    .toContain('SEARCH_FINISHED');
  expect((await nativeSessions(floating))[0]?.pid).toBe(before.pid);
  expect(errors).toEqual([]);
  await expect(floating.getByRole('alert')).toHaveCount(0);
});

test('fixed native dimensions survive resize, reload, app restart and window moves', async ({
  page,
  electronApp,
  relaunchElectron,
  workspace,
}) => {
  const errors: string[] = [];
  const observe = (target: Page) => target.on('pageerror', (error) => errors.push(error.message));
  observe(page);
  const setDimensions = async (target: Page, cols: string, rows: string) => {
    await target
      .getByTestId('terminal-pane')
      .locator('.dnaforge-terminal-emulator .xterm-screen')
      .click({ button: 'right' });
    await target
      .getByRole('menuitem', { name: 'Set fixed terminal dimensions', exact: true })
      .click();
    const dialog = target.getByRole('dialog', { name: 'Fixed terminal dimensions' });
    await dialog.getByRole('spinbutton', { name: 'Fixed terminal columns' }).fill(cols);
    await dialog.getByRole('spinbutton', { name: 'Fixed terminal rows' }).fill(rows);
    await dialog.getByRole('button', { name: 'Apply terminal dimensions' }).click();
    await expect(dialog).toHaveCount(0);
  };
  const assertSize = async (target: Page, marker: string) => {
    await command(target, target.getByTestId('terminal-pane'), `printf '${marker}:'; stty size`);
    await expect
      .poll(() => logicalTerminalText(target.getByTestId('terminal-pane')))
      .toContain(`${marker}:40 240`);
  };
  await openDockTerminal(page);
  await expect(
    page.getByTestId('terminal-pane').locator('.dnaforge-terminal-emulator .xterm-screen')
  ).toBeVisible();
  const original = (await nativeSessions(page))[0]!;
  await setDimensions(page, '240', '40');
  await assertSize(page, 'FIXED_SIZE');
  const scrolls = (target: Page) =>
    target.locator('.dnaforge-terminal-emulator').evaluate((element) => ({
      horizontal: element.scrollWidth > element.clientWidth,
      vertical: element.scrollHeight > element.clientHeight,
    }));
  await expect.poll(() => scrolls(page)).toEqual({ horizontal: true, vertical: true });
  await resizeAppWindowHeight(electronApp, page, -80);
  expect((await nativeSessions(page))[0]).toMatchObject({ cols: 240, rows: 40 });
  await page.reload();
  await expect(page.getByTestId('terminal-pane')).toHaveAttribute('data-fixed-dimensions', 'true');
  expect((await nativeSessions(page))[0]?.pid).toBe(original.pid);
  const nextApp = await relaunchElectron(workspace.dir, 'app');
  await expect
    .poll(() => nextApp.windows().some((target) => !target.url().includes('terminal-window')))
    .toBe(true);
  const next = nextApp.windows().find((target) => !target.url().includes('terminal-window'))!;
  observe(next);
  await expect(next.getByTestId('terminal-pane')).toBeVisible();
  const restored = (await nativeSessions(next))[0]!;
  expect(restored).toMatchObject({
    id: original.id,
    cols: 240,
    rows: 40,
    fixedDimensions: { cols: 240, rows: 40 },
  });
  expect(restored.pid).not.toBe(original.pid);
  await expect(
    next.getByTestId('terminal-pane').locator('.dnaforge-terminal-emulator .xterm-screen')
  ).toBeVisible();
  await expect.poll(() => scrolls(next)).toEqual({ horizontal: true, vertical: true });
  await assertSize(next, 'RESTORED_SIZE');
  const opened = nextApp.waitForEvent('window');
  await (await terminalControl(next, 'button', 'Move terminal to new window')).click();
  const floating = await opened;
  observe(floating);
  await assertSize(floating, 'FLOATING_SIZE');
  await expect.poll(() => scrolls(floating)).toEqual({ horizontal: true, vertical: true });
  expect((await nativeSessions(floating))[0]?.pid).toBe(restored.pid);
  await returnTerminalToMainWindow(floating);
  await expect(next.getByTestId('terminal-pane')).toBeVisible();
  await (await terminalControl(next, 'button', 'Relaunch terminal')).click();
  await expect.poll(async () => (await nativeSessions(next))[0]?.pid).not.toBe(restored.pid);
  await assertSize(next, 'RELAUNCHED_SIZE');
  await setDimensions(next, '', '');
  await expect(next.getByTestId('terminal-pane')).not.toHaveAttribute(
    'data-fixed-dimensions',
    'true'
  );
  await expect.poll(async () => (await nativeSessions(next))[0]?.cols).not.toBe(240);
  await command(
    next,
    next.getByTestId('terminal-pane'),
    "printf '\\033[3J\\033[H\\033[2J'; printf '%0220d\\n' 0"
  );
  await expect
    .poll(() => logicalTerminalText(next.getByTestId('terminal-pane')))
    .toContain('0'.repeat(220));
  await next.getByTestId('terminal-pane').locator('textarea').focus();
  await next.keyboard.press('Alt+KeyZ');
  await expect.poll(async () => (await nativeSessions(next))[0]?.cols).toBe(220);
  await expect.poll(async () => (await scrolls(next)).horizontal).toBe(true);
  const automaticRows = (await nativeSessions(next))[0]!.rows;
  await resizeAppWindowHeight(nextApp, next, -80);
  await expect.poll(async () => (await nativeSessions(next))[0]?.rows).not.toBe(automaticRows);
  expect((await nativeSessions(next))[0]?.cols).toBe(220);
  await next.getByTestId('terminal-pane').locator('textarea').focus();
  await next.keyboard.press('Alt+KeyZ');
  await expect.poll(async () => (await nativeSessions(next))[0]?.fixedDimensions).toBeUndefined();
  await expect.poll(async () => (await nativeSessions(next))[0]?.cols).not.toBe(220);
  expect(errors).toEqual([]);
  await expect(next.getByRole('alert')).toHaveCount(0);
});

test('real shell bells identify their own session and are not replayed as new alerts', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDockTerminal(page);
  const first = page.getByTestId('terminal-pane').first();
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await page.getByRole('switch', { name: 'Show visual bell', exact: true }).check();
  await page.getByRole('spinbutton', { name: 'Bell duration (ms)', exact: true }).fill('5000');
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await command(page, first, "(sleep 1; printf '\\007'; printf 'BELL_%s\\n' 'DELIVERED') &");
  const firstSession = (await nativeSessions(page))[0]!;
  await page.getByRole('button', { name: newShellLabel, exact: true }).click();
  await expect(page.getByTestId('terminal-pane')).toHaveCount(2);
  const secondSession = (await nativeSessions(page))[1]!;
  const firstRow = page.locator(`[data-terminal-tab-id="${firstSession.id}"]`);
  const secondRow = page.locator(`[data-terminal-tab-id="${secondSession.id}"]`);
  await expect(secondRow.getByRole('tab')).toHaveAttribute('aria-selected', 'true');
  await expect(firstRow.getByTitle(/Terminal bell$/)).toHaveCount(1);
  await expect(secondRow.getByTitle(/Terminal bell$/)).toHaveCount(0);
  await firstRow.getByRole('tab').click();
  await expect(firstRow.getByTitle(/Terminal bell$/)).toHaveCount(0);
  await expect.poll(() => logicalTerminalText(first)).toContain('BELL_DELIVERED');
  await page.reload();
  await expect(page.getByTestId('terminal-pane')).toHaveCount(2);
  await expect(page.getByTitle(/Terminal bell$/)).toHaveCount(0);
  await expect
    .poll(() => logicalTerminalText(page.getByTestId('terminal-pane').first()))
    .toContain('BELL_DELIVERED');
  expect((await nativeSessions(page))[0]?.pid).toBe(firstSession.pid);
  await command(
    page,
    page.getByTestId('terminal-pane').first(),
    "printf '\\007'; printf 'LIVE_BELL_%s\\n' 'RECONNECTED'"
  );
  await expect(firstRow.getByTitle(/Terminal bell$/)).toHaveCount(1);
  await expect
    .poll(() => logicalTerminalText(page.getByTestId('terminal-pane').first()))
    .toContain('LIVE_BELL_RECONNECTED');
  await expect(firstRow.getByTitle(/Terminal bell$/)).toHaveCount(0);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('Unicode cursor replies, true color and Vim mouse input cross the real terminal', async ({
  page,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDockTerminal(page);
  await useDomRenderer(page);
  const pane = page.getByTestId('terminal-pane');
  const original = (await nativeSessions(page))[0]!;
  await command(page, pane, 'python3 ./terminal-emulation.py');

  await expect.poll(() => logicalTerminalText(pane)).toContain('CURSOR_HEX:1b5b313b3852');
  await expect.poll(() => logicalTerminalText(pane)).toContain('UNICODE_TEXT:e\u0301漢字🙂');
  await expect.poll(async () => (await nativeSessions(page))[0]?.shellState).toBe('prompt');
  await command(
    page,
    pane,
    "printf '\\033[3J\\033[H\\033[2J\\033[38;2;12;34;56m\\033[48;2;230;210;190mTRUE_COLOR\\033[0m\\n'"
  );
  await expect.poll(() => logicalTerminalText(pane)).toContain('TRUE_COLOR');
  const glyph = pane
    .locator('.xterm-rows > div')
    .first()
    .locator('span')
    .filter({ hasText: 'T' })
    .first();
  await expect(glyph).toHaveCSS('color', 'rgb(12, 34, 56)');
  await expect(glyph).toHaveCSS('background-color', 'rgb(230, 210, 190)');
  await expect.poll(async () => (await nativeSessions(page))[0]?.shellState).toBe('prompt');
  await command(
    page,
    pane,
    "vi -u NONE -n '+set mouse=a encoding=utf-8 fileencoding=utf-8' terminal-mouse.txt"
  );
  await expect.poll(async () => (await nativeSessions(page))[0]?.alternateScreen).toBe(true);
  await expect.poll(() => terminalText(pane)).toContain('ABCDEFGHIJ');
  const screen = (await pane.locator('.dnaforge-terminal-emulator .xterm-screen').boundingBox())!;
  const row = (await pane.locator('.xterm-rows > div').first().boundingBox())!;
  const cols = (await nativeSessions(page))[0]!.cols;
  await page.mouse.click(screen.x + (screen.width / cols) * 2.5, screen.y + row.height * 1.5);
  await page.keyboard.press('i');
  await page.keyboard.insertText('e\u0301漢字🙂');
  await page.keyboard.press('Escape');
  await page.keyboard.type(':wq');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await nativeSessions(page))[0]?.alternateScreen).toBe(false);
  expect(readFileSync(join(workspace.dir, 'terminal-mouse.txt'), 'utf8')).toBe(
    'ABCDEFGHIJ\n01e\u0301漢字🙂23456789\n'
  );
  expect((await nativeSessions(page))[0]?.pid).toBe(original.pid);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('long-form login profiles keep native Bash integration and their saved default', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDockTerminal(page);
  await expect(page.getByTestId('terminal-pane')).toHaveCount(1);
  const original = (await nativeSessions(page))[0]!;
  await (await terminalControl(page, 'button', 'Manage terminal profiles')).click();
  await page
    .getByRole('textbox', { name: 'Shell profile name', exact: true })
    .fill('Long flag Bash');
  await page.getByRole('textbox', { name: 'Shell executable path', exact: true }).fill('/bin/bash');
  await page
    .getByRole('textbox', { name: 'Shell arguments', exact: true })
    .fill('--login\n--interactive');
  await page
    .getByRole('textbox', { name: 'Shell environment', exact: true })
    .fill('DNAFORGE_ARG_FLAG_TEST=preserved');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  const profileId = await (
    await terminalControl(page, 'combobox', 'Terminal shell profile')
  ).inputValue();
  await page.getByRole('button', { name: newShellLabel, exact: true }).click();
  await expect(page.getByTestId('terminal-pane')).toHaveCount(2);
  await expect.poll(async () => (await nativeSessions(page))[1]?.shellState).toBe('prompt');
  const pane = page.getByTestId('terminal-pane').nth(1);
  await command(page, pane, "printf 'LONG_%s:%s\\n' 'FLAGS' \"$DNAFORGE_ARG_FLAG_TEST\"");
  await expect.poll(() => logicalTerminalText(pane)).toContain('LONG_FLAGS:preserved');
  const custom = (await nativeSessions(page))[1]!;
  expect(custom).toMatchObject({ profileId, integration: true });
  await page.reload();
  await expect(await terminalControl(page, 'combobox', 'Terminal shell profile')).toHaveValue(
    profileId
  );
  await page.getByRole('button', { name: newShellLabel, exact: true }).click();
  await expect(page.getByTestId('terminal-pane')).toHaveCount(3);
  await expect.poll(async () => (await nativeSessions(page))[2]?.shellState).toBe('prompt');
  expect((await nativeSessions(page))[2]).toMatchObject({ profileId, integration: true });
  expect((await nativeSessions(page))[0]?.pid).toBe(original.pid);
  expect((await nativeSessions(page))[1]?.pid).toBe(custom.pid);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('Run saved file executes its literal path and preserves the active shell and editor draft', async ({
  page,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const name = 'terminal script;$(not-run).sh';
  const path = join(workspace.dir, name);
  const original = readFileSync(path, 'utf8');
  await page.getByRole('treeitem', { name: /terminal script;/ }).dblclick();
  const editor = page.getByRole('textbox', { name: `Code editor for ${name}`, exact: true });
  await expect(editor).toBeVisible();
  const run = page.getByRole('button', { name: 'Run Saved File in Active Terminal', exact: true });
  await run.click();
  await expect(page.getByTestId('terminal-pane')).toHaveCount(1);
  const pane = page.getByTestId('terminal-pane');
  await expect.poll(() => logicalTerminalText(pane)).toContain('RUN_FILE_SAVED');
  const session = (await nativeSessions(page))[0]!;
  await command(page, pane, 'cd /tmp');
  await expect.poll(async () => (await nativeSessions(page))[0]?.cwd).toBe('/tmp');
  await revealProjectFiles(page);
  await page.getByRole('treeitem', { name: /terminal script;/ }).dblclick();
  await editor.fill("#!/bin/sh\nprintf 'RUN_FILE_UNSAVED\\n'\n");
  await expect(page.getByRole('button', { name: 'Discard', exact: true })).toBeVisible();
  await run.click();
  await expect
    .poll(
      async () =>
        (await logicalTerminalText(pane)).split('\n').filter((line) => line === 'RUN_FILE_SAVED')
          .length
    )
    .toBe(2);
  expect(await logicalTerminalText(pane)).not.toContain('RUN_FILE_UNSAVED');
  expect((await nativeSessions(page))[0]).toMatchObject({ pid: session.pid, cwd: '/tmp' });
  expect(readFileSync(path, 'utf8')).toBe(original);
  await revealProjectFiles(page);
  await page.getByRole('treeitem', { name: /terminal script;/ }).dblclick();
  await expect(editor).toContainText('RUN_FILE_UNSAVED');
  await page.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Discard', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('standard split shortcuts insert balanced panes beside their parent and target the editor group', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDockTerminal(page);
  await expect(page.getByTestId('terminal-pane')).toHaveCount(1);
  const original = (await nativeSessions(page))[0]!;
  const pane = (id: string) => page.locator(`[data-terminal-id="${id}"]`);
  const tab = (id: string) => page.locator(`[data-terminal-tab-id="${id}"]`).getByRole('tab');
  await command(page, pane(original.id), 'cd /tmp');
  await expect.poll(async () => (await nativeSessions(page))[0]?.cwd).toBe('/tmp');
  await (await terminalControl(page, 'button', 'Manage terminal profiles')).click();
  await page.getByRole('textbox', { name: 'Shell profile name', exact: true }).fill('Split Bash');
  await page.getByRole('textbox', { name: 'Shell executable path', exact: true }).fill('/bin/bash');
  await page.getByRole('textbox', { name: 'Shell arguments', exact: true }).fill('-i');
  await page
    .getByRole('textbox', { name: 'Shell environment', exact: true })
    .fill('SPLIT_PROFILE=selected');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await expect(await terminalControl(page, 'combobox', 'Terminal shell profile')).toHaveValue(
    /custom-/
  );
  const mounted = await pane(original.id).elementHandle();
  await pane(original.id).locator('textarea').focus();
  await page.keyboard.type("printf 'SPLIT_%s\\n' 'UNFINISHED'");
  await page.keyboard.press(
    process.platform === 'darwin' ? 'Meta+Backslash' : 'Control+Shift+Digit5'
  );
  await expect(page.getByTestId('terminal-pane')).toHaveCount(2);
  const second = (await nativeSessions(page))[1]!;
  expect(second.shellPath).toBe('/bin/bash');
  await command(page, pane(second.id), `printf 'SPLIT_CHILD:%s:%s\\n' "$PWD" "$SPLIT_PROFILE"`);
  await expect
    .poll(() => logicalTerminalText(pane(second.id)))
    .toContain('SPLIT_CHILD:/tmp:selected');
  await tab(original.id).focus();
  await page.keyboard.press('Control+Shift+Digit5');
  await expect(page.getByTestId('terminal-pane')).toHaveCount(3);
  const third = (await nativeSessions(page))[2]!;
  const order = () =>
    page
      .locator('[data-terminal-tab-id]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-terminal-tab-id')));
  await expect.poll(order).toEqual([original.id, third.id, second.id]);
  const balanced = async () => {
    const boxes = await Promise.all(
      [original.id, third.id, second.id].map((id) => pane(id).boundingBox())
    );
    return (
      boxes.every(Boolean) &&
      boxes[0]!.x < boxes[1]!.x &&
      boxes[1]!.x < boxes[2]!.x &&
      Math.max(...boxes.map((box) => box!.width)) - Math.min(...boxes.map((box) => box!.width)) < 10
    );
  };
  await expect.poll(balanced).toBe(true);
  await pane(original.id).locator('textarea').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => logicalTerminalText(pane(original.id))).toContain('SPLIT_UNFINISHED');
  expect(await mounted!.evaluate((element) => element.isConnected)).toBe(true);
  expect(
    await pane(original.id).evaluate((element, previous) => element === previous, mounted)
  ).toBe(true);
  if (!workspaceTerminalTabs)
    await (await terminalControl(page, 'button', 'Move terminal to editor')).click();
  const editor = page.getByTestId('terminal-editor').filter({ has: pane(original.id) });
  const originalTab = workspaceTerminalTabs
    ? await page.locator('[data-tab-type=terminal][aria-selected=true]').getAttribute('data-tab-id')
    : null;
  await expect(editor.getByTestId('terminal-pane')).toHaveCount(3);
  await page.keyboard.press('Control+Shift+Backquote');
  await expectTerminalCount(page, 4);
  const separate = (await nativeSessions(page))[3]!;
  await command(page, pane(separate.id), "printf 'SEPARATE_%s\\n' 'PANEL'");
  if (workspaceTerminalTabs) await page.locator(`[data-tab-id="${originalTab}"]`).click();
  else await page.getByRole('button', { name: /^Explorer/ }).click();
  await editor.getByRole('button', { name: 'Split terminal', exact: true }).click();
  await expectTerminalCount(page, 5);
  const editorChild = (await nativeSessions(page))[4]!;
  await expect(editor.locator(`[data-terminal-id="${editorChild.id}"]`)).toBeVisible();
  await expect(editor.locator(`[data-terminal-id="${separate.id}"]`)).toHaveCount(0);
  for (const session of [original, second, third, separate]) {
    expect((await nativeSessions(page)).find((current) => current.id === session.id)?.pid).toBe(
      session.pid
    );
    expect(alive(session.pid)).toBe(true);
  }
  await page.reload();
  await expect.poll(async () => (await nativeSessions(page)).length).toBe(5);
  await expect.poll(() => logicalTerminalText(pane(original.id))).toContain('SPLIT_UNFINISHED');
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('recent command history filters, runs and inserts into the same panel or editor shell', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openDockTerminal(page);
  const pane = page.getByTestId('terminal-pane');
  const marker = randomUUID();
  const seed = "printf 'RECENT_" + marker + "_%s\\n' 'MATCH'";
  await command(page, pane, seed);
  const current = async () => (await nativeSessions(page))[0]!;
  await expect.poll(async () => (await current()).commands.at(-1)?.command).toBe(seed);
  await expect.poll(async () => (await current()).commands.at(-1)?.finishedAt).toBeTruthy();
  const original = await current();
  await page.keyboard.press('Control+Alt+KeyR');
  const picker = page.getByRole('dialog', { name: 'Run recent command', exact: true });
  const filter = picker.getByRole('combobox', {
    name: 'Search terminal command history',
    exact: true,
  });
  await expect(filter).toBeFocused();
  await page.keyboard.type(marker);
  await expect(picker.getByRole('option')).toHaveCount(1);
  await filter.press('Enter');
  await expect(picker).toHaveCount(0);
  await expect
    .poll(
      async () => (await current()).commands.filter((command) => command.command === seed).length
    )
    .toBe(2);
  await expect.poll(async () => (await current()).commands.at(-1)?.finishedAt).toBeTruthy();
  await expect(pane.locator('textarea')).toBeFocused();
  await page.keyboard.press('Control+Alt+KeyR');
  await expect(filter).toBeFocused();
  await page.keyboard.type(marker);
  await filter.press('Alt+Enter');
  await expect(picker).toHaveCount(0);
  await expect.poll(() => logicalTerminalText(pane)).toContain(seed);
  expect((await current()).commands.filter((command) => command.command === seed)).toHaveLength(2);
  await page.keyboard.type(' # edited');
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await current()).commands.at(-1)?.command)
    .toBe(seed + ' # edited');
  await expect.poll(async () => (await current()).commands.at(-1)?.finishedAt).toBeTruthy();
  if (!workspaceTerminalTabs)
    await (await terminalControl(page, 'button', 'Move terminal to editor')).click();
  await expect(page.getByTestId('terminal-editor').getByTestId('terminal-pane')).toBeVisible();
  await pane.locator('textarea').focus();
  await page.keyboard.press('Control+Alt+KeyR');
  await filter.fill('no matching command fixture');
  await expect(picker.getByRole('status')).toHaveText('No matching commands.');
  await filter.press('Escape');
  await expect(pane.locator('textarea')).toBeFocused();
  expect((await current()).pid).toBe(original.pid);
  expect(errors).toEqual([]);
});

test('recent directory history changes literal paths and restores shell focus after toolbar use', async ({
  page,
  workspace,
}) => {
  const directory = join(workspace.dir, "O'Brien [dir];$(not-run)");
  mkdirSync(directory);
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  await openDockTerminal(page);
  const pane = page.getByTestId('terminal-pane');
  const current = async () => (await nativeSessions(page))[0]!;
  await command(page, pane, 'cd -- ' + quote(directory));
  await expect.poll(async () => (await current()).cwd).toBe(directory);
  const original = await current();
  await command(page, pane, "printf 'DIRECTORY_%s\\n' 'RECORDED'");
  await expect.poll(async () => (await current()).commands.at(-1)?.cwd).toBe(directory);
  await command(page, pane, 'cd -- ' + quote(workspace.dir));
  await expect.poll(async () => (await current()).cwd).toBe(workspace.dir);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+g' : 'Control+Alt+g');
  const picker = page.getByRole('dialog', { name: 'Go to recent directory', exact: true });
  const filter = picker.getByRole('combobox', {
    name: 'Search recent terminal directories',
    exact: true,
  });
  await filter.fill(directory);
  await expect(picker.getByRole('option')).toHaveCount(1);
  await filter.press('Enter');
  await expect.poll(async () => (await current()).cwd).toBe(directory);
  await expect(pane.locator('textarea')).toBeFocused();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+g' : 'Control+Alt+g');
  await filter.fill(workspace.dir);
  await expect(picker.getByRole('option')).toHaveCount(2);
  await filter.press('ArrowDown');
  await expect(picker.getByRole('option', { selected: true })).toHaveText(workspace.dir);
  await filter.press('Alt+Enter');
  await expect(picker).toHaveCount(0);
  await expect(pane.locator('textarea')).toBeFocused();
  expect((await current()).cwd).toBe(directory);
  await page.keyboard.type('/');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await current()).cwd).toBe(workspace.dir);
  await (await terminalControl(page, 'button', 'Terminal command history')).click();
  await page
    .getByRole('dialog', { name: 'Run recent command', exact: true })
    .getByRole('button', { name: 'Directories', exact: true })
    .click();
  await expect(filter).toHaveValue('');
  await filter.press('Escape');
  await expect(pane.locator('textarea')).toBeFocused();
  expect((await current()).pid).toBe(original.pid);
});

test('word fallback resolves project filenames without changing native shells or files', async ({
  page,
  workspace,
  electronApp,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await useFixtureBash(page, workspace.dir);
  await openDockTerminal(page);
  const pane = page.getByTestId('terminal-pane');
  const before = (await nativeSessions(page))[0]!;
  await expect(
    page.evaluate(
      ({ id, root }) =>
        window.electronAPI.terminal!.findFiles(id, {
          requestId: crypto.randomUUID(),
          roots: [root],
          query: 'terminal-word-target.txt',
        }),
      { id: before.id, root: homedir() }
    )
  ).rejects.toThrow(/open project folder/);
  const files = [
    'docs/deep/terminal-word-target.txt',
    'alpha/shared-link.txt',
    'beta/shared-link.txt',
    'docs/report[1]{x,y}.txt',
    'docs/report:final.txt',
    'docs/report',
  ].map((path) => join(workspace.dir, path));
  const originalBytes = files.map((path) => readFileSync(path, 'utf8'));
  await command(
    page,
    pane,
    "printf '%s\\n' '漢字 terminal-word-target.txt:3:2' 'shared-link.txt:2:3' 'report:final.txt'"
  );
  await expect.poll(() => logicalTerminalText(pane)).toContain('漢字 terminal-word-target.txt:3:2');
  const openWord = async (text: string) => {
    await openDockTerminal(page);
    await pane.locator('textarea').focus();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Alt+o' : 'Control+Alt+o');
    const picker = page.getByRole('dialog', { name: 'Open detected terminal link', exact: true });
    const filter = picker.getByRole('combobox');
    await filter.fill(text);
    await expect(picker.getByRole('option')).toHaveCount(1);
    await expect(picker.getByRole('option')).toContainText('Search files');
    await filter.press('Enter');
  };
  const cursorColumn = () =>
    page.evaluate(() => {
      const selection = window.getSelection();
      const line = selection?.focusNode?.parentElement?.closest('.cm-line');
      if (!selection?.focusNode || !line) return null;
      const range = document.createRange();
      range.selectNodeContents(line);
      range.setEnd(selection.focusNode, selection.focusOffset);
      return range.toString().length + 1;
    });
  await openWord('terminal-word-target.txt:3:2');
  await expect(
    page.getByRole('textbox', { name: 'Code editor for terminal-word-target.txt', exact: true })
  ).toBeFocused();
  await expect(
    page.locator(
      '.cm-editor:has([aria-label="Code editor for terminal-word-target.txt"]) .cm-activeLineGutter'
    )
  ).toHaveText('3');
  await expect.poll(cursorColumn).toBe(2);
  const search = page.getByRole('dialog', { name: 'Find terminal file', exact: true });
  await openWord('report:final.txt');
  await expect(
    page.getByRole('textbox', { name: 'Code editor for report:final.txt', exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole('tab', { name: 'report:final Close report:final.txt', exact: true })
  ).toHaveAttribute('aria-selected', 'true');
  await openWord('shared-link.txt:2:3');
  await expect(search.getByRole('option')).toHaveCount(2);
  await search.getByRole('option', { name: files[2], exact: true }).click();
  await expect(
    page.getByRole('textbox', { name: 'Code editor for shared-link.txt', exact: true })
  ).toBeFocused();
  await expect.poll(cursorColumn).toBe(3);
  await openWord('shared-link.txt:2:3');
  await search.getByRole('combobox').fill('report[1]{x,y}.txt:2:3');
  await expect(search.getByRole('option')).toHaveCount(1);
  await expect(search.getByRole('option')).toHaveText(files[3]!);
  await search.getByRole('combobox').press('Enter');
  await expect(
    page.getByRole('textbox', { name: 'Code editor for report[1]{x,y}.txt', exact: true })
  ).toBeFocused();
  await expect.poll(cursorColumn).toBe(3);
  await openWord('shared-link.txt:2:3');
  await search.getByRole('combobox').fill('missing-project-file.txt');
  await search.getByRole('combobox').press('Escape');
  await expect(search).toHaveCount(0);
  await expect(pane.locator('textarea')).toBeFocused();
  const opened = electronApp.waitForEvent('window');
  await page.evaluate(
    async (id) => window.electronAPI.terminal!.moveToWindow([id], crypto.randomUUID()),
    before.id
  );
  const other = await opened;
  await other.waitForLoadState('domcontentloaded');
  await expect(
    page.evaluate(
      ({ id, root }) =>
        window.electronAPI.terminal!.findFiles(id, {
          requestId: crypto.randomUUID(),
          roots: [root],
          query: 'terminal-word-target.txt',
        }),
      { id: before.id, root: workspace.dir }
    )
  ).rejects.toThrow(/owned by this window/);
  await other.evaluate(() => window.electronAPI.terminal!.returnToMainWindow());
  await expect.poll(async () => (await nativeSessions(page))[0]?.pid).toBe(before.pid);
  expect(alive(before.pid)).toBe(true);
  for (const [index, file] of files.entries())
    expect(readFileSync(file, 'utf8')).toBe(originalBytes[index]);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

for (const shell of ['default shell', 'Bash'] as const) {
  test(`native shell editing clears wrapped input after splits and Tab keeps output on separate lines (${shell})`, async ({
    page,
    workspace,
  }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    if (shell === 'Bash')
      await useFixtureBash(
        page,
        workspace.dir,
        process.platform === 'darwin' && existsSync('/opt/homebrew/bin/bash')
          ? '/opt/homebrew/bin/bash'
          : '/bin/bash'
      );
    await openDockTerminal(page);
    const before = (await nativeSessions(page))[0]!;
    const pane = page.locator(`[data-testid="terminal-pane"][data-terminal-id="${before.id}"]`);
    if (shell === 'Bash') {
      const prefix =
        'user@host ' + 'working-project-'.repeat(Math.max(1, Math.floor(before.cols / 22)));
      await command(page, pane, `PS1='${prefix}$ '`);
    }
    const cd = `cd '${workspace.dir.replaceAll("'", "'\\''")}'`;
    await command(page, pane, cd);
    await expect
      .poll(async () => {
        const current = (await nativeSessions(page)).find((session) => session.id === before.id);
        return current?.shellState === 'prompt' && current.commands.at(-1)?.command === cd;
      })
      .toBe(true);
    await pane.locator('textarea').focus();
    await page.keyboard.press('Control+l');
    const compactScreen = async () => (await terminalText(pane)).replace(/\s/g, '');
    await expect.poll(() => logicalTerminalText(pane)).not.toContain(cd);
    await expect.poll(async () => (await compactScreen()).length).toBeGreaterThan(0);
    const prompt = await compactScreen();
    expect(prompt.length).toBeGreaterThan(0);
    const fullWidth = (await nativeSessions(page)).find(
      (session) => session.id === before.id
    )!.cols;
    const path = join(workspace.dir, 'literal name;$(not-run).txt');
    const quotedPath = `'${path.replaceAll("'", "'\\''")}'`;
    const commandCount = (await nativeSessions(page))[0]!.commands.length;
    for (const count of [1, 12]) {
      const endMarker = count === 12 ? ' # E2E3347_UNFINISHED_END' : '';
      const pending = `cat ${Array.from({ length: count }, () => quotedPath).join(' ')}${endMarker}`;
      await pane.locator('textarea').focus();
      await page.keyboard.type(pending);
      await expect
        .poll(async () => (await logicalTerminalText(pane)).replaceAll('\n', ''))
        .toContain(count === 1 ? pending : 'E2E3347_UNFINISHED_END');
      await (await terminalControl(page, 'button', 'Split terminal')).click();
      await expect.poll(async () => (await nativeSessions(page)).length).toBe(2);
      await expect
        .poll(
          async () => (await nativeSessions(page)).find((session) => session.id === before.id)?.cols
        )
        .toBeLessThan(fullWidth);
      if (count === 12) {
        await page.reload();
        await expect(pane).toBeVisible();
        await expect
          .poll(
            async () =>
              (await nativeSessions(page)).find((session) => session.id === before.id)?.pid
          )
          .toBe(before.pid);
      }
      const output = await page.evaluateHandle((id) => {
        const chunks: string[] = [];
        const stop = window.electronAPI.terminal!.subscribe((event) => {
          if (event.kind === 'data' && event.id === id) chunks.push(event.data);
        });
        return { chunks, stop };
      }, before.id);
      await pane.locator('textarea').focus();
      await page.keyboard.press('Control+u');
      try {
        await expect.poll(compactScreen).toBe(prompt);
      } catch (error) {
        await testInfo.attach('wrapped-input-after-cancel', {
          body: JSON.stringify(
            {
              shellPath: before.shellPath,
              count,
              prompt,
              visible: await terminalText(pane),
              buffer: await logicalTerminalText(pane),
              output: await output.evaluate((record) => record.chunks.join('')),
              session: (await nativeSessions(page)).find((session) => session.id === before.id),
            },
            null,
            2
          ),
          contentType: 'application/json',
        });
        throw error;
      } finally {
        await output.evaluate((record) => record.stop());
        await output.dispose();
      }
      expect(
        (await nativeSessions(page)).find((session) => session.id === before.id)?.commands
      ).toHaveLength(commandCount);
      if (count === 1) {
        const child = (await nativeSessions(page)).find((session) => session.id !== before.id)!;
        await expect
          .poll(
            async () =>
              (await nativeSessions(page)).find((session) => session.id === child.id)?.shellState
          )
          .toBe('prompt');
        await page
          .locator(`[data-terminal-tab-id="${child.id}"]`)
          .getByRole('button', { name: `Close terminal ${child.title}`, exact: true })
          .click();
        await expect.poll(async () => (await nativeSessions(page)).length).toBe(1);
        await expect.poll(async () => (await nativeSessions(page))[0]?.cols).toBe(fullWidth);
      }
    }
    await page.keyboard.type('cat terminal-l');
    await page.keyboard.press('Tab');
    await expect.poll(() => logicalTerminalText(pane)).toContain('cat terminal-link.txt');
    await page.keyboard.press('Enter');
    await expect
      .poll(async () => {
        const current = (await nativeSessions(page)).find((session) => session.id === before.id);
        return {
          prompt: current?.shellState,
          command: current?.commands.at(-1)?.command.trimEnd(),
          exit: current?.commands.at(-1)?.exitCode,
        };
      })
      .toEqual({ prompt: 'prompt', command: 'cat terminal-link.txt', exit: 0 });
    const lines = (await terminalText(pane)).split('\n').map((line) => line.trimEnd());
    expect(lines).toEqual(expect.arrayContaining(['FIRST', 'LINK_TARGET', 'THIRD']));
    expect((await nativeSessions(page)).find((session) => session.id === before.id)?.pid).toBe(
      before.pid
    );
    expect(errors).toEqual([]);
    await expect(page.getByTestId('terminal-dock').getByRole('alert')).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath('native-tab-after-wrapped-input-resize.png'),
    });
  });
}

test('native completion inserts commands, Git options and refs, and literal filenames without execution', async ({
  page,
  workspace,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  workspace.git('branch completion-branch');
  const file = join(workspace.dir, 'literal name;$(not-run).txt');
  const original = readFileSync(file);
  await useFixtureBash(page, workspace.dir);
  await openDockTerminal(page);
  const pane = page.getByTestId('terminal-pane').first();
  const before = (await nativeSessions(page))[0]!;
  const list = page.getByRole('listbox', { name: 'Terminal suggestions', exact: true });
  const choose = async (input: string, label: string, key = false) => {
    await expect.poll(async () => (await nativeSessions(page))[0]?.shellState).toBe('prompt');
    const beforeInput = (await nativeSessions(page))[0]!;
    const count = beforeInput.commands.length;
    await pane.locator('textarea').focus();
    await page.keyboard.type(input);
    let echoed = '';
    try {
      await expect
        .poll(async () => {
          echoed = await logicalTerminalText(pane);
          return echoed
            .split('\n')
            .filter((line) => line.length > 0)
            .at(-1)
            ?.endsWith(`$ ${input}`);
        })
        .toBe(true);
    } catch (error) {
      await testInfo.attach('completion-before-request', {
        body: JSON.stringify(
          {
            input,
            beforeInput,
            sessions: await nativeSessions(page),
            echoed,
            rendered: await terminalText(pane),
          },
          null,
          2
        ),
        contentType: 'application/json',
      });
      throw error;
    }
    await page.keyboard.press('Control+Space');
    const option = list.getByRole('option').filter({ has: page.getByText(label, { exact: true }) });
    try {
      await expect(option).toBeVisible();
    } catch (error) {
      await testInfo.attach('completion-at-ui-failure', {
        body: JSON.stringify(
          {
            input,
            label,
            beforeInput,
            sessions: await nativeSessions(page),
            popup: await list.count().then((count) => (count ? list.innerText() : null)),
            popupHtml: await list
              .count()
              .then((count) => (count ? list.evaluate((element) => element.outerHTML) : null)),
            terminal: await logicalTerminalText(pane),
          },
          null,
          2
        ),
        contentType: 'application/json',
      });
      try {
        const reply = await page.evaluate(
          (id) => window.electronAPI.terminal!.complete(id, crypto.randomUUID()),
          beforeInput.id
        );
        await testInfo.attach('completion-native-reply-after-ui-failure', {
          body: JSON.stringify(reply, null, 2),
          contentType: 'application/json',
        });
      } catch (diagnosticError) {
        console.warn('[terminal-completion-diagnostic]', String(diagnosticError).slice(0, 1000));
      }
      throw error;
    }
    await expect
      .poll(async () => {
        const popup = await list.locator('..').boundingBox();
        const terminal = await pane.boundingBox();
        return Boolean(
          popup &&
          terminal &&
          popup.y >= terminal.y &&
          popup.y + popup.height <= terminal.y + terminal.height
        );
      })
      .toBe(true);
    if (input === 'cat ')
      await page.screenshot({ path: testInfo.outputPath('native-suggestions-contained.png') });
    if (key) {
      await option.hover();
      await page.keyboard.press('Enter');
    } else await option.click();
    await expect(list).toHaveCount(0);
    expect((await nativeSessions(page))[0]!.commands.length).toBe(count);
  };
  await choose('bas', 'bash');
  await page.keyboard.press('Control+u');
  await choose('git --ver', '--version', true);
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => {
      const command = (await nativeSessions(page))[0]!.commands.at(-1);
      return command?.command.trim() === 'git --version' && command.exitCode === 0;
    })
    .toBe(true);
  await choose('git status --sho', '--short', true);
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await nativeSessions(page))[0]!.commands.at(-1)?.command.trim())
    .toBe('git status --short');
  await expect
    .poll(async () => (await nativeSessions(page))[0]!.commands.at(-1)?.finishedAt)
    .toBeTruthy();
  await choose('git show completion-b', 'completion-branch');
  await page.keyboard.press('Control+u');
  await choose('cat "literal', 'literal!file.txt');
  await page.keyboard.press('Enter');
  await expect.poll(() => logicalTerminalText(pane)).toContain('LITERAL_RESULT:literal!file.txt');
  await expect.poll(async () => (await nativeSessions(page))[0]!.shellState).toBe('prompt');
  await choose('cat ', '~root');
  await page.keyboard.press('Enter');
  await expect.poll(() => logicalTerminalText(pane)).toContain('LITERAL_RESULT:~root');
  await expect.poll(async () => (await nativeSessions(page))[0]!.shellState).toBe('prompt');
  await choose('cat ~r', '~root');
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await nativeSessions(page))[0]!.commands.at(-1)?.command.trim())
    .toBe("cat ~r'oot'");
  await expect
    .poll(async () => (await nativeSessions(page))[0]!.commands.at(-1)?.finishedAt)
    .toBeTruthy();
  expect((await nativeSessions(page))[0]!.commands.at(-1)!.exitCode).toBe(0);
  await choose("cat 'literal", 'literal name;$(not-run).txt');
  await page.screenshot({ path: testInfo.outputPath('native-literal-completion.png') });
  await page.keyboard.press('Enter');
  await expect.poll(() => logicalTerminalText(pane)).toContain('literal file contents');
  await expect.poll(async () => (await nativeSessions(page))[0]!.shellState).toBe('prompt');
  await page.keyboard.type('git sta');
  await expect.poll(() => logicalTerminalText(pane)).toContain('git sta');
  let result: Awaited<ReturnType<NonNullable<Window['electronAPI']['terminal']>['complete']>>;
  await expect
    .poll(async () => {
      result = await page.evaluate(
        async (id) => window.electronAPI.terminal!.complete(id, crypto.randomUUID()),
        before.id
      );
      return result.items.some((item) => item.label === 'status');
    })
    .toBe(true);
  const token = result!.items.find((item) => item.label === 'status')!.token;
  await page.keyboard.type('x');
  expect(
    await page.evaluate(
      ({ id, token }) => window.electronAPI.terminal!.commitCompletion(id, token),
      { id: before.id, token }
    )
  ).toBe(false);
  await page.keyboard.press('Control+u');
  await page.keyboard.type('git sta');
  await expect
    .poll(async () => {
      result = await page.evaluate(
        async (id) => window.electronAPI.terminal!.complete(id, crypto.randomUUID()),
        before.id
      );
      return result.items.some((item) => item.label === 'status');
    })
    .toBe(true);
  const cancelled = await page.evaluate(
    async ({ id, requestId, token }) => {
      const port = window.electronAPI.terminal!;
      await port.cancelCompletions(requestId);
      return port.commitCompletion(id, token);
    },
    {
      id: before.id,
      requestId: result!.requestId,
      token: result!.items.find((item) => item.label === 'status')!.token,
    }
  );
  expect(cancelled).toBe(false);
  await page.keyboard.press('Control+Space');
  await expect(
    list.getByRole('option').filter({ has: page.getByText('status', { exact: true }) })
  ).toBeVisible();
  await page.keyboard.press('Control+Tab');
  await expect(list).toHaveCount(0);
  expect(
    (
      await page.evaluate(
        async (id) => window.electronAPI.terminal!.complete(id, crypto.randomUUID()),
        before.id
      )
    ).items.some((item) => item.label === 'status')
  ).toBe(true);
  await page.keyboard.press('Control+Space');
  const rapid = list.getByRole('option').filter({ has: page.getByText('status', { exact: true }) });
  await expect(rapid).toBeVisible();
  await rapid.hover();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await nativeSessions(page))[0]!.commands.at(-1)?.command.trim())
    .toBe('git status');
  await expect
    .poll(async () => (await nativeSessions(page))[0]!.commands.at(-1)?.finishedAt)
    .toBeTruthy();
  await page.keyboard.press('Control+c');
  expect((await nativeSessions(page))[0]!.pid).toBe(before.pid);
  expect(alive(before.pid)).toBe(true);
  expect(readFileSync(file).equals(original)).toBe(true);
  expect(existsSync(join(workspace.dir, 'not-run'))).toBe(false);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('Git quick fixes use selected native error output and require a choice', async ({
  page,
  workspace,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const files = await Promise.all(
    workspace.files.map(async (path) =>
      isSupportedSequencePath(path)
        ? (await waitForPackagedSequence(workspace.dir, path)).product
        : path
    )
  );
  const originalBytes = files.map((path) => readFileSync(path));
  await useFixtureBash(page, workspace.dir);
  await openDockTerminal(page);
  const pane = page.getByTestId('terminal-pane').first();
  const before = (await nativeSessions(page))[0]!;
  await command(
    page,
    pane,
    'export LC_ALL=C GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=help.autocorrect GIT_CONFIG_VALUE_0=0'
  );
  const actions = page.getByRole('dialog', { name: 'Terminal command actions', exact: true });
  const correction = actions.getByRole('button', { name: 'Run git status --short', exact: true });
  const marker = (id: string) =>
    pane.locator(`.dnaforge-terminal-command-decoration button[data-command-id="${id}"]`);
  for (const text of ['git sttaus --short', 'git status -short']) {
    await command(page, pane, text);
    const latest = async () => (await nativeSessions(page))[0]!.commands.at(-1)!;
    await expect.poll(async () => (await latest()).command).toBe(text);
    await expect.poll(async () => (await latest()).finishedAt).toBeTruthy();
    const failed = await latest();
    expect(failed.exitCode).not.toBe(0);
    await marker(failed.id!).click();
    await expect(correction).toBeVisible();
    const commandCount = (await nativeSessions(page))[0]!.commands.length;
    await actions.getByRole('button', { name: 'Close command actions', exact: true }).click();
    expect((await nativeSessions(page))[0]!.commands).toHaveLength(commandCount);
    expect((await latest()).id).toBe(failed.id);
    await marker(failed.id!).click();
    await expect(correction).toBeVisible();
    if (text === 'git sttaus --short') {
      await page.screenshot({ path: testInfo.outputPath('git-native-quick-fix.png') });
    }
    await correction.click();
    await expect(actions).toHaveCount(0);
    await expect.poll(async () => (await latest()).command).toBe('git status --short');
    await expect.poll(async () => (await latest()).finishedAt).toBeTruthy();
    expect((await latest()).exitCode).toBe(0);
    expect((await latest()).id).not.toBe(failed.id);
  }
  expect((await nativeSessions(page))[0]!.pid).toBe(before.pid);
  expect(alive(before.pid)).toBe(true);
  for (const [index, path] of files.entries()) {
    expect(readFileSync(path).equals(originalBytes[index]!)).toBe(true);
  }
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('additional Git quick fixes fast-forward a real branch, set upstream and expose the PR link', async ({
  page,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const root = mkdtempSync(join(homedir(), '.waypoint-test', 'terminal-git-remote-'));
  outsideFixtureFolders.set(workspace.dir, [root]);
  const remote = join(root, 'origin.git');
  const writer = join(root, 'writer');
  const git = (cwd: string, args: string[]) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim();
  git(workspace.dir, ['add', '-A']);
  git(workspace.dir, ['commit', '--allow-empty', '-m', 'Mounted terminal fixtures']);
  expect(git(workspace.dir, ['status', '--porcelain'])).toBe('');
  git(root, ['init', '--bare', remote]);
  const branch = git(workspace.dir, ['branch', '--show-current']);
  git(workspace.dir, ['remote', 'add', 'origin', remote]);
  git(workspace.dir, ['push', '-u', 'origin', branch]);
  git(root, ['clone', '--branch', branch, remote, writer]);
  git(writer, ['config', 'user.email', 'terminal-fixture@example.invalid']);
  git(writer, ['config', 'user.name', 'Terminal fixture']);
  writeFileSync(join(writer, 'remote-change.txt'), 'actual remote commit\n');
  git(writer, ['add', 'remote-change.txt']);
  git(writer, ['commit', '-m', 'Remote change']);
  git(writer, ['push']);
  git(workspace.dir, ['fetch', 'origin']);
  const expectedHead = git(writer, ['rev-parse', 'HEAD']);
  expect(git(workspace.dir, ['rev-parse', 'HEAD'])).not.toBe(expectedHead);
  const hook = join(remote, 'hooks', 'post-receive');
  writeFileSync(
    hook,
    "#!/bin/sh\nprintf '%s\\n' 'https://github.com/example/project/pull/new/terminal-followup-push'\n"
  );
  chmodSync(hook, 0o755);
  await useFixtureBash(page, workspace.dir);
  await openDockTerminal(page);
  const pane = page.getByTestId('terminal-pane').first();
  const original = (await nativeSessions(page))[0]!;
  const latest = async () => (await nativeSessions(page))[0]!.commands.at(-1)!;
  const openActions = async () => {
    await expect.poll(async () => (await latest())?.finishedAt).toBeTruthy();
    const entry = await latest();
    const marker = pane.locator(
      `.dnaforge-terminal-command-decoration button[data-command-id="${entry.id}"]`
    );
    if (!(await marker.isVisible())) {
      await pane.locator('textarea').focus();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+ArrowUp');
    }
    await marker.click();
    return page.getByRole('dialog', { name: 'Terminal command actions', exact: true });
  };
  await command(page, pane, 'git status');
  await expect.poll(async () => (await latest())?.command).toBe('git status');
  let actions = await openActions();
  await actions.getByRole('button', { name: 'Run git pull --ff-only', exact: true }).click();
  await expect.poll(() => git(workspace.dir, ['rev-parse', 'HEAD'])).toBe(expectedHead);
  await expect.poll(async () => (await latest()).finishedAt).toBeTruthy();
  await command(page, pane, 'git checkout -b terminal-followup-push');
  await expect
    .poll(async () => (await latest())?.command)
    .toBe('git checkout -b terminal-followup-push');
  await expect.poll(async () => (await latest()).finishedAt).toBeTruthy();
  await command(page, pane, 'git push');
  await expect.poll(async () => (await latest())?.command).toBe('git push');
  actions = await openActions();
  await actions
    .getByRole('button', {
      name: 'Run git push --set-upstream origin terminal-followup-push',
      exact: true,
    })
    .click();
  await expect
    .poll(async () => (await latest()).command)
    .toBe('git push --set-upstream origin terminal-followup-push');
  await expect.poll(async () => (await latest()).finishedAt).toBeTruthy();
  expect((await latest()).exitCode).toBe(0);
  expect(git(workspace.dir, ['rev-parse', '--abbrev-ref', '@{upstream}'])).toBe(
    'origin/terminal-followup-push'
  );
  expect(git(remote, ['rev-parse', 'refs/heads/terminal-followup-push'])).toBe(expectedHead);
  actions = await openActions();
  await expect(
    actions.getByRole('button', { name: 'Open GitHub pull request', exact: true })
  ).toBeVisible();
  await actions.getByRole('button', { name: 'Close command actions', exact: true }).click();
  expect((await nativeSessions(page))[0]!.pid).toBe(original.pid);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('occupied-port quick fix confirms and interrupts only the owned foreground listener', async ({
  page,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const root = mkdtempSync(join(homedir(), '.waypoint-test', 'terminal-port-owner-'));
  outsideFixtureFolders.set(workspace.dir, [root]);
  const script = join(root, 'server.cjs');
  const portFile = join(root, 'port.txt');
  writeFileSync(
    script,
    "const net=require('node:net'); const fs=require('node:fs'); const server=net.createServer(); server.listen(Number(process.argv[2]||0),'127.0.0.1',()=>{fs.writeFileSync(process.argv[3],String(server.address().port));console.log('OWNED_LISTENER_READY')});\n"
  );
  const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
  await useFixtureBash(page, workspace.dir);
  await openDockTerminal(page);
  const first = page.getByTestId('terminal-pane').first();
  await command(page, first, `${quote(process.execPath)} ${quote(script)} 0 ${quote(portFile)}`);
  await expect.poll(() => existsSync(portFile)).toBe(true);
  const port = Number(readFileSync(portFile, 'utf8'));
  const listener = (await nativeSessions(page))[0]!;
  await expect.poll(async () => (await nativeSessions(page))[0]!.shellState).toBe('command');
  await (await terminalControl(page, 'button', newShellLabel)).click();
  const second = page.getByTestId('terminal-pane').nth(1);
  await expect(second).toBeVisible();
  await expect.poll(async () => (await nativeSessions(page))[1]?.shellState).toBe('prompt');
  const failed = (await nativeSessions(page))[1]!;
  await command(
    page,
    second,
    `${quote(process.execPath)} ${quote(script)} ${port} ${quote(portFile)}`
  );
  const latest = async () => (await nativeSessions(page))[1]!.commands.at(-1)!;
  await expect.poll(async () => (await latest())?.finishedAt).toBeTruthy();
  expect((await latest()).exitCode).not.toBe(0);
  const actions = page.getByRole('dialog', { name: 'Terminal command actions', exact: true });
  const open = async () => {
    const marker = second.locator(
      `.dnaforge-terminal-command-decoration button[data-command-id="${(await latest()).id}"]`
    );
    if (!(await marker.isVisible())) {
      await second.locator('textarea').focus();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+ArrowUp');
    }
    await marker.click();
    await actions.getByRole('button', { name: `Free port ${port}`, exact: true }).click();
  };
  await open();
  const confirm = page.getByRole('alertdialog', { name: `Free port ${port}?`, exact: true });
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await nativeSessions(page))[0]!.shellState).toBe('command');
  await open();
  await confirm.getByRole('button', { name: 'Interrupt program', exact: true }).click();
  await expect.poll(async () => (await nativeSessions(page))[0]!.shellState).toBe('prompt');
  const portAvailable = () =>
    new Promise<boolean>((resolve) => {
      const probe = createServer();
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
    });
  await expect.poll(portAvailable).toBe(true);
  const after = await nativeSessions(page);
  expect(after.map((session) => session.pid)).toEqual([listener.pid, failed.pid]);
  expect(after.every((session) => alive(session.pid))).toBe(true);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('outside folder links mount the original directory and preserve native sessions', async ({
  page,
  workspace,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const outside = mkdtempSync(join(dirname(workspace.dir), 'outside terminal folder-'));
  outsideFixtureFolders.set(workspace.dir, [outside]);
  const note = join(outside, 'outside-note.txt');
  const original = 'ORIGINAL_OUTSIDE\n';
  writeFileSync(note, original);
  const entries = readdirSync(outside).sort();
  const uri = pathToFileURL(outside).href;
  const quote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";
  await useFixtureBash(page, workspace.dir);
  await openDockTerminal(page);
  const pane = page.getByTestId('terminal-pane').first();
  const before = (await nativeSessions(page))[0]!;
  await command(page, pane, `printf '%s\\n' ${quote(uri)}`);
  await expect.poll(() => logicalTerminalText(pane)).toContain(uri);
  const openFolder = async () => {
    await openDockTerminal(page);
    await pane.locator('textarea').focus();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Alt+o' : 'Control+Alt+o');
    const picker = page.getByRole('dialog', { name: 'Open detected terminal link', exact: true });
    const filter = picker.getByRole('combobox');
    await filter.fill(uri);
    await expect(picker.getByRole('option')).toHaveCount(1);
    await expect(picker.getByRole('option')).toContainText('Local');
    await filter.press('Enter');
  };
  const root = page.locator(`[data-workspace-root-path="${outside}"]`);
  const originalRoot = page.locator(`[data-workspace-root-path="${workspace.dir}"]`);
  await openFolder();
  await expect(root).toHaveCount(1);
  await expect(originalRoot).toHaveCount(1);
  expect(readdirSync(outside).sort()).toEqual(entries);
  expect(readFileSync(note, 'utf8')).toBe(original);
  await openFolder();
  await expect(root).toHaveCount(1);
  const rootRow = root.locator(`[data-entry-path="${outside}"]`);
  if ((await rootRow.getAttribute('aria-expanded')) !== 'true') await rootRow.click();
  await root.getByTestId('file-tree-item').filter({ hasText: 'outside-note.txt' }).dblclick();
  const editor = page.getByRole('textbox', {
    name: 'Code editor for outside-note.txt',
    exact: true,
  });
  await expect(editor).toBeVisible();
  const save = async (contents: string) => {
    await editor.focus();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.insertText(contents);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect.poll(() => readFileSync(note, 'utf8')).toBe(contents);
  };
  await save('EDITED_OUTSIDE\n');
  await save(original);
  expect(readdirSync(outside).sort()).toEqual(entries);
  const after = (await nativeSessions(page)).find((session) => session.id === before.id)!;
  expect({ id: after.id, pid: after.pid, cwd: after.cwd }).toEqual({
    id: before.id,
    pid: before.pid,
    cwd: before.cwd,
  });
  expect(alive(before.pid)).toBe(true);
  expect(errors).toEqual([]);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('outside-folder-original-edit.png') });
});

test('home-relative detected links open by keyboard at the actual editor cursor and remain discoverable in scrollback', async ({
  page,
  workspace,
}) => {
  const file = join(workspace.dir, 'terminal-link.txt');
  const originalBytes = readFileSync(file, 'utf8');
  expect(file.startsWith(homedir() + sep)).toBe(true);
  const annotation = '~' + file.slice(homedir().length) + ':2:3';
  const url = 'https://example.com/terminal-keyboard';
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

  await page.evaluate(async (home) => {
    await window.electronAPI.terminal!.configureProfiles({
      profiles: [
        {
          id: 'link-fixture-bash',
          name: 'Link fixture Bash',
          path: '/bin/bash',
          args: ['-i'],
          env: { HOME: home },
        },
      ],
      defaultProfileId: 'link-fixture-bash',
    });
  }, workspace.dir);
  await page.reload();

  await page.waitForFunction(() =>
    Boolean((window as unknown as { __canvasStore?: unknown }).__canvasStore)
  );
  const target = await page.evaluate((path) => {
    const store = (
      window as unknown as {
        __canvasStore: typeof import('../../apps/desktop/src/features/canvas/public/store').useCanvasStore;
      }
    ).__canvasStore.getState();
    const left = store.openTab('main', {
      type: 'text',
      entityId: path,
      label: 'Link fixture left',
    });
    store.setTabViewState('main', left, {
      textCursor: { line: 1, column: 1, requestId: crypto.randomUUID() },
    });
    const panelId = store.splitPanel('main', 'vertical');
    const tabId = store.openTab(panelId, {
      type: 'text',
      entityId: path,
      label: 'Link fixture right',
    });
    store.setTabViewState(panelId, tabId, {
      textCursor: { line: 1, column: 1, requestId: crypto.randomUUID() },
    });
    store.focusPanel(panelId);
    return { panelId, tabId, left };
  }, file);
  const targetPanel = page.getByTestId(`panel-${target.panelId}`);
  await expect(
    page.getByRole('textbox', { name: 'Code editor for terminal-link.txt', exact: true })
  ).toHaveCount(2);
  await openDockTerminal(page);
  const pane = page.getByTestId('terminal-pane');
  const seed = "printf '%s\\n' " + [annotation, '漢字 ' + url].map(quote).join(' ');
  await command(page, pane, seed);
  await expect.poll(() => unwrappedViewportText(pane)).toContain(annotation);
  const original = (await nativeSessions(page))[0]!;
  const shortcut = process.platform === 'darwin' ? 'Meta+Alt+o' : 'Control+Alt+o';
  await page.keyboard.press(shortcut);
  const picker = page.getByRole('dialog', { name: 'Open detected terminal link', exact: true });
  const filter = picker.getByRole('combobox', {
    name: 'Search detected terminal links',
    exact: true,
  });
  await filter.fill(url);
  await expect(picker.getByRole('option')).toHaveCount(1);
  await filter.fill(annotation);
  await expect(picker.getByRole('option')).toHaveCount(1);
  await filter.press('Enter');
  await expect(
    targetPanel.getByRole('textbox', { name: 'Code editor for terminal-link.txt', exact: true })
  ).toBeFocused();
  await expect(
    targetPanel.locator(
      '.cm-editor:has([aria-label="Code editor for terminal-link.txt"]) .cm-activeLineGutter'
    )
  ).toHaveText('2');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const selection = window.getSelection();
        const line = selection?.focusNode?.parentElement?.closest('.cm-line');
        if (!selection?.focusNode || !line) return null;
        const range = document.createRange();
        range.selectNodeContents(line);
        range.setEnd(selection.focusNode, selection.focusOffset);
        return range.toString().length + 1;
      })
    )
    .toBe(3);
  const cursors = await page.evaluate(({ panelId, tabId, left }) => {
    const store = (
      window as unknown as {
        __canvasStore: typeof import('../../apps/desktop/src/features/canvas/public/store').useCanvasStore;
      }
    ).__canvasStore.getState();
    return {
      left: store.panels.main.tabs.find((tab) => tab.id === left)?.viewState?.textCursor,
      right: store.panels[panelId].tabs.find((tab) => tab.id === tabId)?.viewState?.textCursor,
    };
  }, target);
  expect(cursors.left).toMatchObject({ line: 1, column: 1 });
  expect(cursors.right).toMatchObject({ line: 2, column: 3 });
  const blank = "printf '\\n%.0s' {1..40}";
  await command(page, pane, blank);
  await expect
    .poll(async () => (await nativeSessions(page))[0]?.commands.at(-1)?.command)
    .toBe(blank);
  await expect
    .poll(async () => (await nativeSessions(page))[0]?.commands.at(-1)?.finishedAt)
    .toBeTruthy();
  await expect.poll(() => unwrappedViewportText(pane)).not.toContain(annotation);
  await page.keyboard.press(shortcut);
  await filter.fill(annotation);
  await expect(picker.getByRole('status')).toHaveText('No matching links.');
  await picker.getByRole('button', { name: 'Search scrollback', exact: true }).click();
  await expect(picker.getByRole('option')).toHaveCount(1);
  await filter.press('Escape');
  await expect(pane.locator('textarea')).toBeFocused();
  expect((await nativeSessions(page))[0]?.pid).toBe(original.pid);
  expect(readFileSync(file, 'utf8')).toBe(originalBytes);
});

test('terminal resize keys move four real cells and preserve dock geometry through reconnect', async ({
  page,
}) => {
  await openDockTerminal(page);
  await page.getByRole('button', { name: 'Split terminal', exact: true }).click();
  await expect(page.getByTestId('terminal-pane')).toHaveCount(2);
  const initial = await nativeSessions(page);
  const first = initial[0]!;
  const pane = page.locator(`[data-terminal-id="${first.id}"]`);
  const current = async () =>
    (await nativeSessions(page)).find((session) => session.id === first.id)!;
  const tab = page.locator(`[data-terminal-tab-id="${first.id}"]`).getByRole('tab');
  await tab.click();
  await (await terminalControl(page, 'combobox', 'Terminal split arrangement')).focus();
  await tab.click();
  await expect(pane.locator('textarea')).toBeFocused();
  let sample = 0;
  const grid = async () => {
    const tag = 'RESIZE_GRID_' + ++sample;
    await command(page, pane, `printf '${tag}:'; stty size`);
    await expect
      .poll(() => logicalTerminalText(pane))
      .toMatch(new RegExp(tag + ':(\\d+)\\s+(\\d+)'));
    const match = (await logicalTerminalText(pane)).match(new RegExp(tag + ':(\\d+)\\s+(\\d+)'))!;
    const size = { rows: Number(match[1]), cols: Number(match[2]) };
    await expect
      .poll(async () => ({ rows: (await current()).rows, cols: (await current()).cols }))
      .toEqual(size);
    return size;
  };
  const base = await grid();
  const modifier = process.platform === 'darwin' ? 'Control+Meta' : 'Control+Shift';
  await pane.locator('textarea').focus();
  await page.keyboard.type("printf 'KEYBOARD_%s\\n' 'INPUT_READY'");
  await page.keyboard.press(modifier + '+ArrowRight');
  await expect.poll(async () => (await current()).cols).toBe(base.cols + 4);
  await page.keyboard.press('Enter');
  await expect.poll(() => logicalTerminalText(pane)).toContain('KEYBOARD_INPUT_READY');
  expect((await grid()).cols).toBe(base.cols + 4);
  await page.keyboard.press(modifier + '+ArrowLeft');
  await expect.poll(async () => (await current()).cols).toBe(base.cols);
  if (process.platform === 'darwin') {
    await page.keyboard.press('Control+Meta+ArrowUp');
    await expect.poll(async () => (await current()).rows).toBe(base.rows + 4);
    const taller = await grid();
    await page.reload();
    await expect.poll(async () => (await current()).rows).toBe(taller.rows);
    expect(await grid()).toEqual(taller);
    await page.keyboard.press('Control+Meta+ArrowUp');
    await expect.poll(async () => (await current()).rows).toBe(base.rows + 8);
    await (
      await terminalControl(page, 'combobox', 'Terminal split arrangement')
    ).selectOption('vertical');
    const stacked = await grid();
    const height = await page
      .getByTestId('terminal-dock')
      .evaluate((element) => element.getBoundingClientRect().height);
    await page.keyboard.press('Control+Meta+ArrowUp');
    await expect.poll(async () => (await current()).rows).toBe(stacked.rows - 4);
    expect((await grid()).rows).toBe(stacked.rows - 4);
    expect(
      await page
        .getByTestId('terminal-dock')
        .evaluate((element) => element.getBoundingClientRect().height)
    ).toBe(height);
    await page.keyboard.press('Control+Meta+ArrowDown');
    await expect.poll(async () => (await current()).rows).toBe(stacked.rows);
  }
  expect((await nativeSessions(page)).map((session) => [session.id, session.pid])).toEqual(
    initial.map((session) => [session.id, session.pid])
  );
});

test('closed shells keep commands and directories available in replacement terminals', async ({
  page,
  workspace,
}) => {
  await openDockTerminal(page);
  const first = (await nativeSessions(page))[0]!;
  const pane = page.locator(`[data-terminal-id="${first.id}"]`);
  const directory = join(workspace.dir, 'history directory');
  mkdirSync(directory);
  const changeDirectory = `cd -- '${directory.replace(/'/g, "'\\''")}'`;
  await command(page, pane, changeDirectory);
  await expect.poll(async () => (await nativeSessions(page))[0]?.cwd).toBe(directory);
  const marker = 'CLOSED_SHELL_HISTORY_' + Date.now();
  const text = `printf '%s\\n' '${marker}'`;
  await command(page, pane, text);
  await expect
    .poll(async () => (await nativeSessions(page))[0]?.commands.at(-1)?.command)
    .toBe(text);
  await expect
    .poll(async () => (await nativeSessions(page))[0]?.commands.at(-1)?.finishedAt)
    .toBeTruthy();
  await page
    .locator(`[data-terminal-tab-id="${first.id}"]`)
    .getByRole('button', { name: /^Close terminal / })
    .click();
  await expect.poll(() => nativeSessions(page)).toEqual([]);
  await page.keyboard.press('Control+Shift+Backquote');
  await expect(page.getByTestId('terminal-pane')).toHaveCount(1);
  const next = (await nativeSessions(page))[0]!;
  const replacement = page.locator(`[data-terminal-id="${next.id}"]`);
  await replacement.locator('textarea').focus();
  await page.keyboard.press('Control+Alt+KeyR');
  const picker = page.getByRole('dialog', { name: 'Run recent command', exact: true });
  const filter = picker.getByRole('combobox');
  const gappedQuery = marker.replace('_SHELL', '');
  await filter.fill(gappedQuery);
  await expect(picker.getByRole('option')).toHaveCount(0);
  await picker.getByRole('button', { name: 'Fuzzy search', exact: true }).click();
  await expect(filter).toHaveValue(gappedQuery);
  await expect(picker.getByRole('option')).toHaveCount(1);
  await expect(picker.getByRole('option')).toContainText('Previous session');
  await picker.getByRole('button', { name: 'Pin command', exact: true }).click();
  await filter.fill('');
  await expect(picker.getByRole('option').first()).toContainText(marker);
  await filter.press('Escape');
  await page.reload();
  await replacement.locator('textarea').focus();
  await page.keyboard.press('Control+Alt+KeyR');
  await expect(picker.getByRole('option').first()).toContainText(marker);
  await expect(picker.getByRole('option').first()).toContainText('Pinned');
  await filter.press('Enter');
  await expect
    .poll(async () => (await nativeSessions(page))[0]?.commands.at(-1)?.command)
    .toBe(text);
  await expect
    .poll(async () => (await nativeSessions(page))[0]?.commands.at(-1)?.finishedAt)
    .toBeTruthy();
  await page.reload();
  await replacement.locator('textarea').focus();
  await page.keyboard.press('Control+Alt+KeyR');
  await picker.getByRole('button', { name: 'Unpin command', exact: true }).click();
  await picker.getByRole('button', { name: 'Directories', exact: true }).click();
  const directories = page.getByRole('dialog', { name: 'Go to recent directory', exact: true });
  await directories.getByRole('combobox').fill(directory);
  await expect(directories.getByRole('option')).toHaveCount(1);
  await directories.getByRole('combobox').press('Enter');
  await expect.poll(async () => (await nativeSessions(page))[0]?.cwd).toBe(directory);
  expect((await nativeSessions(page))[0]?.pid).toBe(next.pid);
});

test('individual command output remains exact and navigable after renderer reconnect', async ({
  page,
  electronApp,
}) => {
  await openDockTerminal(page);
  const original = (await nativeSessions(page))[0]!;
  const pane = page.locator(`[data-terminal-id="${original.id}"]`);
  const marker = 'COMMAND_OUTPUT_' + Date.now();
  const long = 'x'.repeat(240) + 'WRAPPED_END';
  const expected = `${marker}\n${long}\nLAST_ONE\n`;
  const text = `printf '%s\\n' '${marker}' '${long}' 'LAST_ONE'`;
  await command(page, pane, text);
  await expect
    .poll(async () => (await nativeSessions(page))[0]?.commands.at(-1)?.command)
    .toBe(text);
  await expect
    .poll(async () => (await nativeSessions(page))[0]?.commands.at(-1)?.range?.endLine)
    .toBeDefined();
  await command(page, pane, "printf 'ADJACENT_OUTPUT\\n'");
  await expect
    .poll(async () => (await nativeSessions(page))[0]?.commands.at(-1)?.command)
    .toBe("printf 'ADJACENT_OUTPUT\\n'");
  await expect
    .poll(async () => (await nativeSessions(page))[0]?.commands.at(-1)?.finishedAt)
    .toBeTruthy();
  await page.reload();
  await pane.locator('textarea').focus();
  await page.keyboard.press('Control+Alt+KeyR');
  const picker = page.getByRole('dialog', { name: 'Run recent command', exact: true });
  await picker.getByRole('combobox').fill(marker);
  await expect(picker.getByRole('option')).toHaveCount(1);
  await picker.getByRole('button', { name: 'View command output', exact: true }).click();
  const output = page.getByRole('dialog', { name: 'Terminal output', exact: true });
  await expect(
    output.getByRole('textbox', { name: 'Accessible terminal output', exact: true })
  ).toHaveValue(expected);
  const clipboard = await electronApp.evaluate(({ clipboard }) => clipboard.readText());
  try {
    await output.getByRole('button', { name: 'Copy output', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await electronApp.evaluate(({ clipboard }) => clipboard.readText())) === expected
      )
      .toBe(true);
  } finally {
    await page.evaluate((text) => window.electronAPI.clipboard.writeText(text), clipboard);
  }
  await output.getByRole('button', { name: 'Close terminal output', exact: true }).click();
  await expect(pane.locator('textarea')).toBeFocused();
  await page.keyboard.press('Control+Alt+KeyR');
  await picker.getByRole('combobox').fill(marker);
  await picker.getByRole('button', { name: 'Go to command', exact: true }).click();
  await expect(pane.locator('textarea')).toBeFocused();
  await expect.poll(() => terminalText(pane)).toContain(marker);
  expect((await nativeSessions(page))[0]?.pid).toBe(original.pid);
});

test('native restart retains saved output without automatically starting disabled shells', async ({
  page,
  workspace,
  electronApp,
  relaunchElectron,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const protectedStorage = await electronApp.evaluate(({ safeStorage }) => ({
    available: safeStorage.isEncryptionAvailable(),
    backend:
      process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : process.platform,
  }));
  console.info('[terminal-protected-storage]', protectedStorage);
  expect(protectedStorage.available).toBe(true);
  if (process.platform === 'linux') expect(protectedStorage.backend).toBe('gnome_libsecret');
  await useFixtureBash(page, workspace.dir);
  await openDockTerminal(page);
  const original = (await nativeSessions(page))[0]!;
  const pane = page.locator(`[data-terminal-id="${original.id}"]`);
  await command(page, pane, "printf 'REVIVAL_%s\\n' 'PAUSED'");
  await expect.poll(() => logicalTerminalText(pane)).toContain('REVIVAL_PAUSED');
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await setRuntimePolicySwitch(page, 'Start shells for restored sessions', false);
  await expect
    .poll(() =>
      page.evaluate(async () => (await window.electronAPI.terminal!.runtimePolicy()).reviveSessions)
    )
    .toBe(false);
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'));
  const checkpoint = join(userData, 'terminal-sessions.v1.json');
  await expect
    .poll(() => {
      if (!existsSync(checkpoint)) return false;
      const raw = readFileSync(checkpoint, 'utf8');
      return typeof JSON.parse(raw).payload === 'string' && !raw.includes('REVIVAL_PAUSED');
    })
    .toBe(true);
  const next = await relaunchElectron(workspace.dir);
  next.on('pageerror', (error) => errors.push(error.message));
  await expect.poll(async () => (await nativeSessions(next))[0]?.status).toBe('exited');
  const stopped = (await nativeSessions(next))[0]!;
  expect(stopped.id).toBe(original.id);
  expect(stopped.pid).toBe(0);
  expect(stopped.revivalError).toBeUndefined();
  expect(alive(original.pid)).toBe(false);
  const restoredPane = next.locator(`[data-terminal-id="${stopped.id}"]`);
  await expect.poll(() => logicalTerminalText(restoredPane)).toContain('REVIVAL_PAUSED');
  await (await terminalControl(next, 'button', 'Relaunch terminal')).click();
  await expect.poll(async () => (await nativeSessions(next))[0]?.status).toBe('running');
  const resumed = (await nativeSessions(next))[0]!;
  expect(resumed.pid).toBeGreaterThan(0);
  expect(alive(resumed.pid)).toBe(true);
  await command(
    next,
    next.locator(`[data-terminal-id="${resumed.id}"]`),
    "printf 'EXPLICIT_%s\\n' 'RELAUNCH'"
  );
  await expect
    .poll(() => logicalTerminalText(next.locator(`[data-terminal-id="${resumed.id}"]`)))
    .toContain('EXPLICIT_RELAUNCH');
  await (await terminalControl(next, 'button', 'Terminal settings')).click();
  await setRuntimePolicySwitch(next, 'Save terminal sessions', false);
  await expect
    .poll(() =>
      next.evaluate(
        async () => (await window.electronAPI.terminal!.runtimePolicy()).persistSessions
      )
    )
    .toBe(false);
  expect(existsSync(checkpoint)).toBe(false);
  const last = await relaunchElectron(workspace.dir);
  last.on('pageerror', (error) => errors.push(error.message));
  expect(await nativeSessions(last)).toEqual([]);
  expect(alive(resumed.pid)).toBe(false);
  await expect(last.getByTestId('terminal-pane')).toHaveCount(0);
  expect(existsSync(checkpoint)).toBe(false);
  expect(errors).toEqual([]);
});

test('native session policies control environment, emulation, history and startup visibility', async ({
  page,
  workspace,
  electronApp,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await electronApp.evaluate(() => {
    process.env.E2E3347_POLICY_PRIVATE = 'excluded-fixture-value';
  });
  await useFixtureBash(page, workspace.dir);
  await openDockTerminal(page);
  const first = (await nativeSessions(page))[0]!;
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  const startupPolicyLabel = workspaceTerminalTabs
    ? 'Terminal tab at startup'
    : 'Terminal panel at startup';
  const policyControl = page.getByRole('combobox', { name: startupPolicyLabel, exact: true });
  const policy = () => page.evaluate(() => window.electronAPI.terminal!.runtimePolicy());
  await setRuntimePolicySwitch(page, 'Inherit the application environment', false);
  await expect.poll(async () => (await policy()).inheritEnvironment).toBe(false);
  await expect(policyControl).toBeEnabled();
  await chooseTerminalSetting(page, 'Locale for new shells', 'Use UTF-8');
  await expect.poll(async () => (await policy()).locale).toBe('utf8');
  await expect(policyControl).toBeEnabled();
  await chooseTerminalSetting(page, 'Unicode widths', 'Unicode 6');
  await expect.poll(async () => (await policy()).unicodeVersion).toBe('6');
  await expect(policyControl).toBeEnabled();
  await page.getByRole('spinbutton', { name: 'Tab spacing', exact: true }).fill('4');
  await expect.poll(async () => (await policy()).tabStopWidth).toBe(4);
  await expect(policyControl).toBeEnabled();
  await page
    .getByRole('spinbutton', { name: 'Recent history entries per shell', exact: true })
    .fill('2');
  await expect.poll(async () => (await policy()).historyLimit).toBe(2);
  await expect(policyControl).toBeEnabled();
  await chooseTerminalSetting(
    page,
    startupPolicyLabel,
    workspaceTerminalTabs ? 'Keep in background' : 'Hidden'
  );
  await expect.poll(async () => (await policy()).startupVisibility).toBe('hidden');
  await expect(policyControl).toBeEnabled();
  await setRuntimePolicySwitch(page, 'Save terminal sessions', false);
  await expect.poll(async () => (await policy()).persistSessions).toBe(false);
  await expect(policyControl).toBeEnabled();
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await (await terminalControl(page, 'button', newShellLabel)).click();
  await expect.poll(async () => (await nativeSessions(page)).length).toBe(2);
  const created = (await nativeSessions(page)).find((session) => session.id !== first.id)!;
  expect(created.emulation).toEqual({ unicodeVersion: '6', tabStopWidth: 4 });
  expect(
    (await nativeSessions(page)).find((session) => session.id === first.id)?.emulation
  ).toEqual({ unicodeVersion: '11', tabStopWidth: 8 });
  const pane = page
    .getByTestId('terminal-pane')
    .filter({ has: page.locator(`textarea`) })
    .last();
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  await command(
    page,
    pane,
    `printf 'POLICY_ENV:%s|%s|%s\\n' "\${E2E3347_POLICY_PRIVATE-unset}" "$LANG" "$HOME"`
  );
  await expect
    .poll(() => logicalTerminalText(pane))
    .toContain(
      `POLICY_ENV:unset|${process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8'}|${workspace.dir}`
    );
  const script = join(workspace.dir, 'terminal-policy.py');
  writeFileSync(
    script,
    String.raw`import os, select, sys, termios, tty
fd = sys.stdin.fileno()
original = termios.tcgetattr(fd)
reply = b''
try:
    tty.setraw(fd)
    os.write(sys.stdout.fileno(), '\x1b[2J\x1b[H🙂\tZ\x1b[6n'.encode('utf-8'))
    while not reply.endswith(b'R') and len(reply) < 128:
        readable, _, _ = select.select([fd], [], [], 5)
        if not readable: break
        reply += os.read(fd, 128)
finally:
    termios.tcsetattr(fd, termios.TCSADRAIN, original)
print('\r\nPOLICY_CURSOR:' + reply.hex(), flush=True)
`
  );
  await command(page, pane, 'python3 ' + quote(script));
  await expect.poll(() => logicalTerminalText(pane)).toContain('POLICY_CURSOR:1b5b313b3652');
  await expect.poll(() => logicalTerminalText(pane)).toContain('🙂   Z');
  for (const marker of ['αONE', '🧬TWO', '🙂THREE']) {
    const text = `printf 'POLICY_HISTORY_%s\\n' '${marker}'`;
    await command(page, pane, text);
    await expect
      .poll(
        async () =>
          (await nativeSessions(page)).find((session) => session.id === created.id)?.commands.at(-1)
            ?.command
      )
      .toBe(text);
    await expect
      .poll(
        async () =>
          (await nativeSessions(page)).find((session) => session.id === created.id)?.shellState
      )
      .toBe('prompt');
  }
  const history = () => page.evaluate((id) => window.electronAPI.terminal!.history(id), created.id);
  expect((await history()).previousCommands.map((entry) => entry.command)).toEqual([
    "printf 'POLICY_HISTORY_%s\\n' '🙂THREE'",
    "printf 'POLICY_HISTORY_%s\\n' '🧬TWO'",
  ]);
  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'));
  expect(existsSync(join(userData, 'terminal-sessions.v1.json'))).toBe(false);
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await page
    .getByRole('spinbutton', { name: 'Recent history entries per shell', exact: true })
    .fill('0');
  await expect.poll(async () => (await policy()).historyLimit).toBe(0);
  expect(await history()).toEqual({ previousCommands: [], directories: [], shellCommands: [] });
  const backgroundEditor = page.getByRole('textbox', {
    name: 'Code editor for terminal-commands.txt',
    exact: true,
  });
  if (workspaceTerminalTabs) {
    await (await terminalControl(page, 'button', 'Terminal settings')).click();
    await revealProjectFiles(page);
    await page.getByRole('treeitem', { name: /terminal-commands/ }).dblclick();
    await expect(backgroundEditor).toBeVisible();
  }
  await page.reload();
  if (workspaceTerminalTabs) {
    await expect(backgroundEditor).toBeVisible();
    await expect(pane).toBeHidden();
    await page.keyboard.press('Control+Backquote');
    await expect.poll(async () => (await nativeSessions(page)).length).toBe(2);
  } else {
    await expect(page.getByTestId('terminal-dock')).toHaveAttribute('data-open', 'false');
    await page.getByTestId('terminal-toggle').click();
    await expect(page.getByTestId('terminal-dock')).toHaveAttribute('data-open', 'true');
  }
  await expect(pane).toBeVisible();
  await expect.poll(() => logicalTerminalText(pane)).toContain('🙂   Z');
  expect((await nativeSessions(page)).find((session) => session.id === created.id)?.pid).toBe(
    created.pid
  );
  expect((await policy()).persistSessions).toBe(false);
  expect((await policy()).historyLimit).toBe(0);
  expect(existsSync(join(userData, 'terminal-sessions.v1.json'))).toBe(false);
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await setRuntimePolicySwitch(page, 'Inherit the application environment', true);
  await expect.poll(async () => (await policy()).inheritEnvironment).toBe(true);
  await expect(policyControl).toBeEnabled();
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await (await terminalControl(page, 'button', 'Relaunch terminal')).click();
  await expect
    .poll(async () => (await nativeSessions(page)).find((session) => session.id !== first.id)?.pid)
    .not.toBe(created.pid);
  const relaunched = (await nativeSessions(page)).find((session) => session.id !== first.id)!;
  const relaunchedPane = page.locator(`[data-terminal-id="${relaunched.id}"]`);
  await command(page, relaunchedPane, `printf 'RELAUNCH_ENV:%s\\n' "$E2E3347_POLICY_PRIVATE"`);
  await expect
    .poll(() => logicalTerminalText(relaunchedPane))
    .toContain('RELAUNCH_ENV:excluded-fixture-value');
  expect(alive(created.pid)).toBe(false);
  expect(errors).toEqual([]);
  await expect(
    page.locator('[data-terminal-view-id] [role="alert"], [data-terminal-surface] [role="alert"]')
  ).toHaveCount(0);
});

test('confirming busy-close preserves another shell exit that arrived while the dialog was open', async ({
  page,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await useFixtureBash(page, workspace.dir);
  await page.evaluate(async () => {
    const terminal = window.electronAPI.terminal!;
    await terminal.configureRuntimePolicy({
      ...(await terminal.runtimePolicy()),
      confirmBusyClose: true,
    });
  });
  await openDockTerminal(page);
  const first = (await nativeSessions(page))[0]!;
  await (await terminalControl(page, 'button', newShellLabel)).click();
  await expect.poll(async () => (await nativeSessions(page)).length).toBe(2);
  const second = (await nativeSessions(page)).find((session) => session.id !== first.id)!;
  const release = join(workspace.dir, 'release-background-shell');
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  const secondPane = page.locator(`[data-terminal-id="${second.id}"]`);
  await command(page, secondPane, `while [ ! -e ${quote(release)} ]; do sleep 0.05; done; exit 7`);
  await expect
    .poll(
      async () =>
        (await nativeSessions(page)).find((session) => session.id === second.id)?.shellState
    )
    .toBe('command');
  await page.locator(`[data-terminal-tab-id="${first.id}"]`).getByRole('tab').click();
  await command(page, page.locator(`[data-terminal-id="${first.id}"]`), 'sleep 60');
  await expect
    .poll(
      async () =>
        (await nativeSessions(page)).find((session) => session.id === first.id)?.shellState
    )
    .toBe('command');
  await (await terminalControl(page, 'button', 'End terminal session')).click();
  const confirmation = page.getByRole('alertdialog', { name: 'Close busy terminal?', exact: true });
  await expect(confirmation).toBeVisible();
  writeFileSync(release, 'finish');
  await expect
    .poll(
      async () => (await nativeSessions(page)).find((session) => session.id === second.id)?.exitCode
    )
    .toBe(7);
  const tab = page.locator(`[data-terminal-tab-id="${second.id}"]`);
  const expectExited = () =>
    workspaceTerminalTabs
      ? expect(tab.getByRole('tab')).toContainText('(7)')
      : expect(tab.locator('[data-ui-navigation-status]')).toHaveText('Exited');
  await expectExited();
  await confirmation.getByRole('button', { name: 'Close terminal', exact: true }).click();
  await expect
    .poll(async () => (await nativeSessions(page)).map((session) => session.id))
    .toEqual([second.id]);
  await expectExited();
  await expect(tab.getByRole('tab')).toContainText('(7)');
  expect(alive(first.pid)).toBe(false);
  expect(errors).toEqual([]);
});

test('optional busy-close confirmation preserves a cancelled shell and nonzero exits notify once', async ({
  page,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await useFixtureBash(page, workspace.dir);
  await openDockTerminal(page);
  const pane = page.getByTestId('terminal-pane').first();
  const original = (await nativeSessions(page))[0]!;
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await setRuntimePolicySwitch(page, 'Confirm before closing a busy terminal', true);
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await window.electronAPI.terminal!.runtimePolicy()).confirmBusyClose
      )
    )
    .toBe(true);
  await setRuntimePolicySwitch(page, 'Notify when a shell exits with an error', true);
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await window.electronAPI.terminal!.runtimePolicy()).notifyNonzeroExit
      )
    )
    .toBe(true);
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await command(page, pane, 'sleep 60');
  await expect.poll(async () => (await nativeSessions(page))[0]?.shellState).toBe('command');
  await (await terminalControl(page, 'button', 'End terminal session')).click();
  const confirmation = page.getByRole('alertdialog', { name: 'Close busy terminal?', exact: true });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await nativeSessions(page))[0]?.pid).toBe(original.pid);
  expect(alive(original.pid)).toBe(true);
  await pane.locator('textarea').focus();
  await page.keyboard.press('Control+c');
  await expect.poll(async () => (await nativeSessions(page))[0]?.shellState).toBe('prompt');
  await command(page, pane, 'exit 7');
  await expect.poll(async () => (await nativeSessions(page))[0]?.exitCode).toBe(7);
  const notice = page
    .getByTestId('toast-stack-item')
    .filter({ hasText: 'shell exited with code 7.' });
  await expect(notice).toHaveCount(1);
  await notice.getByRole('button', { name: 'Dismiss notification', exact: true }).click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect.poll(async () => (await nativeSessions(page))[0]?.status).toBe('exited');
  await expect(notice).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('graphics and joined symbols preserve literal output, clipboard, fallback and the shell', async ({
  page,
  electronApp,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let restoreNativeClipboard: Awaited<ReturnType<typeof preserveTerminalClipboard>> | null = null;
  const originalClipboard =
    process.platform !== 'darwin'
      ? await electronApp.evaluate(captureNativeClipboardFormats)
      : null;
  try {
    await openDockTerminal(page);
    const pane = page.getByTestId('terminal-pane').first();
    const screen = pane.locator('.dnaforge-terminal-emulator > .xterm');
    await expect(screen).toHaveAttribute('data-terminal-renderer', /^(webgl|dom)$/);
    const initial = (await nativeSessions(page))[0]!;
    const literal = 'RENDER_LITERAL: != == === => -> <= >=';
    await command(page, pane, `printf '\\033[3J\\033[2J\\033[H'; printf '%s\\n' '${literal}'`);
    await expect.poll(() => logicalTerminalText(pane)).toContain(literal);
    await (await terminalControl(page, 'button', 'Terminal settings')).click();
    await page.getByRole('switch', { name: 'Join programming symbols', exact: true }).check();
    await expect(screen).toHaveAttribute('data-terminal-ligatures', 'true');
    await page.getByRole('combobox', { name: 'Graphics acceleration', exact: true }).click();
    await page.getByRole('option', { name: 'Off', exact: true }).click();
    await expect(screen).toHaveAttribute('data-terminal-renderer', 'dom');
    await page.getByRole('combobox', { name: 'Graphics acceleration', exact: true }).click();
    await page.getByRole('option', { name: 'Automatic', exact: true }).click();
    await (await terminalControl(page, 'button', 'Terminal settings')).click();
    await expect.poll(() => logicalTerminalText(pane)).toContain(literal);
    await pane.locator('.dnaforge-terminal-emulator .xterm-screen').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Select all terminal text', exact: true }).click();
    const selected = await pane.evaluate((element) => {
      const read = (element as HTMLElement & { __terminalReadSelection?: () => string })
        .__terminalReadSelection;
      if (!read) throw new Error('The terminal selection probe is unavailable.');
      return read();
    });
    expect(selected).toContain(literal);
    if (process.platform === 'darwin')
      restoreNativeClipboard = await preserveTerminalClipboard({ ownedTexts: [selected] });
    await pane.locator('.dnaforge-terminal-emulator .xterm-screen').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Copy terminal selection', exact: true }).click();
    await expect
      .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(selected);
    if (restoreNativeClipboard) await restoreNativeClipboard.claimSyntheticText(selected);
    if ((await screen.getAttribute('data-terminal-renderer')) === 'webgl') {
      const contextLoss = await screen.evaluate((element) => {
        for (const canvas of element.querySelectorAll('canvas')) {
          const gl = canvas.getContext('webgl2');
          if (!gl) continue;
          const extension = gl.getExtension('WEBGL_lose_context');
          if (!extension) return false;
          extension.loseContext();
          return true;
        }
        return false;
      });
      expect(contextLoss).toBe(true);
      await expect(screen).toHaveAttribute('data-terminal-renderer', 'dom');
      await expect.poll(() => logicalTerminalText(pane)).toContain(literal);
    }
    await command(page, pane, "printf 'FALLBACK_%s\\n' 'ALIVE'");
    await expect.poll(() => logicalTerminalText(pane)).toContain('FALLBACK_ALIVE');
    await page.reload();
    await expect(page.getByTestId('terminal-pane').first()).toBeVisible();
    await expect(screen).toHaveAttribute('data-terminal-ligatures', 'true');
    await expect.poll(() => logicalTerminalText(pane)).toContain(literal);
    expect((await nativeSessions(page))[0]!.pid).toBe(initial.pid);
    expect(errors.filter((message) => /terminal|xterm|webgl|ligature/i.test(message))).toEqual([]);
  } finally {
    if (restoreNativeClipboard) await restoreNativeClipboard();
    else if (
      originalClipboard &&
      (await electronApp.evaluate(async ({ clipboard }) =>
        (await clipboard.readText()).includes('RENDER_LITERAL:')
      ))
    )
      await electronApp.evaluate(restoreNativeClipboardFormats, originalClipboard);
  }
});

test('repeated app theme changes repaint active and returning terminal tabs without losing drafts', async ({
  page,
  workspace,
  electronApp,
}, testInfo) => {
  test.setTimeout(120000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const nativeWindow = await electronApp.browserWindow(page);
  await useFixtureBash(page, workspace.dir);
  await openDockTerminal(page);
  const initial = await nativeSessions(page);
  const tabs: Array<{ id: string; tab: string; pid: number }> = [];
  for (let index = 0; index < 2; index++) {
    await newWorkspaceTerminalTab(page).click();
    await expect
      .poll(async () => (await nativeSessions(page)).length)
      .toBe(initial.length + index + 1);
    const session = (await nativeSessions(page)).find(
      (item) =>
        !initial.some((old) => old.id === item.id) && !tabs.some((old) => old.id === item.id)
    )!;
    await expect(
      page.locator(`[data-testid="terminal-pane"][data-terminal-id="${session.id}"]`)
    ).toBeVisible();
    const tab = await page
      .locator('[role="tab"][data-testid^="tab-"][aria-selected="true"]')
      .getAttribute('data-testid');
    tabs.push({ id: session.id, tab: tab!, pid: session.pid! });
  }
  const target = tabs[0]!;
  const other = tabs[1]!;
  const pane = page.locator(`[data-testid="terminal-pane"][data-terminal-id="${target.id}"]`);
  const showTarget = async () => {
    await page.getByTestId(target.tab).click();
    await expect(pane).toBeVisible();
  };
  await showTarget();
  await command(page, pane, "printf '\\033[3J\\033[2J\\033[H'; printf 'THEME_%s\\n' ALIVE");
  const draft = 'UNSENT_THEME_DRAFT_123';
  await pane.getByRole('textbox', { name: 'Terminal input' }).focus();
  await page.keyboard.type(draft);
  const sharp = (await import('sharp')).default;
  const samples: Array<{ renderer: string; scenario: string; expected: string; actual: number[] }> =
    [];
  for (const graphics of ['Off', 'Automatic']) {
    await (await terminalControl(page, 'button', 'Terminal settings')).click();
    await chooseTerminalSetting(page, 'Graphics acceleration', graphics);
    await page.getByRole('button', { name: /^Explorer/ }).click();
    for (const scenario of [
      'active-draft',
      'hidden-tab',
      'settings-return',
      'rapid-switches',
      'capture-cleanup',
    ]) {
      for (let iteration = 0; iteration < 4; iteration++) {
        if (scenario === 'capture-cleanup') {
          const metrics = await page.context().newCDPSession(page);
          try {
            await metrics.send('Emulation.setDeviceMetricsOverride', {
              width: iteration % 2 ? 1280 : 620,
              height: 700,
              deviceScaleFactor: 2,
              mobile: false,
            });
            await page.screenshot();
          } finally {
            await metrics.detach();
            await restoreNativeViewport(page);
          }
          const expectedArea = await nativeWindow.evaluate((window) => {
            const { width, height } = window.getContentBounds();
            return { width, height };
          });
          await expect
            .poll(() => page.evaluate(() => ({ width: innerWidth, height: innerHeight })))
            .toEqual(expectedArea);
          expect(
            await page.locator('#root').evaluate((root) => {
              const { width, height } = root.getBoundingClientRect();
              return { width, height };
            })
          ).toEqual(expectedArea);
        }
        if (scenario === 'hidden-tab') await page.getByTestId(other.tab).click();
        if (scenario === 'settings-return')
          await (await terminalControl(page, 'button', 'Terminal settings')).click();
        const toggle = page.getByRole('button', { name: /^Switch to (light|dark) mode$/ });
        if (scenario === 'rapid-switches') await toggle.dblclick({ delay: 30 });
        else await toggle.click();
        if (scenario === 'settings-return')
          await page.getByRole('button', { name: /^Explorer/ }).click();
        await showTarget();
        await expect.poll(() => logicalTerminalText(pane)).toContain(draft);
        await expect.poll(() => logicalTerminalText(pane)).toContain('THEME_ALIVE');
        const expected = await page.evaluate(() => {
          const context = document.createElement('canvas').getContext('2d')!;
          context.fillStyle = `hsl(${getComputedStyle(document.documentElement).getPropertyValue('--color-bg')})`;
          return context.fillStyle;
        });
        const screen = pane.locator('.dnaforge-terminal-emulator .xterm-screen');
        const image = await screen.screenshot();
        const { data, info } = await sharp(image)
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        const offset = ((info.height - 5) * info.width + info.width - 5) * 4;
        const actual = [...data.subarray(offset, offset + 4)];
        samples.push({ renderer: graphics, scenario, expected, actual });
        const wanted = [1, 3, 5].map((start) =>
          Number.parseInt(expected.slice(start, start + 2), 16)
        );
        expect(actual[3]).toBe(255);
        for (const [index, value] of wanted.entries())
          expect(Math.abs(actual[index]! - value)).toBeLessThanOrEqual(1);
        expect((await nativeSessions(page)).find((session) => session.id === target.id)?.pid).toBe(
          target.pid
        );
      }
    }
  }
  await testInfo.attach('terminal-theme-journeys', {
    body: JSON.stringify(samples, null, 2),
    contentType: 'application/json',
  });
  await pane.getByRole('textbox', { name: 'Terminal input' }).focus();
  await page.keyboard.press('Control+u');
  await expect.poll(() => logicalTerminalText(pane)).not.toContain(draft);
  const colorClient = join(process.cwd(), 'e2e/electron/fixtures/terminal-color-scheme.py');
  await command(page, pane, `python3 '${colorClient.replaceAll("'", "'\\''")}'`);
  const latestReport = async () => {
    const matches = [
      ...(await logicalTerminalText(pane)).matchAll(/COLOR_SCHEME_(\d+)_(DARK|LIGHT)/g),
    ];
    const latest = matches.at(-1);
    return latest ? { count: Number(latest[1]), scheme: latest[2] } : undefined;
  };
  await expect.poll(latestReport).toBeDefined();
  await expect
    .poll(
      async () =>
        (await nativeSessions(page)).find((session) => session.id === target.id)?.colorSchemeReports
    )
    .toBe(true);
  for (const scenario of ['active-client', 'hidden-client', 'settings-client', 'rapid-client']) {
    for (let iteration = 0; iteration < 2; iteration++) {
      const before = (await latestReport())!;
      if (scenario === 'hidden-client') await page.getByTestId(other.tab).click();
      if (scenario === 'settings-client')
        await (await terminalControl(page, 'button', 'Terminal settings')).click();
      const toggle = page.getByRole('button', { name: /^Switch to (light|dark) mode$/ });
      if (scenario === 'rapid-client') await toggle.dblclick({ delay: 30 });
      await toggle.click();
      const wanted = await page.evaluate(() =>
        document.documentElement.classList.contains('dark') ? 'DARK' : 'LIGHT'
      );
      if (scenario === 'settings-client')
        await page.getByRole('button', { name: /^Explorer/ }).click();
      await showTarget();
      await expect
        .poll(async () => {
          const report = await latestReport();
          return Boolean(report && report.count > before.count && report.scheme === wanted);
        })
        .toBe(true);
      expect((await nativeSessions(page)).find((session) => session.id === target.id)?.pid).toBe(
        target.pid
      );
    }
  }
  await pane.getByRole('textbox', { name: 'Terminal input' }).focus();
  await page.keyboard.press('Control+c');
  await expect
    .poll(
      async () =>
        (await nativeSessions(page)).find((session) => session.id === target.id)?.shellState
    )
    .toBe('prompt');
  expect(
    (await nativeSessions(page)).find((session) => session.id === target.id)?.colorSchemeReports
  ).toBe(false);
  expect(errors.filter((message) => /terminal|xterm|react|settings/i.test(message))).toEqual([]);
  await expect(page.locator('[data-terminal-id] [role="alert"]')).toHaveCount(0);
});

test('returning terminal tabs preserve CLI colors after another tab changes the drag cursor', async ({
  page,
  workspace,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await useFixtureBash(page, workspace.dir);
  await openDockTerminal(page);
  await useDomRenderer(page);
  const initialSessions = await nativeSessions(page);
  await newWorkspaceTerminalTab(page).click();
  await expect
    .poll(async () => (await nativeSessions(page)).length)
    .toBe(initialSessions.length + 1);
  const original = (await nativeSessions(page)).find(
    (session) => !initialSessions.some((previous) => previous.id === session.id)
  )!;
  const id = original.id;
  const pane = page.locator(`[data-testid="terminal-pane"][data-terminal-id="${id}"]`);
  await expect(pane).toBeVisible();
  const targetTab = await page
    .locator('[role="tab"][data-testid^="tab-"][aria-selected="true"]')
    .getAttribute('data-testid');
  await command(
    page,
    pane,
    "printf '\\033[3J\\033[H\\033[2J\\033[38;2;12;34;56m\\033[48;2;230;210;190mTRUE_COLOR\\033[0m\\r\\n\\033[31mINDEXED_RED\\033[0m\\r\\n'"
  );
  const target = page.locator(`[data-testid="terminal-pane"][data-terminal-id="${id}"]`);
  const rows = target.locator('.dnaforge-terminal-emulator .xterm-rows > div');
  const rgb = rows.first().locator('span').filter({ hasText: 'T' }).first();
  const indexed = rows.nth(1).locator('span').filter({ hasText: 'I' }).first();
  await expect(rgb).toHaveCSS('background-color', 'rgb(230, 210, 190)');
  await expect(rgb).toHaveCSS('color', 'rgb(12, 34, 56)');
  const indexedColor = await indexed.evaluate((element) => getComputedStyle(element).color);
  const terminal = target.locator('.dnaforge-terminal-emulator > .xterm');
  const background = await terminal.evaluate(
    (element) => getComputedStyle(element).backgroundColor
  );
  await target.getByRole('textbox', { name: 'Terminal input' }).focus();
  const draft = 'UNSENT_COLOR_RETURN_DRAFT';
  await page.keyboard.type(draft);
  await expect.poll(() => logicalTerminalText(target)).toContain(draft);
  await testInfo.attach('cli-colors-before-tab-switch', {
    body: await target.screenshot(),
    contentType: 'image/png',
  });
  const beforeOther = await nativeSessions(page);
  await newWorkspaceTerminalTab(page).click();
  await expect.poll(async () => (await nativeSessions(page)).length).toBe(beforeOther.length + 1);
  const otherSession = (await nativeSessions(page)).find(
    (session) => !beforeOther.some((previous) => previous.id === session.id)
  )!;
  await expect(
    page.locator(`[data-testid="terminal-pane"][data-terminal-id="${otherSession.id}"]`)
  ).toBeVisible();
  const other = page.locator('[role="tab"][data-testid^="tab-"][aria-selected="true"]');
  const otherId = await other.getAttribute('data-testid');
  for (let iteration = 0; iteration < 2; iteration++) {
    await page.getByTestId(otherId!).click();
    await expect(target).not.toBeVisible();
    const bounds = await page.getByTestId(otherId!).boundingBox();
    expect(bounds).not.toBeNull();
    const x = bounds!.x + bounds!.width / 2;
    const y = bounds!.y + bounds!.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    try {
      await page.mouse.move(x + 12, y, { steps: 3 });
      await expect(page.locator('body')).toHaveCSS('cursor', 'grabbing');
      await page.mouse.move(x, y);
    } finally {
      await page.mouse.up();
    }
    await expect(page.locator('body')).not.toHaveCSS('cursor', 'grabbing');
    await page.getByTestId(targetTab!).click();
    await expect(target).toBeVisible();
    await expect(terminal).toHaveCSS('background-color', background);
    await expect(indexed).toHaveCSS('color', indexedColor);
    await expect(rgb).toHaveCSS('color', 'rgb(12, 34, 56)');
    await expect(rgb).toHaveCSS('background-color', 'rgb(230, 210, 190)');
    await expect.poll(() => logicalTerminalText(target)).toContain(draft);
    expect((await nativeSessions(page)).find((session) => session.id === id)?.pid).toBe(
      original.pid
    );
  }
  await testInfo.attach('cli-colors-after-tab-return', {
    body: await target.screenshot(),
    contentType: 'image/png',
  });
  expect(errors).toEqual([]);
  await expect(target.getByRole('alert')).toHaveCount(0);
});

test('display controls change real terminal typography and preserve the native shell', async ({
  page,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await useFixtureBash(page, workspace.dir);
  await openDockTerminal(page);
  await useDomRenderer(page);
  const pane = page.getByTestId('terminal-pane').first();
  await expect.poll(async () => (await nativeSessions(page))[0]?.shellState).toBe('prompt');
  const original = (await nativeSessions(page))[0]!;
  await command(
    page,
    pane,
    "printf 'TYPOGRAPHY_%s\\n\\033[1mTYPOGRAPHY_%s\\033[0m\\n\\033[38;2;70;70;70mCONTRAST_%s\\033[0m\\n' NORMAL BOLD LOW"
  );
  await expect.poll(() => logicalTerminalText(pane)).toContain('TYPOGRAPHY_BOLD');
  const normal = pane.locator('.xterm-rows span').filter({ hasText: 'TYPOGRAPHY_NORMAL' }).last();
  const bold = pane
    .locator('.xterm-rows .xterm-bold')
    .filter({ hasText: 'TYPOGRAPHY_BOLD' })
    .last();
  const contrast = pane.locator('.xterm-rows span').filter({ hasText: 'CONTRAST_LOW' }).last();
  const previousColor = await contrast.evaluate((element) => getComputedStyle(element).color);
  await (await terminalControl(page, 'button', 'Terminal settings')).click();

  await chooseTerminalSetting(page, 'Color theme', 'Catppuccin Mocha · Dark');
  await chooseTerminalSetting(page, 'Normal text weight', '500');
  await chooseTerminalSetting(page, 'Bold text weight', '800');
  await chooseTerminalSetting(page, 'Inactive cursor', 'Bar');
  await page.getByRole('spinbutton', { name: 'Bar cursor width', exact: true }).fill('3');
  await page.getByRole('spinbutton', { name: 'Minimum text contrast', exact: true }).fill('7');
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await expect
    .poll(() => normal.evaluate((element) => getComputedStyle(element).fontWeight))
    .toBe('500');
  await expect
    .poll(() => bold.evaluate((element) => getComputedStyle(element).fontWeight))
    .toBe('800');
  await expect
    .poll(() => contrast.evaluate((element) => getComputedStyle(element).color))
    .not.toBe(previousColor);
  expect((await nativeSessions(page))[0]?.pid).toBe(original.pid);
  await page.reload();
  await expect.poll(() => logicalTerminalText(pane)).toContain('TYPOGRAPHY_BOLD');
  await (await terminalControl(page, 'button', 'Terminal settings')).click();
  await expect(page.getByRole('combobox', { name: 'Normal text weight', exact: true })).toHaveText(
    '500'
  );
  await expect(page.getByRole('combobox', { name: 'Bold text weight', exact: true })).toHaveText(
    '800'
  );
  await expect(page.getByRole('combobox', { name: 'Inactive cursor', exact: true })).toHaveText(
    'Bar'
  );
  await expect(page.getByRole('spinbutton', { name: 'Bar cursor width', exact: true })).toHaveValue(
    '3'
  );
  await expect(
    page.getByRole('spinbutton', { name: 'Minimum text contrast', exact: true })
  ).toHaveValue('7');
  expect((await nativeSessions(page))[0]?.pid).toBe(original.pid);
  expect(errors).toEqual([]);
  await expect(
    page.locator('[data-terminal-view-id] [role="alert"], [data-terminal-surface] [role="alert"]')
  ).toHaveCount(0);
});
