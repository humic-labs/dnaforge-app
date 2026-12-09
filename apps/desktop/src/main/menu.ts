import type { GenericEventWithoutArguments } from '../shared/generic-renderer-events';
import { sendRendererIpc } from '../shared/ipc-contract';
import { Menu, BrowserWindow, app, shell } from 'electron';
import { is } from '@electron-toolkit/utils';

import { PRODUCTION_WWW_ORIGIN } from './auth/web-api-origin';
import { readCurrentDirtyState } from './dirty-state-cache';
import { showUnsavedWorkDialog } from './quit-consent';
import { showDesktopCliHelp } from './desktop-cli-help';
import { showScientificStorageRecovery } from './scientific-recovery-ui';
import { isSafeExternalProtocol } from './security';
import { electronAccelerator } from '../keyboard/shortcutRegistry';
import { APP_BUILD } from '../lib/app-build';
import { nativeAboutBuildOptions } from '../shared/app-build-identity';

export const PUBLIC_PRODUCT_DOCS_URL = `${PRODUCTION_WWW_ORIGIN}/docs`;

function openPublicProductDocs(): void {
  if (!isSafeExternalProtocol(PUBLIC_PRODUCT_DOCS_URL)) return;
  void shell.openExternal(PUBLIC_PRODUCT_DOCS_URL);
}

async function reloadGuarded(mainWindow: BrowserWindow, ignoreCache: boolean): Promise<void> {
  let dirty: { hasDirtyWork: boolean; details: string };
  try {
    dirty = await readCurrentDirtyState();
  } catch {
    dirty = { hasDirtyWork: true, details: 'open documents' };
  }
  if (dirty.hasDirtyWork) {
    const decision = await showUnsavedWorkDialog(mainWindow, {
      staged: false,
      details: dirty.details || 'this project',
      action: 'reload',
    });
    if (decision !== 'proceed') return;
  }
  if (ignoreCache) {
    mainWindow.webContents.reloadIgnoringCache();
  } else {
    mainWindow.webContents.reload();
  }
}

export function buildMenu(mainWindow: BrowserWindow): Menu {
  app.setAboutPanelOptions(nativeAboutBuildOptions(APP_BUILD));
  const isMac = process.platform === 'darwin';
  const isWindows = process.platform === 'win32';
  const commandLineItem: Electron.MenuItemConstructorOptions = {
    id: 'dnaforge-command-line',
    label: 'Command Line…',
    enabled: app.isPackaged,
    click: () => void showDesktopCliHelp(mainWindow),
  };
  const productDocsItem: Electron.MenuItemConstructorOptions = {
    id: 'dnaforge-product-documentation',
    label: 'Product Documentation',
    click: () => openPublicProductDocs(),
  };

  function command(
    label: string,
    channel: Extract<GenericEventWithoutArguments, `menu:${string}`>,
    shortcut?: string
  ): Electron.MenuItemConstructorOptions {
    return {
      label,
      ...(shortcut ? { accelerator: electronAccelerator(shortcut) } : {}),
      click: () => sendRendererIpc(mainWindow.webContents, channel),
    };
  }

  const settings = command('Settings...', 'menu:settings', 'app.settings');
  const updates = command('Check for Updates...', 'menu:check-for-updates');
  const windowItems: Electron.MenuItemConstructorOptions[] = [
    command('Close Tab', 'menu:close-tab', 'tabs.close'),
    command('Reopen Closed Tab', 'menu:reopen-closed-tab', 'tabs.reopen'),
    { type: 'separator' },
    { role: 'minimize' },
    { role: 'zoom' },
    { type: 'separator' },
    { label: 'Close Window', click: () => mainWindow.close() },
  ];

  const template: Electron.MenuItemConstructorOptions[] = [];
  if (isMac) {
    template.push({
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        updates,
        { type: 'separator' },
        settings,
        commandLineItem,
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });
  }

  template.push(
    {
      label: 'File',
      submenu: [
        command('New Chat', 'menu:new-chat', 'app.new-chat'),
        { type: 'separator' },
        command('Open Files…', 'menu:open-files', 'files.open-files'),
        command('Import Files...', 'menu:import-files'),
        command('Import Folder...', 'menu:import-folder', 'files.import-folder'),
        command('Bulk Import Registry Records...', 'menu:import-registry-records'),
        { type: 'separator' },
        {
          id: 'dnaforge-scientific-storage-recovery',
          label: 'Scientific Storage Recovery…',
          click: () => {
            showScientificStorageRecovery(mainWindow).catch(() => {});
          },
        },
        ...(!isMac && !isWindows ? [{ type: 'separator' as const }, settings] : []),
        ...(!isMac ? [{ type: 'separator' as const }, { role: 'quit' as const }] : []),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        command('Undo', 'menu:undo', 'app.undo'),
        command('Redo', 'menu:redo', 'app.redo'),
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        command('Explorer', 'menu:explorer', 'app.explorer'),
        command('Search', 'menu:search', 'app.search'),
        { type: 'separator' },
        {
          label: 'Reload',
          accelerator: electronAccelerator('tabs.reload'),
          click: () => {
            // global crash reporter and be filed as a product crash.
            reloadGuarded(mainWindow, false).catch(() => {});
          },
        },
        {
          label: 'Force Reload',
          accelerator: electronAccelerator('tabs.force-reload'),
          click: () => {
            reloadGuarded(mainWindow, true).catch(() => {});
          },
        },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(is.dev ? [{ type: 'separator' as const }, { role: 'toggleDevTools' as const }] : []),
        ...(isWindows ? [{ type: 'separator' as const }, ...windowItems] : []),
      ],
    },
    ...(!isWindows ? [{ label: 'Window', submenu: windowItems }] : []),
    {
      role: 'help',
      submenu: isMac ? [productDocsItem] : [productDocsItem, commandLineItem, updates],
    }
  );
  if (isWindows) {
    template.push({ label: 'Options', submenu: [settings] });
    for (const item of template) item.id = `titlebar-${item.role === 'help' ? 'Help' : item.label}`;
  }
  return Menu.buildFromTemplate(template);
}
