// @electron-lane macos-gpu
import { declareStandaloneCoordinateFiles } from './helpers/standalone-coordinate-fixture';
import { prepareAgentWorkspace } from './helpers/agent-caller-ready';
import { molecularReadback } from './helpers/molecular-readback-options';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
  type Locator,
} from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
  printWebGLElectronDiagnostics,
  prepareWebGLElectron,
} from './fixtures/webgl-electron';
import {
  MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON,
  shouldSkipMolstarLiveWebglOnThisRunner,
} from './fixtures/molstar-live-webgl';
import { createTestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { collectMolViewSpecObservation } from './helpers/ai-chat-live-model-molviewspec';
import { parseMolecularDocument } from '../../apps/desktop/src/shared/molecular-document';
import {
  molecularDocumentReferenceLocator,
  type MolecularDocumentReference,
} from '../../apps/desktop/src/shared/molecular-document-reference';

type SavedMolecularDocumentResult = {
  referenceId: string;
  revisionId: string;
  structureViewId: string;
  documentReference: MolecularDocumentReference;
  molecularDocumentPath: string;
  molecularDocumentRevision: string;
};

function savedMolecularSnapshot(
  saved: Pick<SavedMolecularDocumentResult, 'molecularDocumentPath' | 'revisionId'>
) {
  const document = parseMolecularDocument(readFileSync(saved.molecularDocumentPath, 'utf8'));
  const revision = document.history.find((entry) => entry.referenceId === saved.revisionId);
  expect(revision).toBeDefined();
  return revision!.snapshot;
}

async function openSavedMolecularReference(page: Page, saved: SavedMolecularDocumentResult) {
  const opened = await page.evaluate(async (id) => {
    const result = await window.__test!.openReferenceById(id);
    if (!result.ok) throw Error('The saved molecular reference did not resolve.');
    return await result.navigation;
  }, saved.referenceId);
  expect(opened).toMatchObject({ tabType: 'structure', entityId: saved.structureViewId });
  await test.info().attach('saved-molecular-reference-destination', {
    body: JSON.stringify(opened),
    contentType: 'application/json',
  });
  const host = page.locator(`[id="tab-content-${opened.tabId}"]`);
  await expect(host).toHaveAttribute(
    'data-testid',
    `tab-content-container-${saved.structureViewId}`
  );
  const panel = host.getByTestId('structure-3d-panel');
  await expect(panel).toHaveCount(1);
  return panel;
}

async function closeMolecularDocumentTab(apiUrl: string, structureViewId: string) {
  const views = expectMcpToolOk<{
    panels: Array<{ tabs: Array<{ id: string; entityId: string }> }>;
  }>(await callMcpTool(apiUrl, 'app_views', { operation: { kind: 'inspect' } }));
  const tab = views.panels
    .flatMap((panel) => panel.tabs)
    .find((tab) => tab.entityId === structureViewId);
  expect(tab).toBeDefined();
  expectMcpToolOk(
    await callMcpTool(apiUrl, 'app_views', { operation: { kind: 'close', tabId: tab!.id } })
  );
}

const DEFAULT_BRIDGE_TOKEN = 'test';

process.env.DNAFORGE_RENDERER_BRIDGE_TOKEN ??= DEFAULT_BRIDGE_TOKEN;
process.env.DNAFORGE_MCP_SESSION_TOKEN ??= process.env.DNAFORGE_RENDERER_BRIDGE_TOKEN;

const MCP_AGENT_IDENTITY = 'e2e114-live-mcp-e2e';
const MCP_CAPABILITIES = [
  'modify-tabs',
  'read-workspace',
  'write-workspace',
  'external-fetch:structure',
  'external-fetch:annotation',
  'create-entity',
].join(',');

const INLINE_ALA_PDB = [
  'HEADER    E2E114 MOLSTAR MCP TEST',
  'ATOM      1  N   ALA A   1      11.104  13.207   7.216  1.00 20.00           N',
  'ATOM      2  CA  ALA A   1      12.560  13.207   7.216  1.00 20.00           C',
  'ATOM      3  C   ALA A   1      13.000  14.620   7.216  1.00 20.00           C',
  'ATOM      4  O   ALA A   1      12.220  15.560   7.216  1.00 20.00           O',
  'HETATM    5 MG    MG A 601      14.500  13.500   7.216  1.00 20.00          MG',
  'TER',
  'END',
  '',
].join('\n');

const ATOMISTIC_FIXTURE_PRESENTATION = {
  dnaforge_presentation_override: {
    reason:
      'This minimal alanine/ion fixture tests the complete supplied atom geometry, colors and camera persistence. It has no folded polymer context; show all supplied atoms atomistically.',
    fields: ['preservePolymerContext'],
  },
};

const INLINE_RNA_CIF = String.raw`data_1IBM_DECODING_TRIPLET
#
_entity.id 1
_entity.type polymer
_entity_poly.entity_id 1
_entity_poly.type polyribonucleotide
#
loop_
_struct_asym.id
_struct_asym.entity_id
A 1
#
loop_
_chem_comp.id
_chem_comp.type
A "RNA linking"
G "RNA linking"
#
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_alt_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_entity_id
_atom_site.label_seq_id
_atom_site.pdbx_PDB_ins_code
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.occupancy
_atom_site.B_iso_or_equiv
_atom_site.pdbx_formal_charge
_atom_site.auth_seq_id
_atom_site.auth_comp_id
_atom_site.auth_asym_id
_atom_site.auth_atom_id
_atom_site.pdbx_PDB_model_num
ATOM   31440 P  P     . G   A  1  1469 ? 183.088 90.381  -7.559   1.00 68.17  ? 1491 G   A P     1
ATOM   31441 O  OP1   . G   A  1  1469 ? 182.876 91.532  -6.658   1.00 54.85  ? 1491 G   A OP1   1
ATOM   31442 O  OP2   . G   A  1  1469 ? 183.683 90.598  -8.895   1.00 54.85  ? 1491 G   A OP2   1
ATOM   31443 O  "O5'" . G   A  1  1469 ? 183.963 89.293  -6.801   1.00 68.17  ? 1491 G   A "O5'" 1
ATOM   31444 C  "C5'" . G   A  1  1469 ? 183.516 88.740  -5.551   1.00 68.17  ? 1491 G   A "C5'" 1
ATOM   31445 C  "C4'" . G   A  1  1469 ? 184.558 87.808  -4.987   1.00 68.17  ? 1491 G   A "C4'" 1
ATOM   31446 O  "O4'" . G   A  1  1469 ? 184.657 86.612  -5.800   1.00 68.17  ? 1491 G   A "O4'" 1
ATOM   31447 C  "C3'" . G   A  1  1469 ? 185.963 88.382  -4.956   1.00 68.17  ? 1491 G   A "C3'" 1
ATOM   31448 O  "O3'" . G   A  1  1469 ? 186.160 89.148  -3.784   1.00 68.17  ? 1491 G   A "O3'" 1
ATOM   31449 C  "C2'" . G   A  1  1469 ? 186.845 87.142  -4.997   1.00 68.17  ? 1491 G   A "C2'" 1
ATOM   31450 O  "O2'" . G   A  1  1469 ? 187.044 86.584  -3.712   1.00 68.17  ? 1491 G   A "O2'" 1
ATOM   31451 C  "C1'" . G   A  1  1469 ? 186.011 86.194  -5.868   1.00 68.17  ? 1491 G   A "C1'" 1
ATOM   31452 N  N9    . G   A  1  1469 ? 186.411 86.175  -7.273   1.00 54.85  ? 1491 G   A N9    1
ATOM   31453 C  C8    . G   A  1  1469 ? 185.935 86.976  -8.283   1.00 54.85  ? 1491 G   A C8    1
ATOM   31454 N  N7    . G   A  1  1469 ? 186.464 86.704  -9.441   1.00 54.85  ? 1491 G   A N7    1
ATOM   31455 C  C5    . G   A  1  1469 ? 187.347 85.665  -9.181   1.00 54.85  ? 1491 G   A C5    1
ATOM   31456 C  C6    . G   A  1  1469 ? 188.205 84.944  -10.053  1.00 54.85  ? 1491 G   A C6    1
ATOM   31457 O  O6    . G   A  1  1469 ? 188.359 85.081  -11.262  1.00 54.85  ? 1491 G   A O6    1
ATOM   31458 N  N1    . G   A  1  1469 ? 188.930 83.979  -9.377   1.00 54.85  ? 1491 G   A N1    1
ATOM   31459 C  C2    . G   A  1  1469 ? 188.850 83.735  -8.035   1.00 54.85  ? 1491 G   A C2    1
ATOM   31460 N  N2    . G   A  1  1469 ? 189.641 82.766  -7.567   1.00 54.85  ? 1491 G   A N2    1
ATOM   31461 N  N3    . G   A  1  1469 ? 188.053 84.393  -7.208   1.00 54.85  ? 1491 G   A N3    1
ATOM   31462 C  C4    . G   A  1  1469 ? 187.333 85.336  -7.847   1.00 54.85  ? 1491 G   A C4    1
ATOM   31463 P  P     . A   A  1  1470 ? 186.951 90.529  -3.878   1.00 76.53  ? 1492 A   A P     1
ATOM   31464 O  OP1   . A   A  1  1470 ? 186.411 91.439  -2.843   1.00 62.49  ? 1492 A   A OP1   1
ATOM   31465 O  OP2   . A   A  1  1470 ? 186.939 90.951  -5.294   1.00 62.49  ? 1492 A   A OP2   1
ATOM   31466 O  "O5'" . A   A  1  1470 ? 188.437 90.127  -3.480   1.00 76.53  ? 1492 A   A "O5'" 1
ATOM   31467 C  "C5'" . A   A  1  1470 ? 188.953 90.422  -2.171   1.00 76.53  ? 1492 A   A "C5'" 1
ATOM   31468 C  "C4'" . A   A  1  1470 ? 190.155 91.325  -2.283   1.00 76.53  ? 1492 A   A "C4'" 1
ATOM   31469 O  "O4'" . A   A  1  1470 ? 190.293 92.102  -1.076   1.00 76.53  ? 1492 A   A "O4'" 1
ATOM   31470 C  "C3'" . A   A  1  1470 ? 191.508 90.666  -2.497   1.00 76.53  ? 1492 A   A "C3'" 1
ATOM   31471 O  "O3'" . A   A  1  1470 ? 191.706 90.397  -3.885   1.00 76.53  ? 1492 A   A "O3'" 1
ATOM   31472 C  "C2'" . A   A  1  1470 ? 192.481 91.717  -1.961   1.00 76.53  ? 1492 A   A "C2'" 1
ATOM   31473 O  "O2'" . A   A  1  1470 ? 192.833 92.694  -2.922   1.00 76.53  ? 1492 A   A "O2'" 1
ATOM   31474 C  "C1'" . A   A  1  1470 ? 191.655 92.390  -0.857   1.00 76.53  ? 1492 A   A "C1'" 1
ATOM   31475 N  N9    . A   A  1  1470 ? 191.974 92.004  0.513    1.00 62.49  ? 1492 A   A N9    1
ATOM   31476 C  C8    . A   A  1  1470 ? 191.955 90.750  1.074    1.00 62.49  ? 1492 A   A C8    1
ATOM   31477 N  N7    . A   A  1  1470 ? 192.289 90.734  2.340    1.00 62.49  ? 1492 A   A N7    1
ATOM   31478 C  C5    . A   A  1  1470 ? 192.543 92.065  2.631    1.00 62.49  ? 1492 A   A C5    1
ATOM   31479 C  C6    . A   A  1  1470 ? 192.934 92.703  3.801    1.00 62.49  ? 1492 A   A C6    1
ATOM   31480 N  N6    . A   A  1  1470 ? 193.145 92.056  4.951    1.00 62.49  ? 1492 A   A N6    1
ATOM   31481 N  N1    . A   A  1  1470 ? 193.104 94.043  3.760    1.00 62.49  ? 1492 A   A N1    1
ATOM   31482 C  C2    . A   A  1  1470 ? 192.884 94.683  2.606    1.00 62.49  ? 1492 A   A C2    1
ATOM   31483 N  N3    . A   A  1  1470 ? 192.507 94.190  1.436    1.00 62.49  ? 1492 A   A N3    1
ATOM   31484 C  C4    . A   A  1  1470 ? 192.353 92.858  1.517    1.00 62.49  ? 1492 A   A C4    1
ATOM   31485 P  P     . A   A  1  1471 ? 192.761 89.277  -4.347   1.00 56.60  ? 1493 A   A P     1
ATOM   31486 O  OP1   . A   A  1  1471 ? 192.392 88.885  -5.727   1.00 42.55  ? 1493 A   A OP1   1
ATOM   31487 O  OP2   . A   A  1  1471 ? 192.882 88.226  -3.295   1.00 42.55  ? 1493 A   A OP2   1
ATOM   31488 O  "O5'" . A   A  1  1471 ? 194.131 90.081  -4.422   1.00 56.60  ? 1493 A   A "O5'" 1
ATOM   31489 C  "C5'" . A   A  1  1471 ? 194.312 91.156  -5.367   1.00 56.60  ? 1493 A   A "C5'" 1
ATOM   31490 C  "C4'" . A   A  1  1471 ? 195.552 91.940  -5.018   1.00 56.60  ? 1493 A   A "C4'" 1
ATOM   31491 O  "O4'" . A   A  1  1471 ? 195.366 92.471  -3.689   1.00 56.60  ? 1493 A   A "O4'" 1
ATOM   31492 C  "C3'" . A   A  1  1471 ? 196.833 91.118  -4.956   1.00 56.60  ? 1493 A   A "C3'" 1
ATOM   31493 O  "O3'" . A   A  1  1471 ? 197.521 91.132  -6.221   1.00 56.60  ? 1493 A   A "O3'" 1
ATOM   31494 C  "C2'" . A   A  1  1471 ? 197.655 91.867  -3.907   1.00 56.60  ? 1493 A   A "C2'" 1
ATOM   31495 O  "O2'" . A   A  1  1471 ? 198.331 92.986  -4.445   1.00 56.60  ? 1493 A   A "O2'" 1
ATOM   31496 C  "C1'" . A   A  1  1471 ? 196.575 92.414  -2.975   1.00 56.60  ? 1493 A   A "C1'" 1
ATOM   31497 N  N9    . A   A  1  1471 ? 196.327 91.667  -1.746   1.00 42.55  ? 1493 A   A N9    1
ATOM   31498 C  C8    . A   A  1  1471 ? 196.154 90.315  -1.572   1.00 42.55  ? 1493 A   A C8    1
ATOM   31499 N  N7    . A   A  1  1471 ? 195.902 89.967  -0.329   1.00 42.55  ? 1493 A   A N7    1
ATOM   31500 C  C5    . A   A  1  1471 ? 195.919 91.172  0.363    1.00 42.55  ? 1493 A   A C5    1
ATOM   31501 C  C6    . A   A  1  1471 ? 195.709 91.494  1.726    1.00 42.55  ? 1493 A   A C6    1
ATOM   31502 N  N6    . A   A  1  1471 ? 195.443 90.590  2.676    1.00 42.55  ? 1493 A   A N6    1
ATOM   31503 N  N1    . A   A  1  1471 ? 195.784 92.799  2.078    1.00 42.55  ? 1493 A   A N1    1
ATOM   31504 C  C2    . A   A  1  1471 ? 196.062 93.710  1.126    1.00 42.55  ? 1493 A   A C2    1
ATOM   31505 N  N3    . A   A  1  1471 ? 196.281 93.532  -0.176   1.00 42.55  ? 1493 A   A N3    1
ATOM   31506 C  C4    . A   A  1  1471 ? 196.190 92.227  -0.498   1.00 42.55  ? 1493 A   A C4    1
#
`;

type MolecularSceneNode = {
  kind: string;
  params?: Record<string, unknown>;
  custom?: Record<string, unknown>;
  children?: MolecularSceneNode[];
};

type MolecularSceneReadback = {
  scene: string;
  renderProfile: { selection: unknown; resolvedProfile: Record<string, unknown> | null };
  native: {
    camera: { position: number[]; target: number[]; up: number[] };
    molecularConnections: Array<{
      attachment: boolean;
      kind: string;
      source: string;
      bondPresent: boolean;
      status: string;
      a: { labelAsymId: string; authSeqId: number; labelAtomId: string };
      b: { labelAsymId: string; authSeqId: number; labelAtomId: string };
    }>;
    components: Array<{
      elementCount: number;
      representations: Array<{
        type: string;
        alpha: number;
        color: number | null;
        colorTheme: string;
        colorThemeParams: {
          carbonColor?: { name: string; params: { value: number } };
          layers?: Array<{
            theme: { name: string; params: Record<string, unknown> };
            selection: {
              name: string;
              params?: unknown;
              paramsSummarized?: boolean;
              exactSource?: string;
            };
          }>;
        };
        sizeTheme: { name: string; params: { value?: number } };
        visuals: string[];
        typeParams: Record<string, unknown>;
      }>;
    }>;
  };
};

type MolecularSelectionReadback = {
  structures: Array<{
    molecularConnections: MolecularSceneReadback['native']['molecularConnections'];
    currentSelection: {
      molstarElementCount: number;
      molstarSelectedResidues: Array<{
        labelAsymId: string;
        position: number;
        compId: string;
        selectedAtomCount: number;
        totalResidueAtomCount: number;
      }>;
    };
  }>;
};

type McpCallBody =
  | {
      ok: true;
      jobId: string;
      status: 'completed';
      result: {
        ok: true;
        result: unknown;
        audit_id: string;
      };
    }
  | {
      ok: false;
      jobId?: string;
      status?: 'failed' | 'canceled';
      error?: {
        code?: string;
        message?: string;
        retriable?: boolean;
        details?: Record<string, unknown>;
      };
    };

type McpCallResponse = {
  status: number;
  body: McpCallBody | Record<string, unknown>;
};

type ActionResource = {
  ok: true;
  resource: {
    action: { error?: { code?: string } | null };
    auditRecords: Array<{
      actorKind: string;
      capabilityCheck?: { reason?: string; satisfied?: boolean };
      sideEffects?: string[];
    }>;
  };
};

type McpTestWorkspace = ReturnType<typeof createTestWorkspace>;

const test = base.extend<{
  electronApp: ElectronApplication;
  page: Page;
  workspace: McpTestWorkspace;
}>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({ workspace }, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-molstar-mcp-${process.pid}-${testInfo.workerIndex}`,
      { sidecarMode: 'isolated' }
    );
    let app: ElectronApplication | null = null;
    try {
      const env = createWebGLElectronEnv();
      delete env.DNAFORGE_RENDERER_BRIDGE_PORT;
      env.DNAFORGE_BACKGROUND_WINDOW = '1';
      env.WAYPOINT_E2E_REQUIRE_SESSION_MATCH = '1';

      delete env.ELECTRON_DISABLE_GPU;
      if (process.env.CI && process.platform === 'linux') {
        env.WAYPOINT_E2E_FORCE_SWIFTSHADER = '1';
        env.LIBGL_ALWAYS_SOFTWARE ??= '1';
      }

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
      if (testInfo.status !== testInfo.expectedStatus) {
        if (app) printWebGLElectronDiagnostics(app);
        try {
          const bootLog = readFileSync(join(userData, 'logs', 'main-boot.log'));
          console.error('[molstar-mcp-main-boot-log]', bootLog.toString('utf8'));
          await testInfo.attach('molstar-mcp-main-boot.log', {
            body: bootLog,
            contentType: 'text/plain',
          });
        } catch {
          console.error('[molstar-mcp-main-boot-log] unavailable');
        }
      }
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp, workspace }, use) => {
    const page = await electronApp.firstWindow();
    page.on('console', (message) => {
      const text = message.text();
      if (message.type() === 'error' && !text.includes('Failed to load resource')) {
        console.error('[renderer error]', text);
      }
    });
    await prepareWebGLPage(page);

    await expect
      .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
        timeout: 45_000,
      })
      .toBe('ready');
    await prepareAgentWorkspace(page, workspace.dir);
    await use(page);
  },
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'molstar-mcp-durable-selection',
      fixture: 'smallCircular',
      additionalFiles: ['structure1fs0Pdb'],
    });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test.skip(shouldSkipMolstarLiveWebglOnThisRunner(), MOLSTAR_LIVE_WEBGL_LINUX_CI_SKIP_REASON);

const it = test.extend({
  workspace: async ({ workspace }, use) => {
    declareStandaloneCoordinateFiles(workspace, ['1FS0.pdb']);
    await use(workspace);
  },
});

test.describe('Molstar MCP tools live bridge', () => {
  test('persists native interaction context and edits the selected story step without stacking geometry', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    const coordinates = readFileSync(
      join(
        __dirname,
        '../../apps/desktop/src/features/page/embeds/structure3d/molstar/fixtures/molecular-attachment-1hrc.cif'
      ),
      'utf8'
    );
    const opened = expectMcpToolOk<{ viewerId: string }>(
      await callMcpTool(apiUrl, 'mol_open_tab', {
        structure: { kind: 'data', format: 'cif', data: coordinates },
        label: 'Native interaction context',
      })
    );
    let structureViewId = opened.viewerId;
    await expect(page.getByTestId('structure-3d-panel')).toHaveAttribute(
      'data-render-state',
      'loaded',
      { timeout: 60_000 }
    );
    const show = () =>
      callMcpTool(apiUrl, 'mol_show_interaction_context', {
        structureViewId,
        selection: 'resn HEC',
      });
    const first = expectMcpToolOk<{
      interactionContext: { environmentAtomCount: number; contactCount: number };
    }>(await show());
    expect(first.interactionContext.contactCount).toBeGreaterThan(0);
    const read = () =>
      waitForMcpToolResponse(
        apiUrl,
        'mol_get_scene',
        { ...molecularReadback.sceneDetails, structureViewId },
        ['PLUGIN_NOT_READY']
      );
    const before = expectMcpToolOk<MolecularSceneReadback>(await read());
    const compiledColorSelections = before.native.components
      .flatMap((component) =>
        component.representations.flatMap(
          (representation) => representation.colorThemeParams.layers ?? []
        )
      )
      .map((layer) => layer.selection)
      .filter((selection) => selection.name === 'expression');
    expect(compiledColorSelections.length).toBeGreaterThan(0);
    for (const selection of compiledColorSelections) {
      expect(selection).toMatchObject({
        paramsSummarized: true,
        exactSource: 'canonical-mvs-scene',
      });
      expect(selection).not.toHaveProperty('params');
    }
    const dropped = JSON.parse(before.scene);
    const removeGuides = (node: MolecularSceneNode) => {
      node.children = node.children?.filter(
        (child) =>
          !(
            child.kind === 'primitives' &&
            child.custom?.dnaforge_interaction_context === 'native-interaction-context-v1'
          )
      );
      node.children?.forEach(removeGuides);
    };
    removeGuides(dropped.root);
    const refusal = await callMcpTool(apiUrl, 'mol_apply_scene', {
      structureViewId,
      scene: JSON.stringify(dropped),
    });
    expect(refusal.body).toMatchObject({
      ok: false,
      error: { code: 'MVS_INTERACTION_CONTACTS_LOST' },
    });
    const retained = expectMcpToolOk<MolecularSceneReadback>(await read());
    expect(retained.scene).toBe(before.scene);
    expect(retained.native.camera).toEqual(before.native.camera);
    const bypassRefusal = await callMcpTool(apiUrl, 'mol_apply_scene', {
      structureViewId,
      scene: JSON.stringify(dropped),
      discardInteractionContext: true,
    });
    expect(bypassRefusal.body).toMatchObject({ ok: false, error: { code: 'INVALID_TOOL_INPUT' } });
    const afterRefusedDiscard = expectMcpToolOk<MolecularSceneReadback>(await read());
    expect(afterRefusedDiscard.scene).toBe(before.scene);
    expectMcpToolOk(await show());
    const repeated = expectMcpToolOk<MolecularSceneReadback>(await read());
    const expectedRoot: MolecularSceneNode = JSON.parse(before.scene).root;
    const matchFocusDirection = (node: MolecularSceneNode) => {
      if (node.kind === 'focus' && Array.isArray(node.params?.direction)) {
        node.params.direction = node.params.direction.map((axis: number) =>
          expect.closeTo(axis, 14)
        );
      }
      node.children?.forEach(matchFocusDirection);
    };
    matchFocusDirection(expectedRoot);
    expect(JSON.parse(repeated.scene).root).toEqual(expectedRoot);
    expect(
      repeated.native.components.find((c) =>
        c.representations.some((r) => r.type === 'ball-and-stick')
      )?.elementCount
    ).toBe(first.interactionContext.environmentAtomCount);
    const single = JSON.parse(repeated.scene);
    const applied = expectMcpToolOk<MolecularSceneReadback>(
      await callMcpTool(apiUrl, 'mol_apply_scene', {
        ...molecularReadback.appliedSceneDetails,
        structureViewId,
        scene: JSON.stringify({
          kind: 'multiple',
          metadata: single.metadata,
          snapshots: [
            { root: single.root, metadata: { title: 'Overview', linger_duration_ms: 1000 } },
            {
              root: structuredClone(single.root),
              metadata: { title: 'Detail', linger_duration_ms: 1000 },
            },
          ],
        }),
      })
    );
    expectMcpToolOk(
      await callMcpTool(apiUrl, 'mol_select_story_step', { structureViewId, index: 1 })
    );
    expectMcpToolOk(await show());
    const story = expectMcpToolOk<MolecularSceneReadback & { story: { activeIndex: number } }>(
      await read()
    );
    expect(story.story.activeIndex).toBe(1);
    expect(JSON.parse(story.scene).snapshots[0].root).toEqual(
      JSON.parse(applied.scene).snapshots[0].root
    );
    const saved = expectMcpToolOk<SavedMolecularDocumentResult>(
      await callMcpTool(apiUrl, 'mol_save_view', {
        structureViewId,
        title: 'Native interaction story',
        caption: 'Computed contacts with source-known covalent attachments.',
        evidence: [],
      })
    );
    structureViewId = saved.structureViewId;
    const row = await page.evaluate(
      (id) => window.__test!.getEntityReferenceForTest(id),
      saved.referenceId
    );
    expect(row).toMatchObject({
      entity_type: 'molecular-document',
      locator: molecularDocumentReferenceLocator(saved.documentReference),
    });
    const stored = savedMolecularSnapshot(saved);
    expect(stored.initialSnapshotIndex).toBe(1);
    expect(stored.coordinates.text).toBe(coordinates);
    const panel = await openSavedMolecularReference(page, saved);
    await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    const reopened = expectMcpToolOk<MolecularSceneReadback & { story: { activeIndex: number } }>(
      await waitForMcpToolResponse(
        apiUrl,
        'mol_get_scene',
        { ...molecularReadback.sceneDetails, structureViewId: saved.structureViewId },
        ['PLUGIN_NOT_READY', 'VIEWER_NOT_FOUND']
      )
    );
    expect(reopened.scene).toBe(stored.scene);
    expect(reopened.story.activeIndex).toBe(1);
    expect(
      reopened.native.molecularConnections
        .filter((c) => c.attachment)
        .every((c) => c.status === 'drawn')
    ).toBe(true);
    const contactsIn = (scene: string) => {
      const d = JSON.parse(scene);
      const roots =
        d.kind === 'multiple'
          ? d.snapshots.map((step: { root: MolecularSceneNode }) => step.root)
          : [d.root];
      const walk = (node: MolecularSceneNode): MolecularSceneNode[] => [
        node,
        ...(node.children ?? []).flatMap(walk),
      ];
      return roots.map((root: MolecularSceneNode) =>
        walk(root)
          .filter(
            (node) =>
              node.kind === 'primitives' &&
              node.custom?.dnaforge_interaction_context === 'native-interaction-context-v1'
          )
          .reduce((sum, node) => sum + (node.children?.length ?? 0), 0)
      );
    };
    expect(contactsIn(reopened.scene)).toEqual([
      first.interactionContext.contactCount,
      first.interactionContext.contactCount,
    ]);
    const screenshot = expectMcpToolOk<{ data: string; mimeType: string }>(
      await callMcpTool(apiUrl, 'mol_capture_screenshot', {
        structureViewId: saved.structureViewId,
      })
    );
    await expectScreenshotHasVisibleStructure(page, screenshot, 'saved native interaction context');
    expect(errors).toEqual([]);
  });

  test('renders and reopens source-known glycan attachments through MCP', async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    const companion = await connectLiveCompanion(page);
    try {
      const catalog = await companion.listTools();
      const apply = catalog.tools.find((tool) => tool.name === 'mol_apply_scene');
      expect(apply?.inputSchema.properties?.renderProfile).toMatchObject({
        type: 'string',
        const: 'default',
      });
    } finally {
      await companion.close();
    }
    const coordinates = readFileSync(
      join(
        __dirname,
        '../../apps/desktop/src/features/page/embeds/structure3d/molstar/fixtures/molecular-attachment-3tyg.cif'
      ),
      'utf8'
    );
    const opened = expectMcpToolOk<{ viewerId: string }>(
      await callMcpTool(apiUrl, 'mol_open_tab', {
        structure: { kind: 'data', format: 'cif', data: coordinates },
        label: '3TYG attachment proof',
      })
    );
    let structureViewId = opened.viewerId;
    const panel = page.getByTestId('structure-3d-panel');
    await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    const starter = expectMcpToolOk<MolecularSceneReadback>(
      await waitForMcpToolResponse(
        apiUrl,
        'mol_get_scene',
        { ...molecularReadback.sceneDetails, structureViewId },
        ['PLUGIN_NOT_READY', 'VIEWER_NOT_FOUND']
      )
    );
    expect(starter.renderProfile).toMatchObject({
      selection: 'default',
      resolvedProfile: {
        id: 'dnaforge-detail',
        version: 12,
        ballAndStick: { sizeFactor: 0.55 },
        atomicOpacity: 1,
      },
    });
    expect(
      starter.native.molecularConnections.filter((connection) => connection.attachment)
    ).toHaveLength(2);
    const document = JSON.parse(starter.scene) as { root: MolecularSceneNode };
    const structure = molecularStructureNode(document);
    structure.children = [
      {
        kind: 'component',
        params: { selector: { label_asym_id: 'A' } },
        children: [
          {
            kind: 'representation',
            params: { type: 'cartoon' },
            children: [
              { kind: 'color', params: { color: '#607d8b' } },
              { kind: 'opacity', params: { opacity: 0.22 } },
            ],
          },
        ],
      },
      ...[
        ['D', '#e0b74c', 'Glycan D attachment'],
        ['E', '#ba76e8', 'Glycan E attachment'],
      ].map(([chain, carbonColor, label]) => ({
        kind: 'component',
        params: { selector: { label_asym_id: chain } },
        children: [
          {
            kind: 'representation',
            params: { type: 'ball_and_stick' },
            custom: {
              dnaforge_carbon_color: carbonColor,
              dnaforge_legend_label: label,
            },
          },
        ],
      })),
    ];
    document.root.children!.push({
      kind: 'camera',
      params: {
        target: starter.native.camera.target,
        position: starter.native.camera.position,
        up: starter.native.camera.up,
      },
    });
    const applied = expectMcpToolOk<MolecularSceneReadback>(
      await callMcpTool(apiUrl, 'mol_apply_scene', {
        ...molecularReadback.appliedSceneDetails,
        structureViewId,
        scene: JSON.stringify(document),
        renderProfile: 'default',
      })
    );
    const attachments = (scene: MolecularSceneReadback) =>
      scene.native.molecularConnections
        .filter((connection) => connection.attachment)
        .map((connection) => {
          const [a, b] = [
            [connection.a.labelAsymId, connection.a.authSeqId, connection.a.labelAtomId],
            [connection.b.labelAsymId, connection.b.authSeqId, connection.b.labelAtomId],
          ].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
          return {
            source: connection.source,
            kind: connection.kind,
            bondPresent: connection.bondPresent,
            status: connection.status,
            a,
            b,
          };
        })
        .sort((a, b) => JSON.stringify(a.a).localeCompare(JSON.stringify(b.a)));
    expect(attachments(applied)).toEqual([
      {
        source: 'deposited-struct_conn',
        kind: 'covalent',
        bondPresent: true,
        status: 'drawn',
        a: ['A', 104, 'ND2'],
        b: ['E', 1, 'C1'],
      },
      {
        source: 'deposited-struct_conn',
        kind: 'covalent',
        bondPresent: true,
        status: 'drawn',
        a: ['A', 121, 'ND2'],
        b: ['D', 1, 'C1'],
      },
    ]);
    const atomic = applied.native.components
      .flatMap((component) => component.representations)
      .filter((representation) => representation.type === 'ball-and-stick');
    expect(atomic).toHaveLength(2);
    expect(atomic.map(effectiveMolecularColorTheme)).toEqual(
      expect.arrayContaining(
        [0xba76e8, 0xe0b74c].map((value) =>
          expect.objectContaining({
            name: 'element-symbol',
            params: expect.objectContaining({
              carbonColor: expect.objectContaining({
                name: 'uniform',
                params: expect.objectContaining({ value }),
              }),
            }),
          })
        )
      )
    );
    for (const representation of atomic)
      expect(representation).toMatchObject({
        alpha: 1,
        typeParams: { sizeFactor: 0.5, sizeAspectRatio: 0.5 },
        sizeTheme: { name: 'uniform', params: { value: 0.55 } },
      });
    await panel
      .getByTestId('structure-color-legend')
      .getByRole('button', { name: 'Select Glycan D attachment', exact: true })
      .click();
    await expect
      .poll(async () => {
        const state = expectMcpToolOk<MolecularSelectionReadback>(
          await callMcpTool(apiUrl, 'mol_get_state', {
            ...molecularReadback.viewerDetails,
            structureViewId,
          })
        );
        return {
          count: state.structures[0].currentSelection.molstarElementCount,
          residues: state.structures[0].currentSelection.molstarSelectedResidues
            .map((residue) => [residue.labelAsymId, residue.position, residue.compId])
            .sort(),
        };
      })
      .toEqual({
        count: 22,
        residues: [
          ['A', 121, 'ASN'],
          ['D', 1, 'NAG'],
        ],
      });
    const saved = expectMcpToolOk<SavedMolecularDocumentResult>(
      await callMcpTool(apiUrl, 'mol_save_view', {
        structureViewId,
        title: 'Attached 3TYG glycans',
        caption: 'Deposited ASN–NAG bonds are drawn by one atomic owner for each attachment.',
        evidence: [{ title: '3TYG coordinates', url: 'https://www.rcsb.org/structure/3TYG' }],
      })
    );
    structureViewId = saved.structureViewId;
    const row = await page.evaluate(
      (id) => window.__test!.getEntityReferenceForTest(id),
      saved.referenceId
    );
    expect(row).toMatchObject({
      entity_type: 'molecular-document',
      locator: molecularDocumentReferenceLocator(saved.documentReference),
    });
    const stored = savedMolecularSnapshot(saved);
    expect(stored.coordinates.text).toBe(coordinates);
    expect(JSON.parse(stored.scene).root.custom.dnaforge_render_profile).toEqual(
      applied.renderProfile.resolvedProfile
    );
    const savedPanel = await openSavedMolecularReference(page, saved);
    await expect(savedPanel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    const reopened = expectMcpToolOk<MolecularSceneReadback>(
      await waitForMcpToolResponse(
        apiUrl,
        'mol_get_scene',
        { ...molecularReadback.sceneDetails, structureViewId: saved.structureViewId },
        ['PLUGIN_NOT_READY', 'VIEWER_NOT_FOUND']
      )
    );
    expect(reopened.scene).toBe(stored.scene);
    expect(reopened.renderProfile.resolvedProfile).toEqual(applied.renderProfile.resolvedProfile);
    expect(attachments(reopened)).toEqual(attachments(applied));
    expect(reopened.native.components).toEqual(applied.native.components);
    const screenshot = expectMcpToolOk<{ data: string; mimeType: string }>(
      await callMcpTool(apiUrl, 'mol_capture_screenshot', {
        structureViewId: saved.structureViewId,
      })
    );
    await expectScreenshotHasVisibleStructure(page, screenshot, 'reopened glycan attachments');
    await expect(page.locator('[role="alert"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('switches exclusive nucleotide attachment modes through MCP', async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    const opened = expectMcpToolOk<{ viewerId: string }>(
      await callMcpTool(apiUrl, 'mol_open_tab', {
        structure: { kind: 'data', format: 'cif', data: INLINE_RNA_CIF },
        label: '1IBM nucleotide attachment proof',
      })
    );
    const structureViewId = opened.viewerId;
    const panel = page.getByTestId('structure-3d-panel');
    await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    const starter = expectMcpToolOk<MolecularSceneReadback>(
      await waitForMcpToolResponse(
        apiUrl,
        'mol_get_scene',
        { ...molecularReadback.sceneDetails, structureViewId },
        ['PLUGIN_NOT_READY', 'VIEWER_NOT_FOUND']
      )
    );
    const document = JSON.parse(starter.scene) as { root: MolecularSceneNode };
    const structure = molecularStructureNode(document);
    const detail: MolecularSceneNode = {
      kind: 'representation',
      params: { type: 'ball_and_stick' },
      custom: {
        dnaforge_carbon_color: '#16a085',
        dnaforge_legend_label: 'Decoding base',
        dnaforge_nucleotide_presentation: { connectorMode: 'simplified' },
      },
    };
    structure.children = [
      {
        kind: 'component',
        params: { selector: 'polymer' },
        children: [
          {
            kind: 'representation',
            params: { type: 'cartoon' },
            children: [
              { kind: 'color', params: { color: '#64748b' } },
              { kind: 'opacity', params: { opacity: 0.18 } },
            ],
          },
        ],
      },
      {
        kind: 'component',
        params: { selector: { label_asym_id: 'A', auth_seq_id: 1492 } },
        children: [detail],
      },
    ];
    document.root.children!.push({
      kind: 'camera',
      params: {
        target: starter.native.camera.target,
        position: starter.native.camera.position,
        up: starter.native.camera.up,
      },
    });
    const apply = async () =>
      expectMcpToolOk<MolecularSceneReadback>(
        await callMcpTool(apiUrl, 'mol_apply_scene', {
          ...molecularReadback.appliedSceneDetails,
          structureViewId,
          scene: JSON.stringify(document),
          renderProfile: 'default',
        })
      );
    const representations = (scene: MolecularSceneReadback) =>
      scene.native.components.flatMap((component) => component.representations);
    const plane = (scene: MolecularSceneReadback) =>
      representations(scene).filter((representation) =>
        representation.visuals.includes('dnaforge-nucleotide-base-plane')
      );
    const connectors = (scene: MolecularSceneReadback) =>
      representations(scene).filter((representation) =>
        representation.visuals.includes('dnaforge-nucleotide-connector')
      );
    const checkAppearance = (scene: MolecularSceneReadback, mode: string) => {
      expect(plane(scene)).toHaveLength(1);
      expect(plane(scene)[0]).toMatchObject({
        alpha: 0.35,
        typeParams: { sizeFactor: 0.08 },
      });
      expect(effectiveMolecularColorTheme(plane(scene)[0])).toMatchObject({
        name: 'uniform',
        params: { value: 0x16a085 },
      });
      const atoms = representations(scene).filter(
        (representation) => representation.type === 'ball-and-stick'
      );
      expect(atoms).toHaveLength(1);
      expect(atoms[0]).toMatchObject({
        alpha: 1,
        typeParams: { dnaforgeNucleotideAtomicMode: mode },
        sizeTheme: { name: 'uniform', params: { value: 0.55 } },
      });
      expect(effectiveMolecularColorTheme(atoms[0])).toMatchObject({
        name: 'element-symbol',
        params: { carbonColor: { name: 'uniform', params: { value: 0x16a085 } } },
      });
      expect(
        representations(scene).filter((representation) => representation.alpha === 0.18)
      ).toHaveLength(2);

      const context = molecularStructureNode(JSON.parse(scene.scene))
        .children!.flatMap((component) => component.children ?? [])
        .filter(
          (representation) =>
            representation.kind === 'representation' &&
            representation.children?.some(
              (child) => child.kind === 'opacity' && child.params?.opacity === 0.18
            )
        );
      expect(context).toHaveLength(2);
      expect(
        context.filter((representation) => representation.custom?.is_hidden === true)
      ).toHaveLength(1);
      expect(
        context.filter((representation) => representation.custom?.is_hidden !== true)
      ).toHaveLength(1);
      expect(
        representations(scene).some(
          (representation) =>
            Array.isArray(representation.typeParams.dnaforgeNucleotideExclude) &&
            representation.typeParams.dnaforgeNucleotideExclude.some(
              (selector: Record<string, unknown>) =>
                selector.label_asym_id === 'A' && selector.auth_seq_id === 1492
            )
        )
      ).toBe(true);
    };
    const selection = async () => {
      await panel
        .getByTestId('structure-color-legend')
        .getByRole('button', { name: 'Select Decoding base', exact: true })
        .click();
      return expectMcpToolOk<MolecularSelectionReadback>(
        await callMcpTool(apiUrl, 'mol_get_state', {
          ...molecularReadback.viewerDetails,
          structureViewId,
        })
      ).structures[0].currentSelection;
    };
    const simplified = await apply();
    checkAppearance(simplified, 'base-only');
    expect(connectors(simplified)).toHaveLength(1);

    await expect.poll(async () => (await selection()).molstarElementCount).toBe(22);
    expect((await selection()).molstarSelectedResidues).toEqual([
      expect.objectContaining({
        labelAsymId: 'A',
        position: 1492,
        compId: 'A',
        selectedAtomCount: 22,
        totalResidueAtomCount: 22,
      }),
    ]);
    const simplifiedImage = expectMcpToolOk<{ data: string; mimeType: string }>(
      await callMcpTool(apiUrl, 'mol_capture_screenshot', { structureViewId })
    );
    await expectScreenshotHasVisibleStructure(
      page,
      simplifiedImage,
      'simplified nucleotide attachment'
    );
    detail.custom!.dnaforge_nucleotide_presentation = { connectorMode: 'atomic' };
    document.root.custom = {
      ...document.root.custom,
      dnaforge_presentation_override: {
        reason:
          'Compare every deposited sugar/phosphate atom and bond with the simplified base/connector view of this nucleotide.',
        fields: ['nucleotideDetail'],
      },
    };
    const atomic = await apply();
    checkAppearance(atomic, 'full');
    expect(connectors(atomic)).toHaveLength(0);
    const atomicSelection = await selection();
    const junctions: unknown[] = [];
    const collectJunctions = (node: any) => {
      if (node.custom?.dnaforge_nucleotide_junction_atoms)
        junctions.push({
          selector: node.params?.selector,
          supplemental: node.custom.dnaforge_nucleotide_junction_atoms,
        });
      for (const child of node.children ?? []) collectJunctions(child);
    };
    const atomicDocument = JSON.parse(atomic.scene);
    collectJunctions(atomicDocument.root);
    await test.info().attach('nucleotide-full-selection-and-junctions', {
      body: JSON.stringify({ selection: atomicSelection, junctions }, null, 2),
      contentType: 'application/json',
    });
    await expect.poll(async () => (await selection()).molstarElementCount).toBe(22);
    expect((await selection()).molstarSelectedResidues).toEqual([
      expect.objectContaining({
        labelAsymId: 'A',
        position: 1492,
        compId: 'A',
        selectedAtomCount: 22,
        totalResidueAtomCount: 22,
      }),
    ]);
    for (const key of ['position', 'target', 'up'] as const)
      for (let i = 0; i < 3; i++)
        expect(atomic.native.camera[key][i]).toBeCloseTo(simplified.native.camera[key][i], 4);
    const atomicImage = expectMcpToolOk<{ data: string; mimeType: string }>(
      await callMcpTool(apiUrl, 'mol_capture_screenshot', { structureViewId })
    );
    await expectScreenshotHasVisibleStructure(page, atomicImage, 'atomic nucleotide attachment');
    expect(atomicImage.data).not.toBe(simplifiedImage.data);
    await expect(page.locator('[role="alert"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('recolors one representation and rejects duplicate geometry through MCP', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    const opened = expectMcpToolOk<{ viewerId: string }>(
      await callMcpTool(apiUrl, 'mol_open_tab', {
        structure: { kind: 'data', format: 'pdb', data: INLINE_ALA_PDB },
        label: 'Duplicate geometry fixture',
      })
    );
    const structureViewId = opened.viewerId;
    const panel = page.getByTestId('structure-3d-panel');
    await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    const base = {
      root: {
        kind: 'root',
        custom: structuredClone(ATOMISTIC_FIXTURE_PRESENTATION),
        children: [
          {
            kind: 'download',
            params: { url: 'structure.pdb' },
            children: [
              {
                kind: 'parse',
                params: { format: 'pdb' },
                children: [
                  {
                    kind: 'structure',
                    params: { type: 'model' },
                    children: [
                      {
                        kind: 'component',
                        params: { selector: 'all' },
                        children: [
                          {
                            kind: 'representation',
                            params: { type: 'ball_and_stick' },
                            children: [{ kind: 'color', params: { color: '#64748b' } }],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
          {
            kind: 'camera',
            params: { target: [12, 14, 7], position: [12, 14, 57], up: [0, 1, 0] },
          },
        ],
      },
      metadata: { version: '1' },
    };
    const contextRequired = await callMcpTool(apiUrl, 'mol_apply_scene', {
      structureViewId,
      scene: JSON.stringify({ ...base, root: { ...base.root, custom: undefined } }),
    });
    expect(contextRequired.body).toMatchObject({
      ok: false,
      error: { code: 'MVS_POLYMER_CONTEXT_REQUIRED' },
    });
    const authored = expectMcpToolOk<{ scene: string }>(
      await waitForMcpToolResponse(
        apiUrl,
        'mol_apply_scene',
        { ...molecularReadback.appliedSceneDetails, structureViewId, scene: JSON.stringify(base) },
        ['PLUGIN_NOT_READY', 'VIEWER_NOT_FOUND']
      )
    );
    const backgroundChange = JSON.parse(JSON.stringify(base));
    backgroundChange.root.children.push({
      kind: 'canvas',
      params: { background_color: '#000000' },
    });
    const refusedBackground = await callMcpTool(apiUrl, 'mol_apply_scene', {
      structureViewId,
      scene: JSON.stringify(backgroundChange),
    });
    expect(refusedBackground.body).toMatchObject({
      ok: false,
      status: 'failed',
      error: { code: 'MVS_BACKGROUND_LOCKED' },
    });
    expect(
      expectMcpToolOk<{ scene: string }>(
        await callMcpTool(apiUrl, 'mol_get_scene', {
          ...molecularReadback.sceneDocument,
          structureViewId,
        })
      ).scene
    ).toBe(authored.scene);
    const duplicate = structuredClone(base);
    const structure = duplicate.root.children[0].children[0].children[0];
    structure.children.push({
      kind: 'component',
      params: { selector: { auth_asym_id: 'A', auth_seq_id: 1 } },
      children: [
        {
          kind: 'representation',
          params: { type: 'ball_and_stick' },
          children: [{ kind: 'color', params: { color: '#14b8a6' } }],
        },
      ],
    });
    const refused = await callMcpTool(apiUrl, 'mol_apply_scene', {
      structureViewId,
      scene: JSON.stringify(duplicate),
    });
    expect(refused.status).toBe(200);
    expect(refused.body).toMatchObject({
      ok: false,
      status: 'failed',
      error: { code: 'MVS_DUPLICATE_GEOMETRY' },
    });
    const retained = expectMcpToolOk<{ scene: string; native: { components: unknown[] } }>(
      await callMcpTool(apiUrl, 'mol_get_scene', {
        ...molecularReadback.sceneDetails,
        structureViewId,
      })
    );
    expect(retained.scene).toBe(authored.scene);
    expect(retained.native.components).toHaveLength(1);

    const duplicateAtomicStyle = structuredClone(base);
    duplicateAtomicStyle.root.children[0].children[0].children[0].children.push({
      kind: 'component',
      params: { selector: { auth_asym_id: 'A', auth_seq_id: 1, label_atom_id: 'O' } },
      children: [
        {
          kind: 'representation',
          params: { type: 'spacefill' },
          children: [{ kind: 'color', params: { color: '#ef4444' } }],
        },
      ],
    });
    const refusedAtomicStyle = await callMcpTool(apiUrl, 'mol_apply_scene', {
      structureViewId,
      scene: JSON.stringify(duplicateAtomicStyle),
    });
    expect(refusedAtomicStyle.body).toMatchObject({
      ok: false,
      status: 'failed',
      error: { code: 'MVS_DUPLICATE_GEOMETRY' },
    });
    expect(
      expectMcpToolOk<{ scene: string }>(
        await callMcpTool(apiUrl, 'mol_get_scene', {
          ...molecularReadback.sceneDocument,
          structureViewId,
        })
      ).scene
    ).toBe(authored.scene);

    const badStory = {
      kind: 'multiple',
      metadata: { version: '1', timestamp: new Date().toISOString() },
      snapshots: [
        { root: base.root, metadata: { title: 'Clean', linger_duration_ms: 1000 } },
        { root: duplicate.root, metadata: { title: 'Duplicate', linger_duration_ms: 1000 } },
      ],
    };
    const refusedStory = await callMcpTool(apiUrl, 'mol_apply_scene', {
      structureViewId,
      scene: JSON.stringify(badStory),
    });
    expect(refusedStory.body).toMatchObject({
      ok: false,
      status: 'failed',
      error: { code: 'MVS_DUPLICATE_GEOMETRY' },
    });
    expect(JSON.stringify(refusedStory.body)).toContain('Story step 2');
    const retainedAfterStory = expectMcpToolOk<{ scene: string }>(
      await callMcpTool(apiUrl, 'mol_get_scene', {
        ...molecularReadback.sceneDocument,
        structureViewId,
      })
    );
    expect(retainedAfterStory.scene).toBe(authored.scene);

    const recolored = structuredClone(base);
    recolored.root.children[0].children[0].children[0].children[0].children[0].children.push({
      kind: 'color',
      params: { selector: { auth_asym_id: 'A', auth_seq_id: 1 }, color: '#14b8a6' },
    });
    const accepted = expectMcpToolOk<{
      native: { components: Array<{ representations: Array<{ colorTheme: string }> }> };
    }>(
      await callMcpTool(apiUrl, 'mol_apply_scene', {
        ...molecularReadback.appliedSceneDetails,
        structureViewId,
        scene: JSON.stringify(recolored),
      })
    );
    expect(accepted.native.components).toHaveLength(1);
    expect(accepted.native.components[0].representations[0].colorTheme).toBe('mvs-multilayer');
    await expect(panel).toHaveAttribute('data-render-state', 'loaded');
    const screenshot = expectMcpToolOk<{ data: string; mimeType: string }>(
      await callMcpTool(apiUrl, 'mol_capture_screenshot', { structureViewId })
    );
    await expectScreenshotHasVisibleStructure(page, screenshot, 'recolored MVS scene');
    await expect(page.locator('[role="alert"]')).toHaveCount(0);
  });

  test('plays and reopens a two-step standard MolViewSpec story through MCP', async ({ page }) => {
    test.setTimeout(180_000);
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    const opened = expectMcpToolOk<{ viewerId: string }>(
      await callMcpTool(apiUrl, 'mol_open_tab', {
        structure: { kind: 'data', format: 'pdb', data: INLINE_ALA_PDB },
        label: 'Story fixture',
      })
    );
    let structureViewId = opened.viewerId;
    const panel = page.getByTestId('structure-3d-panel');
    await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    const root = {
      kind: 'root',
      custom: structuredClone(ATOMISTIC_FIXTURE_PRESENTATION),
      children: [
        {
          kind: 'download',
          params: { url: 'structure.pdb' },
          children: [
            {
              kind: 'parse',
              params: { format: 'pdb' },
              children: [
                {
                  kind: 'structure',
                  params: { type: 'model' },
                  children: [
                    {
                      kind: 'component',
                      params: { selector: 'all' },
                      children: [
                        {
                          kind: 'representation',
                          params: { type: 'ball_and_stick' },
                          children: [
                            {
                              kind: 'color',
                              params: { color: '#3366cc' },
                              custom: { dnaforge_legend_label: 'Overview alanine' },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
        { kind: 'camera', params: { target: [12, 14, 7], position: [12, 14, 57], up: [0, 1, 0] } },
      ],
    };
    const detail = structuredClone(root);
    detail.children[0].children[0].children[0].children[0].children[0].children[0].params.color =
      '#cc6633';
    detail.children[0].children[0].children[0].children[0].children[0].children[0].custom.dnaforge_legend_label =
      'Focused alanine';
    detail.children[1].params.position = [12, 14, 37];
    const story = {
      kind: 'multiple',
      metadata: { version: '1', timestamp: new Date().toISOString() },
      snapshots: [
        { root, metadata: { title: 'Overview', linger_duration_ms: 1000 } },
        { root: detail, metadata: { title: 'Detail', linger_duration_ms: 1000 } },
      ],
    };
    type Readback = {
      scene: string;
      story?: { activeIndex: number };
      native: {
        camera: { position: number[] };
        components: Array<{ representations: Array<{ color: number }> }>;
      };
    };
    const firstColor = (result: Readback) => result.native.components[0]?.representations[0]?.color;
    const applied = expectMcpToolOk<Readback>(
      await callMcpTool(apiUrl, 'mol_apply_scene', {
        ...molecularReadback.appliedSceneDetails,
        structureViewId,
        scene: JSON.stringify(story),
      })
    );
    expect(applied.story?.activeIndex).toBe(0);
    expect(firstColor(applied)).toBe(0x3366cc);
    const overviewImage = expectMcpToolOk<{ data: string; mimeType: string }>(
      await callMcpTool(apiUrl, 'mol_capture_screenshot', { structureViewId })
    );
    await expectScreenshotHasVisibleStructure(page, overviewImage, 'story overview');
    await expect(panel.getByTestId('structure-color-legend')).toContainText('Overview alanine');
    await expect(panel.getByTestId('structure-color-legend')).not.toContainText('Focused alanine');
    const controls = panel.getByTestId('molecular-view-navigation');
    await expect(controls.getByTestId('molecular-view-key-title')).toHaveText('Overview');
    await chooseMolecularView(panel, 'Detail');
    await expect
      .poll(async () => {
        const result = expectMcpToolOk<Readback>(
          await callMcpTool(apiUrl, 'mol_get_scene', {
            ...molecularReadback.sceneDetails,
            structureViewId,
          })
        );
        return { index: result.story?.activeIndex, color: firstColor(result) };
      })
      .toEqual({ index: 1, color: 0xcc6633 });
    await expect(panel.getByTestId('structure-color-legend')).toContainText('Focused alanine');
    await expect(panel.getByTestId('structure-color-legend')).not.toContainText('Overview alanine');
    const selected = expectMcpToolOk<{ index: number; story: { activeIndex: number } }>(
      await callMcpTool(apiUrl, 'mol_select_story_step', { structureViewId, index: 0 })
    );
    expect(selected).toMatchObject({ index: 0, story: { activeIndex: 0 } });
    await expect(controls.getByTestId('molecular-view-key-title')).toHaveText('Overview');
    expectMcpToolOk(
      await callMcpTool(apiUrl, 'mol_select_story_step', { structureViewId, index: 1 })
    );
    const detailImage = expectMcpToolOk<{ data: string; mimeType: string }>(
      await callMcpTool(apiUrl, 'mol_capture_screenshot', { structureViewId })
    );
    await expectScreenshotHasVisibleStructure(page, detailImage, 'story detail');
    expect(
      detailImage.data,
      'the image returned to the agent must reflect the selected story step'
    ).not.toBe(overviewImage.data);
    const saved = expectMcpToolOk<SavedMolecularDocumentResult>(
      await callMcpTool(apiUrl, 'mol_save_view', {
        structureViewId,
        title: 'Two-view story',
        caption: 'One protein, two authored cameras and appearances.',
        evidence: [],
      })
    );
    structureViewId = saved.structureViewId;
    const row = await page.evaluate(
      (id) => window.__test!.getEntityReferenceForTest(id),
      saved.referenceId
    );
    expect(row).toMatchObject({
      entity_type: 'molecular-document',
      locator: molecularDocumentReferenceLocator(saved.documentReference),
    });
    const view = savedMolecularSnapshot(saved);
    expect(view.coordinates.text).toBe(INLINE_ALA_PDB);
    expect(view.initialSnapshotIndex).toBe(1);
    expect(JSON.parse(view.scene).snapshots).toHaveLength(2);
    expect(view.cameraSnapshot).toBeUndefined();
    let savedPanel = await openSavedMolecularReference(page, saved);
    let savedControls = savedPanel.getByTestId('molecular-view-navigation');
    await expect(savedPanel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    await expect(savedControls.getByTestId('molecular-view-key-title')).toHaveText('Detail');
    const restored = expectMcpToolOk<Readback>(
      await waitForMcpToolResponse(
        apiUrl,
        'mol_get_scene',
        { ...molecularReadback.sceneDetails, structureViewId: saved.structureViewId },
        ['PLUGIN_NOT_READY', 'VIEWER_NOT_FOUND']
      )
    );
    expect(restored.story?.activeIndex).toBe(1);
    expect(firstColor(restored)).toBe(0xcc6633);
    const beforeOrbitImage = expectMcpToolOk<{ data: string; mimeType: string }>(
      await waitForMcpToolResponse(
        apiUrl,
        'mol_capture_screenshot',
        { structureViewId: saved.structureViewId },
        ['PLUGIN_NOT_READY', 'VIEWER_NOT_FOUND']
      )
    );
    await expectScreenshotHasVisibleStructure(page, beforeOrbitImage, 'saved story before orbit');
    const cameraReadback = async () =>
      expectMcpToolOk<MolecularSceneReadback>(
        await callMcpTool(apiUrl, 'mol_get_scene', {
          ...molecularReadback.sceneDetails,
          structureViewId: saved.structureViewId,
        })
      ).native.camera;
    const canvas = savedPanel.locator('.molstar-viewer-container canvas');
    await expect(canvas).toHaveCount(1);
    await canvas.hover();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    const point = { x: box!.x + box!.width * 0.5, y: box!.y + box!.height * 0.5 };
    const pointerTarget = await canvas.evaluate((element, point) => {
      const hit = document.elementFromPoint(point.x, point.y);
      return {
        canvasReceivesPointer: hit === element,
        hitTag: hit?.tagName,
        hitClass: hit?.getAttribute('class'),
        bounds: element.getBoundingClientRect().toJSON(),
      };
    }, point);
    await test.info().attach('saved-story-camera-pointer-target', {
      body: JSON.stringify(pointerTarget),
      contentType: 'application/json',
    });
    expect(pointerTarget.canvasReceivesPointer).toBe(true);
    const detailCamera = await cameraReadback();
    const inputMonitor = await canvas.evaluateHandle((element) => {
      const events: unknown[] = [];
      const frames: unknown[] = [];
      let stopped = false;
      let frameId = 0;
      const record = (event: MouseEvent) => {
        events.push({
          time: performance.now(),
          type: event.type,
          x: event.clientX,
          y: event.clientY,
          buttons: event.buttons,
          modifiers: {
            shift: event.shiftKey,
            ctrl: event.ctrlKey,
            alt: event.altKey,
            meta: event.metaKey,
          },
          targetIsCanvas: event.target === element,
        });
      };
      const capture = async () => {
        if (stopped) return;
        try {
          const viewers = await window.__test!.getStructureSpinDiagnostics();
          frames.push({
            time: performance.now(),
            viewers: viewers.map((viewer) => ({
              key: viewer.key,
              isConnected: viewer.isConnected,
              isLoading: viewer.isLoading,
              loadedStructureKey: viewer.loadedStructureKey,
              camera: viewer.cameraSnapshot,
              animation: viewer.trackballAnimateName,
            })),
          });
        } catch (error) {
          frames.push({ time: performance.now(), error: String(error) });
        }
        if (!stopped && frames.length < 120) frameId = requestAnimationFrame(capture);
      };
      for (const type of ['mousedown', 'mousemove', 'mouseup'])
        element.addEventListener(type, record as EventListener);
      frameId = requestAnimationFrame(capture);
      return {
        stop() {
          stopped = true;
          cancelAnimationFrame(frameId);
          for (const type of ['mousedown', 'mousemove', 'mouseup'])
            element.removeEventListener(type, record as EventListener);
          return { events, frames, tabHost: element.closest('[id^="tab-content-"]')?.id };
        },
      };
    });
    const cameraObservations: unknown[] = [];
    try {
      await page.mouse.move(point.x, point.y);
      await page.mouse.down();
      await page.mouse.move(point.x + 90, point.y + 40, { steps: 8 });
      await page.mouse.up();
      await expect
        .poll(async () => {
          const camera = await cameraReadback();
          cameraObservations.push(camera);
          return JSON.stringify(camera.position);
        })
        .not.toBe(JSON.stringify(detailCamera.position));
    } finally {
      await test.info().attach('saved-story-camera-input', {
        body: JSON.stringify({
          before: detailCamera,
          observations: cameraObservations,
          input: await inputMonitor.evaluate((monitor) => monitor.stop()),
        }),
        contentType: 'application/json',
      });
      await inputMonitor.dispose();
    }
    await chooseMolecularView(savedPanel, 'Detail');
    await expect
      .poll(async () => {
        const camera = await cameraReadback();
        return ['position', 'target', 'up'].every((key) =>
          camera[key as keyof typeof camera].every(
            (value, index) =>
              Math.abs(value - detailCamera[key as keyof typeof detailCamera][index]) < 1e-4
          )
        );
      })
      .toBe(true);
    await expect(savedPanel.getByTestId('structure-color-legend')).toContainText('Focused alanine');
    const selectedSavedView = expectMcpToolOk(
      await callMcpTool(apiUrl, 'mol_select_residues', {
        structureViewId: saved.structureViewId,
        selection: 'chain A and resi 1',
      })
    );
    const savedSelection = expectMcpToolOk<{
      structures: Array<{
        currentSelection: { molstarSelectedResidues: Array<{ position: number; compId: string }> };
      }>;
    }>(
      await callMcpTool(apiUrl, 'mol_get_state', {
        ...molecularReadback.viewerDetails,
        structureViewId: saved.structureViewId,
      })
    );
    await test.info().attach('saved-story-selection-and-native-readback', {
      body: JSON.stringify({ selectedSavedView, savedSelection }, null, 2),
      contentType: 'application/json',
    });
    expect(savedSelection.structures[0].currentSelection.molstarSelectedResidues).toEqual([
      expect.objectContaining({ position: 1, compId: 'ALA' }),
    ]);
    const savedImage = expectMcpToolOk<{ data: string; mimeType: string }>(
      await callMcpTool(apiUrl, 'mol_capture_screenshot', {
        structureViewId: saved.structureViewId,
      })
    );
    await expectScreenshotHasVisibleStructure(page, savedImage, 'reopened saved story');
    await chooseMolecularView(savedPanel, 'Overview');
    await expect(savedControls.getByTestId('molecular-view-key-title')).toHaveText('Overview');
    await closeMolecularDocumentTab(apiUrl, saved.structureViewId);
    savedPanel = await openSavedMolecularReference(page, saved);
    savedControls = savedPanel.getByTestId('molecular-view-navigation');
    await expect(savedControls.getByTestId('molecular-view-key-title')).toHaveText('Detail');

    const persistedLayout = await page.evaluate(() =>
      localStorage.getItem('waypoint-desktop-canvas')
    );
    expect(persistedLayout).toBeTruthy();
    expect((persistedLayout ?? '').length).toBeLessThan(100_000);
    const savedPersistedTab = Object.values(
      (
        JSON.parse(persistedLayout ?? '{}') as {
          state: {
            panels: Record<
              string,
              {
                tabs: Array<{
                  entityId: string;
                  molecularViewReferenceId?: string;
                  initialStructureAttrs?: Record<string, unknown>;
                }>;
              }
            >;
          };
        }
      ).state.panels
    )
      .flatMap((persistedPanel) => persistedPanel.tabs)
      .find((persistedTab) => persistedTab.entityId === saved.structureViewId);
    expect(savedPersistedTab).toBeDefined();
    expect(saved.molecularDocumentRevision).toMatch(/^[a-f0-9]{64}$/u);
    expect(savedPersistedTab?.initialStructureAttrs).toEqual({
      source: 'file',
      sourceId: '',
      label: 'Two-view story',
      molecularDocumentId: saved.documentReference.documentId,
      molecularDocumentPath: saved.molecularDocumentPath,
      molecularDocumentRevision: saved.molecularDocumentRevision,
      molecularDocumentSavedReferenceId: saved.revisionId,
    });
    await expect
      .poll(async () => {
        const response = await callMcpTool(apiUrl, 'mol_get_scene', {
          ...molecularReadback.sceneDetails,
          structureViewId: saved.structureViewId,
        });
        expect(response.status).toBe(200);
        const body = response.body as McpCallBody;
        if ('error' in body && body.error?.code === 'PLUGIN_NOT_READY') {
          expect(body).toMatchObject({
            ok: false,
            error: { retriable: true, details: { stateChanged: false } },
          });
          return { loading: body.error.code };
        }
        if ('error' in body && body.error?.code === 'VIEWER_NOT_FOUND') {
          expect(body).toMatchObject({
            ok: false,
            error: { retriable: false, details: { stateChanged: false } },
          });
          return { loading: body.error.code };
        }
        const result = expectMcpToolOk<Readback>(response);
        return { index: result.story?.activeIndex, color: firstColor(result) };
      })
      .toEqual({ index: 1, color: 0xcc6633 });
    expectMcpToolOk(
      await callMcpTool(apiUrl, 'mol_capture_screenshot', {
        structureViewId: saved.structureViewId,
      })
    );
    const beforeReload = expectMcpToolOk<Readback>(
      await callMcpTool(apiUrl, 'mol_get_scene', {
        ...molecularReadback.sceneDetails,
        structureViewId: saved.structureViewId,
      })
    );
    await page.reload();
    const rehydratedPanel = savedPanel;
    await expect(rehydratedPanel).toHaveAttribute('data-render-state', 'loaded', {
      timeout: 60_000,
    });
    await expect(rehydratedPanel.getByTestId('molecular-view-key-title')).toHaveText('Detail');
    expectMcpToolOk(
      await waitForMcpToolResponse(
        apiUrl,
        'mol_capture_screenshot',
        { structureViewId: saved.structureViewId },
        ['PLUGIN_NOT_READY', 'VIEWER_NOT_FOUND']
      )
    );
    const afterReload = expectMcpToolOk<Readback>(
      await waitForMcpToolResponse(
        apiUrl,
        'mol_get_scene',
        { ...molecularReadback.sceneDetails, structureViewId: saved.structureViewId },
        ['PLUGIN_NOT_READY', 'VIEWER_NOT_FOUND']
      )
    );
    expect(afterReload.scene).toBe(view.scene);
    expect(afterReload.story?.activeIndex).toBe(1);
    expect(firstColor(afterReload)).toBe(firstColor(beforeReload));
    for (let i = 0; i < 3; i++) {
      expect(afterReload.native.camera.position[i]).toBeCloseTo(
        beforeReload.native.camera.position[i],
        1
      );
    }
    await expect(page.locator('[role="alert"]')).toHaveCount(0);
  });

  test('rejects unsupported context selectors through the authenticated MCP bridge', async ({
    page,
  }) => {
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    const response = await callMcpTool(apiUrl, 'protein_get_context', {
      source: 'uniprot-mcp',
      operation: 'annotations',
      pdbId: '1LZ8',
      chain: 'A',
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      ok: false,
      status: 'failed',
      error: { code: 'BAD_INPUT', retriable: false },
    });
  });

  test('saves pinned MVS views in SQLite and restores original native appearance and camera', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    const opened = expectMcpToolOk<{ viewerId: string }>(
      await callMcpTool(apiUrl, 'mol_open_tab', {
        structure: { kind: 'data', format: 'pdb', data: INLINE_ALA_PDB },
        label: 'Pinned coordinate fixture',
      })
    );
    let structureViewId = opened.viewerId;
    await expect(page.getByTestId('structure-3d-panel')).toHaveAttribute(
      'data-render-state',
      'loaded',
      { timeout: 60_000 }
    );
    const originalScene = JSON.stringify({
      root: {
        kind: 'root',
        custom: structuredClone(ATOMISTIC_FIXTURE_PRESENTATION),
        children: [
          {
            kind: 'download',
            params: { url: 'structure.pdb' },
            children: [
              {
                kind: 'parse',
                params: { format: 'pdb' },
                children: [
                  {
                    kind: 'structure',
                    params: { type: 'model' },
                    children: [
                      {
                        kind: 'component',
                        params: { selector: 'all' },
                        children: [
                          {
                            kind: 'representation',
                            params: { type: 'ball_and_stick' },
                            children: [
                              { kind: 'color', params: { color: '#0000ff' } },
                              { kind: 'opacity', params: { opacity: 0.55 } },
                            ],
                          },
                          { kind: 'focus', params: {} },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      metadata: { version: '1' },
    });
    const canonicalOriginalScene = expectMcpToolOk<{ scene: string }>(
      await waitForMcpToolResponse(
        apiUrl,
        'mol_apply_scene',
        {
          ...molecularReadback.appliedSceneDetails,
          structureViewId,
          scene: originalScene,
        },
        ['PLUGIN_NOT_READY', 'VIEWER_NOT_FOUND']
      )
    ).scene;
    const atomistic = expectMcpToolOk<{
      scene: string;
      native: {
        components: Array<{
          representations: Array<{
            type: string;
            alpha: number;
            colorTheme: string;
          }>;
        }>;
      };
    }>(
      await callMcpTool(apiUrl, 'mol_get_scene', {
        ...molecularReadback.sceneDetails,
        structureViewId,
      })
    );
    const atomisticRepresentation = atomistic.native.components
      .flatMap((component) => component.representations)
      .find((representation) => representation.type === 'ball-and-stick');
    expect(atomisticRepresentation).toMatchObject({ alpha: 0.55, colorTheme: 'uniform' });
    expect(JSON.parse(atomistic.scene)).toEqual(JSON.parse(canonicalOriginalScene));
    const saved = expectMcpToolOk<SavedMolecularDocumentResult>(
      await callMcpTool(apiUrl, 'mol_save_view', {
        structureViewId,
        title: 'Original blue view',
        caption: 'Native camera and pinned bytes.',
        evidence: [],
      })
    );
    structureViewId = saved.structureViewId;
    const row = await page.evaluate(
      (id) => window.__test!.getEntityReferenceForTest(id),
      saved.referenceId
    );
    expect(row).toMatchObject({
      entity_type: 'molecular-document',
      locator: molecularDocumentReferenceLocator(saved.documentReference),
    });
    expect(row).toMatchObject({
      entity_type: 'molecular-document',
      locator: molecularDocumentReferenceLocator(saved.documentReference),
    });
    const view = savedMolecularSnapshot(saved);
    expect(view.coordinates.text).toBe(INLINE_ALA_PDB);
    const crypto = await import('node:crypto');
    expect(view.coordinates.sha256).toBe(
      crypto.createHash('sha256').update(INLINE_ALA_PDB).digest('hex')
    );
    expect(
      JSON.parse(view.scene).root.children.filter(
        (node: { kind: string }) => node.kind === 'camera'
      )
    ).toHaveLength(1);
    await expectScreenshotHasVisibleStructure(
      page,
      { data: view.preview.split(',')[1], mimeType: 'image/png' },
      'saved view preview'
    );

    expectMcpToolOk(
      await callMcpTool(apiUrl, 'mol_apply_scene', {
        structureViewId,
        scene: originalScene.replace('#0000ff', '#00ff00'),
      })
    );
    const openSaved = () =>
      page.evaluate(async (id) => {
        const result = await window.__test!.openReferenceById(id);
        await result.navigation;
        return result.ok;
      }, saved.referenceId);
    await closeMolecularDocumentTab(apiUrl, saved.structureViewId);
    expect(await openSaved()).toBe(true);
    const restoredScene = () =>
      waitForMcpToolResponse(
        apiUrl,
        'mol_get_scene',
        { ...molecularReadback.sceneDetails, structureViewId: saved.structureViewId },
        ['PLUGIN_NOT_READY', 'VIEWER_NOT_FOUND']
      );
    await expect
      .poll(async () => {
        const response = expectMcpToolOk<{ scene: string }>(await restoredScene());
        return response.scene;
      })
      .toBe(view.scene);
    type SavedSceneReadback = {
      native: {
        camera: unknown;
        components: Array<{
          representations: Array<{ type: string; alpha: number; colorTheme: string }>;
        }>;
      };
    };
    const savedAtomisticStyle = (readback: SavedSceneReadback) =>
      readback.native.components
        .flatMap((component) => component.representations)
        .find((representation) => representation.type === 'ball-and-stick');
    let restored = expectMcpToolOk<SavedSceneReadback>(await restoredScene());
    expect(restored.native.camera).toMatchObject(JSON.parse(view.cameraSnapshot!));
    expect(savedAtomisticStyle(restored)).toMatchObject({ alpha: 0.55, colorTheme: 'uniform' });

    expectMcpToolOk(
      await callMcpTool(apiUrl, 'mol_apply_scene', {
        structureViewId: saved.structureViewId,
        scene: originalScene.replace('#0000ff', '#ff0000'),
      })
    );
    await closeMolecularDocumentTab(apiUrl, saved.structureViewId);
    expect(await openSaved()).toBe(true);
    await expect
      .poll(async () => {
        const result = expectMcpToolOk<{ scene: string; native: { camera: unknown } }>(
          await restoredScene()
        );
        return { scene: result.scene, camera: result.native.camera };
      })
      .toMatchObject({ scene: view.scene, camera: JSON.parse(view.cameraSnapshot!) });
    restored = expectMcpToolOk<SavedSceneReadback>(await restoredScene());
    expect(restored.native.camera).toMatchObject(JSON.parse(view.cameraSnapshot!));
    expect(savedAtomisticStyle(restored)).toMatchObject({ alpha: 0.55, colorTheme: 'uniform' });
    const savedTabId = await page.evaluate((entityId) => {
      const state = window.__test!.getCanvasState();
      return state.panels.flatMap((panel) => panel.tabs).find((tab) => tab.entityId === entityId)
        ?.id;
    }, saved.structureViewId);
    expect(savedTabId).toBeTruthy();
    await page.getByTestId(`tab-close-${savedTabId}`).click();
    expect(await openSaved()).toBe(true);
    await expect
      .poll(async () => {
        const result = expectMcpToolOk<{ scene: string; native: { camera: unknown } }>(
          await restoredScene()
        );
        return { scene: result.scene, camera: result.native.camera };
      })
      .toMatchObject({ scene: view.scene, camera: JSON.parse(view.cameraSnapshot!) });
    const unchanged = await page.evaluate(
      (id) => window.__test!.getEntityReferenceForTest(id),
      saved.referenceId
    );
    expect(unchanged!.data).toBe(row!.data);
    const screenshot = expectMcpToolOk<{ data: string; mimeType: string }>(
      await callMcpTool(apiUrl, 'mol_capture_screenshot', {
        structureViewId: saved.structureViewId,
      })
    );
    await expectScreenshotHasVisibleStructure(page, screenshot, 'restored saved view');
    expect(errors).toEqual([]);
  });

  it('keeps sequence colors and chain titles in parity with custom molecular colors', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const file = page.locator('[data-testid="file-tree-item"][data-entry-name="1FS0.pdb"]');
    await expect(file).toBeVisible({ timeout: 30_000 });
    await file.dblclick();
    const panel = page.getByTestId('structure-3d-panel');
    await expect(panel.getByTestId('structure-ask-agent')).toBeEnabled({ timeout: 60_000 });
    await panel.getByTestId('structure-ask-agent').click();
    await confirmStructureChatPane(page);
    await expect(page.getByTestId('full-chat-view')).toBeVisible();
    const showSequence = panel.getByRole('button', { name: 'Show sequence', exact: true });
    if (await showSequence.count()) await showSequence.click();
    await expect(panel.getByTestId('chain-track-E')).toBeVisible();
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    const views = expectMcpToolOk<{ structures: Array<{ structureViewId: string }> }>(
      await callMcpTool(apiUrl, 'mol_list_structures', {})
    );
    const structureViewId = views.structures[0].structureViewId;
    const viewerKey = (await panel
      .locator('.molstar-viewer-container')
      .getAttribute('data-structure-key'))!;
    const nativeColors = (backboneOnly = false) =>
      page.evaluate(
        ({ key, backboneOnly }) =>
          window.__test!.getActiveStructureColorSamplesForTest(key, false, undefined, backboneOnly),
        { key: viewerKey, backboneOnly }
      );
    const assertNativeColorParity = async () => {
      const samples = await nativeColors(true);
      const letters = await panel
        .locator('[data-coordinate-status="modeled"][data-molecular-colors]')
        .evaluateAll((elements) =>
          elements.map((element) => {
            const data = (element as HTMLElement).dataset;
            return {
              authAsymId: data.authAsymId,
              authSeqId: Number(data.position),
              labelSeqId: Number(data.labelSeqId),
              colors: data
                .molecularColors!.split(',')
                .filter(Boolean)
                .map((color) => Number.parseInt(color.slice(1), 16)),
            };
          })
        );
      expect(letters.length).toBeGreaterThan(300);
      for (const letter of letters) {
        const native = samples.find(
          (sample) =>
            sample.authAsymId === letter.authAsymId &&
            sample.authSeqId === letter.authSeqId &&
            sample.labelSeqId === letter.labelSeqId
        );
        expect(letter.colors, `native colors at ${letter.authAsymId}:${letter.authSeqId}`).toEqual(
          native?.colors ?? []
        );
      }
    };
    await assertNativeColorParity();
    expectMcpToolOk(await applyElementColorScene(apiUrl, structureViewId));
    await expect
      .poll(async () => {
        await assertNativeColorParity();
        return true;
      })
      .toBe(true);
    const starter = expectMcpToolOk<{ scene: string }>(
      await callMcpTool(apiUrl, 'mol_get_scene', {
        ...molecularReadback.sceneDocument,
        structureViewId,
      })
    );
    const document = JSON.parse(starter.scene);
    const structure = document.root.children.find(
      (item: { kind: string }) => item.kind === 'download'
    ).children[0].children[0];
    structure.children = [
      ['E', '#ffa500'],
      ['G', '#800080'],
    ].map(([chain, color]) => ({
      kind: 'component',
      params: { selector: { auth_asym_id: chain } },
      children: [
        {
          kind: 'representation',
          params: { type: 'cartoon' },
          children: [{ kind: 'color', params: { color } }],
        },
      ],
    }));
    const apply = async () =>
      expectMcpToolOk<{
        rendered: boolean;
        native: { components: Array<{ representations: Array<{ color: number }> }> };
      }>(
        await callMcpTool(apiUrl, 'mol_apply_scene', {
          ...molecularReadback.appliedSceneDetails,
          structureViewId,
          scene: JSON.stringify(document),
        })
      );
    const applied = await apply();
    expect(applied.rendered).toBe(true);
    expect(applied.native.components.flatMap((c) => c.representations.map((r) => r.color))).toEqual(
      expect.arrayContaining([0xffa500, 0x800080])
    );
    const tileColors = (chain: string) =>
      panel
        .getByTestId(`chain-track-${chain}`)
        .getByTestId('residue-color-tile')
        .evaluateAll((tiles) => [
          ...new Set(tiles.map((tile) => getComputedStyle(tile).backgroundColor)),
        ]);
    const chainTitle = (chain: string) =>
      panel.getByTestId(`chain-selection-toggle-${chain}`).locator('span').first();
    await expect.poll(() => tileColors('E')).toEqual(['rgb(255, 165, 0)']);
    await expect.poll(() => tileColors('G')).toEqual(['rgb(128, 0, 128)']);
    await expect(chainTitle('E')).toHaveCSS('color', 'rgb(255, 165, 0)');
    await expect(chainTitle('G')).toHaveCSS('color', 'rgb(128, 0, 128)');
    await assertNativeColorParity();

    const orangeRepresentation = structure.children[0].children[0];
    orangeRepresentation.children.push({
      kind: 'color',
      params: { color: '#0000ff', selector: { beg_auth_seq_id: 1, end_auth_seq_id: 10 } },
    });
    await apply();
    await expect(panel.getByTestId('residue-E-1')).toHaveCSS('color', 'rgb(0, 0, 255)');
    await expect(panel.getByTestId('residue-E-20')).toHaveCSS('color', 'rgb(255, 165, 0)');
    await expect(panel.getByTestId('chain-track-E')).toHaveAttribute(
      'data-chain-color',
      'hsl(var(--color-fg))'
    );
    await expect(chainTitle('E')).not.toHaveCSS('color', 'rgb(255, 165, 0)');
    const neutralForeground = await panel
      .getByTestId('chain-track-E')
      .evaluate((element) => getComputedStyle(element).color);
    await expect(chainTitle('E')).toHaveCSS('color', neutralForeground);
    await expect(panel.getByTestId('chain-visibility-toggle-E')).toHaveCSS(
      'background-color',
      neutralForeground
    );
    await expect(chainTitle('G')).toHaveCSS('color', 'rgb(128, 0, 128)');
    await assertNativeColorParity();

    structure.children[0].children.push({
      kind: 'representation',
      params: { type: 'ball_and_stick' },
      children: [{ kind: 'color', params: { color: '#00ff00' } }],
    });
    await apply();
    await expect(panel.getByTestId('residue-E-20')).toHaveAttribute(
      'data-molecular-colors',
      '#ffa500'
    );
    await expect(panel.getByTestId('residue-E-20').getByTestId('residue-color-tile')).toHaveCSS(
      'background-color',
      'rgb(255, 165, 0)'
    );
    const atomColors = (await nativeColors()).find(
      (sample) => sample.authAsymId === 'E' && sample.authSeqId === 20
    );
    expect(atomColors?.colors).toEqual([0x00ff00, 0xffa500]);
    await expect(panel.getByTestId('chain-track-E')).toHaveAttribute(
      'data-coloration-kind',
      'multiple'
    );
    await assertNativeColorParity();
    structure.children[0].children.pop();

    orangeRepresentation.children.pop();
    await apply();
    await expect.poll(() => tileColors('E')).toEqual(['rgb(255, 165, 0)']);
    await expect(chainTitle('E')).toHaveCSS('color', 'rgb(255, 165, 0)');
    await assertNativeColorParity();
    const canvas = await page.evaluate(() => window.__test!.getCanvasState());
    const tab = canvas.panels.flatMap((p) => p.tabs).find((t) => t.type === 'structure')!;
    expectMcpToolOk(
      await callMcpTool(apiUrl, 'mol_open_tab', {
        structure: { kind: 'data', format: 'pdb', data: INLINE_ALA_PDB },
        label: 'Other color-parity structure',
      })
    );
    await page.getByTestId(`tab-${tab.id}`).click();
    await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    await expect.poll(() => tileColors('E')).toEqual(['rgb(255, 165, 0)']);
    await expect.poll(() => tileColors('G')).toEqual(['rgb(128, 0, 128)']);
    await expect(chainTitle('E')).toHaveCSS('color', 'rgb(255, 165, 0)');
    await assertNativeColorParity();
  });

  it('renders a standard MolViewSpec scene and retains it across pane plugin reuse', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const file = page.locator('[data-testid="file-tree-item"][data-entry-name="1FS0.pdb"]');
    await expect(file).toBeVisible({ timeout: 30_000 });
    await file.dblclick();
    const panel = page.getByTestId('structure-3d-panel');
    await expect(panel.getByTestId('structure-ask-agent')).toBeEnabled({ timeout: 60_000 });
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    const initialViews = expectMcpToolOk<{ structures: Array<{ structureViewId: string }> }>(
      await callMcpTool(apiUrl, 'mol_list_structures', {})
    );
    const saved = expectMcpToolOk<{ structureViewId: string }>(
      await callMcpTool(apiUrl, 'mol_save_view', {
        structureViewId: initialViews.structures[0].structureViewId,
        title: '1FS0',
        caption: '',
        evidence: [],
        saveToProject: true,
      })
    );
    expect(saved.structureViewId).toMatch(/^molecular-document:/);
    await panel.getByTestId('structure-ask-agent').click();
    await confirmStructureChatPane(page);
    await expect(page.getByTestId('full-chat-view')).toBeVisible();
    const chatBox = await page.getByTestId('full-chat-view').boundingBox();
    const structureBox = await panel.boundingBox();
    expect(structureBox!.x + structureBox!.width).toBeLessThanOrEqual(chatBox!.x + 2);
    const canvas = await page.evaluate(() => window.__test!.getCanvasState());
    const tab = canvas.panels
      .flatMap((item) => item.tabs)
      .find((item) => item.type === 'structure')!;
    const views = expectMcpToolOk<{ structures: Array<{ structureViewId: string }> }>(
      await callMcpTool(apiUrl, 'mol_list_structures', {})
    );
    const structureViewId = views.structures[0].structureViewId;
    expect(structureViewId).toBe(saved.structureViewId);
    type Scene = {
      scene: string;
      sceneOrigin: string;
      native: MolecularSceneReadback['native'];
    };
    const starter = expectMcpToolOk<Scene>(
      await callMcpTool(apiUrl, 'mol_get_scene', {
        ...molecularReadback.sceneDetails,
        structureViewId,
      })
    );
    expect(starter.sceneOrigin).toBe('authored');
    const document = JSON.parse(starter.scene);
    const structure = document.root.children.find(
      (item: { kind: string }) => item.kind === 'download'
    ).children[0].children[0];
    let authoredCartoonColors = 0;
    for (const component of structure.children) {
      for (const representation of component.children ?? []) {
        if (representation.kind !== 'representation' || representation.params?.type !== 'cartoon')
          continue;
        for (const color of representation.children ?? []) {
          if (color.kind !== 'color') continue;
          color.params = { ...color.params, color: '#3388ff' };
          if (color.custom) {
            delete color.custom.molstar_color_theme_name;
            delete color.custom.molstar_color_theme_params;
          }
          authoredCartoonColors++;
        }
      }
    }
    expect(authoredCartoonColors).toBeGreaterThan(0);
    structure.children.push({
      kind: 'component',
      params: { selector: 'polymer' },
      custom: { dnaforge_presentation_role: 'context' },
      children: [
        {
          kind: 'representation',
          params: { type: 'surface' },
          children: [
            { kind: 'color', params: { color: '#44cc88' } },
            { kind: 'opacity', params: { opacity: 0.25 } },
          ],
        },
      ],
    });
    const target = starter.native.camera.target;
    document.root.children = document.root.children.filter(
      (node: { kind: string }) => node.kind !== 'camera'
    );
    document.root.children.push({
      kind: 'camera',
      params: {
        target,
        position: [target[0] + 30, target[1] + 20, target[2] + 70],
        up: [0, 1, 0],
      },
    });
    const appliedResponse = await callMcpTool(apiUrl, 'mol_apply_scene', {
      ...molecularReadback.appliedSceneDetails,
      structureViewId,
      scene: JSON.stringify(document),
    });
    const applied = expectMcpToolOk<Scene & { rendered: boolean }>(appliedResponse);
    expect(applied.rendered).toBe(true);
    expect(applied.sceneOrigin).toBe('authored');
    const assertAppearance = (scene: Scene, cameraOffset = [30, 20, 70]) => {
      const representations = scene.native.components.flatMap((item) => item.representations);
      const cartoon = representations.find((representation) => representation.type === 'cartoon')!;
      const surface = representations.find(
        (representation) => representation.type === 'molecular-surface'
      )!;
      expect(effectiveMolecularColorTheme(cartoon)).toMatchObject({
        name: 'uniform',
        params: { value: 0x3388ff },
      });
      expect(surface.alpha).toBe(0.25);
      expect(effectiveMolecularColorTheme(surface)).toMatchObject({
        name: 'uniform',
        params: { value: 0x44cc88 },
      });
      scene.native.camera.target.forEach((value, index) =>
        expect(value).toBeCloseTo(target[index], 3)
      );
      const direction = scene.native.camera.position.map((value, index) => value - target[index]);
      const length = Math.hypot(...direction);
      const halfFov = scene.native.camera.fov / 2;
      const referenceDistance =
        length *
        2 *
        (scene.native.camera.mode === 'orthographic' ? Math.tan(halfFov) : Math.sin(halfFov));
      expect(referenceDistance).toBeCloseTo(Math.hypot(...cameraOffset), 3);
      direction.forEach((value, index) =>
        expect(value / length).toBeCloseTo(cameraOffset[index] / Math.hypot(...cameraOffset), 3)
      );
    };
    assertAppearance(applied);
    const observation = await collectMolViewSpecObservation(page);
    expect(observation).toMatchObject({ scene: applied.scene, renderReady: true });
    expect(
      observation!.representations.filter((representation) => representation.alpha !== 0)
    ).toEqual([
      { type: 'cartoon', alpha: 1, color: 0x3388ff },
      { type: 'molecular-surface', alpha: 0.25, color: 0x44cc88 },
    ]);
    await expect(panel).toHaveAttribute('data-render-state', 'loaded');
    expect(applied.sceneOrigin).toBe('authored');
    const bad = await callMcpTool(apiUrl, 'mol_apply_scene', { structureViewId, scene: '{bad' });
    expect(bad.body).toMatchObject({ ok: false, error: { code: 'MVS_INVALID_SCENE' } });
    const empty = JSON.parse(applied.scene);
    empty.root.children = [];
    const refusedContextRemoval = await callMcpTool(apiUrl, 'mol_apply_scene', {
      structureViewId,
      scene: JSON.stringify(empty),
    });
    expect(refusedContextRemoval.body).toMatchObject({
      ok: false,
      error: { code: 'MVS_POLYMER_CONTEXT_REQUIRED' },
    });
    expect(
      expectMcpToolOk<Scene>(
        await callMcpTool(apiUrl, 'mol_get_scene', {
          ...molecularReadback.sceneDocument,
          structureViewId,
        })
      ).scene
    ).toBe(applied.scene);
    empty.root.custom.dnaforge_presentation_override = {
      reason:
        'This negative fixture deliberately removes all geometry to exercise render-failure rollback. The accepted polymer context must be restored.',
      fields: ['preservePolymerContext'],
    };
    const failedRender = await callMcpTool(apiUrl, 'mol_apply_scene', {
      structureViewId,
      scene: JSON.stringify(empty),
    });
    expect(failedRender.body).toMatchObject({ ok: false, error: { code: 'MVS_RENDER_FAILED' } });
    const retained = expectMcpToolOk<Scene>(
      await callMcpTool(apiUrl, 'mol_get_scene', {
        ...molecularReadback.sceneDetails,
        structureViewId,
      })
    );
    expect(retained.scene).toBe(applied.scene);
    assertAppearance(retained);

    const hiddenAtoms = await callMcpTool(apiUrl, 'mol_focus', {
      structureViewId,
      selection: 'chain G',
    });
    await test.info().attach('native-hidden-atoms-focus-response.json', {
      body: Buffer.from(JSON.stringify({ response: hiddenAtoms, retained })),
      contentType: 'application/json',
    });
    expect(hiddenAtoms.body).toMatchObject({
      ok: false,
      error: { code: 'FOCUS_SELECTION_NOT_RENDERED' },
    });
    expectMcpToolOk(
      await callMcpTool(apiUrl, 'mol_focus', {
        structureViewId,
        selection: 'chain G and polymer',
      })
    );
    const focused = expectMcpToolOk<Scene>(
      await callMcpTool(apiUrl, 'mol_get_scene', {
        ...molecularReadback.sceneDetails,
        structureViewId,
      })
    );
    expect(focused.native.components.flatMap((item) => item.representations)).toEqual(
      applied.native.components.flatMap((item) => item.representations)
    );
    const unchanged = await callMcpTool(apiUrl, 'mol_apply_scene', {
      structureViewId,

      scene: focused.scene,
    });
    if (unchanged.body.ok) {
      await test.info().attach('unexpected-scene-reapplication', {
        body: JSON.stringify({ before: focused.scene, result: unchanged.body }, null, 2),
        contentType: 'application/json',
      });
    }
    expect(unchanged.body).toMatchObject({
      ok: false,
      error: { code: 'MVS_SCENE_UNCHANGED' },
    });
    const reframedDocument = JSON.parse(applied.scene);
    reframedDocument.root.children.find(
      (node: { kind: string }) => node.kind === 'camera'
    ).params.position = [target[0] + 36, target[1] + 24, target[2] + 84];
    const reframed = expectMcpToolOk<Scene>(
      await callMcpTool(apiUrl, 'mol_apply_scene', {
        ...molecularReadback.appliedSceneDetails,
        structureViewId,
        scene: JSON.stringify(reframedDocument),
      })
    );
    await test.info().attach('native-camera-reframe-response.json', {
      body: Buffer.from(JSON.stringify({ requested: reframedDocument, response: reframed })),
      contentType: 'application/json',
    });
    assertAppearance(reframed, [36, 24, 84]);
    const cameraRestored = expectMcpToolOk<Scene>(
      await callMcpTool(apiUrl, 'mol_apply_scene', {
        ...molecularReadback.appliedSceneDetails,
        structureViewId,
        scene: applied.scene,
        reapplyUnchanged: true,
      })
    );
    assertAppearance(cameraRestored);
    await expectActionHasAgentAndRendererAudits(apiUrl, successfulActionId(appliedResponse));
    const screenshot = expectMcpToolOk<{ data: string; mimeType: string }>(
      await callMcpTool(apiUrl, 'mol_capture_screenshot', { structureViewId })
    );
    await expectScreenshotHasVisibleStructure(page, screenshot, 'MolViewSpec scene');
    const other = expectMcpToolOk<{ viewerId: string; tabId: string }>(
      await callMcpTool(apiUrl, 'mol_open_tab', {
        structure: { kind: 'data', format: 'pdb', data: INLINE_ALA_PDB },
        label: 'Other structure',
      })
    );
    expect(other.tabId).toBeTruthy();
    expect(other.viewerId).toMatch(/^data:/);
    await expect(
      page.getByTestId(`tab-content-container-${other.viewerId}`).getByTestId('structure-3d-panel')
    ).toHaveAttribute('data-render-state', 'loaded');
    await page.getByTestId(`tab-${tab.id}`).click();
    await expect(panel).toHaveAttribute('data-render-state', 'loaded');
    await expect(panel.getByTestId('structure-ask-agent')).toBeEnabled();
    await expect
      .poll(
        async () => {
          const response = await callMcpTool(apiUrl, 'mol_get_scene', { structureViewId });
          return response.body.ok;
        },
        { timeout: 60_000 }
      )
      .toBe(true);
    const restored = expectMcpToolOk<Scene>(
      await callMcpTool(apiUrl, 'mol_get_scene', {
        ...molecularReadback.sceneDetails,
        structureViewId,
      })
    );
    expect(restored.scene).toBe(cameraRestored.scene);
    assertAppearance(restored);
    expect(restored.native.camera).toEqual(cameraRestored.native.camera);
    await expect(page.getByTestId('full-chat-view')).toBeVisible();
    expect(errors).toEqual([]);
    expect(
      await page.evaluate(() => (window as any).__WAYPOINT_MOLSTAR_VIEWER_ERRORS__ ?? [])
    ).toEqual([]);
  });

  it('opens and reuses chat beside a live structure through the UI and authenticated MCP', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const runtimeErrors: string[] = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));

    const file = page.locator('[data-testid="file-tree-item"][data-entry-name="1FS0.pdb"]');
    await expect(file).toBeVisible({ timeout: 30_000 });
    await file.dblclick();
    const structure = page.getByTestId('structure-3d-panel');
    const explore = structure.getByTestId('structure-ask-agent');
    await expect(explore).toBeEnabled({ timeout: 60_000 });
    const sourceTabs = await page.evaluate(() =>
      window
        .__test!.getCanvasState()
        .panels.flatMap((panel) => panel.tabs.filter((tab) => tab.type === 'structure'))
    );
    expect(sourceTabs).toHaveLength(1);
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    const list = expectMcpToolOk<{
      structures: Array<{ structureViewId: string }>;
    }>(await callMcpTool(apiUrl, 'mol_list_structures', {}));
    expect(list.structures).toHaveLength(1);
    const saved = expectMcpToolOk<{ structureViewId: string }>(
      await callMcpTool(apiUrl, 'mol_save_view', {
        structureViewId: list.structures[0].structureViewId,
        title: '1FS0',
        caption: '',
        evidence: [],
        saveToProject: true,
      })
    );
    expect(saved.structureViewId).toMatch(/^molecular-document:/);
    await explore.click();
    await confirmStructureChatPane(page);
    const chat = page.getByTestId('full-chat-view');
    await expect(chat).toBeVisible();
    await expect(chat.locator('[data-testid^="ref-chip-"]')).toHaveCount(1);
    await expect(structure).toBeVisible();
    const before = await page.evaluate(() => window.__test!.getCanvasState());
    expect(before.panels).toHaveLength(2);
    const sourcePanel = before.panels.find((panel) =>
      panel.tabs.some((tab) => tab.id === sourceTabs[0].id)
    );
    const chatPanel = before.panels.find((panel) => panel.tabs.some((tab) => tab.type === 'chat'));
    expect(sourcePanel?.id).not.toBe(chatPanel?.id);
    expect(sourcePanel?.activeTabId).toBe(sourceTabs[0].id);
    const chatTab = chatPanel!.tabs.find((tab) => tab.type === 'chat')!;
    expect(chatPanel?.activeTabId).toBe(chatTab.id);

    await explore.click();
    await confirmStructureChatPane(page, chatTab.entityId);
    await expect(explore).toBeEnabled();
    await expect(chat.locator('[data-testid^="ref-chip-"]')).toHaveCount(1);
    const referenceId = (await chat
      .locator('[data-testid^="ref-chip-"]')
      .getAttribute('data-testid'))!.slice('ref-chip-'.length);
    const reference = await page.evaluate(
      (id) => (window as any).__test.getEntityReferenceForTest(id),
      referenceId
    );
    expect(reference).toMatchObject({ entity_type: 'molecular-document' });
    const referencedDocument = JSON.parse(reference.data);
    expect(referencedDocument).toMatchObject({
      kind: 'molecular-document',
      documentId: expect.any(String),
    });
    expect(reference.locator).toBe(molecularDocumentReferenceLocator(referencedDocument));
    const after = await page.evaluate(() => window.__test!.getCanvasState());
    expect(after.panels).toHaveLength(2);
    expect(
      after.panels.flatMap((panel) => panel.tabs.filter((tab) => tab.type === 'chat'))
    ).toEqual([expect.objectContaining({ id: chatTab.id, entityId: chatTab.entityId })]);
    await expect(structure).toBeVisible();
    await expect(chat.getByTestId('user-message')).toHaveCount(0);
    await expect(chat.getByTestId('assistant-message')).toHaveCount(0);
    const current = expectMcpToolOk<{
      structures: Array<{ structureViewId: string }>;
    }>(await callMcpTool(apiUrl, 'mol_list_structures', {}));
    expect(current.structures).toHaveLength(1);
    const structureViewId = current.structures[0].structureViewId;
    expect(structureViewId).toBe(saved.structureViewId);
    const response = await applyElementColorScene(apiUrl, structureViewId);
    const applied = expectMcpToolOk<{ rendered: boolean }>(response);
    expect(applied.rendered).toBe(true);
    const state = expectMcpToolOk<MolecularSceneReadback>(
      await callMcpTool(apiUrl, 'mol_get_scene', {
        ...molecularReadback.sceneDetails,
        structureViewId,
      })
    );
    const representations = state.native.components.flatMap(
      (component) => component.representations
    );
    expect(representations.length).toBeGreaterThan(0);
    for (const representation of representations)
      expect(effectiveMolecularColorTheme(representation).name).toBe('element-symbol');
    await expectActionHasAgentAndRendererAudits(apiUrl, successfulActionId(response));
    const screenshot = expectMcpToolOk<{ data: string; mimeType: string }>(
      await waitForMcpToolResponse(apiUrl, 'mol_capture_screenshot', { structureViewId }, [
        'VIEW_CHANGED',
        'PLUGIN_NOT_READY',
      ])
    );
    await expectScreenshotHasVisibleStructure(page, screenshot, 'structure beside chat');
    expect(runtimeErrors).toEqual([]);
    expect(
      await page.evaluate(() => (window as any).__WAYPOINT_MOLSTAR_VIEWER_ERRORS__ ?? [])
    ).toEqual([]);
  });

  it('attaches the displayed protein document view and retains its document owner through chat', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const file = page.locator('[data-testid="file-tree-item"][data-entry-name="1FS0.pdb"]');
    await expect(file).toBeVisible({ timeout: 30_000 });
    await file.dblclick();
    const panel = page.locator('[data-testid="structure-3d-panel"]:visible');
    await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    await expect(panel.getByRole('region', { name: 'Structure sequence' })).toBeVisible();
    await expect.poll(() => panel.getByTestId('residue-label').count()).toBeGreaterThan(0);
    const sourceSequence = await panel.getByTestId('residue-label').allTextContents();
    await expect(panel.getByRole('button', { name: /^(Show|Hide) sequence$/ })).toHaveCount(0);
    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    const views = async () =>
      expectMcpToolOk<{ structures: Array<{ structureViewId: string }> }>(
        await callMcpTool(apiUrl, 'mol_list_structures', {})
      ).structures;
    const source = (await views())[0].structureViewId;
    type Saved = {
      referenceId: string;
      structureViewId: string;
      revisionId: string;
      documentReference: MolecularDocumentReference;
      molecularDocumentId: string;
      molecularDocumentPath: string;
      molecularDocumentRevision: string;
    };
    const saved = expectMcpToolOk<Saved>(
      await callMcpTool(apiUrl, 'mol_save_view', {
        structureViewId: source,
        title: 'Document authority acceptance',
        caption: 'Original project head',
        evidence: [],
        saveToProject: true,
      })
    );
    expect(saved.molecularDocumentId).toBeTruthy();
    await expect
      .poll(
        async () =>
          (await views()).filter((view) => view.structureViewId.startsWith('molecular-document:'))
            .length
      )
      .toBe(1);
    const documentViewId = (await views()).find((view) =>
      view.structureViewId.startsWith('molecular-document:')
    )!.structureViewId;
    await expect(panel.getByTestId('residue-label')).toHaveCount(sourceSequence.length);
    expect(await panel.getByTestId('residue-label').allTextContents()).toEqual(sourceSequence);
    type Scene = {
      scene: string;
      story?: { activeIndex: number };
      native: { camera: { position: number[]; target: number[] } };
    };
    const original = expectMcpToolOk<Scene>(
      await waitForMcpToolResponse(
        apiUrl,
        'mol_get_scene',
        { ...molecularReadback.sceneDocument, structureViewId: documentViewId },
        ['PLUGIN_NOT_READY', 'VIEWER_NOT_FOUND']
      )
    );
    const edited = JSON.parse(original.scene);
    let changed = false;
    const recolor = (node: any) => {
      if (!changed && node.kind === 'color') {
        node.params.color = '#c47a24';
        changed = true;
      }
      for (const child of node.children ?? []) recolor(child);
    };
    const root =
      edited.kind === 'multiple'
        ? edited.snapshots[original.story?.activeIndex ?? 0].root
        : edited.root;
    recolor(root);
    expect(changed).toBe(true);
    expectMcpToolOk(
      await callMcpTool(apiUrl, 'mol_apply_scene', {
        structureViewId: documentViewId,
        scene: JSON.stringify(edited),
        viewAction: 'edit-current',
      })
    );
    const displayedImage = expectMcpToolOk<{ data: string; mimeType: string }>(
      await callMcpTool(apiUrl, 'mol_capture_screenshot', { structureViewId: documentViewId })
    );
    await expectScreenshotHasVisibleStructure(page, displayedImage, 'current document view');
    const displayed = expectMcpToolOk<Scene>(
      await callMcpTool(apiUrl, 'mol_get_scene', {
        ...molecularReadback.sceneDetails,
        structureViewId: documentViewId,
      })
    );
    const diskBeforeBytes = readFileSync(saved.molecularDocumentPath, 'utf8');
    const diskBefore = JSON.parse(diskBeforeBytes);
    expect(diskBefore.currentReferenceId).toBe(saved.revisionId);
    await panel.getByTestId('structure-ask-agent').click();
    const picker = page.getByTestId('ask-ai-picker');
    await expect(picker.locator('[data-reference-kind="molecular-document"]')).toHaveCount(1);
    const pickerChip = picker.locator('[data-testid^="ref-chip-"]');
    await expect(pickerChip).toHaveCount(1);
    const referenceId = (await pickerChip.getAttribute('data-testid'))!.slice('ref-chip-'.length);
    const reference = await page.evaluate(
      (id) => (window as any).__test.getEntityReferenceForTest(id),
      referenceId
    );
    const target = JSON.parse(reference.data);
    expect(target).toMatchObject({
      kind: 'molecular-document',
      documentId: saved.molecularDocumentId,
      projectId: saved.documentReference.projectId,
    });
    expect(target.revisionId).not.toBe(saved.revisionId);
    const reused = expectMcpToolOk<{ referenceId: string; reused: boolean }>(
      await callMcpTool(apiUrl, 'create_reference', {
        entityType: 'molecular-document',
        displayLabel: reference.display_label,
        selection: { kind: 'existing_reference', referenceId },
      })
    );
    expect(reused).toMatchObject({ referenceId, reused: true });

    expect(reference.locator).toBe(molecularDocumentReferenceLocator(target));
    const snapshot = savedMolecularSnapshot({
      molecularDocumentPath: saved.molecularDocumentPath,
      revisionId: target.revisionId,
    });
    const capturedCamera = JSON.parse(snapshot.cameraSnapshot);
    for (const key of ['position', 'target'] as const)
      displayed.native.camera[key].forEach((value, index) =>
        expect(capturedCamera[key][index]).toBeCloseTo(value, 4)
      );
    expect(snapshot.scene).toContain('#c47a24');

    const diskAfterAsk = JSON.parse(readFileSync(saved.molecularDocumentPath, 'utf8'));
    expect(diskAfterAsk.currentReferenceId).toBe(target.revisionId);
    expect(diskAfterAsk.history.slice(0, -1)).toEqual(diskBefore.history);
    await confirmStructureChatPane(page);
    const chat = page.getByTestId('full-chat-view');
    await expect(chat.locator('[data-testid^="ref-chip-"]')).toHaveCount(1);
    const chatChip = chat.getByTestId(`ref-chip-${referenceId}`);
    await expect(chatChip).toContainText('Document authority acceptance');
    await chatChip.click();
    const capturedViewId = saved.structureViewId;
    const opened = page
      .getByTestId(`tab-content-container-${capturedViewId}`)
      .getByTestId('structure-3d-panel');
    await expect(opened).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    await expect(opened.getByRole('region', { name: 'Structure sequence' })).toBeVisible();
    await expect(opened.getByTestId('residue-label')).toHaveCount(sourceSequence.length);
    expect(await opened.getByTestId('residue-label').allTextContents()).toEqual(sourceSequence);
    const reopenedImage = expectMcpToolOk<{ data: string; mimeType: string }>(
      await callMcpTool(apiUrl, 'mol_capture_screenshot', { structureViewId: capturedViewId })
    );
    await expectScreenshotHasVisibleStructure(page, reopenedImage, 'chat-opened document view');
    await test.info().attach('document-view-reference-in-chat', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    const reopened = expectMcpToolOk<Scene>(
      await callMcpTool(apiUrl, 'mol_get_scene', {
        ...molecularReadback.sceneDetails,
        structureViewId: capturedViewId,
      })
    );
    expect(reopened.scene).toBe(snapshot.scene);
    for (const key of ['position', 'target'] as const)
      reopened.native.camera[key].forEach((value, index) =>
        expect(value).toBeCloseTo(capturedCamera[key][index], 4)
      );
    const continued = expectMcpToolOk<Saved>(
      await callMcpTool(apiUrl, 'mol_save_view', {
        structureViewId: capturedViewId,
        title: 'Document authority acceptance',
        caption: 'Continue the same owner',
        evidence: [],
        saveToProject: true,
      })
    );
    expect(continued.molecularDocumentId).toBe(saved.molecularDocumentId);
    expect(continued.molecularDocumentPath).toBe(saved.molecularDocumentPath);
    const diskAfter = JSON.parse(readFileSync(saved.molecularDocumentPath, 'utf8'));
    expect(diskAfter.id).toBe(saved.molecularDocumentId);
    expect(diskAfter.currentReferenceId).toBe(continued.revisionId);
    expect(errors).toEqual([]);
    expect(
      await page.evaluate(() => (window as any).__WAYPOINT_MOLSTAR_VIEWER_ERRORS__ ?? [])
    ).toEqual([]);
    await expect(page.locator('[role="alert"]')).toHaveCount(0);
  });

  it('discovers and controls a file-tree-opened coordinate artifact through authenticated MCP', async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const file = page.locator('[data-testid="file-tree-item"][data-entry-name="1FS0.pdb"]');
    await expect(file).toBeVisible({ timeout: 30_000 });
    await file.dblclick();

    const panel = page.getByTestId('structure-3d-panel');
    await expect(panel.locator('.molstar-viewer-container')).toBeVisible({ timeout: 60_000 });
    await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    const showSequence = panel.getByRole('button', { name: 'Show sequence', exact: true });
    if (await showSequence.count()) await showSequence.click();
    await expect(
      panel.locator('[data-coordinate-status="modeled"][data-auth-asym-id="G"][data-position="19"]')
    ).toBeVisible({ timeout: 60_000 });

    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    const listResponse = await callMcpTool(apiUrl, 'mol_list_structures', {
      ...molecularReadback.structureDetails,
    });
    const listActionId = successfulActionId(listResponse);
    const list = await expectMcpToolOk<{
      structures: Array<{
        structureId: string;
        structureViewId: string;
        bindingId: string | null;
        viewerId: string;
        source: string;
        sourceId: string | null;
        viewerStatus: string;
        coordinateArtifact: {
          entityId: string;
          revisionId: string;
          coordinateDigestSha256: string;
          format: string;
        } | null;
        chains: Array<{
          authAsymId: string | null;
          residueRanges: Array<{ start: number; end: number }>;
        }>;
      }>;
    }>(listResponse);
    expect(list.structures).toHaveLength(1);
    const opened = list.structures[0];
    expect(opened).toMatchObject({
      bindingId: null,
      viewerId: opened.structureId,
      source: 'file',
      sourceId: null,
      viewerStatus: 'active',
      coordinateArtifact: {
        revisionId: expect.stringMatching(/^structure-coordinate:file:v1:/),
        coordinateDigestSha256: 'd665fd3b5cab41e4b773349bffe78cb882d39e9425f0ece283de5c50d5b4e1f9',
        format: 'pdb',
      },
      chains: expect.arrayContaining([
        expect.objectContaining({
          authAsymId: 'G',
          residueRanges: expect.arrayContaining([expect.objectContaining({ start: 19 })]),
        }),
      ]),
    });
    expect(opened.structureViewId).not.toBe(opened.structureId);

    await expectMcpToolOk(
      await callMcpTool(apiUrl, 'mol_select_residues', {
        structureViewId: opened.structureViewId,
        selection: 'chain G and resi 19',
      })
    );
    const state = await expectMcpToolOk<{
      structures: Array<{
        structureViewId: string;
        bindingId: null;
        currentSelection: {
          molstarSelectedResidues: Array<{
            authAsymId?: string;
            position: number;
            compId: string;
          }>;
        };
      }>;
    }>(
      await callMcpTool(apiUrl, 'mol_get_state', {
        ...molecularReadback.viewerDetails,
        structureViewId: opened.structureViewId,
      })
    );
    expect(state.structures).toEqual([
      expect.objectContaining({
        structureViewId: opened.structureViewId,
        bindingId: null,
        currentSelection: expect.objectContaining({
          molstarSelectedResidues: expect.arrayContaining([
            expect.objectContaining({ authAsymId: 'G', position: 19, compId: 'LYS' }),
          ]),
        }),
      }),
    ]);
    await expectActionHasAgentAndRendererAudits(apiUrl, listActionId);
  });

  it('saves a residue selection on a file-opened structure into its view file', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(180_000);

    const file = page.locator('[data-testid="file-tree-item"][data-entry-name="1FS0.pdb"]');
    await expect(file).toBeVisible({ timeout: 30_000 });
    await file.dblclick();

    const panel = page.getByTestId('structure-3d-panel');
    await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    const showSequence = panel.getByRole('button', { name: 'Show sequence', exact: true });
    if (await showSequence.count()) await showSequence.click();
    const residue = panel.locator(
      '[data-coordinate-status="modeled"][data-auth-asym-id="G"][data-position="19"]'
    );
    await expect(residue).toBeVisible({ timeout: 60_000 });
    await residue.click();

    const legend = panel.getByTestId('structure-color-legend');
    await legend
      .getByTestId('structure-selection-controls')
      .getByRole('button', { name: 'Save', exact: true })
      .click();
    await legend.getByTestId('structure-selection-save-label').fill('Lysine anchor');
    await legend.getByTestId('structure-selection-save-label').press('Enter');

    const viewPath = join(workspace.dir, '1FS0.dnaforge-molecular.json');
    await expect
      .poll(
        () =>
          existsSync(viewPath)
            ? (
                JSON.parse(readFileSync(viewPath, 'utf8')) as {
                  selections?: Array<{ name: string }>;
                }
              ).selections?.map((selection) => selection.name)
            : null,
        { timeout: 60_000 }
      )
      .toEqual(['Lysine anchor']);
    expect(existsSync(join(workspace.dir, 'Selections'))).toBe(false);
    await expect(
      page.locator('[data-testid="structure-saved-selection-row"]').filter({
        hasText: 'Lysine anchor',
      })
    ).toBeVisible({ timeout: 30_000 });

    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);
    const listed = await expectMcpToolOk<{
      ok: true;
      selections: Array<{ name: string; relativePath: string }>;
    }>(await callMcpTool(apiUrl, 'list_saved_residue_selections', {}));
    expect(listed.selections).toEqual([
      expect.objectContaining({
        name: 'Lysine anchor',
        relativePath: '1FS0.dnaforge-molecular.json',
      }),
    ]);
  });

  test('an imported structure file opens as a view that renders', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const imported = await page.evaluate(
      ({ targetRoot, sourcePath }) =>
        (
          window as unknown as {
            electronAPI: {
              workspace: {
                importFile: (request: {
                  targetRoot: string;
                  sourcePath: string;
                }) => Promise<{ destPath: string; relPath: string }>;
              };
            };
          }
        ).electronAPI.workspace.importFile({ targetRoot, sourcePath }),
      {
        targetRoot: workspace.dir,
        sourcePath: join(__dirname, '../../test-fixtures/structure-complexes/rcsb/1FS0.pdb'),
      }
    );
    expect(imported.relPath).toMatch(/\.dnaforge-molecular\.json$/);
    await page.evaluate((path) => window.__test!.openFile(path), imported.destPath);
    const panel = page.getByTestId('structure-3d-panel');
    await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    await expect(panel.locator('canvas').first()).toBeVisible();
    await expect(panel.getByRole('alert')).toHaveCount(0);
  });

  test('opens inline structure data and operates on the active Mol* viewer through MCP', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);

    await page.evaluate(
      (root) => window.__test!.waitForWorkspaceReconcileIdle(root),
      workspace.dir
    );
    const openedFile = await page.evaluate(
      (path) => {
        if (!window.__test) throw new Error('renderer test bridge is unavailable');
        return window.__test.openFile(path);
      },
      resolveMigratedFixtureSequence(workspace.dir, workspace.gbFile)
    );
    expect(openedFile).not.toBeNull();

    const apiUrl = await getApiUrl(page);
    await waitForSidecar(apiUrl);

    const openResponse = await callMcpTool(apiUrl, 'mol_open_tab', {
      structure: { kind: 'data', format: 'pdb', data: INLINE_ALA_PDB },
      label: 'E2E-114 inline ALA',
    });
    const openActionId = successfulActionId(openResponse);
    const open = await expectMcpToolOk<{ viewerId: string; tabId: string }>(openResponse);
    expect(open.viewerId).toMatch(/^data:/);
    expect(open.tabId).toBeTruthy();

    const list = await expectMcpToolOk<{
      structures: Array<{
        viewerId: string;
        structureViewId: string;
        bindingId: string | null;
        label: string;
        source: string;
      }>;
    }>(await callMcpTool(apiUrl, 'mol_list_structures', {}));
    expect(list.structures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          viewerId: open.viewerId,
          structureViewId: open.viewerId,
          bindingId: null,
          label: 'E2E-114 inline ALA',
          source: 'file',
        }),
      ])
    );

    const initialSaved = await expectMcpToolOk<{
      ok: true;
      selections: unknown[];
    }>(await callMcpTool(apiUrl, 'list_saved_residue_selections', {}));
    expect(initialSaved.selections).toEqual([]);

    const rawPanel = page.getByTestId('structure-3d-panel');
    await expect(rawPanel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    const showRawSequence = rawPanel.getByRole('button', { name: 'Show sequence', exact: true });
    if (await showRawSequence.count()) await showRawSequence.click();
    const residueA1 = page.getByTestId('residue-A-1');
    await expect(residueA1).toBeVisible({ timeout: 30_000 });
    const structureId = await page
      .getByTestId('structure-3d-panel')
      .getAttribute('data-structure-id');
    if (!structureId) throw new Error('structure panel did not expose its registered id');
    await residueA1.click();
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const state = await (window as any).__test.getStructureInteractionState(id);
          return state?.selectedCount;
        }, structureId)
      )
      .toBe(1);

    const savedResponse = await callMcpTool(apiUrl, 'save_active_residue_selection', {
      structureRef: open.viewerId,
      workspacePath: workspace.dir,
      name: 'MCP durable alanine',
    });
    const savedActionId = successfulActionId(savedResponse);
    const saved = await expectMcpToolOk<{
      ok: true;
      selectionId: string;
      revisionId: string;
      artifactPath: string;
      structureRef: string;
      exactSelection: Array<{ chain: string; ranges: Array<[number, number]> }>;
    }>(savedResponse);
    expect(saved).toMatchObject({
      ok: true,
      structureRef: structureId,
      artifactPath: expect.stringMatching(/\.dnaforge-molecular\.json$/),
      exactSelection: [{ chain: 'A', ranges: [[1, 1]] }],
    });
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const state = await (window as any).__test.getStructureInteractionState(id);
          return state?.selectedCount;
        }, structureId)
      )
      .toBe(0);
    await expectActionHasAgentAndRendererAudits(apiUrl, savedActionId);

    const noSelectionResponse = await callMcpTool(apiUrl, 'save_active_residue_selection', {
      structureRef: open.viewerId,
      workspacePath: workspace.dir,
      name: 'Must not save an empty selection',
    });
    expect(noSelectionResponse.status).toBe(200);
    expect(noSelectionResponse.body).toMatchObject({
      ok: false,
      jobId: expect.any(String),
      status: 'failed',
      error: { code: 'NO_ACTIVE_SELECTION' },
    });
    const noSelectionJobId = (noSelectionResponse.body as McpCallBody).jobId;
    const failedAction = await readActionResource(apiUrl, noSelectionJobId);
    expect(failedAction?.resource.action.error).toMatchObject({ code: 'NO_ACTIVE_SELECTION' });
    expect(failedAction?.resource.auditRecords).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ actorKind: 'agent' }),
        expect.objectContaining({ actorKind: 'renderer' }),
      ])
    );

    const companion = await connectLiveCompanion(page);
    try {
      const stdioFailure = await companion.callTool({
        name: 'save_active_residue_selection',
        arguments: {
          structureRef: open.viewerId,
          workspacePath: workspace.dir,
          name: 'Must remain an MCP error over stdio',
        },
      });
      expect(stdioFailure.isError).toBe(true);
      expect(stdioFailure.structuredContent).toBeUndefined();
      const errorContent = stdioFailure.content.find((block) => block.type === 'text');
      expect(errorContent?.type).toBe('text');
      const errorEnvelope = JSON.parse(
        errorContent && errorContent.type === 'text' ? errorContent.text : '{}'
      ) as Record<string, unknown>;
      expect(errorEnvelope).toMatchObject({
        ok: false,
        status: 'failed',
        error: { code: 'NO_ACTIVE_SELECTION' },
      });
    } finally {
      await companion.close();
    }

    const listedSaved = await expectMcpToolOk<{
      ok: true;
      selections: Array<{
        selectionId: string;
        currentRevisionId: string;
        name: string;
        color: string;
      }>;
    }>(await callMcpTool(apiUrl, 'list_saved_residue_selections', {}));
    expect(listedSaved.selections).toEqual([
      expect.objectContaining({
        selectionId: saved.selectionId,
        currentRevisionId: saved.revisionId,
        name: 'MCP durable alanine',
        color: '#22c55e',
      }),
    ]);

    const readSaved = await expectMcpToolOk<{
      ok: true;
      revision: {
        members: Array<{
          selection: { target: { intervals: Array<{ start: number; end: number }> } };
          residueIdentities: Array<{
            polymerIndex: number;
            authSeqId: number;
            labelCompId: string;
            oneLetterCode: string;
          }>;
        }>;
      };
    }>(
      await callMcpTool(apiUrl, 'get_saved_residue_selection', {
        selectionId: saved.selectionId,
        revisionId: saved.revisionId,
      })
    );
    expect(readSaved.revision.members[0]).toMatchObject({
      selection: { target: { intervals: [{ start: 0, end: 0 }] } },
      residueIdentities: [
        {
          polymerIndex: 0,
          authSeqId: 1,
          labelCompId: 'ALA',
          oneLetterCode: 'A',
        },
      ],
    });

    const appliedResponse = await callMcpTool(apiUrl, 'apply_saved_residue_selection', {
      selectionId: saved.selectionId,
      revisionId: saved.revisionId,
      structureRef: open.viewerId,
      visible: true,
    });
    const appliedActionId = successfulActionId(appliedResponse);
    await expectMcpToolOk(appliedResponse);
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const attrs = await (window as any).__test.getStructureAttrsForTest(id);
          return attrs?.savedSelectionRefs;
        }, structureId)
      )
      .toEqual([
        {
          selectionId: saved.selectionId,
          revisionId: saved.revisionId,
          artifactPath: saved.artifactPath,
          visible: true,
        },
      ]);
    await expectActionHasAgentAndRendererAudits(apiUrl, appliedActionId);

    const savedReferenceResponse = await callMcpTool(apiUrl, 'create_reference', {
      entityType: 'structure',
      displayLabel: 'MCP durable alanine object',
      selection: {
        kind: 'saved_residue_selection',
        selectionId: saved.selectionId,
        revisionId: saved.revisionId,
      },
    });
    const savedReferenceActionId = successfulActionId(savedReferenceResponse);
    const savedReference = await expectMcpToolOk<{ referenceId: string | null }>(
      savedReferenceResponse
    );
    expect(savedReference.referenceId).toBeTruthy();
    const persistedSavedReference = await page.evaluate(
      (id) => (window as any).__test.getEntityReferenceForTest(id),
      savedReference.referenceId
    );
    expect(JSON.parse((persistedSavedReference as { data: string }).data)).toMatchObject({
      kind: 'structure',
      measured: {
        structureRef: structureId,
        residueCount: 1,
        savedSelectionRef: {
          selectionId: saved.selectionId,
          revisionId: saved.revisionId,
        },
        residues: [
          {
            chain: 'A',
            authSeqId: 1,
            labelCompId: 'ALA',
            oneLetterCode: 'A',
            identityStatus: 'known',
          },
        ],
      },
    });
    await expectActionHasAgentAndRendererAudits(apiUrl, savedReferenceActionId);

    const createReferenceResponse = await callMcpTool(apiUrl, 'create_reference', {
      entityType: 'structure',
      displayLabel: 'MCP alanine selection',
      selection: {
        kind: 'structure',
        structureRef: open.viewerId,
        residues: [{ chain: 'A', authSeqId: 1, labelCompId: 'ALA' }],
      },
    });
    const createReferenceActionId = successfulActionId(createReferenceResponse);
    const createdReference = await expectMcpToolOk<{ referenceId: string | null }>(
      createReferenceResponse
    );
    expect(createdReference.referenceId).toBeTruthy();
    const persistedReference = await page.evaluate(
      (id) => (window as any).__test.getEntityReferenceForTest(id),
      createdReference.referenceId
    );
    expect(persistedReference).toMatchObject({
      entity_type: 'structure',
      display_label: 'MCP alanine selection',
      locator: `entity://structure/${open.viewerId}`,
      source: 'ai',
    });
    expect(JSON.parse((persistedReference as { data: string }).data)).toMatchObject({
      kind: 'structure',
      measured: {
        structureRef: open.viewerId,
        residueCount: 1,
        residues: [
          {
            chain: 'A',
            authSeqId: 1,
            labelCompId: 'ALA',
            oneLetterCode: 'A',
            identityStatus: 'known',
          },
        ],
      },
    });
    expect(
      JSON.parse((persistedReference as { deep_link_params: string }).deep_link_params)
    ).toMatchObject({
      highlightGroups: [
        {
          label: 'MCP alanine selection',
          selections: [{ chain: 'A', ranges: [[1, 1]] }],
        },
      ],
    });
    await expectActionHasAgentAndRendererAudits(apiUrl, createReferenceActionId);

    expectMcpToolOk(await applyElementColorScene(apiUrl, open.viewerId, 'ball_and_stick'));

    const state = await expectMcpToolOk<{
      structures: Array<{
        viewerId: string;
        structureViewId: string;
      }>;
    }>(
      await callMcpTool(apiUrl, 'mol_get_state', {
        ...molecularReadback.viewerDetails,
        structureViewId: open.viewerId,
      })
    );
    expect(state.structures).toEqual([
      expect.objectContaining({
        viewerId: open.viewerId,
        structureViewId: open.viewerId,
      }),
    ]);
    const appearance = expectMcpToolOk<MolecularSceneReadback>(
      await callMcpTool(apiUrl, 'mol_get_scene', {
        ...molecularReadback.sceneDetails,
        viewerId: open.viewerId,
      })
    );
    await test.info().attach('inline-atomistic-native-appearance', {
      body: JSON.stringify(appearance),
      contentType: 'application/json',
    });
    expect(
      appearance.native.components.reduce((sum, component) => sum + component.elementCount, 0)
    ).toBe(5);
    const representations = appearance.native.components
      .filter((component) => component.elementCount > 0)
      .flatMap((component) => component.representations);
    expect(representations.length).toBeGreaterThan(0);
    for (const representation of representations) {
      expect(representation.type).toBe('ball-and-stick');
      expect(effectiveMolecularColorTheme(representation).name).toBe('element-symbol');
    }

    const badUrl = await callMcpTool(apiUrl, 'mol_open_tab', {
      structure: { kind: 'url', url: 'https://example.com/model.cif' },
    });
    expect(badUrl.status).toBe(200);
    expect(badUrl.body).toMatchObject({
      ok: false,
      status: 'failed',
      error: {
        code: 'URL_NOT_ALLOWED',
      },
    });

    await expectActionHasAgentAndRendererAudits(apiUrl, openActionId);

    const screenshotResponse = await waitForMcpToolResponse(
      apiUrl,
      'mol_capture_screenshot',
      { viewerId: open.viewerId },
      ['VIEWER_NOT_FOUND', 'PLUGIN_NOT_READY'],
      {
        returnLastOnTimeout: isCiLinuxMolstarWebglUnavailable,
      }
    );
    if (isCiLinuxMolstarWebglUnavailable(screenshotResponse)) {
      console.warn(
        '[molstar-mcp-tools] Mol* WebGL unavailable on CI Linux; ' +
          'core MCP bridge and audit checks passed before plugin-only gates.'
      );
      return;
    }

    const screenshotActionId = successfulActionId(screenshotResponse);
    const screenshot = await expectMcpToolOk<{
      returns_image: boolean;
      data: string;
      mimeType: string;
      byteLength: number;
      width: number;
      height: number;
    }>(screenshotResponse);
    expect(screenshot).toMatchObject({
      returns_image: true,
      mimeType: 'image/png',
    });
    expect(screenshot.data.length).toBeGreaterThan(100);
    expect(screenshot.byteLength).toBeGreaterThan(0);
    expect(screenshot.width).toBe(screenshot.height);
    await expectScreenshotHasVisibleStructure(page, screenshot, 'before moving structure tab');

    const moved = await moveStructureTabToAnotherPane(page, open.viewerId);
    expect(moved, JSON.stringify(moved)).toMatchObject({ ok: true });
    await expect
      .poll(
        () =>
          page.evaluate(
            ({ id, from }) => {
              const pane = document
                .querySelector(`.molstar-viewer-container[data-structure-key="${id}"]`)
                ?.closest('[data-panel-content]')
                ?.getAttribute('data-panel-content');
              return Boolean(pane) && pane !== from;
            },
            { id: open.viewerId, from: moved.fromPanelId }
          ),
        { timeout: 10_000 }
      )
      .toBe(true);

    await expect(
      page.locator(`.molstar-viewer-container[data-structure-key="${open.viewerId}"]`)
    ).toHaveCount(1, { timeout: 10_000 });

    const postMoveScreenshot = await expectMcpToolOk<{
      returns_image: boolean;
      data: string;
      mimeType: string;
      byteLength: number;
    }>(
      await waitForMcpToolResponse(apiUrl, 'mol_capture_screenshot', { viewerId: open.viewerId }, [
        'VIEWER_NOT_FOUND',
        'PLUGIN_NOT_READY',
      ])
    );
    expect(postMoveScreenshot.byteLength).toBeGreaterThan(0);
    await expectScreenshotHasVisibleStructure(
      page,
      postMoveScreenshot,
      'after moving structure tab'
    );

    const highlightResponse = await callMcpTool(apiUrl, 'highlight_residues', {
      structureRef: open.viewerId,
      chain: 'A',
      regions: [{ start: 1, end: 1 }],
      label: 'MCP-selected alanine',
    });
    const highlightActionId = successfulActionId(highlightResponse);
    const highlight = await expectMcpToolOk<{
      ok: boolean;
      highlighted: boolean;
      structureId: string;
      viewerId: string;
      residueCount: number;
    }>(highlightResponse);
    expect(highlight).toMatchObject({
      ok: true,
      highlighted: true,
      viewerId: open.viewerId,
      residueCount: 1,
    });
    const attrs = await page.evaluate(
      (id) => (window as any).__test.getStructureAttrsForTest(id),
      open.viewerId
    );
    expect(attrs).toMatchObject({
      highlightGroups: [
        {
          id: `agent-highlight:${open.viewerId}`,
          selections: [{ chain: 'A', ranges: [[1, 1]] }],
        },
      ],
    });
    await expectActionHasAgentAndRendererAudits(apiUrl, highlightActionId);

    const ligandHighlightResponse = await callMcpTool(apiUrl, 'highlight_residues', {
      structureRef: open.viewerId,
      chain: 'A',
      compId: 'MG',
      regions: [{ start: 601, end: 601 }],
      label: 'MCP-selected magnesium',
    });
    const ligandHighlightActionId = successfulActionId(ligandHighlightResponse);
    const ligandHighlight = await expectMcpToolOk<{
      ok: boolean;
      highlighted: boolean;
      residueCount: number;
      selections: Array<{ chain: string; compId?: string }>;
    }>(ligandHighlightResponse);
    expect(ligandHighlight).toMatchObject({
      ok: true,
      highlighted: true,
      residueCount: 1,
      selections: [{ chain: 'A', compId: 'MG' }],
    });
    await expect
      .poll(
        async () => {
          const readback = await page.evaluate(
            (id) => (window as any).__test.getActiveMolstarSelectedResiduesForTest(id),
            open.viewerId
          );
          return readback?.residues ?? [];
        },
        { timeout: 20_000 }
      )
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({ chain: 'A', position: 601, compId: 'MG' }),
        ])
      );
    await expectActionHasAgentAndRendererAudits(apiUrl, ligandHighlightActionId);

    await expectMcpToolOk(
      await callMcpTool(apiUrl, 'mol_select_residues', {
        viewerId: open.viewerId,
        selection: 'chain A and resi 1',
      })
    );
    await expectMcpToolOk(
      await callMcpTool(apiUrl, 'mol_focus', {
        viewerId: open.viewerId,
        selection: 'chain A and resi 1',
      })
    );

    await expectActionHasAgentAndRendererAudits(apiUrl, screenshotActionId);
  });
});

