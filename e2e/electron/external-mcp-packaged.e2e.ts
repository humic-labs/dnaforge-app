// @electron-lane manual: runs against a packaged app build named by WAYPOINT_APP_PATH
import { expect, test } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { writeTelemetrySuppressionFence } from '@waypoint/analytics-policy/telemetry-suppression-fence';
import { createTestWorkspace } from './fixtures/git-workspace';
import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';
import { listAllTools } from './helpers/mcp-tool-list';

const appPath = process.env.WAYPOINT_APP_PATH ? resolve(process.env.WAYPOINT_APP_PATH) : null;
const PUBLIC_SEQUENCE_URL =
  'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=nuccore&id=J01749.1&rettype=gb&retmode=text';

test.skip(process.platform !== 'darwin', 'This packaged qualification requires macOS.');
if (process.platform === 'darwin' && !appPath) throw new Error('WAYPOINT_APP_PATH is required.');

type PackagedSession = Awaited<ReturnType<typeof launchPackagedElectronOverCdp>>;
type RuntimeReceipt = {
  url: string;
  owner_instance: string;
  mcp_stdio: boolean;
  scope_id: string;
  pid: number;
};

test('an external MCP client discovers, binds, imports, refuses excess scope, and survives restart', async () => {
  test.setTimeout(240_000);
  if (!appPath) throw new Error('WAYPOINT_APP_PATH is required.');
  const parent = join(homedir(), '.waypoint-test');
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, 'e2e1397-external-mcp-'));
  const workspace = createTestWorkspace({ name: 'e2e1397-external-mcp' });
  const otherWorkspace = createTestWorkspace({ name: 'e2e1397-external-mcp-other' });
  const userData = join(root, 'profile');
  const otherUserData = join(root, 'other-profile');
  const registry = join(root, 'operation-runtimes');
  const controlDb = join(userData, 'sidecar-control-plane.sqlite3');
  const registrationLog = join(root, 'mcp-registration.jsonl');
  const fakeClient = join(root, 'fake-agent-client.cjs');
  const nativeProof = process.env.DNAFORGE_NATIVE_MCP_PROOF === '1';
  const installedCli = (name: string) => {
    const lookup = spawnSync('/usr/bin/which', ['-a', name], { encoding: 'utf8' });
    const path = lookup.stdout
      .trim()
      .split(/\r?\n/u)
      .find((entry) => !entry.includes('/node_modules/'));
    if (lookup.status !== 0 || !path) throw new Error(`${name} is required for native MCP proof`);
    return path;
  };
  const nativeClients = nativeProof
    ? {
        claude: installedCli('claude'),
        codex: installedCli('codex'),
        grok: installedCli('grok'),
        chatgpt: [
          '/Applications/ChatGPT.app/Contents/Resources/codex',
          join(homedir(), 'Applications', 'ChatGPT.app', 'Contents', 'Resources', 'codex'),
        ].find((path) => existsSync(path)),
      }
    : null;
  const clientHome = join(root, 'external-client-profile');
  const claudeDesktopConfig = join(
    clientHome,
    'Library',
    'Application Support',
    'Claude',
    'claude_desktop_config.json'
  );
  const cursorConfig = join(clientHome, '.cursor', 'mcp.json');
  await mkdir(join(clientHome, 'Library', 'Application Support', 'Claude'), { recursive: true });
  await mkdir(join(clientHome, '.cursor'));
  for (const name of ['.claude', '.codex', '.grok']) await mkdir(join(clientHome, name));
  await writeFile(
    join(clientHome, '.grok', 'config.toml'),
    '[compat.claude]\nmcps = false\n[compat.cursor]\nmcps = false\n'
  );
  await writeFile(
    cursorConfig,
    JSON.stringify({ preferences: { fixture: true }, mcpServers: { other: { command: 'other' } } })
  );
  await mkdir(userData);
  await mkdir(otherUserData);
  await mkdir(registry, { mode: 0o700 });
  await writeDeadRegistrations(registry, 80);
  await writeFile(join(userData, '.welcome-seen'), new Date().toISOString());
  await writeFile(join(otherUserData, '.welcome-seen'), new Date().toISOString());
  writeTelemetrySuppressionFence({
    userDataPath: userData,
    reason: 'packaged_validation_test',
    expiresAtMs: Date.now() + 60 * 60 * 1_000,
  });
  writeTelemetrySuppressionFence({
    userDataPath: otherUserData,
    reason: 'packaged_validation_test',
    expiresAtMs: Date.now() + 60 * 60 * 1_000,
  });
  await writeFakeAgentClient(fakeClient);

  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    DNAFORGE_OPERATION_RUNTIME_DIR: registry,
    DNAFORGE_EXTERNAL_MCP_CONFIG_HOME: clientHome,
    DNAFORGE_SIDECAR_DB_PATH: controlDb,
    DNAFORGE_CLAUDE_CODE_PATH: nativeClients?.claude ?? fakeClient,
    DNAFORGE_CODEX_PATH: nativeClients?.codex ?? fakeClient,
    DNAFORGE_GROK_PATH: nativeClients?.grok ?? fakeClient,
    DNAFORGE_MCP_REGISTRATION_LOG: registrationLog,
    DNAFORGE_OFFLINE_ANNOTATION: '1',
    ELECTRON_DISABLE_GPU: '1',
    NODE_ENV: 'test',
    WAYPOINT_TEST: '1',
  };
  const forbiddenExternalAuthority = [
    'DNAFORGE_API_URL',
    'VITE_API_URL',
    'API_PORT',
    'DESKTOP_DEV_PORT',
    'DNAFORGE_OPERATION_CONNECTION_FILE',
    'DNAFORGE_MCP_SESSION_TOKEN',
    'DNAFORGE_MCP_API_KEY',
    'DNAFORGE_MCP_AGENT_IDENTITY',
    'DNAFORGE_MCP_GRANT_CAPABILITIES',
    'DNAFORGE_RENDERER_BRIDGE_URL',
    'DNAFORGE_RENDERER_BRIDGE_TOKEN',
  ];
  for (const key of forbiddenExternalAuthority) delete environment[key];

  const executablePath = join(appPath, 'Contents', 'MacOS', 'DNAForge');
  const launcher = join(appPath, 'Contents', 'Resources', 'cli', 'dnaforge');
  const launch = {
    executablePath,
    args: [`--user-data-dir=${userData}`, `--workspace=${workspace.dir}`],
    env: environment,
    timeoutMs: 120_000,
  };
  const otherEnvironment = {
    ...environment,
    DNAFORGE_SIDECAR_DB_PATH: join(otherUserData, 'sidecar-control-plane.sqlite3'),
  };
  const otherLaunch = {
    executablePath,
    args: [`--user-data-dir=${otherUserData}`, `--workspace=${otherWorkspace.dir}`],
    env: otherEnvironment,
    timeoutMs: 120_000,
  };
  const externalEnvironment = stringEnvironment(environment);
  for (const key of forbiddenExternalAuthority) expect(externalEnvironment[key]).toBeUndefined();

  let app: PackagedSession | undefined;
  let otherApp: PackagedSession | undefined;
  let client: Client | undefined;
  try {
    app = await launchPackagedElectronOverCdp(launch);
    await expect(app.page.getByTestId('files-button')).toBeVisible({ timeout: 30_000 });
    const firstReceipt = await waitForOneRuntimeReceipt(registry);
    expect(firstReceipt.mcp_stdio).toBe(true);

    if (nativeClients) {
      const claudeConfig = join(clientHome, '.claude', '.claude.json');
      await expect.poll(async () => existsSync(claudeConfig), { timeout: 30_000 }).toBe(true);
      expect(JSON.parse(await readFile(claudeConfig, 'utf8')).mcpServers.dnaforge).toEqual({
        type: 'stdio',
        command: launcher,
        args: ['mcp'],
        env: {},
      });
      for (const name of ['codex', 'grok']) {
        const path = join(clientHome, `.${name}`, 'config.toml');
        await expect
          .poll(async () => existsSync(path) && (await readFile(path, 'utf8')).includes(launcher), {
            timeout: 30_000,
          })
          .toBe(true);
      }
    } else {
      await expect
        .poll(async () => registrationArguments(registrationLog), { timeout: 30_000 })
        .toEqual(
          expect.arrayContaining([
            ['mcp', 'add', '--scope', 'user', 'dnaforge', '--', launcher, 'mcp'],
            ['mcp', 'add', 'dnaforge', '--', launcher, 'mcp'],
          ])
        );
    }

    await expect.poll(async () => existsSync(claudeDesktopConfig), { timeout: 30_000 }).toBe(true);
    const desktopEntry = (
      JSON.parse(await readFile(claudeDesktopConfig, 'utf8')) as {
        mcpServers: { dnaforge: { command: string; args: string[] } };
      }
    ).mcpServers.dnaforge;
    expect(desktopEntry).toEqual({ command: launcher, args: ['mcp'] });
    expect(JSON.parse(await readFile(cursorConfig, 'utf8'))).toMatchObject({
      preferences: { fixture: true },
      mcpServers: { other: { command: 'other' }, dnaforge: desktopEntry },
    });
    client = new Client({ name: 'e2e1397-packaged-external-client', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: desktopEntry.command,
        args: desktopEntry.args,
        cwd: root,
        env: externalEnvironment,
      })
    );

    const tools = (await listAllTools(client)).tools;
    const workspaceTool = tools.find((tool) => tool.name === 'get_workspace');
    const importTool = tools.find((tool) => tool.name === 'import_sequence');
    expect(workspaceTool?.inputSchema).toMatchObject({ type: 'object', properties: {} });
    expect(importTool?.inputSchema).toMatchObject({
      type: 'object',
      properties: { source: { anyOf: expect.any(Array) } },
    });
    expect(JSON.stringify(importTool?.inputSchema)).toContain('local_file');
    expect(JSON.stringify(importTool?.inputSchema)).toContain('url');
    expect(tools.every((tool) => /^[A-Za-z0-9_-]{1,64}$/u.test(tool.name))).toBe(true);
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['operations_discover', 'compute_submit'])
    );
    const operations = await client.callTool({ name: 'operations_discover', arguments: {} });
    expect(operations.isError).toBe(true);
    expect(JSON.stringify(operations)).toContain('INSUFFICIENT_SCOPE');
    expect(JSON.stringify(operations)).toContain('operations.read');
    const changes = await callTool<{ folders?: Array<{ folder: string }>; folder?: string }>(
      client,
      'workspace_git_status',
      { includeLog: false, includeDiff: false }
    );
    const gitFolders = changes.folders ?? [changes];
    expect(gitFolders.length).toBeGreaterThan(0);
    expect(gitFolders.every((folder) => typeof folder.folder === 'string')).toBe(true);

    if (nativeClients) {
      const nativeEnvironment = {
        ...environment,
        CLAUDE_CONFIG_DIR: join(clientHome, '.claude'),
        CODEX_HOME: join(clientHome, '.codex'),
        GROK_HOME: join(clientHome, '.grok'),
        GROK_CLAUDE_MCPS_ENABLED: 'false',
        GROK_CURSOR_MCPS_ENABLED: 'false',
      };
      const claude = spawnSync(nativeClients.claude, ['mcp', 'get', 'dnaforge'], {
        env: nativeEnvironment,
        cwd: root,
        encoding: 'utf8',
        timeout: 30_000,
      });
      expect(claude.status, `${claude.stdout}\n${claude.stderr}`).toBe(0);
      expect(claude.stdout).toMatch(/Connected/iu);
      const codex = await codexMcpInventory(nativeClients.codex, nativeEnvironment, root);
      const registered = codex.data.find((server) => server.name === 'dnaforge');
      expect(Object.values(registered?.tools ?? {}).map((tool) => tool.name)).toContain(
        'get_workspace'
      );
      await writeFile(
        join(root, 'native-codex-inventory.json'),
        `${JSON.stringify(codex, null, 2)}\n`
      );
      if (nativeClients.chatgpt) {
        const chatgpt = await codexMcpInventory(nativeClients.chatgpt, nativeEnvironment, root);
        const registered = chatgpt.data.find((server) => server.name === 'dnaforge');
        expect(Object.values(registered?.tools ?? {}).map((tool) => tool.name)).toContain(
          'get_workspace'
        );
        await writeFile(
          join(root, 'native-chatgpt-engine-inventory.json'),
          `${JSON.stringify(chatgpt, null, 2)}\n`
        );
      }
      const grok = spawnSync(nativeClients.grok, ['mcp', 'doctor', 'dnaforge', '--json'], {
        env: nativeEnvironment,
        cwd: root,
        encoding: 'utf8',
        timeout: 30_000,
      });
      expect(grok.status, `${grok.stdout}\n${grok.stderr}`).toBe(0);
      const doctor = JSON.parse(grok.stdout) as {
        servers: Array<{
          name: string;
          healthy: boolean;
          checks: Array<{ label: string; passed: boolean }>;
        }>;
      };
      await writeFile(
        join(root, 'native-grok-doctor.json'),
        `${JSON.stringify(doctor, null, 2)}\n`
      );
      const diagnosed = doctor.servers.find((server) => server.name === 'dnaforge');
      expect(diagnosed?.healthy, grok.stdout).toBe(true);
      expect(
        diagnosed?.checks.some(
          (check) => check.passed && /^[1-9]\d* tools discovered$/iu.test(check.label)
        ),
        grok.stdout
      ).toBe(true);
    }

    const initialWorkspace = await callTool<{
      workspaceId: string;
      folders: Array<{ path: string }>;
    }>(client, 'get_workspace', {});
    expect(initialWorkspace.folders.map((folder) => resolve(folder.path))).toContain(
      resolve(workspace.dir)
    );
    expect(initialWorkspace.workspaceId).toContain(resolve(workspace.dir));

    const localImport = await callTool<{ imported: boolean; opened: boolean; name: string }>(
      client,
      'import_sequence',
      {
        source: { kind: 'local_file', path: workspace.gbFile },
        destinationFolder: `${basename(workspace.dir)}/imports`,
        name: 'mcp-local-import',
        label: 'MCP local import',
      }
    );
    expect(localImport).toMatchObject({ imported: true, opened: true });
    expect(existsSync(join(workspace.dir, 'imports', 'mcp-local-import'))).toBe(true);
    await expect.poll(() => activeTabLabels(client!)).toContain('mcp-local-import');

    const urlImport = await callTool<{ imported: boolean; opened: boolean }>(
      client,
      'import_sequence',
      {
        source: { kind: 'url', url: PUBLIC_SEQUENCE_URL },
        destinationFolder: `${basename(workspace.dir)}/imports`,
        name: 'mcp-url-import',
        label: 'MCP URL import',
      }
    );
    expect(urlImport).toMatchObject({ imported: true, opened: true });
    expect(existsSync(join(workspace.dir, 'imports', 'mcp-url-import'))).toBe(true);
    await expect.poll(() => activeTabLabels(client!)).toContain('mcp-url-import');

    const denied = await client.callTool({
      name: 'configure_primer_tm',
      arguments: { model: 'local' },
    });
    expect(denied.isError).toBe(true);
    expect(JSON.stringify(denied)).toContain('INSUFFICIENT_SCOPE');

    const beforeCrash = await waitForOneRuntimeReceipt(registry);
    process.kill(beforeCrash.pid, 'SIGKILL');
    await expect
      .poll(
        async () => {
          const receipts = await readRuntimeReceipts(registry);
          return (
            receipts.length === 1 && receipts[0]?.owner_instance !== beforeCrash.owner_instance
          );
        },
        { timeout: 90_000 }
      )
      .toBe(true);
    const afterCrash = await callTool<{ folders: Array<{ path: string }> }>(
      client,
      'get_workspace',
      {}
    );
    expect(afterCrash.folders.map((folder) => resolve(folder.path))).toContain(
      resolve(workspace.dir)
    );

    const page = app.page;
    await page.getByTestId('settings-button').click();
    await page.getByTestId('settings-nav-ai').click();
    await expect(page.getByTestId('settings-ai-tool-access')).toBeVisible();
    await expect(page.getByTestId('settings-ai-connect-agents')).toHaveCount(0);
    await expect(page.getByTestId('connect-by-url')).toHaveCount(0);
    await expect(page.getByText('Advanced connection options', { exact: true })).toHaveCount(0);

    const wrongWorkspaceClient = new Client({ name: 'e2e1397-wrong-workspace', version: '1' });
    await expect(
      wrongWorkspaceClient.connect(
        new StdioClientTransport({
          command: launcher,
          args: ['mcp', '--workspace', join(root, 'not-the-open-workspace')],
          cwd: root,
          env: externalEnvironment,
        })
      )
    ).rejects.toThrow();
    await wrongWorkspaceClient.close().catch(() => undefined);

    otherApp = await launchPackagedElectronOverCdp(otherLaunch);
    await expect(otherApp.page.getByTestId('files-button')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => runtimeReceiptCount(registry), { timeout: 60_000 }).toBe(2);

    const otherReceipt = (await readRuntimeReceipts(registry)).find(
      (receipt) => receipt.scope_id !== firstReceipt.scope_id
    );
    if (!otherReceipt) throw new Error('The second app published no registration.');

    const newestClient = new Client({ name: 'dnaforge-newest-runtime', version: '1' });
    try {
      await newestClient.connect(
        new StdioClientTransport({
          command: desktopEntry.command,
          args: desktopEntry.args,
          cwd: root,
          env: externalEnvironment,
        })
      );
      const newestWorkspace = await callTool<{ folders: Array<{ path: string }> }>(
        newestClient,
        'get_workspace',
        {}
      );
      expect(newestWorkspace.folders.map((folder) => resolve(folder.path))).toContain(
        resolve(otherWorkspace.dir)
      );
      const originalWorkspace = await callTool<{ folders: Array<{ path: string }> }>(
        client,
        'get_workspace',
        {}
      );
      expect(originalWorkspace.folders.map((folder) => resolve(folder.path))).toContain(
        resolve(workspace.dir)
      );
    } finally {
      await newestClient.close();
    }

    const mismatched = await refusedConnection(
      launcher,
      ['mcp', '--runtime', otherReceipt.scope_id, '--workspace', workspace.dir],
      root,
      externalEnvironment
    );
    expect(mismatched).toContain('WRONG_WORKSPACE');
    const namedClient = new Client({ name: 'e2e2955-named-runtime', version: '1' });
    await namedClient.connect(
      new StdioClientTransport({
        command: launcher,
        args: ['mcp', '--runtime', firstReceipt.scope_id, '--workspace', workspace.dir],
        cwd: root,
        env: externalEnvironment,
      })
    );
    const namedWorkspace = await callTool<{ folders: Array<{ path: string }> }>(
      namedClient,
      'get_workspace',
      {}
    );
    expect(namedWorkspace.folders.map((folder) => resolve(folder.path))).toContain(
      resolve(workspace.dir)
    );
    await namedClient.close();

    const otherClient = new Client({ name: 'e2e1397-other-workspace', version: '1' });
    await otherClient.connect(
      new StdioClientTransport({
        command: launcher,
        args: ['mcp', '--workspace', otherWorkspace.dir],
        cwd: root,
        env: externalEnvironment,
      })
    );
    const routedWorkspace = await callTool<{ folders: Array<{ path: string }> }>(
      otherClient,
      'get_workspace',
      {}
    );
    expect(routedWorkspace.folders.map((folder) => resolve(folder.path))).toContain(
      resolve(otherWorkspace.dir)
    );
    expect(existsSync(join(otherWorkspace.dir, 'imports', 'mcp-local-import'))).toBe(false);
    expect(existsSync(join(otherWorkspace.dir, 'imports', 'mcp-url-import'))).toBe(false);
    await otherClient.close();
    await otherApp.app.close();
    otherApp = undefined;
    await expect.poll(() => runtimeReceiptCount(registry), { timeout: 30_000 }).toBe(1);

    await app.app.close();
    app = undefined;
    await expect.poll(() => runtimeReceiptCount(registry), { timeout: 30_000 }).toBe(0);

    app = await launchPackagedElectronOverCdp(launch);
    await expect(app.page.getByTestId('files-button')).toBeVisible({ timeout: 30_000 });
    const secondReceipt = await waitForOneRuntimeReceipt(registry);
    expect(secondReceipt.owner_instance).not.toBe(firstReceipt.owner_instance);

    const afterRestart = await callTool<{ folders: Array<{ path: string }> }>(
      client,
      'get_workspace',
      {}
    );
    expect(afterRestart.folders.map((folder) => resolve(folder.path))).toContain(
      resolve(workspace.dir)
    );
    expect(existsSync(join(workspace.dir, 'imports', 'mcp-local-import'))).toBe(true);
    expect(existsSync(join(workspace.dir, 'imports', 'mcp-url-import'))).toBe(true);
  } finally {
    await client?.close().catch(() => undefined);
    await otherApp?.app.close().catch(() => undefined);
    await app?.app.close().catch(() => undefined);
    workspace.cleanup();
    otherWorkspace.cleanup();
  }
});

