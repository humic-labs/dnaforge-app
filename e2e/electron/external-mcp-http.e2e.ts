// @electron-lane linux
import { request as httpRequest } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, test, type ElectronApplication } from '@playwright/test';

import {
  assertFixtureLaunchCustody,
  captureElectronRuntimeDiagnostics,
  closeAndVerifyExited,
  launchFixtureElectron,
  registerElectronBootDiagnostics,
} from './electron-fixtures';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
} from './fixtures/webgl-electron';
import { e2eSessionToken } from './fixtures/session-token';
import { listAllTools } from './helpers/mcp-tool-list';

async function launchExternalMcpApp(
  userData: string,
  runtimeRoot: string
): Promise<ElectronApplication> {
  assertFixtureLaunchCustody();
  const app = await launchFixtureElectron(userData, {
    args: [
      ELECTRON_MAIN,
      `--user-data-dir=${userData}`,
      '--e2e',
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    env: { ...createWebGLElectronEnv(), DNAFORGE_OPERATION_RUNTIME_DIR: runtimeRoot },
    timeout: 30_000,
  });
  registerElectronBootDiagnostics(app, userData);
  return app;
}

async function cleanupExternalMcpApp(
  app: ElectronApplication | null,
  userData: string
): Promise<void> {
  if (app) await closeAndVerifyExited(app);
  assertFixtureLaunchCustody();
  await cleanupWebGLElectron(null, userData);
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

interface SidecarConnection {
  url: string;
  operation_token: string;
}

function sidecarConnection(runtimeRoot: string): SidecarConnection | null {
  const [name] = readdirSync(runtimeRoot).filter((entry) => entry.endsWith('.connection.json'));
  if (!name) return null;
  return JSON.parse(readFileSync(join(runtimeRoot, name), 'utf8')) as SidecarConnection;
}

function sidecarUrl(runtimeRoot: string): string | null {
  return sidecarConnection(runtimeRoot)?.url ?? null;
}

function humanGrantHeaders(runtimeRoot: string): Record<string, string> {
  const connection = sidecarConnection(runtimeRoot);
  if (!connection?.operation_token)
    throw new Error('The app connection has no human operation authority.');
  return {
    'Content-Type': 'application/json',
    'X-DNAForge-Session': e2eSessionToken(),
    'X-DNAForge-Operation-Authority': connection.operation_token,
  };
}

test.describe('MCP over HTTP', () => {
  test.describe.configure({ retries: 0 });
  test.setTimeout(3 * 60_000);

  // eslint-disable-next-line no-empty-pattern
  test('@tripwire custom HTTP access works without an agent setup section in Settings', async ({}) => {
    const userData = createWebGLUserData('external-mcp-http', { sidecarMode: 'isolated' });
    const runtimeRoot = join(userData, 'operation-runtime');
    mkdirSync(runtimeRoot, { recursive: true, mode: 0o700 });
    let app: ElectronApplication | null = null;
    let client: Client | null = null;

    try {
      app = await launchExternalMcpApp(userData, runtimeRoot);
      const page = await app.firstWindow();

      await expect.poll(() => sidecarUrl(runtimeRoot), { timeout: 60_000 }).not.toBeNull();
      const sidecar = sidecarUrl(runtimeRoot) as string;
      const created = await fetch(`${sidecar}/agent-grants/api-keys`, {
        method: 'POST',
        headers: humanGrantHeaders(runtimeRoot),
        body: JSON.stringify({
          label: 'HTTP MCP e2e',
          scopes: ['read-workspace', 'manage-agent-access'],
        }),
      });
      expect(created.status).toBe(200);
      const apiKey = ((await created.json()) as { apiKey: string }).apiKey;

      await page.getByTestId('settings-button').click();
      await page.getByTestId('settings-nav-ai').click();
      await expect(page.getByTestId('settings-ai-host')).toBeVisible();
      await expect(page.getByTestId('settings-ai-tool-access')).toBeVisible();
      await expect(page.getByTestId('settings-ai-connect-agents')).toHaveCount(0);
      await expect(page.getByTestId('connect-by-url')).toHaveCount(0);
      await expect(page.getByText('Advanced connection options', { exact: true })).toHaveCount(0);

      const manager = new Client({ name: 'dnaforge-http-manager', version: '1' });
      await manager.connect(
        new StreamableHTTPClientTransport(new URL(`${sidecar}/mcp`), {
          requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
        })
      );
      const port = await freePort();
      const configured = await manager.callTool({
        name: 'configure_external_agent_access',
        arguments: { urlAccessEnabled: true, port },
      });
      expect(configured.isError, JSON.stringify(configured)).not.toBe(true);
      const url = `http://127.0.0.1:${port}/mcp`;

      client = new Client({ name: 'e2e2957-http-e2e', version: '1.0.0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
        })
      );
      const tools = (await listAllTools(client)).tools.map((tool) => tool.name);
      expect(tools).toContain('get_workspace');
      const workspace = await client.callTool({ name: 'get_workspace', arguments: {} });
      expect(workspace.isError, JSON.stringify(workspace)).not.toBe(true);
      await client.close();
      client = null;

      const initialize = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'refused', version: '1' },
        },
      });
      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      };
      expect((await fetch(url, { method: 'POST', headers, body: initialize })).status).toBe(401);
      const fromPage = await fetch(url, {
        method: 'POST',
        headers: { ...headers, Authorization: `Bearer ${apiKey}`, Origin: 'https://evil.example' },
        body: initialize,
      });
      expect(fromPage.status).toBe(403);

      const off = await manager.callTool({
        name: 'configure_external_agent_access',
        arguments: { urlAccessEnabled: false },
      });
      expect(off.isError, JSON.stringify(off)).not.toBe(true);
      await expect(fetch(url, { method: 'POST', headers, body: initialize })).rejects.toThrow();
      await manager.close();

      await closeAndVerifyExited(app);
      app = null;
    } catch (error) {
      if (app) console.error(captureElectronRuntimeDiagnostics(app));
      throw error;
    } finally {
      await client?.close().catch(() => undefined);
      await cleanupExternalMcpApp(app, userData);
    }
  });

  // eslint-disable-next-line no-empty-pattern
  test('@tripwire an agent with the access scope sets up the address over MCP', async ({}) => {
    const userData = createWebGLUserData('external-mcp-agent-setup', { sidecarMode: 'isolated' });
    const runtimeRoot = join(userData, 'operation-runtime');
    mkdirSync(runtimeRoot, { recursive: true, mode: 0o700 });
    let app: ElectronApplication | null = null;
    const clients: Client[] = [];

    try {
      app = await launchExternalMcpApp(userData, runtimeRoot);
      await app.firstWindow();
      await expect.poll(() => sidecarUrl(runtimeRoot), { timeout: 60_000 }).not.toBeNull();
      const sidecar = sidecarUrl(runtimeRoot) as string;
      const mint = async (label: string, scopes: string[]) => {
        const created = await fetch(`${sidecar}/agent-grants/api-keys`, {
          method: 'POST',
          headers: humanGrantHeaders(runtimeRoot),
          body: JSON.stringify({ label, scopes }),
        });
        expect(created.status).toBe(200);
        return ((await created.json()) as { apiKey: string }).apiKey;
      };
      const manager = await mint('Setup agent', ['read-workspace', 'manage-agent-access']);
      const reader = await mint('Reader agent', ['read-workspace']);
      const connect = async (url: string, key: string) => {
        const client = new Client({ name: 'e2e2957-agent-setup', version: '1.0.0' });
        await client.connect(
          new StreamableHTTPClientTransport(new URL(url), {
            requestInit: { headers: { Authorization: `Bearer ${key}` } },
          })
        );
        clients.push(client);
        return client;
      };
      const structured = (result: unknown) =>
        (result as { structuredContent: { result: Record<string, unknown> } }).structuredContent
          .result;

      const agent = await connect(`${sidecar}/mcp`, manager);
      const before = structured(
        await agent.callTool({ name: 'get_external_agent_access', arguments: {} })
      );
      expect(before.urlAccess).toMatchObject({ enabled: false, state: 'off' });

      const port = await freePort();
      const configured = await agent.callTool({
        name: 'configure_external_agent_access',
        arguments: { urlAccessEnabled: true, port, allowedHosts: ['relay.example'] },
      });
      expect(configured.isError, JSON.stringify(configured)).not.toBe(true);
      const url = `http://127.0.0.1:${port}/mcp`;
      expect(structured(configured).urlAccess).toMatchObject({
        state: 'listening',
        url,
        allowedHosts: ['relay.example'],
      });

      const unscoped = await connect(`${sidecar}/mcp`, reader);
      const refused = await unscoped.callTool({
        name: 'configure_external_agent_access',
        arguments: { urlAccessEnabled: false },
      });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused)).toContain('INSUFFICIENT_SCOPE');

      const viaFixed = await connect(url, reader);
      expect((await listAllTools(viaFixed)).tools.map((tool) => tool.name)).toContain(
        'get_workspace'
      );
      expect(await initializeStatus(port, 'relay.example', reader)).toBe(200);
      expect(await initializeStatus(port, 'unknown.example', reader)).toBe(421);

      const current = structured(
        await agent.callTool({ name: 'get_external_agent_access', arguments: {} })
      );
      expect(current.urlAccess).toMatchObject({
        state: 'listening',
        allowedHosts: ['relay.example'],
      });

      const off = await agent.callTool({
        name: 'configure_external_agent_access',
        arguments: { urlAccessEnabled: false },
      });
      expect(structured(off).urlAccess).toMatchObject({ state: 'off' });
      await expect(initializeStatus(port, '127.0.0.1', reader)).rejects.toThrow();

      await closeAndVerifyExited(app);
      app = null;
    } catch (error) {
      if (app) console.error(captureElectronRuntimeDiagnostics(app));
      throw error;
    } finally {
      for (const client of clients) await client.close().catch(() => undefined);
      await cleanupExternalMcpApp(app, userData);
    }
  });
});

function initializeStatus(port: number, host: string, key: string): Promise<number> {
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'relay-check', version: '1' },
    },
  });
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          Host: `${host}:${port}`,
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      }
    );
    req.on('error', reject);
    req.end(body);
  });
}
