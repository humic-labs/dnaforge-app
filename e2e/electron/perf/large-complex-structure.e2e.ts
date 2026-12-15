// @electron-lane macos-gpu
import { mkdir, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, openSequenceDocument, test as base } from '../electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from '../fixtures/git-workspace';
import { showStructureSequence } from '../helpers/expect-scientific-molstar-draw';
import {
  REAL_GPU_ONLY_SKIP_REASON,
  shouldSkipWithoutRealGpu,
} from '../fixtures/molstar-live-webgl';

const RCSB_DIR = join(__dirname, '../../../test-fixtures/structure-complexes/rcsb');
const RCSB_1FS0_PDB = readFileSync(join(RCSB_DIR, '1FS0.pdb'), 'utf8');
const EVIDENCE_DIR = join(__dirname, '../../../.evidence/E2E-1392');
const LARGE_CHAIN_COUNT = 84;

const RCSB_POSTER_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
  <rect width="96" height="96" fill="#e2e8f0"/>
  <circle cx="48" cy="48" r="28" fill="#2563eb"/>
</svg>
`;

type FetchLogEntry = {
  url: string;
  status: number;
  body?: string;
  externalId?: string;
  pdbId?: string;
  mocked: boolean;
  ingestPath?: string;
};

type StructureLoadLegTimings = {
  startedAt: number;
  legs: Partial<Record<string, number>>;
  legDurations?: Partial<Record<string, number>>;
  slowAt?: number;
  throwingLeg?: string;
  finishedAt?: number;
  outcome?: string;
  firstPaint?: {
    resolution?: string;
    elapsedMs?: number;
    attempts?: number;
    structureCount?: number;
    representationCount?: number;
  };
};

type StructureLoadTelemetryEvent = {
  event: 'slow' | 'finished';
  outcome?: string;
  elapsedMs: number;
  sourceKind: string;
  currentLeg?: string;
  legDurations: Partial<Record<string, number>>;
  firstPaintResolution?: string;
};

declare global {
  interface Window {
    electronAPI?: {
      config?: {
        getApiUrl?: () => Promise<string>;
        restartSidecar?: () => Promise<string>;
      };
    };
    __WAYPOINT_E2E_FETCH_LOG__?: FetchLogEntry[];
    __structureLoadLegTimings?: StructureLoadLegTimings;
    __structureLoadTelemetry?: StructureLoadTelemetryEvent[];
    __test?: {
      openFile: (path: string) => Promise<string | null>;
      openFileAndGetDocument?: (
        path: string
      ) => Promise<{ tabId: string; documentId: string } | null>;
      closeAllTabs?: () => void;
      clearStructureBytesCacheForTest?: () => Promise<void>;
      setStructureDrawerResolverResultForTest: (result: unknown, delayMs?: number) => void;
      openStructureDrawer: (req: {
        translation: string;
        cdsLabel?: string;
        entityId?: string;
        hints: Record<string, unknown>;
      }) => Promise<void>;
      getStructureDrawerState: () => {
        status: string;
        error: { code: string; message: string } | null;
        isSlowLoad?: boolean;
        committedCandidateId: string | null;
      };
      handleStructureDrawerSlowForTest?: () => void;
    };
    __clearStructureCache?: () => void;
  }
}

type SidecarHealthProbe = {
  ok: boolean;
  apiUrl?: string;
  status?: number;
  externalReplay?: boolean;
  error?: string;
};

async function readSidecarHealth(page: Page): Promise<SidecarHealthProbe> {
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

async function ensureSidecarHttpReady(page: Page): Promise<SidecarHealthProbe> {
  let last: SidecarHealthProbe = { ok: false, error: 'sidecar health was not probed' };
  try {
    await expect
      .poll(
        async () => {
          last = await readSidecarHealth(page);
          return last.ok;
        },
        { timeout: 15_000, intervals: [500] }
      )
      .toBe(true);
  } catch {}
  return last;
}

const largeComplexTest = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({
      name: 'e2e-large-complex-structure',
      fixture: 'smallCircular',
    });
    await use(ws);
    ws.cleanup();
  },
});

function flicScaleCandidateResult(options?: { pdbId?: string; label?: string }) {
  const pdbId = options?.pdbId ?? '1FS0';
  const label = options?.label ?? `${pdbId} FliC-scale stand-in`;

  const candidate = {
    id: `rcsb:RCSB:${pdbId}:ENTRY:AUTH_ASYM:G`,
    provider: 'pdb' as const,
    structure: {
      kind: 'pdb' as const,
      pdbId,
      providerIdentityKey: `RCSB:${pdbId}:ENTRY:AUTH_ASYM:G`,
      authAsymIds: ['G'],
    },
    label,
    group: 'rcsb' as const,
    rank: 0,
    metadata: {
      pdbId,
      title: 'E2E-1392 large-complex stand-in (on-disk PDB)',
      method: 'X-RAY DIFFRACTION',
      resolution: 2.5,
      chainCount: LARGE_CHAIN_COUNT,
      chainIds: ['E', 'G'],
      polymerTypes: ['Protein'],
      entityDescriptions: ['ATP synthase epsilon chain', 'ATP synthase gamma chain'],
      organism: 'Escherichia coli',
      sourceUrl: `https://www.rcsb.org/structure/${pdbId}`,
    },
    provenance: {
      resolverSource: 'protein_sequence' as const,
      identity: 1,
      structureIdentity: {
        kind: 'rcsb' as const,
        providerIdentityKey: `RCSB:${pdbId}:ENTRY:AUTH_ASYM:G`,
        pdbId,
        authAsymIds: ['G'],
      },
    },
  };

  return {
    source: 'protein_sequence' as const,
    identity: 1,
    structure: candidate.structure,
    recommendedCandidateId: candidate.id,
    candidates: [candidate],
  };
}

