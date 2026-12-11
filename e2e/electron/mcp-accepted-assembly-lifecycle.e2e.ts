// @electron-lane linux
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SequencePackageDocument } from '../../apps/desktop/src/db/sequence-package';
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  useStdioClient as withStdioClient,
  type StdioFixtureObservation,
} from './helpers/mcp-client-lifecycle';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import { createTestWorkspace } from './fixtures/git-workspace';
import {
  resolveMigratedFixtureSequence,
  sequenceFixtureCatalogPath,
} from './helpers/workspace-file-tree-readiness';
import {
  createDevMcpStdioTransport,
  createElectronMcpStdioTransport,
} from './helpers/mcp-stdio-launch';
import {
  callStdioTool,
  catalogStateForPath,
  currentCatalogPathForEntity,
  getApiUrl,
  injectFileBackedAssembly,
  sha256,
  sidecarConnection,
  tabCount,
  waitForSidecar,
} from './helpers/accepted-assembly-mcp';
import { listAllTools } from './helpers/mcp-tool-list';

const DEFAULT_BRIDGE_TOKEN = 'test';
process.env.DNAFORGE_RENDERER_BRIDGE_TOKEN ??= DEFAULT_BRIDGE_TOKEN;
process.env.DNAFORGE_MCP_SESSION_TOKEN ??=
  process.env.DNAFORGE_RENDERER_BRIDGE_TOKEN ?? DEFAULT_BRIDGE_TOKEN;

const MCP_AGENT_IDENTITY = 'e2e1984-accepted-lifecycle-e2e';
const MCP_CAPABILITIES = [
  'read-workspace',
  'read-sequences',
  'edit-assembly',
  'create-entity',
  'write-workspace',
  'finalize-assembly',
  'modify-tabs',
].join(',');

type LifecycleWorkspace = ReturnType<typeof createTestWorkspace>;

function companionObservation(testInfo: TestInfo, label: string) {
  return (observation: StdioFixtureObservation) =>
    testInfo.attach(label + '-' + observation.phase, {
      body: Buffer.from(JSON.stringify(observation)),
      contentType: 'application/json',
    });
}