async function refusedConnection(
  launcher: string,
  args: string[],
  cwd: string,
  env: Record<string, string>
): Promise<string> {
  const client = new Client({ name: 'e2e2955-refused', version: '1' });
  const transport = new StdioClientTransport({ command: launcher, args, cwd, env, stderr: 'pipe' });
  let stderr = '';
  transport.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  await expect(client.connect(transport)).rejects.toThrow();
  await client.close().catch(() => undefined);
  return stderr;
}

async function callTool<T>(client: Client, name: string, args: unknown): Promise<T> {
  const response = await client.callTool({ name, arguments: args as Record<string, unknown> });
  expect(response.isError, JSON.stringify(response)).not.toBe(true);
  expect(response).toMatchObject({ structuredContent: { ok: true } });
  return (response as { structuredContent: { ok: true; result: T } }).structuredContent.result;
}

async function activeTabLabels(client: Client): Promise<string[]> {
  const result = await callTool<{
    panels: Array<{ tabs: Array<{ label?: string }> }>;
  }>(client, 'get_workspace', {});
  return result.panels.flatMap((panel) => panel.tabs.map((tab) => tab.label ?? ''));
}

function stringEnvironment(environment: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(environment).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  );
}

async function runtimeReceiptCount(registry: string): Promise<number> {
  return (await readdir(registry)).filter((name) => name.endsWith('.connection.json')).length;
}

