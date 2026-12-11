// @electron-lane macos-gpu
import { basename, join } from 'path';
import { readFileSync } from 'fs';
import { pathToFileURL } from 'url';
import {
  elementScreenshotPaintDiagnostic,
  presentedElementScreenshotPaintDiagnostic,
} from '../helpers/element-screenshot-paint-diagnostic';
import { ELECTRON_E2E_API_PORT, expect, test } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { shouldSkipMolstarLiveWebglOnThisRunner } from './fixtures/molstar-live-webgl';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';
import {
  STRUCTURE_CONTEXT_COLOR,
  STRUCTURE_CONTEXT_MOLSTAR_COLOR,
} from '../../apps/desktop/src/features/page/embeds/structure3d/utils/structureRenderModel';
import { NEUTRAL_CHAIN_COLOR } from '../../apps/desktop/src/features/page/embeds/structure3d/utils/structureColoration';

type FetchMock = {
  urlIncludes: string;
  status: number;
  body?: string | null;
  contentType?: string;
  headers?: Record<string, string>;
  delayMs?: number;
};

type FetchLogEntry = {
  url: string;
  status: number;
  body?: string;
  externalId?: string;
  pdbId?: string;
  mocked: boolean;
};

type SidecarHealthProbe = {
  ok: boolean;
  apiUrl?: string;
  status?: number;
  externalReplay?: boolean;
  error?: string;
};

type Structure3dTestAttrs = {
  view?: {
    activeRecipeId?: string | null;
    renderIntent?: 'loaded' | 'preview';
    detailMemberIds?: unknown[];
    detailChainInstanceIds?: unknown[];
  };
  scene?: {
    sceneKind?: string;
    members?: unknown[];
  };
  authAsymIds?: string[];
  providerIdentityKey?: string;
};

type MolstarChainDiagnostic = {
  labelAsymId: string | null;
  authAsymId: string | null;
  entityId: string | null;
  entityType: string | null;
  entitySubtype: string | null;
  operatorName: string | null;
  unitKind: string | number | null;
  elementCount: number;
};

type StructureRepresentationDiagnostic = {
  key: string;
  isLoading: boolean;
  error: string | null;
  hasPlugin: boolean;
  isConnected: boolean;
  structureCount: number;
  representationCount: number;
  components: Array<{
    label: string | null;
    ref: string | null;
    elementCount: number;
    chains: MolstarChainDiagnostic[];
    representations: Array<{
      ref: string | null;
      tags: string[];
      typeName: string | null;
      typeParams: Record<string, unknown>;
      colorThemeName: string | null;
      colorThemeParams: Record<string, unknown>;
      sizeThemeName: string | null;
      sizeThemeParams: Record<string, unknown>;
      alpha: number | null;
    }>;
  }>;
};

type StructureRenderTransactionDiagnostic = {
  key: string;
  structureKey: string;
  viewerReady: boolean;
  isConnected: boolean;
  transaction: {
    planHash: string;
    renderIntent: 'preview' | 'loaded';
    activeRecipeId: string | null;
    chainCatalogStatus: 'resolved' | 'pending';
    table: {
      sourcePaletteId: string;
      rows: Array<{
        chainInstanceId: string;
        displayChainId: string;
        detailVisible: boolean;
        displayMolstarColor?: number;
      }>;
    };
    molstar: {
      sourcePaletteId: string;
      representations: Array<{
        layerId: string;
        role: string;
        kind: string;
        visible: boolean;
        colorMode: string;
        resolvedMolstarColor?: number;
      }>;
    };
    invariants: {
      previewAllowsSurface: boolean;
      surfaceLayerKeys: string[];
    };
  };
};

type DrawerRenderTransactionSummary = {
  key: string;
  structureKey: string;
  viewerReady: boolean;
  isConnected: boolean;
  planHash: string;
  domPlanHash: string | null;
  activeRecipeId: string | null;
  renderIntent: 'preview' | 'loaded';
  chainCatalogStatus: 'resolved' | 'pending';
  tableSourcePaletteId: string;
  molstarSourcePaletteId: string;
  previewAllowsSurface: boolean;
  surfaceLayerKeys: string[];
  visiblePolymerRepresentationCount: number;
  sourceDefaultRepresentationCount: number;
  representationSignature: string;
  detailRows: Array<{
    chainInstanceId: string;
    displayChainId: string;
    detailVisible: boolean;
    displayMolstarColor: number | null;
  }>;
};

type DrawerChainRowState = {
  displayChainId: string | null;
  chainInstanceId: string | null;
  detailState: string | null;
  chainColor: string | null;
  colorationKind: string | null;
};

type DrawerLiveChainRowSnapshot = {
  displayChainId: string | null;
  chainInstanceId: string | null;
  detailVisible: boolean;
  tableColor: string | null;
  expectedTableColor: number | null;
  transactionDetailVisible: boolean | null;
  transactionDisplayColor: number | null;
  liveDetailExists: boolean;
  liveDetailNonEmpty: boolean;
  liveDetailChainMatchesDisplayId: boolean | null;
  liveDetailVisible: boolean;
  liveDetailTypeName: string | null;
  liveDetailColorThemeName: string | null;
  liveDetailColor: number | null;
  contextPresent: boolean;
  contextNonEmpty: boolean;
  contextGray: boolean;
  contextContainsDisplayChainId: boolean | null;
};

type DrawerLiveChainRowsSnapshot = {
  key: string | null;
  activeRecipeId: string | null;
  renderIntent: 'preview' | 'loaded' | null;
  chainCatalogStatus: 'resolved' | 'pending' | null;
  planHash: string | null;
  failures: string[];
  rows: DrawerLiveChainRowSnapshot[];
};

type DrawerCanvasFrameDiagnostic = {
  hasPanel: boolean;
  renderState: string | null;
  hasCanvas: boolean;
  visible: boolean;
  painted: boolean;
  reason: string;
  width: number | null;
  height: number | null;
  cssWidth: number | null;
  cssHeight: number | null;
  uniqueColors: number | null;
  nonWhitePixels: number | null;
  canvasIndex?: number | null;
  contextAttributes?: WebGLContextAttributes | null;
  capture?: 'failed' | 'captured';
  captureError?: string | null;
};

function p0ad86ResourceMocks(): FetchMock[] {
  const fetchedAt = '2026-05-18T00:00:00Z';
  return [
    {
      urlIncludes: '/external/fetch',
      status: 200,
      body: JSON.stringify({
        external_resource_id: 'e2e-uniprot-P0AD86',
        provider: 'uniprot',
        external_id: 'P0AD86',
        cache_hit: true,
        license: null,
        attribution: null,
        metadata: {},
        xref_count: 0,
        binding_id: null,
      }),
    },
    {
      urlIncludes: '/external/resource/by-external-id',
      status: 200,
      body: JSON.stringify({
        id: 'e2e-uniprot-P0AD86',
        provider: 'uniprot',
        external_id: 'P0AD86',
        external_url: 'https://www.uniprot.org/uniprotkb/P0AD86/entry',
        data_file_id: null,
        version_identifier: 'e2e',
        etag: 'e2e',
        license: null,
        attribution: null,
        metadata: {},
        fetched_at: fetchedAt,
        last_checked: fetchedAt,
      }),
    },
    {
      urlIncludes: 'rest.uniprot.org',
      status: 200,
      body: JSON.stringify({ results: [] }),
    },
  ];
}

function captureRendererFailures(page: import('playwright').Page): () => void {
  const failures: string[] = [];
  page.on('pageerror', (err) => {
    failures.push(`pageerror: ${err.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() !== 'error' && msg.type() !== 'warning') return;
    const text = msg.text();
    if (text.includes('ResizeObserver loop completed with undelivered notifications')) return;
    if (msg.type() === 'warning' && !text.includes('[MolstarViewer]')) return;
    const location = msg.location();
    const locationSuffix = location.url ? ` @ ${location.url}:${location.lineNumber}` : '';
    failures.push(`console.${msg.type()}: ${text}${locationSuffix}`);
  });
  return () => {
    expect(failures).toEqual([]);
  };
}

async function expectMolstarCanvasPainted(page: import('playwright').Page): Promise<void> {
  await expect
    .poll(async () => drawerCanvasFrameDiagnostic(page), { timeout: 20_000 })
    .toMatchObject({ painted: true });
}

async function mockExternalFetches(
  page: import('playwright').Page,
  mocks: ReadonlyArray<FetchMock>
): Promise<void> {
  await page.evaluate((mockList) => {
    const original = window.fetch.bind(window);
    window.__WAYPOINT_E2E_FETCH_LOG__ = [];
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : (input as Request).url;
      for (const mock of mockList) {
        if (url.includes(mock.urlIncludes)) {
          window.__WAYPOINT_E2E_FETCH_LOG__?.push({
            url,
            status: mock.status,
            body: typeof init?.body === 'string' ? init.body : undefined,
            mocked: true,
          });
          if (mock.delayMs && mock.delayMs > 0) {
            await new Promise((resolve) => window.setTimeout(resolve, mock.delayMs));
          }
          const headers = new Headers({
            'Content-Type': mock.contentType ?? 'application/json',
          });
          for (const [key, value] of Object.entries(mock.headers ?? {})) {
            headers.set(key, value);
          }
          return new Response(mock.body ?? null, {
            status: mock.status,
            headers,
          });
        }
      }
      return original(input, init);
    };
  }, mocks as FetchMock[]);
}

async function logExternalFetches(page: import('playwright').Page): Promise<void> {
  await page.evaluate(() => {
    const testWindow = window as Window & {
      __WAYPOINT_E2E_ORIGINAL_FETCH__?: typeof window.fetch;
      __WAYPOINT_E2E_FETCH_LOG_INSTALLED__?: boolean;
    };
    if (testWindow.__WAYPOINT_E2E_FETCH_LOG_INSTALLED__) {
      window.__WAYPOINT_E2E_FETCH_LOG__ = [];
      return;
    }
    const original = testWindow.__WAYPOINT_E2E_ORIGINAL_FETCH__ ?? window.fetch.bind(window);
    testWindow.__WAYPOINT_E2E_ORIGINAL_FETCH__ = original;
    testWindow.__WAYPOINT_E2E_FETCH_LOG_INSTALLED__ = true;
    window.__WAYPOINT_E2E_FETCH_LOG__ = [];
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : (input as Request).url;
      const response = await original(input, init);
      if (url.includes('/external/')) {
        window.__WAYPOINT_E2E_FETCH_LOG__?.push({
          url,
          status: response.status,
          body: typeof init?.body === 'string' ? init.body : undefined,
          mocked: false,
        });
      }
      return response;
    };
  });
}

async function expectExternalReplayActive(page: import('playwright').Page): Promise<void> {
  const health = await ensureSidecarHttpReady(page);
  expect(health.externalReplay).toBe(true);
}

async function readSidecarHealth(page: import('playwright').Page): Promise<SidecarHealthProbe> {
  return page.evaluate(async () => {
    const apiUrl = await window.electronAPI?.config?.getApiUrl?.();
    if (!apiUrl) {
      return { ok: false, error: 'missing electronAPI.config.getApiUrl()' };
    }

    try {
      const response = await fetch(`${apiUrl.replace(/\/+$/, '')}/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (!response.ok) {
        return { ok: false, apiUrl, status: response.status };
      }
      const body = (await response.json().catch(() => ({}))) as { external_replay?: boolean };
      return {
        ok: true,
        apiUrl,
        status: response.status,
        externalReplay: body.external_replay === true,
      };
    } catch (err) {
      return {
        ok: false,
        apiUrl,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });
}

async function waitForSidecarHealth(
  page: import('playwright').Page,
  timeoutMs: number
): Promise<SidecarHealthProbe> {
  let last: SidecarHealthProbe = { ok: false, error: 'sidecar health was not probed' };

  await expect
    .poll(
      async () => {
        last = await readSidecarHealth(page);
        return last.ok;
      },
      { timeout: timeoutMs, intervals: [200, 500] }
    )
    .toBe(true)
    .catch(() => undefined);

  return last;
}

async function ensureSidecarHttpReady(
  page: import('playwright').Page
): Promise<SidecarHealthProbe> {
  let health = await waitForSidecarHealth(page, 5_000);
  if (!health.ok) {
    await page.evaluate(async () => {
      try {
        await window.electronAPI?.config?.restartSidecar?.();
      } catch {}
    });
    health = await waitForSidecarHealth(page, 35_000);
  }

  expect(
    health.ok,
    `sidecar never became reachable before structure-drawer API use: ${JSON.stringify(health)}`
  ).toBe(true);
  return health;
}

async function commitFirstStructureCandidate(
  page: import('playwright').Page,
  expectedLabel: string
): Promise<void> {
  const drawer = page.locator('[data-testid="structure-drawer-content"]');
  await expect(drawer.locator('[data-testid="structure-hit-results"]')).toBeVisible();
  await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="structure-drawer-expand-to-tab"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveCount(0);

  const row = drawer.locator('[data-testid="structure-candidate-row"]').first();
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('data-state', /preview|idle/);
  await expect(row).toContainText(expectedLabel);
  await row.click();

  await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveText(
    expectedLabel
  );
  await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toBeVisible({
    timeout: 10_000,
  });
}

async function expectAlphaFoldCandidatePosterLoadedAndPainted(
  page: import('playwright').Page,
  expectedLabel: string,
  expectedAccession: string,
  expectedVersion: string
): Promise<void> {
  const drawer = page.locator('[data-testid="structure-drawer-content"]');
  const row = drawer.locator('[data-testid="structure-candidate-row"]').filter({
    hasText: expectedLabel,
  });
  await expect(row).toHaveCount(1, { timeout: 10_000 });

  const poster = row.locator('[data-testid="structure-candidate-poster-thumb"]');
  await expect(poster).toHaveAttribute('data-provider', 'alphafold', { timeout: 10_000 });
  await expect(poster).toHaveAttribute('data-poster-status', 'loaded', { timeout: 10_000 });
  await expect(poster).not.toHaveAttribute('data-poster-error', /.+/);
  await expect(
    poster.locator('[data-testid="structure-candidate-poster-placeholder"]')
  ).toHaveCount(0);

  const image = poster.locator('[data-testid="structure-candidate-poster-image"]');
  await expect(image).toBeVisible({ timeout: 10_000 });
  await expect(image).toHaveAttribute(
    'data-poster-primary-url',
    new RegExp(
      `/external/structure/poster/alphafold/${expectedAccession}/F1/${expectedVersion.toLowerCase()}\\?render=cartoon-plddt-v3`
    )
  );

  const diagnostic = await elementScreenshotPaintDiagnostic(image);
  expect(
    diagnostic.painted,
    `AlphaFold poster image should be painted, got ${JSON.stringify(diagnostic)}`
  ).toBe(true);
  expect(diagnostic.uniqueColors).toBeGreaterThan(10);
  expect(diagnostic.nonWhitePixels).toBeGreaterThan(20);

  const posterCalls = await page.evaluate(() =>
    (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
      entry.url.includes('/external/structure/poster/alphafold/')
    )
  );
  expect(posterCalls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        status: 200,
        mocked: false,
      }),
    ])
  );
}

declare global {
  interface Window {
    electronAPI?: {
      config?: {
        getApiUrl?: () => Promise<string>;
        restartSidecar?: () => Promise<string>;
      };
    };
    __test?: {
      setAnalyticsConsent: (enabled: boolean) => Promise<void>;
      openFile: (path: string) => Promise<string | null>;
      openFileAndGetDocument: (
        path: string
      ) => Promise<{ tabId: string; documentId: string } | null>;
      setSequenceViewMode?: (
        path: string,
        mode: '2d' | '1d' | 'tracks'
      ) => { ok: boolean; reason?: string };
      openStructureDrawer: (req: {
        translation: string;
        moleculeType?: 'protein' | 'rna' | 'dna';
        cdsLabel?: string;
        entityId?: string;
        skipSteps?: string[];
        hints: {
          dbXrefs?: string[];
          proteinId?: string;
          locusTag?: string;
          geneName?: string;
          taxonId?: number;
        };
      }) => Promise<void>;
      setStructureDrawerResolverResultForTest: (result: unknown, delayMs?: number) => void;
      openStructureDrawerForCdsLabel: (
        documentId: string,
        labelToken: string
      ) => Promise<{ ok: boolean; reason?: string; request?: unknown }>;
      openStructureDrawerForAnnotationLabel: (
        documentId: string,
        labelToken: string
      ) => Promise<{ ok: boolean; reason?: string; request?: unknown }>;
      getStructureDrawerState: () => {
        requestId: number;
        status: string;
        request: unknown;
        resolved: unknown;
        cacheHit: boolean;
        currentStep: string | null;
        error: { code: string; message: string } | null;
        committedCandidateId: string | null;
        previewCandidateId: string | null;
        candidatePickerOpen: boolean;
      };
      getStructureInteractionState: (structureId: string) => Promise<{
        hovered: {
          chain: string;
          position: number;
          compId?: string;
          baseChain?: string;
          labelAsymId?: string;
          authAsymId?: string;
          entityId?: string;
          operator?: string;
        } | null;
        selectedCount: number;
        selectionAnchor: {
          chain: string;
          position: number;
          compId?: string;
          baseChain?: string;
          labelAsymId?: string;
          authAsymId?: string;
          entityId?: string;
          operator?: string;
        } | null;
      } | null>;
      getStructureAttrsForTest: (structureId: string) => Promise<Record<string, unknown> | null>;
      updateStructureAttrsForTest: (
        structureId: string,
        attrs: Record<string, unknown>
      ) => Promise<{ ok: boolean; reason?: string }>;
      clearStructureBytesCacheForTest: () => Promise<void>;
      setStructureHovered: (
        structureId: string,
        residue: {
          chain: string;
          position: number;
          compId?: string;
          baseChain?: string;
          labelAsymId?: string;
          authAsymId?: string;
          entityId?: string;
          operator?: string;
        } | null
      ) => Promise<void>;
      selectStructureResidue: (
        structureId: string,
        residue: {
          chain: string;
          position: number;
          compId?: string;
          baseChain?: string;
          labelAsymId?: string;
          authAsymId?: string;
          entityId?: string;
          operator?: string;
        },
        extend?: boolean
      ) => Promise<void>;
      getStructurePluginSummary: (structureKey?: string) => Promise<
        Array<{
          key: string;
          isLoading: boolean;
          error: string | null;
          hasPlugin: boolean;
          isConnected: boolean;
          structureCount: number;
          representationCount: number;
        }>
      >;
      getStructureSpinDiagnostics: (structureKey?: string) => Promise<
        Array<{
          key: string;
          hasPlugin: boolean;
          isConnected: boolean;
          canvasPostprocessing: unknown;
        }>
      >;
      getStructureRepresentationDiagnostics: (
        structureKey?: string
      ) => Promise<StructureRepresentationDiagnostic[]>;
      getStructureRenderTransactionDiagnostics: (
        keyIncludes?: string
      ) => Promise<StructureRenderTransactionDiagnostic[]>;
      workspaceSelection?: Record<
        string,
        {
          selection:
            | { kind: 'none' }
            | { kind: 'cursor'; position: number }
            | { kind: 'range'; start: number; end: number; wraps?: boolean };
        }
      >;
      getCanvasStore: () => {
        panels: Record<
          string,
          {
            id: string;
            tabs: Array<{
              id: string;
              type: string;
              entityId: string;
              viewState?: Record<string, unknown>;
              pendingViewState?: Record<string, unknown>;
            }>;
          }
        >;
      };
    };
    __WAYPOINT_E2E_MOLSTAR_STUB__?: boolean;
    __WAYPOINT_E2E_MOLSTAR_FETCH_BYTES__?: boolean;
    __WAYPOINT_E2E_FETCH_LOG__?: FetchLogEntry[];
  }
}

const thrLTest = test.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({
      name: 'e2e-structure-drawer',
      fixture: 'multiXrefThrL',
      additionalFiles: ['structureSynechococcusA0A0H3JZA8', 'structureInternalStop'],
    });
    await use(ws);
    ws.cleanup();
  },
});
const mg1655Test = test.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({
      name: 'e2e-structure-drawer-rna',
      fixture: 'mg1655Complete',
    });
    await use(ws);
    ws.cleanup();
  },
});
const liveMolstarThrLTest = shouldSkipMolstarLiveWebglOnThisRunner() ? thrLTest.skip : thrLTest;
const liveMolstarMg1655Test = shouldSkipMolstarLiveWebglOnThisRunner()
  ? mg1655Test.skip
  : mg1655Test;

const THRL_REQUEST = {
  translation: 'MKRISTTITTTITITTGNGAG',
  cdsLabel: 'thrL',
  hints: {
    dbXrefs: [
      'UniProtKB/Swiss-Prot:P0AD86',
      'ASAP:ABE-0000006',
      'ECOCYC:EG10998',
      'EcoGene:EG10998',
    ],
    proteinId: 'AAC73112.1',
    locusTag: 'b0001',
    geneName: 'thrL',
  },
};

function uniprotBySequenceMissBody(translation: string): string {
  return JSON.stringify({
    md5: '',
    query_identity: {
      kind: 'protein_sequence',
      normalized_length: translation.length,
      checksum_md5: '',
      checksum_sha256: '',
      canonical_form: 'waypoint-protein-v2',
      canonical_lookup_sequence: translation,
      canonical_form_applied: true,
      ineligible: false,
      evidence: [],
    },
    hits: [],
  });
}

function uniprotBySequenceInternalStopBody(translation: string): string {
  return JSON.stringify({
    md5: '',
    query_identity: {
      kind: 'protein_sequence',
      normalized_length: translation.length,
      checksum_md5: '',
      checksum_sha256: '',
      canonical_form: 'waypoint-protein-v2',
      canonical_lookup_sequence: '',
      canonical_form_applied: true,
      ineligible: true,
      ineligible_reason: 'internal_stop',
      evidence: [{ kind: 'internal_stop', residue: '*' }],
    },
    hits: [],
  });
}

const A0A0H3JZA8_TRANSLATION =
  'MTVALGLELRNSLCELIRDRASNGALILYAGYDPHSDQLTEEIVRFPLAAQPFRPVESGTMAAAPIAPARCSRGGALRYWEIRSSPLHDTHPDQMLLRGSIGDITNPGDADLVLDTVAVLQNQAIAIASFTYSAPL';
const A0A0H3JZA8_EXTERNAL_ID = 'AF:A0A0H3JZA8:F1:V6:MODEL:AF-A0A0H3JZA8-F1-model_v6';
const A0A0H3JZA8_STRUCTURE_KEY = `provider:${A0A0H3JZA8_EXTERNAL_ID}`;
const A0A0H3JZA8_SWAP_EXTERNAL_ID = 'AF:A0A0H3JZA8:F1:V7:MODEL:AF-A0A0H3JZA8-F1-model_v7';
const A0A0H3JZA8_SWAP_STRUCTURE_KEY = `provider:${A0A0H3JZA8_SWAP_EXTERNAL_ID}`;
const A0A0H3JZA8_MMCIF = loadA0A0H3JZA8Mmcif();
const RCSB_1FS0_PDB = readFileSync(
  join(__dirname, '../../test-fixtures/structure-complexes/rcsb/1FS0.pdb'),
  'utf8'
);
const RCSB_3OAA_PDB = readFileSync(
  join(__dirname, '../../test-fixtures/structure-complexes/rcsb/3OAA.pdb'),
  'utf8'
);
const RCSB_6OQR_CIF = readFileSync(
  join(__dirname, '../../test-fixtures/structure-complexes/rcsb/6OQR.cif'),
  'utf8'
);
const RCSB_5GAD_PDB = readFileSync(
  join(__dirname, '../../test-fixtures/structure-complexes/rcsb/5GAD.pdb'),
  'utf8'
);
const RCSB_POSTER_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
  <rect width="96" height="96" fill="#f8fafc"/>
  <path d="M14 68 C24 24, 42 24, 50 54 S76 78, 84 28" fill="none" stroke="#2563eb" stroke-width="9" stroke-linecap="round"/>
  <circle cx="34" cy="34" r="12" fill="#16a34a"/>
  <circle cx="66" cy="58" r="14" fill="#dc2626"/>
  <path d="M21 74 L78 22" stroke="#f59e0b" stroke-width="5" stroke-linecap="round" opacity="0.85"/>
