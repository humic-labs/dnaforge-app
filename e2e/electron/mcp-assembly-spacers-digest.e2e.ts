// @electron-lane linux
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
  printWebGLElectronDiagnostics,
  prepareWebGLElectron,
} from './fixtures/webgl-electron';
import { createTestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { useStdioClient } from './helpers/mcp-client-lifecycle';
import { resolveSequenceDocumentId } from './electron-fixtures';
import { waitForPackagedSequence } from './helpers/workspace-file-tree-readiness';

const DEFAULT_BRIDGE_PORT = '19168';
const DEFAULT_BRIDGE_TOKEN = 'test';
process.env.DNAFORGE_RENDERER_BRIDGE_PORT ??= DEFAULT_BRIDGE_PORT;
process.env.DNAFORGE_RENDERER_BRIDGE_TOKEN ??= DEFAULT_BRIDGE_TOKEN;
process.env.DNAFORGE_MCP_SESSION_TOKEN ??=
  process.env.DNAFORGE_RENDERER_BRIDGE_TOKEN ?? DEFAULT_BRIDGE_TOKEN;

const MCP_AGENT_IDENTITY = 'e2e1687-assembly-mcp-e2e';

const MCP_CAPABILITIES = [
  'read-workspace',
  'read-sequences',
  'edit-assembly',
  'create-entity',
  'modify-tabs',
].join(',');

type McpBody = {
  ok?: boolean;
  jobId?: string;
  status?: string;
  result?: {
    ok?: boolean;
    result?: unknown;
    audit_id?: string;
  };
  error?: unknown;
};

type ActionResource = {
  ok: true;
  resource: {
    action: {
      toolName?: string;
      result?: {
        ok?: boolean;
        result?: {
          mutation?: { effect?: string };
        };
      };
    };
    auditRecords: Array<{
      actorKind: string;
      sideEffects?: string[];
      capabilityCheck?: { reason?: string; satisfied?: boolean };
    }>;
  };
};

async function callMcpTool(
  apiUrl: string,
  name: string,
  args: unknown
): Promise<{ status: number; body: McpBody }> {
  const response = await fetch(`${apiUrl.replace(/\/+$/, '')}/mcp/call`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-DNAForge-Session': process.env.DNAFORGE_MCP_SESSION_TOKEN ?? DEFAULT_BRIDGE_TOKEN,
      'X-DNAForge-Agent-Identity': MCP_AGENT_IDENTITY,
      'X-DNAForge-Agent-Capabilities': MCP_CAPABILITIES,
    },
    body: JSON.stringify({ name, arguments: args }),
  });
  return { status: response.status, body: (await response.json()) as McpBody };
}

function toolResult<T = Record<string, unknown>>(response: { status: number; body: McpBody }): T {
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  expect(response.body, JSON.stringify(response.body)).toMatchObject({
    ok: true,
    status: 'completed',
    result: { ok: true },
  });
  return response.body.result?.result as T;
}

type McpTestWorkspace = ReturnType<typeof createTestWorkspace>;

