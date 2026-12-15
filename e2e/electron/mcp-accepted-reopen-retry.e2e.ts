// @electron-lane linux
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test, expect, _electron, type ElectronApplication, type Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { SequenceDesign } from '../../apps/desktop/src/features/design/types';
import {
  acceptedAssemblyVersionFromSidecar,
  sequenceDesignFromAcceptedAssemblyVersion,
} from '../../apps/desktop/src/features/assembly/accepted-reopen';
import type { AcceptedAssemblySidecarPayload } from '../../apps/desktop/src/features/assembly/accepted-types';
import {
  closeAndVerifyExited,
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
import { createDevMcpStdioTransport } from './helpers/mcp-stdio-launch';
import {
  callStdioTool,
  callStdioToolExpectingRejection,
  catalogStateForPath,
  currentCatalogPathForEntity,
  getApiUrl,
  injectFileBackedAssembly,
  reopenEventsForConstruct,
  sha256,
  sidecarConnection,
  tabCount,
  waitForSidecar,
  type AcceptedAssemblyScenarioWindow,
} from './helpers/accepted-assembly-mcp';

const DEFAULT_BRIDGE_TOKEN = 'test';
process.env.DNAFORGE_RENDERER_BRIDGE_TOKEN ??= DEFAULT_BRIDGE_TOKEN;
process.env.DNAFORGE_MCP_SESSION_TOKEN ??=
  process.env.DNAFORGE_RENDERER_BRIDGE_TOKEN ?? DEFAULT_BRIDGE_TOKEN;

const MCP_AGENT_IDENTITY = 'e2e2697-reopen-retry-e2e';
const MCP_CAPABILITIES = [
  'read-workspace',
  'read-sequences',
  'edit-assembly',
  'create-entity',
  'write-workspace',
  'finalize-assembly',
  'modify-tabs',
];

type ReopenResult = {
  status: string;
  idempotentReplay: boolean;
  constructId: string;
  parentAcceptedAssemblyVersionId: string;
  designId: string;
  draftPath: string;
  openTabRequired: boolean;
};

type DraftSnapshot = {
  name: string;
  defaultHomologyLength: number;
  version: number;
  updatedAt: string;
  constructId: string | undefined;
  parentAcceptedAssemblyVersionId: string | undefined;
};

type FinalizeResult = {
  status: string;
  idempotentReplay: boolean;
  constructId: string;
  acceptedAssemblyVersionId: string;
  productGenBankChecksum: string;
};

const EDITED_NAME = 'E2E-2697 edited draft';
const EDITED_HOMOLOGY = 45;

test.describe('accepted assembly reopen retry over real MCP', () => {
  // eslint-disable-next-line no-empty-pattern
  test('an exact reopen retry preserves the edited draft warm, stale, restarted, unloaded, and refuses resurrection', async ({}, testInfo) => {
    test.setTimeout(420_000);
    const workspace = createTestWorkspace({
      name: 'e2e2697-reopen-retry',
      fixture: 'smallCircular',
    });
    const userData = createWebGLUserData(
      `electron-userdata-e2e2697-mcp-${process.pid}-${testInfo.workerIndex}`,
      { sidecarMode: 'isolated' }
    );
    const errors: string[] = [];
    let app: ElectronApplication | null = null;
    let companion: Client | null = null;
    try {
      let page: Page;
      ({ app, page } = await launchApp(userData, workspace.dir, errors));
      companion = await connectCompanion(page);

      await expect
        .poll(
          () =>
            catalogStateForPath(page, sequenceFixtureCatalogPath(workspace.dir, workspace.gbFile)),
          { timeout: 15_000 }
        )
        .toMatchObject({ entityId: expect.any(String) });
      const sourceDocument = await catalogStateForPath(
        page,
        sequenceFixtureCatalogPath(workspace.dir, workspace.gbFile)
      );
      if (!sourceDocument.entityId) throw new Error('pUC19 catalog identity is unavailable');
      const draft = await injectFileBackedAssembly(
        page,
        workspace.dir,
        resolveMigratedFixtureSequence(workspace.dir, workspace.gbFile),
        sourceDocument.entityId,
        { fileName: 'e2e2697-assembly.wpdesign.json', settledMarker: 'E2E-2697 source' }
      );
      await expect
        .poll(() => readFileSync(draft.draftPath, 'utf8'), { timeout: 5_000 })
        .toContain('E2E-2697 source');
      await expect
        .poll(() => workspace.git('status --porcelain'), { timeout: 5_000 })
        .toContain('.wpdesign.json');
      workspace.git('add .');
      workspace.git('commit -m "Add E2E-2697 assembly draft"');

      const preview = await callStdioTool<{
        canFinalize: boolean;
        constructId: string;
        previewFingerprint: string;
        blockers: unknown[];
      }>(companion, 'preview_finalize_design_assembly', {
        designId: draft.designId,
        expectedDesignVersion: draft.designVersion,
      });
      expect(preview.blockers).toEqual([]);
      expect(preview.canFinalize).toBe(true);
      const finalized = await callStdioTool<FinalizeResult>(companion, 'finalize_design_assembly', {
        designId: draft.designId,
        expectedDesignVersion: draft.designVersion,
        previewFingerprint: preview.previewFingerprint,
        idempotencyKey: 'e2e2697-finalize-once',
      });
      expect(finalized).toMatchObject({ status: 'completed', idempotentReplay: false });
      const packageRoot = await currentCatalogPathForEntity(page, finalized.constructId);
      if (!packageRoot) throw new Error('finalized package has no catalog binding');
      const metaPath = resolve(packageRoot, '.forge/plasmid.json');
      const packageDocument = JSON.parse(readFileSync(metaPath, 'utf8')) as {
        assembly: {
          accepted: AcceptedAssemblySidecarPayload & {
            designName: string;
            artifacts: { productGenBankPath: string };
          };
        };
      };
      const productPath = resolve(
        packageRoot,
        packageDocument.assembly.accepted.artifacts.productGenBankPath
      );
      const recipeName = packageDocument.assembly.accepted.designName;
      const productChecksum = sha256(readFileSync(productPath));
      expect(productChecksum).toBe(finalized.productGenBankChecksum);

      const reopenInput = {
        acceptedAssemblyVersionId: finalized.acceptedAssemblyVersionId,
        constructId: finalized.constructId,
        idempotencyKey: 'e2e2697-reopen-key',
      };
      const siblingDrafts = () =>
        readdirSync(dirname(packageRoot)).filter((name) =>
          /-reopened-[a-f0-9]+\.wpdesign\.json$/.test(name)
        );
      const acceptedVersion = acceptedAssemblyVersionFromSidecar(packageDocument.assembly.accepted);
      for (const suffix of ['111111111111', '222222222222']) {
        const legacyId = `draft-${suffix}`;
        const legacyDesign = {
          ...sequenceDesignFromAcceptedAssemblyVersion(acceptedVersion, { designId: legacyId }),
          constructId: finalized.constructId,
          parentAcceptedAssemblyVersionId: finalized.acceptedAssemblyVersionId,
        };
        writeFileSync(
          resolve(dirname(packageRoot), `e2e2697-reopened-${suffix}.wpdesign.json`),
          `${JSON.stringify({
            schema: 'waypoint.design.v1',
            kind: 'assembly-design',
            id: legacyId,
            name: legacyDesign.name,
            design: legacyDesign,
            updatedAt: new Date().toISOString(),
          })}\n`
        );
      }
      expect(siblingDrafts()).toHaveLength(2);
      const member = () =>
        (
          JSON.parse(readFileSync(metaPath, 'utf8')) as {
            members: Array<{ id: string; role: string; path: string; replaceable: boolean }>;
          }
        ).members.find((entry) => entry.role === 'assembly-working-copy');

      const tabsBefore = await tabCount(page);
      const reopened = await callStdioTool<ReopenResult>(
        companion,
        'reopen_accepted_assembly',
        reopenInput
      );
      const designId = reopened.designId;
      expect(reopened).toMatchObject({
        status: 'completed',
        idempotentReplay: false,
        constructId: finalized.constructId,
        parentAcceptedAssemblyVersionId: finalized.acceptedAssemblyVersionId,
        draftPath: resolve(packageRoot, 'contents/assembly-working-copy.wpdesign.json'),
      });
      expect(existsSync(reopened.draftPath)).toBe(true);
      expect(siblingDrafts()).toHaveLength(0);
      expect(member()).toMatchObject({
        id: designId,
        path: 'contents/assembly-working-copy.wpdesign.json',
        replaceable: false,
      });
      expect(
        (JSON.parse(readFileSync(metaPath, 'utf8')) as typeof packageDocument).assembly.accepted
      ).toEqual(packageDocument.assembly.accepted);
      expect(sha256(readFileSync(productPath))).toBe(productChecksum);
      expect(await tabCount(page)).toBe(tabsBefore);
      expect((await draftSnapshot(page, designId)).name).toBe(recipeName);

      const opened = await callStdioTool<{ tabId: string; error?: string }>(companion, 'open_tab', {
        type: 'design',
        entityId: designId,
        label: 'E2E-2697 reopened draft',
      });
      expect(opened.error).toBeUndefined();
      await expect.poll(() => tabCount(page)).toBe(tabsBefore + 1);
      expect(await findDesignTab(page, designId)).not.toBeNull();

      await page.evaluate(
        ({ id, name, homology }) => {
          (window as unknown as AcceptedAssemblyScenarioWindow)
            .__test!.getDesignStore()
            .updateDesign(id, { name, defaultHomologyLength: homology });
        },
        { id: designId, name: EDITED_NAME, homology: EDITED_HOMOLOGY }
      );
      await expect
        .poll(() => JSON.parse(readFileSync(reopened.draftPath, 'utf8')).design?.name, {
          timeout: 10_000,
        })
        .toBe(EDITED_NAME);
      await waitForMirrorIdle(page, designId);
      const edited = await draftSnapshot(page, designId);

      const exact = await callStdioTool<ReopenResult>(
        companion,
        'reopen_accepted_assembly',
        reopenInput
      );
      const anotherKey = await callStdioTool<ReopenResult>(companion, 'reopen_accepted_assembly', {
        ...reopenInput,
        idempotencyKey: 'e2e2697-different-key',
      });
      expect(exact).toMatchObject({
        idempotentReplay: true,
        designId,
        draftPath: reopened.draftPath,
      });
      expect(anotherKey).toMatchObject({
        idempotentReplay: true,
        designId,
        draftPath: reopened.draftPath,
      });
      expect(await draftSnapshot(page, designId)).toEqual(edited);
      expect(siblingDrafts()).toHaveLength(0);
      expect(await reopenEventsForConstruct(page, finalized.constructId)).toEqual([
        { reopenedDesignId: designId, idempotencyKey: reopenInput.idempotencyKey },
      ]);

      await companion.close();
      companion = null;
      await closeAndVerifyExited(app);
      app = null;
      ({ app, page } = await launchApp(userData, workspace.dir, errors));
      companion = await connectCompanion(page);
      const cold = await callStdioTool<ReopenResult>(
        companion,
        'reopen_accepted_assembly',
        reopenInput
      );
      expect(cold).toMatchObject({
        idempotentReplay: true,
        designId,
        draftPath: reopened.draftPath,
      });
      expect(await draftSnapshot(page, designId)).toMatchObject({
        name: EDITED_NAME,
        defaultHomologyLength: EDITED_HOMOLOGY,
      });
      expect(siblingDrafts()).toHaveLength(0);

      const beforeDraftVersion = (await draftSnapshot(page, designId)).version;
      const validated = await callStdioTool<{
        drafted: boolean;
        version: number;
        validationErrors: unknown[];
      }>(companion, 'draft_design_assembly', {
        designId,
        expectedVersion: beforeDraftVersion,
      });
      expect(validated).toMatchObject({ drafted: true, validationErrors: [] });
      await waitForMirrorIdle(page, designId);
      const version = validated.version;
      const nextPreview = await callStdioTool<{
        canFinalize: boolean;
        previewFingerprint: string;
        blockers: unknown[];
      }>(companion, 'preview_finalize_design_assembly', {
        designId,
        expectedDesignVersion: version,
      });
      expect(nextPreview.blockers).toEqual([]);
      const next = await callStdioTool<FinalizeResult>(companion, 'finalize_design_assembly', {
        designId,
        expectedDesignVersion: version,
        previewFingerprint: nextPreview.previewFingerprint,
        idempotencyKey: 'e2e2697-finalize-package-copy',
      });
      expect(next).toMatchObject({ status: 'completed', constructId: finalized.constructId });
      expect(next.acceptedAssemblyVersionId).not.toBe(finalized.acceptedAssemblyVersionId);
      expect(existsSync(reopened.draftPath)).toBe(false);
      expect(member()).toBeUndefined();
      expect(siblingDrafts()).toHaveLength(0);
      const consumedRetry = await callStdioToolExpectingRejection(
        companion,
        'reopen_accepted_assembly',
        reopenInput
      );
      expect(consumedRetry).toMatchObject({ code: 'REOPEN_REJECTED', stateChanged: 'unknown' });
      expect(consumedRetry.message).toMatch(/consumed or removed/);

      expect(errors, errors.join('\n')).toEqual([]);
    } finally {
      await companion?.close().catch(() => undefined);
      await cleanupWebGLElectron(app, userData);
      workspace.cleanup();
    }
  });
});

async function launchApp(
  userData: string,
  workspaceDir: string,
  errors: string[]
): Promise<{ app: ElectronApplication; page: Page }> {
  const env = createWebGLElectronEnv();
  env.WAYPOINT_E2E_REQUIRE_SESSION_MATCH = '1';
  env.DNAFORGE_MCP_AGENT_IDENTITY = MCP_AGENT_IDENTITY;
  env.DNAFORGE_MCP_GRANT_CAPABILITIES = JSON.stringify(MCP_CAPABILITIES);
  const app = await _electron.launch({
    args: [
      ELECTRON_MAIN,
      '--e2e',
      `--user-data-dir=${userData}`,
      `--workspace=${workspaceDir}`,
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    env,
    timeout: 30_000,
  });
  const startupDiagnostics: string[] = [];
  app.process().stderr?.on('data', (chunk: Buffer) => {
    startupDiagnostics.push(`electron stderr: ${chunk.toString('utf8').trim()}`);
  });
  let page: Page;
  try {
    page = await app.firstWindow();
  } catch (error) {
    throw new Error(`${String(error)}\n${startupDiagnostics.join('\n')}`);
  }
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (/reopen|DesignArtifactMirror|accepted assembly/i.test(text)) {
      errors.push(`console: ${text}`);
    }
  });
  await prepareWebGLPage(page);
  await page.waitForFunction(
    (root) =>
      (window as unknown as { __test?: { getWorkspaceRootPaths?: () => string[] } }).__test
        ?.getWorkspaceRootPaths?.()
        .includes(root) ?? false,
    workspaceDir,
    { timeout: 30_000 }
  );
  return { app, page };
}

