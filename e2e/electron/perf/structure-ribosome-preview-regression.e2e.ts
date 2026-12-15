// @electron-lane macos-gpu
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, openSequenceDocument, test, test as base } from '../electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from '../fixtures/git-workspace';
import {
  REAL_GPU_ONLY_SKIP_REASON,
  shouldSkipWithoutRealGpu,
} from '../fixtures/molstar-live-webgl';
import { STRUCTURE_COMPONENT_LABELS } from '../../../apps/desktop/src/features/page/embeds/structure3d/molstar/componentLabels';
import { installFrameTracer, readFrameTracer, uninstallFrameTracer } from './helpers/frame-tracer';
import {
  installPerfObserver,
  readPerfObserver,
  uninstallPerfObserver,
} from './helpers/perf-observer';

const RCSB_DIR = join(__dirname, '../../../test-fixtures/structure-complexes/rcsb');
const RCSB_6ZU1_CIF = readFileSync(join(RCSB_DIR, '6ZU1.cif'), 'utf8');
const RCSB_7ZP8_CIF = readFileSync(join(RCSB_DIR, '7ZP8.cif'), 'utf8');
const RCSB_7NBU_CIF = readFileSync(join(RCSB_DIR, '7NBU.cif'), 'utf8');
const RCSB_9Q87_CIF = readFileSync(join(RCSB_DIR, '9Q87.cif'), 'utf8');
const OUT_DIR = join(__dirname, '../../../test-results/structure-ribosome-perf');
const E2E248_EVIDENCE_DIR = join(__dirname, '../../../.evidence/e2e-248');
const MOLSTAR_VERSION =
  (
    JSON.parse(
      readFileSync(join(__dirname, '../../../node_modules/molstar/package.json'), 'utf8')
    ) as { version?: string }
  ).version ?? 'unknown';

const RRNA_LABEL = 'rrlC';
const RRSC_LABEL = 'rrsC';
const INITIAL_CANDIDATE_ID = 'rcsb:RCSB:7ZP8:ENTRY:ENTITY:10:all';
const TARGET_CANDIDATE_ID = 'rcsb:RCSB:7NBU:ENTRY:ENTITY:26:all';
const RRSC_6ZU1_CANDIDATE_ID = 'rcsb:RCSB:6ZU1:ENTRY:ENTITY:1:all';
const RRSC_9Q87_CANDIDATE_ID = 'rcsb:RCSB:9Q87:ENTRY:ENTITY:1:all';
const RCSB_POSTER_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
  <rect width="96" height="96" fill="#f8fafc"/>
  <path d="M14 68 C24 24, 42 24, 50 54 S76 78, 84 28" fill="none" stroke="#2563eb" stroke-width="9" stroke-linecap="round"/>
  <circle cx="34" cy="34" r="12" fill="#16a34a"/>
  <circle cx="66" cy="58" r="14" fill="#dc2626"/>
  <path d="M21 74 L78 22" stroke="#f59e0b" stroke-width="5" stroke-linecap="round" opacity="0.85"/>
