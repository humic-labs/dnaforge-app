// @electron-lane linux

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { setImmediate } from 'node:timers/promises';
import { createMcpTestClient } from './helpers/mcp-client-lifecycle';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { expect, test as base } from './electron-fixtures';
import { listAllTools } from './helpers/mcp-tool-list';

const test = base;
test.use({
  sidecarOwnership: 'electron',
  startupMode: 'empty-e2e',
  electronLaunchConfig: { isolateOperationRuntime: true },
});
test.describe.configure({ timeout: 120_000 });

test('an external agent can discover and read an enabled global skill without a project', async ({
  electronApp: app,
  userDataProfile,
}) => {
  const profile = userDataProfile.path;
  const runtime = join(profile, 'operation-runtime');
  const privateFile = join(profile, 'not-a-skill.txt');
  writeFileSync(privateFile, 'This file was not granted to the agent.');
  const validator = new AjvJsonSchemaValidator();
  let client: Client | null = null;
  let catalog: Awaited<ReturnType<Client['listTools']>>;
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.electronAPI?.agentCapabilities));
    const saved = await page.evaluate(() =>
      window.electronAPI.agentCapabilities.saveSkill({
        name: 'mcp-maintenance-fixture',
        description: 'MCP maintenance acceptance checklist.',
        instructions:
          'Verify the exact receipt before reporting success. Synthetic E2E-3389 skill.',
        provider: 'all',
        scope: 'global',
        workspacePath: null,
        enabled: true,
      })
    );
    expect(saved.ok, JSON.stringify(saved)).toBe(true);
    if (!saved.ok) throw new Error(saved.error);
    const skillId = await page.evaluate(async () => {
      const snapshot = await window.electronAPI.agentCapabilities.listManaged({
        workspacePath: null,
        conversationId: null,
      });
      const skill = snapshot.skills.find(
        (candidate) => candidate.name === 'mcp-maintenance-fixture'
      );
      if (!skill) throw new Error('Saved skill is absent from the managed inventory.');
      return skill.id;
    });
    const connection = () => {
      const file = readdirSync(runtime).find((name) => name.endsWith('.connection.json'));
      if (!file) return null;
      const receipt: { url: string; session_token: string; operation_token: string } = JSON.parse(
        readFileSync(join(runtime, file), 'utf8')
      );
      return receipt;
    };
    const sidecar = () => connection()?.url ?? null;
    const nativeConnection = () => {
      const receipt = connection();
      if (!receipt) throw new Error('The owned app connection is unavailable.');
      return receipt;
    };
    await expect.poll(sidecar, { timeout: 60_000 }).not.toBeNull();
    const created = await fetch(`${sidecar()}/agent-grants/api-keys`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-DNAForge-Session': nativeConnection().session_token,
        'X-DNAForge-Operation-Authority': nativeConnection().operation_token,
      },
      body: JSON.stringify({ label: 'No-project skill acceptance', scopes: ['read-workspace'] }),
    });
    expect(created.status).toBe(200);
    const { apiKey, grant } = await created.json();
    client = createMcpTestClient({ name: 'e2e3389-no-project-skills', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${sidecar()}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
      })
    );
    catalog = await test.step('Discover public tools', () => listAllTools(client!));
    const observation = await test.step('Observe project-free app', () =>
      client!.callTool({ name: 'observe_app_state', arguments: {} }));
    expect(observation.isError, JSON.stringify(observation)).not.toBe(true);
    expect(
      (observation.structuredContent as { result: { sequences: { count: number } } }).result
        .sequences.count
    ).toBe(0);
    const workspace = await test.step('Read empty workspace', () =>
      client!.callTool({ name: 'get_workspace', arguments: {} }));
    expect(workspace.isError, JSON.stringify(workspace)).not.toBe(true);
    expect(
      (workspace.structuredContent as { result: { folders: unknown[] } }).result.folders
    ).toEqual([]);
    const discovery = await client.callTool({
      name: 'search_skills',
      arguments: { query: 'MCP maintenance acceptance', provider: 'codex-sdk' },
    });
    expect(discovery.isError, JSON.stringify(discovery)).not.toBe(true);
    const matches = (
      discovery.structuredContent as {
        result: { matches: Array<{ name: string; locator: string }> };
      }
    ).result.matches;
    const skill = matches.find((match) => match.name === 'mcp-maintenance-fixture');
    expect(skill).toBeDefined();
    const read = await client.callTool({ name: 'read_file', arguments: { path: skill!.locator } });
    expect(read.isError, JSON.stringify(read)).not.toBe(true);
    expect((read.structuredContent as { result: { sequence: string } }).result.sequence).toContain(
      'Synthetic E2E-3389 skill'
    );
    const outside = await client.callTool({ name: 'read_file', arguments: { path: privateFile } });
    expect(outside.isError).toBe(true);
    expect(JSON.stringify(outside)).not.toContain('This file was not granted');
    const disabledSetting = await page.evaluate(
      (id) => window.electronAPI.agentCapabilities.setSkillEnabled({ id, enabled: false }),
      skillId
    );
    expect(disabledSetting.ok, JSON.stringify(disabledSetting)).toBe(true);
    const disabled = await client.callTool({
      name: 'read_file',
      arguments: { path: skill!.locator },
    });
    expect(disabled.isError).toBe(true);
    expect(JSON.stringify(disabled)).not.toContain('Synthetic E2E-3389 skill');
    const revoked = await fetch(`${sidecar()}/agent-grants/${grant.id}`, {
      method: 'DELETE',
      headers: {
        'X-DNAForge-Session': nativeConnection().session_token,
        'X-DNAForge-Operation-Authority': nativeConnection().operation_token,
      },
    });
    expect(revoked.status).toBe(200);
    await expect(client.callTool({ name: 'get_workspace', arguments: {} })).rejects.toThrow(
      /401|revoked|unauthorized/i
    );
  } finally {
    await client?.close().catch(() => undefined);
  }
  expect(catalog.tools.length).toBeGreaterThan(0);
  for (const tool of catalog.tools) {
    expect(tool.outputSchema, tool.name).toBeDefined();
    expect(() => validator.getValidator(tool.outputSchema!), tool.name).not.toThrow();
    await setImmediate();
  }
});
