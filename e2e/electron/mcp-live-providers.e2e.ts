// @electron-lane manual: calls live public databases; set DNAFORGE_E2E_LIVE_EXTERNAL=1
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  externalFetchOutputSchema,
  externalXrefOutputSchema,
} from '../../apps/desktop/src/features/ai/tools/external-output-schemas';
import {
  capturePaperUrlOutputSchema,
  createProtocolCandidateOutputSchema,
  getPaperReferenceGraphOutputSchema,
  getProtocolCandidatesOutputSchema,
  recordPaperReferenceTraceOutputSchema,
} from '../../apps/desktop/src/features/ai/tools/paper-output-schemas';
import { expect, test, fileTreeItemByName } from './electron-fixtures';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { listAllTools } from './helpers/mcp-tool-list';
import { jsonAttachment } from '../helpers/test-attachments';

const ACCESSION = 'P0CG47';

const XREF_LIST_LIMIT = 100;

const PAPER_URL = 'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC8262734/fullTextXML';
const PAPER_DOI = '10.1093/nar/gkab314';
const PACKAGE_PATH = 'Molstar source evidence';
const REQUIRED_TOOLS = [
  'external_fetch',
  'external_xref',
  'capture_paper_url',
  'record_paper_reference_trace',
  'get_paper_reference_graph',
  'create_protocol_candidate',
  'get_protocol_candidates',
] as const;

test.skip(
  process.env.DNAFORGE_E2E_LIVE_EXTERNAL !== '1',
  'Set DNAFORGE_E2E_LIVE_EXTERNAL=1 to exercise the actual public providers.'
);
test.use({ sidecarOwnership: 'electron' });

async function connect(page: Page): Promise<Client> {
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
      timeout: 60_000,
    })
    .toBe('ready');
  const client = new Client({ name: 'e2e3389-live-provider-acceptance', version: '1.0.0' });
  try {
    await client.connect(await createElectronMcpStdioTransport(page));

    const tools = (await listAllTools(client)).tools;
    for (const name of REQUIRED_TOOLS) {
      const tool = tools.find((candidate) => candidate.name === name);
      expect(tool, `${name} must be authorized in the app-owned launch`).toBeDefined();
      expect(tool?.outputSchema, `${name} must advertise its output contract`).toBeDefined();
    }
    return client;
  } catch (error) {
    await client.close();
    throw error;
  }
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const response = await client.callTool({ name, arguments: args }, undefined, { timeout: 90_000 });
  expect(response.isError, `${name}: ${JSON.stringify(response).slice(0, 2_000)}`).not.toBe(true);
  expect(response.structuredContent).toMatchObject({ ok: true, result: { ok: true } });
  return response.structuredContent!.result;
}