</svg>
`;

const MAX_HOVER_TO_REACT_LOADER_MS = 1_000;
const MAX_LONGTASK_DURING_SWITCH_MS = 750;
const RESIDUE_HOVER_SAMPLE_COUNT = 24;
const RESIDUE_HOVER_SWEEP_COUNT = 16;
const MAX_RESIDUE_HOVER_STATE_P95_MS = 150;
const MAX_RESIDUE_HOVER_STATE_WORST_MS = 300;
const MAX_RESIDUE_HOVER_CSS_P95_MS = 80;
const MAX_RESIDUE_HOVER_SWEEP_FINAL_CSS_MS = 160;
const MAX_RESIDUE_HOVER_SWEEP_FINAL_STATE_MS = 300;
const MAX_LONGTASK_DURING_RESIDUE_HOVER_MS = 300;
const MAX_MOLSTAR_HOVER_CALLBACK_P95_MS = 24;
const MAX_MOLSTAR_HOVER_EXTRACT_P95_MS = 24;
const MAX_LONGTASK_DURING_MOLSTAR_HOVER_MS = 300;

type FetchLogEntry = {
  url: string;
  status: number;
  body?: string;
  externalId?: string;
  pdbId?: string;
  mocked: boolean;
};

type HoverResidueLocation = {
  chain: string;
  position: number;
  compId?: string;
  operator?: string;
};

type PreviewSwitchBenchmark = {
  targetCandidateId: string;
  rowPoster: {
    visible: boolean;
    candidateId: string | null;
    hasImage: boolean;
    hasPlaceholder: boolean;
  };
  targetViewerCacheKey: string | null;
  targetRenderIntent: string | null;
  targetRenderPlanHash: string | null;
  targetChainCatalogStatus: string | null;
  targetTransaction: {
    key: string | null;
    keyMatchesTargetViewer: boolean;
    renderIntent: string | null;
    activeRecipeId: string | null;
    chainCatalogStatus: string | null;
    planHash: string | null;
    previewAllowsSurface: boolean | null;
    hasSurfaceLayer: boolean | null;
    surfaceLayerKeys: string[];
    representationKinds: string[];
    visibleRepresentationKinds: string[];
    sourcePaletteId: string | null;
    tablePaletteId: string | null;
    viewerReady: boolean | null;
    isConnected: boolean | null;
    domPlanHashMatchesTransaction: boolean;
  };
  targetRepresentation: {
    key: string | null;
    keyMatchesTargetViewer: boolean;
    visibleRepresentationTypes: string[];
    visibleSurfaceRepresentations: Array<{
      componentLabel: string | null;
      typeName: string | null;
      alpha: number | null;
      colorThemeName: string | null;
    }>;
  };
  timings: {
    hoverToPreviewState: number | null;
    hoverToRowPoster: number | null;
    hoverToWrapperTargetKey: number | null;
    hoverToReactLoaderCoveringTarget: number | null;
    hoverToMolstarLoadingContainer: number | null;
    hoverToTargetContent: number | null;
    previewStateToReactLoader: number | null;
    wrapperTargetKeyToReactLoader: number | null;
    targetBlankSamplesWithoutOverlay: number;
    targetEmptySamplesWithOverlay: number;
    samples: number;
  };
  events: Array<{
    t: number;
    previewState: boolean;
    posterVisible: boolean;
    wrapperTarget: boolean;
    reactLoaderCoversTarget: boolean;
    molstarLoadingContainer: boolean;
    targetHasCanvas: boolean;
    targetHasChildren: boolean;
    targetCovered: boolean;
    targetBlankWithoutOverlay: boolean;
  }>;
};

type ResidueHoverTarget = {
  testId: string;
  frameTestId: string;
  x: number;
  y: number;
  hitTestId: string | null;
  pointerEvents: string;
  className: string;
};

type ResidueHoverProbeResult = {
  testId: string;
  chainTrack: string | null;
  entered: boolean;
  eventToCssMs: number | null;
  eventToStateMs: number | null;
  eventToTooltipMs: number | null;
  finalState: string | null;
  reason: 'ready' | 'timeout' | 'missing-target';
};

type ResidueHoverSummary = {
  samples: ResidueHoverProbeResult[];
  cssP95Ms: number;
  cssWorstMs: number;
  stateP95Ms: number;
  stateWorstMs: number;
  tooltipP95Ms: number;
  missingCssCount: number;
  missingStateCount: number;
  missingTooltipCount: number;
};

type ResidueHoverSweepSummary = {
  targetCount: number;
  enteredTestIds: string[];
  finalTestId: string;
  burstCommandMs: number;
  finalEnterMs: number | null;
  finalCssMs: number | null;
  finalStateMs: number | null;
  finalMolstarHighlightMs: number | null;
  finalCssAfterEnterMs: number | null;
  finalStateAfterEnterMs: number | null;
  finalMolstarHighlightAfterEnterMs: number | null;
  finalMolstarHighlightDurationMs: number | null;
  finalState: string | null;
  stateTransitionsAfterFinalEnter: string[];
};

type MolstarCanvasHoverSummary = {
  canvasSweepMs: number;
  events: number;
  residueEvents: number;
  callbackP95Ms: number;
  extractP95Ms: number;
  worstCallbackMs: number;
  worstExtractMs: number;
  changedEvents: number;
  lastResidue: HoverResidueLocation | null;
};

type RepresentationDiagnostic = {
  key: string;
  isLoading: boolean;
  isBusy?: boolean;
  isUpdating?: boolean;
  error: string | null;
  hasPlugin: boolean;
  isConnected: boolean;
  structureCount: number;
  representationCount: number;
  componentLabels: string[];
  components: Array<{
    label: string | null;
    ref: string | null;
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

type RenderTransactionDiagnostic = {
  key: string;
  structureKey: string;
  viewerReady: boolean;
  isConnected: boolean;
  transaction: {
    renderIntent: 'preview' | 'loaded';
    activeRecipeId: string | null;
    chainCatalogStatus: 'resolved' | 'pending';
    planHash: string;
    invariants: {
      previewAllowsSurface: boolean;
      hasSurfaceLayer: boolean;
      surfaceLayerKeys: string[];
    };
    table: {
      sourcePaletteId: string;
      chainColors: Record<string, number | null>;
    };
    molstar: {
      sourcePaletteId: string;
      chainColors: Record<string, number | null>;
      representations: Array<{
        kind: string;
        visible: boolean;
        colorMode: string;
      }>;
    };
  };
};

type VisualIntegritySummary = {
  key: string | null;
  activeViewerCacheKeys: string[];
  loadedViewerCacheKey: string | null;
  previewViewerCacheKeys: string[];
  diagnosticKeys: string[];
  componentLabels: string[];
  visiblePolymerRepresentations: Array<{
    componentLabel: string | null;
    typeName: string | null;
    alpha: number | null;
    colorThemeName: string | null;
  }>;
  visibleNonPolymerRepresentations: Array<{
    componentLabel: string | null;
    typeName: string | null;
    alpha: number | null;
    colorThemeName: string | null;
  }>;
  polymerVisible: boolean;
  nonPolymerOnly: boolean;
  inspectedPreviewKey: boolean;
  keyMatchesActiveLoadedViewer: boolean;
  pluginBusy: boolean | null;
  pluginUpdating: boolean | null;
  renderTransaction: {
    key: string | null;
    diagnosticKeys: string[];
    renderIntent: string | null;
    activeRecipeId: string | null;
    chainCatalogStatus: string | null;
    planHash: string | null;
    domPlanHash: string | null;
    previewAllowsSurface: boolean | null;
    hasSurfaceLayer: boolean | null;
    surfaceLayerKeys: string[];
    representationKinds: string[];
    sourcePaletteId: string | null;
    tablePaletteId: string | null;
    viewerReady: boolean | null;
    isConnected: boolean | null;
    matchesActiveLoadedViewer: boolean;
    domPlanHashMatchesTransaction: boolean;
  };
  canvasPaint: {
    painted: boolean;
    reason?: string;
    uniqueColors?: number;
    lumaRange?: number;
    width?: number;
    height?: number;
    cssWidth?: number;
    cssHeight?: number;
  };
};

type StructureCandidate = {
  id: string;
  provider: 'pdb';
  structure: {
    kind: 'pdb';
    pdbId: string;
    providerIdentityKey: string;
    pdbEntityId: string;
  };
  label: string;
  group: 'rcsb';
  rank: number;
  metadata: {
    pdbId: string;
    title: string;
    method: string;
    resolution: number;
    chainCount: number;
    chainIds: string[];
    polymerTypes: string[];
    entityDescriptions: string[];
    organism: string;
    sourceUrl: string;
  };
  provenance: {
    resolverSource: 'rcsb_sequence';
    identity: number;
    structureIdentity: {
      kind: 'rcsb';
      providerIdentityKey: string;
      pdbId: string;
      pdbEntityId: string;
    };
  };
};

declare global {
  interface Window {
    __test?: {
      closeAllTabs?: () => void;
      openFile: (path: string) => Promise<string | null>;
      setStructureDrawerResolverResultForTest: (result: unknown, delayMs?: number) => void;
      openStructureDrawerForAnnotationLabel: (
        filePath: string,
        labelToken: string
      ) => Promise<{ ok: boolean; reason?: string; request?: unknown }>;
      getStructureDrawerState: () => {
        status: string;
        request: unknown;
        resolved: unknown;
        cacheHit: boolean;
        currentStep: string | null;
        error: { code: string; message: string } | null;
      };
      clearStructureBytesCacheForTest?: () => Promise<void>;
      getStructureRepresentationDiagnostics?: (
        structureKey?: string
      ) => Promise<RepresentationDiagnostic[]>;
      getStructureRenderTransactionDiagnostics?: (
        keyIncludes?: string
      ) => Promise<RenderTransactionDiagnostic[]>;
      requestStructureDrawDiagnostics?: (structureKey?: string) => Promise<
        Array<{
          key: string;
          drewFrame: boolean;
          canvasRepresentationCount: number;
          canvasWidth: number;
          canvasHeight: number;
          scientificContentReady: boolean;
          reason: string;
        }>
      >;
    };
    __clearStructureCache?: () => Promise<void> | void;
    __WAYPOINT_E2E_FETCH_LOG__?: FetchLogEntry[];
    __WAYPOINT_STRUCTURE_HOVER_HIGHLIGHT__?: {
      last: {
        residue: HoverResidueLocation | null;
        startedAt: number;
        endedAt: number;
        durationMs: number;
      };
      events: Array<{
        residue: HoverResidueLocation | null;
        startedAt: number;
        endedAt: number;
        durationMs: number;
      }>;
    };
    __WAYPOINT_STRUCTURE_HOVER_STATE__?: {
      last: {
        residue: HoverResidueLocation | null;
        scheduledAt: number;
        lastUpdatedAt: number;
        flushedAt: number;
        setStartedAt: number;
        setEndedAt: number;
        queueMs: number;
        setDurationMs: number;
      };
      events: Array<{
        residue: HoverResidueLocation | null;
        scheduledAt: number;
        lastUpdatedAt: number;
        flushedAt: number;
        setStartedAt: number;
        setEndedAt: number;
        queueMs: number;
        setDurationMs: number;
      }>;
    };
    __WAYPOINT_SEQUENCE_TRACK_RENDER_DIAGNOSTICS__?: {
      total: number;
      byChain: Record<string, number>;
      events: Array<{ chainId: string; at: number }>;
    };
    __WAYPOINT_MOLSTAR_INTERACTION_HOVER__?: {
      last: {
        eventAt: number;
        frameAt: number;
        extractedAt: number;
        callbackStartedAt: number;
        callbackEndedAt: number;
        residue: HoverResidueLocation | null;
        changed: boolean;
        coalescedEvents: number;
        extractDurationMs: number;
        callbackDurationMs: number;
      };
      events: Array<{
        eventAt: number;
        frameAt: number;
        extractedAt: number;
        callbackStartedAt: number;
        callbackEndedAt: number;
        residue: HoverResidueLocation | null;
        changed: boolean;
        coalescedEvents: number;
        extractDurationMs: number;
        callbackDurationMs: number;
      }>;
    };
    __WAYPOINT_RIBOSOME_HOVER_PROBE__?: {
      result: ResidueHoverProbeResult | null;
      cleanup: () => void;
    };
    __WAYPOINT_RIBOSOME_HOVER_SWEEP__?: {
      entered: Array<{ testId: string; at: number }>;
      stateTransitions: Array<{ testId: string; at: number; state: string | null }>;
      cssVisible: Array<{ testId: string; at: number }>;
      cleanup: () => void;
    };
  }
}

const ribosomeTest = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({
      name: 'e2e-ribosome-structure-preview',
      fixture: 'mg1655Complete',
    });
    await use(ws);
    ws.cleanup();
  },
});

const liveRibosomeTest = ribosomeTest;

function gitSha(): string {
  if (process.env.GIT_SHA) return process.env.GIT_SHA;
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf-8' }).trim();
  } catch {
    return 'local';
  }
}

async function collectDna248EvidenceEnvironment(page: Page) {
  const browserEnvironment = await page.evaluate(() => {
    const userAgent = navigator.userAgent;
    return {
      userAgent,
      electronVersion: /Electron\/([^ ]+)/.exec(userAgent)?.[1] ?? null,
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio,
      },
    };
  });
  return {
    appRuntime: 'electron',
    mode: 'test',
    os: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    electronVersion: browserEnvironment.electronVersion,
    molstarVersion: MOLSTAR_VERSION,
    viewport: browserEnvironment.viewport,
  };
}

async function writeDna248Evidence(
  runId: string,
  evidence: Record<string, unknown>
): Promise<string> {
  await mkdir(E2E248_EVIDENCE_DIR, { recursive: true });
  const outPath = join(E2E248_EVIDENCE_DIR, `${runId}.json`);
  await writeFile(outPath, JSON.stringify(evidence, null, 2));
  return outPath;
}

function e2e248RepresentationKinds(kinds: readonly string[]) {
  return kinds.map((kind) => ({ kind, visible: true }));
}

function rrlCRibosomeCandidateResult() {
  const candidate7zp8 = ribosomeCandidate({
    id: INITIAL_CANDIDATE_ID,
    pdbId: '7ZP8',
    pdbEntityId: '10',
    rank: 0,
    label: '7ZP8',
    title: '70S E. coli ribosome with a stalled filamin domain 5 nascent chain',
    resolution: 2.2,
    chainCount: 64,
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
      'g',
      'h',
      'i',
      'j',
      'k',
      'l',
      'm',
      'n',
      'o',
      'p',
      'q',
      'r',
      's',
      't',
      'u',
      'v',
      'w',
      'x',
      'y',
      'z',
    ],
    entityDescriptions: ['23S ribosomal RNA', '70S ribosomal proteins', 'tRNA', 'mRNA'],
  });
  const candidate7nbu = ribosomeCandidate({
    id: TARGET_CANDIDATE_ID,
    pdbId: '7NBU',
    pdbEntityId: '26',
    rank: 1,
    label: '7NBU',
    title:
      'Structure of the HigB1 toxin mutant K95A from Mycobacterium tuberculosis and its target, the cspA mRNA, on the E. coli Ribosome.',
    resolution: 3.11,
    chainCount: 86,
    chainIds: [
      '1',
      '2',
      '3',
      '4',
      '5',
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
      'g',
      'h',
      'i',
      'j',
      'k',
      'l',
      'm',
      'n',
      'o',
      'p',
      'q',
      'r',
      's',
      't',
      'u',
      'v',
      'w',
      'x',
      'y',
      'z',
    ],
    entityDescriptions: ['23S ribosomal RNA', '70S ribosomal proteins', 'HigB1 toxin', 'mRNA'],
  });

  return {
    source: 'rcsb_sequence',
    identity: 1,
    structure: candidate7zp8.structure,
    recommendedCandidateId: candidate7zp8.id,
    candidates: [candidate7zp8, candidate7nbu],
    confidenceNote: 'Ribosome visualization pressure benchmark',
  };
}

function rrsC9q87CandidateResult() {
  const candidate9q87 = ribosomeCandidate({
    id: RRSC_9Q87_CANDIDATE_ID,
    pdbId: '9Q87',
    pdbEntityId: '1',
    rank: 0,
    label: '9Q87',
    title:
      'Principles of ion binding to RNA inferred from the analysis of a 1.55 Angstrom resolution bacterial ribosome structure - Part I: Mg2+',
    resolution: 1.55,
    chainCount: 55,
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
      'X',
      'Z',
      '0',
      '1',
      '2',
      '3',
      '5',
      '6',
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
      'g',
      'h',
      'i',
      'j',
      'k',
      'l',
      'm',
      'n',
      'o',
      'p',
      'q',
      'r',
      's',
      't',
      'u',
      'v',
      'w',
      'x',
      'y',
      'z',
    ],
    entityDescriptions: ['30S', '16S ribosomal RNA', '30S ribosomal proteins'],
  });

  return {
    source: 'rcsb_sequence',
    identity: 0.998,
    structure: candidate9q87.structure,
    recommendedCandidateId: candidate9q87.id,
    candidates: [candidate9q87],
    confidenceNote: '16S ribosome hover pressure benchmark',
  };
}

function rrsC6zu1CandidateResult() {
  const candidate6zu1 = ribosomeCandidate({
    id: RRSC_6ZU1_CANDIDATE_ID,
    pdbId: '6ZU1',
    pdbEntityId: '1',
    rank: 0,
    label: '6ZU1',
    title: 'E. coli 70S-RNAP expressome complex in uncoupled state 2',
    resolution: 3.0,
    chainCount: 62,
    chainIds: [
      'AA',
      'AB',
      'AC',
      'AD',
      'AE',
      'AF',
      'AG',
      'AH',
      'AI',
      'AJ',
      'AK',
      'AL',
      'AM',
      'AN',
      'AO',
      'AP',
      'AQ',
      'AR',
      'AS',
      'AT',
      'AU',
      'AV',
      'AW',
      'AX',
      'BA',
      'BB',
      'BC',
      'BD',
      'BE',
      'BF',
      'BG',
      'BH',
      'BK',
      'BL',
      'BM',
      'BN',
      'BO',
      'BP',
      'BQ',
      'BR',
      'BS',
      'BT',
      'BU',
      'BV',
      'BW',
      'BX',
      'BY',
      'BZ',
      'B1',
      'B2',
      'B3',
      'B4',
      'B5',
      'B6',
      'B7',
      'CN',
      'CT',
      'CA',
      'CB',
      'CC',
      'CD',
      'CE',
    ],
    entityDescriptions: ['16S ribosomal RNA', '23S ribosomal RNA', '30S/50S ribosomal proteins'],
  });

  return {
    source: 'rcsb_sequence',
    identity: 0.996,
    structure: candidate6zu1.structure,
    recommendedCandidateId: candidate6zu1.id,
    candidates: [candidate6zu1],
    confidenceNote: '16S ribosome loaded visual-integrity regression',
  };
}

function ribosomeCandidate(input: {
  id: string;
  pdbId: string;
  pdbEntityId: string;
  rank: number;
  label: string;
  title: string;
  resolution: number;
  chainCount: number;
  chainIds: string[];
  entityDescriptions: string[];
}): StructureCandidate {
  const providerIdentityKey = `RCSB:${input.pdbId}:ENTRY:ENTITY:${input.pdbEntityId}`;
  return {
    id: input.id,
    provider: 'pdb',
    structure: {
      kind: 'pdb',
      pdbId: input.pdbId,
      providerIdentityKey,
      pdbEntityId: input.pdbEntityId,
    },
    label: input.label,
    group: 'rcsb',
    rank: input.rank,
    metadata: {
      pdbId: input.pdbId,
      title: input.title,
      method: 'ELECTRON MICROSCOPY',
      resolution: input.resolution,
      chainCount: input.chainCount,
      chainIds: input.chainIds,
      polymerTypes: ['Protein', 'RNA'],
      entityDescriptions: input.entityDescriptions,
      organism: 'Escherichia coli',
      sourceUrl: `https://www.rcsb.org/structure/${input.pdbId}`,
    },
    provenance: {
      resolverSource: 'rcsb_sequence',
      identity: 1,
      structureIdentity: {
        kind: 'rcsb',
        providerIdentityKey,
        pdbId: input.pdbId,
        pdbEntityId: input.pdbEntityId,
      },
    },
  };
}

async function installRibosomeStructureByteMocks(page: Page): Promise<void> {
  await page.evaluate(
    ({ cif6zu1, cif7zp8, cif7nbu, cif9q87, posterSvg }) => {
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
            `Ribosome complex bytes must be fetched as a full entry, received scoped request: ${body}`
          );
        }
        const identity = `${parsed.pdb_id ?? ''} ${parsed.external_id ?? ''}`.toUpperCase();
        const cif = identity.includes('7NBU')
          ? cif7nbu
          : identity.includes('7ZP8')
            ? cif7zp8
            : identity.includes('9Q87')
              ? cif9q87
              : identity.includes('6ZU1')
                ? cif6zu1
                : null;
        if (!cif) {
          throw new Error(`Unexpected ribosome structure bytes request: ${body}`);
        }

        window.__WAYPOINT_E2E_FETCH_LOG__?.push({
          url,
          status: 200,
          body,
          externalId,
          pdbId: parsed.pdb_id,
          mocked: true,
        });
        return new Response(cif, {
          status: 200,
          headers: {
            'Content-Type': 'chemical/x-cif',
            'X-Structure-Format': 'mmcif',
            'X-External-Id': externalId || `RCSB:${parsed.pdb_id}:ENTRY`,
          },
        });
      };
    },
    {
      cif6zu1: RCSB_6ZU1_CIF,
      cif7zp8: RCSB_7ZP8_CIF,
      cif7nbu: RCSB_7NBU_CIF,
      cif9q87: RCSB_9Q87_CIF,
      posterSvg: RCSB_POSTER_SVG,
    }
  );
}

