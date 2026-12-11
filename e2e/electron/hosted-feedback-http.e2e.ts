// @electron-lane linux

import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { test, expect } from './electron-fixtures';
import { jsonAttachment, pngAttachment } from '../helpers/test-attachments';

interface HostedObservation {
  method: string;
  path: string;
  payload?: {
    message: string;
    submission_id: string;
  };
}

interface HostedFixture {
  url: string;
  requests: HostedObservation[];
  diagnostics(): { output: string; recentRequests: string[] };
  close(): Promise<void>;
}

const HOSTED_BUILD_BUDGET_MS = 480_000;

async function startHostedFixture(): Promise<HostedFixture> {
  const requests: HostedObservation[] = [];
  const program = `
    import { build, preview } from 'vite';
    import { execFileSync } from 'node:child_process';
    import { createHash } from 'node:crypto';
    import { existsSync, readFileSync } from 'node:fs';
    import { mkdtemp, rm } from 'node:fs/promises';
    import { tmpdir } from 'node:os';
    import { join, resolve, sep } from 'node:path';
    const preparedDirectory = resolve('out/hosted-feedback-proof');
    const marker = join(preparedDirectory, 'ready.json');
    const prepared = existsSync(marker);
    if (prepared) {
      const manifest = JSON.parse(readFileSync(marker, 'utf8'));
      const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { encoding: 'utf8' }).trim();
      if (dirty || manifest.schema !== 'dnaforge.hosted-feedback-renderer.v1' || manifest.sourceCommit !== sourceCommit || !Array.isArray(manifest.files) || !manifest.files.some((file) => file.path === 'hosted.html') || !manifest.files.some((file) => file.path.endsWith('.js'))) {
        throw new Error('Hosted feedback preparation does not match current source');
      }
      for (const file of manifest.files) {
        const target = resolve(preparedDirectory, file.path);
        if (!target.startsWith(preparedDirectory + sep) || file.path === 'ready.json' || createHash('sha256').update(readFileSync(target)).digest('hex') !== file.sha256) {
          throw new Error('Hosted feedback prepared bytes do not match their manifest');
        }
      }
    }
    const outDir = prepared ? preparedDirectory : await mkdtemp(join(tmpdir(), 'e2e3976-hosted-feedback-'));
    const account = {
      id: 'b37f7cb1-5a03-4901-8ff9-a09b4103d27b',
      email: 'hosted-controls@example.invalid',
      displayName: 'Hosted control review',
    };
    let feedbackCount = 0;
    if (!prepared) {
      await build({
        configFile: 'vite.renderer.config.ts',
        mode: 'hosted',
        build: { outDir, emptyOutDir: true },
      });
    }
    const server = await preview({
      configFile: 'vite.renderer.config.ts',
      mode: 'hosted',
      build: { outDir },
      preview: { host: '127.0.0.1', port: 0, strictPort: true },
      plugins: [{
        name: 'hosted-controls-http-fixture',
        configurePreviewServer(server) {
          const servicePrefixes = Object.keys(server.config.preview.proxy ?? {});
          server.middlewares.use(async (request, response, next) => {
            const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
            process.send({ requestPath: pathname });
            if (!servicePrefixes.some((prefix) => pathname.startsWith(prefix))) return next();
            const observation = { method: request.method, path: pathname };
            const send = (value, status = 200) => {
              response.statusCode = status;
              response.setHeader('Content-Type', 'application/json');
              response.setHeader('Cache-Control', 'no-store');
              response.end(JSON.stringify(value));
              process.send({ observation });
            };
            if (pathname === '/api/hosted-workspaces' && request.method === 'GET') {
              return send({ account, workspaces: [] });
            }
            if (pathname === '/api/telemetry/hosted-startup' && request.method === 'POST') {
              for await (const chunk of request) {}
              return send({ ok: true });
            }
            if (pathname === '/v1/hosted/route-availability' && request.method === 'GET') {
              return send({ available: false, reason: 'gateway_not_ready' });
            }
            if (pathname === '/api/feedback' && request.method === 'GET') {
              return send({ protocol: 'dnaforge.feedback.v1' });
            }
            if (pathname === '/api/feedback' && request.method === 'POST') {
              let body = '';
              for await (const chunk of request) body += chunk.toString();
              observation.payload = JSON.parse(body);
              feedbackCount += 1;
              return send({ submission_id: feedbackCount === 1
                ? 'mismatched-receipt' : observation.payload.submission_id });
            }
            send({ error: 'CONTROLLED_FIXTURE_ROUTE_UNDEFINED' }, 404);
          });
        },
      }],
    });
    const address = server.httpServer.address();
    process.send({ url: 'http://127.0.0.1:' + address.port });
    let stopping;
    const stop = () => stopping ??= (async () => {
      await new Promise((accept, reject) => server.httpServer.close((error) => error ? reject(error) : accept()));
      if (!prepared) await rm(outDir, { recursive: true, force: true });
      if (process.connected) process.disconnect();
    })();
    process.on('message', async (message) => {
      if (message !== 'close') return;
      await stop();
    });
    process.on('SIGTERM', async () => {
      await stop();
    });
  `;
  const child: ChildProcess = spawn(
    process.execPath,
    ['--max-old-space-size=4096', '--input-type=module', '-e', program],
    {
      cwd: resolve(process.cwd(), 'apps/desktop'),
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    }
  );
  let diagnostics = '';
  const recentRequests: string[] = [];
  const retain = (chunk: Buffer) => {
    diagnostics = (diagnostics + chunk.toString()).slice(-16_384);
  };
  child.stdout?.on('data', retain);
  child.stderr?.on('data', retain);
  child.on('message', (message: { observation?: HostedObservation; requestPath?: string }) => {
    if (message.observation) requests.push(message.observation);
    if (message.requestPath) {
      recentRequests.push(message.requestPath);
      if (recentRequests.length > 128) recentRequests.shift();
    }
  });
  try {
    const url = await new Promise<string>((accept, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Hosted fixture did not build and listen: ${diagnostics}`)),
        HOSTED_BUILD_BUDGET_MS
      );
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Hosted fixture exited ${code}: ${diagnostics}`));
      });
      child.on('message', (message: { url?: string }) => {
        if (message.url) {
          clearTimeout(timer);
          accept(message.url);
        }
      });
    });
    return {
      url,
      requests,
      diagnostics: () => ({ output: diagnostics, recentRequests }),
      async close() {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = new Promise<void>((accept) => child.once('exit', () => accept()));
        child.send('close');
        const timer = setTimeout(() => child.kill('SIGTERM'), 5_000);
        try {
          await exited;
        } finally {
          clearTimeout(timer);
        }
      },
    };
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    throw error;
  }
}