const test = base.extend<{
  electronApp: ElectronApplication;
  page: Page;
  workspace: LifecycleWorkspace;
  companion: Client;
  narrowCompanion: Client;
  defaultCompanion: Client;
}>({
  electronApp: async ({ workspace }, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-e2e1984-mcp-${process.pid}-${testInfo.workerIndex}`,
      { sidecarMode: 'isolated' }
    );
    let app: ElectronApplication | null = null;
    try {
      const env = createWebGLElectronEnv();
      env.WAYPOINT_E2E_REQUIRE_SESSION_MATCH = '1';
      env.DNAFORGE_MCP_AGENT_IDENTITY = MCP_AGENT_IDENTITY;
      env.DNAFORGE_MCP_GRANT_CAPABILITIES = JSON.stringify(MCP_CAPABILITIES.split(','));
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          `--user-data-dir=${userData}`,
          `--workspace=${workspace.dir}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env,
        timeout: 30_000,
      });
      await use(app);
    } finally {
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  },
  companion: async ({ page }, use, testInfo) => {
    const connection = await sidecarConnection(page);
    const transport = createDevMcpStdioTransport({
      apiUrl: connection.apiUrl,
      sessionToken: connection.sessionToken,
      agentIdentity: MCP_AGENT_IDENTITY,
      capabilities: MCP_CAPABILITIES.split(','),
    });
    const client = new Client({ name: 'e2e1984-scoped-electron-e2e', version: '0.0.0' });
    await withStdioClient(client, transport, use, {
      label: 'companion',
      observe: companionObservation(testInfo, 'companion'),
    });
  },
  narrowCompanion: async ({ page }, use, testInfo) => {
    const connection = await sidecarConnection(page);
    const transport = createDevMcpStdioTransport({
      apiUrl: connection.apiUrl,
      sessionToken: connection.sessionToken,
      agentIdentity: MCP_AGENT_IDENTITY,
      capabilities: ['read-workspace', 'read-sequences'],
    });
    const client = new Client({ name: 'e2e1984-narrow-electron-e2e', version: '0.0.0' });
    await withStdioClient(client, transport, use, {
      label: 'narrow-companion',
      observe: companionObservation(testInfo, 'narrow-companion'),
    });
  },
  defaultCompanion: async ({ page }, use, testInfo) => {
    const transport = await createElectronMcpStdioTransport(page);
    const client = new Client({ name: 'e2e1984-default-electron-e2e', version: '0.0.0' });
    await withStdioClient(client, transport, use, {
      label: 'default-companion',
      observe: companionObservation(testInfo, 'default-companion'),
    });
  },
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'e2e1984-accepted-lifecycle',
      fixture: 'smallCircular',
    });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test.describe('accepted assembly lifecycle over real MCP', () => {
  test('previews, finalizes, reads, retries, and reopens without duplicate writes', async ({
    page,
    workspace,
    companion,
    narrowCompanion,
    defaultCompanion,
  }) => {
    test.setTimeout(180_000);
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);

    await expect
      .poll(
        () =>
          catalogStateForPath(page, sequenceFixtureCatalogPath(workspace.dir, workspace.gbFile)),
        { timeout: 15_000 }
      )
      .toMatchObject({ fileEntityId: expect.any(String), entityId: expect.any(String) });
    const sourceDocument = await catalogStateForPath(
      page,
      sequenceFixtureCatalogPath(workspace.dir, workspace.gbFile)
    );
    if (!sourceDocument.entityId) throw new Error('pUC19 catalog document identity is unavailable');
    const draft = await injectFileBackedAssembly(
      page,
      workspace.dir,
      resolveMigratedFixtureSequence(workspace.dir, workspace.gbFile),
      sourceDocument.entityId,
      { fileName: 'e2e1984-assembly.wpdesign.json', settledMarker: 'E2E-1984 mirror settled' }
    );

    await expect
      .poll(() => readFileSync(draft.draftPath, 'utf8'), { timeout: 5_000 })
      .toContain('E2E-1984 mirror settled');

    await expect
      .poll(() => workspace.git('status --porcelain'), { timeout: 5_000 })
      .toContain('.wpdesign.json');
    workspace.git('add .');
    workspace.git('commit -m "Add E2E-1984 assembly draft"');
    const baselineHead = workspace.git('rev-parse HEAD');
    expect(workspace.git('status --porcelain')).toBe('');
    const tabsBefore = await tabCount(page);

    const defaultListed = (await listAllTools(defaultCompanion)).tools.map((entry) => entry.name);
    expect(defaultListed).toEqual(
      expect.arrayContaining([
        'preview_finalize_design_assembly',
        'get_construct_lineage',
        'get_accepted_assembly',
      ])
    );
    expect(defaultListed).toContain('finalize_design_assembly');

    const narrowListed = (await listAllTools(narrowCompanion)).tools.map((entry) => entry.name);
    expect(narrowListed).toEqual(
      expect.arrayContaining([
        'preview_finalize_design_assembly',
        'finalize_design_assembly',
        'get_construct_lineage',
        'get_accepted_assembly',
        'reopen_accepted_assembly',
      ])
    );
    const deniedFinalize = await narrowCompanion.callTool({
      name: 'finalize_design_assembly',
      arguments: {
        designId: draft.designId,
        expectedDesignVersion: draft.designVersion,
        previewFingerprint: `sha256:${'0'.repeat(64)}`,
        idempotencyKey: 'must-not-reach-renderer',
      },
    });
    expect(deniedFinalize.isError).toBe(true);
    expect(JSON.stringify(deniedFinalize)).toMatch(/INSUFFICIENT_SCOPE/);
    const deniedActionId = actionIdFromMcpResponse(deniedFinalize);
    expect(deniedActionId).toEqual(expect.any(String));
    const deniedAction = await readActionResource(
      apiUrl,
      await sidecarConnection(page),
      deniedActionId!
    );
    expect(deniedAction?.resource.action).toMatchObject({
      toolName: 'finalize_design_assembly',
    });
    expect(deniedAction?.resource.auditRecords).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actorKind: 'renderer',
          capabilityCheck: expect.objectContaining({ satisfied: false }),
        }),
      ])
    );

    const listed = await listAllTools(companion);
    expect(listed.tools.map((entry) => entry.name)).toEqual(
      expect.arrayContaining([
        'preview_finalize_design_assembly',
        'finalize_design_assembly',
        'get_construct_lineage',
        'get_accepted_assembly',
        'reopen_accepted_assembly',
      ])
    );

    const preview = await callStdioTool<{
      canFinalize: boolean;
      constructId: string;
      previewFingerprint: string;
      productSequenceChecksum: string;
      productGenBankChecksum: string;
      sources: Array<{
        sourceConstructId: string | null;
        sourceSequenceVersionId: string | null;
        checksum: string | null;
      }>;
      blockers: unknown[];
    }>(companion, 'preview_finalize_design_assembly', {
      designId: draft.designId,
      expectedDesignVersion: draft.designVersion,
    });

    expect(preview.canFinalize).toBe(true);
    expect(preview.constructId).toEqual(expect.any(String));
    expect(preview.constructId).not.toBe(draft.designId);
    expect(preview.previewFingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(preview.blockers).toEqual([]);
    expect(preview.sources).toHaveLength(2);
    expect(
      preview.sources.every((source) => source.sourceConstructId !== null),
      JSON.stringify(preview.sources, null, 2)
    ).toBe(true);
    expect(
      preview.sources.every((source) => source.sourceSequenceVersionId === source.checksum)
    ).toBe(true);
    expect(existsSync(draft.draftPath)).toBe(true);
    expect(workspace.git('rev-parse HEAD')).toBe(baselineHead);
    expect(workspace.git('status --porcelain')).toBe('');
    expect(await tabCount(page)).toBe(tabsBefore);

    const finalizeInput = {
      designId: draft.designId,
      expectedDesignVersion: draft.designVersion,
      previewFingerprint: preview.previewFingerprint,
      idempotencyKey: 'e2e1984-finalize-once',
    };
    const finalized = await callStdioTool<{
      status: string;
      idempotentReplay: boolean;
      constructId: string;
      acceptedAssemblyVersionId: string;
      productSequenceChecksum: string;
      productGenBankChecksum: string;
      historyState: string;
      openTabRequired: boolean;
    }>(companion, 'finalize_design_assembly', finalizeInput);

    expect(finalized).toMatchObject({
      status: 'completed',
      idempotentReplay: false,
      constructId: preview.constructId,
      productSequenceChecksum: preview.productSequenceChecksum,
      productGenBankChecksum: preview.productGenBankChecksum,
      historyState: 'committed',
      openTabRequired: true,
    });
    const packageRoot = await currentCatalogPathForEntity(page, finalized.constructId);
    expect(packageRoot).toEqual(expect.any(String));
    const metaPath = resolve(packageRoot!, '.forge/plasmid.json');
    const packageDocument = JSON.parse(readFileSync(metaPath, 'utf8')) as {
      assembly: { accepted: { artifacts: { productGenBankPath: string } } };
    };
    const productPath = resolve(
      packageRoot!,
      packageDocument.assembly.accepted.artifacts.productGenBankPath
    );
    expect(existsSync(productPath)).toBe(true);
    expect(existsSync(metaPath)).toBe(true);
    expect(existsSync(draft.draftPath)).toBe(false);
    expect(workspace.git(`rev-list --count ${baselineHead}..HEAD`)).toBe('1');
    expect(workspace.git('status --porcelain')).toBe('');
    expect(await tabCount(page)).toBe(tabsBefore);
    expect(sha256(readFileSync(productPath))).toBe(finalized.productGenBankChecksum);
    const acceptedBytesBeforeReopen = readFileSync(metaPath);
    const markerBeforeReopen = JSON.parse(
      acceptedBytesBeforeReopen.toString()
    ) as SequencePackageDocument;
    const {
      members: membersBeforeReopen,
      updatedAt: _beforeTimestamp,
      ...acceptedStateBeforeReopen
    } = markerBeforeReopen;
    const memberBytesBeforeReopen = new Map(
      membersBeforeReopen.map((member) => [
        member.id,
        readFileSync(resolve(packageRoot!, member.path)),
      ])
    );

    const accepted = await callStdioTool<{
      exists: boolean;
      immutable: boolean;
      constructId: string;
      acceptedAssemblyVersionId: string;
      integrity: { productGenBank: string };
      acceptedAssembly: {
        agentOperation?: { idempotencyKey: string; previewFingerprint: string };
      };
    }>(companion, 'get_accepted_assembly', {
      acceptedAssemblyVersionId: finalized.acceptedAssemblyVersionId,
      constructId: finalized.constructId,
    });
    expect(accepted).toMatchObject({
      exists: true,
      immutable: true,
      constructId: finalized.constructId,
      acceptedAssemblyVersionId: finalized.acceptedAssemblyVersionId,
      integrity: { productGenBank: 'verified' },
      acceptedAssembly: {
        agentOperation: {
          idempotencyKey: finalizeInput.idempotencyKey,
          previewFingerprint: finalizeInput.previewFingerprint,
        },
      },
    });

    const lineage = await callStdioTool<{
      exists: boolean;
      lineage: {
        rootConstructId: string;
        acceptedAssemblyVersionId: string;
        nodes: Array<{ kind: string; identityStatus?: string }>;
        edges: Array<{ kind: string }>;
        warnings: unknown[];
      };
    }>(companion, 'get_construct_lineage', { constructId: finalized.constructId });
    expect(lineage.exists).toBe(true);
    expect(lineage.lineage.rootConstructId).toBe(finalized.constructId);
    expect(lineage.lineage.acceptedAssemblyVersionId).toBe(finalized.acceptedAssemblyVersionId);
    expect(lineage.lineage.nodes.map((node) => node.kind)).toEqual(
      expect.arrayContaining([
        'construct',
        'draft_revision',
        'accepted_assembly_version',
        'source_sequence_version',
        'product_sequence_version',
        'artifact',
      ])
    );
    expect(
      lineage.lineage.nodes
        .filter((node) => node.kind === 'source_sequence_version')
        .every((node) => node.identityStatus === 'stable')
    ).toBe(true);
    expect(lineage.lineage.edges.some((edge) => edge.kind === 'uses_source_version')).toBe(true);
    expect(lineage.lineage.warnings).toEqual([]);

    const opened = await callStdioTool<{ tabId: string; error?: string }>(companion, 'open_tab', {
      type: 'sequence',
      entityId: finalized.constructId,
      label: 'E2E-1984 accepted product',
    });
    expect(opened.error).toBeUndefined();
    expect(opened.tabId).toEqual(expect.any(String));
    await expect.poll(() => tabCount(page)).toBe(tabsBefore + 1);
    const tabsAfterExplicitOpen = tabsBefore + 1;

    const retriedFinalize = await callStdioTool<{
      idempotentReplay: boolean;
      acceptedAssemblyVersionId: string;
    }>(companion, 'finalize_design_assembly', finalizeInput);
    expect(retriedFinalize).toMatchObject({
      idempotentReplay: true,
      acceptedAssemblyVersionId: finalized.acceptedAssemblyVersionId,
    });
    expect(workspace.git(`rev-list --count ${baselineHead}..HEAD`)).toBe('1');

    const reopenInput = {
      acceptedAssemblyVersionId: finalized.acceptedAssemblyVersionId,
      constructId: finalized.constructId,
      idempotencyKey: 'e2e1984-reopen-once',
    };
    const reopened = await callStdioTool<{
      status: string;
      idempotentReplay: boolean;
      constructId: string;
      parentAcceptedAssemblyVersionId: string;
      designId: string;
      draftPath: string;
      openTabRequired: boolean;
    }>(companion, 'reopen_accepted_assembly', reopenInput);
    expect(reopened).toMatchObject({
      status: 'completed',
      idempotentReplay: false,
      constructId: finalized.constructId,
      parentAcceptedAssemblyVersionId: finalized.acceptedAssemblyVersionId,
      openTabRequired: true,
    });
    expect(existsSync(reopened.draftPath)).toBe(true);
    expect(await tabCount(page)).toBe(tabsAfterExplicitOpen);
    const markerAfterReopenBytes = readFileSync(metaPath);
    const markerAfterReopen = JSON.parse(
      markerAfterReopenBytes.toString()
    ) as SequencePackageDocument;
    const {
      members: membersAfterReopen,
      updatedAt: _afterTimestamp,
      ...acceptedStateAfterReopen
    } = markerAfterReopen;
    expect(acceptedStateAfterReopen).toEqual(acceptedStateBeforeReopen);
    for (const member of membersBeforeReopen) {
      expect(membersAfterReopen.filter((candidate) => candidate.id === member.id)).toEqual([
        member,
      ]);
      expect(readFileSync(resolve(packageRoot!, member.path))).toEqual(
        memberBytesBeforeReopen.get(member.id)
      );
    }
    const addedMembers = membersAfterReopen.filter(
      (member) => !memberBytesBeforeReopen.has(member.id)
    );
    expect(addedMembers).toHaveLength(1);
    expect(addedMembers[0]).toMatchObject({ id: reopened.designId, role: 'assembly-working-copy' });
    expect(resolve(packageRoot!, addedMembers[0].path)).toBe(reopened.draftPath);
    expect(sha256(readFileSync(productPath))).toBe(finalized.productGenBankChecksum);

    const retriedReopen = await callStdioTool<{
      idempotentReplay: boolean;
      designId: string;
      draftPath: string;
    }>(companion, 'reopen_accepted_assembly', reopenInput);
    expect(retriedReopen).toMatchObject({
      idempotentReplay: true,
      designId: reopened.designId,
      draftPath: reopened.draftPath,
    });
    expect(readFileSync(metaPath)).toEqual(markerAfterReopenBytes);

    const lineageAfterReopen = await callStdioTool<{
      lineage: {
        nodes: Array<{ id: string; kind: string; designId?: string }>;
        edges: Array<{ kind: string; from: string; to: string }>;
      };
    }>(companion, 'get_construct_lineage', { constructId: finalized.constructId });
    expect(lineageAfterReopen.lineage.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'draft_revision', designId: reopened.designId }),
      ])
    );
    expect(lineageAfterReopen.lineage.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'reopened_from',
          to: `accepted-assembly:${finalized.acceptedAssemblyVersionId}`,
        }),
      ])
    );

    const connection = await sidecarConnection(page);
    const revokeResponse = await page.evaluate(
      async ({ apiUrl, identity }) => {
        const response = await fetch(
          `${apiUrl.replace(/\/+$/, '')}/agent-grants/${encodeURIComponent(identity)}`,
          { method: 'DELETE' }
        );
        return { status: response.status, body: await response.text() };
      },
      { apiUrl: connection.apiUrl, identity: MCP_AGENT_IDENTITY }
    );
    expect(revokeResponse.status, revokeResponse.body).toBe(200);
    let revokedEvidence = '';
    try {
      revokedEvidence = JSON.stringify(
        await companion.callTool({ name: 'get_workspace', arguments: {} })
      );
    } catch (error) {
      revokedEvidence = error instanceof Error ? error.message : String(error);
    }
    expect(revokedEvidence).toMatch(/GRANT_REVOKED/);
  });
});

