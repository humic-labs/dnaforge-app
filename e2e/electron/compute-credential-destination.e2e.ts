// @electron-lane linux
import { test, expect } from './electron-fixtures';
import { build } from 'esbuild';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { jsonAttachment } from '../helpers/test-attachments';

const protectedNames = [
  'x-dnaforge-compute-credential',
  'x-dnaforge-session',
  'x-dnaforge-operation-authority',
  'x-dnaforge-native-document-authority',
];
type Capture = { endpoint: string; path: string; headers: IncomingHttpHeaders };

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected owned TCP endpoint');
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
}

function assertNoProtectedHeaders(capture: Capture): void {
  for (const name of protectedNames)
    expect(capture.headers[name], `${capture.endpoint}${capture.path} ${name}`).toBeUndefined();
}

test('trusted Electron image, fetch and redirect hops enforce compute destination authority', async ({
  electronApp: app,
  page,
}, info) => {
  const captures: Capture[] = [];
  let foreignUrl = '';
  const servers = ['sidecar', 'foreign'].map((endpoint) =>
    createServer((request, response) => {
      const path = request.url ?? '/';
      captures.push({ endpoint, path, headers: request.headers });
      response.setHeader('Access-Control-Allow-Origin', '*');
      response.setHeader('Access-Control-Allow-Headers', '*');
      response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      response.setHeader('Cache-Control', 'no-store');
      if (path.startsWith('/compute/tamarind/redirect')) {
        const target =
          new URL(path, 'http://fixture').searchParams.get('target') ?? '/compute/tamarind/status';
        response.writeHead(302, { Location: `${foreignUrl}${target}` });
        response.end();
      } else if (path === '/fixture') {
        response.setHeader('Content-Type', 'text/html');
        response.end(
          '<!doctype html><html><body><h1>Compute credential boundary</h1><div id="images"></div></body></html>'
        );
      } else {
        response.setHeader('Content-Type', 'image/svg+xml');
        response.end(
          '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="blue"/></svg>'
        );
      }
    })
  );
  const sidecarServer = servers[0];
  const foreignServer = servers[1];
  const results: Array<{ case: string; status: string }> = [];
  try {
    const sidecarUrl = await listen(sidecarServer);
    foreignUrl = await listen(foreignServer);
    const fixturePath = info.outputPath('credential-boundary-main.cjs');
    await mkdir(info.outputDir, { recursive: true });
    await build({
      entryPoints: [resolve(__dirname, 'fixtures/compute-credential-boundary-main.ts')],
      outfile: fixturePath,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
      sourcemap: 'inline',
    });
    const browserWindow = await app.browserWindow(page);
    const webContentsId = await browserWindow.evaluate((window) => window.webContents.id);
    const fixtureHandle = await app.evaluateHandle(
      (_electron, input) => {
        const requireFromMain = process.getBuiltinModule('module').createRequire(process.execPath);
        const fixture: typeof import('./fixtures/compute-credential-boundary-main') =
          requireFromMain(input.fixturePath);
        return fixture.installCredentialBoundaryFixture(input.sidecarUrl, input.webContentsId);
      },
      { fixturePath, sidecarUrl, webContentsId }
    );
    const request = async (url: string, mode: 'fetch' | 'image') =>
      page.evaluate(
        async ({ url, mode }) => {
          if (mode === 'fetch') {
            try {
              const response = await fetch(url);
              await response.text();
              return response.ok ? 'loaded' : 'failed';
            } catch {
              return 'failed';
            }
          }
          return new Promise<string>((resolve) => {
            const img = document.createElement('img');
            img.onload = () => resolve('loaded');
            img.onerror = () => resolve('failed');
            img.src = url;
            document.body.append(img);
          });
        },
        { url, mode }
      );
    for (const mode of ['fetch', 'image'] as const) {
      for (const destination of [
        'foreign',
        'sidecar',
        'redirect-compute',
        'redirect-image',
      ] as const) {
        const tag = `${mode}-${destination}`;
        const target =
          destination === 'redirect-image'
            ? `/image.svg?case=${tag}`
            : `/compute/tamarind/status?case=${tag}`;
        const url = destination.startsWith('redirect')
          ? `${sidecarUrl}/compute/tamarind/redirect?target=${encodeURIComponent(target)}`
          : `${destination === 'sidecar' ? sidecarUrl : foreignUrl}${target}`;
        const readsBefore = await fixtureHandle.evaluate((fixture) => fixture.reads.length);
        const capturesBefore = captures.length;
        const status = await request(url, mode);
        const blockedByRenderer = mode === 'image';
        expect(await fixtureHandle.evaluate((fixture) => fixture.reads.length)).toBe(
          readsBefore + (blockedByRenderer || destination === 'foreign' ? 0 : 1)
        );
        results.push({ case: tag, status });
        if (blockedByRenderer) {
          expect(status).toBe('failed');
          expect(captures.slice(capturesBefore)).toEqual([]);
          continue;
        }
        expect(status).toBe('loaded');
        const final = captures.filter((row) => row.path === target).at(-1);
        expect(final).toBeDefined();
        if (!final) throw new Error(`No request captured for ${tag}`);
        if (destination === 'sidecar') {
          expect(final.headers['x-dnaforge-compute-credential']).toBe(
            'nonfunctional-compute-sentinel'
          );
          expect(final.headers['x-dnaforge-session']).toBe('nonfunctional-session-sentinel');
        } else assertNoProtectedHeaders(final);
      }
    }
    for (const loss of ['restart', 'owner'] as const) {
      await fixtureHandle.evaluate((fixture) => fixture.delayNextRead());
      const before = await fixtureHandle.evaluate((fixture) => fixture.reads.length);
      const path = `/compute/tamarind/status?case=delayed-${loss}`;
      const pending = request(`${sidecarUrl}${path}`, 'fetch');
      await expect
        .poll(() => fixtureHandle.evaluate((fixture) => fixture.reads.length))
        .toBe(before + 1);
      await fixtureHandle.evaluate((fixture, loss) => {
        if (loss === 'restart') fixture.restart();
        else fixture.revokeOwner();
        fixture.releaseRead();
      }, loss);
      expect(await pending).toBe('failed');
      expect(captures.some((row) => row.path === path)).toBe(false);
      results.push({ case: `delayed-${loss}`, status: 'canceled-before-network' });
      await fixtureHandle.evaluate((fixture) => fixture.restore());
    }
    await fixtureHandle.evaluate((fixture) => fixture.revokeOwner());
    const untrustedPath = '/compute/tamarind/status?case=untrusted';
    const before = await fixtureHandle.evaluate((fixture) => fixture.reads.length);
    expect(await request(`${sidecarUrl}${untrustedPath}`, 'fetch')).toBe('loaded');
    const untrusted = captures.find((row) => row.path === untrustedPath);
    if (!untrusted) throw new Error('Untrusted control did not reach owned endpoint');
    assertNoProtectedHeaders(untrusted);
    expect(await fixtureHandle.evaluate((fixture) => fixture.reads.length)).toBe(before);
    results.push({ case: 'untrusted', status: 'zero-secret-zero-lookup' });
    await info.attach(
      'credential-boundary-result',
      jsonAttachment(
        {
          results,
          captures: captures.map(({ endpoint, path, headers }) => ({
            endpoint,
            path,
            protectedHeaderPresence: Object.fromEntries(
              protectedNames.map((name) => [name, headers[name] !== undefined])
            ),
          })),
        },
        2
      )
    );
    await page.screenshot({ path: info.outputPath('sentinel-renderer.png') });
    await fixtureHandle.dispose();
  } finally {
    await Promise.all(servers.filter((server) => server.listening).map(close));
  }
});