function molecularStructureNode(document: { root: MolecularSceneNode }): MolecularSceneNode {
  const download = document.root.children?.find((node) => node.kind === 'download');
  const structure = download?.children?.[0].children?.[0];
  expect(structure?.kind, 'the MCP starter must use the bound coordinate model').toBe('structure');
  return structure!;
}

async function moveStructureTabToAnotherPane(
  page: Page,
  viewerId: string
): Promise<{
  ok: boolean;
  reason?: string;
  fromPanelId?: string;
  targetPanelId?: string;
  tabId?: string;
}> {
  const tab = page.locator('[role="tab"][data-tab-type="structure"]').first();
  await expect(tab).toBeVisible({ timeout: 10_000 });
  const tabBox = await tab.boundingBox();
  if (!tabBox) return { ok: false, reason: 'missing-tab-box' };

  const target = await page.evaluate((id) => {
    const panels = Array.from(document.querySelectorAll<HTMLElement>('[data-panel-content]')).map(
      (panel) => {
        const rect = panel.getBoundingClientRect();
        return {
          panelId: panel.getAttribute('data-panel-content') ?? '',
          hasViewer: Boolean(
            panel.querySelector(`.molstar-viewer-container[data-structure-key="${id}"]`)
          ),
          rect: {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
          },
        };
      }
    );
    const targetPanel = panels.find((panel) => !panel.hasViewer) ?? null;
    const sourcePanel = panels.find((panel) => panel.hasViewer) ?? null;
    return { targetPanel, sourcePanel, panelCount: panels.length };
  }, viewerId);

  const dropPanel = target.targetPanel ?? target.sourcePanel;
  if (!dropPanel) {
    return { ok: false, reason: 'missing-target-panel' };
  }

  const start = {
    x: tabBox.x + tabBox.width / 2,
    y: tabBox.y + tabBox.height / 2,
  };
  const drop = {
    x: target.targetPanel
      ? dropPanel.rect.left + dropPanel.rect.width / 2
      : dropPanel.rect.left + dropPanel.rect.width - 20,
    y: dropPanel.rect.top + dropPanel.rect.height / 2,
  };

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 30, start.y + 4, { steps: 5 });
  await page.waitForTimeout(100);
  await page.mouse.move(drop.x, drop.y, { steps: 20 });
  await page.waitForTimeout(100);
  await page.mouse.up();

  return {
    ok: true,
    fromPanelId: target.sourcePanel?.panelId,
    targetPanelId: target.targetPanel?.panelId,
  };
}

