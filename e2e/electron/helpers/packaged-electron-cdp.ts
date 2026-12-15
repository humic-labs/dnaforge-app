import { spawn, type ChildProcess } from 'child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'net';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import {
  closeObservedChildProcess,
  observeChildProcessClose,
  retainE2eElectronGeneration,
  sampleE2eElectronGeneration,
  signalObservedGenerationGroups,
  waitForE2eElectronGenerationRelease,
  type E2eElectronGeneration,
} from './e2e-owned-processes.ts';

interface LaunchPackagedElectronOptions {
  executablePath: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  logPath?: string;
}

interface PackagedElectronSession {
  app: ElectronApplication;
  page: Page;
  debugPort: number;
  mainDebugPort: number;
  evaluateMain<T>(expression: string): Promise<T>;
  mainOutput(): string;
}

export interface CdpTarget {
  id?: string;
  type?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

export function selectRendererTarget(targets: CdpTarget[]): CdpTarget | undefined {
  return targets.find(
    (target) =>
      target.type === 'page' &&
      Boolean(target.url) &&
      target.url !== ':' &&
      Boolean(target.webSocketDebuggerUrl)
  );
}

async function reserveLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not reserve a packaged Electron CDP port'));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once('exit', onExit);
  });
}

async function settleWithin<T>(operation: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function savePackagedContextTrace(
  context: BrowserContext,
  tracePath: string
): Promise<boolean> {
  const saved = await settleWithin(
    context.tracing.stopChunk({ path: tracePath }).then(async () => {
      await context.tracing.startChunk();
      return true;
    }),
    5_000
  );
  return saved === true;
}

export async function rendererHasMountedRoot(
  target: CdpTarget,
  timeoutMs: number
): Promise<boolean> {
  if (!target.webSocketDebuggerUrl || !target.url || target.url === ':') return false;
  const webSocketDebuggerUrl = target.webSocketDebuggerUrl;

  return new Promise<boolean>((resolve) => {
    const socket = new WebSocket(webSocketDebuggerUrl);
    let finishing = false;
    let resolved = false;
    let detachTimer: ReturnType<typeof setTimeout> | undefined;
    const resolveOnce = (mounted: boolean): void => {
      if (resolved) return;
      resolved = true;
      if (detachTimer) clearTimeout(detachTimer);
      resolve(mounted);
    };
    const finish = (mounted: boolean): void => {
      if (finishing) return;
      finishing = true;
      clearTimeout(timer);
      if (socket.readyState === WebSocket.CLOSED) {
        resolveOnce(mounted);
        return;
      }
      socket.addEventListener('close', () => resolveOnce(mounted), { once: true });
      try {
        socket.close();
      } catch {
        resolveOnce(false);
        return;
      }
      detachTimer = setTimeout(() => resolveOnce(false), Math.min(500, Math.max(1, timeoutMs)));
    };
    const timer = setTimeout(() => finish(false), timeoutMs);

    socket.addEventListener('error', () => finish(false));
    socket.addEventListener('close', () => {
      if (!finishing) {
        finishing = true;
        clearTimeout(timer);
        resolveOnce(false);
      }
    });
    socket.addEventListener('open', () => {
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: {
            expression:
              "document.readyState !== 'loading' && Boolean(document.getElementById('root')?.childElementCount)",
            returnByValue: true,
          },
        })
      );
    });
    socket.addEventListener('message', (event) => {
      try {
        const message = JSON.parse(String(event.data)) as {
          id?: number;
          result?: { result?: { value?: unknown } };
        };
        if (message.id === 1) finish(message.result?.result?.value === true);
      } catch {
        finish(false);
      }
    });
  });
}

