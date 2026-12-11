import type { ElectronApplication, Page } from '@playwright/test';

const appsByPage = new WeakMap<Page, ElectronApplication>();

export function rememberElectronPage(page: Page, app: ElectronApplication): void {
  appsByPage.set(page, app);
}

const RELAYED_ANTHROPIC_KEY = 'sk-ant-e2e-relayed-provider-request';

/**
 * Direct API chat turns run in Electron main, so a spec's renderer `window.fetch` mock
 * never sees their provider requests. Main now sends Anthropic requests through the
 * renderer's fetch, where that mock answers. Main also gets a development key from its
 * environment instead of the OS keychain.
 */
export async function relayMainProviderRequestsToRenderer(page: Page): Promise<void> {
  const app = appsByPage.get(page);
  if (!app) throw new Error('The provider relay needs a window opened by the Electron fixtures.');
  await app.evaluate(
    ({ BrowserWindow, webContents }, { rendererUrl, apiKey }) => {
      const owner = BrowserWindow.getAllWindows().find(
        (window) => !window.isDestroyed() && window.webContents.getURL() === rendererUrl
      );
      if (!owner) throw new Error(`No Electron window shows ${rendererUrl}.`);
      process.env.VITE_DNAFORGE_ENABLE_DEV_AI_ENV_KEYS = '1';
      process.env.WAYPOINT_DEV_ANTHROPIC_API_KEY = apiKey;
      const scope = globalThis as typeof globalThis & {
        __e2eProviderRelay?: { webContentsId: number };
      };
      if (scope.__e2eProviderRelay) {
        scope.__e2eProviderRelay.webContentsId = owner.webContents.id;
        return;
      }
      const relay = { webContentsId: owner.webContents.id };
      scope.__e2eProviderRelay = relay;
      const mainFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        if (new URL(request.url).hostname !== 'api.anthropic.com') return mainFetch(input, init);
        const contents = webContents.fromId(relay.webContentsId);
        if (!contents || contents.isDestroyed()) {
          throw new Error('The renderer that answers provider requests is gone.');
        }
        const forwarded = {
          url: request.url,
          method: request.method,
          headers: Object.fromEntries(request.headers),
          body: request.method === 'GET' ? undefined : await request.text(),
        };
        const reply = (await contents.executeJavaScript(
          `(async (request) => {
            const response = await window.fetch(request.url, request);
            return {
              status: response.status,
              headers: Object.fromEntries(response.headers),
              body: await response.text(),
            };
          })(${JSON.stringify(forwarded)})`
        )) as { status: number; headers: Record<string, string>; body: string };
        return new Response(reply.body, { status: reply.status, headers: reply.headers });
      };
    },
    { rendererUrl: page.url(), apiKey: RELAYED_ANTHROPIC_KEY }
  );
}