let fixture: HostedFixture;
test.beforeAll(async () => {
  test.setTimeout(HOSTED_BUILD_BUDGET_MS);
  fixture = await startHostedFixture();
});
test.afterAll(async () => {
  await fixture?.close();
});

type RestoreHostedFeedbackWindows = { restoreHostedFeedbackWindows?: () => void };

test.beforeEach(async ({ electronApp }) => {
  await electronApp.evaluate(({ app, BrowserWindow }, origin) => {
    if (process.platform !== 'linux' || process.env.WAYPOINT_PACKAGED_E2E_SHOW_WINDOW !== '1')
      return;
    type Window = InstanceType<typeof BrowserWindow>;
    const hidden = new Set<Window>();
    const listeners = new Map<Window, () => void>();
    const configure = (window: Window) => {
      const isTarget = () => window.webContents.getURL().startsWith(`${origin}/`);
      const hide = (shown: boolean) => {
        if (isTarget()) return;
        if (shown || window.isVisible()) hidden.add(window);
        window.hide();
      };
      const keepHidden = () => hide(true);
      listeners.set(window, keepHidden);
      window.on('show', keepHidden);
      window.webContents.on('did-navigate', () => {
        if (isTarget()) window.showInactive();
      });
      hide(false);
    };
    const onCreated = (_event: unknown, window: Window) => configure(window);
    BrowserWindow.getAllWindows().forEach(configure);
    app.on('browser-window-created', onCreated);
    // Fixture teardown screenshots every open window; show the ones hidden here so they paint.
    (globalThis as RestoreHostedFeedbackWindows).restoreHostedFeedbackWindows = () => {
      app.off('browser-window-created', onCreated);
      for (const [window, keepHidden] of listeners) {
        if (window.isDestroyed()) continue;
        window.off('show', keepHidden);
        if (hidden.has(window)) window.showInactive();
      }
    };
  }, fixture.url);
});

