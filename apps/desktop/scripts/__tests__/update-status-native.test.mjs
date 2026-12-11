import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { before, describe, it } from 'node:test';
import { build } from 'esbuild';
import buildTinyUpdateStatusHelper from '../../../../tools/devops/fixtures/tiny-native-updater/after-pack.cjs';
import { describeNativeBinary } from '../lib/native-binary.cjs';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const artifacts = resolve(desktop, '../../test-results/update-status-native');
let root;
let executable;
let capturedStartupStall = false;
let rejectedIconServiceLibrary;
const version = '90.0.1';
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(observe) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const result = observe();
    if (result) return result;
    await delay(50);
  }
  throw new Error(`Native update-status observation timed out; evidence: ${root}`);
}
function boot(started, ready, service = 'ready') {
  return `# DNAForge main-boot.log schema=1 started=${new Date(started).toISOString()} version=${version}\n${new Date(started).toISOString()} renderer_load_started load=load-1\n${new Date(started).toISOString()} sidecar_status=${service}\n${ready ? `${new Date(started).toISOString()} renderer_shell_ready load=load-1\n` : ''}`;
}
function observer(name, requested, mode = 'background', foreground = false, { icon = true, env = {} } = {}) {
  if (foreground) {
    assert.equal(process.env.GITHUB_ACTIONS, 'true');
    assert.equal(process.env.DNAFORGE_ACCEPTANCE_RUNNER_ENVIRONMENT, 'github-hosted');
  }
  const app = join(root, `${name}.app`);
  const profile = join(root, name);
  const logs = join(profile, 'logs');
  mkdirSync(join(app, 'Contents'), { recursive: true });
  if (icon) {
    mkdirSync(join(app, 'Contents/Resources'), { recursive: true });
    copyFileSync(join(desktop, 'resources/icon.icns'), join(app, 'Contents/Resources/icon.icns'));
  }
  mkdirSync(logs, { recursive: true });
  const info = join(app, 'Contents/Info.plist');
  const setVersion = (value) =>
    writeFileSync(
      info,
      `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${value}</string><key>CFBundleIconFile</key><string>icon.icns</string></dict></plist>`
    );
  setVersion('90.0.0');
  const log = join(logs, 'main-boot.log');
  writeFileSync(log, boot(requested - 10000, true));
  const receipt = join(logs, 'status.jsonl');
  const fd = openSync(receipt, 'wx', 0o600);
  const stderr = openSync(join(logs, 'status.stderr.log'), 'wx', 0o600);
  const child = spawn(executable, [app, log, version, String(requested), mode], {
    detached: true,
    env: {
      ...process.env,
      ...env,
      DNAFORGE_BACKGROUND_WINDOW: foreground ? '0' : '1',
      DNAFORGE_FOREGROUND_WINDOW: foreground ? '1' : '0',
    },
    stdio: ['ignore', 'ignore', stderr, fd],
  });
  closeSync(fd);
  closeSync(stderr);
  child.unref();
  const events = () =>
    readFileSync(receipt, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  const alive = () => child.exitCode === null && child.signalCode === null;
  const stop = async () => {
    if (alive() && !capturedStartupStall && events().length === 0) {
      capturedStartupStall = true;
      try {
        execFileSync(
          '/usr/bin/sample',
          [String(child.pid), '1', '1', '-file', join(logs, 'startup-stall.sample.txt')],
          { timeout: 5000, stdio: 'pipe' }
        );
      } catch (error) {
        writeFileSync(join(logs, 'startup-stall.sample-error.txt'), String(error));
      }
    }
    if (alive()) child.kill('SIGTERM');
    await until(() => !alive());
  };
  return { child, events, alive, stop, log, receipt, setVersion };
}

describe('real macOS update-status observer', { skip: process.platform !== 'darwin' }, () => {
  before(() => {
    mkdirSync(artifacts, { recursive: true });
    root = mkdtempSync(join(artifacts, 'journey-'));
    executable = buildTinyUpdateStatusHelper({
      electronPlatformName: 'darwin',
      arch: process.arch,
      appOutDir: join(root, process.arch),
      packager: { appInfo: { productFilename: 'DNAForge' } },
    });
    describeNativeBinary(executable, { platform: 'darwin', arch: process.arch });
    const iconGuardSource = join(root, 'reject-workspace-icon-service.m');
    rejectedIconServiceLibrary = join(root, 'reject-workspace-icon-service.dylib');
    writeFileSync(iconGuardSource, String.raw`#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <stdio.h>
#include <unistd.h>
static NSImage *rejectIconLookup(id object, SEL selector, NSString *path) {
  _exit(87);
}
__attribute__((constructor)) static void rejectWorkspaceIconService(void) {
  Method method = class_getInstanceMethod(objc_getClass("NSWorkspace"), sel_registerName("iconForFile:"));
  if (!method) _exit(88);
  method_setImplementation(method, (IMP)rejectIconLookup);
  dprintf(3, "{\"kind\":\"icon-lookup-guard-loaded\",\"pid\":%d}\n", getpid());
}
`);
    execFileSync('/usr/bin/xcrun', [
      'clang', '-fobjc-arc', '-dynamiclib', iconGuardSource, '-framework', 'AppKit',
      '-arch', process.arch === 'x64' ? 'x86_64' : process.arch,
      '-o', rejectedIconServiceLibrary,
    ]);
  });

  it('opens the native window when the system icon service is unavailable', async () => {
    const status = observer('rejected-icon-service', Date.now(), 'background', false, {
      env: { DYLD_INSERT_LIBRARIES: rejectedIconServiceLibrary },
    });
    try {
      const shown = await until(() => {
        assert.ok(status.alive(), 'Native status exited while looking up an application icon');
        return status.events().find((event) => event.kind === 'shown');
      });
      assert.ok(status.events().some((event) => event.kind === 'icon-lookup-guard-loaded'));
      assert.equal(shown.visible, true);
      assert.equal(shown.appIcon, true);
    } finally {
      await status.stop();
    }
  });

  it('keeps the native status window available when the bundled icon is missing', async () => {
    const status = observer('missing-icon', Date.now(), 'background', false, { icon: false });
    try {
      const shown = await until(() => status.events().find((event) => event.kind === 'shown'));
      assert.equal(shown.visible, true);
      assert.equal(shown.appIcon, false);
    } finally {
      await status.stop();
    }
  });

  it(
    'opens the normal presentation on an ephemeral native runner',
    {
      skip: process.env.DNAFORGE_STATUS_FOREGROUND_PROOF !== '1',
    },
    async () => {
      const status = observer('native-normal', Date.now(), 'normal', true);
      try {
        const shown = await until(() => status.events().find((event) => event.kind === 'shown'));
        assert.equal(shown.visible, true);
        assert.equal(shown.background, false);
        assert.ok(shown.level > 0);
      } finally {
        await status.stop();
      }
    }
  );

  it('accepts the real native acknowledgement when the parent event loop resumes late', async () => {
    const dir = join(root, 'blocked-parent');
    const bundle = join(dir, 'Fixture.app');
    const profile = join(dir, 'profile');
    mkdirSync(join(bundle, 'Contents/Helpers'), { recursive: true });
    mkdirSync(join(profile, 'logs'), { recursive: true });
    writeFileSync(
      join(bundle, 'Contents/Info.plist'),
      '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>90.0.0</string></dict></plist>'
    );
    copyFileSync(executable, join(bundle, 'Contents/Helpers/dnaforge-update-status'));
    const output = join(dir, 'bridge.mjs');
    await build({
      entryPoints: [join(desktop, 'src/main/update-status.ts')],
      outfile: output,
      bundle: true,
      platform: 'node',
      format: 'esm',
      define: { 'process.execPath': JSON.stringify(join(bundle, 'Contents/MacOS/Fixture')) },
      plugins: [
        {
          name: 'fixture-app-metadata',
          setup(builder) {
            builder.onResolve({ filter: /^electron$/ }, () => ({
              path: 'electron',
              namespace: 'fixture',
            }));
            builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
              contents: `export const app={isPackaged:true,getPath:()=>${JSON.stringify(profile)},getVersion:()=>"90.0.0"};`,
              loader: 'js',
            }));
          },
        },
      ],
      logLevel: 'silent',
    });
    const { showMacUpdateStatus } = await import(pathToFileURL(output).href);
    const pending = showMacUpdateStatus(version);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5500);
    const stop = await pending;
    try {
      const receipt = readdirSync(join(profile, 'logs')).find((name) =>
        name.startsWith('update-status-')
      );
      assert.ok(receipt);
      const events = readFileSync(join(profile, 'logs', receipt), 'utf8')
        .trim()
        .split('\n')
        .map(JSON.parse);
      assert.ok(events.some((event) => event.kind === 'shown' && event.visible === true));
    } finally {
      stop();
    }
  });

  it('uses native normal window policy without taking foreground authority in a test', () => {
    const policy = JSON.parse(
      execFileSync(executable, ['--window-policy', 'normal'], { encoding: 'utf8' })
    );
    assert.ok(policy.level > 0);
    assert.equal(policy.allSpaces, true);
    assert.equal(policy.fullScreenAuxiliary, true);
    assert.equal(policy.closeButton, false);
  });

  it('honors background launch authority even if normal presentation is requested', async () => {
    const status = observer('background-priority', Date.now(), 'normal');
    try {
      const shown = await until(() => status.events().find((event) => event.kind === 'shown'));
      assert.equal(shown.background, true);
      assert.ok(shown.level < 0);
    } finally {
      await status.stop();
    }
  });

  it('presents the minimal real native window behind agent work', async () => {
    const status = observer('minimal', Date.now());
    try {
      const shown = await until(() => status.events().find((event) => event.kind === 'shown'));
      assert.equal(shown.visible, true);
      assert.equal(shown.background, true);
      assert.ok(shown.level < 0, 'Agent status must remain below ordinary windows.');
      assert.equal(shown.allSpaces, false);
      assert.equal(shown.fullScreenAuxiliary, false);
      assert.equal(shown.heading, 'Updating DNAForge');
      assert.equal(
        shown.detailVisible,
        false,
        'Normal updates should not display explanatory copy.'
      );
      assert.equal(shown.appIcon, true);
      assert.equal(shown.titleBarTextVisible, false, 'The heading should appear only once.');
      assert.ok(shown.contentWidth <= 360);
      assert.ok(shown.contentHeight <= 128);
      status.setVersion(version);
      writeFileSync(status.log, boot(Date.now(), true));
      await until(() => !status.alive());
    } finally {
      await status.stop();
    }
  });

  it('waits for the live analysis service after the renderer is restored', async () => {
    const requested = Date.now();
    const status = observer('service-not-ready', requested);
    try {
      await until(() => status.events().find((event) => event.kind === 'shown'));
      status.setVersion(version);
      writeFileSync(status.log, boot(Date.now(), true, 'starting'));
      await delay(350);
      assert.ok(status.alive(), 'The window closed while the analysis service was starting.');
      writeFileSync(status.log, boot(Date.now(), true));
      await until(() => !status.alive());
    } finally {
      await status.stop();
    }
  });

  it('does not accept a ready service that stopped before the shell became ready', async () => {
    const status = observer('service-stopped', Date.now());
    try {
      await until(() => status.events().find((event) => event.kind === 'shown'));
      status.setVersion(version);
      writeFileSync(
        status.log,
        boot(Date.now(), true) + `${new Date().toISOString()} sidecar_status=stopped\n`
      );
      await delay(350);
      assert.ok(status.alive(), 'Stale service readiness incorrectly closed the window.');
      writeFileSync(status.log, boot(Date.now(), true));
      await until(() => !status.alive());
    } finally {
      await status.stop();
    }
  });

  it('waits for the current renderer load when the shell reloads before service readiness', async () => {
    const status = observer('renderer-reloaded', Date.now());
    try {
      await until(() => status.events().find((event) => event.kind === 'shown'));
      status.setVersion(version);
      writeFileSync(
        status.log,
        boot(Date.now(), true, 'starting') +
          `${new Date().toISOString()} renderer_load_started load=load-2\n` +
          `${new Date().toISOString()} sidecar_status=ready\n`
      );
      await delay(350);
      assert.ok(status.alive(), 'An earlier shell acknowledgement closed status during reload.');
      appendFileSync(status.log, `${new Date().toISOString()} renderer_shell_ready load=load-2\n`);
      await until(() => !status.alive());
    } finally {
      await status.stop();
    }
  });

  it('retains status if the acknowledged renderer crashes before the service is ready', async () => {
    const status = observer('renderer-crashed', Date.now());
    try {
      await until(() => status.events().find((event) => event.kind === 'shown'));
      status.setVersion(version);
      writeFileSync(
        status.log,
        boot(Date.now(), true, 'starting') +
          `${new Date().toISOString()} renderer_shell_invalidated load=crash-1\n` +
          `${new Date().toISOString()} sidecar_status=ready\n`
      );
      await delay(350);
      assert.ok(status.alive(), 'A crashed renderer incorrectly qualified the updated app.');
      appendFileSync(
        status.log,
        `${new Date().toISOString()} renderer_load_started load=load-2\n` +
          `${new Date().toISOString()} renderer_shell_ready load=load-2\n`
      );
      await until(() => !status.alive());
    } finally {
      await status.stop();
    }
  });

  it('keeps a real window through stale boot evidence and closes only after new renderer readiness', async () => {
    const requested = Date.now();
    const status = observer('relaunch', requested);
    try {
      const shown = await until(() => status.events().find((event) => event.kind === 'shown'));
      assert.equal(shown.pid, status.child.pid);
      assert.equal(shown.visible, true);
      assert.equal(shown.background, true);
      assert.equal(shown.title, 'Updating DNAForge');
      await delay(350);
      assert.ok(status.alive(), 'Old boot evidence incorrectly closed the window.');
      status.setVersion(version);
      const opening = await until(() => status.events().find((event) => event.kind === 'opening'));
      assert.equal(opening.visible, true);
      assert.equal(opening.heading, 'Opening DNAForge');
      assert.equal(opening.detailVisible, false);
      writeFileSync(status.log, boot(Date.now(), false));
      await delay(350);
      assert.ok(status.alive(), 'Version replacement alone incorrectly closed the window.');
      writeFileSync(status.log, boot(Date.now(), true));
      const ready = await until(() => status.events().find((event) => event.kind === 'ready'));
      assert.equal(ready.visible, true);
      assert.equal(ready.version, version);
      await until(() => !status.alive());
      assert.equal(status.child.exitCode, 0);
    } finally {
      await status.stop();
    }
  });

  it('keeps the real window available when automatic relaunch has stalled', async () => {
    const status = observer('stalled', Date.now() - 91000);
    try {
      const stalled = await until(() => status.events().find((event) => event.kind === 'stalled'));
      assert.equal(stalled.visible, true);
      assert.equal(stalled.installed, false);
      assert.equal(stalled.closeButton, true, 'A stalled observer must be dismissible.');
      assert.equal(stalled.detail, 'Taking longer than usual.');
      assert.doesNotMatch(stalled.detail, /open DNAForge/);
      assert.ok(status.alive());
      await delay(350);
      assert.ok(status.alive(), 'Stalled-update guidance disappeared.');
      assert.ok(!status.events().some((event) => event.kind === 'ready'));
      status.setVersion(version);
      const installed = await until(() =>
        status.events().find((event) => event.kind === 'stalled' && event.installed)
      );
      assert.match(installed.detail, /open DNAForge/i);
      writeFileSync(status.log, boot(Date.now(), true));
      await until(() => !status.alive());
      assert.equal(status.child.exitCode, 0);
    } finally {
      await status.stop();
    }
  });

  it('offers manual relaunch only after the higher version is actually installed', async () => {
    const status = observer('installed-stalled', Date.now() - 91000);
    status.setVersion(version);
    try {
      const stalled = await until(() => status.events().find((event) => event.kind === 'stalled'));
      assert.equal(stalled.visible, true);
      assert.equal(stalled.installed, true);
      assert.equal(stalled.detail, 'Open DNAForge to continue.');
      assert.match(stalled.detail, /open DNAForge/i);
      assert.ok(status.alive());
    } finally {
      await status.stop();
    }
  });

  it('preserves parent log entries when its inherited descriptor writes later', async () => {
    const status = observer('shared-receipt', Date.now());
    try {
      await until(() => status.events().some((event) => event.kind === 'shown'));
      appendFileSync(status.receipt, `${JSON.stringify({ kind: 'parent-observation' })}\n`);
      status.setVersion(version);
      await until(() => status.events().some((event) => event.kind === 'opening'));
      assert.ok(status.events().some((event) => event.kind === 'parent-observation'));
      writeFileSync(status.log, boot(Date.now(), true));
      await until(() => !status.alive());
      assert.ok(status.events().some((event) => event.kind === 'ready'));
    } finally {
      await status.stop();
    }
  });

  it('rejects invalid local observation arguments without opening a window', () => {
    assert.throws(
      () => execFileSync(executable, ['relative.app', 'relative.log', version, '0', 'background']),
      (error) => error.status === 64
    );
  });
});