export async function closePackagedSession(
  browser: Browser,
  page: Page,
  child: ChildProcess,
  mainDebugPort: number,
  record: (stage: string, facts?: Record<string, unknown>) => void,
  ownedGeneration?: E2eElectronGeneration
): Promise<void> {
  const timeouts = {
    gracefulRequestMs: 2_000,
    naturalCloseMs: 10_000,
    termMs: 5_000,
    finalCloseMs: 2_000,
  };
  const deadline = Date.now() + Object.values(timeouts).reduce((total, value) => total + value, 0);
  const recordNativeExit = (): void => {
    record('native-exit-observed', { exitCode: child.exitCode, signalCode: child.signalCode });
  };
  if (child.exitCode !== null || child.signalCode !== null) recordNativeExit();
  else child.once('exit', recordNativeExit);
  try {
    await closeObservedChildProcess({
      process: child,
      retainedStdio: ownedGeneration?.stdio ?? child.stdio,
      ownedGeneration,
      requestGracefulClose: async () => {
        if (page.isClosed()) return;
        record('native-quit-request');
        await evaluateNodeInspector(
          mainDebugPort,
          `(() => {
        const { app } = process.getBuiltinModule('module').createRequire(process.execPath)('electron');
        app.once('will-quit', () => process.getBuiltinModule('node:inspector').close());
        process.once('exit', code => console.info('[packaged-native-node-exit]', JSON.stringify({ code })));
        app.quit();
        return true;
      })()`
        ).catch((error) => {
          record('native-quit-request-error', { error: String(error).slice(0, 1000) });
        });
      },
      timeouts,
    });
    if (ownedGeneration) {
      const remaining = Math.max(0, deadline - Date.now());
      await waitForE2eElectronGenerationRelease(ownedGeneration, {
        releaseTimeoutMs: remaining,
        timeoutMs: Math.max(1, Math.min(timeouts.gracefulRequestMs, remaining)),
      });
    }
  } finally {
    child.off('exit', recordNativeExit);
    const detached = await settleWithin(
      browser
        .close()
        .then(() => true)
        .catch((error) => {
          record('browser-close-error', { error: String(error).slice(0, 1000) });
          return false;
        }),
      2_000
    );
    record('browser-close-returned', {
      settled: detached === true,
      connected: browser.isConnected(),
    });
  }
}

async function evaluateNodeInspector<T>(port: number, expression: string): Promise<T> {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(2_000),
  });
  if (!response.ok) {
    throw new Error(`Packaged Electron main inspector returned HTTP ${response.status}`);
  }
  const targets = (await response.json()) as Array<{ webSocketDebuggerUrl?: string }>;
  const webSocketDebuggerUrl = targets.find(
    (target) => target.webSocketDebuggerUrl
  )?.webSocketDebuggerUrl;
  if (!webSocketDebuggerUrl) {
    throw new Error('Packaged Electron exposed no main-process inspector target');
  }

  return new Promise<T>((resolve, reject) => {
    const socket = new WebSocket(webSocketDebuggerUrl);
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('Packaged Electron main-process evaluation timed out'));
    }, 10_000);
    const finish = (callback: () => void): void => {
      clearTimeout(timer);
      socket.close();
      callback();
    };

    socket.addEventListener('error', () => {
      finish(() => reject(new Error('Packaged Electron main inspector WebSocket failed')));
    });
    socket.addEventListener('open', () => {
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true },
        })
      );
    });
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        error?: { message?: string };
        result?: {
          exceptionDetails?: { text?: string; exception?: { description?: string } };
          result?: { value?: T };
        };
      };
      if (message.id !== 1) return;
      if (message.error) {
        finish(() => reject(new Error(message.error?.message ?? 'Main-process evaluation failed')));
        return;
      }
      if (message.result?.exceptionDetails) {
        const details = message.result.exceptionDetails;
        finish(() =>
          reject(
            new Error(
              details.exception?.description ?? details.text ?? 'Main-process evaluation threw'
            )
          )
        );
        return;
      }
      finish(() => resolve(message.result?.result?.value as T));
    });
  });
}

