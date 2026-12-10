import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ELECTRON_APPLICATION_ROOT } from './electron-application-paths';

function usesWorkspaceTerminalTabs() {
  const owner = readFileSync(
    join(ELECTRON_APPLICATION_ROOT, 'apps/desktop/src/features/terminal/TerminalDock.tsx'),
    'utf8'
  );
  const layoutVersion = owner.match(
    /\blocalStorage\.setItem\(\s*storageKey,\s*JSON\.stringify\(\{\s*version:\s*(\d+)\b/
  )?.[1];
  if (layoutVersion === '3') return true;
  if (layoutVersion === '2' || layoutVersion === '1') return false;
  throw new Error(`Unknown public terminal layout version: ${layoutVersion ?? 'missing'}`);
}
export const workspaceTerminalTabs = usesWorkspaceTerminalTabs();

export function terminalLauncher(page: Page) {
  return page.getByTestId(workspaceTerminalTabs ? 'new-terminal-tab' : 'terminal-toggle');
}

export function newWorkspaceTerminalTab(page: Page) {
  return workspaceTerminalTabs
    ? terminalLauncher(page)
    : page.getByRole('button', { name: 'New terminal app tab', exact: true });
}

export const newShellLabel = workspaceTerminalTabs ? 'New Shell' : 'New terminal';