async function expectScreenshotHasVisibleStructure(
  page: Page,
  screenshot: { data: string; mimeType: string },
  label: string
): Promise<void> {
  const analysis = await page.evaluate(async ({ data, mimeType }) => {
    const src = `data:${mimeType};base64,${data}`;
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not decode Molstar screenshot PNG'));
      img.src = src;
    });

    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create 2D context for screenshot analysis');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;

    let opaque = 0;
    let nonExtreme = 0;
    const buckets = new Set<string>();
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i] ?? 0;
      const g = pixels[i + 1] ?? 0;
      const b = pixels[i + 2] ?? 0;
      const a = pixels[i + 3] ?? 0;
      if (a < 8) continue;
      opaque += 1;
      const lum = (r + g + b) / 3;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > 12 && lum < 243 && chroma > 8) nonExtreme += 1;
      buckets.add(`${r >> 4}:${g >> 4}:${b >> 4}:${a >> 6}`);
    }

    return {
      width: canvas.width,
      height: canvas.height,
      opaque,
      nonExtreme,
      bucketCount: buckets.size,
    };
  }, screenshot);

  expect(analysis.width, `${label}: screenshot width`).toBeGreaterThan(0);
  expect(analysis.height, `${label}: screenshot height`).toBeGreaterThan(0);
  expect(analysis.opaque, `${label}: screenshot should contain painted pixels`).toBeGreaterThan(0);
  expect(
    analysis.bucketCount,
    `${label}: screenshot should not be a single black/white block`
  ).toBeGreaterThan(3);
  expect(
    analysis.nonExtreme,
    `${label}: screenshot should include colored structure pixels`
  ).toBeGreaterThan(12);
}