async function installStructureByteMocks(
  page: Page,
  options: { ingestPath: 'on-disk' | 'streamed'; delayMs?: number }
): Promise<void> {
  await page.evaluate(
    ({ pdb, posterSvg, ingestPath, delayMs }) => {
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
            mocked: true,
            ingestPath,
          });
          return new Response(posterSvg, {
            status: 200,
            headers: { 'Content-Type': 'image/svg+xml' },
          });
        }
        if (url.includes('/external/rcsb/validate')) {
          return new Response(JSON.stringify({ valid: true, metadata: {} }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (!url.includes('/external/structure/bytes')) {
          return original(input, init);
        }

        const body = typeof init?.body === 'string' ? init.body : '{}';
        const parsed = JSON.parse(body) as { pdb_id?: string; external_id?: string };
        const externalId = parsed.external_id ?? '';

        if (delayMs && delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }

        window.__WAYPOINT_E2E_FETCH_LOG__?.push({
          url,
          status: 200,
          body,
          externalId,
          pdbId: parsed.pdb_id,
          mocked: true,
          ingestPath,
        });

        const headers = {
          'Content-Type': 'chemical/x-pdb',
          'X-Structure-Format': 'pdb',
          'X-External-Id': externalId || `RCSB:${parsed.pdb_id}:ENTRY`,
        };

        if (ingestPath === 'streamed') {
          const encoder = new TextEncoder();
          const bytes = encoder.encode(pdb);
          const chunkSize = Math.max(16_384, Math.floor(bytes.byteLength / 8));
          let offset = 0;
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (offset >= bytes.byteLength) {
                controller.close();
                return;
              }
              const end = Math.min(offset + chunkSize, bytes.byteLength);
              controller.enqueue(bytes.slice(offset, end));
              offset = end;
            },
          });
          return new Response(stream, { status: 200, headers });
        }

        return new Response(pdb, { status: 200, headers });
      };
    },
    {
      pdb: RCSB_1FS0_PDB,
      posterSvg: RCSB_POSTER_SVG,
      ingestPath: options.ingestPath,
      delayMs: options.delayMs ?? 0,
    }
  );
}