</svg>
`;

function loadA0A0H3JZA8Mmcif(): string {
  const replay = JSON.parse(
    readFileSync('apps/api/tests/fixtures/external/replay/a0a0h3jza8-structure-drawer.json', {
      encoding: 'utf8',
    })
  ) as {
    entries: Array<{
      response?: { body?: unknown };
    }>;
  };
  const body = replay.entries.find((entry) => typeof entry.response?.body === 'string')?.response
    ?.body;
  if (typeof body !== 'string') {
    throw new Error('A0A0H3JZA8 replay fixture is missing the mmCIF response body');
  }
  return body;
}

function atpGComplexCandidateResult() {
  const candidate1fs0 = {
    id: 'rcsb:RCSB:1FS0:ENTRY:AUTH_ASYM:G',
    provider: 'pdb',
    structure: {
      kind: 'pdb',
      pdbId: '1FS0',
      providerIdentityKey: 'RCSB:1FS0:ENTRY:AUTH_ASYM:G',
      authAsymIds: ['G'],
    },
    label: '1FS0',
    group: 'rcsb',
    rank: 0,
    metadata: {
      pdbId: '1FS0',
      title: 'E. coli F1 ATP synthase gamma/epsilon complex',
      method: 'X-RAY DIFFRACTION',
      chainCount: 2,
      chainIds: ['E', 'G'],
      polymerTypes: ['Protein'],
      entityDescriptions: ['ATP synthase epsilon chain', 'ATP synthase gamma chain'],
      organism: 'Escherichia coli',
      sourceUrl: 'https://www.rcsb.org/structure/1FS0',
    },
    provenance: {
      resolverSource: 'protein_sequence',
      identity: 1,
      structureIdentity: {
        kind: 'rcsb',
        providerIdentityKey: 'RCSB:1FS0:ENTRY:AUTH_ASYM:G',
        pdbId: '1FS0',
        authAsymIds: ['G'],
      },
    },
  };

  const candidate3oaa = {
    id: 'rcsb:RCSB:3OAA:ENTRY:AUTH_ASYM:G',
    provider: 'pdb',
    structure: {
      kind: 'pdb',
      pdbId: '3OAA',
      providerIdentityKey: 'RCSB:3OAA:ENTRY:AUTH_ASYM:G',
      authAsymIds: ['G'],
    },
    label: '3OAA',
    group: 'rcsb',
    rank: 1,
    metadata: {
      pdbId: '3OAA',
      title: 'E. coli F1 ATP synthase inhibited by epsilon',
      method: 'X-RAY DIFFRACTION',
      chainCount: 32,
      chainIds: [
        'A',
        'B',
        'C',
        'D',
        'E',
        'F',
        'G',
        'H',
        'I',
        'J',
        'K',
        'L',
        'M',
        'N',
        'O',
        'P',
        'Q',
        'R',
        'S',
        'T',
        'U',
        'V',
        'W',
        'X',
        'Y',
        'Z',
        'a',
        'b',
        'c',
        'd',
        'e',
        'f',
      ],
      polymerTypes: ['Protein'],
      entityDescriptions: [
        'ATP synthase subunit alpha',
        'ATP synthase subunit beta',
        'ATP synthase gamma chain',
        'ATP synthase epsilon chain',
      ],
      organism: 'Escherichia coli',
      sourceUrl: 'https://www.rcsb.org/structure/3OAA',
    },
    provenance: {
      resolverSource: 'protein_sequence',
      identity: 1,
      structureIdentity: {
        kind: 'rcsb',
        providerIdentityKey: 'RCSB:3OAA:ENTRY:AUTH_ASYM:G',
        pdbId: '3OAA',
        authAsymIds: ['G'],
      },
    },
  };

  return {
    source: 'protein_sequence',
    identity: 1,
    structure: candidate1fs0.structure,
    recommendedCandidateId: candidate1fs0.id,
    candidates: [candidate1fs0, candidate3oaa],
  };
}

function atpGFullComplexCandidateResult() {
  const base = atpGComplexCandidateResult();
  const candidate1fs0 = { ...base.candidates[0], id: `${base.candidates[0].id}:all`, rank: 0 };
  const candidate3oaa = { ...base.candidates[1], id: `${base.candidates[1].id}:all`, rank: 2 };
  const candidate6oqr = {
    id: 'rcsb:RCSB:6OQR:ENTRY:AUTH_ASYM:G:all',
    provider: 'pdb' as const,
    structure: {
      kind: 'pdb' as const,
      pdbId: '6OQR',
      providerIdentityKey: 'RCSB:6OQR:ENTRY:AUTH_ASYM:G',
      authAsymIds: ['G'],
      uniprotFallback: { accession: 'P0ABA6' },
    },
    label: '6OQR',
    group: 'rcsb' as const,
    rank: 1,
    metadata: {
      pdbId: '6OQR',
      title: 'E. coli ATP Synthase ADP State 1a',
      method: 'ELECTRON MICROSCOPY',
      resolution: 3.1,
      chainCount: 26,
      chainIds: [
        'G',
        'W',
        'A',
        'B',
        'C',
        'X',
        'Y',
        'H',
        'D',
        'E',
        'F',
        'I',
        'J',
        'L',
        'M',
        'N',
        'O',
        'P',
        'Q',
        'R',
        'S',
        'a',
      ],
      polymerTypes: ['Protein'],
      entityDescriptions: [
        'ATP synthase subunit gamma',
        'ATP synthase subunit delta',
        'ATP synthase subunit alpha',
        'ATP synthase subunit beta',
        'ATP synthase subunit c',
        'ATP synthase subunit a',
      ],
      organism: 'Escherichia coli',
      sourceUrl: 'https://www.rcsb.org/structure/6OQR',
    },
    provenance: {
      resolverSource: 'protein_sequence' as const,
      identity: 1,
      structureIdentity: {
        kind: 'rcsb' as const,
        providerIdentityKey: 'RCSB:6OQR:ENTRY:AUTH_ASYM:G',
        pdbId: '6OQR',
        authAsymIds: ['G'],
      },
    },
  };

  const candidates = [candidate1fs0, candidate6oqr, candidate3oaa];

  return {
    ...base,
    recommendedCandidateId: candidate1fs0.id,
    candidates,
  };
}

function metadataPoorAtpGCandidateResult() {
  const candidate3oaa = {
    id: 'rcsb:RCSB:3OAA:ENTRY:AUTH_ASYM:G:metadata-poor',
    provider: 'pdb' as const,
    structure: {
      kind: 'pdb' as const,
      pdbId: '3OAA',
      providerIdentityKey: 'RCSB:3OAA:ENTRY:AUTH_ASYM:G',
      authAsymIds: ['G'],
    },
    label: '3OAA',
    group: 'rcsb',
    rank: 0,
    metadata: {
      pdbId: '3OAA',
      method: 'EM',
      resolution: 3.1,
      chainIds: ['G'],
    },
    provenance: {
      resolverSource: 'protein_sequence' as const,
      identity: 1,
      structureIdentity: {
        kind: 'rcsb' as const,
        providerIdentityKey: 'RCSB:3OAA:ENTRY:AUTH_ASYM:G',
        pdbId: '3OAA',
        authAsymIds: ['G'],
      },
    },
  };

  return {
    source: 'protein_sequence' as const,
    identity: 1,
    structure: candidate3oaa.structure,
    recommendedCandidateId: candidate3oaa.id,
    candidates: [candidate3oaa],
  };
}

function ffhProteinRnaCandidateResult() {
  const candidate5gad = {
    id: 'rcsb:RCSB:5GAD:ENTRY:ENTITY:35',
    provider: 'pdb' as const,
    structure: {
      kind: 'pdb' as const,
      pdbId: '5GAD',
      providerIdentityKey: 'RCSB:5GAD:ENTRY:ENTITY:35',
      pdbEntityId: '35',
    },
    label: '5GAD Ffh RNP',
    group: 'rcsb' as const,
    rank: 0,
    metadata: {
      pdbId: '5GAD',
      title: 'RNC-SRP-SR complex early state',
      method: 'EM',
      resolution: 3.2,
      chainCount: 37,
      chainIds: ['1', '2', 'A', 'B', 'i', 'l'],
      polymerTypes: ['Protein', 'RNA'],
      entityDescriptions: [
        'signal recognition particle protein Ffh',
        '4.5S RNA',
        '50S ribosomal subunit',
      ],
      organism: 'Escherichia coli',
      sourceUrl: 'https://www.rcsb.org/structure/5GAD',
    },
    provenance: {
      resolverSource: 'protein_sequence' as const,
      identity: 1,
      structureIdentity: {
        kind: 'rcsb' as const,
        providerIdentityKey: 'RCSB:5GAD:ENTRY:ENTITY:35',
        pdbId: '5GAD',
        pdbEntityId: '35',
      },
    },
  };

  return {
    source: 'protein_sequence' as const,
    identity: 1,
    structure: candidate5gad.structure,
    recommendedCandidateId: candidate5gad.id,
    candidates: [candidate5gad],
    confidenceNote: 'Exact protein sequence match in a protein-RNA complex',
  };
}

async function mockAtpGStructureByteFetches(page: import('playwright').Page): Promise<void> {
  await page.evaluate(
    ({ pdb1fs0, pdb3oaa, cif6oqr, posterSvg }) => {
      const original = window.fetch.bind(window);
      window.__WAYPOINT_E2E_FETCH_LOG__ = [];
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : (input as Request).url;
        if (url.includes('/external/structure/poster/pdb/')) {
          window.__WAYPOINT_E2E_FETCH_LOG__?.push({
            url,
            status: 200,
            poster: true,
            mocked: true,
          });
          return new Response(posterSvg, {
            status: 200,
            headers: { 'Content-Type': 'image/svg+xml' },
          });
        }
        if (!url.includes('/external/structure/bytes')) {
          return original(input, init);
        }
        const body = typeof init?.body === 'string' ? init.body : '{}';
        const parsed = JSON.parse(body) as { pdb_id?: string; external_id?: string };
        const externalId = parsed.external_id ?? '';
        if (/:ENTITY:|:LABEL_ASYM:|:AUTH_ASYM:/i.test(externalId)) {
          throw new Error(
            `ATPG complex bytes must be fetched as a full entry, received scoped request: ${body}`
          );
        }
        window.__WAYPOINT_E2E_FETCH_LOG__?.push({
          url,
          status: 200,
          body,
          externalId,
          pdbId: parsed.pdb_id,
          mocked: true,
        });
        const identity = `${parsed.pdb_id ?? ''} ${parsed.external_id ?? ''}`.toUpperCase();
        const fixture = identity.includes('6OQR')
          ? { body: cif6oqr, contentType: 'chemical/x-cif', format: 'mmcif' }
          : identity.includes('3OAA')
            ? { body: pdb3oaa, contentType: 'chemical/x-pdb', format: 'pdb' }
            : { body: pdb1fs0, contentType: 'chemical/x-pdb', format: 'pdb' };
        return new Response(fixture.body, {
          status: 200,
          headers: {
            'Content-Type': fixture.contentType,
            'X-Structure-Format': fixture.format,
            'X-External-Id': externalId || `RCSB:${parsed.pdb_id}:ENTRY`,
          },
        });
      };
    },
    {
      pdb1fs0: RCSB_1FS0_PDB,
      pdb3oaa: RCSB_3OAA_PDB,
      cif6oqr: RCSB_6OQR_CIF,
      posterSvg: RCSB_POSTER_SVG,
    }
  );
}

async function mockMetadataPoorAtpGStructureByteFetches(
  page: import('playwright').Page
): Promise<void> {
  await page.evaluate(
    ({ pdb3oaa, posterSvg }) => {
      const original = window.fetch.bind(window);
      window.__WAYPOINT_E2E_FETCH_LOG__ = [];
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : (input as Request).url;
        if (url.includes('/external/structure/poster/pdb/')) {
          window.__WAYPOINT_E2E_FETCH_LOG__?.push({
            url,
            status: 200,
            poster: true,
            mocked: true,
          });
          return new Response(posterSvg, {
            status: 200,
            headers: { 'Content-Type': 'image/svg+xml' },
          });
        }
        if (!url.includes('/external/structure/bytes')) {
          return original(input, init);
        }
        const body = typeof init?.body === 'string' ? init.body : '{}';
        const parsed = JSON.parse(body) as { pdb_id?: string; external_id?: string };
        const externalId = parsed.external_id ?? '';
        if (/:ENTITY:|:LABEL_ASYM:|:AUTH_ASYM:/i.test(externalId)) {
          throw new Error(
            `Metadata-poor ATPG complex bytes must be fetched as a full entry, received scoped request: ${body}`
          );
        }
        window.__WAYPOINT_E2E_FETCH_LOG__?.push({
          url,
          status: 200,
          body,
          externalId,
          pdbId: parsed.pdb_id,
          mocked: true,
        });
        const identity = `${parsed.pdb_id ?? ''} ${externalId}`.toUpperCase();
        if (!identity.includes('3OAA')) {
          throw new Error(`Unexpected structure bytes request in metadata-poor ATPG test: ${body}`);
        }
        return new Response(pdb3oaa, {
          status: 200,
          headers: {
            'Content-Type': 'chemical/x-pdb',
            'X-Structure-Format': 'pdb',
            'X-External-Id': externalId || `RCSB:${parsed.pdb_id}:ENTRY`,
          },
        });
      };
    },
    { pdb3oaa: RCSB_3OAA_PDB, posterSvg: RCSB_POSTER_SVG }
  );
}

async function drawerRepresentationDiagnostic(
  page: import('playwright').Page,
  keyIncludes?: string
): Promise<StructureRepresentationDiagnostic | null> {
  const diagnostics = await page.evaluate(() =>
    window.__test!.getStructureRepresentationDiagnostics()
  );
  const drawerDiagnostics = diagnostics.filter(
    (item) =>
      item.key.includes('::instance:drawer:') && (!keyIncludes || item.key.includes(keyIncludes))
  );
  return (
    drawerDiagnostics.find((item) => item.isConnected) ??
    drawerDiagnostics.find((item) => item.hasPlugin) ??
    null
  );
}

async function drawerVisibleSurfaceRepresentationRefs(
  page: import('playwright').Page,
  keyIncludes?: string
): Promise<string[]> {
  const diagnostic = await drawerRepresentationDiagnostic(page, keyIncludes);
  return (
    diagnostic?.components
      .flatMap((component) =>
        component.representations
          .filter(isVisibleSurfaceRepresentationForDrawer)
          .map(
            (representation) =>
              `${component.label ?? 'unknown'}:${representation.ref ?? 'missing-ref'}:${representation.typeName ?? 'missing-type'}:${representation.alpha ?? 'solid'}:${representation.colorThemeName ?? 'missing-color'}`
          )
      )
      .sort() ?? []
  );
}

async function surfaceOverlayLogLength(page: import('playwright').Page): Promise<number> {
  return page.evaluate(() => {
    const log =
      (window as Window & { __WAYPOINT_MOLSTAR_SURFACE_OVERLAY_LOG__?: unknown[] })
        .__WAYPOINT_MOLSTAR_SURFACE_OVERLAY_LOG__ ?? [];
    return log.length;
  });
}

async function drawerRenderTransactionSummary(
  page: import('playwright').Page,
  keyIncludes?: string
): Promise<DrawerRenderTransactionSummary | null> {
  return page.evaluate(async (keyFilter) => {
    const diagnostics = await window.__test!.getStructureRenderTransactionDiagnostics(keyFilter);
    const drawerDiagnostics = diagnostics.filter(
      (item) =>
        item.key.includes('::instance:drawer:') &&
        (!keyFilter || item.key.includes(keyFilter) || item.structureKey.includes(keyFilter))
    );
    const diagnostic =
      drawerDiagnostics.find((item) => item.viewerReady && item.isConnected) ??
      drawerDiagnostics.find((item) => item.isConnected) ??
      drawerDiagnostics[0] ??
      null;
    if (!diagnostic) return null;

    const planElement = document.querySelector(
      '[data-testid="structure-drawer-content"] [data-testid="structure-3d-panel"] [data-structure-render-plan-hash]'
    ) as HTMLElement | null;
    const polymerRoles = new Set(['query', 'focus', 'context']);
    const visiblePolymerRepresentations = diagnostic.transaction.molstar.representations.filter(
      (representation) => representation.visible && polymerRoles.has(representation.role)
    );
    const sourceDefaultRepresentations = diagnostic.transaction.molstar.representations.filter(
      (representation) => representation.colorMode === 'source-default'
    );

    return {
      key: diagnostic.key,
      structureKey: diagnostic.structureKey,
      viewerReady: diagnostic.viewerReady,
      isConnected: diagnostic.isConnected,
      planHash: diagnostic.transaction.planHash,
      domPlanHash: planElement?.dataset.structureRenderPlanHash ?? null,
      activeRecipeId: diagnostic.transaction.activeRecipeId,
      renderIntent: diagnostic.transaction.renderIntent,
      chainCatalogStatus: diagnostic.transaction.chainCatalogStatus,
      tableSourcePaletteId: diagnostic.transaction.table.sourcePaletteId,
      molstarSourcePaletteId: diagnostic.transaction.molstar.sourcePaletteId,
      previewAllowsSurface: diagnostic.transaction.invariants.previewAllowsSurface,
      surfaceLayerKeys: diagnostic.transaction.invariants.surfaceLayerKeys,
      visiblePolymerRepresentationCount: visiblePolymerRepresentations.length,
      sourceDefaultRepresentationCount: sourceDefaultRepresentations.length,
      representationSignature: diagnostic.transaction.molstar.representations
        .map(
          (representation) =>
            `${representation.layerId}:${representation.role}:${representation.kind}:${representation.visible}:${representation.colorMode}:${representation.resolvedMolstarColor ?? 'none'}`
        )
        .sort()
        .join('|'),
      detailRows: diagnostic.transaction.table.rows.map((row) => ({
        chainInstanceId: row.chainInstanceId,
        displayChainId: row.displayChainId,
        detailVisible: row.detailVisible,
        displayMolstarColor: row.displayMolstarColor ?? null,
      })),
    };
  }, keyIncludes);
}

async function drawerPostprocessing(
  page: import('playwright').Page,
  keyIncludes?: string
): Promise<{
  outline: string | null;
  occlusion: string | null;
}> {
  const diagnostics = await page.evaluate(() => window.__test!.getStructureSpinDiagnostics());
  const drawerDiagnostics = diagnostics.filter(
    (item: { key: string }) =>
      item.key.includes('::instance:drawer:') && (!keyIncludes || item.key.includes(keyIncludes))
  );
  const diagnostic =
    drawerDiagnostics.find(
      (item: { key: string; isConnected: boolean }) =>
        item.key.includes('::instance:drawer:') && item.isConnected
    ) ??
    drawerDiagnostics.find((item: { key: string; hasPlugin: boolean }) => item.hasPlugin) ??
    null;
  const postprocessing = diagnostic?.canvasPostprocessing as
    | { outline?: { name?: string }; occlusion?: { name?: string } }
    | undefined;
  return {
    outline: postprocessing?.outline?.name ?? null,
    occlusion: postprocessing?.occlusion?.name ?? null,
  };
}

function primaryRepresentation(
  diagnostic: StructureRepresentationDiagnostic | null,
  componentLabel: string
): StructureRepresentationDiagnostic['components'][number]['representations'][number] | null {
  const component = diagnostic?.components.find((item) => item.label === componentLabel);
  return component?.representations[0] ?? null;
}

function contextRepresentations(
  diagnostic: StructureRepresentationDiagnostic | null
): StructureRepresentationDiagnostic['components'][number]['representations'] {
  return (
    diagnostic?.components
      .filter(
        (component) =>
          component.label === 'Structure Detail Context' ||
          component.label === 'Structure Context' ||
          component.label?.startsWith('Detail Context Chain: ')
      )
      .flatMap((component) => component.representations) ?? []
  );
}

function isGrayContextRepresentation(
  representation:
    | StructureRepresentationDiagnostic['components'][number]['representations'][number]
    | null
): boolean {
  if (!representation) return false;
  const params =
    representation.colorThemeName === 'illustrative'
      ? (
          representation.colorThemeParams.style as
            | { name?: unknown; params?: Record<string, unknown> }
            | undefined
        )?.name === 'chain-id'
        ? (
            representation.colorThemeParams.style as {
              params?: Record<string, unknown>;
            }
          ).params
        : undefined
      : representation.colorThemeParams;
  const colors = (params?.palette as { params?: { list?: { colors?: unknown[] } } } | undefined)
    ?.params?.list?.colors;
  return (
    (representation.colorThemeName === 'chain-id' ||
      representation.colorThemeName === 'illustrative') &&
    Array.isArray(colors) &&
    colors.length === 1 &&
    colors[0] === STRUCTURE_CONTEXT_MOLSTAR_COLOR
  );
}

function defaultComplexCartoonRenderViolations(
  diagnostic: StructureRepresentationDiagnostic | null,
  postprocessing: { outline: string | null; occlusion: string | null }
): string[] {
  const violations: string[] = [];
  if (!diagnostic?.hasPlugin || diagnostic.representationCount === 0) return violations;

  const contexts = contextRepresentations(diagnostic);
  if (contexts.length === 0) {
    violations.push(
      `missing default complex context; labels: ${diagnostic.components
        .map((component) => component.label ?? 'unknown')
        .sort()
        .join(', ')}`
    );
  }
  const nonCartoonContexts = contexts.filter((context) => context.typeName !== 'cartoon');
  if (nonCartoonContexts.length > 0) {
    violations.push(
      `default context representations were not cartoon: ${nonCartoonContexts
        .map((context) => context.typeName ?? 'missing')
        .join(', ')}`
    );
  }
  const nonGrayContexts = contexts.filter((context) => !isGrayContextRepresentation(context));
  if (nonGrayContexts.length > 0) {
    violations.push(
      `default context representation was not the single gray chain palette: ${JSON.stringify(
        nonGrayContexts
      )}`
    );
  }

  const visibleSurfaces = diagnostic.components.flatMap((component) =>
    component.representations
      .filter(
        (representation) =>
          representation.typeName === 'molecular-surface' &&
          (representation.alpha === null || representation.alpha > 0)
      )
      .map((representation) => `${component.label ?? 'unknown'}:${representation.alpha ?? 'solid'}`)
  );
  if (visibleSurfaces.length > 0) {
    violations.push(`default complex visible surfaces: ${visibleSurfaces.join(', ')}`);
  }
  if (postprocessing.outline === 'on') violations.push('default complex outline was on');
  return violations;
}

function cofactorRenderViolations(diagnostic: StructureRepresentationDiagnostic | null): string[] {
  const violations: string[] = [];
  if (!diagnostic?.hasPlugin || diagnostic.representationCount === 0) return violations;

  const ligand = primaryRepresentation(diagnostic, 'Ligand');
  if (!ligand) {
    violations.push(
      `missing ligand/cofactor component; labels: ${diagnostic.components
        .map((component) => component.label ?? 'unknown')
        .sort()
        .join(', ')}`
    );
  } else {
    if (ligand.typeName !== 'ball-and-stick') {
      violations.push(`ligand/cofactor representation was ${ligand.typeName ?? 'missing'}`);
    }
    if (ligand.colorThemeName !== 'element-symbol') {
      violations.push(`ligand/cofactor color was ${ligand.colorThemeName ?? 'missing'}`);
    }
    if (ligand.alpha !== null && ligand.alpha <= 0) {
      violations.push(`ligand/cofactor alpha was hidden: ${ligand.alpha}`);
    }
  }

  const ion = primaryRepresentation(diagnostic, 'Ion');
  if (!ion) {
    violations.push(
      `missing ion component; labels: ${diagnostic.components
        .map((component) => component.label ?? 'unknown')
        .sort()
        .join(', ')}`
    );
  } else {
    if (ion.typeName !== 'spacefill') {
      violations.push(`ion representation was ${ion.typeName ?? 'missing'}`);
    }
    if (ion.colorThemeName !== 'element-symbol') {
      violations.push(`ion color was ${ion.colorThemeName ?? 'missing'}`);
    }
    if (ion.alpha !== null && ion.alpha <= 0) {
      violations.push(`ion alpha was hidden: ${ion.alpha}`);
    }
  }

  const water = primaryRepresentation(diagnostic, 'Water');
  if (water && (water.alpha === null || water.alpha > 0)) {
    violations.push(`water was visible while showWater=false: ${water.alpha ?? 'solid'}`);
  }

  return violations;
}

function detailComponentLabels(diagnostic: StructureRepresentationDiagnostic | null): string[] {
  return (
    diagnostic?.components
      .filter((component) =>
        component.representations.some(
          (representation) => representation.alpha === null || representation.alpha > 0
        )
      )
      .map((component) => component.label)
      .filter(
        (label): label is string =>
          typeof label === 'string' &&
          (label.startsWith('Detail Chain:') || label.startsWith('Detail Member:'))
      ) ?? []
  );
}

function detailComponentColors(
  diagnostic: StructureRepresentationDiagnostic | null
): Record<string, unknown> {
  const colors: Record<string, unknown> = {};
  for (const component of diagnostic?.components ?? []) {
    if (!component.label?.startsWith('Detail Chain: ')) continue;
    const representation = component.representations[0];
    colors[component.label] = {
      colorThemeName: representation?.colorThemeName ?? null,
      value: representation?.colorThemeParams?.value ?? null,
      alpha: representation?.alpha ?? null,
    };
  }
  return colors;
}

function componentPrimaryVisibility(
  diagnostic: StructureRepresentationDiagnostic | null,
  label: string,
  displayChainId?: string
): {
  exists: boolean;
  nonEmpty: boolean;
  elementCount: number | null;
  chainMatchesDisplayId: boolean | null;
  chains: MolstarChainDiagnostic[];
  visible: boolean;
  grayContext: boolean;
  typeName: string | null;
  colorThemeName: string | null;
  value: unknown;
  alpha: number | null;
} {
  const component = diagnostic?.components.find((candidate) => candidate.label === label);
  const representation = component?.representations[0];
  const chainMatchesDisplayId =
    displayChainId === undefined
      ? null
      : (component?.chains ?? []).some(
          (chain) => chain.authAsymId === displayChainId || chain.labelAsymId === displayChainId
        );
  return {
    exists: !!component,
    nonEmpty: (component?.elementCount ?? 0) > 0,
    elementCount: component?.elementCount ?? null,
    chainMatchesDisplayId,
    chains: component?.chains ?? [],
    visible: !!representation && representation.alpha !== 0 && !!representation.typeName,
    grayContext: isGrayContextRepresentation(representation ?? null),
    typeName: representation?.typeName ?? null,
    colorThemeName: representation?.colorThemeName ?? null,
    value: representation?.colorThemeParams?.value ?? null,
    alpha: representation?.alpha ?? null,
  };
}

async function expectDrawerLiveChainRowsMatchTransaction(
  page: import('playwright').Page,
  keyIncludes: string,
  label: string
): Promise<void> {
  try {
    await expect
      .poll(async () => (await readDrawerLiveChainRowsSnapshot(page, keyIncludes)).failures, {
        timeout: 20_000,
      })
      .toEqual([]);
  } catch (error) {
    const snapshot = await readDrawerLiveChainRowsSnapshot(page, keyIncludes);
    console.log(
      JSON.stringify(
        {
          label,
          snapshot,
        },
        null,
        2
      )
    );
    throw error;
  }
}

async function expectDrawerLoadedWithoutErrorOrPicker(
  page: import('playwright').Page,
  label: string
): Promise<void> {
  const drawer = page.locator('[data-testid="structure-drawer-content"]');
  try {
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const state = window.__test!.getStructureDrawerState();
            return {
              status: state.status,
              candidatePickerOpen: state.candidatePickerOpen,
              committedCandidateId: state.committedCandidateId,
              previewCandidateId: state.previewCandidateId,
              error: state.error,
              visibleErrorCount: document.querySelectorAll('[data-testid="structure-error-state"]')
                .length,
              candidatePickerCount: document.querySelectorAll(
                '[data-testid="structure-candidate-picker"]'
              ).length,
              candidateRowCount: document.querySelectorAll(
                '[data-testid="structure-candidate-row"]'
              ).length,
              rawDiagnosticVisible:
                /molstar-returned-null|StructureRenderPlanViolationError|detailComponentCreationLog|surfaceOverlayLog/.test(
                  document.body.innerText
                ),
            };
          }),
        { timeout: 20_000 }
      )
      .toMatchObject({
        status: 'ready',
        candidatePickerOpen: false,
        previewCandidateId: null,
        error: null,
        visibleErrorCount: 0,
        candidatePickerCount: 0,
        candidateRowCount: 0,
        rawDiagnosticVisible: false,
      });
    await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toHaveAttribute(
      'data-render-state',
      'loaded',
      { timeout: 20_000 }
    );
    await expectMolstarCanvasPainted(page);
  } catch (error) {
    const diagnostic = await page.evaluate(
      async (debugLabel) => ({
        label: debugLabel,
        drawerState: window.__test!.getStructureDrawerState(),
        visibleText: document.body.innerText.slice(0, 4000),
        handoff: await (async () => {
          const drawerElement = document.querySelector('[data-testid="structure-drawer-content"]');
          return {
            candidateRows: drawerElement?.querySelectorAll(
              '[data-testid="structure-candidate-row"]'
            ).length,
            errorText:
              drawerElement?.querySelector('[data-testid="structure-error-state"]')?.textContent ??
              null,
          };
        })(),
      }),
      label
    );
    console.log(JSON.stringify(diagnostic, null, 2));
    throw error;
  }
}

async function readDrawerLiveChainRowsSnapshot(
  page: import('playwright').Page,
  keyIncludes: string
): Promise<DrawerLiveChainRowsSnapshot> {
  const rows = await drawerChainRowStates(page);
  const summary = await drawerRenderTransactionSummary(page, keyIncludes);
  const diagnostic = await drawerRepresentationDiagnostic(page, keyIncludes);
  const nativeColors = diagnostic
    ? await page.evaluate(async (key) => {
        const viewer = document.querySelector(
          '[data-testid="structure-drawer-content"] [data-structure-key][data-viewer-cache-key]'
        );
        const structureKey = viewer?.getAttribute('data-structure-key');
        const cacheKey = viewer?.getAttribute('data-viewer-cache-key') ?? undefined;
        if (!structureKey || cacheKey !== key)
          throw new Error('Native color probe has no exact current drawer viewer');
        return (
          window.__test as unknown as {
            getActiveStructureColorSamplesForTest(
              key: string,
              includeAtoms?: boolean,
              cacheKey?: string
            ): Promise<
              Array<{
                authAsymId: string;
                labelAsymId: string;
                chainInstanceId: string | null;
                unitId: number;
                modelNumber: number;
                colors: number[];
              }>
            >;
          }
        ).getActiveStructureColorSamplesForTest(structureKey, false, cacheKey);
      }, diagnostic.key)
    : [];
  const transactionRowsByChainInstanceId = new Map(
    (summary?.detailRows ?? []).map((row) => [row.chainInstanceId, row] as const)
  );
  const failures: string[] = [];

  if (rows.length === 0) failures.push('drawer chain table has no rows');
  if (!summary) {
    failures.push('missing render transaction diagnostic');
  } else {
    if (!summary.viewerReady) failures.push('render transaction viewerReady=false');
    if (!summary.isConnected) failures.push('render transaction isConnected=false');
    if (summary.renderIntent !== 'loaded') {
      failures.push(`render transaction intent ${summary.renderIntent} != loaded`);
    }
    if (summary.chainCatalogStatus !== 'resolved') {
      failures.push(`render transaction chain catalog is ${summary.chainCatalogStatus}`);
    }
    if (summary.domPlanHash !== summary.planHash) {
      failures.push(`DOM plan hash ${summary.domPlanHash ?? 'missing'} != ${summary.planHash}`);
    }
    if (summary.tableSourcePaletteId !== summary.molstarSourcePaletteId) {
      failures.push(
        `table palette ${summary.tableSourcePaletteId} != molstar palette ${summary.molstarSourcePaletteId}`
      );
    }
  }

  const rowSnapshots = rows.map((row) => {
    const chainInstanceId = row.chainInstanceId;
    const displayChainId = row.displayChainId;
    const transactionRow = chainInstanceId
      ? transactionRowsByChainInstanceId.get(chainInstanceId)
      : undefined;
    const detailVisible = row.detailState === 'detail';
    const expectedTableColor = row.chainColor ? hexColorToMolstarValue(row.chainColor) : null;
    const component = diagnostic?.components.find(
      (candidate) => candidate.label === `Detail Chain: ${chainInstanceId}`
    );
    const primary = primaryRepresentationInComponent(component ?? null);
    const liveDetailVisible = isVisibleRepresentationForDrawer(primary);
    const liveDetailColor = resolvedDrawerMolstarColor(primary);
    const liveDetailChainMatchesDisplayId = componentContainsDisplayChainId(
      component ?? null,
      displayChainId
    );
    const contextComponent = visibleNonSurfaceContextComponentForRow(
      diagnostic,
      chainInstanceId,
      displayChainId
    );
    const contextRepresentation = visibleNonSurfaceRepresentationInComponent(contextComponent);
    const contextGray = isGrayContextRepresentation(contextRepresentation);
    const contextContainsDisplayChainId = componentContainsDisplayChainId(
      contextComponent,
      displayChainId
    );
    const surfaceContextComponent = visibleSurfaceContextComponentForRow(
      diagnostic,
      displayChainId
    );
    const surfaceContextRepresentation =
      visibleSurfaceRepresentationInComponent(surfaceContextComponent);
    const surfaceContextGray = isGrayContextRepresentation(surfaceContextRepresentation);
    const surfaceContextContainsDisplayChainId = componentContainsDisplayChainId(
      surfaceContextComponent,
      displayChainId
    );
    const selectedContextLeak = visibleNonSurfaceContextComponentContainingRow(
      diagnostic,
      chainInstanceId,
      displayChainId
    );

    if (!displayChainId) failures.push(`${chainInstanceId ?? 'unknown'} row missing display id`);
    if (!chainInstanceId) failures.push(`${displayChainId ?? 'unknown'} row missing chain id`);
    if (!transactionRow && chainInstanceId) {
      failures.push(`${chainInstanceId} missing transaction row`);
    }
    if (transactionRow && transactionRow.detailVisible !== detailVisible) {
      failures.push(
        `${chainInstanceId} table detail=${detailVisible} but transaction detail=${transactionRow.detailVisible}`
      );
    }
    const matchingSamples = nativeColors.filter(
      (sample) => sample.chainInstanceId === chainInstanceId
    );
    const physicalUnits = new Set(
      matchingSamples.map((sample) => `${sample.modelNumber}:${sample.unitId}`)
    );
    if (physicalUnits.size !== 1)
      failures.push(
        `${chainInstanceId} native color identity is missing or ambiguous (${physicalUnits.size} units)`
      );
    const sampledColors = new Set(matchingSamples.flatMap((sample) => sample.colors));
    if (row.colorationKind === 'uniform' && expectedTableColor === null)
      failures.push(`${chainInstanceId} uniform native title has no numeric color`);
    if (
      row.colorationKind &&
      row.colorationKind !== 'uniform' &&
      row.chainColor !== NEUTRAL_CHAIN_COLOR
    )
      failures.push(`${chainInstanceId} ${row.colorationKind} native title is not neutral`);
    if (expectedTableColor !== null && !sampledColors.has(expectedTableColor)) {
      failures.push(
        `${chainInstanceId} table color ${expectedTableColor} absent from live native color samples; kind=${row.colorationKind}; samples=${[...sampledColors].join(',')}`
      );
    }

    if (detailVisible) {
      if (expectedTableColor === null)
        failures.push(`${chainInstanceId} selected row missing color`);
      if (expectedTableColor === STRUCTURE_CONTEXT_MOLSTAR_COLOR) {
        failures.push(`${chainInstanceId} selected row is gray`);
      }
      if (!component) failures.push(`${chainInstanceId} selected row missing live component`);
      if (!component || component.elementCount <= 0) {
        failures.push(`${chainInstanceId} selected live component has no atoms`);
      }
      if (liveDetailChainMatchesDisplayId === false) {
        failures.push(
          `${chainInstanceId} selected live component does not contain display chain ${displayChainId}`
        );
      }
      if (!liveDetailVisible) failures.push(`${chainInstanceId} selected live component hidden`);
      if (primary?.colorThemeName !== 'uniform') {
        failures.push(
          `${chainInstanceId} selected live theme ${primary?.colorThemeName ?? 'missing'} != uniform`
        );
      }
      if (expectedTableColor !== null && liveDetailColor !== expectedTableColor) {
        failures.push(
          `${chainInstanceId} selected live color ${liveDetailColor ?? 'missing'} != ${expectedTableColor}`
        );
      }
      if (selectedContextLeak) {
        failures.push(
          `${chainInstanceId} selected chain ${displayChainId} is still in visible gray context component ${selectedContextLeak.label ?? 'unknown'}`
        );
      }
    } else {
      if (liveDetailVisible) failures.push(`${chainInstanceId} context live detail visible`);
      if (!contextComponent && !surfaceContextComponent) {
        failures.push(`${chainInstanceId} missing gray context or surface component`);
      }
      if (contextComponent && contextComponent.elementCount <= 0) {
        failures.push(`${chainInstanceId} gray context component has no atoms`);
      }
      if (surfaceContextComponent && surfaceContextComponent.elementCount <= 0) {
        failures.push(`${chainInstanceId} gray surface context component has no atoms`);
      }
      if (!contextComponent && surfaceContextComponent && !surfaceContextGray) {
        failures.push(`${chainInstanceId} surface context representation is not gray`);
      } else if (contextComponent && !contextGray) {
        failures.push(`${chainInstanceId} context representation is not gray`);
      }
      const containingContext =
        contextContainsDisplayChainId === true || surfaceContextContainsDisplayChainId === true;
      if (!containingContext) {
        failures.push(
          `${chainInstanceId} gray context/surface does not contain display chain ${displayChainId}`
        );
      }
    }

    return {
      displayChainId,
      chainInstanceId,
      detailVisible,
      tableColor: row.chainColor,
      expectedTableColor,
      transactionDetailVisible: transactionRow?.detailVisible ?? null,
      transactionDisplayColor: transactionRow?.displayMolstarColor ?? null,
      liveDetailExists: !!component,
      liveDetailNonEmpty: (component?.elementCount ?? 0) > 0,
      liveDetailChainMatchesDisplayId,
      liveDetailVisible,
      liveDetailTypeName: primary?.typeName ?? null,
      liveDetailColorThemeName: primary?.colorThemeName ?? null,
      liveDetailColor,
      contextPresent: !!contextComponent || !!surfaceContextComponent,
      contextNonEmpty:
        (contextComponent?.elementCount ?? surfaceContextComponent?.elementCount ?? 0) > 0,
      contextGray: contextGray || surfaceContextGray,
      contextContainsDisplayChainId:
        contextContainsDisplayChainId === true || surfaceContextContainsDisplayChainId === true,
    };
  });

  return {
    key: summary?.key ?? null,
    activeRecipeId: summary?.activeRecipeId ?? null,
    renderIntent: summary?.renderIntent ?? null,
    chainCatalogStatus: summary?.chainCatalogStatus ?? null,
    planHash: summary?.planHash ?? null,
    failures,
    rows: rowSnapshots,
  };
}

async function drawerChainRowStates(
  page: import('playwright').Page
): Promise<DrawerChainRowState[]> {
  return page.locator('[data-testid^="chain-track-"]').evaluateAll((nodes) =>
    nodes.map((node) => {
      const element = node as HTMLElement;
      return {
        displayChainId: element.dataset.testid?.replace(/^chain-track-/, '') ?? null,
        chainInstanceId: element.dataset.chainInstanceId ?? null,
        detailState: element.dataset.detailState ?? null,
        chainColor: element.dataset.chainColor ?? null,
        colorationKind: element.dataset.colorationKind ?? null,
      };
    })
  );
}

function visibleNonSurfaceContextComponentForRow(
  diagnostic: StructureRepresentationDiagnostic | null,
  chainInstanceId: string | null,
  displayChainId: string | null
): StructureRepresentationDiagnostic['components'][number] | null {
  if (!diagnostic) return null;
  if (chainInstanceId) {
    const perChain = diagnostic.components.find(
      (component) =>
        component.label === `Detail Context Chain: ${chainInstanceId}` &&
        !!visibleNonSurfaceRepresentationInComponent(component)
    );
    if (perChain) return perChain;
  }
  return visibleBroadNonSurfaceContextComponent(diagnostic, displayChainId);
}

function visibleNonSurfaceContextComponentContainingRow(
  diagnostic: StructureRepresentationDiagnostic | null,
  chainInstanceId: string | null,
  displayChainId: string | null
): StructureRepresentationDiagnostic['components'][number] | null {
  if (!diagnostic) return null;
  return (
    diagnostic.components.find((component) => {
      if (
        component.label !== 'Structure Detail Context' &&
        component.label !== 'Structure Context' &&
        component.label !== `Detail Context Chain: ${chainInstanceId ?? ''}`
      ) {
        return false;
      }
      if (!visibleNonSurfaceRepresentationInComponent(component)) {
        return false;
      }
      return componentContainsDisplayChainId(component, displayChainId) === true;
    }) ?? null
  );
}

function visibleBroadNonSurfaceContextComponent(
  diagnostic: StructureRepresentationDiagnostic,
  displayChainId: string | null
): StructureRepresentationDiagnostic['components'][number] | null {
  return (
    diagnostic.components.find((component) => {
      if (
        component.label !== 'Structure Detail Context' &&
        component.label !== 'Structure Context'
      ) {
        return false;
      }
      if (!visibleNonSurfaceRepresentationInComponent(component)) {
        return false;
      }
      if (displayChainId && componentContainsDisplayChainId(component, displayChainId) === false) {
        return false;
      }
      return true;
    }) ?? null
  );
}

function visibleSurfaceContextComponentForRow(
  diagnostic: StructureRepresentationDiagnostic | null,
  displayChainId: string | null
): StructureRepresentationDiagnostic['components'][number] | null {
  if (!diagnostic) return null;
  return (
    diagnostic.components.find((component) => {
      if (
        component.label !== 'Structure Detail Context' &&
        component.label !== 'Structure Context'
      ) {
        return false;
      }
      if (!visibleSurfaceRepresentationInComponent(component)) return false;
      if (displayChainId && componentContainsDisplayChainId(component, displayChainId) === false) {
        return false;
      }
      return true;
    }) ?? null
  );
}

function primaryRepresentationInComponent(
  component: StructureRepresentationDiagnostic['components'][number] | null
): StructureRepresentationDiagnostic['components'][number]['representations'][number] | null {
  return component?.representations[0] ?? null;
}

function visibleNonSurfaceRepresentationInComponent(
  component: StructureRepresentationDiagnostic['components'][number] | null
): StructureRepresentationDiagnostic['components'][number]['representations'][number] | null {
  return (
    component?.representations.find(
      (representation) =>
        isVisibleRepresentationForDrawer(representation) &&
        !isSurfaceRepresentationForDrawer(representation)
    ) ?? null
  );
}

function visibleSurfaceRepresentationInComponent(
  component: StructureRepresentationDiagnostic['components'][number] | null
): StructureRepresentationDiagnostic['components'][number]['representations'][number] | null {
  return component?.representations.find(isVisibleSurfaceRepresentationForDrawer) ?? null;
}

function componentContainsDisplayChainId(
  component: StructureRepresentationDiagnostic['components'][number] | null,
  displayChainId: string | null
): boolean | null {
  if (!displayChainId) return null;
  return (
    component?.chains.some(
      (chain) => chain.authAsymId === displayChainId || chain.labelAsymId === displayChainId
    ) ?? false
  );
}

function isVisibleRepresentationForDrawer(
  representation:
    | StructureRepresentationDiagnostic['components'][number]['representations'][number]
    | null
): boolean {
  return !!representation && representation.alpha !== 0 && !!representation.typeName;
}

function isVisibleSurfaceRepresentationForDrawer(
  representation: StructureRepresentationDiagnostic['components'][number]['representations'][number]
): boolean {
  return (
    isVisibleRepresentationForDrawer(representation) &&
    isSurfaceRepresentationForDrawer(representation)
  );
}

function isSurfaceRepresentationForDrawer(
  representation: StructureRepresentationDiagnostic['components'][number]['representations'][number]
): boolean {
  return (
    representation.tags.includes('surface-overlay') ||
    representation.typeName === 'molecular-surface' ||
    representation.typeName === 'gaussian-surface' ||
    representation.typeName === 'gaussian-surface-mesh' ||
    representation.typeName?.includes('surface') === true
  );
}

function resolvedDrawerMolstarColor(
  representation:
    | StructureRepresentationDiagnostic['components'][number]['representations'][number]
    | null
): number | null {
  if (!representation) return null;
  const params = representation.colorThemeParams;
  const value = params.value;
  if (representation.colorThemeName === 'uniform' && typeof value === 'number') return value;
  if (representation.colorThemeName === 'chain-id') return singleDrawerPaletteColor(params);
  if (representation.colorThemeName === 'illustrative') {
    const style = params.style as { name?: unknown; params?: Record<string, unknown> } | undefined;
    if (style?.name === 'uniform') {
      const styleValue = style.params?.value;
      return typeof styleValue === 'number' ? styleValue : null;
    }
    if (style?.name === 'chain-id') return singleDrawerPaletteColor(style.params);
  }
  return null;
}

function singleDrawerPaletteColor(params: Record<string, unknown> | undefined): number | null {
  const colors = (params?.palette as { params?: { list?: { colors?: unknown[] } } } | undefined)
    ?.params?.list?.colors;
  if (Array.isArray(colors) && colors.length === 1 && typeof colors[0] === 'number') {
    return colors[0];
  }
  return null;
}

function hexColorToMolstarValue(hex: string): number | null {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return null;
  return Number.parseInt(hex.replace(/^#/, ''), 16);
}

async function selectRecipe(page: import('playwright').Page, recipeId: string): Promise<void> {
  const settings = page.getByRole('dialog', { name: 'Advanced structure settings', exact: true });
  const wasOpen = await settings.isVisible();
  if (!wasOpen) {
    await page
      .getByTestId('structure-drawer-content')
      .getByTestId('structure-advanced-settings-toggle')
      .click();
  }
  await settings.getByTestId('structure-view-recipe-trigger').click();
  const recipeOption = page.getByTestId(`structure-view-recipe-option-${recipeId}`);
  await recipeOption.click();
  if (!wasOpen) await settings.getByRole('button', { name: 'Close advanced settings' }).click();
}

function hasPreviewContext(diagnostic: StructureRepresentationDiagnostic | null): boolean {
  return (
    !!primaryRepresentation(diagnostic, 'Structure Detail Context') ||
    !!primaryRepresentation(diagnostic, 'Structure Context')
  );
}

function previewContextState(diagnostic: StructureRepresentationDiagnostic | null): string {
  if (hasPreviewContext(diagnostic)) return 'ready';
  return JSON.stringify({
    key: diagnostic?.key ?? null,
    hasPlugin: diagnostic?.hasPlugin ?? false,
    isLoading: diagnostic?.isLoading ?? null,
    error: diagnostic?.error ?? null,
    labels: diagnostic?.components.map((component) => component.label).sort() ?? [],
    representationCount: diagnostic?.representationCount ?? 0,
  });
}

async function sampleLoadedSelectionHandoffForBlankFrames(
  page: import('playwright').Page,
  durationMs: number,
  options: { requireStableLoadedViewer?: boolean } = {}
): Promise<string[]> {
  const violations: string[] = [];
  const violationKeys = new Set<string>();
  const requireStableLoadedViewer = options.requireStableLoadedViewer === true;
  const baseline = requireStableLoadedViewer
    ? ((await drawerViewerHandoffDiagnostic(page)) as {
        panelRenderState?: string | null;
        wrapperKey?: string | null;
        canvasCount?: number;
        drawerState?: unknown;
        errorStateCount?: number;
        candidatePickerCount?: number;
      })
    : null;
  const deadline = Date.now() + durationMs;
  let unpaintedSince: number | null = null;

  const recordViolation = (message: string) => {
    if (violationKeys.has(message)) return;
    violationKeys.add(message);
    violations.push(message);
  };

  while (Date.now() < deadline) {
    const frame = await drawerCanvasFrameDiagnostic(page);
    const handoff = requireStableLoadedViewer
      ? ((await drawerViewerHandoffDiagnostic(page)) as {
          panelRenderState?: string | null;
          wrapperKey?: string | null;
          handoffPosterCount?: number;
          canvasCount?: number;
          drawerState?: unknown;
          errorStateCount?: number;
          candidatePickerCount?: number;
          cacheDiagnostics?: Array<{
            key: string;
            isLoading: boolean;
            error: unknown;
          }>;
        })
      : null;
    const now = Date.now();
    if (handoff) {
      const drawerState = handoff.drawerState as
        | {
            status?: string | null;
            candidatePickerOpen?: boolean | null;
            error?: unknown;
          }
        | undefined;
      if (drawerState?.status !== 'ready') {
        recordViolation(
          `selection handoff drawer status changed from ready to ${drawerState?.status ?? 'missing'}`
        );
      }
      if (drawerState?.candidatePickerOpen) {
        recordViolation(
          `selection handoff reopened candidate picker: ${JSON.stringify(drawerState)}`
        );
      }
      if (drawerState?.error) {
        recordViolation(`selection handoff entered drawer error: ${JSON.stringify(drawerState)}`);
      }
      if (handoff.errorStateCount && handoff.errorStateCount > 0) {
        recordViolation(
          `selection handoff rendered structure error UI: ${JSON.stringify(handoff)}`
        );
      }
      if (handoff.candidatePickerCount && handoff.candidatePickerCount > 0) {
        recordViolation(`selection handoff rendered candidate picker: ${JSON.stringify(handoff)}`);
      }
      if (handoff.panelRenderState !== 'loaded') {
        recordViolation(
          `selection handoff render-state changed from loaded to ${handoff.panelRenderState ?? 'missing'}`
        );
      }
      if (handoff.handoffPosterCount && handoff.handoffPosterCount > 0) {
        recordViolation(
          `selection handoff showed loading/poster shield: ${JSON.stringify(handoff)}`
        );
      }
      if (
        baseline?.wrapperKey &&
        handoff.wrapperKey &&
        baseline.wrapperKey !== handoff.wrapperKey
      ) {
        recordViolation(
          `selection handoff changed viewer cache key from ${baseline.wrapperKey} to ${handoff.wrapperKey}`
        );
      }
      if (
        typeof baseline?.canvasCount === 'number' &&
        typeof handoff.canvasCount === 'number' &&
        baseline.canvasCount !== handoff.canvasCount
      ) {
        recordViolation(
          `selection handoff changed canvas count from ${baseline.canvasCount} to ${handoff.canvasCount}`
        );
      }
      for (const diagnostic of handoff.cacheDiagnostics ?? []) {
        if (diagnostic.key !== baseline?.wrapperKey) continue;
        if (!diagnostic.isLoading && !diagnostic.error) continue;
        recordViolation(
          `selection handoff cache entered loading/error state: ${JSON.stringify(diagnostic)}`
        );
      }
    }
    if (!frame.painted) {
      unpaintedSince ??= now;
      if (now - unpaintedSince >= 150) {
        const frameHandoff = handoff ?? (await drawerViewerHandoffDiagnostic(page));
        recordViolation(
          `selection handoff viewer was not painted for ${now - unpaintedSince}ms: ${JSON.stringify(
            frame
          )}; handoff=${JSON.stringify(frameHandoff)}`
        );
      }
    } else {
      unpaintedSince = null;
    }
    await page.waitForTimeout(50);
  }

  return violations;
}

async function drawerViewerHandoffDiagnostic(page: import('playwright').Page): Promise<unknown> {
  return page.evaluate(async () => {
    const drawer = document.querySelector('[data-testid="structure-drawer-content"]');
    const panel = drawer?.querySelector('[data-testid="structure-3d-panel"]') as HTMLElement | null;
    const wrapper = panel?.querySelector('[data-viewer-cache-key]') as HTMLElement | null;
    const canvases = Array.from(panel?.querySelectorAll('canvas') ?? []).map((canvas, index) => {
      const rect = canvas.getBoundingClientRect();
      const style = window.getComputedStyle(canvas);
      return {
        index,
        visibility: style.visibility,
        display: style.display,
        opacity: style.opacity,
        width: rect.width,
        height: rect.height,
        stage: (canvas.parentElement as HTMLElement | null)?.dataset.viewerTransitionStage ?? null,
        parentKey:
          (canvas.closest('[data-viewer-cache-key]') as HTMLElement | null)?.dataset
            .viewerCacheKey ?? null,
      };
    });
    const diagnostics = ((await window.__test?.getStructureRepresentationDiagnostics?.()) ??
      []) as StructureRepresentationDiagnostic[];
    const poster = drawer?.querySelector(
      '[data-testid="molstar-viewer-handoff-poster"], [data-testid="structure-viewer-loading-shield"]'
    ) as HTMLElement | null;
    const posterRect = poster?.getBoundingClientRect();
    const posterStyle = poster ? window.getComputedStyle(poster) : null;
    const topElementAtPosterCenter =
      posterRect && poster
        ? (document.elementFromPoint(
            posterRect.left + posterRect.width / 2,
            posterRect.top + posterRect.height / 2
          ) as HTMLElement | null)
        : null;
    return {
      panelRenderState: panel?.getAttribute('data-render-state') ?? null,
      drawerState: window.__test?.getStructureDrawerState?.() ?? null,
      errorStateCount:
        drawer?.querySelectorAll('[data-testid="structure-error-state"]').length ?? 0,
      candidatePickerCount:
        drawer?.querySelectorAll('[data-testid="structure-candidate-picker"]').length ?? 0,
      wrapperKey: wrapper?.dataset.viewerCacheKey ?? null,
      handoffPosterCount:
        drawer?.querySelectorAll(
          '[data-testid="molstar-viewer-handoff-poster"], [data-testid="structure-viewer-loading-shield"]'
        ).length ?? 0,
      handoffPoster: poster
        ? {
            width: posterRect?.width ?? null,
            height: posterRect?.height ?? null,
            display: posterStyle?.display ?? null,
            visibility: posterStyle?.visibility ?? null,
            opacity: posterStyle?.opacity ?? null,
            position: posterStyle?.position ?? null,
            zIndex: posterStyle?.zIndex ?? null,
            backgroundColor: posterStyle?.backgroundColor ?? null,
            text: poster.textContent ?? null,
            topElementTag: topElementAtPosterCenter?.tagName ?? null,
            topElementTestId: topElementAtPosterCenter?.dataset?.testid ?? null,
          }
        : null,
      canvasCount: canvases.length,
      canvases,
      cacheDiagnostics: diagnostics
        .filter((diagnostic) => diagnostic.key.includes('::instance:drawer:'))
        .map((diagnostic) => ({
          key: diagnostic.key,
          hasPlugin: diagnostic.hasPlugin,
          isLoading: diagnostic.isLoading,
          error: diagnostic.error,
          representationCount: diagnostic.representationCount,
          labels: diagnostic.components.map((component) => component.label).sort(),
        })),
    };
  });
}

async function drawerCanvasFrameDiagnostic(
  page: import('playwright').Page
): Promise<DrawerCanvasFrameDiagnostic> {
  const webglDiagnostic = await page.evaluate(() => {
    const panel = document
      .querySelector('[data-testid="structure-drawer-content"]')
      ?.querySelector('[data-testid="structure-3d-panel"]') as HTMLElement | null;
    if (!panel) {
      return {
        hasPanel: false,
        renderState: null,
        hasCanvas: false,
        visible: false,
        painted: false,
        reason: 'missing_panel',
        width: null,
        height: null,
        cssWidth: null,
        cssHeight: null,
        uniqueColors: null,
        nonWhitePixels: null,
      };
    }

    const renderState = panel.getAttribute('data-render-state');
    const canvases = Array.from(panel.querySelectorAll('canvas')) as HTMLCanvasElement[];
    if (canvases.length === 0) {
      return {
        hasPanel: true,
        renderState,
        hasCanvas: false,
        visible: false,
        painted: false,
        reason: 'missing_canvas',
        width: null,
        height: null,
        cssWidth: null,
        cssHeight: null,
        uniqueColors: null,
        nonWhitePixels: null,
        canvasIndex: null,
      };
    }

    const inspectCanvas = (canvas: HTMLCanvasElement, canvasIndex: number) => {
      const rect = canvas.getBoundingClientRect();
      const style = window.getComputedStyle(canvas);
      const visible =
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== 'hidden' &&
        style.display !== 'none' &&
        Number(style.opacity || '1') > 0;
      if (!visible || rect.width < 40 || rect.height < 40) {
        return {
          hasPanel: true,
          renderState,
          hasCanvas: true,
          visible,
          painted: false,
          reason: visible ? 'too_small' : 'hidden',
          width: canvas.width,
          height: canvas.height,
          cssWidth: rect.width,
          cssHeight: rect.height,
          uniqueColors: null,
          nonWhitePixels: null,
          canvasIndex,
        };
      }
      const gl = (canvas.getContext('webgl2') ||
        canvas.getContext('webgl') ||
        canvas.getContext('experimental-webgl')) as
        | WebGLRenderingContext
        | WebGL2RenderingContext
        | null;
      if (!gl) {
        return {
          hasPanel: true,
          renderState,
          hasCanvas: true,
          visible,
          painted: false,
          reason: 'missing_webgl_context',
          width: null,
          height: null,
          cssWidth: rect.width,
          cssHeight: rect.height,
          uniqueColors: null,
          nonWhitePixels: null,
          canvasIndex,
        };
      }

      const width = gl.drawingBufferWidth;
      const height = gl.drawingBufferHeight;
      const contextAttributes = gl.getContextAttributes();
      if (width < 40 || height < 40) {
        return {
          hasPanel: true,
          renderState,
          hasCanvas: true,
          visible,
          painted: false,
          reason: visible ? 'too_small' : 'hidden',
          width,
          height,
          cssWidth: rect.width,
          cssHeight: rect.height,
          uniqueColors: null,
          nonWhitePixels: null,
          canvasIndex,
          contextAttributes,
        };
      }
      if (!contextAttributes?.preserveDrawingBuffer) {
        return {
          hasPanel: true,
          renderState,
          hasCanvas: true,
          visible,
          painted: false,
          reason: 'unpreserved_webgl_buffer',
          width,
          height,
          cssWidth: rect.width,
          cssHeight: rect.height,
          uniqueColors: null,
          nonWhitePixels: null,
          canvasIndex,
          contextAttributes,
        };
      }

      const pixels = new Uint8Array(4);
      const unique = new Set<string>();
      let nonWhitePixels = 0;
      for (let yi = 1; yi <= 15; yi += 1) {
        for (let xi = 1; xi <= 15; xi += 1) {
          const x = Math.max(0, Math.min(width - 1, Math.floor((width * xi) / 16)));
          const y = Math.max(0, Math.min(height - 1, Math.floor((height * yi) / 16)));
          gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          unique.add(`${pixels[0]},${pixels[1]},${pixels[2]},${pixels[3]}`);
          if (pixels[3] > 0 && (pixels[0] < 245 || pixels[1] < 245 || pixels[2] < 245)) {
            nonWhitePixels += 1;
          }
        }
      }

      return {
        hasPanel: true,
        renderState,
        hasCanvas: true,
        visible,
        painted: nonWhitePixels >= 3 && unique.size >= 2,
        reason: nonWhitePixels >= 3 && unique.size >= 2 ? 'painted' : 'blank',
        width,
        height,
        cssWidth: rect.width,
        cssHeight: rect.height,
        uniqueColors: unique.size,
        nonWhitePixels,
        canvasIndex,
        contextAttributes,
      };
    };

    const diagnostics = canvases.map(inspectCanvas);
    return (
      diagnostics.find((diagnostic) => diagnostic.visible && diagnostic.painted) ??
      diagnostics.find((diagnostic) => diagnostic.visible) ??
      diagnostics[0]
    );
  });

  if (webglDiagnostic.painted) {
    return webglDiagnostic;
  }

  const visiblePosterDiagnostic = await drawerHandoffPosterVisibleDiagnostic(page);
  if (visiblePosterDiagnostic.visibleAndTopmost) {
    return {
      ...webglDiagnostic,
      painted: true,
      reason: 'handoff-poster-visible',
      uniqueColors: 2,
      nonWhitePixels: 4,
    };
  }

  if (!webglDiagnostic.hasCanvas || !webglDiagnostic.visible) {
    return webglDiagnostic;
  }

  const visibleCanvases = await page.evaluate(() =>
    Array.from(
      document
        .querySelector('[data-testid="structure-drawer-content"]')
        ?.querySelector('[data-testid="structure-3d-panel"]')
        ?.querySelectorAll('canvas') ?? []
    ).flatMap((canvas, index) => {
      const rect = canvas.getBoundingClientRect();
      const style = window.getComputedStyle(canvas);
      const visible =
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== 'hidden' &&
        style.display !== 'none' &&
        Number(style.opacity || '1') > 0;
      return visible
        ? [
            {
              canvasIndex: index,
              frame: {
                clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
                viewport: { width: innerWidth, height: innerHeight },
              },
            },
          ]
        : [];
    })
  );

  for (const { canvasIndex, frame } of visibleCanvases) {
    const screenshotDiagnostic = await drawerCanvasScreenshotDiagnostic(page, canvasIndex, frame);
    if (screenshotDiagnostic.painted) {
      return {
        ...webglDiagnostic,
        painted: true,
        reason: 'screenshot-painted',
        uniqueColors: screenshotDiagnostic.uniqueColors,
        nonWhitePixels: screenshotDiagnostic.nonWhitePixels,
        canvasIndex,
      };
    }
  }

  const posterDiagnostic = await drawerHandoffPosterScreenshotDiagnostic(page);
  if (posterDiagnostic.painted) {
    return {
      ...webglDiagnostic,
      painted: true,
      reason: 'handoff-poster-painted',
      uniqueColors: posterDiagnostic.uniqueColors,
      nonWhitePixels: posterDiagnostic.nonWhitePixels,
    };
  }

  const screenshotDiagnostic = await drawerCanvasScreenshotDiagnostic(
    page,
    webglDiagnostic.canvasIndex ?? 0,
    visibleCanvases.find((canvas) => canvas.canvasIndex === webglDiagnostic.canvasIndex)?.frame
  );
  return {
    ...webglDiagnostic,
    ...screenshotDiagnostic,
    reason:
      screenshotDiagnostic.capture === 'failed'
        ? 'capture-failed'
        : screenshotDiagnostic.painted
          ? 'screenshot-painted'
          : 'blank',
  };
}

async function drawerHandoffPosterVisibleDiagnostic(
  page: import('playwright').Page
): Promise<{ visibleAndTopmost: boolean }> {
  return page.evaluate(() => {
    const poster = document.querySelector(
      '[data-testid="structure-drawer-content"] [data-testid="molstar-viewer-handoff-poster"], [data-testid="structure-drawer-content"] [data-testid="structure-viewer-loading-shield"]'
    ) as HTMLElement | null;
    if (!poster) return { visibleAndTopmost: false };
    const rect = poster.getBoundingClientRect();
    const style = window.getComputedStyle(poster);
    if (
      rect.width < 40 ||
      rect.height < 40 ||
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      Number(style.opacity || '1') <= 0
    ) {
      return { visibleAndTopmost: false };
    }
    const points = [
      [rect.left + rect.width / 2, rect.top + rect.height / 2],
      [rect.right - 20, rect.bottom - 20],
    ] as const;
    const topmost =
      style.pointerEvents === 'none' ||
      points.some(([x, y]) => {
        const element = document.elementFromPoint(x, y);
        return (
          element === poster ||
          !!element?.closest?.(
            '[data-testid="molstar-viewer-handoff-poster"], [data-testid="structure-viewer-loading-shield"]'
          )
        );
      });
    const hasNonWhiteBackdrop =
      style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== 'transparent';
    return { visibleAndTopmost: topmost && hasNonWhiteBackdrop };
  });
}

async function sequenceTabDeepLinkState(page: import('playwright').Page, entityId: string) {
  return page.evaluate((path) => {
    const store = window.__test!.getCanvasStore();
    for (const panel of Object.values(store.panels)) {
      const tab = panel.tabs.find(
        (candidate: { type: string; entityId: string }) =>
          candidate.type === 'sequence' && candidate.entityId === path
      );
      if (tab) {
        const viewState = tab.viewState as
          | {
              scrollPosition?: unknown;
              highlightRange?: unknown;
              sequenceNavigationRequestId?: unknown;
            }
          | undefined;
        const pendingViewState = tab.pendingViewState as
          | {
              scrollPosition?: unknown;
              highlightRange?: unknown;
              sequenceNavigationRequestId?: unknown;
            }
          | undefined;
        return {
          panelId: panel.id,
          tabId: tab.id,
          scrollPosition: viewState?.scrollPosition ?? null,
          highlightRange: viewState?.highlightRange ?? null,
          navigationRequestId: viewState?.sequenceNavigationRequestId ?? null,
          pendingScrollPosition: pendingViewState?.scrollPosition ?? null,
          pendingHighlightRange: pendingViewState?.highlightRange ?? null,
          pendingNavigationRequestId: pendingViewState?.sequenceNavigationRequestId ?? null,
        };
      }
    }
    return null;
  }, entityId);
}

async function sequenceWorkspaceSelection(page: import('playwright').Page, entityId: string) {
  return page.evaluate(
    (path) => window.__test!.workspaceSelection?.[path]?.selection ?? null,
    entityId
  );
}

async function drawerCanvasScreenshotDiagnostic(
  page: import('playwright').Page,
  canvasIndex: number,
  sampledFrame?: {
    clip: { x: number; y: number; width: number; height: number };
    viewport: { width: number; height: number };
  }
) {
  const canvas = page
    .locator('[data-testid="structure-drawer-content"] [data-testid="structure-3d-panel"] canvas')
    .nth(canvasIndex);
  if (!sampledFrame) return elementScreenshotPaintDiagnostic(canvas);
  const session = await page.context().newCDPSession(page);
  try {
    return await presentedElementScreenshotPaintDiagnostic(session, sampledFrame);
  } finally {
    await session.detach();
  }
}

async function drawerHandoffPosterScreenshotDiagnostic(page: import('playwright').Page): Promise<{
  painted: boolean;
  uniqueColors: number;
  nonWhitePixels: number;
}> {
  const poster = page
    .locator(
      '[data-testid="structure-drawer-content"] [data-testid="molstar-viewer-handoff-poster"], [data-testid="structure-drawer-content"] [data-testid="structure-viewer-loading-shield"]'
    )
    .last();
  if ((await poster.count()) === 0) return { painted: false, uniqueColors: 0, nonWhitePixels: 0 };
  const visible = await poster.isVisible().catch(() => false);
  if (!visible) return { painted: false, uniqueColors: 0, nonWhitePixels: 0 };
  return elementScreenshotPaintDiagnostic(poster);
}

thrLTest.describe('Structure drawer — L3', () => {
  thrLTest.beforeEach(async ({ page }) => {
    await page.waitForFunction(() => Boolean(window.__test), { timeout: 15000 });
    await ensureSidecarHttpReady(page);
  });

  thrLTest(
    'RCSB poster fetch uses the renderer-safe PDB route and returns real image bytes',
    async ({ page }) => {
      const result = await page.evaluate(async () => {
        const baseUrl = await window.electronAPI?.config?.getApiUrl?.();
        const url = `${baseUrl}/external/structure/poster/pdb/1fs0/assembly-1`;
        const response = await fetch(url);
        const bytes = new Uint8Array(await response.arrayBuffer());
        return {
          url,
          status: response.status,
          ok: response.ok,
          responseType: response.type,
          contentType: response.headers.get('content-type'),
          byteLength: bytes.byteLength,
          firstBytes: Array.from(bytes.slice(0, 12)),
        };
      });

      expect(result.url).toContain('/external/structure/poster/pdb/');
      expect(result.url).not.toContain('/external/structure/poster/rcsb/');
      expect(result.status, `RCSB poster fetch returned ${JSON.stringify(result)}`).toBe(200);
      expect(result.ok).toBe(true);
      expect(result.contentType).toMatch(/^image\//);
      expect(result.byteLength).toBeGreaterThan(100);
      expect(result.firstBytes.slice(0, 3)).toEqual([0xff, 0xd8, 0xff]);
    }
  );

  liveMolstarThrLTest(
    'metadata-poor scoped PDB candidate loads full complex bytes after explicit selection',
    async ({ page, workspace }) => {
      test.setTimeout(120_000);
      const expectNoRendererFailures = captureRendererFailures(page);

      await page.evaluate(async () => {
        window.__test?.closeAllTabs?.();
        window.__clearStructureCache?.();
        await window.__test?.clearStructureBytesCacheForTest?.();
      });
      await mockMetadataPoorAtpGStructureByteFetches(page);

      const opened = await page.evaluate(
        (path) => window.__test!.openFileAndGetDocument(path),
        workspace.gbFile
      );
      expect(opened).not.toBeNull();

      const result = metadataPoorAtpGCandidateResult();
      await page.evaluate((resolverResult) => {
        window.__test!.setStructureDrawerResolverResultForTest(resolverResult);
      }, result);
      await page.evaluate((req) => window.__test!.openStructureDrawer(req), {
        translation: 'M'.repeat(287),
        cdsLabel: 'atpG',
        entityId: opened!.documentId,
        hints: { geneName: 'atpG', locusTag: 'b3733', taxonId: 511145 },
      });

      const drawer = page.locator('[data-testid="structure-drawer-content"]');
      await expect(drawer).toBeVisible({ timeout: 10_000 });
      const row = drawer.locator('[data-testid="structure-candidate-row"]').filter({
        hasText: '3OAA',
      });
      await expect(row).toHaveCount(1, { timeout: 10_000 });

      const previewStructureId = 'structure:rcsb:RCSB:3OAA:ENTRY:AUTH_ASYM:G:metadata-poor';
      await row.hover();
      const metadataPoorPoster = row.locator('[data-testid="structure-candidate-poster-thumb"]');
      await expect(metadataPoorPoster).toHaveAttribute(
        'data-candidate-id',
        'rcsb:RCSB:3OAA:ENTRY:AUTH_ASYM:G:metadata-poor',
        { timeout: 10_000 }
      );
      await expect(metadataPoorPoster).toHaveAttribute('data-poster-status', 'loaded', {
        timeout: 10_000,
      });
      const metadataPoorPosterImage = row.locator(
        '[data-testid="structure-candidate-poster-image"]'
      );
      await expect(metadataPoorPosterImage).toBeVisible({ timeout: 10_000 });
      await expect(metadataPoorPosterImage).toHaveAttribute(
        'data-poster-primary-url',
        new RegExp(
          `(?:localhost|127\\.0\\.0\\.1):${ELECTRON_E2E_API_PORT}/external/structure/poster/pdb/3oaa/assembly-1`
        )
      );
      const metadataPoorPosterPaint =
        await elementScreenshotPaintDiagnostic(metadataPoorPosterImage);
      expect(
        metadataPoorPosterPaint.painted,
        `RCSB poster image should be painted, got ${JSON.stringify(metadataPoorPosterPaint)}`
      ).toBe(true);
      expect(metadataPoorPosterPaint.uniqueColors).toBeGreaterThan(3);
      expect(metadataPoorPosterPaint.nonWhitePixels).toBeGreaterThan(20);
      await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toHaveCount(0);
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
                  entry.url.includes('/external/structure/bytes')
                ).length
            ),
          { timeout: 5_000 }
        )
        .toBe(0);

      await row.click();
      await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveText(
        '3OAA',
        { timeout: 10_000 }
      );
      await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toHaveAttribute(
        'data-render-state',
        'loaded',
        { timeout: 60_000 }
      );
      await expectMolstarCanvasPainted(page);

      await expect
        .poll(
          async () =>
            page.evaluate(async (structureId) => {
              const attrs = (await window.__test!.getStructureAttrsForTest(
                structureId
              )) as Structure3dTestAttrs | null;
              return {
                sceneKind: attrs?.scene?.sceneKind ?? null,
                activeRecipeId: attrs?.view?.activeRecipeId ?? null,
                renderIntent: attrs?.view?.renderIntent ?? null,
                memberCount: attrs?.scene?.members?.length ?? 0,
              };
            }, previewStructureId),
          { timeout: 30_000 }
        )
        .toMatchObject({
          sceneKind: 'complex',
          activeRecipeId: 'query-in-complex',
          renderIntent: 'loaded',
        });

      await expect
        .poll(async () => (await drawerRepresentationDiagnostic(page, '3OAA'))?.key ?? '', {
          timeout: 30_000,
        })
        .not.toContain(':preview');
      await expect
        .poll(
          async () =>
            defaultComplexCartoonRenderViolations(
              await drawerRepresentationDiagnostic(page, '3OAA'),
              await drawerPostprocessing(page, '3OAA')
            ),
          { timeout: 20_000 }
        )
        .toEqual([]);
      const structureByteCalls = await page.evaluate(() =>
        (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
          entry.url.includes('/external/structure/bytes')
        )
      );
      expect(structureByteCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            externalId: 'RCSB:3OAA:ENTRY',
            pdbId: '3OAA',
          }),
        ])
      );
      expect(structureByteCalls.map((entry) => entry.externalId ?? '').join('\n')).not.toMatch(
        /:ENTITY:|:LABEL_ASYM:|:AUTH_ASYM:/
      );
      expectNoRendererFailures();
    }
  );

  liveMolstarThrLTest(
    'partial 1FS0 coordinates render the full atpG polymer and Shift-select only modeled residues',
    async ({ page }) => {
      test.setTimeout(120_000);
      const expectNoRendererFailures = captureRendererFailures(page);
      const atpWorkspace = createTestWorkspace({
        name: 'e2e-structure-partial-atpg-coverage',
        fixture: 'mg1655AtpG',
      });
      try {
        await page.evaluate(async () => {
          window.__test?.closeAllTabs?.();
          window.__clearStructureCache?.();
          await window.__test?.clearStructureBytesCacheForTest?.();
        });
        await mockAtpGStructureByteFetches(page);
        const opened = await page.evaluate(
          (path) => window.__test!.openFileAndGetDocument(path),
          atpWorkspace.gbFile
        );
        expect(opened).not.toBeNull();
        await page.evaluate(
          (resolverResult) =>
            window.__test!.setStructureDrawerResolverResultForTest(resolverResult),
          atpGComplexCandidateResult()
        );

        await expect
          .poll(
            () =>
              page.evaluate(
                ({ documentId, label }) =>
                  window.__test!.openStructureDrawerForCdsLabel(documentId, label),
                { documentId: opened!.documentId, label: 'atpG' }
              ),
            {
              timeout: 20_000,
              message: 'the opened sequence tab never registered its structure-label handler',
            }
          )
          .toMatchObject({ ok: true });
        await page.locator('[data-testid="structure-candidate-row"]').first().click();
        await expect
          .poll(async () => page.evaluate(() => window.__test!.getStructureDrawerState().status), {
            timeout: 30_000,
            intervals: [100, 250, 500],
          })
          .toBe('ready');

        const drawer = page.locator('[data-testid="structure-drawer-content"]');
        await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toHaveAttribute(
          'data-render-state',
          'loaded',
          { timeout: 30_000 }
        );
        const queryTrack = drawer.locator('[data-testid="chain-track-G"]');
        await expect(queryTrack).toHaveCount(1);

        await expect(queryTrack.locator('[data-testid="chain-sequence"] > *')).toHaveCount(287);
        await expect(queryTrack.locator('[data-coordinate-status="missing"]')).toHaveCount(68);
        await expect(queryTrack.locator('[data-coordinate-status="modeled"]')).toHaveCount(219);
        await expect(queryTrack.getByText('219 / 287 modeled')).toBeVisible();
        const missingPolymerIndices = await queryTrack
          .locator('[data-coordinate-status="missing"]')
          .evaluateAll((elements) =>
            elements.map((element) => Number(element.getAttribute('data-polymer-index')))
          );
        expect(missingPolymerIndices).toEqual([
          ...Array.from({ length: 18 }, (_, index) => index),
          58,
          59,
          60,
          61,
          192,
          193,
          194,
          195,
          196,
          197,
          198,
          ...Array.from({ length: 39 }, (_, index) => 248 + index),
        ]);

        const firstMissing = queryTrack.locator('[data-coordinate-status="missing"]').first();
        const lastMissing = queryTrack.locator('[data-coordinate-status="missing"]').last();
        await expect(firstMissing).toHaveAttribute('data-polymer-index', '0');
        await expect(firstMissing).not.toHaveAttribute('data-position');
        await expect(firstMissing).not.toHaveAttribute('data-label-seq-id');
        await expect(lastMissing).toHaveAttribute('data-polymer-index', '286');

        const modeled = queryTrack.locator('[data-coordinate-status="modeled"]');
        await expect(modeled.first()).toHaveAttribute('data-polymer-index', '18');
        await expect(modeled.last()).toHaveAttribute('data-polymer-index', '247');
        await modeled.first().click();
        await modeled.last().click({ modifiers: ['Shift'] });
        await expect(
          queryTrack.locator('[data-coordinate-status="modeled"][data-state="selected"]')
        ).toHaveCount(219);
        await expect(
          queryTrack.locator('[data-coordinate-status="missing"][data-state="selected"]')
        ).toHaveCount(0);
        expectNoRendererFailures();
      } finally {
        atpWorkspace.cleanup();
      }
    }
  );

  liveMolstarThrLTest(
    'ATPG fixture ladder uses row poster thumbnails and loaded MolStar for small and medium complexes',
    async ({ page, workspace }) => {
      test.setTimeout(180_000);
      const expectNoRendererFailures = captureRendererFailures(page);

      await page.evaluate(async () => {
        window.__test?.closeAllTabs?.();
        window.__clearStructureCache?.();
        await window.__test?.clearStructureBytesCacheForTest?.();
      });
      await mockAtpGStructureByteFetches(page);

      const opened = await page.evaluate(
        (path) => window.__test!.openFileAndGetDocument(path),
        workspace.gbFile
      );
      expect(opened).not.toBeNull();

      const result = atpGComplexCandidateResult();
      await page.evaluate((resolverResult) => {
        window.__test!.setStructureDrawerResolverResultForTest(resolverResult);
      }, result);
      await page.evaluate((req) => window.__test!.openStructureDrawer(req), {
        translation: 'M'.repeat(287),
        cdsLabel: 'atpG',
        entityId: opened!.documentId,
        hints: { geneName: 'atpG', locusTag: 'b3733', taxonId: 511145 },
      });

      const drawer = page.locator('[data-testid="structure-drawer-content"]');
      await expect(drawer).toBeVisible({ timeout: 10_000 });
      await expect(drawer.locator('[data-testid="structure-candidate-row"]')).toHaveCount(2, {
        timeout: 10_000,
      });

      const firstRow = drawer.locator('[data-testid="structure-candidate-row"]').filter({
        hasText: '1FS0',
      });
      const secondRow = drawer.locator('[data-testid="structure-candidate-row"]').filter({
        hasText: '3OAA',
      });

      await firstRow.hover();
      const firstPoster = firstRow.locator('[data-testid="structure-candidate-poster-thumb"]');
      await expect(firstPoster).toHaveAttribute(
        'data-candidate-id',
        'rcsb:RCSB:1FS0:ENTRY:AUTH_ASYM:G',
        {
          timeout: 10_000,
        }
      );
      await expect(firstPoster).toHaveAttribute('data-poster-status', 'loaded', {
        timeout: 10_000,
      });
      const firstPosterImage = firstRow.locator('[data-testid="structure-candidate-poster-image"]');
      await expect(firstPosterImage).toBeVisible({
        timeout: 10_000,
      });
      await expect(firstPosterImage).toHaveAttribute(
        'data-poster-primary-url',
        new RegExp(
          `(?:localhost|127\\.0\\.0\\.1):${ELECTRON_E2E_API_PORT}/external/structure/poster/pdb/1fs0/assembly-1`
        )
      );
      const firstPosterPaint = await elementScreenshotPaintDiagnostic(firstPosterImage);
      expect(
        firstPosterPaint.painted,
        `RCSB poster image should be painted, got ${JSON.stringify(firstPosterPaint)}`
      ).toBe(true);
      expect(firstPosterPaint.uniqueColors).toBeGreaterThan(3);
      expect(firstPosterPaint.nonWhitePixels).toBeGreaterThan(20);
      await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toHaveCount(0);
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
                  entry.url.includes('/external/structure/bytes')
                ).length
            ),
          { timeout: 5_000 }
        )
        .toBe(0);
      await firstRow.click();
      await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveText(
        '1FS0',
        { timeout: 10_000 }
      );
      await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toBeVisible({
        timeout: 20_000,
      });
      await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toHaveAttribute(
        'data-render-state',
        'loaded',
        { timeout: 30_000 }
      );
      await expectMolstarCanvasPainted(page);
      await expect
        .poll(async () => previewContextState(await drawerRepresentationDiagnostic(page, '1FS0')), {
          timeout: 20_000,
        })
        .toBe('ready');
      await expect
        .poll(
          async () =>
            defaultComplexCartoonRenderViolations(
              await drawerRepresentationDiagnostic(page, '1FS0'),
              await drawerPostprocessing(page, '1FS0')
            ),
          { timeout: 20_000 }
        )
        .toEqual([]);
      await page.locator('[data-testid="structure-candidate-toggle"]').click();
      const byteCallsBeforeSecondHover = await page.evaluate(
        () =>
          (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
            entry.url.includes('/external/structure/bytes')
          ).length
      );
      await secondRow.hover();
      const secondPoster = secondRow.locator('[data-testid="structure-candidate-poster-thumb"]');
      await expect(secondPoster).toHaveAttribute(
        'data-candidate-id',
        'rcsb:RCSB:3OAA:ENTRY:AUTH_ASYM:G',
        {
          timeout: 10_000,
        }
      );
      await expect(secondPoster).toHaveAttribute('data-poster-status', 'loaded', {
        timeout: 10_000,
      });
      const secondPosterImage = secondRow.locator(
        '[data-testid="structure-candidate-poster-image"]'
      );
      await expect(secondPosterImage).toBeVisible({
        timeout: 10_000,
      });
      await expect(secondPosterImage).toHaveAttribute(
        'data-poster-primary-url',
        new RegExp(
          `(?:localhost|127\\.0\\.0\\.1):${ELECTRON_E2E_API_PORT}/external/structure/poster/pdb/3oaa/assembly-1`
        )
      );
      const secondPosterPaint = await elementScreenshotPaintDiagnostic(secondPosterImage);
      expect(
        secondPosterPaint.painted,
        `RCSB poster image should be painted, got ${JSON.stringify(secondPosterPaint)}`
      ).toBe(true);
      expect(secondPosterPaint.uniqueColors).toBeGreaterThan(3);
      expect(secondPosterPaint.nonWhitePixels).toBeGreaterThan(20);
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
                  entry.url.includes('/external/structure/bytes')
                ).length
            ),
          { timeout: 5_000 }
        )
        .toBe(byteCallsBeforeSecondHover);

      const selectionHandoffViolations = sampleLoadedSelectionHandoffForBlankFrames(page, 10_000);
      await secondRow.click();
      expect([...new Set(await selectionHandoffViolations)]).toEqual([]);
      await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveText(
        '3OAA',
        { timeout: 10_000 }
      );
      await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toHaveAttribute(
        'data-render-state',
        'loaded',
        { timeout: 60_000 }
      );
      await expectMolstarCanvasPainted(page);

      const selectedStructureId = 'structure:rcsb:RCSB:3OAA:ENTRY:AUTH_ASYM:G';
      await expect
        .poll(
          async () =>
            page.evaluate(async (structureId) => {
              const attrs = (await window.__test!.getStructureAttrsForTest(structureId)) as {
                view?: {
                  activeRecipeId?: string | null;
                  detailMemberIds?: unknown[];
                  detailChainInstanceIds?: unknown[];
                };
              } | null;
              return {
                activeRecipeId: attrs?.view?.activeRecipeId ?? null,
                detailMemberIds: attrs?.view?.detailMemberIds ?? null,
                detailChainInstanceIds: attrs?.view?.detailChainInstanceIds ?? null,
              };
            }, selectedStructureId),
          { timeout: 20_000 }
        )
        .toMatchObject({ activeRecipeId: 'query-in-complex' });

      await expect(drawer.locator('[data-testid="molstar-viewer-handoff-poster"]')).toHaveCount(0);
      await expect
        .poll(
          async () =>
            defaultComplexCartoonRenderViolations(
              await drawerRepresentationDiagnostic(page, '3OAA'),
              await drawerPostprocessing(page, '3OAA')
            ),
          { timeout: 20_000 }
        )
        .toEqual([]);
      await expect
        .poll(
          async () => cofactorRenderViolations(await drawerRepresentationDiagnostic(page, '3OAA')),
          {
            timeout: 20_000,
          }
        )
        .toEqual([]);

      const chainRows = drawer.locator('[data-testid^="chain-track-"]');
      await expect(chainRows.first()).toHaveAttribute('data-testid', 'chain-track-G', {
        timeout: 10_000,
      });
      const queryTrack = drawer.locator('[data-testid="chain-track-G"]');
      const partnerTrack = drawer.locator('[data-testid="chain-track-A"]');
      const queryDisplayChainId = (await queryTrack.getAttribute('data-testid'))?.replace(
        /^chain-track-/,
        ''
      );
      const partnerDisplayChainId = (await partnerTrack.getAttribute('data-testid'))?.replace(
        /^chain-track-/,
        ''
      );
      if (!queryDisplayChainId || !partnerDisplayChainId) {
        throw new Error('Expected query and partner chain rows to expose display chain ids');
      }
      await expect(queryTrack).toHaveAttribute('data-detail-state', 'detail');
      await expect(partnerTrack).toHaveAttribute('data-detail-state', 'context');
      await expect(partnerTrack).toHaveAttribute('data-chain-color', STRUCTURE_CONTEXT_COLOR);

      const queryChainInstanceId = await queryTrack.getAttribute('data-chain-instance-id');
      const partnerChainInstanceId = await partnerTrack.getAttribute('data-chain-instance-id');
      if (!queryChainInstanceId || !partnerChainInstanceId) {
        throw new Error('Expected query and partner chain rows to expose chain ids');
      }
      const queryTableColor = await queryTrack.getAttribute('data-chain-color');
      if (!queryTableColor) throw new Error('Expected query chain row to expose a table color');
      expect(queryTableColor.toLowerCase()).not.toBe(STRUCTURE_CONTEXT_COLOR);

      await expect
        .poll(
          async () => {
            const summary = await drawerRenderTransactionSummary(page, '3OAA');
            const queryRow = summary?.detailRows.find(
              (row) => row.chainInstanceId === queryChainInstanceId
            );
            const partnerRow = summary?.detailRows.find(
              (row) => row.chainInstanceId === partnerChainInstanceId
            );
            return summary
              ? {
                  activeRecipeId: summary.activeRecipeId,
                  renderIntent: summary.renderIntent,
                  chainCatalogStatus: summary.chainCatalogStatus,
                  planHashMatchesDom: summary.domPlanHash === summary.planHash,
                  paletteAligned: summary.tableSourcePaletteId === summary.molstarSourcePaletteId,
                  previewAllowsSurface: summary.previewAllowsSurface,
                  visiblePolymerRepresentationCount: summary.visiblePolymerRepresentationCount,
                  sourceDefaultRepresentationCount: summary.sourceDefaultRepresentationCount,
                  queryDetailVisible: queryRow?.detailVisible ?? null,
                  partnerDetailVisible: partnerRow?.detailVisible ?? null,
                  partnerDisplayColor: partnerRow?.displayMolstarColor ?? null,
                }
              : null;
          },
          { timeout: 20_000 }
        )
        .toEqual({
          activeRecipeId: 'query-in-complex',
          renderIntent: 'loaded',
          chainCatalogStatus: 'resolved',
          planHashMatchesDom: true,
          paletteAligned: true,
          previewAllowsSurface: false,
          visiblePolymerRepresentationCount: 2,
          sourceDefaultRepresentationCount: 0,
          queryDetailVisible: true,
          partnerDetailVisible: false,
          partnerDisplayColor: STRUCTURE_CONTEXT_MOLSTAR_COLOR,
        });
      const initialTransactionSummary = await drawerRenderTransactionSummary(page, '3OAA');
      if (!initialTransactionSummary) {
        throw new Error('Expected loaded 3OAA render transaction diagnostic');
      }
      const initialRepresentationSignature = initialTransactionSummary.representationSignature;
      const initialSurfaceLayerKeys = initialTransactionSummary.surfaceLayerKeys.join('|');

      await expect
        .poll(
          async () => {
            const diagnostic = await drawerRepresentationDiagnostic(page, '3OAA');
            return {
              labels: diagnostic?.components.map((component) => component.label).sort() ?? [],
              queryDetail: componentPrimaryVisibility(
                diagnostic,
                `Detail Chain: ${queryChainInstanceId}`,
                queryDisplayChainId
              ),
              queryContext: componentPrimaryVisibility(
                diagnostic,
                `Detail Context Chain: ${queryChainInstanceId}`,
                queryDisplayChainId
              ),
              partnerDetail: componentPrimaryVisibility(
                diagnostic,
                `Detail Chain: ${partnerChainInstanceId}`,
                partnerDisplayChainId
              ),
              partnerContext: componentPrimaryVisibility(
                diagnostic,
                `Detail Context Chain: ${partnerChainInstanceId}`,
                partnerDisplayChainId
              ),
            };
          },
          { timeout: 20_000 }
        )
        .toMatchObject({
          queryDetail: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: true,
            typeName: 'cartoon',
            colorThemeName: 'uniform',
            value: hexColorToMolstarValue(queryTableColor),
          },
          queryContext: {
            exists: true,
            nonEmpty: true,
            typeName: 'cartoon',
            visible: false,
          },
          partnerContext: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: true,
            grayContext: true,
            typeName: 'cartoon',
            colorThemeName: 'chain-id',
          },
          partnerDetail: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: false,
            typeName: 'cartoon',
          },
        });

      const initialDetailLabels = detailComponentLabels(
        await drawerRepresentationDiagnostic(page, '3OAA')
      );
      expect(initialDetailLabels.filter((label) => label.startsWith('Detail Member:'))).toEqual([]);
      expect(
        initialDetailLabels.filter((label) => label.startsWith('Detail Chain: ')).sort()
      ).toEqual([`Detail Chain: ${queryChainInstanceId}`]);
      await expect
        .poll(
          async () => detailComponentColors(await drawerRepresentationDiagnostic(page, '3OAA')),
          { timeout: 20_000 }
        )
        .toMatchObject({
          [`Detail Chain: ${queryChainInstanceId}`]: {
            colorThemeName: 'uniform',
            value: hexColorToMolstarValue(queryTableColor),
          },
        });
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '3OAA',
        '3OAA atpG initial Query in Complex'
      );

      const partnerCheckbox = partnerTrack.locator('input[type="checkbox"]');
      await expect(partnerCheckbox).not.toBeChecked();
      const checkBlankFrameSample = sampleLoadedSelectionHandoffForBlankFrames(page, 1200, {
        requireStableLoadedViewer: true,
      });
      await partnerCheckbox.check();
      expect(await checkBlankFrameSample).toEqual([]);
      await expect(partnerCheckbox).toBeChecked();
      await expect(partnerTrack).toHaveAttribute('data-detail-state', 'detail');
      const partnerTableColor = await partnerTrack.getAttribute('data-chain-color');
      if (!partnerTableColor) throw new Error('Expected partner chain row to expose a table color');
      await expect
        .poll(
          async () =>
            page.evaluate(
              async ({ structureId, queryId, partnerId }) => {
                const attrs = (await window.__test!.getStructureAttrsForTest(structureId)) as {
                  view?: {
                    activeRecipeId?: string | null;
                    detailMemberIds?: unknown[];
                    detailChainInstanceIds?: unknown[];
                  };
                } | null;
                const detailMemberIds = attrs?.view?.detailMemberIds ?? [];
                const detailChainInstanceIds = attrs?.view?.detailChainInstanceIds ?? [];
                return {
                  activeRecipeId: attrs?.view?.activeRecipeId ?? null,
                  hasQuery: detailChainInstanceIds.includes(queryId),
                  hasPartner: detailChainInstanceIds.includes(partnerId),
                  invalidMemberIds: detailMemberIds.filter(
                    (id) => typeof id !== 'string' || id.length === 0
                  ),
                  invalidChainIds: detailChainInstanceIds.filter(
                    (id) => typeof id !== 'string' || id.length === 0
                  ),
                };
              },
              {
                structureId: selectedStructureId,
                queryId: queryChainInstanceId,
                partnerId: partnerChainInstanceId,
              }
            ),
          { timeout: 20_000 }
        )
        .toEqual({
          activeRecipeId: 'query-in-complex',
          hasQuery: true,
          hasPartner: true,
          invalidMemberIds: [],
          invalidChainIds: [],
        });
      await expect
        .poll(
          async () =>
            detailComponentLabels(await drawerRepresentationDiagnostic(page, '3OAA')).sort(),
          { timeout: 20_000 }
        )
        .toEqual(
          [
            `Detail Chain: ${partnerChainInstanceId}`,
            `Detail Chain: ${queryChainInstanceId}`,
          ].sort()
        );
      await expect
        .poll(
          async () => {
            const diagnostic = await drawerRepresentationDiagnostic(page, '3OAA');
            return {
              queryContext: componentPrimaryVisibility(
                diagnostic,
                `Detail Context Chain: ${queryChainInstanceId}`,
                queryDisplayChainId
              ),
              partnerDetail: componentPrimaryVisibility(
                diagnostic,
                `Detail Chain: ${partnerChainInstanceId}`,
                partnerDisplayChainId
              ),
              partnerContext: componentPrimaryVisibility(
                diagnostic,
                `Detail Context Chain: ${partnerChainInstanceId}`,
                partnerDisplayChainId
              ),
            };
          },
          { timeout: 20_000 }
        )
        .toMatchObject({
          queryContext: {
            exists: true,
            nonEmpty: true,
            typeName: 'cartoon',
            visible: false,
          },
          partnerDetail: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: true,
            colorThemeName: 'uniform',
            value: hexColorToMolstarValue(partnerTableColor),
          },
          partnerContext: {
            exists: true,
            nonEmpty: true,
            typeName: 'cartoon',
            visible: false,
          },
        });
      await expect
        .poll(
          async () => detailComponentColors(await drawerRepresentationDiagnostic(page, '3OAA')),
          { timeout: 20_000 }
        )
        .toMatchObject({
          [`Detail Chain: ${queryChainInstanceId}`]: {
            colorThemeName: 'uniform',
            value: hexColorToMolstarValue(queryTableColor),
          },
          [`Detail Chain: ${partnerChainInstanceId}`]: {
            colorThemeName: 'uniform',
            value: hexColorToMolstarValue(partnerTableColor),
          },
        });
      await expectMolstarCanvasPainted(page);
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '3OAA',
        '3OAA atpG after checking Chain A'
      );
      await expect
        .poll(
          async () => {
            const summary = await drawerRenderTransactionSummary(page, '3OAA');
            const queryRow = summary?.detailRows.find(
              (row) => row.chainInstanceId === queryChainInstanceId
            );
            const partnerRow = summary?.detailRows.find(
              (row) => row.chainInstanceId === partnerChainInstanceId
            );
            return summary
              ? {
                  planHashMatchesDom: summary.domPlanHash === summary.planHash,
                  paletteAligned: summary.tableSourcePaletteId === summary.molstarSourcePaletteId,
                  sourceDefaultRepresentationCount: summary.sourceDefaultRepresentationCount,
                  representationSignature: summary.representationSignature,
                  surfaceLayerKeys: summary.surfaceLayerKeys.join('|'),
                  queryDetailVisible: queryRow?.detailVisible ?? null,
                  partnerDetailVisible: partnerRow?.detailVisible ?? null,
                }
              : null;
          },
          { timeout: 20_000 }
        )
        .toEqual({
          planHashMatchesDom: true,
          paletteAligned: true,
          sourceDefaultRepresentationCount: 0,
          representationSignature: initialRepresentationSignature,
          surfaceLayerKeys: initialSurfaceLayerKeys,
          queryDetailVisible: true,
          partnerDetailVisible: true,
        });

      const uncheckBlankFrameSample = sampleLoadedSelectionHandoffForBlankFrames(page, 1200, {
        requireStableLoadedViewer: true,
      });
      await partnerCheckbox.uncheck();
      expect(await uncheckBlankFrameSample).toEqual([]);
      await expect(partnerCheckbox).not.toBeChecked();
      await expect(partnerTrack).toHaveAttribute('data-detail-state', 'context');
      await expect(partnerTrack).toHaveAttribute('data-chain-color', STRUCTURE_CONTEXT_COLOR);
      await expect
        .poll(
          async () =>
            detailComponentLabels(await drawerRepresentationDiagnostic(page, '3OAA')).sort(),
          { timeout: 20_000 }
        )
        .toEqual([`Detail Chain: ${queryChainInstanceId}`]);
      await expect
        .poll(
          async () => {
            const diagnostic = await drawerRepresentationDiagnostic(page, '3OAA');
            return {
              queryContext: componentPrimaryVisibility(
                diagnostic,
                `Detail Context Chain: ${queryChainInstanceId}`,
                queryDisplayChainId
              ),
              partnerDetail: componentPrimaryVisibility(
                diagnostic,
                `Detail Chain: ${partnerChainInstanceId}`,
                partnerDisplayChainId
              ),
              partnerContext: componentPrimaryVisibility(
                diagnostic,
                `Detail Context Chain: ${partnerChainInstanceId}`,
                partnerDisplayChainId
              ),
            };
          },
          { timeout: 20_000 }
        )
        .toMatchObject({
          queryContext: {
            exists: true,
            nonEmpty: true,
            typeName: 'cartoon',
            visible: false,
          },
          partnerDetail: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: false,
            typeName: 'cartoon',
          },
          partnerContext: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: true,
            grayContext: true,
            typeName: 'cartoon',
            colorThemeName: 'chain-id',
          },
        });
      await expectMolstarCanvasPainted(page);
      await expect
        .poll(
          async () => {
            const summary = await drawerRenderTransactionSummary(page, '3OAA');
            const queryRow = summary?.detailRows.find(
              (row) => row.chainInstanceId === queryChainInstanceId
            );
            const partnerRow = summary?.detailRows.find(
              (row) => row.chainInstanceId === partnerChainInstanceId
            );
            return summary
              ? {
                  planHashMatchesDom: summary.domPlanHash === summary.planHash,
                  paletteAligned: summary.tableSourcePaletteId === summary.molstarSourcePaletteId,
                  sourceDefaultRepresentationCount: summary.sourceDefaultRepresentationCount,
                  representationSignature: summary.representationSignature,
                  surfaceLayerKeys: summary.surfaceLayerKeys.join('|'),
                  queryDetailVisible: queryRow?.detailVisible ?? null,
                  partnerDetailVisible: partnerRow?.detailVisible ?? null,
                  partnerDisplayColor: partnerRow?.displayMolstarColor ?? null,
                }
              : null;
          },
          { timeout: 20_000 }
        )
        .toEqual({
          planHashMatchesDom: true,
          paletteAligned: true,
          sourceDefaultRepresentationCount: 0,
          representationSignature: initialRepresentationSignature,
          surfaceLayerKeys: initialSurfaceLayerKeys,
          queryDetailVisible: true,
          partnerDetailVisible: false,
          partnerDisplayColor: STRUCTURE_CONTEXT_MOLSTAR_COLOR,
        });
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '3OAA',
        '3OAA atpG after unchecking Chain A'
      );

      const cartoonContextBlankFrameSample = sampleLoadedSelectionHandoffForBlankFrames(
        page,
        1200,
        {
          requireStableLoadedViewer: true,
        }
      );
      await selectRecipe(page, 'query-in-complex');
      expect(await cartoonContextBlankFrameSample).toEqual([]);
      await expectMolstarCanvasPainted(page);
      await expect
        .poll(
          async () =>
            page.evaluate(async (structureId) => {
              const attrs = (await window.__test!.getStructureAttrsForTest(structureId)) as {
                view?: {
                  activeRecipeId?: string | null;
                  detailChainInstanceIds?: unknown[];
                };
              } | null;
              return {
                activeRecipeId: attrs?.view?.activeRecipeId ?? null,
                detailChainInstanceIds: attrs?.view?.detailChainInstanceIds ?? null,
              };
            }, selectedStructureId),
          { timeout: 20_000 }
        )
        .toMatchObject({
          activeRecipeId: 'query-in-complex',
          detailChainInstanceIds: [queryChainInstanceId],
        });
      await expect
        .poll(
          async () =>
            defaultComplexCartoonRenderViolations(
              await drawerRepresentationDiagnostic(page, '3OAA'),
              await drawerPostprocessing(page, '3OAA')
            ),
          { timeout: 20_000 }
        )
        .toEqual([]);
      await expect
        .poll(
          async () => {
            const diagnostic = await drawerRepresentationDiagnostic(page, '3OAA');
            return {
              queryDetail: componentPrimaryVisibility(
                diagnostic,
                `Detail Chain: ${queryChainInstanceId}`,
                queryDisplayChainId
              ),
              partnerDetail: componentPrimaryVisibility(
                diagnostic,
                `Detail Chain: ${partnerChainInstanceId}`,
                partnerDisplayChainId
              ),
              queryContext: componentPrimaryVisibility(
                diagnostic,
                `Detail Context Chain: ${queryChainInstanceId}`,
                queryDisplayChainId
              ),
              partnerContext: componentPrimaryVisibility(
                diagnostic,
                `Detail Context Chain: ${partnerChainInstanceId}`,
                partnerDisplayChainId
              ),
            };
          },
          { timeout: 20_000 }
        )
        .toMatchObject({
          queryDetail: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: true,
            typeName: 'cartoon',
            colorThemeName: 'uniform',
            value: hexColorToMolstarValue(queryTableColor),
          },
          partnerDetail: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: false,
            typeName: 'cartoon',
          },
          queryContext: {
            exists: true,
            nonEmpty: true,
            typeName: 'cartoon',
            visible: false,
          },
          partnerContext: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: true,
            grayContext: true,
            typeName: 'cartoon',
            colorThemeName: 'chain-id',
          },
        });
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '3OAA',
        '3OAA atpG after switching to Cartoon'
      );

      const cartoonPartnerCheckBlankFrameSample = sampleLoadedSelectionHandoffForBlankFrames(
        page,
        1200,
        {
          requireStableLoadedViewer: true,
        }
      );
      await partnerCheckbox.check();
      expect(await cartoonPartnerCheckBlankFrameSample).toEqual([]);
      await expect(partnerCheckbox).toBeChecked();
      await expect(partnerTrack).toHaveAttribute('data-detail-state', 'detail');
      const cartoonPartnerTableColor = await partnerTrack.getAttribute('data-chain-color');
      if (!cartoonPartnerTableColor) {
        throw new Error('Expected cartoon partner chain row to expose a table color');
      }
      await expect
        .poll(
          async () => {
            const diagnostic = await drawerRepresentationDiagnostic(page, '3OAA');
            return {
              queryDetail: componentPrimaryVisibility(
                diagnostic,
                `Detail Chain: ${queryChainInstanceId}`,
                queryDisplayChainId
              ),
              partnerDetail: componentPrimaryVisibility(
                diagnostic,
                `Detail Chain: ${partnerChainInstanceId}`,
                partnerDisplayChainId
              ),
              colors: detailComponentColors(diagnostic),
            };
          },
          { timeout: 20_000 }
        )
        .toMatchObject({
          queryDetail: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: true,
            colorThemeName: 'uniform',
            value: hexColorToMolstarValue(queryTableColor),
          },
          partnerDetail: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: true,
            colorThemeName: 'uniform',
            value: hexColorToMolstarValue(cartoonPartnerTableColor),
          },
          colors: {
            [`Detail Chain: ${queryChainInstanceId}`]: {
              colorThemeName: 'uniform',
              value: hexColorToMolstarValue(queryTableColor),
            },
            [`Detail Chain: ${partnerChainInstanceId}`]: {
              colorThemeName: 'uniform',
              value: hexColorToMolstarValue(cartoonPartnerTableColor),
            },
          },
        });
      await expectMolstarCanvasPainted(page);
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '3OAA',
        '3OAA atpG after rechecking Chain A in Cartoon'
      );

      const illustrativeBlankFrameSample = sampleLoadedSelectionHandoffForBlankFrames(page, 1200, {
        requireStableLoadedViewer: true,
      });
      await selectRecipe(page, 'illustrative');
      expect(await illustrativeBlankFrameSample).toEqual([]);
      await expectMolstarCanvasPainted(page);
      await expect
        .poll(
          async () => {
            const attrs = (await page.evaluate(
              (structureId) => window.__test!.getStructureAttrsForTest(structureId),
              selectedStructureId
            )) as {
              view?: {
                activeRecipeId?: string | null;
                detailChainInstanceIds?: unknown[];
              };
            } | null;
            return {
              activeRecipeId: attrs?.view?.activeRecipeId ?? null,
              detailChainInstanceIds: attrs?.view?.detailChainInstanceIds ?? null,
            };
          },
          { timeout: 20_000 }
        )
        .toEqual({
          activeRecipeId: 'illustrative',
          detailChainInstanceIds: [queryChainInstanceId, partnerChainInstanceId],
        });
      await expect
        .poll(
          async () => {
            const diagnostic = await drawerRepresentationDiagnostic(page, '3OAA');
            return {
              queryDetail: componentPrimaryVisibility(
                diagnostic,
                `Detail Chain: ${queryChainInstanceId}`,
                queryDisplayChainId
              ),
              partnerDetail: componentPrimaryVisibility(
                diagnostic,
                `Detail Chain: ${partnerChainInstanceId}`,
                partnerDisplayChainId
              ),
              queryContext: componentPrimaryVisibility(
                diagnostic,
                `Detail Context Chain: ${queryChainInstanceId}`,
                queryDisplayChainId
              ),
              partnerContext: componentPrimaryVisibility(
                diagnostic,
                `Detail Context Chain: ${partnerChainInstanceId}`,
                partnerDisplayChainId
              ),
              colors: detailComponentColors(diagnostic),
            };
          },
          { timeout: 20_000 }
        )
        .toMatchObject({
          queryDetail: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: true,
            colorThemeName: 'uniform',
            value: hexColorToMolstarValue(queryTableColor),
          },
          partnerDetail: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: true,
            colorThemeName: 'uniform',
            value: hexColorToMolstarValue(cartoonPartnerTableColor),
          },
          queryContext: {
            exists: true,
            nonEmpty: true,
            visible: false,
          },
          partnerContext: {
            exists: true,
            nonEmpty: true,
            visible: false,
          },
          colors: {
            [`Detail Chain: ${queryChainInstanceId}`]: {
              colorThemeName: 'uniform',
              value: hexColorToMolstarValue(queryTableColor),
            },
            [`Detail Chain: ${partnerChainInstanceId}`]: {
              colorThemeName: 'uniform',
              value: hexColorToMolstarValue(cartoonPartnerTableColor),
            },
          },
        });
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '3OAA',
        '3OAA atpG after Query in Complex -> Illustrative'
      );

      const queryReturnBlankFrameSample = sampleLoadedSelectionHandoffForBlankFrames(page, 1200, {
        requireStableLoadedViewer: true,
      });
      await selectRecipe(page, 'query-in-complex');
      expect(await queryReturnBlankFrameSample).toEqual([]);
      await expectMolstarCanvasPainted(page);
      await expect
        .poll(
          async () => {
            const attrs = (await page.evaluate(
              (structureId) => window.__test!.getStructureAttrsForTest(structureId),
              selectedStructureId
            )) as {
              view?: {
                activeRecipeId?: string | null;
                detailChainInstanceIds?: unknown[];
              };
            } | null;
            const diagnostic = await drawerRepresentationDiagnostic(page, '3OAA');
            return {
              activeRecipeId: attrs?.view?.activeRecipeId ?? null,
              detailChainInstanceIds: attrs?.view?.detailChainInstanceIds ?? null,
              queryDetail: componentPrimaryVisibility(
                diagnostic,
                `Detail Chain: ${queryChainInstanceId}`,
                queryDisplayChainId
              ),
              partnerDetail: componentPrimaryVisibility(
                diagnostic,
                `Detail Chain: ${partnerChainInstanceId}`,
                partnerDisplayChainId
              ),
            };
          },
          { timeout: 20_000 }
        )
        .toMatchObject({
          activeRecipeId: 'query-in-complex',
          detailChainInstanceIds: [queryChainInstanceId, partnerChainInstanceId],
          queryDetail: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: true,
            colorThemeName: 'uniform',
            value: hexColorToMolstarValue(queryTableColor),
          },
          partnerDetail: {
            exists: true,
            nonEmpty: true,
            chainMatchesDisplayId: true,
            visible: true,
            colorThemeName: 'uniform',
            value: hexColorToMolstarValue(cartoonPartnerTableColor),
          },
        });
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '3OAA',
        '3OAA atpG after Illustrative -> Query in Complex'
      );

      const postReturnPartnerColor = await partnerTrack.getAttribute('data-chain-color');
      expect(postReturnPartnerColor).toBe(cartoonPartnerTableColor);
      await partnerCheckbox.uncheck();
      await expect(partnerCheckbox).not.toBeChecked();
      await expect(partnerTrack).toHaveAttribute('data-detail-state', 'context');
      await expect(partnerTrack).toHaveAttribute('data-chain-color', STRUCTURE_CONTEXT_COLOR);
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '3OAA',
        '3OAA atpG after post-return uncheck'
      );
      await partnerCheckbox.check();
      await expect(partnerCheckbox).toBeChecked();
      await expect(partnerTrack).toHaveAttribute('data-detail-state', 'detail');
      await expect(partnerTrack).toHaveAttribute('data-chain-color', cartoonPartnerTableColor);
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '3OAA',
        '3OAA atpG after post-return recheck'
      );

      const structureByteCalls = await page.evaluate(() =>
        (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
          entry.url.includes('/external/structure/bytes')
        )
      );
      expect(structureByteCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            externalId: 'RCSB:1FS0:ENTRY',
            pdbId: '1FS0',
          }),
          expect.objectContaining({
            externalId: 'RCSB:3OAA:ENTRY',
            pdbId: '3OAA',
          }),
        ])
      );
      expect(structureByteCalls.map((entry) => entry.externalId ?? '').join('\n')).not.toMatch(
        /:ENTITY:|:LABEL_ASYM:|:AUTH_ASYM:/
      );
      expectNoRendererFailures();
    }
  );

  liveMolstarThrLTest(
    'ATPG full 6OQR immediate chain selection after recipe switch never tears down the viewer',
    async ({ page, workspace }) => {
      test.setTimeout(180_000);
      const expectNoRendererFailures = captureRendererFailures(page);

      await page.evaluate(async () => {
        window.__test?.closeAllTabs?.();
        window.__clearStructureCache?.();
        await window.__test?.clearStructureBytesCacheForTest?.();
      });
      await mockAtpGStructureByteFetches(page);

      const opened = await page.evaluate(
        (path) => window.__test!.openFileAndGetDocument(path),
        workspace.gbFile
      );
      expect(opened).not.toBeNull();

      await page.evaluate((resolverResult) => {
        window.__test!.setStructureDrawerResolverResultForTest(resolverResult);
      }, atpGFullComplexCandidateResult());
      await page.evaluate((req) => window.__test!.openStructureDrawer(req), {
        translation: 'M'.repeat(287),
        cdsLabel: 'atpG',
        entityId: opened!.documentId,
        hints: { geneName: 'atpG', locusTag: 'b3733', taxonId: 511145 },
      });

      const drawer = page.locator('[data-testid="structure-drawer-content"]');
      await expect(drawer).toBeVisible({ timeout: 10_000 });
      await expect(drawer.locator('[data-testid="structure-candidate-row"]')).toHaveCount(3, {
        timeout: 10_000,
      });

      await drawer
        .locator('[data-testid="structure-candidate-row"]')
        .filter({ hasText: '6OQR' })
        .click();
      await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveText(
        '6OQR',
        { timeout: 10_000 }
      );
      await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toHaveAttribute(
        'data-render-state',
        'loaded',
        { timeout: 60_000 }
      );
      await expectDrawerLoadedWithoutErrorOrPicker(page, '6OQR immediate-switch initial load');
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '6OQR',
        '6OQR immediate-switch initial chain rows'
      );

      const queryTrack = drawer.locator('[data-testid="chain-track-G"]');
      const partnerTrack = drawer.locator('[data-testid="chain-track-A"]');
      const distalFoTrack = drawer.locator('[data-chain-instance-id="a-t-8-1_555-t"]');
      const targetTrack = drawer.locator('[data-testid="chain-track-B"]');
      await expect(queryTrack).toHaveAttribute('data-detail-state', 'detail');
      await expect(partnerTrack).toHaveAttribute('data-detail-state', 'context');
      await expect(distalFoTrack).toHaveAttribute('data-detail-state', 'context');
      await expect(targetTrack).toHaveAttribute('data-detail-state', 'context');

      const illustrativeSample = sampleLoadedSelectionHandoffForBlankFrames(page, 1600, {
        requireStableLoadedViewer: true,
      });
      await selectRecipe(page, 'illustrative');
      expect(await illustrativeSample).toEqual([]);
      await expectDrawerLoadedWithoutErrorOrPicker(page, '6OQR immediate-switch Illustrative');

      const partnerCheckbox = partnerTrack.locator('input[type="checkbox"]');
      const distalFoCheckbox = distalFoTrack.locator('input[type="checkbox"]');
      const targetCheckbox = targetTrack.locator('input[type="checkbox"]');
      await expect(partnerCheckbox).not.toBeChecked();
      await expect(distalFoCheckbox).not.toBeChecked();
      await expect(targetCheckbox).not.toBeChecked();

      const partnerSample = sampleLoadedSelectionHandoffForBlankFrames(page, 1600, {
        requireStableLoadedViewer: true,
      });
      await partnerCheckbox.check();
      expect(await partnerSample).toEqual([]);
      await expect(partnerCheckbox).toBeChecked();
      await expectDrawerLoadedWithoutErrorOrPicker(
        page,
        '6OQR immediate-switch after checking Chain A in Illustrative'
      );

      const distalFoSample = sampleLoadedSelectionHandoffForBlankFrames(page, 1600, {
        requireStableLoadedViewer: true,
      });
      await distalFoCheckbox.check();
      expect(await distalFoSample).toEqual([]);
      await expect(distalFoCheckbox).toBeChecked();
      await expectDrawerLoadedWithoutErrorOrPicker(
        page,
        '6OQR immediate-switch after checking Chain a/T in Illustrative'
      );
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '6OQR',
        '6OQR immediate-switch before Query in Complex handoff'
      );

      const immediateSwitchSample = sampleLoadedSelectionHandoffForBlankFrames(page, 8000, {
        requireStableLoadedViewer: true,
      });
      await selectRecipe(page, 'query-in-complex');
      await targetCheckbox.check();
      expect(await immediateSwitchSample).toEqual([]);

      await expect(targetCheckbox).toBeChecked();
      await expectDrawerLoadedWithoutErrorOrPicker(
        page,
        '6OQR after Illustrative -> Query in Complex + immediate Chain B check'
      );
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '6OQR',
        '6OQR after Illustrative -> Query in Complex + immediate Chain B check'
      );
      expectNoRendererFailures();
    }
  );

  liveMolstarThrLTest(
    'ATPG full 6OQR drawer chain toggles stay loaded and never reopen the candidate picker',
    async ({ page, workspace }) => {
      test.setTimeout(340_000);
      const expectNoRendererFailures = captureRendererFailures(page);

      await page.evaluate(async () => {
        window.__test?.closeAllTabs?.();
        window.__clearStructureCache?.();
        await window.__test?.clearStructureBytesCacheForTest?.();
      });
      await mockAtpGStructureByteFetches(page);

      const opened = await page.evaluate(
        (path) => window.__test!.openFileAndGetDocument(path),
        workspace.gbFile
      );
      expect(opened).not.toBeNull();

      await page.evaluate((resolverResult) => {
        window.__test!.setStructureDrawerResolverResultForTest(resolverResult);
      }, atpGFullComplexCandidateResult());
      await page.evaluate((req) => window.__test!.openStructureDrawer(req), {
        translation: 'M'.repeat(287),
        cdsLabel: 'atpG',
        entityId: opened!.documentId,
        hints: { geneName: 'atpG', locusTag: 'b3733', taxonId: 511145 },
      });

      const drawer = page.locator('[data-testid="structure-drawer-content"]');
      await expect(drawer).toBeVisible({ timeout: 10_000 });
      await expect(drawer.locator('[data-testid="structure-candidate-row"]')).toHaveCount(3, {
        timeout: 10_000,
      });

      await drawer
        .locator('[data-testid="structure-candidate-row"]')
        .filter({ hasText: '6OQR' })
        .click();
      await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveText(
        '6OQR',
        { timeout: 10_000 }
      );
      await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toHaveAttribute(
        'data-render-state',
        'loaded',
        { timeout: 60_000 }
      );
      await expectDrawerLoadedWithoutErrorOrPicker(page, '6OQR initial committed load');

      const panel = drawer.locator('[data-testid="structure-3d-panel"]');
      const structureId = await panel.getAttribute('data-structure-id');
      expect(structureId).toBeTruthy();
      await expect
        .poll(
          async () =>
            page.evaluate(async (id) => {
              const attrs = (await window.__test!.getStructureAttrsForTest(id)) as {
                view?: {
                  activeRecipeId?: string | null;
                  detailChainInstanceIds?: unknown[];
                };
              } | null;
              return {
                activeRecipeId: attrs?.view?.activeRecipeId ?? null,
                detailChainInstanceIds: attrs?.view?.detailChainInstanceIds ?? null,
              };
            }, structureId!),
          { timeout: 20_000 }
        )
        .toMatchObject({ activeRecipeId: 'query-in-complex' });

      const chainRows = drawer.locator('[data-testid^="chain-track-"]');
      await expect(chainRows).toHaveCount(22, { timeout: 20_000 });
      const queryTrack = drawer.locator('[data-testid="chain-track-G"]');
      const partnerTrack = drawer.locator('[data-testid="chain-track-A"]');
      const distalFoTrack = drawer.locator('[data-chain-instance-id="a-t-8-1_555-t"]');
      await expect(queryTrack).toHaveAttribute('data-detail-state', 'detail');
      await expect(partnerTrack).toHaveAttribute('data-detail-state', 'context');
      await expect(distalFoTrack).toHaveAttribute('data-detail-state', 'context');

      const queryChainInstanceId = await queryTrack.getAttribute('data-chain-instance-id');
      const partnerChainInstanceId = await partnerTrack.getAttribute('data-chain-instance-id');
      const distalFoChainInstanceId = await distalFoTrack.getAttribute('data-chain-instance-id');
      expect(queryChainInstanceId).toBeTruthy();
      expect(partnerChainInstanceId).toBeTruthy();
      expect(distalFoChainInstanceId).toBe('a-t-8-1_555-t');
      const initialSummary = await drawerRenderTransactionSummary(page, '6OQR');
      if (!initialSummary) {
        throw new Error('Expected loaded 6OQR render transaction diagnostic');
      }
      const initialRepresentationSignature = initialSummary.representationSignature;
      const initialSurfaceLayerKeys = initialSummary.surfaceLayerKeys.join('|');
      await expectDrawerLiveChainRowsMatchTransaction(page, '6OQR', '6OQR initial chain rows');

      await page.waitForTimeout(130_000);
      await expectDrawerLoadedWithoutErrorOrPicker(page, '6OQR after 130s idle');
      await expectDrawerLiveChainRowsMatchTransaction(page, '6OQR', '6OQR after 130s idle');

      const partnerCheckbox = partnerTrack.locator('input[type="checkbox"]');
      const checkBlankFrameSample = sampleLoadedSelectionHandoffForBlankFrames(page, 1600, {
        requireStableLoadedViewer: true,
      });
      await partnerCheckbox.check();
      expect(await checkBlankFrameSample).toEqual([]);
      await expect(partnerCheckbox).toBeChecked();
      await expectDrawerLoadedWithoutErrorOrPicker(page, '6OQR after checking Chain A');
      await expectDrawerLiveChainRowsMatchTransaction(page, '6OQR', '6OQR after checking Chain A');
      await expect
        .poll(
          async () => {
            const summary = await drawerRenderTransactionSummary(page, '6OQR');
            const partnerRow = summary?.detailRows.find(
              (row) => row.chainInstanceId === partnerChainInstanceId
            );
            return summary
              ? {
                  planHashMatchesDom: summary.domPlanHash === summary.planHash,
                  paletteAligned: summary.tableSourcePaletteId === summary.molstarSourcePaletteId,
                  sourceDefaultRepresentationCount: summary.sourceDefaultRepresentationCount,
                  representationSignature: summary.representationSignature,
                  surfaceLayerKeys: summary.surfaceLayerKeys.join('|'),
                  partnerDetailVisible: partnerRow?.detailVisible ?? null,
                }
              : null;
          },
          { timeout: 20_000 }
        )
        .toEqual({
          planHashMatchesDom: true,
          paletteAligned: true,
          sourceDefaultRepresentationCount: 0,
          representationSignature: initialRepresentationSignature,
          surfaceLayerKeys: initialSurfaceLayerKeys,
          partnerDetailVisible: true,
        });

      const uncheckBlankFrameSample = sampleLoadedSelectionHandoffForBlankFrames(page, 1600, {
        requireStableLoadedViewer: true,
      });
      await partnerCheckbox.uncheck();
      expect(await uncheckBlankFrameSample).toEqual([]);
      await expect(partnerCheckbox).not.toBeChecked();
      await expectDrawerLoadedWithoutErrorOrPicker(page, '6OQR after unchecking Chain A');
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '6OQR',
        '6OQR after unchecking Chain A'
      );

      const distalFoCheckbox = distalFoTrack.locator('input[type="checkbox"]');
      const distalFoCheckBlankFrameSample = sampleLoadedSelectionHandoffForBlankFrames(page, 1600, {
        requireStableLoadedViewer: true,
      });
      await distalFoCheckbox.check();
      expect(await distalFoCheckBlankFrameSample).toEqual([]);
      await expect(distalFoCheckbox).toBeChecked();
      await expectDrawerLoadedWithoutErrorOrPicker(page, '6OQR after checking Chain a/T');
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '6OQR',
        '6OQR after checking Chain a/T'
      );

      const distalFoUncheckBlankFrameSample = sampleLoadedSelectionHandoffForBlankFrames(
        page,
        1600,
        {
          requireStableLoadedViewer: true,
        }
      );
      await distalFoCheckbox.uncheck();
      expect(await distalFoUncheckBlankFrameSample).toEqual([]);
      await expect(distalFoCheckbox).not.toBeChecked();
      await expectDrawerLoadedWithoutErrorOrPicker(page, '6OQR after unchecking Chain a/T');
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '6OQR',
        '6OQR after unchecking Chain a/T'
      );

      const illustrativeBlankFrameSample = sampleLoadedSelectionHandoffForBlankFrames(page, 1600, {
        requireStableLoadedViewer: true,
      });
      await selectRecipe(page, 'illustrative');
      expect(await illustrativeBlankFrameSample).toEqual([]);
      await expectDrawerLoadedWithoutErrorOrPicker(page, '6OQR after switching to Illustrative');
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '6OQR',
        '6OQR after switching to Illustrative'
      );

      const queryReturnBlankFrameSample = sampleLoadedSelectionHandoffForBlankFrames(page, 1600, {
        requireStableLoadedViewer: true,
      });
      await selectRecipe(page, 'query-in-complex');
      expect(await queryReturnBlankFrameSample).toEqual([]);
      await expectDrawerLoadedWithoutErrorOrPicker(
        page,
        '6OQR after returning to Query in Complex'
      );
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '6OQR',
        '6OQR after returning to Query in Complex'
      );

      const recheckBlankFrameSample = sampleLoadedSelectionHandoffForBlankFrames(page, 1600, {
        requireStableLoadedViewer: true,
      });
      await partnerCheckbox.check();
      expect(await recheckBlankFrameSample).toEqual([]);
      await expect(partnerCheckbox).toBeChecked();
      await expectDrawerLoadedWithoutErrorOrPicker(page, '6OQR after post-return recheck');
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '6OQR',
        '6OQR after post-return recheck'
      );

      await selectRecipe(page, 'query-in-complex-surface');
      await expectDrawerLoadedWithoutErrorOrPicker(page, '6OQR after switching to Surface Context');
      await expect
        .poll(async () => drawerVisibleSurfaceRepresentationRefs(page, '6OQR'), {
          timeout: 60_000,
        })
        .not.toEqual([]);
      const surfaceRefsBeforeToggle = await drawerVisibleSurfaceRepresentationRefs(page, '6OQR');
      const surfaceLogLengthBeforeToggle = await surfaceOverlayLogLength(page);
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '6OQR',
        '6OQR Surface Context before late-chain toggle'
      );

      const surfaceDistalToggleSample = sampleLoadedSelectionHandoffForBlankFrames(page, 2000, {
        requireStableLoadedViewer: true,
      });
      await distalFoCheckbox.check();
      expect(await surfaceDistalToggleSample).toEqual([]);
      await expect(distalFoCheckbox).toBeChecked();
      await expectDrawerLoadedWithoutErrorOrPicker(
        page,
        '6OQR Surface Context after checking Chain a/T'
      );
      await expectDrawerLiveChainRowsMatchTransaction(
        page,
        '6OQR',
        '6OQR Surface Context after checking Chain a/T'
      );
      expect(await drawerVisibleSurfaceRepresentationRefs(page, '6OQR')).toEqual(
        surfaceRefsBeforeToggle
      );
      expect(await surfaceOverlayLogLength(page)).toBe(surfaceLogLengthBeforeToggle);

      const structureByteCalls = await page.evaluate(() =>
        (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
          entry.url.includes('/external/structure/bytes')
        )
      );
      expect(structureByteCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            externalId: 'RCSB:6OQR:ENTRY',
            pdbId: '6OQR',
          }),
        ])
      );
      expect(structureByteCalls.map((entry) => entry.externalId ?? '').join('\n')).not.toMatch(
        /:ENTITY:|:LABEL_ASYM:|:AUTH_ASYM:/
      );
      expectNoRendererFailures();
    }
  );

  thrLTest(
    'CDS product path opens the drawer shell immediately while structure lookup is still pending',
    async ({ page, workspace }) => {
      const expectNoRendererFailures = captureRendererFailures(page);
      await page.evaluate(() => {
        window.__WAYPOINT_E2E_MOLSTAR_STUB__ = true;
      });

      await mockExternalFetches(page, [
        {
          urlIncludes: '/external/uniprot/by-sequence',
          status: 200,
          body: uniprotBySequenceMissBody(THRL_REQUEST.translation),
          delayMs: 1500,
        },
        {
          urlIncludes: '/external/alphafold/validate',
          status: 200,
          body: JSON.stringify({
            accession: 'P0AD86',
            mean_plddt: 84.5,
            exists: true,
            latest_version: 6,
            cif_url: 'https://alphafold.ebi.ac.uk/files/AF-P0AD86-F1-model_v6.cif',
          }),
        },
        ...p0ad86ResourceMocks(),
      ]);

      const opened = await page.evaluate(
        async (path) => window.__test!.openFileAndGetDocument(path),
        workspace.gbFile
      );
      expect(
        opened,
        `openFile should return a tab id for ${basename(workspace.gbFile)}`
      ).not.toBeNull();

      await expect
        .poll(
          async () =>
            page.evaluate(
              (documentId) =>
                window.__test!.openStructureDrawerForCdsLabel(documentId, '__missing_cds__'),
              opened!.documentId
            ),
          { timeout: 10_000 }
        )
        .toMatchObject({
          ok: false,
          reason: expect.stringContaining('Structure annotation not found'),
        });

      const openedDrawer = await page.evaluate(
        ({ documentId, label }) => window.__test!.openStructureDrawerForCdsLabel(documentId, label),
        { documentId: opened!.documentId, label: 'thrL' }
      );
      expect(openedDrawer).toMatchObject({ ok: true });

      await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible({
        timeout: 1_000,
      });
      await expect(page.locator('[data-testid="structure-drawer-resolving"]')).toBeVisible();
      await expect(page.locator('[data-testid="structure-drawer-loading-spinner"]')).toBeVisible();
      await expect(page.locator('[data-testid="structure-3d-panel"]')).toHaveCount(0);
      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 1_000 }
        )
        .toBe('resolving');

      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 10_000 }
        )
        .toMatch(/rendering|ready/);
      expectNoRendererFailures();
    }
  );

  thrLTest(
    'CDS with UniProt xref resolves after exact-sequence identity miss',
    async ({ page, workspace }) => {
      const expectNoRendererFailures = captureRendererFailures(page);
      await page.evaluate(() => {
        window.__WAYPOINT_E2E_MOLSTAR_STUB__ = true;
      });

      await mockExternalFetches(page, [
        {
          urlIncludes: '/external/uniprot/by-sequence',
          status: 200,
          body: uniprotBySequenceMissBody(THRL_REQUEST.translation),
        },
        {
          urlIncludes: '/external/alphafold/validate',
          status: 200,
          body: JSON.stringify({
            accession: 'P0AD86',
            mean_plddt: 84.5,
            exists: true,
            latest_version: 6,
            cif_url: 'https://alphafold.ebi.ac.uk/files/AF-P0AD86-F1-model_v6.cif',
          }),
        },
        ...p0ad86ResourceMocks(),
      ]);

      const opened = await page.evaluate(async (path) => {
        return window.__test!.openFileAndGetDocument(path);
      }, workspace.gbFile);
      expect(
        opened,
        `openFile should return a tab id for ${basename(workspace.gbFile)}`
      ).not.toBeNull();

      await page.evaluate((req) => window.__test!.openStructureDrawer(req), {
        ...THRL_REQUEST,
        entityId: opened!.documentId,
        cdsBounds: { cdsStart: 0, cdsEnd: 65, strand: 1 },
      });

      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 10_000 }
        )
        .toMatch(/rendering|ready/);

      const finalState = await page.evaluate(() => window.__test!.getStructureDrawerState());
      expect(finalState.currentStep).toBe('uniprot_xref');
      expect(
        (finalState.resolved as { structure: { kind: string; accession?: string } } | null)
          ?.structure
      ).toMatchObject({
        kind: 'uniprot',
        accession: 'P0AD86',
      });

      await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible();
      await expect(page.locator('[data-testid="structure-drawer-header"]')).toBeVisible();
      await expect(page.locator('[data-testid="structure-drawer-footer"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-drawer-status-label"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-hit-count"]')).toHaveText('1 result');
      await expect(page.locator('[data-testid="structure-source-counts"]')).toContainText(
        '1 AlphaFold'
      );
      await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveCount(
        0
      );
      await commitFirstStructureCandidate(page, 'P0AD86');

      await expect(
        page
          .locator('[data-testid="structure-drawer-content"]')
          .locator('[data-testid="structure-3d-panel"]')
      ).toBeVisible({ timeout: 5_000 });
      await expect(
        page
          .locator('[data-testid="structure-drawer-content"]')
          .locator('[data-testid="structure-3d-panel-header"]')
      ).toHaveCount(0);
      const stub = page.locator('[data-testid="molstar-viewer-stub"]');
      await expect(stub).toBeVisible();
      await expect(stub).toHaveAttribute('data-load-status', 'loaded', { timeout: 10_000 });
      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 10_000 }
        )
        .toBe('ready');
      await expect(page.locator('[data-testid="structure-drawer-status-label"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-hit-count"]')).toHaveText('1 result');
      await expect(page.locator('[data-testid="structure-source-counts"]')).toContainText(
        '1 AlphaFold'
      );
      await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveText(
        'P0AD86'
      );
      await expect(page.locator('[data-testid="structure-hit-results"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-candidate-row"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-selected-source-link"]')).toHaveAttribute(
        'href',
        'https://alphafold.ebi.ac.uk/entry/P0AD86'
      );
      await expect(page.locator('[data-testid="structure-drawer-go-to-sequence"]')).toBeVisible();

      await page.click('[data-testid="structure-drawer-go-to-sequence"]');
      await expect
        .poll(async () => sequenceWorkspaceSelection(page, opened!.documentId), {
          timeout: 5_000,
        })
        .toMatchObject({ kind: 'range', start: 0, end: 65 });
      await expect
        .poll(async () => sequenceTabDeepLinkState(page, opened!.documentId), { timeout: 5_000 })
        .toMatchObject({
          scrollPosition: null,
          highlightRange: null,
          pendingScrollPosition: null,
          pendingHighlightRange: null,
        });
      const firstNavigationState = await sequenceTabDeepLinkState(page, opened!.documentId);
      expect(firstNavigationState?.navigationRequestId).toEqual(expect.any(Number));

      await page.click('[data-testid="structure-drawer-go-to-sequence"]');
      await expect
        .poll(async () => sequenceWorkspaceSelection(page, opened!.documentId), {
          timeout: 5_000,
        })
        .toMatchObject({ kind: 'range', start: 0, end: 65 });
      await expect
        .poll(async () => sequenceTabDeepLinkState(page, opened!.documentId), { timeout: 5_000 })
        .toMatchObject({
          scrollPosition: null,
          highlightRange: null,
          pendingScrollPosition: null,
          pendingHighlightRange: null,
        });
      const secondNavigationState = await sequenceTabDeepLinkState(page, opened!.documentId);
      expect(secondNavigationState?.navigationRequestId).toEqual(expect.any(Number));
      expect(secondNavigationState!.navigationRequestId as number).toBeGreaterThan(
        firstNavigationState!.navigationRequestId as number
      );

      const bySequenceCalls = await page.evaluate(() =>
        (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
          entry.url.includes('/external/uniprot/by-sequence')
        )
      );
      expect(bySequenceCalls).toHaveLength(1);
      expect(JSON.parse(bySequenceCalls[0].body ?? '{}')).toMatchObject({
        sequence: THRL_REQUEST.translation,
        canonical_form_hint: 'waypoint-protein-v2',
        granted_capabilities: ['external-fetch:annotation', 'external-fetch:xref-resolution'],
      });
      const afdbValidateCalls = await page.evaluate(() =>
        (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
          entry.url.includes('/external/alphafold/validate')
        )
      );
      expect(afdbValidateCalls).toHaveLength(1);
      expect(JSON.parse(afdbValidateCalls[0].body ?? '{}')).toMatchObject({
        accession: 'P0AD86',
      });
      const failedExternalCalls = await page.evaluate(() =>
        (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) => entry.status >= 400)
      );
      expect(failedExternalCalls).toEqual([]);
      await expect(page.getByText('Structure not found')).toHaveCount(0);
      expectNoRendererFailures();
    }
  );

  liveMolstarThrLTest(
    'protein-sequence AlphaFold candidate fetches bytes for 10-character accession',
    async ({ page, workspace }) => {
      const expectNoRendererFailures = captureRendererFailures(page);
      await expectExternalReplayActive(page);
      await logExternalFetches(page);

      await page.evaluate(async () => {
        const fn = (window as Window & { __clearExternalResourceCache?: () => Promise<void> })
          .__clearExternalResourceCache;
        if (fn) await fn();
        const clearStructureCache = (
          window as Window & {
            __clearStructureCache?: () => Promise<void>;
          }
        ).__clearStructureCache;
        if (clearStructureCache) await clearStructureCache();
        await window.__test?.clearStructureBytesCacheForTest?.();
      });

      const tremblFixture = workspace.files.find((file) =>
        file.endsWith('structure-synechococcus-a0a0h3jza8-trembl.gb')
      );
      if (!tremblFixture) {
        throw new Error('A0A0H3JZA8 structure fixture was not copied into the test workspace');
      }

      const opened = await page.evaluate(
        (path) => window.__test!.openFileAndGetDocument(path),
        resolveMigratedFixtureSequence(workspace.dir, tremblFixture)
      );
      expect(opened).not.toBeNull();

      const drawerOpenArgs = {
        documentId: opened!.documentId,
        label: 'A0A0H3JZA8 AlphaFold TrEMBL regression',
      };
      let openedDrawer: { ok: boolean; reason?: string; request?: unknown } | undefined;
      await expect
        .poll(
          async () => {
            openedDrawer = await page.evaluate(
              ({ documentId, label }) =>
                window.__test!.openStructureDrawerForCdsLabel(documentId, label),
              drawerOpenArgs
            );
            return openedDrawer;
          },
          { timeout: 10_000 }
        )
        .toMatchObject({ ok: true });
      expect(openedDrawer).toMatchObject({ ok: true });
      expect(
        (
          openedDrawer.request as
            | {
                translation?: string;
                proteinIdentity?: { sequence?: { canonicalLookupSequence?: string } };
              }
            | undefined
        )?.proteinIdentity?.sequence?.canonicalLookupSequence
      ).toBe(A0A0H3JZA8_TRANSLATION);

      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 10_000 }
        )
        .toMatch(/rendering|ready/);

      const finalState = await page.evaluate(() => window.__test!.getStructureDrawerState());
      expect(finalState.currentStep).toBe('protein_sequence');
      expect(
        (finalState.resolved as { structure: { kind: string; accession?: string } } | null)
          ?.structure
      ).toMatchObject({
        kind: 'uniprot',
        accession: 'A0A0H3JZA8',
      });
      expect(
        (
          finalState.resolved as {
            proteinIdentity?: {
              sequence?: { canonicalizationStatus?: string };
              externalProteins?: Array<{ accession?: string; match?: string }>;
            };
          } | null
        )?.proteinIdentity
      ).toMatchObject({
        sequence: { canonicalizationStatus: 'sidecar_confirmed' },
        externalProteins: [{ accession: 'A0A0H3JZA8', match: 'exact_sequence' }],
      });

      await expect(page.locator('[data-testid="structure-drawer-footer"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-drawer-status-label"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-hit-count"]')).toHaveText('1 result');
      await expect(page.locator('[data-testid="structure-source-counts"]')).toContainText(
        '1 AlphaFold'
      );
      await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveCount(
        0
      );
      await expect
        .poll(
          async () =>
            page.evaluate(
              () =>
                (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
                  entry.url.includes('/external/structure/bytes')
                ).length
            ),
          { timeout: 20_000 }
        )
        .toBe(0);
      await expectAlphaFoldCandidatePosterLoadedAndPainted(page, 'A0A0H3JZA8', 'A0A0H3JZA8', 'V6');
      await commitFirstStructureCandidate(page, 'A0A0H3JZA8');

      const panel = page
        .locator('[data-testid="structure-drawer-content"]')
        .locator('[data-testid="structure-3d-panel"]');
      await expect(panel).toBeVisible({ timeout: 10_000 });
      await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 20_000 });
      await expect(page.locator('[data-testid="molstar-viewer-stub"]')).toHaveCount(0);
      await expect
        .poll(
          async () => {
            const summaries = await page.evaluate(() => window.__test!.getStructurePluginSummary());
            const summary = summaries.find(
              (item) =>
                item.key === A0A0H3JZA8_STRUCTURE_KEY ||
                item.key.startsWith(`${A0A0H3JZA8_STRUCTURE_KEY}::`)
            );
            return summary
              ? {
                  loaded:
                    summary.hasPlugin &&
                    summary.isConnected &&
                    summary.structureCount > 0 &&
                    summary.representationCount > 0,
                  summary,
                  summaries,
                }
              : { loaded: false, summary: null, summaries };
          },
          { timeout: 20_000 }
        )
        .toMatchObject({ loaded: true });
      const pluginSummary = (
        await page.evaluate(() => window.__test!.getStructurePluginSummary())
      ).find(
        (item) =>
          item.key === A0A0H3JZA8_STRUCTURE_KEY ||
          item.key.startsWith(`${A0A0H3JZA8_STRUCTURE_KEY}::`)
      );
      expect(pluginSummary).toMatchObject({
        hasPlugin: true,
        isConnected: true,
      });
      expect(pluginSummary?.key).toContain(A0A0H3JZA8_STRUCTURE_KEY);
      expect(pluginSummary?.structureCount).toBeGreaterThan(0);
      expect(pluginSummary?.representationCount).toBeGreaterThan(0);
      await expectMolstarCanvasPainted(page);
      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 10_000 }
        )
        .toBe('ready');
      await expect(page.locator('[data-testid="structure-drawer-status-label"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-hit-count"]')).toHaveText('1 result');
      await expect(page.locator('[data-testid="structure-source-counts"]')).toContainText(
        '1 AlphaFold'
      );
      await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveText(
        'A0A0H3JZA8'
      );
      await expect(page.locator('[data-testid="structure-hit-results"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-candidate-row"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-selected-source-link"]')).toHaveAttribute(
        'href',
        'https://alphafold.ebi.ac.uk/entry/A0A0H3JZA8'
      );
      await expect(page.locator('[data-testid="structure-drawer-footer"]')).toHaveCount(0);
      await expect(page.getByText('Structure not found')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-error-state"]')).toHaveCount(0);

      const structureByteCalls = await page.evaluate(() =>
        (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
          entry.url.includes('/external/structure/bytes')
        )
      );
      expect(structureByteCalls).toHaveLength(1);
      expect(structureByteCalls[0].status).toBe(200);
      expect(JSON.parse(structureByteCalls[0].body ?? '{}')).toMatchObject({
        provider: 'alphafold',
        external_id: A0A0H3JZA8_EXTERNAL_ID,
        accession: 'A0A0H3JZA8',
        fragment: 'F1',
        version: 'V6',
        model_id: 'AF-A0A0H3JZA8-F1-model_v6',
        format: 'mmcif',
        granted_capabilities: ['external-fetch:structure'],
      });
      const bySequenceCalls = await page.evaluate(() =>
        (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
          entry.url.includes('/external/uniprot/by-sequence')
        )
      );
      expect(bySequenceCalls).toHaveLength(1);
      expect(JSON.parse(bySequenceCalls[0].body ?? '{}')).toMatchObject({
        sequence: A0A0H3JZA8_TRANSLATION,
        canonical_form_hint: 'waypoint-protein-v2',
        granted_capabilities: ['external-fetch:annotation', 'external-fetch:xref-resolution'],
      });
      await expect
        .poll(
          async () =>
            await page.evaluate(() =>
              (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
                entry.url.includes('/external/fetch')
              )
            ),
          { timeout: 10_000 }
        )
        .toHaveLength(1);
      const externalFetchCalls = await page.evaluate(() =>
        (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
          entry.url.includes('/external/fetch')
        )
      );
      expect(externalFetchCalls[0].status).toBe(200);
      expect(JSON.parse(externalFetchCalls[0].body ?? '{}')).toMatchObject({
        provider: 'uniprot',
        external_id: 'A0A0H3JZA8',
        granted_capabilities: ['external-fetch:annotation'],
      });
      const failedExternalCalls = await page.evaluate(() =>
        (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) => entry.status >= 400)
      );
      expect(failedExternalCalls).toEqual([]);

      const structureId = await panel.getAttribute('data-structure-id');
      expect(structureId).toBeTruthy();
      await page.evaluate(async (id) => {
        await window.__test!.setStructureHovered(id, { chain: 'A', position: 1 });
        await window.__test!.selectStructureResidue(id, { chain: 'A', position: 1 });
      }, structureId!);
      await expect
        .poll(
          async () =>
            page.evaluate((id) => window.__test!.getStructureInteractionState(id), structureId!),
          { timeout: 5_000 }
        )
        .toMatchObject({
          selectedCount: 1,
          selectionAnchor: { chain: 'A', position: 1 },
        });

      await mockExternalFetches(page, [
        {
          urlIncludes: '/external/structure/bytes',
          status: 200,
          body: A0A0H3JZA8_MMCIF,
          contentType: 'chemical/x-mmcif',
        },
      ]);
      const currentAttrs = await page.evaluate(
        (id) => window.__test!.getStructureAttrsForTest(id),
        structureId!
      );
      expect(currentAttrs).not.toBeNull();
      const swapUpdate = await page.evaluate(
        async ({ id, attrs, externalId }) =>
          window.__test!.updateStructureAttrsForTest(id, {
            ...attrs,
            providerIdentityKey: externalId,
            sourceId: 'A0A0H3JZA8',
            accession: 'A0A0H3JZA8',
            fragment: 'F1',
            version: 'V7',
            modelId: 'AF-A0A0H3JZA8-F1-model_v7',
            colorMode: 'plddt',
          }),
        {
          id: structureId!,
          attrs: currentAttrs!,
          externalId: A0A0H3JZA8_SWAP_EXTERNAL_ID,
        }
      );
      expect(swapUpdate).toMatchObject({ ok: true });
      await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 20_000 });
      await expect
        .poll(
          async () => {
            const summaries = await page.evaluate(() => window.__test!.getStructurePluginSummary());
            const swapped = summaries.find(
              (item) =>
                item.key === A0A0H3JZA8_SWAP_STRUCTURE_KEY ||
                item.key.startsWith(`${A0A0H3JZA8_SWAP_STRUCTURE_KEY}::`)
            );
            const oldConnected = summaries.filter(
              (item) =>
                (item.key === A0A0H3JZA8_STRUCTURE_KEY ||
                  item.key.startsWith(`${A0A0H3JZA8_STRUCTURE_KEY}::`)) &&
                item.isConnected
            );
            return {
              loaded:
                !!swapped?.hasPlugin &&
                swapped.isConnected &&
                swapped.structureCount > 0 &&
                swapped.representationCount > 0,
              oldConnectedCount: oldConnected.length,
              swapped,
              summaries,
            };
          },
          { timeout: 20_000 }
        )
        .toMatchObject({ loaded: true, oldConnectedCount: 0 });
      await expectMolstarCanvasPainted(page);
      await expect
        .poll(
          async () =>
            page.evaluate((id) => window.__test!.getStructureInteractionState(id), structureId!),
          { timeout: 5_000 }
        )
        .toMatchObject({
          hovered: null,
          selectedCount: 0,
          selectionAnchor: null,
        });
      const swappedStructureByteCalls = await page.evaluate(() =>
        (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
          entry.url.includes('/external/structure/bytes')
        )
      );
      expect(swappedStructureByteCalls).toHaveLength(1);
      expect(swappedStructureByteCalls[0].status).toBe(200);
      expect(JSON.parse(swappedStructureByteCalls[0].body ?? '{}')).toMatchObject({
        provider: 'alphafold',
        external_id: A0A0H3JZA8_SWAP_EXTERNAL_ID,
        accession: 'A0A0H3JZA8',
        fragment: 'F1',
        version: 'V7',
        model_id: 'AF-A0A0H3JZA8-F1-model_v7',
        format: 'mmcif',
        granted_capabilities: ['external-fetch:structure'],
      });
      await expect(page.getByText('Structure not found')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-error-state"]')).toHaveCount(0);
      expectNoRendererFailures();
    }
  );

  thrLTest(
    'CDS with internal-stop translation follows the real sidecar ineligible contract without drawer error',
    async ({ page, workspace }) => {
      const expectNoRendererFailures = captureRendererFailures(page);
      await page.evaluate(() => {
        window.__WAYPOINT_E2E_MOLSTAR_STUB__ = true;
      });

      await mockExternalFetches(page, [
        {
          urlIncludes: '/external/uniprot/by-sequence',
          status: 200,
          body: uniprotBySequenceInternalStopBody('MA*D'),
        },
        {
          urlIncludes: '/external/uniprot/search',
          status: 200,
          body: JSON.stringify({ hits: [] }),
        },
        {
          urlIncludes: '/external/alphafold/validate',
          status: 200,
          body: JSON.stringify({ accession: null, mean_plddt: null, exists: false }),
        },
        {
          urlIncludes: '/external/resource/by-external-id',
          status: 404,
          body: JSON.stringify({ detail: { error: 'not_found' } }),
        },
        { urlIncludes: '/external/fetch', status: 404, body: 'not found' },
      ]);

      await page.evaluate(async () => {
        const fn = (window as Window & { __clearExternalResourceCache?: () => Promise<void> })
          .__clearExternalResourceCache;
        if (fn) await fn();
      });

      const internalStopFixture = workspace.files.find((file) =>
        file.endsWith('structure-internal-stop-synthetic.gb')
      );
      if (!internalStopFixture) {
        throw new Error('internal-stop structure fixture was not copied into the test workspace');
      }

      const opened = await page.evaluate(
        (path) => window.__test!.openFileAndGetDocument(path),
        resolveMigratedFixtureSequence(workspace.dir, internalStopFixture)
      );
      expect(opened).not.toBeNull();

      let openedDrawer: { ok: boolean; reason?: string; request?: unknown } | undefined;
      await expect
        .poll(
          async () => {
            openedDrawer = await page.evaluate(
              ({ documentId, label }) =>
                window.__test!.openStructureDrawerForCdsLabel(documentId, label),
              { documentId: opened!.documentId, label: 'internal_stop_cds' }
            );
            return openedDrawer;
          },
          { timeout: 10_000 }
        )
        .toMatchObject({ ok: true });

      expect(
        (
          openedDrawer?.request as
            | {
                translation?: string;
                proteinIdentity?: { sequence?: { canonicalLookupSequence?: string } };
              }
            | undefined
        )?.proteinIdentity?.sequence?.canonicalLookupSequence
      ).toBe('MA*D');

      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 10_000 }
        )
        .toBe('no_match');

      const finalState = await page.evaluate(() => window.__test!.getStructureDrawerState());
      expect(finalState.error).toBeNull();
      await expect(page.locator('[data-testid="no-structure-placeholder"]')).toBeVisible();
      await expect(page.getByText('Protein canonicalization mismatch')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-hit-results"]')).toHaveCount(0);

      const bySequenceCalls = await page.evaluate(() =>
        (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
          entry.url.includes('/external/uniprot/by-sequence')
        )
      );
      expect(bySequenceCalls).toHaveLength(1);
      expect(JSON.parse(bySequenceCalls[0].body ?? '{}')).toMatchObject({
        sequence: 'MA*D',
        canonical_form_hint: 'waypoint-protein-v2',
        granted_capabilities: ['external-fetch:annotation', 'external-fetch:xref-resolution'],
      });
      expect(bySequenceCalls[0].status).toBe(200);
      expectNoRendererFailures();
    }
  );

  thrLTest(
    'Open in pane waits for destination load, then collapses the drawer and keeps one host',
    async ({ page, workspace }) => {
      await page.evaluate(() => {
        window.__WAYPOINT_E2E_MOLSTAR_STUB__ = true;
      });
      await mockExternalFetches(page, [
        {
          urlIncludes: '/external/uniprot/by-sequence',
          status: 200,
          body: uniprotBySequenceMissBody(THRL_REQUEST.translation),
        },
        {
          urlIncludes: '/external/alphafold/validate',
          status: 200,
          body: JSON.stringify({
            accession: 'P0AD86',
            mean_plddt: 84.5,
            exists: true,
            latest_version: 6,
            cif_url: 'https://alphafold.ebi.ac.uk/files/AF-P0AD86-F1-model_v6.cif',
          }),
        },
        ...p0ad86ResourceMocks(),
      ]);

      const opened = await page.evaluate(
        async (path) => window.__test!.openFileAndGetDocument(path),
        workspace.gbFile
      );
      expect(opened).not.toBeNull();
      await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
      await page.evaluate((req) => window.__test!.openStructureDrawer(req), {
        ...THRL_REQUEST,
        entityId: opened!.documentId,
      });

      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 10_000 }
        )
        .toMatch(/rendering|ready/);
      await commitFirstStructureCandidate(page, 'P0AD86');
      await expect(page.locator('[data-testid="structure-drawer-expand-to-tab"]')).toBeVisible();

      await page.click('[data-testid="structure-drawer-expand-to-tab"]');

      await expect(page.locator('[role="tab"][data-tab-type="structure"]')).toBeVisible();

      await expect(page.locator('[data-testid="structure-drawer-content"]')).toHaveCount(0, {
        timeout: 10_000,
      });
      await expect(page.locator('[data-testid="structure-3d-panel"]')).toHaveCount(1, {
        timeout: 10_000,
      });
      await expect(page.getByText('Structure not found')).toHaveCount(0);

      await expect(page.locator('[role="tab"][data-tab-type="sequence"]')).toBeVisible();
    }
  );

  thrLTest(
    'all resolver steps miss → drawer shows the no-match placeholder',
    async ({ page, workspace }) => {
      await mockExternalFetches(page, [
        {
          urlIncludes: '/external/uniprot/by-sequence',
          status: 200,
          body: JSON.stringify({
            md5: '',
            query_identity: {
              kind: 'protein_sequence',
              normalized_length: THRL_REQUEST.translation.length,
              checksum_md5: '',
              checksum_sha256: '',
              canonical_form: 'waypoint-protein-v2',
              canonical_lookup_sequence: THRL_REQUEST.translation,
              canonical_form_applied: true,
              ineligible: false,
              evidence: [],
            },
            hits: [],
          }),
        },
        {
          urlIncludes: '/external/uniprot/search',
          status: 200,
          body: JSON.stringify({ hits: [] }),
        },
        {
          urlIncludes: '/external/alphafold/validate',
          status: 200,
          body: JSON.stringify({ accession: null, mean_plddt: null, exists: false }),
        },
        { urlIncludes: '/external/fetch', status: 404, body: 'not found' },
        {
          urlIncludes: '/external/resource/by-external-id',
          status: 404,
          body: JSON.stringify({ detail: { error: 'not_found' } }),
        },
      ]);

      await page.evaluate(async () => {
        const fn = (window as Window & { __clearExternalResourceCache?: () => Promise<void> })
          .__clearExternalResourceCache;
        if (fn) await fn();
      });

      const opened = await page.evaluate(
        (path) => window.__test!.openFileAndGetDocument(path),
        workspace.gbFile
      );
      expect(opened).not.toBeNull();
      await page.evaluate((req) => window.__test!.openStructureDrawer(req), {
        ...THRL_REQUEST,
        entityId: opened!.documentId,
      });

      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 10_000 }
        )
        .toBe('no_match');

      await expect(page.locator('[data-testid="no-structure-placeholder"]')).toBeVisible();
      await expect(page.locator('[data-testid="structure-hit-results"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="structure-drawer-header"]')).toBeVisible();
      await expect(page.locator('[data-testid="structure-drawer-footer"]')).toHaveCount(0);
    }
  );
});

mg1655Test.describe('Structure drawer RNA search — L3', () => {
  mg1655Test.beforeEach(async ({ page }) => {
    await page.waitForFunction(() => Boolean(window.__test), { timeout: 15000 });
    await page.evaluate(async () => {
      const clearExternalResourceCache = (
        window as Window & { __clearExternalResourceCache?: () => Promise<void> }
      ).__clearExternalResourceCache;
      if (clearExternalResourceCache) await clearExternalResourceCache();
      const clearStructureCache = (
        window as Window & { __clearStructureCache?: () => Promise<void> }
      ).__clearStructureCache;
      if (clearStructureCache) await clearStructureCache();
      await window.__test?.clearStructureBytesCacheForTest?.();
    });
  });

  liveMolstarMg1655Test(
    'RNA RCSB sequence hit renders a real RNA PDB candidate in live Molstar',
    async ({ page, workspace }) => {
      test.setTimeout(120_000);
      const expectNoRendererFailures = captureRendererFailures(page);

      await logExternalFetches(page);
      await mockExternalFetches(page, [
        {
          urlIncludes: '/external/rcsb/sequence-search',
          status: 200,
          body: JSON.stringify({
            hits: [
              {
                identifier: '5GAD_1',
                pdb_id: '5GAD',
                entity_id: '1',
                score: 100,
                sequence_identity: 1,
                evalue: 0,
                bit_score: 114,
              },
            ],
          }),
        },
        {
          urlIncludes: '/external/resource/by-external-id',
          status: 204,
          body: null,
        },
        {
          urlIncludes: '/external/fetch',
          status: 200,
          body: JSON.stringify({
            external_resource_id: 'e2e-rcsb-5GAD',
            cache_hit: false,
            license: 'CC0',
            attribution: 'RCSB Protein Data Bank; PDB ID 5GAD',
            metadata: {
              pdb_id: '5GAD',
              title: 'Signal recognition particle 4.5S RNA complex',
              experimental_method: 'X-RAY DIFFRACTION',
              resolution: 3.2,
              chain_count: 2,
              chain_ids: ['A', 'B'],
              chains: [{ polymer_type: 'RNA', description: '4.5S RNA' }],
              organism: 'Escherichia coli',
              provider_url: 'https://www.rcsb.org/structure/5GAD',
            },
          }),
        },
        {
          urlIncludes: '/external/structure/bytes',
          status: 200,
          body: RCSB_5GAD_PDB,
          contentType: 'chemical/x-pdb',
          headers: { 'X-Structure-Format': 'pdb' },
        },
      ]);

      const opened = await page.evaluate(
        (path) => window.__test!.openFileAndGetDocument(path),
        workspace.gbFile
      );
      expect(opened).not.toBeNull();

      let openedDrawer: { ok: boolean; reason?: string; request?: unknown } | undefined;
      await expect
        .poll(
          async () => {
            openedDrawer = await page.evaluate(
              ({ documentId, label }) =>
                window.__test!.openStructureDrawerForAnnotationLabel(documentId, label),
              {
                documentId: opened!.documentId,
                label: 'ffs',
              }
            );
            return openedDrawer;
          },
          { timeout: 20_000 }
        )
        .toMatchObject({ ok: true });
      expect(openedDrawer).toMatchObject({
        ok: true,
        request: expect.objectContaining({
          moleculeType: 'rna',
          cdsLabel: 'ffs',
        }),
      });

      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 20_000 }
        )
        .toMatch(/rendering|ready/);
      await expect(page.locator('[data-testid="structure-hit-count"]')).toHaveText('1 result');
      await expect(page.locator('[data-testid="structure-source-counts"]')).toContainText('1 PDB');
      await expect
        .poll(
          async () =>
            page.evaluate(
              () =>
                (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
                  entry.url.includes('/external/structure/bytes')
                ).length
            ),
          { timeout: 20_000 }
        )
        .toBe(0);
      await commitFirstStructureCandidate(page, '5GAD entity 1');

      const panel = page
        .locator('[data-testid="structure-drawer-content"]')
        .locator('[data-testid="structure-3d-panel"]');
      await expect(panel).toBeVisible({ timeout: 10_000 });
      await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 30_000 });
      await expect(page.locator('[data-testid="molstar-viewer-stub"]')).toHaveCount(0);
      const structureId = await panel.getAttribute('data-structure-id');
      expect(structureId).toContain('RCSB:5GAD:ENTRY:ENTITY:1');
      await expect
        .poll(
          async () => {
            const diagnostics = await drawerRepresentationDiagnostic(page, '5GAD');
            return {
              connected: diagnostics?.isConnected ?? false,
              structureCount: diagnostics?.structureCount ?? 0,
              representationCount: diagnostics?.representationCount ?? 0,
              key: diagnostics?.key ?? null,
            };
          },
          { timeout: 30_000 }
        )
        .toMatchObject({
          connected: true,
          structureCount: expect.any(Number),
          representationCount: expect.any(Number),
        });
      await expectMolstarCanvasPainted(page);
      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 10_000 }
        )
        .toBe('ready');

      const fetchLog = await page.evaluate(() => window.__WAYPOINT_E2E_FETCH_LOG__ ?? []);
      const requestUrls = fetchLog.map((entry) => entry.url).join('\n');
      const requestBodies = fetchLog.map((entry) => entry.body ?? '').join('\n');
      const structureByteCalls = fetchLog.filter((entry) =>
        entry.url.includes('/external/structure/bytes')
      );
      expect(requestBodies).toContain('"sequence_type":"rna"');
      expect(requestBodies).toContain('"external_id":"RCSB:5GAD:ENTRY:ENTITY:1"');
      expect(structureByteCalls).toHaveLength(1);
      expect(JSON.parse(structureByteCalls[0].body ?? '{}')).toMatchObject({
        provider: 'rcsb',
        external_id: 'RCSB:5GAD:ENTRY',
        pdb_id: '5GAD',
        format: 'mmcif',
        granted_capabilities: ['external-fetch:structure'],
      });
      expect(requestUrls).not.toContain('/external/alphafold');
      expect(requestUrls).not.toContain('/external/uniprot');
      expectNoRendererFailures();
    }
  );

  mg1655Test(
    'RNA annotation with an RCSB sequence hit previews and accepts a PDB candidate without protein fallbacks',
    async ({ page, workspace }) => {
      test.setTimeout(90_000);
      const expectNoRendererFailures = captureRendererFailures(page);

      await page.evaluate(() => {
        window.__WAYPOINT_E2E_MOLSTAR_STUB__ = true;
        window.__WAYPOINT_E2E_MOLSTAR_FETCH_BYTES__ = true;
      });

      await logExternalFetches(page);
      await mockExternalFetches(page, [
        {
          urlIncludes: '/external/rcsb/sequence-search',
          status: 200,
          body: JSON.stringify({
            hits: [
              {
                identifier: '5GAD_1',
                pdb_id: '5GAD',
                entity_id: '1',
                score: 100,
                sequence_identity: 1,
                evalue: 0,
                bit_score: 114,
              },
            ],
          }),
        },
        {
          urlIncludes: '/external/resource/by-external-id',
          status: 204,
          body: null,
        },
        {
          urlIncludes: '/external/fetch',
          status: 200,
          body: JSON.stringify({
            external_resource_id: 'e2e-rcsb-5GAD',
            cache_hit: false,
            license: 'CC0',
            attribution: 'RCSB Protein Data Bank; PDB ID 5GAD',
            metadata: {
              pdb_id: '5GAD',
              title: 'Signal recognition particle 4.5S RNA complex',
              experimental_method: 'X-RAY DIFFRACTION',
              resolution: 3.2,
              chain_count: 2,
              chain_ids: ['A', 'B'],
              chains: [{ polymer_type: 'RNA', description: '4.5S RNA' }],
              organism: 'Escherichia coli',
              provider_url: 'https://www.rcsb.org/structure/5GAD',
            },
          }),
        },
        {
          urlIncludes: '/external/structure/bytes',
          status: 200,
          body: RCSB_3OAA_PDB,
          contentType: 'chemical/x-pdb',
          headers: { 'X-Structure-Format': 'pdb' },
        },
      ]);

      const opened = await page.evaluate(
        (path) => window.__test!.openFileAndGetDocument(path),
        workspace.gbFile
      );
      expect(opened).not.toBeNull();

      let openedDrawer: { ok: boolean; reason?: string; request?: unknown } | undefined;
      await expect
        .poll(
          async () => {
            openedDrawer = await page.evaluate(
              ({ documentId, label }) =>
                window.__test!.openStructureDrawerForAnnotationLabel(documentId, label),
              {
                documentId: opened!.documentId,
                label: 'ffs',
              }
            );
            return openedDrawer;
          },
          { timeout: 20_000 }
        )
        .toMatchObject({ ok: true });
      expect(openedDrawer).toMatchObject({
        ok: true,
        request: expect.objectContaining({
          moleculeType: 'rna',
          cdsLabel: 'ffs',
        }),
      });

      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 20_000 }
        )
        .toMatch(/rendering|ready/);

      const resolvedState = await page.evaluate(() => window.__test!.getStructureDrawerState());
      expect(resolvedState.currentStep).toBe('rcsb_sequence');
      expect(
        (
          resolvedState.resolved as {
            source?: string;
            structure?: { kind?: string; pdbId?: string; providerIdentityKey?: string };
          } | null
        )?.structure
      ).toMatchObject({
        kind: 'pdb',
        pdbId: '5GAD',
        providerIdentityKey: 'RCSB:5GAD:ENTRY:ENTITY:1',
      });

      await expect(page.locator('[data-testid="structure-hit-count"]')).toHaveText('1 result');
      await expect(page.locator('[data-testid="structure-source-counts"]')).toContainText('1 PDB');
      await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveCount(
        0
      );
      await commitFirstStructureCandidate(page, '5GAD entity 1');

      const panel = page
        .locator('[data-testid="structure-drawer-content"]')
        .locator('[data-testid="structure-3d-panel"]');
      await expect(panel).toBeVisible({ timeout: 10_000 });
      await expect(page.locator('[data-testid="molstar-viewer-stub"]')).toHaveAttribute(
        'data-load-status',
        'loaded',
        { timeout: 20_000 }
      );
      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 10_000 }
        )
        .toBe('ready');
      await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveText(
        '5GAD entity 1'
      );
      await expect(page.locator('[data-testid="structure-selected-source-link"]')).toHaveAttribute(
        'href',
        'https://www.rcsb.org/structure/5GAD'
      );
      await expect(page.locator('[data-testid="structure-error-state"]')).toHaveCount(0);
      await expect(page.getByText('Structure not found')).toHaveCount(0);

      const fetchLog = await page.evaluate(() => window.__WAYPOINT_E2E_FETCH_LOG__ ?? []);
      const requestUrls = fetchLog.map((entry) => entry.url).join('\n');
      const requestBodies = fetchLog.map((entry) => entry.body ?? '').join('\n');
      const sequenceSearchCalls = fetchLog.filter((entry) =>
        entry.url.includes('/external/rcsb/sequence-search')
      );
      const structureByteCalls = fetchLog.filter((entry) =>
        entry.url.includes('/external/structure/bytes')
      );
      expect(sequenceSearchCalls).toHaveLength(1);
      expect(requestBodies).toContain('"sequence_type":"rna"');
      expect(requestBodies).toContain('"external_id":"RCSB:5GAD:ENTRY:ENTITY:1"');
      expect(requestBodies).toContain('"pdb_id":"5GAD"');
      expect(structureByteCalls).toHaveLength(1);
      expect(JSON.parse(structureByteCalls[0].body ?? '{}')).toMatchObject({
        provider: 'rcsb',
        external_id: 'RCSB:5GAD:ENTRY',
        pdb_id: '5GAD',
      });
      expect(JSON.parse(structureByteCalls[0].body ?? '{}')).not.toHaveProperty('pdb_entity_id');
      expect(requestUrls).not.toContain('/external/alphafold');
      expect(requestUrls).not.toContain('/external/uniprot');
      expectNoRendererFailures();
    }
  );

  mg1655Test(
    'RNA no-hit annotation uses RCSB sequence search and does not fall back to AlphaFold',
    async ({ page, workspace }) => {
      test.setTimeout(90_000);
      const expectNoRendererFailures = captureRendererFailures(page);

      await page.evaluate(() => {
        window.__WAYPOINT_E2E_MOLSTAR_STUB__ = true;
      });

      await logExternalFetches(page);
      await mockExternalFetches(page, [
        {
          urlIncludes: '/external/rcsb/sequence-search',
          status: 204,
          body: null,
        },
      ]);

      const opened = await page.evaluate(
        (path) => window.__test!.openFileAndGetDocument(path),
        workspace.gbFile
      );
      expect(opened).not.toBeNull();

      await expect
        .poll(
          async () =>
            page.evaluate(
              (documentId) =>
                window.__test!.openStructureDrawerForAnnotationLabel(documentId, '__missing__'),
              opened!.documentId
            ),
          { timeout: 20_000 }
        )
        .toMatchObject({
          ok: false,
          reason: expect.stringContaining('Structure annotation not found'),
        });

      const openedDrawer = await page.evaluate(
        ({ documentId, label }) =>
          window.__test!.openStructureDrawerForAnnotationLabel(documentId, label),
        {
          documentId: opened!.documentId,
          label: 'chiX',
        }
      );
      expect(openedDrawer).toMatchObject({
        ok: true,
        request: expect.objectContaining({
          moleculeType: 'rna',
          cdsLabel: 'chiX',
        }),
      });

      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 20_000 }
        )
        .toMatch(/^(no_match|error)$/);
      const finalState = await page.evaluate(() => window.__test!.getStructureDrawerState());
      if (finalState.status !== 'no_match') {
        const fetchLog = await page.evaluate(() => window.__WAYPOINT_E2E_FETCH_LOG__ ?? []);
        throw new Error(
          `Expected RNA no-hit to land in no_match.\nDrawer state: ${JSON.stringify(
            finalState,
            null,
            2
          )}\nExternal fetch log: ${JSON.stringify(fetchLog, null, 2)}`
        );
      }
      await expect(page.locator('[data-testid="no-structure-placeholder"]')).toBeVisible();
      await expect(page.getByText('No RNA structure available')).toBeVisible();
      await expect(page.getByText(/AlphaFold DB does not provide RNA predictions/)).toBeVisible();
      await expect(page.locator('[data-testid="structure-3d-panel"]')).toHaveCount(0);

      const fetchLog = await page.evaluate(() => window.__WAYPOINT_E2E_FETCH_LOG__ ?? []);
      const requestUrls = fetchLog.map((entry) => entry.url).join('\n');
      const requestBodies = fetchLog.map((entry) => entry.body ?? '').join('\n');
      expect(fetchLog.some((entry) => entry.url.includes('/external/rcsb/sequence-search'))).toBe(
        true
      );
      expect(requestBodies).toContain('"sequence_type":"rna"');
      expect(requestUrls).not.toContain('/external/alphafold');
      expect(requestUrls).not.toContain('/external/uniprot');
      expectNoRendererFailures();
    }
  );
});

mg1655Test.describe('Structure drawer protein-RNA co-complex — L3', () => {
  mg1655Test.beforeEach(async ({ page }) => {
    await page.waitForFunction(() => Boolean(window.__test), { timeout: 15000 });
    await page.evaluate(async () => {
      const clearExternalResourceCache = (
        window as Window & { __clearExternalResourceCache?: () => Promise<void> }
      ).__clearExternalResourceCache;
      if (clearExternalResourceCache) await clearExternalResourceCache();
      const clearStructureCache = (
        window as Window & { __clearStructureCache?: () => Promise<void> }
      ).__clearStructureCache;
      if (clearStructureCache) await clearStructureCache();
      await window.__test?.clearStructureBytesCacheForTest?.();
    });
  });

  liveMolstarMg1655Test(
    'protein CDS can accept and render a real protein-RNA complex without switching to RNA search',
    async ({ page, workspace }) => {
      test.setTimeout(120_000);
      const expectNoRendererFailures = captureRendererFailures(page);

      await logExternalFetches(page);
      await mockExternalFetches(page, [
        {
          urlIncludes: '/external/structure/bytes',
          status: 200,
          body: RCSB_5GAD_PDB,
          contentType: 'chemical/x-pdb',
          headers: { 'X-Structure-Format': 'pdb' },
        },
      ]);

      const opened = await page.evaluate(
        (path) => window.__test!.openFileAndGetDocument(path),
        workspace.gbFile
      );
      expect(opened).not.toBeNull();

      await page.evaluate((resolverResult) => {
        window.__test!.setStructureDrawerResolverResultForTest(resolverResult);
      }, ffhProteinRnaCandidateResult());

      let openedDrawer: { ok: boolean; reason?: string; request?: unknown } | undefined;
      await expect
        .poll(
          async () => {
            openedDrawer = await page.evaluate(
              ({ documentId, label }) =>
                window.__test!.openStructureDrawerForAnnotationLabel(documentId, label),
              {
                documentId: opened!.documentId,
                label: 'ffh',
              }
            );
            return openedDrawer;
          },
          { timeout: 20_000 }
        )
        .toMatchObject({ ok: true });
      expect(openedDrawer).toMatchObject({
        ok: true,
        request: expect.objectContaining({
          cdsLabel: 'ffh',
          proteinIdentity: expect.objectContaining({
            sequence: expect.objectContaining({
              kind: 'protein_sequence',
              length: 453,
            }),
          }),
        }),
      });

      await expect
        .poll(
          async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
          { timeout: 20_000 }
        )
        .toMatch(/rendering|ready/);
      const resolvedState = await page.evaluate(() => window.__test!.getStructureDrawerState());
      expect(resolvedState.currentStep).toBe('protein_sequence');
      expect(
        (
          resolvedState.resolved as {
            structure?: { kind?: string; pdbId?: string; providerIdentityKey?: string };
            candidates?: Array<{ metadata?: { polymerTypes?: string[] } }>;
          } | null
        )?.structure
      ).toMatchObject({
        kind: 'pdb',
        pdbId: '5GAD',
        providerIdentityKey: 'RCSB:5GAD:ENTRY:ENTITY:35',
      });

      const drawer = page.locator('[data-testid="structure-drawer-content"]');
      await expect(drawer.locator('[data-testid="structure-hit-count"]')).toHaveText('1 result');
      await expect(drawer.locator('[data-testid="structure-source-counts"]')).toContainText(
        '1 PDB'
      );
      const row = drawer.locator('[data-testid="structure-candidate-row"]').first();
      await expect(row).toContainText('5GAD Ffh RNP');
      await expect(row).toContainText('RNP');
      await commitFirstStructureCandidate(page, '5GAD Ffh RNP');

      const panel = drawer.locator('[data-testid="structure-3d-panel"]');
      await expect(panel).toBeVisible({ timeout: 10_000 });
      await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 30_000 });
      await expect(page.locator('[data-testid="molstar-viewer-stub"]')).toHaveCount(0);
      const structureId = await panel.getAttribute('data-structure-id');
      expect(structureId).toContain('RCSB:5GAD:ENTRY:ENTITY:35');
      await expect
        .poll(
          async () => {
            const diagnostics = await drawerRepresentationDiagnostic(page, '5GAD');
            return {
              connected: diagnostics?.isConnected ?? false,
              structureCount: diagnostics?.structureCount ?? 0,
              representationCount: diagnostics?.representationCount ?? 0,
            };
          },
          { timeout: 30_000 }
        )
        .toMatchObject({
          connected: true,
          structureCount: expect.any(Number),
          representationCount: expect.any(Number),
        });
      await expectMolstarCanvasPainted(page);

      const fetchLog = await page.evaluate(() => window.__WAYPOINT_E2E_FETCH_LOG__ ?? []);
      const requestUrls = fetchLog.map((entry) => entry.url).join('\n');
      const requestBodies = fetchLog.map((entry) => entry.body ?? '').join('\n');
      expect(requestUrls).not.toContain('/external/rcsb/sequence-search');
      expect(requestUrls).not.toContain('/external/alphafold');
      expect(requestUrls).not.toContain('/external/uniprot');
      expect(requestBodies).toContain('"external_id":"RCSB:5GAD:ENTRY"');
      expect(requestBodies).toContain('"pdb_id":"5GAD"');
      expectNoRendererFailures();
    }
  );
});

thrLTest.describe('structure lifecycle receipts', () => {
  type Event = { event?: string; properties?: Record<string, unknown> };
  type Collector = {
    url: string;
    cursor(): number;
    eventsSince(after?: number): Event[];
    waitForAcceptedEvent(
      predicate: (event: Event) => boolean,
      options?: { after?: number; timeoutMs?: number }
    ): Promise<Event>;
    waitForTrafficQuiet(options?: { quietMs?: number; timeoutMs?: number }): Promise<number>;
    findLeaks(values: string[], options?: { ignoreReplay?: boolean }): unknown[];
    close(): Promise<void>;
  };
  let collector: Collector;
  let previous: { POSTHOG_HOST?: string; POSTHOG_API_KEY?: string };
  const key = ['phc', 'e2e3351', 'structure', 'fixture'].join('_');
  thrLTest.beforeAll(async () => {
    const importEsm = new Function('specifier', 'return import(specifier)') as (
      specifier: string
    ) => Promise<{
      startPostHogTestCollector(options: {
        apiKey: string;
        allowedOrigin: string;
      }): Promise<Collector>;
    }>;
    const { startPostHogTestCollector } = await importEsm(
      pathToFileURL(join(__dirname, '../../tools/devops/analytics/posthog-test-collector.mjs')).href
    );
    collector = await startPostHogTestCollector({ apiKey: key, allowedOrigin: 'file://' });
    previous = {
      POSTHOG_HOST: process.env.POSTHOG_HOST,
      POSTHOG_API_KEY: process.env.POSTHOG_API_KEY,
    };
    process.env.POSTHOG_HOST = collector.url;
    process.env.POSTHOG_API_KEY = key;
  });
  thrLTest.afterAll(async () => {
    for (const name of ['POSTHOG_HOST', 'POSTHOG_API_KEY'] as const) {
      if (previous?.[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
    await collector?.close();
  });
  thrLTest.beforeEach(async ({ page, workspace }) => {
    const associationPrompt = page.getByRole('status').filter({
      hasText: 'Make DNAForge the default app for',
    });
    await page.addLocatorHandler(associationPrompt, async () => {
      await associationPrompt.getByRole('button', { name: 'Not now', exact: true }).click();
    });
    await page.evaluate((path) => window.__test!.openFileAndGetDocument(path), workspace.gbFile);
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await page.evaluate(async () => {
      await window.__test!.setAnalyticsConsent(true);
      await window.__test!.clearStructureBytesCacheForTest();
    });
  });
  const isStructure = (event: Event) =>
    event.event === 'workflow_action_observed' && event.properties?.workflow === 'structure';
  async function receipt(phase: string, action: string, after: number) {
    return collector.waitForAcceptedEvent(
      (event) =>
        isStructure(event) &&
        event.properties?.action_phase === phase &&
        event.properties?.workflow_action === action,
      { after, timeoutMs: 15_000 }
    );
  }
  async function openRequest(
    page: import('playwright').Page,
    path: string,
    label = 'E2E3351_PRIVATE_PROTEIN'
  ) {
    const opened = await page.evaluate(
      (source) => window.__test!.openFileAndGetDocument(source),
      path
    );
    expect(opened).not.toBeNull();
    const request = {
      translation: 'M'.repeat(287),
      cdsLabel: label,
      entityId: opened!.documentId,
      hints: { geneName: 'atpG' },
    };
    await page.evaluate((req) => window.__test!.openStructureDrawer(req), request);
    return request;
  }
  async function readyGeometry(page: import('playwright').Page, selected: string) {
    const drawer = page.getByTestId('structure-drawer-content');
    await expect(drawer.getByTestId('structure-selected-candidate-label')).toHaveText(selected);
    await expect(drawer.getByTestId('structure-3d-panel')).toHaveAttribute(
      'data-render-state',
      'loaded',
      { timeout: 30_000 }
    );
    await expect(page.getByTestId('molstar-viewer-stub')).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => window.__test!.getStructureDrawerState().status), {
        timeout: 30_000,
      })
      .toBe('ready');
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            (await window.__test!.getStructurePluginSummary()).some(
              (item) =>
                item.hasPlugin &&
                item.isConnected &&
                item.structureCount > 0 &&
                item.representationCount > 0
            )
          ),
        { timeout: 30_000 }
      )
      .toBe(true);
    await expectMolstarCanvasPainted(page);
  }
  async function oneTerminal(actionId: unknown, after: number) {
    await collector.waitForTrafficQuiet({ quietMs: 350, timeoutMs: 10_000 });
    const terminals = collector
      .eventsSince(after)
      .filter(
        (event) =>
          isStructure(event) &&
          event.properties?.action_id === actionId &&
          ['result', 'error', 'cancel'].includes(String(event.properties?.action_phase))
      );
    expect(terminals).toHaveLength(1);
  }

  liveMolstarThrLTest(
    'E2E-3351 structure lifecycle carries opening through real candidate remount and alternate viewing',
    async ({ page, workspace }) => {
      test.setTimeout(120_000);
      const noRendererFailures = captureRendererFailures(page);
      await mockAtpGStructureByteFetches(page);
      await page.evaluate(
        (result) => window.__test!.setStructureDrawerResolverResultForTest(result),
        atpGComplexCandidateResult()
      );
      const after = collector.cursor();
      const request = await openRequest(page, workspace.gbFile);
      const started = await receipt('start', 'open', after);
      await commitFirstStructureCandidate(page, '1FS0');
      await readyGeometry(page, '1FS0');
      const terminal = await receipt('result', 'open', after);
      expect(terminal.properties).toMatchObject({
        action_id: started.properties!.action_id,
        workflow_status: 'ready',
      });
      const committed = collector
        .eventsSince(after)
        .find((event) => isStructure(event) && event.properties?.workflow_action === 'commit');
      expect(committed?.properties?.operation_id).toBe(started.properties!.action_id);
      await oneTerminal(started.properties!.action_id, after);

      const alternateAfter = collector.cursor();
      await page.getByTestId('structure-candidate-toggle').click();
      await page.getByTestId('structure-candidate-row').filter({ hasText: '3OAA' }).click();
      await readyGeometry(page, '3OAA');
      const viewStart = await receipt('start', 'view', alternateAfter);
      const viewResult = await receipt('result', 'view', alternateAfter);
      expect(viewResult.properties!.action_id).toBe(viewStart.properties!.action_id);
      expect(viewStart.properties!.action_id).not.toBe(started.properties!.action_id);
      expect(
        collector
          .eventsSince(alternateAfter)
          .filter((event) => isStructure(event) && event.properties?.workflow_action === 'open')
      ).toEqual([]);
      await oneTerminal(viewStart.properties!.action_id, alternateAfter);

      const reusedAfter = collector.cursor();
      await page.evaluate((req) => window.__test!.openStructureDrawer(req), request);
      await readyGeometry(page, '3OAA');
      await collector.waitForAcceptedEvent(
        (event) =>
          isStructure(event) &&
          event.properties?.workflow_action === 'view' &&
          event.properties?.workflow_status === 'ready' &&
          event.properties?.cached === false,
        { after: reusedAfter }
      );
      expect(
        collector
          .eventsSince(reusedAfter)
          .filter((event) => isStructure(event) && event.properties?.action_phase === 'start')
      ).toEqual([]);
      expect(
        collector.findLeaks(
          [
            workspace.gbFile,
            workspace.dir,
            request.entityId,
            request.translation,
            request.cdsLabel,
          ],
          { ignoreReplay: true }
        )
      ).toEqual([]);
      noRendererFailures();
    }
  );

  thrLTest(
    'E2E-3351 structure lifecycle closes an unresolved opening once and completes fresh no-match honestly',
    async ({ page, workspace }) => {
      await page.evaluate(() =>
        window.__test!.setStructureDrawerResolverResultForTest(null, 60_000)
      );
      const opened = await page.evaluate(
        (path) => window.__test!.openFileAndGetDocument(path),
        workspace.gbFile
      );
      const after = collector.cursor();
      await page.evaluate((entityId) => {
        void window.__test!.openStructureDrawer({
          translation: 'MACDEFGHIKLMNPQRSTVWY',
          entityId,
          hints: {},
        });
      }, opened!.documentId);
      await expect(page.getByTestId('structure-drawer-content')).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => window.__test!.getStructureDrawerState().status))
        .toBe('resolving');
      await page.getByTestId('structure-drawer-close').click();
      const started = await receipt('start', 'open', after);
      const cancelled = await receipt('cancel', 'open', after);
      expect(cancelled.properties!.action_id).toBe(started.properties!.action_id);
      await expect(page.getByTestId('structure-drawer-content')).toBeHidden();
      await oneTerminal(started.properties!.action_id, after);
      await page.evaluate(() => window.__test!.setStructureDrawerResolverResultForTest(null));
      const next = collector.cursor();
      await openRequest(page, workspace.gbFile, 'E2E3351_NO_MATCH_PRIVATE');
      const result = await receipt('result', 'open', next);
      expect(result.properties).toMatchObject({
        workflow_status: 'no_match',
        result_count: 0,
        cached: false,
      });
      expect(result.properties!.action_id).not.toBe(started.properties!.action_id);
      await expect
        .poll(() => page.evaluate(() => window.__test!.getStructureDrawerState().status))
        .toBe('no_match');
      await expect(page.getByTestId('structure-3d-panel')).toHaveCount(0);
      await oneTerminal(result.properties!.action_id, next);
      expect(
        collector.findLeaks(
          [workspace.gbFile, workspace.dir, 'E2E3351_NO_MATCH_PRIVATE', 'MACDEFGHIKLMNPQRSTVWY'],
          { ignoreReplay: true }
        )
      ).toEqual([]);
    }
  );

  liveMolstarThrLTest(
    'E2E-3351 structure lifecycle retains a real byte-load failure then recovers without another provider lookup',
    async ({ page, workspace }) => {
      test.setTimeout(120_000);
      await mockAtpGStructureByteFetches(page);
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        let rejected = false;
        window.fetch = async (input, init) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (!rejected && url.includes('/external/structure/bytes')) {
            rejected = true;
            return new Response('fixture unavailable', { status: 502 });
          }
          return original(input, init);
        };
      });
      await page.evaluate(
        (result) => window.__test!.setStructureDrawerResolverResultForTest(result),
        atpGComplexCandidateResult()
      );
      const after = collector.cursor();
      await openRequest(page, workspace.gbFile);
      const started = await receipt('start', 'open', after);
      await page.getByTestId('structure-candidate-row').filter({ hasText: '1FS0' }).click();
      await expect
        .poll(() => page.evaluate(() => window.__test!.getStructureDrawerState().status), {
          timeout: 30_000,
        })
        .toBe('error');
      const failed = await receipt('error', 'open', after);
      expect(failed.properties!.action_id).toBe(started.properties!.action_id);
      await oneTerminal(started.properties!.action_id, after);
      const recoveryAfter = collector.cursor();
      await page.getByTestId('structure-error-retry').click();
      await page.getByTestId('structure-candidate-row').filter({ hasText: '1FS0' }).click();
      await readyGeometry(page, '1FS0');
      const recovered = await receipt('result', 'view', recoveryAfter);
      expect(recovered.properties!.action_id).not.toBe(started.properties!.action_id);
      expect(
        collector
          .eventsSince(recoveryAfter)
          .filter((event) => isStructure(event) && event.properties?.workflow_action === 'open')
      ).toEqual([]);
      await oneTerminal(recovered.properties!.action_id, recoveryAfter);
    }
  );

  liveMolstarThrLTest(
    'E2E-3351 structure lifecycle closes a pending real viewer remount without an orphan terminal',
    async ({ page, workspace }) => {
      test.setTimeout(120_000);
      await mockAtpGStructureByteFetches(page);
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        const held = new Promise<void>((resolve) => {
          (window as Window & { __e2e3351Release?: () => void }).__e2e3351Release = resolve;
        });
        window.fetch = async (input, init) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes('/external/structure/bytes')) await held;
          return original(input, init);
        };
      });
      await page.evaluate(
        (result) => window.__test!.setStructureDrawerResolverResultForTest(result),
        atpGComplexCandidateResult()
      );
      const after = collector.cursor();
      await openRequest(page, workspace.gbFile);
      await page.getByTestId('structure-candidate-row').filter({ hasText: '1FS0' }).click();
      await expect
        .poll(() => page.evaluate(() => window.__test!.getStructureDrawerState().status))
        .toBe('rendering');
      await page.getByTestId('structure-drawer-close').click();
      const started = await receipt('start', 'open', after);
      const cancelled = await receipt('cancel', 'open', after);
      expect(cancelled.properties!.action_id).toBe(started.properties!.action_id);
      await page.evaluate(() =>
        (window as Window & { __e2e3351Release?: () => void }).__e2e3351Release?.()
      );
      await expect(page.getByTestId('structure-drawer-content')).toBeHidden();
      await expect
        .poll(() => page.evaluate(() => window.__test!.getStructureDrawerState().status))
        .toBe('idle');
      await oneTerminal(started.properties!.action_id, after);
      expect(
        collector
          .eventsSince(after)
          .filter(
            (event) =>
              isStructure(event) &&
              event.properties?.action_id === started.properties!.action_id &&
              event.properties?.action_phase === 'result'
          )
      ).toEqual([]);
    }
  );
});