async function getApiUrl(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const api = (
      window as unknown as {
        electronAPI?: { config?: { getApiUrl?: () => Promise<string> } };
      }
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

async function connectLiveCompanion(page: Page): Promise<Client> {
  const transport = await createElectronMcpStdioTransport(page);
  const client = new Client({ name: 'dnaforge-live-electron-e2e', version: '0.0.0' });
  await client.connect(transport);
  return client;
}

async function callMcpTool(apiUrl: string, name: string, args: unknown): Promise<McpCallResponse> {
  const headers = {
    'Content-Type': 'application/json',
    'X-DNAForge-Session': process.env.DNAFORGE_MCP_SESSION_TOKEN ?? DEFAULT_BRIDGE_TOKEN,
    'X-DNAForge-Agent-Identity': MCP_AGENT_IDENTITY,
    'X-DNAForge-Agent-Capabilities': MCP_CAPABILITIES,
  };
  const response = await fetch(`${apiUrl.replace(/\/+$/, '')}/mcp/call`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name, arguments: args }),
  });
  let body = (await response.json()) as McpCallBody | Record<string, unknown>;
  const projectBody = (value: typeof body) => {
    const result = 'result' in value ? value.result : undefined;
    if (
      'status' in value &&
      value.status === 'completed' &&
      typeof result === 'object' &&
      result !== null &&
      'ok' in result &&
      result.ok === false
    ) {
      return { ...value, ok: false, error: 'error' in result ? result.error : undefined };
    }
    return value;
  };
  if (response.status !== 202) return { status: response.status, body: projectBody(body) };

  const jobId = body.jobId;
  expect(typeof jobId, `${name}: accepted job identity`).toBe('string');
  await expect
    .poll(
      async () => {
        const status = await fetch(
          `${apiUrl.replace(/\/+$/, '')}/mcp/jobs/${encodeURIComponent(jobId as string)}`,
          { headers }
        );
        expect(status.status, `${name}: owned job status`).toBe(200);
        body = (await status.json()) as Record<string, unknown>;
        expect(body.jobId, `${name}: same execution owner`).toBe(jobId);
        return body.status;
      },
      { timeout: 45_000, intervals: [100, 250, 500] }
    )
    .not.toMatch(/^(queued|running)$/);
  expect(body.status, `${name}: terminal job state`).toMatch(/^(completed|failed|canceled)$/);
  return { status: 200, body: projectBody({ ...body, ok: body.status === 'completed' }) };
}