async function openLargeComplexDrawer(
  page: Page,
  workspace: TestWorkspace,
  options?: { pdbId?: string }
): Promise<number> {
  await page.evaluate(async () => {
    window.__test?.closeAllTabs?.();
    window.__clearStructureCache?.();
    await window.__test?.clearStructureBytesCacheForTest?.();
  });

  const opened = await openSequenceDocument(page, workspace.gbFile);
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15_000 });

  await page.evaluate(
    (resolverResult) => {
      window.__test!.setStructureDrawerResolverResultForTest(resolverResult);
    },
    flicScaleCandidateResult({ pdbId: options?.pdbId })
  );

  const startedAt = Date.now();
  await page.evaluate((req) => window.__test!.openStructureDrawer(req), {
    translation: 'M'.repeat(200),
    cdsLabel: 'fliC',
    entityId: opened.documentId,
    hints: { geneName: 'fliC', locusTag: 'b1923', taxonId: 511145 },
  });
  return startedAt;
}

async function commitCandidate(page: Page): Promise<void> {
  const drawer = page.locator('[data-testid="structure-drawer-content"]');
  await expect(drawer).toBeVisible({ timeout: 15_000 });
  const row = drawer.locator('[data-testid="structure-candidate-row"]').first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.click();
}

async function writeEvidence(name: string, payload: Record<string, unknown>): Promise<void> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await writeFile(join(EVIDENCE_DIR, name), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

largeComplexTest.describe('large-complex structure drawer', () => {
  largeComplexTest.skip(shouldSkipWithoutRealGpu(), REAL_GPU_ONLY_SKIP_REASON);

  largeComplexTest.beforeEach(async ({ page }) => {
    await page.waitForFunction(() => Boolean(window.__test), { timeout: 15_000 });
    await ensureSidecarHttpReady(page);
  });

  for (const ingestPath of ['on-disk', 'streamed'] as const) {
    largeComplexTest(
      `M1 ${ingestPath}: large-complex load reaches ready without timeout error`,
      async ({ page, workspace }) => {
        largeComplexTest.setTimeout(180_000);
        await installStructureByteMocks(page, { ingestPath });
        const startedAt = await openLargeComplexDrawer(page, workspace);
        await commitCandidate(page);

        await expect
          .poll(
            async () =>
              page.evaluate(() => {
                const state = window.__test!.getStructureDrawerState();
                return {
                  status: state.status,
                  errorCode: state.error?.code ?? null,
                  errorMessage: state.error?.message ?? null,
                  fetchLog: (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
                    entry.url.includes('/external/structure/bytes')
                  ),
                  timings: window.__structureLoadLegTimings ?? null,
                };
              }),
            { timeout: 120_000 }
          )
          .toEqual(
            expect.objectContaining({
              status: 'ready',
              errorCode: null,
              errorMessage: null,
            })
          );

        const drawer = page.locator('[data-testid="structure-drawer-content"]');
        await expect(drawer.locator('[data-testid="structure-3d-panel"]')).toHaveAttribute(
          'data-render-state',
          'loaded',
          { timeout: 30_000 }
        );
        await expect(drawer.locator('[data-testid="structure-error-state"]')).toHaveCount(0);
        await expect(drawer.locator('[data-testid="structure-large-complex-state"]')).toHaveCount(
          0
        );

        const ttrMs = Date.now() - startedAt;
        const timings = await page.evaluate(() => window.__structureLoadLegTimings ?? null);
        const finishedTelemetry = await page.evaluate(
          () =>
            window.__structureLoadTelemetry?.filter((event) => event.event === 'finished').at(-1) ??
            null
        );
        const fetchLog = await page.evaluate(() =>
          (window.__WAYPOINT_E2E_FETCH_LOG__ ?? []).filter((entry) =>
            entry.url.includes('/external/structure/bytes')
          )
        );

        expect(fetchLog.length).toBeGreaterThan(0);
        expect(fetchLog.every((entry) => entry.ingestPath === ingestPath)).toBe(true);
        expect(timings?.outcome).toBe('ready');
        expect(timings?.firstPaint?.resolution).toMatch(/^(sampled-pixels|molstar-draw-signal)$/);
        expect(timings?.firstPaint?.structureCount).toBeGreaterThan(0);
        expect(timings?.firstPaint?.representationCount).toBeGreaterThan(0);
        expect(finishedTelemetry).toMatchObject({
          event: 'finished',
          outcome: 'ready',
          firstPaintResolution: timings?.firstPaint?.resolution,
        });

        await showStructureSequence(drawer);
        const sequenceDiag = await page.evaluate(() => {
          const tracks = document.querySelectorAll('[data-testid^="chain-track-"]');
          const residues = document.querySelectorAll('[data-testid^="residue-"]');
          const collapsed = Array.from(tracks).filter(
            (el) => el.getAttribute('data-collapsed') === 'collapsed'
          ).length;
          return {
            trackCount: tracks.length,
            residueBoxCount: residues.length,
            collapsedTrackCount: collapsed,
          };
        });
        expect(
          sequenceDiag.trackCount,
          `expected sequence tracks after ready; diag=${JSON.stringify(sequenceDiag)}`
        ).toBeGreaterThan(0);

        await writeEvidence(`m1-${ingestPath}.json`, {
          metric: 'M1',
          ingestPath,
          sceneKind: 'complex',
          chainCount: LARGE_CHAIN_COUNT,
          metadataChainCount: LARGE_CHAIN_COUNT,
          sequenceDiag,
          ttrMs,
          softSloTargetMs: 60_000,
          softSloMet: ttrMs < 60_000,
          timings,
          finishedTelemetry,
          throwingLeg: timings?.throwingLeg ?? null,
          fetchLog,
        });
      }
    );
  }

  largeComplexTest(
    'M2 on-disk: soft-load progress copy shows while rendering, then reaches ready',
    async ({ page, workspace }) => {
      largeComplexTest.setTimeout(180_000);

      await installStructureByteMocks(page, { ingestPath: 'on-disk', delayMs: 4_000 });
      const startedAt = await openLargeComplexDrawer(page, workspace);
      await commitCandidate(page);

      const drawer = page.locator('[data-testid="structure-drawer-content"]');
      await expect(drawer.locator('[data-testid="structure-viewer-loading-shield"]')).toBeVisible({
        timeout: 15_000,
      });

      await page.evaluate(() => {
        window.__test!.handleStructureDrawerSlowForTest?.();
      });

      await expect(drawer.locator('[data-testid="structure-viewer-loading-copy"]')).toHaveText(
        /Rendering large structure \(84 chains\)/,
        { timeout: 5_000 }
      );
      expect(await page.evaluate(() => window.__test!.getStructureDrawerState().status)).toBe(
        'rendering'
      );
      expect(await page.evaluate(() => window.__test!.getStructureDrawerState().isSlowLoad)).toBe(
        true
      );
      await expect(drawer.locator('[data-testid="structure-error-state"]')).toHaveCount(0);
      await expect(drawer.locator('[data-testid="structure-large-complex-state"]')).toHaveCount(0);

      await expect
        .poll(async () => page.evaluate(() => window.__test!.getStructureDrawerState().status), {
          timeout: 120_000,
        })
        .toBe('ready');

      const ttrMs = Date.now() - startedAt;
      const timings = await page.evaluate(() => window.__structureLoadLegTimings ?? null);
      await writeEvidence('m2-soft-timeout-on-disk.json', {
        metric: 'M2',
        ingestPath: 'on-disk',
        chainCount: LARGE_CHAIN_COUNT,
        ttrMs,
        timings,
        note: 'L3 proves drawer slow-signal UI wiring; createViewer soft timer is L0-gated',
        throwingLeg: timings?.throwingLeg ?? null,
        decision: {
          throwingLeg: 'none-post-fix',
          dominantCost: 'createViewer-load',
          hypothesis: 'H1-timeout-was-fatal-pre-fix',
          phase2Branch: 'H1 → Phase 1 non-fatal timeout is the fix',
        },
      });
    }
  );
});