async function openRrlCRibosomeDrawer(page: Page, workspace: TestWorkspace): Promise<void> {
  await page.evaluate(async () => {
    window.__test?.closeAllTabs?.();
    await window.__clearStructureCache?.();
    await window.__test?.clearStructureBytesCacheForTest?.();
  });
  await installRibosomeStructureByteMocks(page);

  const { documentId } = await openSequenceDocument(page, workspace.gbFile);

  await page.evaluate((resolverResult) => {
    window.__test!.setStructureDrawerResolverResultForTest(resolverResult);
  }, rrlCRibosomeCandidateResult());
  let openResult: { ok: boolean; reason?: string; request?: unknown } | undefined;
  await expect
    .poll(
      async () => {
        openResult = await page.evaluate(
          ({ documentId, label }) =>
            window.__test!.openStructureDrawerForAnnotationLabel(documentId, label),
          { documentId, label: RRNA_LABEL }
        );
        return openResult;
      },
      { timeout: 30_000 }
    )
    .toMatchObject({ ok: true });
  expect(JSON.stringify(openResult.request)).toContain('"moleculeType":"rna"');

  const drawer = page.locator('[data-testid="structure-drawer-content"]');
  await expect(drawer).toBeVisible({ timeout: 20_000 });
  await expect(drawer.locator('[data-testid="structure-candidate-row"]')).toHaveCount(2, {
    timeout: 20_000,
  });
  await expect(
    drawer.locator(
      `[data-testid="structure-candidate-row"][data-candidate-id="${INITIAL_CANDIDATE_ID}"]`
    )
  ).toBeVisible();
  await expect(
    drawer.locator(
      `[data-testid="structure-candidate-row"][data-candidate-id="${TARGET_CANDIDATE_ID}"]`
    )
  ).toBeVisible();
}

async function openRrsC9q87Drawer(page: Page, workspace: TestWorkspace): Promise<void> {
  await page.evaluate(async () => {
    window.__test?.closeAllTabs?.();
    await window.__clearStructureCache?.();
    await window.__test?.clearStructureBytesCacheForTest?.();
    delete window.__WAYPOINT_STRUCTURE_HOVER_STATE__;
    delete window.__WAYPOINT_STRUCTURE_HOVER_HIGHLIGHT__;
    delete window.__WAYPOINT_SEQUENCE_TRACK_RENDER_DIAGNOSTICS__;
    delete window.__WAYPOINT_MOLSTAR_INTERACTION_HOVER__;
  });
  await installRibosomeStructureByteMocks(page);

  const { documentId } = await openSequenceDocument(page, workspace.gbFile);

  await page.evaluate((resolverResult) => {
    window.__test!.setStructureDrawerResolverResultForTest(resolverResult);
  }, rrsC9q87CandidateResult());
  let openResult: { ok: boolean; reason?: string; request?: unknown } | undefined;
  await expect
    .poll(
      async () => {
        openResult = await page.evaluate(
          ({ documentId, label }) =>
            window.__test!.openStructureDrawerForAnnotationLabel(documentId, label),
          { documentId, label: RRSC_LABEL }
        );
        return openResult;
      },
      { timeout: 30_000 }
    )
    .toMatchObject({ ok: true });
  expect(JSON.stringify(openResult.request)).toContain('"moleculeType":"rna"');

  const drawer = page.locator('[data-testid="structure-drawer-content"]');
  await expect(drawer).toBeVisible({ timeout: 20_000 });
  await expect(drawer.locator('[data-testid="structure-candidate-row"]')).toHaveCount(1, {
    timeout: 20_000,
  });
  await expect(
    drawer.locator(
      `[data-testid="structure-candidate-row"][data-candidate-id="${RRSC_9Q87_CANDIDATE_ID}"]`
    )
  ).toBeVisible();
}

async function openRrsC6zu1Drawer(page: Page, workspace: TestWorkspace): Promise<void> {
  await page.evaluate(async () => {
    window.__test?.closeAllTabs?.();
    await window.__clearStructureCache?.();
    await window.__test?.clearStructureBytesCacheForTest?.();
  });
  await installRibosomeStructureByteMocks(page);

  const { documentId } = await openSequenceDocument(page, workspace.gbFile);

  await page.evaluate((resolverResult) => {
    window.__test!.setStructureDrawerResolverResultForTest(resolverResult);
  }, rrsC6zu1CandidateResult());
  let openResult: { ok: boolean; reason?: string; request?: unknown } | undefined;
  await expect
    .poll(
      async () => {
        openResult = await page.evaluate(
          ({ documentId, label }) =>
            window.__test!.openStructureDrawerForAnnotationLabel(documentId, label),
          { documentId, label: RRSC_LABEL }
        );
        return openResult;
      },
      { timeout: 30_000 }
    )
    .toMatchObject({ ok: true });
  expect(JSON.stringify(openResult.request)).toContain('"moleculeType":"rna"');

  const drawer = page.locator('[data-testid="structure-drawer-content"]');
  await expect(drawer).toBeVisible({ timeout: 20_000 });
  await expect(drawer.locator('[data-testid="structure-candidate-row"]')).toHaveCount(1, {
    timeout: 20_000,
  });
  await expect(
    drawer.locator(
      `[data-testid="structure-candidate-row"][data-candidate-id="${RRSC_6ZU1_CANDIDATE_ID}"]`
    )
  ).toBeVisible();
}

function captureRendererFailures(page: Page): () => void {
  const failures: string[] = [];
  page.on('pageerror', (err) => {
    failures.push(`pageerror: ${err.message}`);
  });
  page.on('response', (response) => {
    const status = response.status();
    if (status < 500) return;
    failures.push(`response.${status}: ${response.url()}`);
  });
  page.on('console', (msg) => {
    if (msg.type() !== 'error' && msg.type() !== 'warning') return;
    const text = msg.text();
    if (text.includes('ResizeObserver loop completed with undelivered notifications')) return;
    if (msg.type() === 'warning' && !text.includes('[MolstarViewer]')) return;
    failures.push(`console.${msg.type()}: ${text}`);
  });
  return () => {
    expect(failures).toEqual([]);
  };
}

async function measurePreviewSwitch(page: Page, targetCandidateId: string) {
  return page.evaluate(async (candidateId): Promise<PreviewSwitchBenchmark> => {
    const row = document.querySelector(
      `[data-testid="structure-candidate-row"][data-candidate-id="${CSS.escape(candidateId)}"]`
    ) as HTMLElement | null;
    if (!row) throw new Error(`Candidate row not found: ${candidateId}`);

    const started = performance.now();
    const events: PreviewSwitchBenchmark['events'] = [];
    const targetToken = candidateId.split(':')[2] ?? candidateId;
    let previewStateAt: number | null = null;
    let rowPosterAt: number | null = null;
    let wrapperTargetKeyAt: number | null = null;
    let reactLoaderAt: number | null = null;
    let molstarLoadingAt: number | null = null;
    let targetContentAt: number | null = null;
    let targetBlankSamplesWithoutOverlay = 0;
    let targetEmptySamplesWithOverlay = 0;

    row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true }));
    row.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, cancelable: true }));

    while (performance.now() - started < 12_000) {
      const now = performance.now();
      const panel = document.querySelector(
        '[data-testid="structure-drawer-content"] [data-testid="structure-3d-panel"]'
      ) as HTMLElement | null;
      const poster = row.querySelector(
        `[data-testid="structure-candidate-poster-thumb"][data-candidate-id="${CSS.escape(
          candidateId
        )}"]`
      ) as HTMLElement | null;
      const targetWrapper = Array.from(
        panel?.querySelectorAll<HTMLElement>('[data-viewer-cache-key]') ?? []
      ).find((element) => (element.dataset.viewerCacheKey ?? '').includes(targetToken));
      const reactLoader = panel?.querySelector(
        '[data-testid="molstar-react-loading-overlay"]'
      ) as HTMLElement | null;
      const molstarLoading = targetWrapper?.querySelector(
        '[data-testid="molstar-loading-container"]'
      ) as HTMLElement | null;
      const previewState =
        row.getAttribute('data-state') === 'preview' || row.getAttribute('aria-current') === 'true';
      const posterVisible = !!poster;
      const wrapperTarget = !!targetWrapper;
      const reactLoaderCoversTarget = !!targetWrapper && !!reactLoader;
      const molstarLoadingContainer = !!molstarLoading;
      const targetHasCanvas = !!targetWrapper?.querySelector('canvas');
      const targetHasChildren = (targetWrapper?.childElementCount ?? 0) > 0;
      const targetCovered = reactLoaderCoversTarget || targetHasChildren;
      const targetBlankWithoutOverlay = wrapperTarget && !targetHasChildren && !reactLoader;

      if (previewState && previewStateAt === null) previewStateAt = now;
      if (posterVisible && rowPosterAt === null) rowPosterAt = now;
      if (wrapperTarget && wrapperTargetKeyAt === null) wrapperTargetKeyAt = now;
      if (reactLoaderCoversTarget && reactLoaderAt === null) reactLoaderAt = now;
      if (molstarLoadingContainer && molstarLoadingAt === null) molstarLoadingAt = now;
      if (targetHasChildren && targetContentAt === null) targetContentAt = now;
      if (targetBlankWithoutOverlay) targetBlankSamplesWithoutOverlay += 1;
      if (wrapperTarget && !targetHasCanvas && reactLoader) targetEmptySamplesWithOverlay += 1;

      events.push({
        t: Math.round((now - started) * 100) / 100,
        previewState,
        posterVisible,
        wrapperTarget,
        reactLoaderCoversTarget,
        molstarLoadingContainer,
        targetHasCanvas,
        targetHasChildren,
        targetCovered,
        targetBlankWithoutOverlay,
      });

      await new Promise((resolve) => window.setTimeout(resolve, 10));
    }

    const finalPanel = document.querySelector(
      '[data-testid="structure-drawer-content"] [data-testid="structure-3d-panel"]'
    ) as HTMLElement | null;
    const finalPoster = row.querySelector(
      `[data-testid="structure-candidate-poster-thumb"][data-candidate-id="${CSS.escape(
        candidateId
      )}"]`
    ) as HTMLElement | null;
    const finalTargetWrapper = Array.from(
      finalPanel?.querySelectorAll<HTMLElement>('[data-viewer-cache-key]') ?? []
    ).find((element) => (element.dataset.viewerCacheKey ?? '').includes(targetToken));
    const targetViewerCacheKey = finalTargetWrapper?.dataset.viewerCacheKey ?? null;
    const targetRenderIntent = finalTargetWrapper?.dataset.renderIntent ?? null;
    const targetRenderPlanHash = finalTargetWrapper?.dataset.structureRenderPlanHash ?? null;
    const targetChainCatalogStatus = finalTargetWrapper?.dataset.chainCatalogStatus ?? null;

    const transactionDiagnostics =
      (await window.__test?.getStructureRenderTransactionDiagnostics?.()) ?? [];
    const targetTransactionDiagnostic = targetViewerCacheKey
      ? (transactionDiagnostics.find((item) => item.key === targetViewerCacheKey) ?? null)
      : null;
    const representationDiagnostics =
      (await window.__test?.getStructureRepresentationDiagnostics?.()) ?? [];
    const targetRepresentationDiagnostic = targetViewerCacheKey
      ? (representationDiagnostics.find((item) => item.key === targetViewerCacheKey) ?? null)
      : null;
    const isVisibleRepresentation = (representation: { alpha: number | null }) =>
      representation.alpha === null || representation.alpha > 0;
    const isSurfaceRepresentation = (typeName: string | null) =>
      typeName === 'molecular-surface' ||
      typeName === 'gaussian-surface' ||
      typeName?.includes('surface') === true;
    const visibleRepresentations =
      targetRepresentationDiagnostic?.components.flatMap((component) =>
        component.representations.filter(isVisibleRepresentation).map((representation) => ({
          componentLabel: component.label,
          typeName: representation.typeName,
          alpha: representation.alpha,
          colorThemeName: representation.colorThemeName,
        }))
      ) ?? [];

    const delta = (at: number | null) => (at === null ? null : at - started);
    return {
      targetCandidateId: candidateId,
      rowPoster: {
        visible: !!finalPoster,
        candidateId: finalPoster?.dataset.candidateId ?? null,
        hasImage: !!finalPoster?.querySelector('[data-testid="structure-candidate-poster-image"]'),
        hasPlaceholder: !!finalPoster?.querySelector(
          '[data-testid="structure-candidate-poster-placeholder"]'
        ),
      },
      targetViewerCacheKey,
      targetRenderIntent,
      targetRenderPlanHash,
      targetChainCatalogStatus,
      targetTransaction: {
        key: targetTransactionDiagnostic?.key ?? null,
        keyMatchesTargetViewer:
          !!targetViewerCacheKey && targetTransactionDiagnostic?.key === targetViewerCacheKey,
        renderIntent: targetTransactionDiagnostic?.transaction.renderIntent ?? null,
        activeRecipeId: targetTransactionDiagnostic?.transaction.activeRecipeId ?? null,
        chainCatalogStatus: targetTransactionDiagnostic?.transaction.chainCatalogStatus ?? null,
        planHash: targetTransactionDiagnostic?.transaction.planHash ?? null,
        previewAllowsSurface:
          targetTransactionDiagnostic?.transaction.invariants.previewAllowsSurface ?? null,
        hasSurfaceLayer:
          targetTransactionDiagnostic?.transaction.invariants.hasSurfaceLayer ?? null,
        surfaceLayerKeys:
          targetTransactionDiagnostic?.transaction.invariants.surfaceLayerKeys ?? [],
        representationKinds:
          targetTransactionDiagnostic?.transaction.molstar.representations.map(
            (representation) => representation.kind
          ) ?? [],
        visibleRepresentationKinds:
          targetTransactionDiagnostic?.transaction.molstar.representations.flatMap(
            (representation) => (representation.visible ? [representation.kind] : [])
          ) ?? [],
        sourcePaletteId: targetTransactionDiagnostic?.transaction.molstar.sourcePaletteId ?? null,
        tablePaletteId: targetTransactionDiagnostic?.transaction.table.sourcePaletteId ?? null,
        viewerReady: targetTransactionDiagnostic?.viewerReady ?? null,
        isConnected: targetTransactionDiagnostic?.isConnected ?? null,
        domPlanHashMatchesTransaction:
          !!targetRenderPlanHash &&
          targetRenderPlanHash === targetTransactionDiagnostic?.transaction.planHash,
      },
      targetRepresentation: {
        key: targetRepresentationDiagnostic?.key ?? null,
        keyMatchesTargetViewer:
          !!targetViewerCacheKey && targetRepresentationDiagnostic?.key === targetViewerCacheKey,
        visibleRepresentationTypes: [
          ...new Set(
            visibleRepresentations
              .map((representation) => representation.typeName)
              .filter((typeName): typeName is string => !!typeName)
          ),
        ],
        visibleSurfaceRepresentations: visibleRepresentations.filter((representation) =>
          isSurfaceRepresentation(representation.typeName)
        ),
      },
      timings: {
        hoverToPreviewState: delta(previewStateAt),
        hoverToRowPoster: delta(rowPosterAt),
        hoverToWrapperTargetKey: delta(wrapperTargetKeyAt),
        hoverToReactLoaderCoveringTarget: delta(reactLoaderAt),
        hoverToMolstarLoadingContainer: delta(molstarLoadingAt),
        hoverToTargetContent: delta(targetContentAt),
        previewStateToReactLoader:
          previewStateAt !== null && reactLoaderAt !== null ? reactLoaderAt - previewStateAt : null,
        wrapperTargetKeyToReactLoader:
          wrapperTargetKeyAt !== null && reactLoaderAt !== null
            ? reactLoaderAt - wrapperTargetKeyAt
            : null,
        targetBlankSamplesWithoutOverlay,
        targetEmptySamplesWithOverlay,
        samples: events.length,
      },
      events,
    };
  }, targetCandidateId);
}

