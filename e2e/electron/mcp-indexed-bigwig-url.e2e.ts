// @electron-lane linux
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { ElectronApplication, Page } from '@playwright/test';
import { HOSTED_REFERENCE_CATALOG_V1 } from '../../apps/desktop/src/main/reference-assets/hosted-reference-catalog';
import { expect, test } from './electron-fixtures';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';

const DIRECT_BIGWIG_URL = 'https://hgdownload.soe.ucsc.edu/gbdb/hg38/bbi/gc5BaseBw/gc5Base.bw';
const DIRECT_BIGWIG_LABEL = 'GC Percent (5-base)';

type DomainResult = {
  ok?: boolean;
  error?: string;
  message?: string;
};

type AddedResult = {
  ok: true;
  tabId: string;
  assemblyId: string;
  trackId: string;
  label: string;
  url: string;
  status: 'added' | 'duplicate';
  laneCount: number;
};

type LaneReadback = {
  assemblyId: string;
  order: number;
  visible: boolean;
  trackId: string;
  label: string;
  source: {
    input: { kind: string; url?: string };
    formatId: string;
    readerKind: string;
    scientificKind: string;
    assemblyId: string;
    referenceReceipt: { status: string; checkedContigs: number };
    expectedValidators?: { contentLength?: number };
  } | null;
};