async function readRuntimeReceipts(registry: string): Promise<RuntimeReceipt[]> {
  const names = (await readdir(registry)).filter((entry) => entry.endsWith('.connection.json'));
  const receipts: RuntimeReceipt[] = [];
  for (const name of names) {
    const raw = JSON.parse(await readFile(join(registry, name), 'utf8')) as RuntimeReceipt;
    receipts.push({
      url: raw.url,
      owner_instance: raw.owner_instance,
      mcp_stdio: raw.mcp_stdio,
      scope_id: raw.scope_id,
      pid: raw.pid,
    });
  }
  return receipts;
}

async function waitForOneRuntimeReceipt(registry: string): Promise<RuntimeReceipt> {
  await expect.poll(() => runtimeReceiptCount(registry), { timeout: 60_000 }).toBe(1);
  const [receipt] = await readRuntimeReceipts(registry);
  if (!receipt) throw new Error('Packaged app published no operation connection receipt.');
  return receipt;
}

async function writeDeadRegistrations(registry: string, count: number): Promise<void> {
  const exited = spawnSync(process.execPath, ['-e', '']);
  if (typeof exited.pid !== 'number') throw new Error('Could not obtain an exited process id.');
  for (let index = 0; index < count; index += 1) {
    const path = join(registry, `crashed-${index}.connection.json`);
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        url: `http://127.0.0.1:${20_000 + index}`,
        session_token: `dead-session-${index}`,
        operation_token: `dead-operation-${index}`,
        scope_id: `packaged-profile-crashed-${index}`,
        owner_id: 'local-human',
        owner_instance: `crashed-${index}`,
        mcp_stdio: true,
        pid: exited.pid,
      }),
      { mode: 0o600 }
    );
  }
}