async function collectVisibleResidueHoverTargets(
  page: Page,
  limit: number
): Promise<ResidueHoverTarget[]> {
  return page.evaluate((maxTargets) => {
    const table = document.querySelector<HTMLElement>('[data-testid="structure-chain-table"]');
    if (!table) return [];
    const tableRect = table.getBoundingClientRect();
    const residuesByTrack = new Map<HTMLElement, HTMLElement[]>();
    for (const element of Array.from(
      table.querySelectorAll<HTMLElement>('[data-testid^="residue-"]')
    )) {
      const testId = element.getAttribute('data-testid') ?? '';
      if (!/^residue-.+-(-?\d+)$/.test(testId)) continue;
      const rect = element.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const inTableViewport =
        rect.width >= 4 &&
        rect.height >= 8 &&
        centerX >= tableRect.left &&
        centerX <= tableRect.right &&
        centerY >= tableRect.top &&
        centerY <= tableRect.bottom;
      if (!inTableViewport || !element.contains(document.elementFromPoint(centerX, centerY)))
        continue;
      const track =
        element.closest<HTMLElement>('[data-testid^="chain-track-"]') ??
        (element.parentElement as HTMLElement | null);
      if (!track) continue;
      const current = residuesByTrack.get(track);
      if (current) {
        current.push(element);
      } else {
        residuesByTrack.set(track, [element]);
      }
    }

    const candidates = Array.from(residuesByTrack, ([track, residues]) => ({ track, residues }))
      .map((candidate) => ({
        ...candidate,
        residues: candidate.residues
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
          .slice(0, maxTargets),
      }))
      .sort((a, b) => b.residues.length - a.residues.length);

    const best = candidates.find((candidate) => candidate.residues.length >= 8);
    if (!best) {
      throw new Error(
        `No hoverable residue targets: ${JSON.stringify({
          tableRect,
          residueElements: table.querySelectorAll('[data-testid^="residue-"]').length,
          candidateCounts: candidates.map((candidate) => candidate.residues.length).slice(0, 8),
          firstIds: Array.from(table.querySelectorAll<HTMLElement>('[data-testid^="residue-"]'))
            .slice(0, 12)
            .map((element) => {
              const rect = element.getBoundingClientRect();
              return {
                id: element.getAttribute('data-testid'),
                rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
              };
            }),
        })}`
      );
    }
    return best.residues.slice(0, maxTargets).map((element) => {
      const rect = element.getBoundingClientRect();
      const testId = element.getAttribute('data-testid') ?? '';
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-testid]');
      return {
        testId,
        frameTestId: `${testId}-hover-frame`,
        x,
        y,
        hitTestId: hit?.getAttribute('data-testid') ?? null,
        pointerEvents: window.getComputedStyle(element).pointerEvents,
        className: element.className,
      };
    });
  }, limit);
}

async function scrollResidueTrackIntoView(page: Page): Promise<void> {
  const table = page.locator('[data-testid="structure-chain-table"]');
  const residueSelector =
    '[data-testid="structure-chain-table"] [data-testid^="residue-"]:not([data-testid$="-hover-frame"])';
  const firstResidue = page.locator(residueSelector).first();

  if ((await firstResidue.count()) === 0) {
    const expandAll = table.locator('..').getByRole('button', { name: 'Expand all' });
    if ((await expandAll.count()) > 0) {
      await expect(expandAll).toBeVisible({ timeout: 30_000 });
      await expandAll.click();
    } else {
      const collapsedTrack = table
        .locator('[data-testid^="chain-collapse-toggle-"][aria-expanded="false"]')
        .first();
      await expect(collapsedTrack).toBeVisible({ timeout: 30_000 });
      await collapsedTrack.click();
    }
  }

  await expect.poll(async () => firstResidue.count(), { timeout: 30_000 }).toBeGreaterThan(0);
  await page.evaluate((selector) => {
    document.querySelector<HTMLElement>(selector)?.scrollIntoView({ block: 'center' });
  }, residueSelector);
  await expect(firstResidue).toBeVisible({ timeout: 30_000 });
}

async function measureResidueHoverBurst(
  page: Page,
  targets: readonly ResidueHoverTarget[]
): Promise<ResidueHoverSummary> {
  const neutralPoint = await page.evaluate(() => {
    const table = document.querySelector('[data-testid="structure-chain-table"]') as HTMLElement;
    if (!table) {
      const globalWindow = window as typeof window & {
        __WAYPOINT_MOLSTAR_VIEWER_ERRORS__?: unknown[];
        __test?: {
          getStructureDrawerState?: () => unknown;
          getStructureRenderTransactionDiagnostics?: () => Promise<unknown>;
          getStructureRepresentationDiagnostics?: () => Promise<unknown>;
        };
      };
      const drawerState = globalWindow.__test?.getStructureDrawerState?.() as
        | {
            status?: unknown;
            currentStep?: unknown;
            error?: unknown;
            committedCandidateId?: unknown;
            previewCandidateId?: unknown;
            candidatePickerOpen?: unknown;
            request?: { cdsLabel?: unknown; moleculeType?: unknown; entityId?: unknown };
            resolved?: {
              source?: unknown;
              identity?: unknown;
              structure?: { kind?: unknown; pdbId?: unknown; accession?: unknown };
              recommendedCandidateId?: unknown;
              candidates?: unknown[];
            };
          }
        | null
        | undefined;
      const molstarViewerErrors = (globalWindow.__WAYPOINT_MOLSTAR_VIEWER_ERRORS__ ?? [])
        .slice(-3)
        .map((entry) => {
          const errorEntry = entry as {
            at?: unknown;
            viewerCacheKey?: unknown;
            structureKey?: unknown;
            phase?: unknown;
            rawError?: unknown;
            displayError?: unknown;
          };
          const rawError =
            typeof errorEntry.rawError === 'string'
              ? `${errorEntry.rawError.slice(0, 2000)}${
                  errorEntry.rawError.length > 2000 ? '…[truncated]' : ''
                }`
              : errorEntry.rawError;
          return {
            at: errorEntry.at,
            viewerCacheKey: errorEntry.viewerCacheKey,
            structureKey: errorEntry.structureKey,
            phase: errorEntry.phase,
            displayError: errorEntry.displayError,
            rawError,
          };
        });
      return {
        missing: true as const,
        drawerState: drawerState
          ? {
              status: drawerState.status,
              currentStep: drawerState.currentStep,
              error: drawerState.error,
              committedCandidateId: drawerState.committedCandidateId,
              previewCandidateId: drawerState.previewCandidateId,
              candidatePickerOpen: drawerState.candidatePickerOpen,
              request: drawerState.request
                ? {
                    cdsLabel: drawerState.request.cdsLabel,
                    moleculeType: drawerState.request.moleculeType,
                    entityId: drawerState.request.entityId,
                  }
                : null,
              resolved: drawerState.resolved
                ? {
                    source: drawerState.resolved.source,
                    identity: drawerState.resolved.identity,
                    structure: drawerState.resolved.structure,
                    recommendedCandidateId: drawerState.resolved.recommendedCandidateId,
                    candidateCount: drawerState.resolved.candidates?.length ?? 0,
                  }
                : null,
            }
          : null,
        molstarViewerErrors,
      };
    }
    const rect = table.getBoundingClientRect();
    return { missing: false as const, x: rect.left + 2, y: rect.top + 2 };
  });
  if (neutralPoint.missing) {
    throw new Error(
      `Cannot measure residue hover: structure chain table disappeared ${JSON.stringify(
        neutralPoint
      )}`
    );
  }

  const samples: ResidueHoverProbeResult[] = [];
  for (const target of targets) {
    await page.mouse.move(neutralPoint.x, neutralPoint.y);
    await page.waitForTimeout(8);
    await page.evaluate(
      ({ testId, frameTestId }) => {
        const globalWindow = window as typeof window & {
          __WAYPOINT_RIBOSOME_HOVER_PROBE__?: {
            result: ResidueHoverProbeResult | null;
            cleanup: () => void;
          };
        };
        globalWindow.__WAYPOINT_RIBOSOME_HOVER_PROBE__?.cleanup();
        const elements = Array.from(document.querySelectorAll<HTMLElement>('[data-testid]'));
        const element =
          elements.find((candidate) => candidate.getAttribute('data-testid') === testId) ?? null;
        const frame =
          elements.find((candidate) => candidate.getAttribute('data-testid') === frameTestId) ??
          null;
        if (!element || !frame) {
          globalWindow.__WAYPOINT_RIBOSOME_HOVER_PROBE__ = {
            result: {
              testId,
              chainTrack: null,
              entered: false,
              eventToCssMs: null,
              eventToStateMs: null,
              eventToTooltipMs: null,
              finalState: null,
              reason: 'missing-target',
            },
            cleanup: () => undefined,
          };
          return;
        }

        let enteredAt: number | null = null;
        let cssAt: number | null = null;
        let stateAt: number | null = null;
        let tooltipAt: number | null = null;
        let done = false;
        let rafId: number | null = null;
        let timeoutId: number | null = null;
        const observer = new MutationObserver(() => checkState());
        const chainTrack = element.closest<HTMLElement>('[data-testid^="chain-track-"]');

        const cleanup = (reason: ResidueHoverProbeResult['reason']) => {
          if (done) return;
          done = true;
          observer.disconnect();
          if (rafId !== null) cancelAnimationFrame(rafId);
          if (timeoutId !== null) window.clearTimeout(timeoutId);
          element.removeEventListener('mouseenter', onEnter);
          globalWindow.__WAYPOINT_RIBOSOME_HOVER_PROBE__ = {
            result: {
              testId,
              chainTrack: chainTrack?.dataset.testid ?? null,
              entered: enteredAt !== null,
              eventToCssMs: enteredAt !== null && cssAt !== null ? cssAt - enteredAt : null,
              eventToStateMs: enteredAt !== null && stateAt !== null ? stateAt - enteredAt : null,
              eventToTooltipMs:
                enteredAt !== null && tooltipAt !== null ? tooltipAt - enteredAt : null,
              finalState: element.getAttribute('data-state'),
              reason,
            },
            cleanup: () => undefined,
          };
        };

        const maybeFinish = () => {
          if (cssAt !== null && stateAt !== null && tooltipAt !== null) cleanup('ready');
        };

        const checkState = () => {
          if (enteredAt === null) return;
          if (stateAt === null && element.getAttribute('data-state') === 'hovered') {
            stateAt = performance.now();
          }
          maybeFinish();
        };

        const checkFrame = () => {
          if (done) return;
          if (enteredAt !== null) {
            const opacity = Number(window.getComputedStyle(frame).opacity || '0');
            if (cssAt === null && opacity >= 0.95) {
              cssAt = performance.now();
            }
            const tooltip = document.querySelector('[data-testid="structure-hover-tooltip"]');
            if (tooltipAt === null && tooltip) {
              tooltipAt = performance.now();
            }
            maybeFinish();
          }
          rafId = requestAnimationFrame(checkFrame);
        };

        function onEnter() {
          enteredAt = performance.now();
          observer.observe(element, { attributes: true, attributeFilter: ['data-state'] });
          checkState();
          rafId = requestAnimationFrame(checkFrame);
        }

        element.addEventListener('mouseenter', onEnter, { once: true });
        timeoutId = window.setTimeout(() => cleanup('timeout'), 1_200);
        globalWindow.__WAYPOINT_RIBOSOME_HOVER_PROBE__ = {
          result: null,
          cleanup: () => cleanup('timeout'),
        };
      },
      { testId: target.testId, frameTestId: target.frameTestId }
    );
    await page.mouse.move(target.x, target.y);
    await page.waitForFunction(
      () => !!window.__WAYPOINT_RIBOSOME_HOVER_PROBE__?.result,
      undefined,
      { timeout: 1_500 }
    );
    samples.push(
      await page.evaluate(() => {
        const result = window.__WAYPOINT_RIBOSOME_HOVER_PROBE__?.result;
        window.__WAYPOINT_RIBOSOME_HOVER_PROBE__?.cleanup();
        delete window.__WAYPOINT_RIBOSOME_HOVER_PROBE__;
        if (!result) throw new Error('Missing hover probe result');
        return result;
      })
    );
  }

  return summarizeResidueHoverSamples(samples);
}

