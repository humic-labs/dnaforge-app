import { userMessage } from '@waypoint/user-messages';
import { createUserDialogs } from '../user-dialogs';
import { getRedirectScheme } from '../auth/auth-config';
import { app, dialog, type BrowserWindow } from 'electron';
import { handleGroup, sendRendererIpc } from '../../shared/ipc-contract';
import { entityNavigationContract } from '../../shared/ipc/entity-navigation.contract';
import {
  findEntityNavigationUrlInArgv,
  isEntityNavigationUrl,
  parseEntityNavigationUrl,
  type EntityNavigationTarget,
} from '../../shared/entity-navigation';
import { focusWindowUnlessBackground } from '../background-window-mode';
import { EntityNavigationQueue } from '../entity-navigation';
import { createEntityNavigationProtocol } from '../entity-navigation-protocol';
import { isExplicitE2eTestRuntime } from '../config';
import type { MainFeature } from './main-feature';

const queue = new EntityNavigationQueue();
const protocol = createEntityNavigationProtocol({
  app,
  env: process.env,
  argv: process.argv,
  executable: process.execPath,
  testRuntime:
    isExplicitE2eTestRuntime(process.argv, process.env.WAYPOINT_TEST) ||
    process.env.NODE_ENV === 'test',
  defaultScheme: getRedirectScheme,
});
let boundWindow: BrowserWindow | null = null;
let unbindWindow: (() => void) | null = null;
let getMainWindowRef: (() => BrowserWindow | null) | null = null;

function bindWindow(window: BrowserWindow): void {
  if (boundWindow === window) return;
  unbindWindow?.();
  boundWindow = window;
  const contents = window.webContents;
  const onNavigation = (
    _event: Electron.Event,
    _url: string,
    inPlace: boolean,
    mainFrame: boolean
  ): void => {
    if (mainFrame && !inPlace) queue.markRendererLoading();
  };
  const onClosed = (): void => {
    if (boundWindow !== window) return;
    unbindWindow?.();
    boundWindow = null;
    queue.markRendererLoading();
  };
  contents.on('did-start-navigation', onNavigation);
  window.once('closed', onClosed);
  unbindWindow = () => {
    unbindWindow = null;
    if (!contents.isDestroyed?.()) {
      contents.removeListener?.('did-start-navigation', onNavigation);
    }
    if (!window.isDestroyed?.()) {
      window.removeListener?.('closed', onClosed);
    }
  };
}

function resolveActiveWindow(): BrowserWindow | null {
  if (boundWindow && !boundWindow.isDestroyed()) return boundWindow;
  const current = getMainWindowRef?.() ?? null;
  if (current && !current.isDestroyed()) {
    bindWindow(current);
    return current;
  }
  return null;
}

function queueTarget(target: EntityNavigationTarget, window: BrowserWindow | null) {
  if (window && !window.isDestroyed()) bindWindow(window);
  else queue.markRendererLoading();
  const targets = queue.enqueue(target);
  if (targets.length && window && !window.isDestroyed())
    sendRendererIpc(window.webContents, 'entity-navigation:open', targets);
}

export function requestEntityNavigation(target: EntityNavigationTarget) {
  const window = resolveActiveWindow();
  queueTarget(target, window);
  if (window && !window.isDestroyed()) focusWindowUnlessBackground(window);
  else app.emit('activate');
}

export const entityNavigationFeature: MainFeature = {
  id: 'entity-navigation',
  findProtocolUrlInArgv: findEntityNavigationUrlInArgv,
  prepare: (context) => {
    getMainWindowRef = context.getMainWindow;
    return protocol.prepare();
  },
  registerIpc: () =>
    handleGroup(entityNavigationContract, {
      getScheme: () => protocol.getScheme(),
      takePending: () => queue.takePendingAndMarkReady(),
    }),
  onMainWindow: (window, context) => {
    getMainWindowRef = context.getMainWindow;
    bindWindow(window);
  },
  onMainWindowRecreated: (window, context) => {
    getMainWindowRef = context.getMainWindow;
    bindWindow(window);
  },
  onProtocolUrl: (url, context) => {
    if (!isEntityNavigationUrl(url)) return false;
    if (!protocol.acceptsUrl(url)) {
      createUserDialogs(dialog).showErrorBox(
        userMessage('dialog.could-not-open-entity'),
        userMessage('dialog.this-link-belongs-to-another-dnaforge-development-instance')
      );
      return true;
    }
    const target = parseEntityNavigationUrl(url);
    if (!target) {
      createUserDialogs(dialog).showErrorBox(
        userMessage('dialog.could-not-open-entity'),
        userMessage('dialog.this-dnaforge-entity-link-is-invalid')
      );
      return true;
    }
    queueTarget(target, context.window);
    context.activate();
    return true;
  },
};