test.afterEach(async ({ electronApp }) => {
  await electronApp.evaluate(() =>
    (globalThis as RestoreHostedFeedbackWindows).restoreHostedFeedbackWindows?.()
  );
});

test('hosted feedback uses HTTP receipts and preserves its draft until accepted', async ({
  electronApp,
}, testInfo) => {
  let windowId: number | undefined;
  const navigation: string[] = [];
  const pendingRequests = new Set<string>();
  const responseCounts: Record<string, number> = {};
  try {
    const partition = `e2e3976-hosted-controls-${randomUUID()}`;
    const pendingWindow = electronApp.waitForEvent('window', async (candidate) => {
      const window = await electronApp.browserWindow(candidate);
      const id = await window.evaluate((window) => window.id);
      return electronApp.evaluate(
        ({ BrowserWindow, session }, { id, partition }) =>
          BrowserWindow.fromId(id)?.webContents.session === session.fromPartition(partition),
        { id, partition }
      );
    });
    windowId = await electronApp.evaluate(async ({ BrowserWindow }, partition) => {
      const window = new BrowserWindow({
        width: 1280,
        height: 900,
        show: process.platform === 'linux' && process.env.WAYPOINT_PACKAGED_E2E_SHOW_WINDOW === '1',
        webPreferences: {
          partition,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      });
      await window.loadURL('about:blank');
      return window.id;
    }, partition);
    const page = await pendingWindow;
    page.on('framenavigated', (frame) => navigation.push(frame.url()));
    page.on('request', (request) => pendingRequests.add(new URL(request.url()).pathname));
    page.on('requestfinished', (request) =>
      pendingRequests.delete(new URL(request.url()).pathname)
    );
    page.on('requestfailed', (request) => pendingRequests.delete(new URL(request.url()).pathname));
    const pageErrors: string[] = [];
    const unexpectedRequests: string[] = [];
    const failedResponses: Array<{ path: string; status: number }> = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('response', (response) => {
      responseCounts[response.status()] = (responseCounts[response.status()] ?? 0) + 1;
      if (response.status() >= 400) {
        failedResponses.push({ path: new URL(response.url()).pathname, status: response.status() });
      }
    });
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === fixture.url || ['data:', 'blob:'].includes(url.protocol)) {
        await route.continue();
      } else {
        unexpectedRequests.push(url.origin + url.pathname);
        await route.abort('blockedbyclient');
      }
    });
    await page.goto(`${fixture.url}/hosted.html`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('hosted-dnaforge-app')).toBeVisible();
    expect(await page.evaluate(() => 'electronAPI' in window)).toBe(false);
    await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
    const draft = 'E2E3976 controlled HTTP feedback. No external submission.';
    const input = page.getByRole('textbox', { name: 'Feedback message' });
    await input.fill(draft);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByTestId('feedback-status')).toContainText(
      'Receipt could not be confirmed'
    );
    await expect(input).toHaveValue(draft);
    await testInfo.attach('mismatched-receipt-draft', pngAttachment(await page.screenshot()));
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(input).toBeHidden();
    await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
    await expect(input).toHaveValue('');
    const feedbackPosts = fixture.requests.filter(
      (request) => request.path === '/api/feedback' && request.method === 'POST'
    );
    expect(feedbackPosts).toHaveLength(2);
    expect(feedbackPosts[0].payload?.message).toBe(draft);
    expect(feedbackPosts[0].payload?.submission_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(feedbackPosts[1].payload?.submission_id).toBe(feedbackPosts[0].payload?.submission_id);
    expect(
      fixture.requests.filter(
        (request) => request.path === '/api/feedback' && request.method === 'GET'
      )
    ).toHaveLength(2);
    expect(unexpectedRequests).toEqual([]);
    expect(failedResponses).toEqual([]);
    expect(pageErrors).toEqual([]);
    await testInfo.attach('actual-http-receipts', jsonAttachment(fixture.requests, 2));
  } finally {
    await testInfo.attach(
      'hosted-fixture-diagnostics',
      jsonAttachment(
        {
          ...fixture.diagnostics(),
          navigation,
          pendingRequests: [...pendingRequests],
          responseCounts,
        },
        2
      )
    );
    if (windowId !== undefined) {
      await electronApp.evaluate(
        ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(),
        windowId
      );
    }
  }
});