type ActionResource = {
  resource: {
    action: { toolName: string };
    auditRecords: Array<{
      actorKind: string;
      capabilityCheck?: { satisfied?: boolean };
    }>;
  };
};

function actionIdFromMcpResponse(response: unknown): string | null {
  if (typeof response === 'string') {
    try {
      return actionIdFromMcpResponse(JSON.parse(response));
    } catch {
      const match = response.match(/action_id[\\"']*\s*:\s*[\\"']+([^\\"']+)/i);
      return match?.[1] ?? null;
    }
  }
  if (!response || typeof response !== 'object') return null;
  for (const [key, value] of Object.entries(response as Record<string, unknown>)) {
    if (
      (key === 'action_id' || key === 'actionId' || key === 'jobId') &&
      typeof value === 'string'
    ) {
      return value;
    }
    const nested = actionIdFromMcpResponse(value);
    if (nested) return nested;
  }
  return null;
}

async function readActionResource(
  apiUrl: string,
  connection: { sessionToken: string },
  actionId: string
): Promise<ActionResource | null> {
  const response = await fetch(
    `${apiUrl.replace(/\/+$/, '')}/mcp/actions/${encodeURIComponent(actionId)}`,
    {
      headers: {
        'X-DNAForge-Session': connection.sessionToken,
        'X-DNAForge-Agent-Identity': MCP_AGENT_IDENTITY,
        'X-DNAForge-Agent-Capabilities': 'read-workspace',
      },
    }
  );
  return response.ok ? ((await response.json()) as ActionResource) : null;
}