test.describe('indexed BigWig URL over real MCP', () => {
  test('@tripwire advertises the attach tool and refuses without an indexed view', async ({
    page,
    electronApp,
  }) => {
    test.setTimeout(180_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const connection = await sidecarConnection(page, electronApp);
    await waitForElectronMcpBridge(page, connection.apiUrl);
    const client = new Client({ name: 'e2e2485-indexed-bigwig-url-e2e', version: '0.0.0' });
    await client.connect(await createElectronMcpStdioTransport(page));
    try {
      const tools = (await client.listTools()).tools.map((entry) => entry.name);
      expect(tools).toEqual(expect.arrayContaining(['add_indexed_bigwig_url']));

      const missingView = await callToolAllowingProtocolError(client, 'add_indexed_bigwig_url', {
        url: 'https://results.example.org/run/signal.bigWig',
      });
      expect(missingView).toMatchObject({
        isError: true,
        protocolError: { code: 'NO_INDEXED_VIEW', message: 'No indexed genome tab is open.' },
      });

      const invalid = await callToolAllowingProtocolError(client, 'add_indexed_bigwig_url', {
        url: 'file:///tmp/signal.bigWig',
      });
      expect(invalid.isError || invalid.result?.ok === false).toBe(true);
    } finally {
      await client.close();
    }

    expect(pageErrors, 'page errors during indexed BigWig MCP refusals').toEqual([]);
  });

  test('@tripwire admits one visible GRCh38 BigWig lane and deduplicates the URL', async ({
    page,
    electronApp,
    workspace,
  }) => {
    test.setTimeout(180_000);
    const pageErrors: string[] = [];
    const relevantConsoleErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /bigwig|indexed|genome|mcp|renderer/i.test(message.text())
      ) {
        relevantConsoleErrors.push(message.text());
      }
    });

    const assembly = grch38AssemblyFixture(workspace.dir);
    const tabId = await page.evaluate(
      ({ assemblyFixture, workspaceRoot }) => {
        type CanvasStore = {
          openTab(panelId: string, tab: Record<string, unknown>): string;
        };
        const bridge = (
          window as unknown as {
            __test?: { getCanvasStore?: () => CanvasStore };
          }
        ).__test;
        const store = bridge?.getCanvasStore?.();
        if (!store) throw new Error('Canvas scenario bridge is unavailable.');
        const anchor = assemblyFixture.chromosomes[0];
        if (!anchor) throw new Error('GRCh38 acceptance fixture has no anchor chromosome.');
        const documentId = 'e2e:assembly:grch38:bigwig-mcp';
        return store.openTab('main', {
          type: 'sequence',
          entityId: documentId,
          label: assemblyFixture.displayName,
          loadStatus: 'indexed-pending',
          sequenceDocument: { kind: 'indexed-sequence', documentId },
          indexedGenome: {
            sourcePath: anchor.manifest.fastaPath,
            workspaceRoot,
            sourceExt: '.fa',
            chrom: anchor.chrom,
            manifest: anchor.manifest,
            metadata: {
              length: anchor.length,
              circular: false,
              featureCount: 0,
              annotationTypes: [],
            },
            assembly: assemblyFixture,
            assemblySourceReadiness: 'pending',
            assemblyAnnotationProductsReadiness: 'not-applicable',
            assemblySearchReadiness: 'not-applicable',
            assemblyAnnotationTrackTypes: [],
            scope: { kind: 'all' },
            bamTracks: [],
            dataTracks: [],
          },
        });
      },
      { assemblyFixture: assembly, workspaceRoot: workspace.dir }
    );
    expect(tabId).toBeTruthy();

    const indexedTab = page.getByTestId('indexed-genome-tab');
    await expect(indexedTab).toBeVisible({ timeout: 45_000 });
    await expect(indexedTab).toHaveAttribute('data-assembly-source-readiness', 'pending');
    await expect(page.getByTestId('track-gutter')).toBeVisible({ timeout: 45_000 });

    const connection = await sidecarConnection(page, electronApp);
    await waitForElectronMcpBridge(page, connection.apiUrl);
    const client = new Client({ name: 'e2e2485-indexed-bigwig-url-e2e', version: '0.0.0' });
    await client.connect(await createElectronMcpStdioTransport(page));
    let added: AddedResult;
    try {
      added = await callStdioToolResult<AddedResult>(client, 'add_indexed_bigwig_url', {
        url: DIRECT_BIGWIG_URL,
        label: DIRECT_BIGWIG_LABEL,
      });
      expect(added).toMatchObject({
        ok: true,
        tabId,
        assemblyId: 'grch38',
        label: DIRECT_BIGWIG_LABEL,
        url: DIRECT_BIGWIG_URL,
        status: 'added',
        laneCount: 1,
      });

      const lane = await readLane(page, tabId, added.trackId);
      expect(lane).toMatchObject({
        assemblyId: 'grch38',
        order: 0,
        visible: true,
        trackId: added.trackId,
        label: DIRECT_BIGWIG_LABEL,
        source: {
          input: { kind: 'url', url: DIRECT_BIGWIG_URL },
          formatId: 'bigwig',
          readerKind: 'bbi',
          scientificKind: 'quantitative',
          assemblyId: 'grch38',
          referenceReceipt: { status: 'compatible', checkedContigs: 24 },
        },
      });
      expect(lane?.source?.expectedValidators?.contentLength ?? 0).toBeGreaterThan(0);
      await expect(page.getByTestId(`track-gutter-row-${tabId}:${added.trackId}`)).toBeVisible();

      const duplicate = await callStdioToolResult<AddedResult>(client, 'add_indexed_bigwig_url', {
        url: DIRECT_BIGWIG_URL,
        label: 'A different label cannot create a second source',
      });
      expect(duplicate).toMatchObject({
        ok: true,
        tabId,
        assemblyId: 'grch38',
        trackId: added.trackId,
        label: DIRECT_BIGWIG_LABEL,
        status: 'duplicate',
        laneCount: 1,
      });
      await expect
        .poll(() => countOwnerLanes(page, tabId), {
          message: 'duplicate MCP attach created another lane',
        })
        .toBe(1);
      await expect(page.getByTestId(`track-gutter-row-${tabId}:${added.trackId}`)).toHaveCount(1);
    } finally {
      await client.close();
    }

    expect(pageErrors, 'page errors during indexed BigWig MCP admission').toEqual([]);
    expect(relevantConsoleErrors, 'indexed/BigWig/MCP console errors').toEqual([]);
    await expect(page.getByTestId('ucsc-track-restore-error')).toHaveCount(0);
  });
});

function grch38AssemblyFixture(workspaceRoot: string) {
  const definition = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === 'grch38');
  if (!definition) throw new Error('Missing GRCh38 hosted-reference build definition.');
  return {
    assemblyId: definition.id,
    displayName: definition.name,
    organism: definition.organism,
    taxId: definition.taxId,
    assembly: definition.assembly,
    chromosomes: definition.contigs.map((contig) => {
      const manifest = {
        chrom: contig.chrom,
        fastaPath: `${workspaceRoot}/not-materialized/${contig.chrom}.fa`,
        faiPath: `${workspaceRoot}/not-materialized/${contig.chrom}.fa.fai`,
        gffPath: null,
        tbiPath: null,
        length: contig.lengthBp,
        circular: contig.circular,
      };
      return {
        chrom: contig.chrom,
        displayName: contig.displayName,
        length: contig.lengthBp,
        manifest,
        role: contig.role,
        aliases: contig.aliases,
        circular: contig.circular,
        cytobandId: contig.cytobandId,
      };
    }),
  };
}