async function connectCompanion(page: Page): Promise<Client> {
  const apiUrl = await getApiUrl(page);
  await waitForSidecar(apiUrl);
  const connection = await sidecarConnection(page);
  const transport = createDevMcpStdioTransport({
    apiUrl: connection.apiUrl,
    sessionToken: connection.sessionToken,
    agentIdentity: MCP_AGENT_IDENTITY,
    capabilities: MCP_CAPABILITIES,
  });
  const client = new Client({ name: 'e2e2697-reopen-retry-electron-e2e', version: '0.0.0' });
  await client.connect(transport);
  return client;
}

async function draftSnapshot(page: Page, designId: string): Promise<DraftSnapshot> {
  return page.evaluate((id) => {
    const design = (window as unknown as AcceptedAssemblyScenarioWindow).__test!.getDesignStore()
      .designs[id] as SequenceDesign | undefined;
    if (!design) throw new Error(`draft ${id} is not loaded`);
    return {
      name: design.name,
      defaultHomologyLength: design.defaultHomologyLength,
      version: design.version,
      updatedAt: new Date(design.updatedAt).toISOString(),
      constructId: design.constructId,
      parentAcceptedAssemblyVersionId: design.parentAcceptedAssemblyVersionId,
    };
  }, designId);
}

async function findDesignTab(
  page: Page,
  designId: string
): Promise<{ panelId: string; tabId: string } | null> {
  return page.evaluate(
    (id) =>
      (window as unknown as AcceptedAssemblyScenarioWindow)
        .__test!.getCanvasStore()
        .findTab('design', id),
    designId
  );
}

async function waitForMirrorIdle(page: Page, designId: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            (
              window as unknown as AcceptedAssemblyScenarioWindow
            ).__test!.hasPendingDesignArtifactMirror(id),
          designId
        ),
      { timeout: 10_000 }
    )
    .toBe(false);
}