function expectMcpToolOk<T = unknown>(response: McpCallResponse): T {
  expect(response.status).toBe(200);
  const body = response.body as McpCallBody;
  expect(body, `MCP response: ${JSON.stringify(response.body)}`).toMatchObject({
    ok: true,
    status: 'completed',
    result: { ok: true },
  });
  if (!('ok' in body) || body.ok !== true) {
    throw new Error(`Expected MCP success, got ${JSON.stringify(response.body)}`);
  }
  return body.result.result as T;
}

function successfulActionId(response: McpCallResponse): string {
  const body = response.body as McpCallBody;
  if ('ok' in body && body.ok === true) return body.jobId;
  throw new Error(`Expected successful action id, got ${JSON.stringify(response.body)}`);
}

async function waitForMcpToolResponse(
  apiUrl: string,
  name: string,
  args: unknown,
  retryCodes: readonly string[],
  options: {
    timeoutMs?: number;
    returnLastOnTimeout?: (response: McpCallResponse | null) => boolean;
  } = {}
): Promise<McpCallResponse> {
  const timeoutMs = options.timeoutMs ?? 45_000;
  const deadline = Date.now() + timeoutMs;
  let last: McpCallResponse | null = null;

  while (Date.now() < deadline) {
    last = await callMcpTool(apiUrl, name, args);
    const body = last.body as McpCallBody;
    if ('ok' in body && body.ok === true) return last;

    const code = 'error' in body && body.error ? body.error.code : undefined;
    if (!code || !retryCodes.includes(code)) {
      throw new Error(`Unexpected ${name} response: ${JSON.stringify(last.body)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  if (options.returnLastOnTimeout?.(last)) return last;
  throw new Error(`Timed out waiting for ${name}; last=${JSON.stringify(last?.body)}`);
}

async function chooseMolecularView(panel: Locator, title: string): Promise<void> {
  await panel.getByRole('button', { name: 'Browse 2 views', exact: true }).click();
  await panel.getByRole('option', { name: title, exact: true }).click();
  await expect(panel.getByTestId('molecular-view-key-title')).toHaveText(title);
}

async function confirmStructureChatPane(page: Page, conversationId?: string): Promise<void> {
  const picker = page.getByTestId('ask-ai-picker');
  await expect(picker).toBeVisible();
  if (conversationId) {
    await picker.getByTestId('ask-ai-picker-expand-hint').click();
    await expect(picker.getByTestId(`ask-ai-picker-target-${conversationId}`)).toHaveAttribute(
      'data-active',
      'true'
    );
  }
  await picker.getByTestId('ask-ai-picker-input').press('Enter');
  await expect(picker).toBeHidden();
  await page
    .getByTestId('ask-ai-inline-chat')
    .getByRole('button', { name: 'Open in chat pane', exact: true })
    .click();
}

async function applyElementColorScene(
  apiUrl: string,
  structureViewId: string,
  representation?: 'ball_and_stick'
) {
  const current = expectMcpToolOk<{ scene: string }>(
    await callMcpTool(apiUrl, 'mol_get_scene', {
      ...molecularReadback.sceneDocument,
      structureViewId,
    })
  );
  const scene = JSON.parse(current.scene) as {
    root?: MolecularSceneNode;
    snapshots?: Array<{ root: MolecularSceneNode }>;
  };
  const roots = scene.root ? [scene.root] : scene.snapshots!.map((snapshot) => snapshot.root);
  if (representation)
    for (const root of roots)
      root.custom = { ...root.custom, ...structuredClone(ATOMISTIC_FIXTURE_PRESENTATION) };
  const pending = [...roots];
  let colors = 0;
  while (pending.length) {
    const node = pending.pop()!;
    if (representation && node.kind === 'structure')
      node.children = [
        ...(node.children ?? []).filter((child) => child.kind !== 'component'),
        {
          kind: 'component',
          params: { selector: 'all' },
          children: [
            {
              kind: 'representation',
              params: { type: representation },
              children: [{ kind: 'color', params: { color: '#909090' } }],
            },
          ],
        },
      ];
    if (node.kind === 'color') {
      node.custom = {
        ...node.custom,
        molstar_color_theme_name: 'element-symbol',
        molstar_color_theme_params: {},
      };
      colors++;
    }
    pending.push(...(node.children ?? []));
  }
  expect(colors).toBeGreaterThan(0);
  return callMcpTool(apiUrl, 'mol_apply_scene', {
    ...molecularReadback.appliedSceneDetails,
    structureViewId,
    scene: JSON.stringify(scene),
  });
}

function effectiveMolecularColorTheme(
  representation: MolecularSceneReadback['native']['components'][number]['representations'][number]
) {
  return (
    representation.colorThemeParams.layers?.at(-1)?.theme ?? {
      name: representation.colorTheme,
      params: representation.colorThemeParams,
    }
  );
}

function isCiLinuxMolstarWebglUnavailable(response: McpCallResponse | null): boolean {
  if (!process.env.CI || process.platform !== 'linux' || !response) return false;
  const body = response.body as McpCallBody;
  if (!('ok' in body) || body.ok !== false) return false;
  const details = body.error?.details;
  return (
    body.error?.code === 'PLUGIN_NOT_READY' &&
    typeof details?.error === 'string' &&
    details.error.includes('Failed to initialize 3D canvas')
  );
}

async function readActionResource(
  apiUrl: string,
  actionId: string | undefined
): Promise<ActionResource | null> {
  if (!actionId) return null;
  const response = await fetch(`${apiUrl.replace(/\/+$/, '')}/mcp/actions/${actionId}`, {
    headers: {
      'X-DNAForge-Session': process.env.DNAFORGE_MCP_SESSION_TOKEN ?? DEFAULT_BRIDGE_TOKEN,
      'X-DNAForge-Agent-Identity': MCP_AGENT_IDENTITY,
      'X-DNAForge-Agent-Capabilities': 'read-workspace',
    },
  });
  if (!response.ok) return null;
  return (await response.json()) as ActionResource;
}

async function expectActionHasAgentAndRendererAudits(
  apiUrl: string,
  actionId: string
): Promise<void> {
  const action = await readActionResource(apiUrl, actionId);
  expect(action).not.toBeNull();
  expect(action?.resource.auditRecords).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ actorKind: 'agent' }),
      expect.objectContaining({
        actorKind: 'renderer',
        capabilityCheck: expect.objectContaining({ satisfied: true }),
      }),
    ])
  );
}