const test = base.extend<{
  electronApp: ElectronApplication;
  page: Page;
  workspace: McpTestWorkspace;
}>({
  electronApp: async ({ workspace }, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-e2e1687-mcp-${process.pid}-${testInfo.workerIndex}`,
      { sidecarMode: 'isolated' }
    );
    let app: ElectronApplication | null = null;
    try {
      const env = createWebGLElectronEnv();

      env.WAYPOINT_E2E_REQUIRE_SESSION_MATCH = '1';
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
      await prepareWebGLElectron(app, userData);
      await use(app);
    } finally {
      if (app && testInfo.status !== testInfo.expectedStatus) {
        printWebGLElectronDiagnostics(app);
      }
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    page.on('console', (message) => {
      const text = message.text();
      if (message.type() === 'error' && !text.includes('Failed to load resource')) {
        console.error('[renderer error]', text);
      }
    });
    await prepareWebGLPage(page);
    await use(page);
  },
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'e2e1687-mcp-assembly',
      fixture: 'smallCircular',
    });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test.describe('assembly spacers + virtual digest over real MCP', () => {
  test('builds a Gibson assembly with a spacer, and the SPACER REACHES THE PRODUCT', async ({
    page,
    workspace,
  }, testInfo) => {
    test.setTimeout(180_000);
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    await waitForPackagedSequence(workspace.dir, workspace.gbFile);
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');

    const design = toolResult<{ designId: string }>(
      await callMcpTool(apiUrl, 'create_design', {
        name: 'E2E-1687 gibson',
        assemblyMethod: 'gibson',
      })
    );

    for (const range of [
      { start: 1, end: 400 },
      { start: 800, end: 1200 },
    ]) {
      toolResult(
        await callMcpTool(apiUrl, 'add_design_region', {
          designId: design.designId,
          documentId,
          ...range,
        })
      );
    }

    const before = toolResult<{
      slotCount: number;
      junctionCount: number;
      slots: Array<{ slotIndex: number; isEmpty: boolean; occupantFingerprint: string }>;
      composedSequence: string;
    }>(await callMcpTool(apiUrl, 'get_design', { designId: design.designId }));

    expect(before.slotCount).toBe(2);
    expect(before.slots.every((slot) => slot.isEmpty === false)).toBe(true);
    expect(before.slots.every((slot) => slot.occupantFingerprint.length > 0)).toBe(true);

    expect(before.junctionCount).toBe(2);

    const spacerResponse = await callMcpTool(apiUrl, 'set_junction_spacer', {
      designId: design.designId,
      junctionIndex: 0,
      sequence: 'gccggc',
      name: 'linker',
    });
    const spacer = toolResult<{
      status: string;
      spacer: { sequence: string; junctionIndex: number } | null;
      revalidationRequired: boolean;
      versionGuardApplied: boolean;
    }>(spacerResponse);

    expect(spacer.status).toBe('applied');
    expect(spacer.spacer?.sequence).toBe('GCCGGC');
    expect(spacer.revalidationRequired).toBe(true);

    expect(spacer.versionGuardApplied).toBe(false);

    const after = toolResult<{
      composedSequence: string;
      gaps: Array<{ junctionIndex: number; spacer: { sequence: string } | null }>;
    }>(await callMcpTool(apiUrl, 'get_design', { designId: design.designId }));

    expect(after.composedSequence).toContain('GCCGGC');
    expect(after.composedSequence.length).toBe(before.composedSequence.length + 6);
    expect(after.gaps.find((gap) => gap.junctionIndex === 0)?.spacer?.sequence).toBe('GCCGGC');

    const actionId = successfulActionId(spacerResponse);
    const action = await readActionResource(apiUrl, actionId);
    expect(action).not.toBeNull();
    expect(action?.resource.action).toMatchObject({
      toolName: 'set_junction_spacer',
      result: {
        ok: true,
        result: {
          mutation: { effect: 'set_junction_spacer' },
        },
      },
    });
    expect(action?.resource.auditRecords).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ actorKind: 'agent' }),
        expect.objectContaining({
          actorKind: 'renderer',
          sideEffects: expect.arrayContaining(['mutating']),
          capabilityCheck: expect.objectContaining({ satisfied: true }),
        }),
      ])
    );

    const transport = await createElectronMcpStdioTransport(page);
    const companion = new Client({ name: 'e2e1687-live-electron-e2e', version: '0.0.0' });
    await useStdioClient(
      companion,
      transport,
      async () => {
        const listed = await companion.listTools();
        expect(listed.tools.map((entry) => entry.name)).toEqual(
          expect.arrayContaining([
            'get_design',
            'set_junction_spacer',
            'virtual_digest',
            'place_digest_fragment',
            'remove_design_region',
            'reorder_design_regions',
            'plan_overhang_optimization',
            'apply_overhang_optimization',
          ])
        );
        const stdioRead = await companion.callTool({
          name: 'get_design',
          arguments: { designId: design.designId },
        });
        expect(stdioRead.isError).not.toBe(true);
        expect(stdioRead.structuredContent).toMatchObject({
          ok: true,
          result: {
            composedSequence: after.composedSequence,
          },
        });
      },
      {
        label: 'live-companion',
        observe: (observation) =>
          testInfo.attach('live-companion-' + observation.phase, {
            body: Buffer.from(JSON.stringify(observation)),
            contentType: 'application/json',
          }),
      }
    );
  });

  test('a stale write is REFUSED structurally, not as a handler crash', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    await waitForPackagedSequence(workspace.dir, workspace.gbFile);
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');

    const design = toolResult<{ designId: string }>(
      await callMcpTool(apiUrl, 'create_design', {
        name: 'E2E-1687 stale',
        assemblyMethod: 'gibson',
      })
    );
    for (const range of [
      { start: 1, end: 300 },
      { start: 600, end: 900 },
    ]) {
      toolResult(
        await callMcpTool(apiUrl, 'add_design_region', {
          designId: design.designId,
          documentId,
          ...range,
        })
      );
    }

    const read = toolResult<{ version: number }>(
      await callMcpTool(apiUrl, 'get_design', { designId: design.designId })
    );

    toolResult(
      await callMcpTool(apiUrl, 'set_junction_spacer', {
        designId: design.designId,
        junctionIndex: 0,
        sequence: 'AAA',
      })
    );

    const stale = await callMcpTool(apiUrl, 'set_junction_spacer', {
      designId: design.designId,
      junctionIndex: 0,
      sequence: 'TTT',
      expectedDesignVersion: read.version,
    });

    expect(stale.status).toBe(200);
    expect(stale.body).toMatchObject({ ok: false, status: 'failed' });
    const error = stale.body.error as {
      code?: string;
      details?: { status?: string; stateChanged?: unknown };
    };
    expect(error.details?.status).toBe('rejected');
    expect(error.code).toBe('stale-design-version');
    expect(error.details?.stateChanged).toBe(false);
  });

  test('digests the plasmid and keeps CUT-SIDE ORIENTED ends, not flat overhangs', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(180_000);
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    await waitForPackagedSequence(workspace.dir, workspace.gbFile);
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');

    const digest = toolResult<{
      error?: string;
      digestSnapshotId?: string;
      topology?: string;
      fragmentCount?: number;
      fragments?: Array<{
        fragmentCandidateId: string;
        startPosition: number;
        start1: number;
        ggType: string;
        hasInternalSites: boolean;
        upstream: { rdEnd: Record<string, unknown> | null };
      }>;
    }>(
      await callMcpTool(apiUrl, 'virtual_digest', {
        documentId,
        enzymes: ['BsmBI'],
      })
    );

    expect(digest.error).toBeUndefined();
    expect(digest.topology).toBe('circular');
    expect(digest.digestSnapshotId).toBeTruthy();
    expect(digest.fragmentCount).toBeGreaterThan(0);
    expect(digest.fragments?.length).toBe(digest.fragmentCount);

    let orientedEndCount = 0;
    for (const fragment of digest.fragments!) {
      expect(fragment.start1).toBe(fragment.startPosition + 1);

      if (fragment.upstream.rdEnd) {
        orientedEndCount += 1;
        expect(fragment.upstream.rdEnd).toHaveProperty('overhangType');
        expect(fragment.upstream.rdEnd).toHaveProperty('strand');
      }

      expect(fragment.fragmentCandidateId).toContain(digest.digestSnapshotId!);
    }
    expect(orientedEndCount).toBeGreaterThan(0);
  });

  test('builds a Golden Gate RD+PCR design and can verify the placed physical ends', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(180_000);
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    await waitForPackagedSequence(workspace.dir, workspace.gbFile);
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');

    const design = toolResult<{ designId: string; goldenGateEnzyme: string | null }>(
      await callMcpTool(apiUrl, 'create_design', {
        name: 'E2E-1687 Golden Gate RD + PCR',
        assemblyMethod: 'goldengate',
        goldenGateEnzyme: 'BsmBI',
      })
    );
    expect(design.goldenGateEnzyme).toBe('BsmBI');

    toolResult(
      await callMcpTool(apiUrl, 'add_design_region', {
        designId: design.designId,
        documentId,
        start: 1501,
        end: 1880,
      })
    );

    const before = toolResult<{
      version: number;
      composedSequence: string;
      slots: Array<{
        regionId: string;
        occupantFingerprint: string;
        sourceType: string | null;
      }>;
    }>(await callMcpTool(apiUrl, 'get_design', { designId: design.designId }));
    expect(before.slots).toHaveLength(1);
    expect(before.slots[0].sourceType).toBe('pcr');

    const digest = toolResult<{
      digestSnapshotId: string;
      fragments: Array<{
        fragmentCandidateId: string;
        length: number;
        ggType: string;
        hasInternalSites: boolean;
        upstream: { rdEnd: Record<string, unknown> | null };
        downstream: { rdEnd: Record<string, unknown> | null };
      }>;
    }>(
      await callMcpTool(apiUrl, 'virtual_digest', {
        documentId,
        enzymes: ['BsmBI'],
      })
    );
    const candidate = digest.fragments.find(
      (fragment) =>
        (fragment.ggType === 'insert' || fragment.ggType === 'backbone') &&
        fragment.hasInternalSites === false &&
        fragment.upstream.rdEnd !== null &&
        fragment.downstream.rdEnd !== null
    );
    expect(candidate, JSON.stringify(digest.fragments)).toBeDefined();

    const placed = toolResult<{
      status: string;
      designVersion: number;
      slots: Array<{ sourceType: string | null; rdSourceEnzyme: string | null }>;
    }>(
      await callMcpTool(apiUrl, 'place_digest_fragment', {
        designId: design.designId,
        documentId,
        enzymes: ['BsmBI'],
        digestSnapshotId: digest.digestSnapshotId,
        fragmentCandidateId: candidate!.fragmentCandidateId,
        idempotencyKey: 'placement-1',
        mode: 'insert_before',
        targetRegionId: before.slots[0].regionId,
        expectedSlotFingerprint: before.slots[0].occupantFingerprint,
        expectedDesignVersion: before.version,
      })
    );
    expect(placed.status).toBe('applied');
    expect(placed.slots.map((slot) => slot.sourceType)).toEqual(['rd', 'pcr']);
    expect(placed.slots[0].rdSourceEnzyme).toBe('BsmBI');

    const after = toolResult<{
      composedSequence: string;
      regions: Array<{
        sourceType: string | null;
        length: number;
        ggType: string | null;
        rdSourceEnzyme: string | null;
        rdEnds: {
          upstream: Record<string, unknown> | null;
          downstream: Record<string, unknown> | null;
        } | null;
      }>;
      assemblyIssues: Array<{ kind: string }>;
    }>(await callMcpTool(apiUrl, 'get_design', { designId: design.designId }));

    expect(after.regions.map((region) => region.sourceType)).toEqual(['rd', 'pcr']);
    const placedRegion = after.regions[0];
    expect(placedRegion.ggType).toBe(candidate!.ggType);
    expect(placedRegion.rdSourceEnzyme).toBe('BsmBI');
    expect(placedRegion.rdEnds?.upstream).toMatchObject(candidate!.upstream.rdEnd!);
    expect(placedRegion.rdEnds?.downstream).toMatchObject(candidate!.downstream.rdEnd!);
    expect(after.composedSequence.length).toBe(before.composedSequence.length + candidate!.length);
    expect(
      after.assemblyIssues.some((issue) =>
        ['gg-duplicate-overhang', 'gg-self-ligation'].includes(issue.kind)
      )
    ).toBe(false);
  });

  test('reads the five real assembly pipeline scenarios without losing product or RD identity', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);

    const scenarios: Array<{
      presetId: string;
      scenarioId: string;
      method: 'gibson' | 'nebuilder' | 'goldengate';
      sourceTypes: Array<'pcr' | 'rd'>;
      spacerLengths: number[];
      primerFragmentIndices: number[];
      goldenGateJunctionCount: number;
    }> = [
      {
        presetId: 'real-assembly-gibson-pcr-pcr-spacer',
        scenarioId: 'gibson-pcr-pcr-spacer',
        method: 'gibson',
        sourceTypes: ['pcr', 'pcr'],
        spacerLengths: [6],
        primerFragmentIndices: [0, 1],
        goldenGateJunctionCount: 0,
      },
      {
        presetId: 'real-assembly-gibson-pcr-rd-pcr-two-spacers',
        scenarioId: 'gibson-pcr-rd-pcr-two-spacers',
        method: 'gibson',
        sourceTypes: ['pcr', 'rd', 'pcr'],
        spacerLengths: [5, 7],
        primerFragmentIndices: [0, 2],
        goldenGateJunctionCount: 0,
      },
      {
        presetId: 'real-assembly-gibson-rd-spacer-pcr',
        scenarioId: 'gibson-rd-spacer-pcr',
        method: 'gibson',
        sourceTypes: ['rd', 'pcr'],
        spacerLengths: [5],
        primerFragmentIndices: [1],
        goldenGateJunctionCount: 0,
      },
      {
        presetId: 'real-assembly-nebuilder-rd-spacer',
        scenarioId: 'nebuilder-rd-spacer',
        method: 'nebuilder',
        sourceTypes: ['rd', 'pcr'],
        spacerLengths: [5],
        primerFragmentIndices: [1],
        goldenGateJunctionCount: 0,
      },
      {
        presetId: 'real-assembly-goldengate-pcr-pcr-spacer',
        scenarioId: 'goldengate-pcr-pcr-spacer',
        method: 'goldengate',
        sourceTypes: ['pcr', 'pcr'],
        spacerLengths: [6],
        primerFragmentIndices: [0, 1],
        goldenGateJunctionCount: 2,
      },
    ];

    for (const scenario of scenarios) {
      const applied = await page.evaluate(async (presetId) => {
        const bridge = (
          window as unknown as {
            __scenarios?: { applyDevScenarioPreset?: (id: string) => Promise<void> };
          }
        ).__scenarios;
        if (!bridge?.applyDevScenarioPreset) return false;
        await bridge.applyDevScenarioPreset(presetId);
        return true;
      }, scenario.presetId);
      expect(applied, `applyDevScenarioPreset(${scenario.presetId}) failed`).toBe(true);

      const design = toolResult<PipelineDesignProjection>(
        await callMcpTool(apiUrl, 'get_design', {
          designId: `real-assembly-pipeline-design:${scenario.scenarioId}`,
          level: 'detail',
        })
      );

      expect(design.assemblyMethod).toBe(scenario.method);
      expect(design.assemblyState).toBe('ready');
      expect(design.status).toBe('computed');
      expect(design.regions.map((region) => region.sourceType)).toEqual(scenario.sourceTypes);
      expect(design.spacers.map((spacer) => spacer.length)).toEqual(scenario.spacerLengths);
      expect(design.primers.map((pair) => pair.fragmentIndex)).toEqual(
        scenario.primerFragmentIndices
      );
      expect(design.goldenGateJunctions).toHaveLength(scenario.goldenGateJunctionCount);
      expect(design.spacerIntegrityWarnings).toEqual([]);
      expect(design.blocksRun).toBe(false);
      expect(design.blocksFinalize).toBe(false);
      expect(design.blocksExport).toBe(false);

      const expectedLength =
        design.regions.reduce(
          (total, region) => total + effectiveProjectedRegionLength(region, scenario.method),
          0
        ) + design.spacers.reduce((total, spacer) => total + spacer.length, 0);
      expect(
        design.composedSequence.length,
        `${scenario.scenarioId} composed product length: ${JSON.stringify({
          regions: design.regions,
          spacers: design.spacers,
        })}`
      ).toBe(expectedLength);

      for (const spacer of design.spacers) {
        const offset = spacerProductOffset(design, spacer.junctionIndex, scenario.method);
        expect(
          design.composedSequence.slice(offset, offset + spacer.length),
          `${scenario.scenarioId} spacer at junction ${spacer.junctionIndex}`
        ).toBe(spacer.sequence);
      }

      for (const region of design.regions.filter((candidate) => candidate.sourceType === 'rd')) {
        expect(region.rdSourceEnzyme).toBeTruthy();
        expect(region.rdEnds).not.toBeNull();
        for (const end of [region.rdEnds?.upstream, region.rdEnds?.downstream]) {
          expect(end).not.toBeNull();
          expect(end?.overhangType).toEqual(expect.any(String));
          expect(end?.strand).toMatch(/^(forward|reverse)$/);
        }
      }

      if (scenario.method === 'goldengate') {
        expect(design.goldenGateJunctions.every((junction) => junction.isValid)).toBe(true);
        expect(
          design.assemblyIssues.some((issue) =>
            ['gg-duplicate-overhang', 'gg-self-ligation'].includes(issue.kind)
          )
        ).toBe(false);
      }
    }
  });

  test('reports a Golden Gate design as BLOCKED when a part has an internal site', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(180_000);
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    await waitForPackagedSequence(workspace.dir, workspace.gbFile);
    const documentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');

    const digest = toolResult<{
      error?: string;
      sequenceLength: number;
      cutSiteCount: number;
      fragments: Array<{
        upstream: {
          rdEnd: {
            recognitionStart: number | null;
            recognitionEnd: number | null;
          } | null;
        };
        downstream: {
          rdEnd: {
            recognitionStart: number | null;
            recognitionEnd: number | null;
          } | null;
        };
      }>;
    }>(
      await callMcpTool(apiUrl, 'virtual_digest', {
        documentId,
        enzymes: ['BsmBI'],
      })
    );
    expect(digest.error).toBeUndefined();
    expect(digest.cutSiteCount).toBeGreaterThan(0);
    const recognitionStart = digest.fragments
      .flatMap((fragment) => [fragment.upstream.rdEnd, fragment.downstream.rdEnd])
      .find(
        (end) =>
          typeof end?.recognitionStart === 'number' &&
          typeof end.recognitionEnd === 'number' &&
          end.recognitionEnd > end.recognitionStart
      )?.recognitionStart;
    expect(recognitionStart).toEqual(expect.any(Number));

    const design = toolResult<{ designId: string; goldenGateEnzyme: string | null }>(
      await callMcpTool(apiUrl, 'create_design', {
        name: 'E2E-1687 gg',
        assemblyMethod: 'goldengate',
        goldenGateEnzyme: 'BsmBI',
      })
    );

    expect(design.goldenGateEnzyme).toBe('BsmBI');

    const regionStart = Math.max(1, recognitionStart! - 89);
    const regionEnd = Math.min(digest.sequenceLength, recognitionStart! + 90);
    toolResult(
      await callMcpTool(apiUrl, 'add_design_region', {
        designId: design.designId,
        documentId,
        start: regionStart,
        end: regionEnd,
      })
    );

    const state = toolResult<{
      validationErrorCount: number;
      validationErrors: Array<{ severity: string }>;
      assemblyIssues: Array<{
        kind: string;
        severity: string;
        gates: { run: boolean; finalize: boolean };
      }>;
      blocksFinalize: boolean;
    }>(await callMcpTool(apiUrl, 'get_design', { designId: design.designId }));

    expect(Array.isArray(state.assemblyIssues)).toBe(true);
    const internal = state.assemblyIssues.filter((issue) => issue.kind === 'gg-internal-site');
    expect(internal.length).toBeGreaterThan(0);
    expect(internal[0].gates.finalize).toBe(true);
    expect(state.blocksFinalize).toBe(true);

    const runBlocking = state.assemblyIssues.filter(
      (issue) => issue.severity === 'error' && issue.gates.run
    );
    const legacyErrors = state.validationErrors.filter((item) => item.severity === 'error');
    expect(internal[0].gates.run).toBe(false);
    expect(runBlocking.map((issue) => issue.kind)).toEqual(['assembly-min-fragments']);
    expect(state.validationErrorCount, JSON.stringify(runBlocking)).toBe(
      Math.max(runBlocking.length, legacyErrors.length)
    );
  });
});

type PipelineRdEnd = {
  overhang: string | null;
  overhangType: string | null;
  retainedScarLength: number | null;
  nebuilderResectionBases: number | null;
  strand: string | null;
};

type PipelineRegion = {
  sourceType: string | null;
  length: number;
  rdSourceEnzyme: string | null;
  rdEnds: {
    upstream: PipelineRdEnd | null;
    downstream: PipelineRdEnd | null;
  } | null;
};

type PipelineDesignProjection = {
  assemblyMethod: string;
  assemblyState: string;
  status: string;
  composedSequence: string;
  regions: PipelineRegion[];
  spacers: Array<{ junctionIndex: number; sequence: string; length: number }>;
  primers: Array<{ fragmentIndex: number }>;
  goldenGateJunctions: Array<{ isValid: boolean }>;
  spacerIntegrityWarnings: unknown[];
  assemblyIssues: Array<{ kind: string }>;
  blocksRun: boolean;
  blocksFinalize: boolean;
  blocksExport: boolean;
};

function effectiveProjectedRegionLength(
  region: PipelineRegion,
  method: 'gibson' | 'nebuilder' | 'goldengate'
): number {
  if (region.sourceType !== 'rd' || method === 'goldengate') return region.length;

  const upstream = region.rdEnds?.upstream;
  const downstream = region.rdEnds?.downstream;
  const automaticUpstreamTrim =
    upstream?.overhangType === '5_prime'
      ? typeof upstream.retainedScarLength === 'number' && upstream.retainedScarLength > 0
        ? upstream.retainedScarLength
        : (upstream.overhang?.length ?? 0)
      : 0;
  const nebuilderUpstreamTrim =
    method === 'nebuilder' ? clampProjectedResection(upstream?.nebuilderResectionBases) : 0;
  const nebuilderDownstreamTrim =
    method === 'nebuilder' ? clampProjectedResection(downstream?.nebuilderResectionBases) : 0;
  const upstreamTrim = Math.min(
    region.length,
    Math.max(automaticUpstreamTrim, nebuilderUpstreamTrim)
  );
  const downstreamTrim = Math.min(
    Math.max(0, region.length - upstreamTrim),
    nebuilderDownstreamTrim
  );
  return region.length - upstreamTrim - downstreamTrim;
}

function clampProjectedResection(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(10, Math.floor(value)));
}

function spacerProductOffset(
  design: PipelineDesignProjection,
  junctionIndex: number,
  method: 'gibson' | 'nebuilder' | 'goldengate'
): number {
  const basesThroughJunction = design.regions
    .slice(0, junctionIndex + 1)
    .reduce((total, region) => total + effectiveProjectedRegionLength(region, method), 0);
  const priorSpacerBases = design.spacers
    .filter((spacer) => spacer.junctionIndex < junctionIndex)
    .reduce((total, spacer) => total + spacer.length, 0);
  return basesThroughJunction + priorSpacerBases;
}

function successfulActionId(response: { status: number; body: McpBody }): string {
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  expect(response.body.jobId, JSON.stringify(response.body)).toEqual(expect.any(String));
  return response.body.jobId!;
}

async function readActionResource(
  apiUrl: string,
  actionId: string
): Promise<ActionResource | null> {
  const response = await fetch(
    `${apiUrl.replace(/\/+$/, '')}/mcp/actions/${encodeURIComponent(actionId)}`,
    {
      headers: {
        'X-DNAForge-Session': process.env.DNAFORGE_MCP_SESSION_TOKEN ?? DEFAULT_BRIDGE_TOKEN,
        'X-DNAForge-Agent-Identity': MCP_AGENT_IDENTITY,
        'X-DNAForge-Agent-Capabilities': 'read-workspace',
      },
    }
  );
  if (!response.ok) return null;
  const body = (await response.json()) as { ok?: boolean; resource?: ActionResource['resource'] };
  if (body.ok !== true || !body.resource) return null;
  return { ok: true, resource: body.resource };
}

async function getApiUrl(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const api = (
      window as unknown as { electronAPI?: { config?: { getApiUrl?: () => Promise<string> } } }
    ).electronAPI;
    const url = await api?.config?.getApiUrl?.();
    if (!url) throw new Error('Electron config bridge did not return an API URL.');
    return url;
  });
}

async function waitForSidecar(apiUrl: string): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          const response = await fetch(`${apiUrl.replace(/\/+$/, '')}/health`);
          return response.ok ? 'ok' : `http-${response.status}`;
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
      { timeout: 45_000, intervals: [250, 500, 1000] }
    )
    .toBe('ok');
}
