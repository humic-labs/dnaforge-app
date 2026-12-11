'use strict';

const { app, BrowserWindow } = require('electron');
const { autoUpdater } = require('electron-updater');
const { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { checkAndDownloadStartupUpdate } = require('../../../../apps/desktop/src/main/startup-update-downloader');
const { showMacUpdateStatus } = require('../../../../apps/desktop/src/main/update-status');
const { initBootLog, appendBootLog } = require('../../../../apps/desktop/src/main/boot-log');

const config = {
  schema: 'dnaforge.tiny-native-updater-proof.v1',
  runId: __TINY_RUN_ID__,
  platform: __TINY_PLATFORM__,
  arch: __TINY_ARCH__,
  fromVersion: __TINY_FROM_VERSION__,
  toVersion: __TINY_TO_VERSION__,
  feedUrl: __TINY_FEED_URL__,
  refusedFeedUrl: __TINY_REFUSED_FEED_URL__,
  receiptPath: __TINY_RECEIPT_PATH__,
  appId: __TINY_APP_ID__,
};
let stopUpdateStatus = () => undefined;

async function createReadyWindow() {
  const window = new BrowserWindow({ show: false, width: 1, height: 1 });
  const load = `tiny-${process.pid}`;
  appendBootLog(`renderer_load_started load=${load}`);
  await window.loadURL('data:text/html,<title>DNAForge updater proof</title>');
  appendBootLog(`renderer_shell_ready load=${load}`);
  appendBootLog('sidecar_status=ready');
  return window;
}

function readState() {
  try {
    return JSON.parse(readFileSync(config.receiptPath, 'utf8'));
  } catch {
    return {
      schema: config.schema,
      runId: config.runId,
      platform: config.platform,
      arch: config.arch,
      fromVersion: config.fromVersion,
      toVersion: config.toVersion,
      status: 'running',
      elapsedMs: 0,
      events: [],
    };
  }
}

function writeState(state) {
  mkdirSync(dirname(config.receiptPath), { recursive: true });
  const temporary = `${config.receiptPath}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(temporary, config.receiptPath);
      return;
    } catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(error.code) || attempt >= 20) {
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

function record(type, version, details) {
  const state = readState();
  state.events.push({
    type,
    version,
    at: new Date().toISOString(),
    pid: process.pid,
    ...(details === undefined ? {} : { details: String(details) }),
  });
  if (!state.loopStartedAtMs) state.loopStartedAtMs = Date.now();
  state.elapsedMs = Date.now() - state.loopStartedAtMs;
  if (type === 'completed') state.status = 'success';
  if (type === 'failed') state.status = 'failed';
  writeState(state);
}

function fail(error) {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  try {
    stopUpdateStatus();
    record('failed', app.getVersion(), message);
  } finally {
    app.exit(1);
  }
}

app.setAppUserModelId(config.appId);
app.on('window-all-closed', () => {});
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);

app.whenReady().then(async () => {
  initBootLog();
  const version = app.getVersion();
  const recoveryMarker = join(app.getPath('userData'), 'boot-recovery');

  if (version === config.toVersion) {
    await createReadyWindow();
    record('launched', version);
    if (existsSync(recoveryMarker)) unlinkSync(recoveryMarker);
    record('completed', version);
    setTimeout(() => app.quit(), 100);
    return;
  }
  if (version !== config.fromVersion) {
    fail(new Error(`unexpected predecessor version ${version}`));
    return;
  }

  if (!existsSync(recoveryMarker)) {
    record('launched', version);
    record('product-start-failed', version);
    mkdirSync(dirname(recoveryMarker), { recursive: true });
    writeFileSync(recoveryMarker, `${version}\n`, { encoding: 'utf8', mode: 0o600 });
    app.relaunch();
    setTimeout(() => app.exit(1), 20);
    return;
  }
  record('recovery-launched', version);

  const window = await createReadyWindow();

  const log = (level, args) => {
    const line = `${new Date().toISOString()} [updater:${level}] ${args.join(' ')}\n`;
    appendFileSync(join(dirname(config.receiptPath), 'updater.log'), line);
    process.stdout.write(line);
  };
  autoUpdater.logger = Object.fromEntries(
    ['info', 'warn', 'error', 'debug'].map((level) => [level, (...args) => log(level, args)])
  );
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.disableWebInstaller = true;
  autoUpdater.disableDifferentialDownload = true;

  autoUpdater.on('checking-for-update', () => record('checking', version));
  autoUpdater.on('update-available', (info) => {
    if (info.version !== config.toVersion) {
      fail(new Error(`feed advertised ${info.version}; expected ${config.toVersion}`));
      return;
    }
    record('update-available', info.version);
  });
  autoUpdater.on('update-not-available', (info) => {
    fail(new Error(`no update available; feed reported ${info.version}`));
  });
  autoUpdater.on('update-downloaded', (info) => {
    if (info.version !== config.toVersion) {
      fail(new Error(`downloaded ${info.version}; expected ${config.toVersion}`));
      return;
    }
    record('downloaded', info.version);
  });
  let selectedAuthority = 0;
  autoUpdater.on('error', (error) => {
    if (selectedAuthority === 0 && error.message === 'net::ERR_CONNECTION_REFUSED') {
      record('primary-unavailable', version, error.message);
    } else {
      fail(error);
    }
  });

  setTimeout(() => fail(new Error('tiny native updater process timed out')), 180_000).unref();
  try {
    const result = await checkAndDownloadStartupUpdate({
      updater: autoUpdater,
      feedUrls: [config.refusedFeedUrl, config.feedUrl],
      onAuthorityAttempt: (index) => {
        selectedAuthority = index;
        if (index === 1) record('fallback-selected', version);
      },
    });
    if (result.kind !== 'downloaded' || result.authorityIndex !== 1) {
      throw new Error('production recovery traversal did not download through fallback');
    }
    if (process.platform === 'darwin') {
      stopUpdateStatus = await showMacUpdateStatus(result.updateInfo.version);
      record('status-shown', result.updateInfo.version);
    }
    record('install-started', result.updateInfo.version);
    autoUpdater.quitAndInstall(true, true);
  } catch (error) {
    fail(error);
  }
}).catch(fail);