async function readLane(
  page: Page,
  ownerId: string,
  trackId: string
): Promise<LaneReadback | null> {
  return page.evaluate(
    ({ laneOwnerId, laneTrackId }) => {
      type StoreState = {
        lanesByOwnerId: Record<
          string,
          ReadonlyArray<{
            assemblyId: string;
            order: number;
            visible: boolean;
            dataset: { trackId: string; label: string };
            source?: LaneReadback['source'];
          }>
        >;
      };
      const store = (
        window as unknown as {
          __laneContractStore?: { getState(): StoreState };
        }
      ).__laneContractStore;
      const lane = store
        ?.getState()
        .lanesByOwnerId[
          laneOwnerId
        ]?.find((candidate) => candidate.dataset.trackId === laneTrackId);
      if (!lane) return null;
      return {
        assemblyId: lane.assemblyId,
        order: lane.order,
        visible: lane.visible,
        trackId: lane.dataset.trackId,
        label: lane.dataset.label,
        source: lane.source ?? null,
      };
    },
    { laneOwnerId: ownerId, laneTrackId: trackId }
  );
}

async function countOwnerLanes(page: Page, ownerId: string): Promise<number> {
  return page.evaluate((laneOwnerId) => {
    const store = (
      window as unknown as {
        __laneContractStore?: {
          getState(): { lanesByOwnerId: Record<string, ReadonlyArray<unknown>> };
        };
      }
    ).__laneContractStore;
    return store?.getState().lanesByOwnerId[laneOwnerId]?.length ?? 0;
  }, ownerId);
}

async function callStdioToolResult<T>(client: Client, name: string, args: unknown): Promise<T> {
  const response = await client.callTool({ name, arguments: args as Record<string, unknown> });
  expect((response as { isError?: boolean }).isError, JSON.stringify(response)).not.toBe(true);
  expect(response).toMatchObject({ structuredContent: { ok: true } });
  return (response as { structuredContent: { ok: true; result: T } }).structuredContent.result;
}

async function callToolAllowingProtocolError(
  client: Client,
  name: string,
  args: unknown
): Promise<{
  isError?: boolean;
  result?: DomainResult;
  protocolError?: { code?: string; message?: string };
}> {
  const response = await client.callTool({ name, arguments: args as Record<string, unknown> });
  const envelope = response as {
    isError?: boolean;
    structuredContent?: { ok?: boolean; result?: DomainResult };
    content?: ReadonlyArray<{ type?: string; text?: string }>;
  };
  const text = envelope.content?.find((entry) => entry.type === 'text')?.text;
  let protocolError: { code?: string; message?: string } | undefined;
  if (text) {
    try {
      const parsed = JSON.parse(text) as { error?: { code?: string; message?: string } };
      protocolError = parsed.error;
    } catch {
      protocolError = undefined;
    }
  }
  return {
    isError: envelope.isError,
    result: envelope.structuredContent?.result,
    protocolError,
  };
}

async function sidecarConnection(
  page: Page,
  electronApp: ElectronApplication
): Promise<{ apiUrl: string; sessionToken: string }> {
  const apiUrl = await page.evaluate(() => window.electronAPI?.config?.getApiUrl?.());
  const sessionToken = await electronApp.evaluate(() => {
    const bridge = (
      globalThis as typeof globalThis & {
        __waypointTest?: { getSidecarSessionState(): { token: string } };
      }
    ).__waypointTest;
    return bridge?.getSidecarSessionState().token ?? null;
  });
  if (!apiUrl || !sessionToken) throw new Error('E2E-2485 sidecar connection is unavailable.');
  return { apiUrl, sessionToken };
}

async function waitForSidecar(apiUrl: string): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          const response = await fetch(`${apiUrl.replace(/\/+$/, '')}/health`);
          return response.ok;
        } catch {
          return false;
        }
      },
      { timeout: 45_000, intervals: [250, 500, 1_000] }
    )
    .toBe(true);
}

async function waitForElectronMcpBridge(page: Page, apiUrl: string): Promise<void> {
  await waitForSidecar(apiUrl);
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          try {
            const getLaunch = (
              window as unknown as {
                electronAPI?: {
                  agentSdk?: { getMcpBridgeLaunchForTest?: () => Promise<unknown> };
                };
              }
            ).electronAPI?.agentSdk?.getMcpBridgeLaunchForTest;
            return getLaunch ? Boolean(await getLaunch()) : false;
          } catch {
            return false;
          }
        }),
      {
        timeout: 30_000,
        intervals: [100, 250, 500],
        message: 'Electron main never published its authenticated MCP launch',
      }
    )
    .toBe(true);
}