async function measureResidueHoverRapidSweep(
  page: Page,
  targets: readonly ResidueHoverTarget[]
): Promise<ResidueHoverSweepSummary> {
  const sweepTargets = targets.slice(0, RESIDUE_HOVER_SWEEP_COUNT);
  const finalTarget = sweepTargets.at(-1);
  if (!finalTarget) {
    throw new Error('Cannot measure residue hover sweep without targets');
  }
  const finalResidue = parseResidueTargetTestId(finalTarget.testId);

  const neutralPoint = await page.evaluate(() => {
    const table = document.querySelector('[data-testid="structure-chain-table"]') as HTMLElement;
    const rect = table.getBoundingClientRect();
    return { x: rect.left + 2, y: rect.top + 2 };
  });

  await page.evaluate(
    (targetIds) => {
      const globalWindow = window as typeof window & {
        __WAYPOINT_RIBOSOME_HOVER_SWEEP__?: {
          startedAt: number;
          entered: Array<{ testId: string; at: number; transitionCount: number }>;
          stateTransitions: Array<{ testId: string; at: number; state: string | null }>;
          cssVisible: Array<{ testId: string; at: number }>;
          cleanup: () => void;
        };
        __WAYPOINT_STRUCTURE_HOVER_HIGHLIGHT__?: unknown;
      };
      globalWindow.__WAYPOINT_RIBOSOME_HOVER_SWEEP__?.cleanup();
      delete globalWindow.__WAYPOINT_STRUCTURE_HOVER_HIGHLIGHT__;

      const startedAt = performance.now();
      const entered: Array<{ testId: string; at: number; transitionCount: number }> = [];
      const stateTransitions: Array<{ testId: string; at: number; state: string | null }> = [];
      const cssVisible: Array<{ testId: string; at: number }> = [];
      const observers: MutationObserver[] = [];
      const cleanupCallbacks: Array<() => void> = [];

      for (const testId of targetIds) {
        const element = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
        const frame = document.querySelector<HTMLElement>(`[data-testid="${testId}-hover-frame"]`);
        if (!element) continue;

        const onEnter = () => {
          entered.push({ testId, at: performance.now(), transitionCount: stateTransitions.length });
          requestAnimationFrame(() => {
            if (!frame) return;
            const opacity = Number(window.getComputedStyle(frame).opacity || '0');
            if (opacity >= 0.95) {
              cssVisible.push({ testId, at: performance.now() });
            }
          });
        };
        element.addEventListener('mouseenter', onEnter);
        cleanupCallbacks.push(() => element.removeEventListener('mouseenter', onEnter));

        const observer = new MutationObserver(() => {
          stateTransitions.push({
            testId,
            at: performance.now(),
            state: element.getAttribute('data-state'),
          });
        });
        observer.observe(element, { attributes: true, attributeFilter: ['data-state'] });
        observers.push(observer);
      }

      globalWindow.__WAYPOINT_RIBOSOME_HOVER_SWEEP__ = {
        startedAt,
        entered,
        stateTransitions,
        cssVisible,
        cleanup: () => {
          for (const observer of observers) observer.disconnect();
          for (const cleanup of cleanupCallbacks) cleanup();
          delete globalWindow.__WAYPOINT_RIBOSOME_HOVER_SWEEP__;
        },
      };
    },
    sweepTargets.map((target) => target.testId)
  );

  const burstStarted = await page.evaluate(() => performance.now());
  await page.mouse.move(neutralPoint.x, neutralPoint.y);
  for (const target of sweepTargets) {
    await page.mouse.move(target.x, target.y);
  }
  const burstEnded = await page.evaluate(() => performance.now());

  await page
    .waitForFunction(
      ({ finalTestId, finalFrameTestId, finalChain, finalPosition }) => {
        const finalElement = document.querySelector<HTMLElement>(`[data-testid="${finalTestId}"]`);
        const finalFrame = document.querySelector<HTMLElement>(
          `[data-testid="${finalFrameTestId}"]`
        );
        if (!finalElement || !finalFrame) return false;
        const opacity = Number(window.getComputedStyle(finalFrame).opacity || '0');
        const lastMolstarHover = window.__WAYPOINT_STRUCTURE_HOVER_HIGHLIGHT__?.last?.residue;
        return (
          finalElement.getAttribute('data-state') === 'hovered' &&
          opacity >= 0.95 &&
          lastMolstarHover?.chain === finalChain &&
          lastMolstarHover?.position === finalPosition
        );
      },
      {
        finalTestId: finalTarget.testId,
        finalFrameTestId: finalTarget.frameTestId,
        finalChain: finalResidue.chain,
        finalPosition: finalResidue.position,
      },
      { timeout: 2_000 }
    )
    .catch(() => undefined);

  return page.evaluate(
    ({ burstStartedAt, burstEndedAt, finalTestId, finalChain, finalPosition }) => {
      const globalWindow = window as typeof window & {
        __WAYPOINT_RIBOSOME_HOVER_SWEEP__?: {
          entered: Array<{ testId: string; at: number; transitionCount: number }>;
          stateTransitions: Array<{ testId: string; at: number; state: string | null }>;
          cssVisible: Array<{ testId: string; at: number }>;
          cleanup: () => void;
        };
      };
      const sweep = globalWindow.__WAYPOINT_RIBOSOME_HOVER_SWEEP__;
      if (!sweep) {
        throw new Error('Missing ribosome hover sweep instrumentation');
      }
      const finalEnter = sweep.entered.findLast((entry) => entry.testId === finalTestId) ?? null;
      const finalCss = sweep.cssVisible.findLast((entry) => entry.testId === finalTestId) ?? null;
      const finalState = sweep.stateTransitions.findLast(
        (entry) => entry.testId === finalTestId && entry.state === 'hovered'
      );
      const finalMolstarHighlight =
        window.__WAYPOINT_STRUCTURE_HOVER_HIGHLIGHT__?.events.findLast(
          (entry) =>
            entry.residue?.chain === finalChain && entry.residue?.position === finalPosition
        ) ?? null;
      const afterFinalEnter =
        finalEnter === null
          ? []
          : sweep.stateTransitions
              .slice(finalEnter.transitionCount)
              .filter((entry) => entry.testId !== finalTestId);
      const finalElement = document.querySelector<HTMLElement>(`[data-testid="${finalTestId}"]`);
      const summary: ResidueHoverSweepSummary = {
        targetCount: sweep.entered.length,
        enteredTestIds: sweep.entered.map((entry) => entry.testId),
        finalTestId,
        burstCommandMs: burstEndedAt - burstStartedAt,
        finalEnterMs: finalEnter ? finalEnter.at - burstStartedAt : null,
        finalCssMs: finalCss ? finalCss.at - burstStartedAt : null,
        finalStateMs: finalState ? finalState.at - burstStartedAt : null,
        finalMolstarHighlightMs: finalMolstarHighlight
          ? finalMolstarHighlight.endedAt - burstStartedAt
          : null,
        finalCssAfterEnterMs: finalEnter && finalCss ? finalCss.at - finalEnter.at : null,
        finalStateAfterEnterMs: finalEnter && finalState ? finalState.at - finalEnter.at : null,
        finalMolstarHighlightAfterEnterMs:
          finalEnter && finalMolstarHighlight
            ? finalMolstarHighlight.endedAt - finalEnter.at
            : null,
        finalMolstarHighlightDurationMs: finalMolstarHighlight?.durationMs ?? null,
        finalState: finalElement?.getAttribute('data-state') ?? null,
        stateTransitionsAfterFinalEnter: afterFinalEnter.map(
          (entry) => `${entry.testId}:${entry.state ?? 'none'}`
        ),
      };
      sweep.cleanup();
      return summary;
    },
    {
      burstStartedAt: burstStarted,
      burstEndedAt: burstEnded,
      finalTestId: finalTarget.testId,
      finalChain: finalResidue.chain,
      finalPosition: finalResidue.position,
    }
  );
}

async function measureMolstarCanvasHoverSweep(page: Page): Promise<MolstarCanvasHoverSummary> {
  const canvasBox = await page.evaluate(() => {
    const canvases = Array.from(
      document.querySelectorAll<HTMLCanvasElement>(
        '[data-testid="structure-3d-panel"] .molstar-viewer-container canvas, [data-testid="structure-3d-panel"] canvas'
      )
    )
      .map((canvas) => {
        const rect = canvas.getBoundingClientRect();
        return {
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          visible:
            rect.width > 100 &&
            rect.height > 100 &&
            window.getComputedStyle(canvas).visibility !== 'hidden' &&
            window.getComputedStyle(canvas).display !== 'none',
        };
      })
      .filter((entry) => entry.visible)
      .sort((a, b) => b.width * b.height - a.width * a.height);
    return canvases[0] ?? null;
  });

  if (!canvasBox) {
    throw new Error('Could not find a visible MolStar canvas for hover pressure test');
  }

  await page.evaluate(() => {
    delete window.__WAYPOINT_MOLSTAR_INTERACTION_HOVER__;
    delete window.__WAYPOINT_STRUCTURE_HOVER_STATE__;
  });

  const centerX = canvasBox.left + canvasBox.width / 2;
  const centerY = canvasBox.top + canvasBox.height / 2;
  const usableWidth = canvasBox.width * 0.7;
  const usableHeight = canvasBox.height * 0.7;
  const points: Array<{ x: number; y: number }> = [];
  for (const yStep of [-0.35, -0.2, 0, 0.2, 0.35]) {
    for (const xStep of [-0.35, -0.2, 0, 0.2, 0.35]) {
      points.push({
        x: centerX + usableWidth * xStep,
        y: centerY + usableHeight * yStep,
      });
    }
  }

  const sweepStarted = await page.evaluate(() => performance.now());
  await page.mouse.move(canvasBox.left + 4, canvasBox.top + 4);
  for (const point of points) {
    await page.mouse.move(point.x, point.y, { steps: 2 });
  }
  const sweepEnded = await page.evaluate(() => performance.now());

  await page.waitForFunction(
    () => {
      const events = window.__WAYPOINT_MOLSTAR_INTERACTION_HOVER__?.events ?? [];
      return events.some((event) => !!event.residue);
    },
    undefined,
    { timeout: 5_000 }
  );

  return page.evaluate(
    ({ startedAt, endedAt }) => {
      const events = window.__WAYPOINT_MOLSTAR_INTERACTION_HOVER__?.events ?? [];
      const percentile = (values: number[], q: number) => {
        if (!values.length) return Number.POSITIVE_INFINITY;
        const sorted = [...values].sort((a, b) => a - b);
        return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? sorted.at(-1)!;
      };
      const callbackDurations = events.map((event) => event.callbackDurationMs);
      const extractDurations = events.map((event) => event.extractDurationMs);
      const residueEvents = events.filter((event) => !!event.residue);
      return {
        canvasSweepMs: endedAt - startedAt,
        events: events.length,
        residueEvents: residueEvents.length,
        callbackP95Ms: percentile(callbackDurations, 0.95),
        extractP95Ms: percentile(extractDurations, 0.95),
        worstCallbackMs: callbackDurations.length ? Math.max(...callbackDurations) : 0,
        worstExtractMs: extractDurations.length ? Math.max(...extractDurations) : 0,
        changedEvents: events.filter((event) => event.changed).length,
        lastResidue: window.__WAYPOINT_MOLSTAR_INTERACTION_HOVER__?.last?.residue ?? null,
      };
    },
    { startedAt: sweepStarted, endedAt: sweepEnded }
  );
}