test('real public provider results retain exact identities through MCP and app restart', async ({
  page: initialPage,
  electronApp,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(4 * 60_000);
  let page = initialPage;
  let client: Client | undefined;
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const externalFailures: string[] = [];
  function observe(currentPage: Page): () => void {
    let active = true;
    currentPage.on('pageerror', (error) => {
      if (active) pageErrors.push(error.message);
    });
    currentPage.on('console', (message) => {
      if (active && message.type() === 'error') consoleErrors.push(message.text());
    });
    currentPage.on('response', (response) => {
      if (!active) return;
      const path = new URL(response.url()).pathname;
      if (path.startsWith('/external/') && response.status() >= 400) {
        externalFailures.push(`${response.status()} ${response.request().method()} ${path}`);
      }
    });
    currentPage.on('requestfailed', (request) => {
      if (!active) return;
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/external/')) {
        externalFailures.push(`${request.failure()?.errorText} ${request.method()} ${path}`);
      }
    });
    return () => {
      active = false;
    };
  }
  let stopObserving = observe(page);

  expect(
    await electronApp.evaluate(() => ({
      live: process.env.DNAFORGE_E2E_LIVE_EXTERNAL === '1',
      replay: Boolean(process.env.EXTERNAL_REPLAY_DIR),
    }))
  ).toEqual({ live: true, replay: false });

  try {
    client = await connect(page);
    const fetched = externalFetchOutputSchema.parse(
      await call(client, 'external_fetch', { provider: 'uniprot', external_id: ACCESSION })
    );
    expect(fetched).toMatchObject({
      status: 200,
      provider: 'uniprot',
      external_id: ACCESSION,
      cache_hit: false,
      license: 'CC-BY-4.0',
      metadata: { primary_accession: ACCESSION, organism: 'Homo sapiens' },
    });
    expect(fetched.metadata.name).toMatch(/ubiquitin/iu);
    expect(fetched.xref_count).toBeGreaterThan(0);
    const xrefs = externalXrefOutputSchema.parse(
      await call(client, 'external_xref', { provider: 'uniprot', external_id: ACCESSION })
    );
    expect(xrefs.resource_id).toBe(fetched.external_resource_id);
    expect(xrefs.total).toBe(Math.min(XREF_LIST_LIMIT, fetched.xref_count));
    expect(xrefs.xrefs).toHaveLength(xrefs.total);
    expect(xrefs.xrefs.every((xref) => xref.from_resource_id === xrefs.resource_id)).toBe(true);

    const captured = capturePaperUrlOutputSchema.parse(
      await call(client, 'capture_paper_url', {
        url: PAPER_URL,
        pdfOutputPath: 'Sources/molstar-viewer.pdf',
      })
    );
    expect(captured.kind).toBe('captured_text');
    if (captured.kind !== 'captured_text') throw new Error('The public JATS source was not text.');
    const { source, blocks } = captured;
    expect(source.originalUrl).toBe(PAPER_URL);
    expect(new URL(source.canonicalUrl).hostname).toBe('www.ebi.ac.uk');
    expect(source.mediaType).toMatch(/^(application\/(?:jats\+)?xml|text\/xml)$/u);
    expect(source.text).toContain('Mol* Viewer');
    expect(source.text).toContain(PAPER_DOI);
    const sourceSha256 = `sha256:${createHash('sha256').update(source.text, 'utf8').digest('hex')}`;
    expect(source.sha256).toBe(sourceSha256);
    expect(source.sourceId).toBe(`text:${sourceSha256.slice(7, 31)}`);
    expect(captured.responseSha256).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(captured.byteCount).toBeGreaterThan(Buffer.byteLength(source.text, 'utf8'));
    expect(blocks.length).toBeGreaterThan(0);
    for (const [index, block] of blocks.entries()) {
      expect(block.blockId).toBe(`text-b${index + 1}`);
      expect(source.text.slice(block.start, block.end)).toBe(block.text);
    }
    const identityBlock = blocks.find((block) => block.text.includes(PAPER_DOI));
    expect(identityBlock, 'The captured paper must expose exact DOI evidence').toBeDefined();
    if (!identityBlock) throw new Error('The paper DOI has no stable evidence block.');
    const visualBlock = blocks.find((block) => /web-native\s+Mol\*\s+Viewer/iu.test(block.text));
    expect(visualBlock, 'The source must expose its molecular-visualization passage').toBeDefined();
    if (!visualBlock) throw new Error('The paper abstract has no stable visualization block.');

    const recorded = recordPaperReferenceTraceOutputSchema.parse(
      await call(client, 'record_paper_reference_trace', {
        source,
        traces: [
          {
            relationship: 'identifies_as',
            target: { scheme: 'doi', value: PAPER_DOI },
            evidenceBlockIds: [identityBlock.blockId],
          },
        ],
      })
    );
    expect(recorded).toMatchObject({
      edge_count: 1,
      source_sha256: source.sha256.slice(7),
      replayed: false,
    });
    const graph = getPaperReferenceGraphOutputSchema.parse(
      await call(client, 'get_paper_reference_graph', { sourceSha256: source.sha256 })
    );
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]).toMatchObject({
      relationship: 'identifies_as',
      target_node_id: `publication:doi:${PAPER_DOI}`,
      trace: {
        block_ids: [identityBlock.blockId],
        quote: identityBlock.text,
        locator: { kind: 'text_span', start: identityBlock.start, end: identityBlock.end },
      },
    });

    const created = createProtocolCandidateOutputSchema.parse(
      await call(client, 'create_protocol_candidate', {
        outputPath: PACKAGE_PATH,
        title: 'Mol* Viewer source evidence',
        overview: 'Exact public visualization-source passage retained for evidence review.',
        candidateOrdinal: 1,
        candidateStatus: 'proposed',
        source,
        steps: [
          {
            title: 'Source visualization passage',
            instructions: visualBlock.text,
            sourceStatus: 'source',
            evidenceBlockIds: [visualBlock.blockId],
          },
        ],
      })
    );
    expect(created).toMatchObject({ sourceSha256, candidateStatus: 'proposed', stepCount: 1 });
    const path = join(workspace.dir, created.protocolPath);
    const bytes = readFileSync(path, 'utf8');
    const persisted = JSON.parse(bytes);
    expect(persisted.paperProtocol.sources).toEqual([source]);
    expect(persisted.paperProtocol.evidence).toEqual([
      expect.objectContaining({
        sourceId: source.sourceId,
        sourceSha256,
        quote: visualBlock.text,
        locator: { kind: 'text_span', start: visualBlock.start, end: visualBlock.end },
      }),
    ]);
    const candidates = getProtocolCandidatesOutputSchema.parse(
      await call(client, 'get_protocol_candidates', { sourceSha256 })
    );
    expect(candidates.candidates).toEqual([
      expect.objectContaining({
        candidateId: created.candidateId,
        protocolPath: created.protocolPath,
        sourceHashes: [sourceSha256],
        sourceKinds: ['captured_text'],
        status: 'proposed',
      }),
    ]);

    expect(externalFailures).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);

    stopObserving();
    await client.close();
    client = undefined;
    page = await relaunchElectron();
    stopObserving = observe(page);
    client = await connect(page);
    const retainedXrefs = externalXrefOutputSchema.parse(
      await call(client, 'external_xref', { provider: 'uniprot', external_id: ACCESSION })
    );
    expect(retainedXrefs).toEqual(xrefs);
    const retainedGraph = getPaperReferenceGraphOutputSchema.parse(
      await call(client, 'get_paper_reference_graph', { sourceSha256 })
    );
    expect(retainedGraph).toEqual(graph);
    const retainedCandidates = getProtocolCandidatesOutputSchema.parse(
      await call(client, 'get_protocol_candidates', { sourceSha256 })
    );
    expect(retainedCandidates).toEqual(candidates);
    expect(readFileSync(path, 'utf8')).toBe(bytes);
    await fileTreeItemByName(page, PACKAGE_PATH).dblclick();
    await expect(page.getByLabel('Document title')).toHaveValue('Mol* Viewer source evidence');
    await expect(page.getByLabel('Step 1 content')).toContainText(visualBlock.text);
    await expect(page.getByTestId('toast-error')).toHaveCount(0);
    expect(externalFailures).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    await test.info().attach(
      'live-provider-identities',
      jsonAttachment({
        accession: ACCESSION,
        resourceId: fetched.external_resource_id,
        discoveredXrefCount: fetched.xref_count,
        returnedXrefCount: xrefs.total,
        xrefListLimit: XREF_LIST_LIMIT,
        paperUrl: PAPER_URL,
        sourceSha256,
        responseSha256: captured.responseSha256,
        candidateId: created.candidateId,
        graphSource: graph.source_uri,
      })
    );
  } finally {
    stopObserving();
    await client?.close();
  }
});