export async function launchPackagedManagedRuntime(options: LaunchPackagedElectronOptions) {
  const mainDebugPort = await reserveLoopbackPort();
  const output: string[] = [];
  let launchError: Error | undefined;
  const child = spawn(
    options.executablePath,
    [`--inspect=127.0.0.1:${mainDebugPort}`, ...options.args, '--managed-runtime'],
    { env: options.env, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  child.once('error', (error) => {
    launchError = error;
  });
  const capture = (chunk: Buffer): void => {
    output.push(chunk.toString('utf8'));
    if (output.length > 200) output.shift();
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  const close = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null || launchError) return;
    child.kill('SIGTERM');
    if (await waitForExit(child, 15_000)) return;
    child.kill('SIGKILL');
    await waitForExit(child, 2_000);
    throw new Error('Windowless packaged runtime did not complete normal shutdown.');
  };
  try {
    const deadline = Date.now() + options.timeoutMs;
    while (Date.now() < deadline) {
      if (launchError) throw launchError;
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error(`Windowless packaged runtime exited during startup.\n${output.join('')}`);
      const ready = await evaluateNodeInspector<boolean>(
        mainDebugPort,
        "process.getBuiltinModule('module').createRequire(process.execPath)('electron').app.isReady()"
      ).catch(() => false);
      if (ready) {
        return {
          pid: child.pid,
          close,
          evaluateMain: <T>(expression: string) =>
            evaluateNodeInspector<T>(mainDebugPort, expression),
          mainOutput: () => output.join(''),
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Windowless packaged runtime did not become ready.\n${output.join('')}`);
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}

export async function launchPackagedElectronOverCdp(
  options: LaunchPackagedElectronOptions
): Promise<PackagedElectronSession> {
  const captureContextTrace = process.env.DNAFORGE_PACKAGED_CONTEXT_TRACE === '1';
  if (captureContextTrace && !options.logPath) {
    throw new Error('Packaged context tracing requires a native log path');
  }
  const cdpPort = await reserveLoopbackPort();
  const mainDebugPort = await reserveLoopbackPort();
  const output: string[] = [];
  const child = spawn(
    options.executablePath,
    [`--inspect=127.0.0.1:${mainDebugPort}`, `--remote-debugging-port=${cdpPort}`, ...options.args],
    {
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    }
  );
  const profile = options.args
    .find((arg) => arg.startsWith('--user-data-dir='))
    ?.slice('--user-data-dir='.length);
  const ownedGeneration =
    process.platform === 'win32'
      ? undefined
      : retainE2eElectronGeneration(child, child.stdio, profile);

  const capture = (chunk: Buffer): void => {
    if (options.logPath) appendFileSync(options.logPath, chunk);
    output.push(chunk.toString('utf8'));
    if (output.length > 200) output.shift();
  };
  const record = (stage: string, facts: Record<string, unknown> = {}): void => {
    const evidence: Record<string, unknown> = {};
    if (stage === 'native-exit-fallback') {
      const prefix = '--user-data-dir=';
      const profile = options.args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
      if (profile) {
        try {
          evidence.bootLogTail = readFileSync(join(profile, 'logs', 'main-boot.log'))
            .subarray(-16_384)
            .toString('utf8');
        } catch (error) {
          evidence.bootLogReadError = String(error).slice(0, 512);
        }
      } else {
        evidence.bootLogReadError = 'No explicit owned user-data directory';
      }
    }
    capture(
      Buffer.from(
        `[packaged-electron-cdp] ${JSON.stringify({ stage, atMs: Date.now(), pid: child.pid, ...facts, ...evidence })}\n`
      )
    );
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  child.once('exit', (exitCode, signalCode) => record('child-exit', { exitCode, signalCode }));
  child.once('close', (exitCode, signalCode) => record('child-close', { exitCode, signalCode }));

  const deadline = Date.now() + options.timeoutMs;
  const endpoint = `http://127.0.0.1:${cdpPort}`;
  let browser: Browser | null = null;
  let rendererTargetReady = false;
  let browserWebSocketUrl: string | null = null;
  let rendererTargetUrl: string | null = null;
  let emptyPageTargetIds: string[] = [];
  try {
    if (ownedGeneration) await sampleE2eElectronGeneration(ownedGeneration);
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(
          `Packaged Electron exited before CDP was ready (${child.exitCode}).\n${output.join('')}`
        );
      }
      try {
        const response = await fetch(`${endpoint}/json/list`, {
          signal: AbortSignal.timeout(2_000),
        });
        if (response.ok) {
          const targets = (await response.json()) as CdpTarget[];
          const rendererTarget = selectRendererTarget(targets);
          emptyPageTargetIds = targets
            .filter((target) => target.type === 'page' && !target.url)
            .flatMap((target) => (target.id ? [target.id] : []));
          rendererTargetReady = rendererTarget
            ? await rendererHasMountedRoot(
                rendererTarget,
                Math.max(1, Math.min(2_000, deadline - Date.now()))
              )
            : false;
          rendererTargetUrl = rendererTargetReady ? (rendererTarget?.url ?? null) : null;
          if (rendererTargetReady) {
            rendererTargetReady = await evaluateNodeInspector<boolean>(
              mainDebugPort,
              "process.getBuiltinModule('module').createRequire(process.execPath)('electron').BrowserWindow.getAllWindows().some(window => Boolean(window.webContents.getURL()) && !window.webContents.isLoadingMainFrame())"
            );
          }
          if (rendererTargetReady) {
            const versionResponse = await fetch(`${endpoint}/json/version`, {
              signal: AbortSignal.timeout(2_000),
            });
            if (versionResponse.ok) {
              const version = (await versionResponse.json()) as {
                webSocketDebuggerUrl?: string;
              };
              browserWebSocketUrl = version.webSocketDebuggerUrl ?? null;
            }
          }
          if (rendererTargetReady && browserWebSocketUrl) break;
        }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    if (!rendererTargetReady || !browserWebSocketUrl || !rendererTargetUrl) {
      throw new Error(
        `Packaged Electron CDP browser and renderer targets did not become ready.\n${output.join('')}`
      );
    }

    const initializedAuxiliaryTargetCount = await evaluateNodeInspector<number>(
      mainDebugPort,
      "globalThis.__dnaforgePackagedAuxiliaryReadiness = (async () => { const electron = process.getBuiltinModule('module').createRequire(process.execPath)('electron'); const primaryIds = new Set(electron.BrowserWindow.getAllWindows().map(window => window.webContents.id)); const empty = electron.webContents.getAllWebContents().filter(contents => !contents.isDestroyed() && contents.getURL() === '' && !primaryIds.has(contents.id)); await Promise.all(empty.map(contents => contents.loadURL('about:blank'))); return empty.filter(contents => !contents.isDestroyed() && contents.getURL() === 'about:blank').length; })()"
    );
    if (initializedAuxiliaryTargetCount < emptyPageTargetIds.length) {
      throw new Error('Packaged Electron auxiliary CDP targets did not become attachable');
    }
    while (emptyPageTargetIds.length > 0 && Date.now() < deadline) {
      const response = await fetch(`${endpoint}/json/list`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) {
        const targets = (await response.json()) as CdpTarget[];
        const readyIds = new Set(
          targets
            .filter((target) => target.url === 'about:blank')
            .flatMap((target) => (target.id ? [target.id] : []))
        );
        emptyPageTargetIds = emptyPageTargetIds.filter((id) => !readyIds.has(id));
      }
      if (emptyPageTargetIds.length > 0) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    if (emptyPageTargetIds.length > 0) {
      throw new Error('Packaged Electron auxiliary CDP targets remained uninitialized');
    }

    browser = await chromium.connectOverCDP(browserWebSocketUrl, {
      timeout: Math.max(1, deadline - Date.now()),
    });
    browser.once('disconnected', () => record('browser-disconnected'));
    const context = browser.contexts()[0];
    if (!context) throw new Error('Packaged Electron exposed no browser context over CDP');
    const tracePath =
      captureContextTrace && options.logPath
        ? `${options.logPath}.context-${child.pid}.zip`
        : undefined;
    let contextTracePending = Boolean(tracePath);
    if (tracePath) record('context-trace-selected', { path: tracePath });
    const page =
      context.pages().find((candidate) => candidate.url() === rendererTargetUrl) ??
      (await context.waitForEvent('page', {
        predicate: (candidate) => candidate.url() === rendererTargetUrl,
        timeout: Math.max(1, deadline - Date.now()),
      }));

    let intentionallyClosing = false;
    page.once('close', () => {
      if (!intentionallyClosing) {
        console.error(
          `[packaged-electron-cdp] renderer closed unexpectedly (child exit=${String(
            child.exitCode
          )}, signal=${String(child.signalCode)}).\n${output.join('')}`
        );
      }
    });

    const close = async (): Promise<void> => {
      intentionallyClosing = true;
      if (contextTracePending && tracePath) {
        contextTracePending = false;
        const saved = await savePackagedContextTrace(context, tracePath).catch((error) => {
          record('context-trace-error', { error: String(error) });
          return false;
        });
        record('context-trace-finished', { path: tracePath, saved });
      }
      if (browser)
        await closePackagedSession(browser, page, child, mainDebugPort, record, ownedGeneration);
      browser = null;
    };
    const app = {
      firstWindow: async () => page,
      process: () => child,
      close,
      evaluate: async () => {
        throw new Error('Packaged CDP sessions do not expose Electron main-process evaluation');
      },
    } as unknown as ElectronApplication;

    return {
      app,
      page,
      debugPort: cdpPort,
      mainDebugPort,
      evaluateMain: (expression) => evaluateNodeInspector(mainDebugPort, expression),
      mainOutput: () => output.join(''),
    };
  } catch (error) {
    const deadline = Date.now() + 2_000 + 2_000;
    const observation = observeChildProcessClose(child, ownedGeneration?.stdio ?? child.stdio);
    try {
      if (ownedGeneration?.main) await signalObservedGenerationGroups(ownedGeneration, 'SIGTERM');
      else child.kill('SIGTERM');
      await observation.wait(2_000);
      if (ownedGeneration?.main) await signalObservedGenerationGroups(ownedGeneration, 'SIGKILL');
      else if (!observation.hasClosed()) child.kill('SIGKILL');
      const remaining = Math.max(0, deadline - Date.now());
      if (!(await observation.wait(remaining)))
        throw new Error('Packaged startup cleanup did not observe child close and stdio release.');
      if (ownedGeneration)
        await waitForE2eElectronGenerationRelease(ownedGeneration, {
          releaseTimeoutMs: Math.max(0, deadline - Date.now()),
          timeoutMs: Math.max(1, Math.min(2_000, deadline - Date.now())),
        });
    } catch (cleanupError) {
      record('startup-cleanup-error', { error: String(cleanupError).slice(0, 1000) });
      console.error('[packaged-electron-cdp] startup cleanup failed', cleanupError);
    } finally {
      if (observation.hasClosed()) observation.dispose();
      if (browser)
        await settleWithin(
          browser.close().catch((closeError) => {
            record('browser-close-error', { error: String(closeError).slice(0, 1000) });
          }),
          2_000
        );
    }
    throw error;
  }
}