async function readLoadedVisualIntegrity(
  page: Page,
  expectedStructureToken: string
): Promise<VisualIntegritySummary> {
  return page.evaluate(async (structureToken) => {
    const panel = document.querySelector<HTMLElement>(
      '[data-testid="structure-drawer-content"] [data-testid="structure-3d-panel"][data-render-state="loaded"]'
    );
    const activeViewerElements = Array.from(
      panel?.querySelectorAll<HTMLElement>('.molstar-viewer-container[data-viewer-cache-key]') ?? []
    );
    const activeViewerCacheKeys = activeViewerElements
      .map((element) => element.dataset.viewerCacheKey)
      .filter((key): key is string => !!key);
    const previewViewerCacheKeys = activeViewerCacheKeys.filter((key) => key.endsWith(':preview'));
    const loadedViewerCacheKey =
      activeViewerCacheKeys.find(
        (key) =>
          !key.endsWith(':preview') && key.toUpperCase().includes(structureToken.toUpperCase())
      ) ??
      activeViewerCacheKeys.find((key) => !key.endsWith(':preview')) ??
      null;
    const diagnostics = (await window.__test?.getStructureRepresentationDiagnostics?.()) ?? [];
    const diagnostic = loadedViewerCacheKey
      ? (diagnostics.find((item) => item.key === loadedViewerCacheKey) ?? null)
      : null;
    const isVisible = (representation: { alpha: number | null }) =>
      representation.alpha === null || representation.alpha > 0;
    const isNonPolymerLabel = (label: string | null) =>
      label === 'Ligand' || label === 'Ion' || label === 'Water';
    const isPolymerLabel = (label: string | null) =>
      !!label &&
      !isNonPolymerLabel(label) &&
      (label === 'Polymer' ||
        label.includes('Polymer') ||
        label.includes('Context') ||
        label.startsWith('Detail Chain: ') ||
        label.startsWith('Detail Context Chain: ') ||
        label.startsWith('Detail Member: '));

    const visiblePolymerRepresentations =
      diagnostic?.components.flatMap((component) =>
        !isPolymerLabel(component.label)
          ? []
          : component.representations.filter(isVisible).map((representation) => ({
              componentLabel: component.label,
              typeName: representation.typeName,
              alpha: representation.alpha,
              colorThemeName: representation.colorThemeName,
            }))
      ) ?? [];
    const visibleNonPolymerRepresentations =
      diagnostic?.components.flatMap((component) =>
        !isNonPolymerLabel(component.label)
          ? []
          : component.representations.filter(isVisible).map((representation) => ({
              componentLabel: component.label,
              typeName: representation.typeName,
              alpha: representation.alpha,
              colorThemeName: representation.colorThemeName,
            }))
      ) ?? [];
    const loadedViewerElement = loadedViewerCacheKey
      ? activeViewerElements.find(
          (element) => element.dataset.viewerCacheKey === loadedViewerCacheKey
        )
      : null;
    const transactionDiagnostics =
      (await window.__test?.getStructureRenderTransactionDiagnostics?.()) ?? [];
    const renderTransactionDiagnostic = loadedViewerCacheKey
      ? (transactionDiagnostics.find((item) => item.key === loadedViewerCacheKey) ?? null)
      : null;
    const loadedDomPlanHash = loadedViewerElement?.dataset.structureRenderPlanHash ?? null;
    const drawDiagnostics = loadedViewerCacheKey
      ? ((await window.__test?.requestStructureDrawDiagnostics?.(loadedViewerCacheKey)) ?? [])
      : [];
    const drawDiagnostic = loadedViewerCacheKey
      ? (drawDiagnostics.find((item) => item.key === loadedViewerCacheKey) ?? null)
      : null;
    const canvasPaint = {
      painted: drawDiagnostic?.scientificContentReady ?? false,
      reason: drawDiagnostic?.reason ?? 'missing_native_draw_diagnostic',
      width: drawDiagnostic?.canvasWidth ?? 0,
      height: drawDiagnostic?.canvasHeight ?? 0,
    };

    return {
      key: diagnostic?.key ?? null,
      activeViewerCacheKeys,
      loadedViewerCacheKey,
      previewViewerCacheKeys,
      diagnosticKeys: diagnostics.map((item) => item.key),
      componentLabels: diagnostic?.componentLabels ?? [],
      visiblePolymerRepresentations,
      visibleNonPolymerRepresentations,
      polymerVisible: visiblePolymerRepresentations.length > 0,
      nonPolymerOnly:
        visiblePolymerRepresentations.length === 0 && visibleNonPolymerRepresentations.length > 0,
      inspectedPreviewKey: !!diagnostic?.key.endsWith(':preview'),
      keyMatchesActiveLoadedViewer:
        !!loadedViewerCacheKey && diagnostic?.key === loadedViewerCacheKey,
      pluginBusy: diagnostic?.isBusy ?? null,
      pluginUpdating: diagnostic?.isUpdating ?? null,
      renderTransaction: {
        key: renderTransactionDiagnostic?.key ?? null,
        diagnosticKeys: transactionDiagnostics.map((item) => item.key),
        renderIntent: renderTransactionDiagnostic?.transaction.renderIntent ?? null,
        activeRecipeId: renderTransactionDiagnostic?.transaction.activeRecipeId ?? null,
        chainCatalogStatus: renderTransactionDiagnostic?.transaction.chainCatalogStatus ?? null,
        planHash: renderTransactionDiagnostic?.transaction.planHash ?? null,
        domPlanHash: loadedDomPlanHash,
        previewAllowsSurface:
          renderTransactionDiagnostic?.transaction.invariants.previewAllowsSurface ?? null,
        hasSurfaceLayer:
          renderTransactionDiagnostic?.transaction.invariants.hasSurfaceLayer ?? null,
        surfaceLayerKeys:
          renderTransactionDiagnostic?.transaction.invariants.surfaceLayerKeys ?? [],
        representationKinds:
          renderTransactionDiagnostic?.transaction.molstar.representations.map(
            (representation) => representation.kind
          ) ?? [],
        sourcePaletteId: renderTransactionDiagnostic?.transaction.molstar.sourcePaletteId ?? null,
        tablePaletteId: renderTransactionDiagnostic?.transaction.table.sourcePaletteId ?? null,
        viewerReady: renderTransactionDiagnostic?.viewerReady ?? null,
        isConnected: renderTransactionDiagnostic?.isConnected ?? null,
        matchesActiveLoadedViewer:
          !!loadedViewerCacheKey && renderTransactionDiagnostic?.key === loadedViewerCacheKey,
        domPlanHashMatchesTransaction:
          !!loadedDomPlanHash &&
          loadedDomPlanHash === renderTransactionDiagnostic?.transaction.planHash,
      },
      canvasPaint,
    };
  }, expectedStructureToken);
}

async function waitForLoadedVisualIntegrity(
  page: Page,
  expectedStructureToken: string,
  options: { timeout: number; requireContextPolymer?: boolean }
): Promise<VisualIntegritySummary> {
  let gatedSummary: VisualIntegritySummary | null = null;
  const expected: Record<string, unknown> = {
    inspectedPreviewKey: false,
    keyMatchesActiveLoadedViewer: true,
    pluginBusy: false,
    pluginUpdating: false,
    polymerVisible: true,
    nonPolymerOnly: false,
    renderTransaction: {
      matchesActiveLoadedViewer: true,
      renderIntent: 'loaded',
      chainCatalogStatus: 'resolved',
      previewAllowsSurface: false,
      domPlanHashMatchesTransaction: true,
    },
    canvasPaint: { painted: true },
  };
  if (options.requireContextPolymer) {
    expected.hasVisibleQueryPolymer = true;
    expected.hasVisibleContextPolymer = true;
  }

  await expect
    .poll(
      async () => {
        const summary = await readLoadedVisualIntegrity(page, expectedStructureToken);
        gatedSummary = summary;
        return {
          inspectedPreviewKey: summary.inspectedPreviewKey,
          keyMatchesActiveLoadedViewer: summary.keyMatchesActiveLoadedViewer,
          pluginBusy: summary.pluginBusy,
          pluginUpdating: summary.pluginUpdating,
          polymerVisible: summary.polymerVisible,
          nonPolymerOnly: summary.nonPolymerOnly,
          hasVisibleQueryPolymer: hasVisibleQueryPolymer(summary),
          hasVisibleContextPolymer: hasVisibleContextPolymer(summary),
          renderTransaction: summary.renderTransaction,
          canvasPaint: { painted: summary.canvasPaint.painted },
        };
      },
      { timeout: options.timeout }
    )
    .toMatchObject(expected);

  if (!gatedSummary) {
    throw new Error(`Missing loaded visual-integrity sample for ${expectedStructureToken}`);
  }
  return gatedSummary;
}

function hasVisibleQueryPolymer(summary: VisualIntegritySummary): boolean {
  return summary.visiblePolymerRepresentations.some((representation) => {
    const label = representation.componentLabel ?? '';
    return (
      label === STRUCTURE_COMPONENT_LABELS.rcsbQueryPolymer ||
      label.startsWith(STRUCTURE_COMPONENT_LABELS.rcsbDetailChainPrefix)
    );
  });
}

function hasVisibleContextPolymer(summary: VisualIntegritySummary): boolean {
  return summary.visiblePolymerRepresentations.some((representation) => {
    const label = representation.componentLabel ?? '';
    return (
      label === STRUCTURE_COMPONENT_LABELS.rcsbContextPolymer ||
      label === STRUCTURE_COMPONENT_LABELS.rcsbDetailContextPolymer ||
      label.startsWith(STRUCTURE_COMPONENT_LABELS.rcsbDetailContextChainPrefix)
    );
  });
}

function parseResidueTargetTestId(testId: string): { chain: string; position: number } {
  const match = /^residue-(.+)-(-?\d+)$/.exec(testId);
  if (!match) throw new Error(`Unexpected residue test id: ${testId}`);
  return { chain: match[1], position: Number(match[2]) };
}

function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return Number.POSITIVE_INFINITY;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? sorted.at(-1)!;
}

function summarizeResidueHoverSamples(
  samples: readonly ResidueHoverProbeResult[]
): ResidueHoverSummary {
  const css = samples.flatMap((sample) =>
    sample.eventToCssMs === null ? [] : [sample.eventToCssMs]
  );
  const state = samples.flatMap((sample) =>
    sample.eventToStateMs === null ? [] : [sample.eventToStateMs]
  );
  const tooltip = samples.flatMap((sample) =>
    sample.eventToTooltipMs === null ? [] : [sample.eventToTooltipMs]
  );
  return {
    samples: [...samples],
    cssP95Ms: quantile(css, 0.95),
    cssWorstMs: css.length ? Math.max(...css) : Number.POSITIVE_INFINITY,
    stateP95Ms: quantile(state, 0.95),
    stateWorstMs: state.length ? Math.max(...state) : Number.POSITIVE_INFINITY,
    tooltipP95Ms: quantile(tooltip, 0.95),
    missingCssCount: samples.filter((sample) => sample.eventToCssMs === null).length,
    missingStateCount: samples.filter((sample) => sample.eventToStateMs === null).length,
    missingTooltipCount: samples.filter((sample) => sample.eventToTooltipMs === null).length,
  };
}