async function registrationArguments(logPath: string): Promise<string[][]> {
  try {
    return (await readFile(logPath, 'utf8'))
      .split(/\r?\n/u)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[])
      .filter((args) => args[0] === 'mcp');
  } catch {
    return [];
  }
}

async function writeFakeAgentClient(path: string): Promise<void> {
  await writeFile(
    path,
    `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'mcp') {
  fs.appendFileSync(process.env.DNAFORGE_MCP_REGISTRATION_LOG, JSON.stringify(args) + '\\n');
  if (args[1] === 'get') { process.stderr.write('No MCP server named dnaforge'); process.exit(1); }
  if (args[1] === 'list') process.stdout.write('[]');
  process.exit(0);
}
if (args.includes('--version')) process.stdout.write('dnaforge-test-client 999.0.0\\n');
process.exit(0);
`,
    'utf8'
  );
  await chmod(path, 0o755);
}

async function codexMcpInventory(
  executable: string,
  env: NodeJS.ProcessEnv,
  cwd: string
): Promise<{ data: Array<{ name: string; tools: Record<string, { name: string }> }> }> {
  const child = spawn(executable, ['app-server'], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  let retry: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise((resolve, reject) => {
      let id = 2;
      let buffer = '';
      const send = (value: unknown) => child.stdin.write(`${JSON.stringify(value)}\n`);
      const list = () => send({ id: id++, method: 'mcpServerStatus/list', params: { limit: 100 } });
      deadline = setTimeout(
        () => reject(new Error(`Codex did not discover DNAForge tools: ${stderr}`)),
        30_000
      );
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`Codex app-server exited ${code}: ${stderr}`)));
      child.stdout.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        let end: number;
        while ((end = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          if (!line.trim()) continue;
          try {
            const response = JSON.parse(line) as {
              id?: number;
              error?: unknown;
              result?: { data: Array<{ name: string; tools: Record<string, { name: string }> }> };
            };
            if (response.error) {
              reject(new Error(JSON.stringify(response.error)));
              return;
            }
            if (response.id === 1) {
              send({ method: 'initialized' });
              list();
            } else if (typeof response.id === 'number' && response.id >= 2 && response.result) {
              if (
                response.result.data.some(
                  (server) => server.name === 'dnaforge' && Object.keys(server.tools).length > 0
                )
              )
                resolve(response.result);
              else retry = setTimeout(list, 250);
            }
          } catch (error) {
            reject(error);
          }
        }
      });
      send({
        id: 1,
        method: 'initialize',
        params: {
          clientInfo: { name: 'dnaforge_external_acceptance', version: '1' },
          capabilities: { experimentalApi: true },
        },
      });
    });
  } finally {
    clearTimeout(retry);
    clearTimeout(deadline);
    child.stdin.end();
    child.kill('SIGTERM');
  }
}