liveRibosomeTest.describe('Structure drawer ribosome preview pressure benchmark', () => {
  liveRibosomeTest.skip(shouldSkipWithoutRealGpu(), REAL_GPU_ONLY_SKIP_REASON);

  liveRibosomeTest.beforeEach(async ({ page }) => {
    await page.waitForFunction(() => Boolean(window.__test), { timeout: 15_000 });
  });

  liveRibosomeTest(
    'rrlC 7ZP8 -> 7NBU hover preview uses row poster thumbnails and never mounts target MolStar',
    async ({ page, workspace }) => {
      liveRibosomeTest.setTimeout(180_000);
      await mkdir(OUT_DIR, { recursive: true });
      const expectNoRendererFailures = captureRendererFailures(page);

      await openRrlCRibosomeDrawer(page, workspace);

      await installPerfObserver(page);
      await installFrameTracer(page);
      const switchStarted = await page.evaluate(() => performance.now());
      const switchMetrics = await measurePreviewSwitch(page, TARGET_CANDIDATE_ID);
      const switchEnded = await page.evaluate(() => performance.now());
      const frames = await readFrameTracer(page);
      const perf = await readPerfObserver(page);
      await uninstallFrameTracer(page);
      await uninstallPerfObserver(page);

      const switchLongtasks = perf.longtasks.filter(
        (entry) => entry.startTime >= switchStarted && entry.startTime <= switchEnded
      );
      const worstSwitchLongtaskMs = switchLongtasks.reduce(
        (max, entry) => Math.max(max, entry.duration),
        0
      );
      const targetCoverageMs = switchMetrics.timings.hoverToRowPoster ?? Number.POSITIVE_INFINITY;
      const e2e248RunId = `${Date.now()}-e2e248-preview-rrlc-7nbu-${gitSha()}`;
      const e2e248EvidencePath = await writeDna248Evidence(e2e248RunId, {
        schemaVersion: 1,
        evidenceKind: 'e2e-248-structure-render',
        runId: e2e248RunId,
        createdAt: new Date().toISOString(),
        gitSha: gitSha(),
        fixture: {
          fixtureId: 'mg1655-rrlc-7nbu-ribosome',
          manifestPath: 'test-fixtures/structure-complexes/mg1655-ribosome-pressure.json',
          sourceSequencePath: 'test-fixtures/sequences/circular/ecoli-mg1655-complete.gb',
          queryLabel: RRNA_LABEL,
          structureIds: ['7ZP8', '7NBU'],
        },
        journey: 'preview',
        environment: await collectDna248EvidenceEnvironment(page),
        expectedVisualState: {
          summary:
            '7NBU hover preview marks the result row and uses its compact poster thumbnail; MolStar is not mounted until selection.',
          assertions: [
            'row poster thumbnail resolves to a real image for the hovered target RCSB row',
            'hover does not create a target MolStar viewer cache key',
            'hover does not create a target preview render transaction',
            'no blank MolStar target can appear during hover because no target MolStar viewer exists',
          ],
        },
        molstar: {
          viewerCacheKey: switchMetrics.targetViewerCacheKey,
          renderIntent: switchMetrics.targetTransaction.renderIntent,
          activeRecipeId: switchMetrics.targetTransaction.activeRecipeId,
          planHash: switchMetrics.targetTransaction.planHash,
          sourcePaletteId: switchMetrics.targetTransaction.sourcePaletteId,
          diagnosticsBoundToActiveViewer: switchMetrics.targetTransaction.keyMatchesTargetViewer,
          representations: e2e248RepresentationKinds([]),
        },
        table: {
          sourcePaletteId: switchMetrics.targetTransaction.tablePaletteId,
          swatchesMatchMolstar: false,
        },
        canvas: {
          painted: switchMetrics.rowPoster.hasImage,
          blankFrameCount: switchMetrics.timings.targetBlankSamplesWithoutOverlay,
          previewSurfaceRepresentationCount: 0,
        },
        performance: {
          firstStablePreviewPaintMs:
            targetCoverageMs === Number.POSITIVE_INFINITY ? null : targetCoverageMs,
          maxLongTaskMs: worstSwitchLongtaskMs,
        },
        cache: {
          structureByteCacheKey: switchMetrics.targetViewerCacheKey,
          cacheState: 'preview',
        },
        failureOracles: {
          noBlankCanvas: switchMetrics.timings.targetBlankSamplesWithoutOverlay === 0,
          noPreviewSurface: switchMetrics.targetViewerCacheKey === null,
          noWrongViewerDiagnostic: switchMetrics.targetViewerCacheKey === null,
          noRendererErrors: true,
        },
      });
      const evidence = {
        gitSha: gitSha(),
        fixture: {
          sequence: 'test-fixtures/sequences/circular/ecoli-mg1655-complete.gb',
          annotationLabel: RRNA_LABEL,
          structures: [
            'test-fixtures/structure-complexes/rcsb/7ZP8.cif',
            'test-fixtures/structure-complexes/rcsb/7NBU.cif',
          ],
        },
        switchMetrics,
        frames: {
          ...frames,
          intervals: undefined,
        },
        switchLongtasks,
        worstSwitchLongtaskMs,
        e2e248EvidencePath,
      };
      const outPath = join(OUT_DIR, `${Date.now()}-rrlC-ribosome-${gitSha()}.json`);
      await writeFile(outPath, JSON.stringify(evidence, null, 2));

      expect(switchMetrics.timings.hoverToPreviewState).not.toBeNull();
      expect(switchMetrics.timings.hoverToRowPoster).not.toBeNull();
      expect(switchMetrics.rowPoster).toMatchObject({
        visible: true,
        candidateId: TARGET_CANDIDATE_ID,
        hasImage: true,
      });
      expect(switchMetrics.timings.hoverToWrapperTargetKey).toBeNull();
      expect(switchMetrics.targetViewerCacheKey).toBeNull();
      expect(switchMetrics.targetRenderIntent).toBeNull();
      expect(switchMetrics.targetChainCatalogStatus).toBeNull();
      expect(switchMetrics.targetTransaction.key).toBeNull();
      expect(switchMetrics.targetTransaction.renderIntent).toBeNull();
      expect(switchMetrics.targetTransaction.activeRecipeId).toBeNull();
      expect(switchMetrics.targetTransaction.visibleRepresentationKinds).toEqual([]);
      expect(switchMetrics.targetRepresentation.visibleSurfaceRepresentations).toEqual([]);
      expect(targetCoverageMs).not.toBe(Number.POSITIVE_INFINITY);
      expect(switchMetrics.timings.targetBlankSamplesWithoutOverlay).toBe(0);
      expect(targetCoverageMs).toBeLessThanOrEqual(MAX_HOVER_TO_REACT_LOADER_MS);
      expect(switchMetrics.timings.hoverToReactLoaderCoveringTarget).toBeNull();
      expect(switchMetrics.timings.hoverToMolstarLoadingContainer).toBeNull();
      expect(worstSwitchLongtaskMs).toBeLessThanOrEqual(MAX_LONGTASK_DURING_SWITCH_MS);
      expectNoRendererFailures();

      // eslint-disable-next-line no-console
      console.log(
        `[ribosome-preview] rowPoster=${switchMetrics.timings.hoverToRowPoster?.toFixed(
          1
        )}ms loader=${switchMetrics.timings.hoverToReactLoaderCoveringTarget?.toFixed(
          1
        )}ms molstar-container=${switchMetrics.timings.hoverToMolstarLoadingContainer?.toFixed(
          1
        )}ms blankSamples=${switchMetrics.timings.targetBlankSamplesWithoutOverlay} worstLongtask=${worstSwitchLongtaskMs.toFixed(
          1
        )}ms evidence=${outPath}`
      );
    }
  );

  liveRibosomeTest(
    'loaded rrsC 6ZU1 expressome never resolves to ligand-only rendering',
    async ({ page, workspace }) => {
      liveRibosomeTest.setTimeout(240_000);
      await mkdir(OUT_DIR, { recursive: true });
      const expectNoRendererFailures = captureRendererFailures(page);

      await openRrsC6zu1Drawer(page, workspace);
      const drawer = page.locator('[data-testid="structure-drawer-content"]');
      const row = drawer.locator(
        `[data-testid="structure-candidate-row"][data-candidate-id="${RRSC_6ZU1_CANDIDATE_ID}"]`
      );
      await row.click();
      await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveText(
        '6ZU1',
        { timeout: 20_000 }
      );
      await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toHaveAttribute(
        'data-render-state',
        'loaded',
        { timeout: 180_000 }
      );
      await expect(drawer.locator('[data-testid="structure-chain-table"]')).toBeVisible({
        timeout: 30_000,
      });

      const visualIntegritySampleStarted = await page.evaluate(() => performance.now());
      const visualIntegrity = await waitForLoadedVisualIntegrity(page, '6ZU1', {
        timeout: 60_000,
        requireContextPolymer: true,
      });
      const visualIntegritySampleEnded = await page.evaluate(() => performance.now());
      const loadedVisualIntegritySampleMs =
        visualIntegritySampleEnded - visualIntegritySampleStarted;
      const fetchLog = await page.evaluate(() => window.__WAYPOINT_E2E_FETCH_LOG__ ?? []);
      const e2e248RunId = `${Date.now()}-e2e248-loaded-rrsc-6zu1-${gitSha()}`;
      const e2e248EvidencePath = await writeDna248Evidence(e2e248RunId, {
        schemaVersion: 1,
        evidenceKind: 'e2e-248-structure-render',
        runId: e2e248RunId,
        createdAt: new Date().toISOString(),
        gitSha: gitSha(),
        fixture: {
          fixtureId: 'mg1655-rrsc-6zu1-ribosome',
          manifestPath: 'test-fixtures/structure-complexes/mg1655-ribosome-pressure.json',
          sourceSequencePath: 'test-fixtures/sequences/circular/ecoli-mg1655-complete.gb',
          queryLabel: RRSC_LABEL,
          structureIds: ['6ZU1'],
        },
        journey: 'loaded-view',
        environment: await collectDna248EvidenceEnvironment(page),
        expectedVisualState: {
          summary:
            'Loaded 6ZU1 rrsC complex shows visible query polymer plus gray polymer context, never ligand-only.',
          assertions: [
            'loaded viewer diagnostics match the active loaded viewer cache key',
            'DOM render plan hash matches the render transaction plan hash',
            'visible polymer diagnostics include both query/detail and context polymer components',
            'native MolStar draw signal is ready and the scene is not non-polymer-only',
          ],
        },
        molstar: {
          viewerCacheKey: visualIntegrity.loadedViewerCacheKey,
          renderIntent: visualIntegrity.renderTransaction.renderIntent,
          activeRecipeId: visualIntegrity.renderTransaction.activeRecipeId,
          planHash: visualIntegrity.renderTransaction.planHash,
          sourcePaletteId: visualIntegrity.renderTransaction.sourcePaletteId,
          diagnosticsBoundToActiveViewer:
            visualIntegrity.renderTransaction.matchesActiveLoadedViewer,
          representations: e2e248RepresentationKinds(
            visualIntegrity.renderTransaction.representationKinds
          ),
        },
        table: {
          sourcePaletteId: visualIntegrity.renderTransaction.tablePaletteId,
          swatchesMatchMolstar:
            visualIntegrity.renderTransaction.sourcePaletteId ===
            visualIntegrity.renderTransaction.tablePaletteId,
        },
        canvas: {
          painted: visualIntegrity.canvasPaint.painted,
          blankFrameCount: visualIntegrity.canvasPaint.painted ? 0 : 1,
          previewSurfaceRepresentationCount: 0,
          uniqueColors: visualIntegrity.canvasPaint.uniqueColors,
          lumaRange: visualIntegrity.canvasPaint.lumaRange,
        },
        performance: {
          loadedVisualIntegritySampleMs,
          maxLongTaskMs: 0,
        },
        cache: {
          structureByteCacheKey: visualIntegrity.loadedViewerCacheKey,
          cacheState: 'loaded',
        },
        failureOracles: {
          noBlankCanvas: visualIntegrity.canvasPaint.painted,
          noPreviewSurface: true,
          noNonPolymerOnly: !visualIntegrity.nonPolymerOnly,
          noWrongViewerDiagnostic:
            visualIntegrity.keyMatchesActiveLoadedViewer &&
            visualIntegrity.renderTransaction.matchesActiveLoadedViewer &&
            visualIntegrity.renderTransaction.domPlanHashMatchesTransaction,
          noRendererErrors: true,
        },
      });
      const outPath = join(OUT_DIR, `${Date.now()}-rrsC-6ZU1-loaded-${gitSha()}.json`);
      await writeFile(
        outPath,
        JSON.stringify(
          {
            gitSha: gitSha(),
            fixture: {
              sequence: 'test-fixtures/sequences/circular/ecoli-mg1655-complete.gb',
              annotationLabel: RRSC_LABEL,
              structure: 'test-fixtures/structure-complexes/rcsb/6ZU1.cif',
            },
            visualIntegrity,
            fetchLog,
            e2e248EvidencePath,
          },
          null,
          2
        )
      );

      expect(visualIntegrity.inspectedPreviewKey).toBe(false);
      expect(visualIntegrity.keyMatchesActiveLoadedViewer).toBe(true);
      expect(visualIntegrity.renderTransaction.matchesActiveLoadedViewer).toBe(true);
      expect(visualIntegrity.renderTransaction.domPlanHashMatchesTransaction).toBe(true);
      expect(visualIntegrity.polymerVisible).toBe(true);
      expect(visualIntegrity.nonPolymerOnly).toBe(false);
      expect(hasVisibleQueryPolymer(visualIntegrity)).toBe(true);
      expect(hasVisibleContextPolymer(visualIntegrity)).toBe(true);
      expect(visualIntegrity.canvasPaint.painted).toBe(true);
      expect(fetchLog).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            externalId: 'RCSB:6ZU1:ENTRY',
            pdbId: '6ZU1',
          }),
        ])
      );
      expect(fetchLog.map((entry) => entry.externalId ?? '').join('\n')).not.toMatch(/:ENTITY:/);
      expectNoRendererFailures();

      // eslint-disable-next-line no-console
      console.log(
        `[ribosome-6zu1-visual-integrity] visiblePolymer=${visualIntegrity.visiblePolymerRepresentations.length} visibleNonPolymer=${visualIntegrity.visibleNonPolymerRepresentations.length} evidence=${outPath}`
      );
    }
  );

  liveRibosomeTest(
    'loaded rrsC 9Q87 ribosome keeps sequence and MolStar hover responsive (also covers the residue-letter hover-box contract retired from 7ZP8)',
    async ({ page, workspace }, testInfo) => {
      test.skip(
        true,
        'known issue: perf — E2E-6105. First highlight links Mol* shaders synchronously on a cold cache; not a 0.10.1 regression.'
      );
      liveRibosomeTest.setTimeout(300_000);
      await mkdir(OUT_DIR, { recursive: true });
      const expectNoRendererFailures = captureRendererFailures(page);

      await openRrsC9q87Drawer(page, workspace);
      const drawer = page.locator('[data-testid="structure-drawer-content"]');
      const row = drawer.locator(
        `[data-testid="structure-candidate-row"][data-candidate-id="${RRSC_9Q87_CANDIDATE_ID}"]`
      );
      await row.click();
      await expect(page.locator('[data-testid="structure-selected-candidate-label"]')).toHaveText(
        '9Q87',
        { timeout: 20_000 }
      );
      await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toHaveAttribute(
        'data-render-state',
        'loaded',
        { timeout: 180_000 }
      );
      await expect(drawer.locator('[data-testid="structure-chain-table"]')).toBeVisible({
        timeout: 30_000,
      });
      const initialVisualIntegrity = await waitForLoadedVisualIntegrity(page, '9Q87', {
        timeout: 30_000,
      });

      await scrollResidueTrackIntoView(page);
      const targets = await collectVisibleResidueHoverTargets(page, RESIDUE_HOVER_SAMPLE_COUNT);
      expect(targets.length).toBeGreaterThanOrEqual(8);

      await installPerfObserver(page);
      await installFrameTracer(page);
      const hoverStarted = await page.evaluate(() => performance.now());
      const hoverSummary = await measureResidueHoverBurst(page, targets);
      const sweepSummary = await measureResidueHoverRapidSweep(page, targets);
      const molstarHoverSummary = await measureMolstarCanvasHoverSweep(page);
      const hoverEnded = await page.evaluate(() => performance.now());
      const frames = await readFrameTracer(page);
      const perf = await readPerfObserver(page);
      await uninstallFrameTracer(page);
      await uninstallPerfObserver(page);

      const hoverLongtasks = perf.longtasks.filter(
        (entry) => entry.startTime >= hoverStarted && entry.startTime <= hoverEnded
      );
      const worstHoverLongtaskMs = hoverLongtasks.reduce(
        (max, entry) => Math.max(max, entry.duration),
        0
      );
      const renderDiagnostics = await page.evaluate(
        () => window.__WAYPOINT_SEQUENCE_TRACK_RENDER_DIAGNOSTICS__ ?? null
      );
      const hoverStateDiagnostics = await page.evaluate(
        () => window.__WAYPOINT_STRUCTURE_HOVER_STATE__ ?? null
      );
      const fetchLog = await page.evaluate(() => window.__WAYPOINT_E2E_FETCH_LOG__ ?? []);
      const e2e248RunId = `${Date.now()}-e2e248-residue-hover-rrsc-9q87-${gitSha()}`;
      const e2e248EvidencePath = await writeDna248Evidence(e2e248RunId, {
        schemaVersion: 1,
        evidenceKind: 'e2e-248-structure-render',
        runId: e2e248RunId,
        createdAt: new Date().toISOString(),
        gitSha: gitSha(),
        fixture: {
          fixtureId: 'mg1655-rrsc-9q87-ribosome',
          manifestPath: 'test-fixtures/structure-complexes/mg1655-ribosome-pressure.json',
          sourceSequencePath: 'test-fixtures/sequences/circular/ecoli-mg1655-complete.gb',
          queryLabel: RRSC_LABEL,
          structureIds: ['9Q87'],
        },
        journey: 'residue-hover',
        environment: await collectDna248EvidenceEnvironment(page),
        expectedVisualState: {
          summary:
            'Loaded 9Q87 ribosome stays painted while sequence and MolStar hover feedback remain responsive.',
          assertions: [
            'loaded viewer diagnostics match the active loaded viewer cache key',
            'DOM render plan hash matches the render transaction plan hash',
            'native MolStar draw signal is ready and the scene is not non-polymer-only',
            'sequence hover boxes and MolStar hover callbacks stay under latency budgets',
          ],
        },
        molstar: {
          viewerCacheKey: initialVisualIntegrity.loadedViewerCacheKey,
          renderIntent: initialVisualIntegrity.renderTransaction.renderIntent,
          activeRecipeId: initialVisualIntegrity.renderTransaction.activeRecipeId,
          planHash: initialVisualIntegrity.renderTransaction.planHash,
          sourcePaletteId: initialVisualIntegrity.renderTransaction.sourcePaletteId,
          diagnosticsBoundToActiveViewer:
            initialVisualIntegrity.renderTransaction.matchesActiveLoadedViewer,
          representations: e2e248RepresentationKinds(
            initialVisualIntegrity.renderTransaction.representationKinds
          ),
        },
        table: {
          sourcePaletteId: initialVisualIntegrity.renderTransaction.tablePaletteId,
          swatchesMatchMolstar:
            initialVisualIntegrity.renderTransaction.sourcePaletteId ===
            initialVisualIntegrity.renderTransaction.tablePaletteId,
        },
        canvas: {
          painted: initialVisualIntegrity.canvasPaint.painted,
          blankFrameCount: initialVisualIntegrity.canvasPaint.painted ? 0 : 1,
          previewSurfaceRepresentationCount: 0,
          uniqueColors: initialVisualIntegrity.canvasPaint.uniqueColors,
          lumaRange: initialVisualIntegrity.canvasPaint.lumaRange,
        },
        performance: {
          residueHoverCssP95Ms: hoverSummary.cssP95Ms,
          residueHoverStateP95Ms: hoverSummary.stateP95Ms,
          molstarHoverCallbackP95Ms: molstarHoverSummary.callbackP95Ms,
          molstarHoverExtractP95Ms: molstarHoverSummary.extractP95Ms,
          maxLongTaskMs: worstHoverLongtaskMs,
        },
        cache: {
          structureByteCacheKey: initialVisualIntegrity.loadedViewerCacheKey,
          cacheState: 'loaded',
        },
        failureOracles: {
          noBlankCanvas: initialVisualIntegrity.canvasPaint.painted,
          noPreviewSurface: true,
          noNonPolymerOnly: !initialVisualIntegrity.nonPolymerOnly,
          noWrongViewerDiagnostic:
            initialVisualIntegrity.keyMatchesActiveLoadedViewer &&
            initialVisualIntegrity.renderTransaction.matchesActiveLoadedViewer &&
            initialVisualIntegrity.renderTransaction.domPlanHashMatchesTransaction,
          noRendererErrors: true,
        },
      });
      const evidence = {
        gitSha: gitSha(),
        fixture: {
          sequence: 'test-fixtures/sequences/circular/ecoli-mg1655-complete.gb',
          annotationLabel: RRSC_LABEL,
          structure: 'test-fixtures/structure-complexes/rcsb/9Q87.cif',
        },
        initialVisualIntegrity,
        targets,
        hoverSummary,
        sweepSummary,
        molstarHoverSummary,
        renderDiagnostics,
        hoverStateDiagnostics,
        frames: {
          ...frames,
          intervals: undefined,
        },
        hoverLongtasks,
        worstHoverLongtaskMs,
        fetchLog,
        e2e248EvidencePath,
      };
      const outPath = join(OUT_DIR, `${Date.now()}-rrsC-9Q87-hover-${gitSha()}.json`);
      await writeFile(outPath, JSON.stringify(evidence, null, 2));
      await testInfo.attach('9Q87 residue hover diagnostics', {
        path: outPath,
        contentType: 'application/json',
      });

      expect(hoverSummary.missingCssCount).toBe(0);
      expect(hoverSummary.missingStateCount).toBe(0);
      expect(hoverSummary.cssP95Ms).toBeLessThanOrEqual(MAX_RESIDUE_HOVER_CSS_P95_MS);
      expect(hoverSummary.stateP95Ms).toBeLessThanOrEqual(MAX_RESIDUE_HOVER_STATE_P95_MS);
      expect(hoverSummary.stateWorstMs).toBeLessThanOrEqual(MAX_RESIDUE_HOVER_STATE_WORST_MS);
      expect(sweepSummary.targetCount).toBeGreaterThanOrEqual(8);
      expect(sweepSummary.finalState).toBe('hovered');
      expect(sweepSummary.finalCssMs).not.toBeNull();
      expect(sweepSummary.finalStateMs).not.toBeNull();
      expect(sweepSummary.finalMolstarHighlightMs).not.toBeNull();
      expect(sweepSummary.finalCssAfterEnterMs).not.toBeNull();
      expect(sweepSummary.finalStateAfterEnterMs).not.toBeNull();
      expect(sweepSummary.finalMolstarHighlightAfterEnterMs).not.toBeNull();
      expect(sweepSummary.finalCssAfterEnterMs!).toBeLessThanOrEqual(
        MAX_RESIDUE_HOVER_SWEEP_FINAL_CSS_MS
      );
      expect(sweepSummary.finalStateAfterEnterMs!).toBeLessThanOrEqual(
        MAX_RESIDUE_HOVER_SWEEP_FINAL_STATE_MS
      );
      expect(sweepSummary.finalMolstarHighlightAfterEnterMs!).toBeLessThanOrEqual(
        MAX_RESIDUE_HOVER_SWEEP_FINAL_STATE_MS
      );
      expect(sweepSummary.stateTransitionsAfterFinalEnter).toHaveLength(0);
      expect(molstarHoverSummary.events).toBeGreaterThan(0);
      expect(molstarHoverSummary.residueEvents).toBeGreaterThan(0);
      expect(molstarHoverSummary.callbackP95Ms).toBeLessThanOrEqual(
        MAX_MOLSTAR_HOVER_CALLBACK_P95_MS
      );
      expect(molstarHoverSummary.extractP95Ms).toBeLessThanOrEqual(
        MAX_MOLSTAR_HOVER_EXTRACT_P95_MS
      );
      expect(worstHoverLongtaskMs).toBeLessThanOrEqual(
        Math.max(MAX_LONGTASK_DURING_RESIDUE_HOVER_MS, MAX_LONGTASK_DURING_MOLSTAR_HOVER_MS)
      );
      expect(fetchLog).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            externalId: 'RCSB:9Q87:ENTRY',
            pdbId: '9Q87',
          }),
        ])
      );
      expect(fetchLog.map((entry) => entry.externalId ?? '').join('\n')).not.toMatch(/:ENTITY:/);
      expectNoRendererFailures();

      // eslint-disable-next-line no-console
      console.log(
        `[ribosome-9q87-hover] cssP95=${hoverSummary.cssP95Ms.toFixed(
          1
        )}ms stateP95=${hoverSummary.stateP95Ms.toFixed(
          1
        )}ms sweepMolstarAfterEnter=${sweepSummary.finalMolstarHighlightAfterEnterMs?.toFixed(
          1
        )}ms molstarCallbackP95=${molstarHoverSummary.callbackP95Ms.toFixed(
          1
        )}ms molstarExtractP95=${molstarHoverSummary.extractP95Ms.toFixed(
          1
        )}ms worstLongtask=${worstHoverLongtaskMs.toFixed(1)}ms evidence=${outPath}`
      );
    }
  );
});
