// @electron-lane linux
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import type {
  GenomeFeatureDetails,
  GenomeOpenSource,
  GenomeSessionShell,
  IndexedGenomeManifest,
} from '../../apps/desktop/src/shared/indexed-genome';
import { reverseComplement } from '@waypoint/sequence-utils';
import { expect, test as electronTest } from './electron-fixtures';
import { createTestWorkspace, fixturePath, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';

const CHROM = 'chrIV';
const CHROM_LENGTH = 1_531_933;
const TARGET = { chrom: CHROM, start0: 100_000, end0: 105_000 } as const;
const COPY_TARGET = { chrom: CHROM, start0: 102_494, end0: 102_506 } as const;
const CDS_VIEW = { chrom: CHROM, start0: 102_400, end0: 102_600 } as const;

type CurrentView = {
  ok: true;
  tabId: string;
  sourcePath: string;
  chrom: string;
  scopeKind: 'all' | 'chromosome' | 'locus';
  start0?: number;
  end0?: number;
};

type ReferenceIntervalSequence = {
  ok: true;
  operation: 'read' | 'reverse_complement';
  interval: { chrom: string; start0: number; end0: number; length: number };
  sequence: string;
};

type ReferenceIntervalSplicedTranslation = {
  ok: true;
  operation: 'translate_spliced';
  spliced: {
    protein: string;
    featureId?: string;
    segments: Array<{ start0: number; end0: number; strand: '+' | '-' }>;
  };
};

interface FixtureGenomeApi {
  open(source: GenomeOpenSource): Promise<GenomeSessionShell>;
  getSession(sessionId: string): Promise<GenomeSessionShell>;
  closeSession(sessionId: string): Promise<unknown>;
  getFeatureDetailsByManifest(
    manifest: IndexedGenomeManifest,
    request: {
      chrom: string;
      start: number;
      end: number;
      featureId: string;
      maxWindowBp: number;
    }
  ): Promise<GenomeFeatureDetails>;
  getSequence(
    manifest: IndexedGenomeManifest,
    chrom: string,
    start: number,
    end: number
  ): Promise<string>;
}

const test = electronTest.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'indexed-current-view' });
    const indexedFixture = fixturePath('yeastChrIVIndexedDir');
    for (const fileName of ['chrIV.fa', 'chrIV.fa.fai', 'chrIV.gff3.gz', 'chrIV.gff3.gz.tbi']) {
      copyFileSync(join(indexedFixture, fileName), join(workspace.dir, fileName));
    }
    workspace.git('add chrIV.fa chrIV.fa.fai chrIV.gff3.gz chrIV.gff3.gz.tbi');
    workspace.git('commit -m "Add indexed chrIV fixture"');
    await use(workspace);
    workspace.cleanup();
  },
});

test.describe('indexed current view over real MCP', () => {
  test('@tripwire moves the mounted camera and reads the live interval back', async ({
    page,
    electronApp,
    workspace,
  }) => {
    test.setTimeout(180_000);
    const pageErrors: string[] = [];
    const relevantConsoleErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && /indexed|genome|mcp|renderer/i.test(message.text())) {
        relevantConsoleErrors.push(message.text());
      }
    });

    const fixtureRoot = workspace.dir;
    await page.evaluate(() => {
      (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
    });
    expect(workspace.git('ls-files --error-unmatch chrIV.fa')).toBe('chrIV.fa');
    expect(
      existsSync(join(fixtureRoot, 'chrIV.fa')),
      'indexed FASTA was removed during app startup'
    ).toBe(true);
    const preparedManifest = await prepareIndexedFixture(page, fixtureRoot);
    const manifest = {
      ...preparedManifest,
      gffPath: join(fixtureRoot, 'chrIV.gff3.gz'),
      tbiPath: join(fixtureRoot, 'chrIV.gff3.gz.tbi'),
      length: CHROM_LENGTH,
      circular: false,
    };
    const tabId = await page.evaluate(
      ({ fixtureRoot, manifest, chromLength }) => {
        type CanvasStore = {
          openTab(
            panelId: string,
            tab: {
              type: 'sequence';
              entityId: string;
              label: string;
              loadStatus: 'indexed-pending';
              indexedGenome: {
                sourcePath: string;
                workspaceRoot: string;
                sourceExt: string;
                chrom: string;
                manifest: typeof manifest;
                metadata: { length: number; circular: false };
                scope: { kind: 'chromosome'; chrom: string };
              };
            }
          ): string;
        };
        const bridge = (
          window as unknown as {
            __test?: { getCanvasStore?: () => CanvasStore };
          }
        ).__test;
        const store = bridge?.getCanvasStore?.();
        if (!store) throw new Error('Canvas scenario bridge is unavailable.');
        const documentId = 'e2e:indexed-sequence:chrIV:current-view';
        return store.openTab('main', {
          type: 'sequence',
          entityId: documentId,
          label: 'S. cerevisiae chrIV',
          loadStatus: 'indexed-pending',
          sequenceDocument: { kind: 'indexed-sequence', documentId },
          indexedGenome: {
            sourcePath: manifest.fastaPath,
            workspaceRoot: fixtureRoot,
            sourceExt: manifest.gziPath ? 'fa.gz' : 'fa',
            chrom: manifest.chrom,
            manifest,
            metadata: { length: chromLength, circular: false },
            scope: { kind: 'chromosome', chrom: manifest.chrom },
          },
        });
      },
      { fixtureRoot, manifest, chromLength: CHROM_LENGTH }
    );
    expect(tabId).toBeTruthy();

    const indexedTab = page.getByTestId('indexed-genome-tab');
    await expect(indexedTab).toBeVisible({ timeout: 45_000 });
    await expect(indexedTab).toHaveAttribute('data-coordinate-ready', 'true', {
      timeout: 60_000,
    });
    await expect(page.getByTestId('indexed-genome-loading')).toHaveCount(0, {
      timeout: 60_000,
    });
    await expect(page.getByTestId('indexed-genome-webgl-map').locator('canvas')).toBeVisible({
      timeout: 60_000,
    });
    await assertCanvasHasContentEventually(page, 'indexed-genome-webgl-map', {
      minNonBackground: 50,
    });

    const connection = await sidecarConnection(page, electronApp);
    await waitForSidecar(connection.apiUrl);
    const client = new Client({ name: 'e2e2425-indexed-current-view-e2e', version: '0.0.0' });
    await client.connect(await waitForElectronMcpStdioTransport(page));
    try {
      const tools = (await client.listTools()).tools.map((entry) => entry.name);
      expect(tools).toEqual(
        expect.arrayContaining([
          'inspect_indexed_current_view',
          'set_indexed_current_view',
          'inspect_reference_interval',
        ])
      );

      const setResult = await callStdioTool<CurrentView>(
        client,
        'set_indexed_current_view',
        TARGET
      );
      expect(setResult).toMatchObject({
        ok: true,
        tabId,
        chrom: CHROM,
        scopeKind: 'locus',
        start0: TARGET.start0,
        end0: TARGET.end0,
      });

      await expect
        .poll(() => readVisibleRange(page), {
          timeout: 15_000,
          intervals: [50, 100, 250],
          message: 'mounted indexed viewer never displayed the requested interval',
        })
        .toEqual({ start0: TARGET.start0, end0: TARGET.end0 });

      await expect
        .poll(() => readRendererCamera(page), {
          timeout: 15_000,
          intervals: [50, 100, 250],
          message: 'real indexed WebGL camera never accepted the MCP interval',
        })
        .toEqual({ start0: TARGET.start0, end0: TARGET.end0 });

      const repeatedSet = await callStdioTool<CurrentView>(
        client,
        'set_indexed_current_view',
        TARGET
      );
      expect(repeatedSet).toMatchObject({
        ok: true,
        tabId,
        chrom: CHROM,
        start0: TARGET.start0,
        end0: TARGET.end0,
      });

      const inspected = await callStdioTool<CurrentView>(
        client,
        'inspect_indexed_current_view',
        {}
      );
      expect(inspected).toMatchObject({
        ok: true,
        tabId,
        chrom: CHROM,
        scopeKind: 'locus',
        start0: TARGET.start0,
        end0: TARGET.end0,
      });
      await assertCanvasHasContentEventually(page, 'indexed-genome-webgl-map', {
        minNonBackground: 50,
      });

      const expectedForward = await callStdioTool<ReferenceIntervalSequence>(
        client,
        'inspect_reference_interval',
        {
          sourcePath: manifest.fastaPath,
          chrom: COPY_TARGET.chrom,
          start0: COPY_TARGET.start0,
          end0: COPY_TARGET.end0,
          strand: '+',
          operation: 'read',
        }
      );
      const expectedReverseComplement = await callStdioTool<ReferenceIntervalSequence>(
        client,
        'inspect_reference_interval',
        {
          sourcePath: manifest.fastaPath,
          chrom: COPY_TARGET.chrom,
          start0: COPY_TARGET.start0,
          end0: COPY_TARGET.end0,
          strand: '+',
          operation: 'reverse_complement',
        }
      );
      expect(expectedForward).toMatchObject({
        ok: true,
        operation: 'read',
        interval: { ...COPY_TARGET, length: COPY_TARGET.end0 - COPY_TARGET.start0 },
      });
      expect(expectedReverseComplement).toMatchObject({
        ok: true,
        operation: 'reverse_complement',
        interval: { ...COPY_TARGET, length: COPY_TARGET.end0 - COPY_TARGET.start0 },
      });
      expect(expectedForward.sequence).toHaveLength(COPY_TARGET.end0 - COPY_TARGET.start0);
      expect(expectedReverseComplement.sequence).toHaveLength(
        COPY_TARGET.end0 - COPY_TARGET.start0
      );
      expect(expectedReverseComplement.sequence).not.toBe(expectedForward.sequence);

      await captureClipboardWrites(page);
      await seedIndexedSelectionAndOpenMenu(page, COPY_TARGET.start0, COPY_TARGET.end0);
      const contextMenu = page.getByTestId('sequence-context-menu');
      await expect(contextMenu).toBeVisible();
      await expect(
        contextMenu.getByRole('menuitem', { name: 'Copy Sequence', exact: true })
      ).toBeVisible();
      await expect(
        contextMenu.getByRole('menuitem', {
          name: 'Copy Sequence (Reverse Complement)',
          exact: true,
        })
      ).toBeVisible();
      await expect(contextMenu.getByRole('menuitem', { name: 'Copy Translation' })).toBeVisible();
      await expect(contextMenu.getByRole('menuitem', { name: 'Add Annotation' })).toBeVisible();
      await expect(contextMenu.getByTestId('sequence-context-menu-shortcut')).toHaveCount(1);

      await contextMenu.getByRole('menuitem', { name: 'Copy Sequence', exact: true }).click();
      await expect
        .poll(() => latestClipboardWrite(page), {
          timeout: 10_000,
          message: 'indexed forward copy never wrote the selected FASTA bases',
        })
        .toBe(expectedForward.sequence);
      await expect(page.getByText('Copied 12 bp · forward strand')).toBeVisible();

      await seedIndexedSelectionAndOpenMenu(page, COPY_TARGET.start0, COPY_TARGET.end0);
      await contextMenu
        .getByRole('menuitem', {
          name: 'Copy Sequence (Reverse Complement)',
          exact: true,
        })
        .click();
      await expect
        .poll(() => latestClipboardWrite(page), {
          timeout: 10_000,
          message: 'indexed reverse-complement copy never wrote the transformed FASTA bases',
        })
        .toBe(expectedReverseComplement.sequence);
      await expect(page.getByText('Copied 12 bp · reverse complement')).toBeVisible();

      await clearClipboardWrites(page);
      await seedIndexedSelectionAndOpenMenu(page, COPY_TARGET.start0, COPY_TARGET.end0);
      await page.keyboard.press('Escape');
      await expect(contextMenu).toHaveCount(0);
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+C' : 'Control+C');
      await expect
        .poll(() => latestClipboardWrite(page), {
          timeout: 10_000,
          message: 'indexed keyboard copy never reached the real selection action',
        })
        .toBe(expectedForward.sequence);

      await seedIndexedSelectionAndOpenMenu(page, COPY_TARGET.start0, COPY_TARGET.end0);
      await contextMenu.getByRole('menuitem', { name: 'Copy Translation' }).click();
      const translationDialog = page.getByTestId('copy-translation-dialog');
      await expect(translationDialog).toBeVisible();
      await expect(translationDialog.getByTestId('translation-strand-forward')).toBeVisible();
      await expect(translationDialog.getByTestId('translation-strand-reverse')).toBeVisible();
      await translationDialog.getByTestId('copy-translation-dialog-close').click();

      await seedIndexedSelectionAndOpenMenu(page, COPY_TARGET.start0, COPY_TARGET.end0);
      await contextMenu.getByRole('menuitem', { name: 'Add Annotation' }).click();
      const annotationDialog = page.getByTestId('indexed-annotation-dialog');
      await expect(annotationDialog).toBeVisible();
      await annotationDialog.getByTestId('add-name-input').fill('E2E indexed note');
      await annotationDialog.getByTestId('add-save-button').click();
      await expect(annotationDialog).toHaveCount(0);
      await expect
        .poll(() => readIndexedUserAnnotations(page, tabId))
        .toEqual([
          expect.objectContaining({
            chrom: CHROM,
            annotation: expect.objectContaining({
              name: 'E2E indexed note',
              start: COPY_TARGET.start0 + 1,
              end: COPY_TARGET.end0,
            }),
          }),
        ]);

      await seedIndexedSelectionAndOpenMenu(page, COPY_TARGET.start0, COPY_TARGET.end0);
      await contextMenu.getByRole('menuitem', { name: 'Edit Annotation' }).click();
      await annotationDialog.getByTestId('edit-name-input').fill('E2E reviewed locus');
      await annotationDialog.getByTestId('edit-save-button').click();
      await expect
        .poll(() => readIndexedUserAnnotations(page, tabId))
        .toEqual([
          expect.objectContaining({
            annotation: expect.objectContaining({ name: 'E2E reviewed locus' }),
          }),
        ]);

      await seedIndexedSelectionAndOpenMenu(page, COPY_TARGET.start0, COPY_TARGET.end0);
      await contextMenu.getByRole('menuitem', { name: 'Delete Annotation' }).click();
      await expect.poll(() => readIndexedUserAnnotations(page, tabId)).toEqual([]);

      await callStdioTool<CurrentView>(client, 'set_indexed_current_view', CDS_VIEW);
      await expect
        .poll(() => readRendererCamera(page), {
          timeout: 15_000,
          intervals: [50, 100, 250],
          message: 'indexed renderer never entered the transcript-level CDS view',
        })
        .toEqual({ start0: CDS_VIEW.start0, end0: CDS_VIEW.end0 });
      await expect
        .poll(() => findIndexedCdsHitPoint(page, COPY_TARGET.start0), {
          timeout: 15_000,
          intervals: [100, 250, 500],
          message: 'the committed indexed transcript never exposed a CDS-capable hit target',
        })
        .not.toBeNull();
      const resolvedCdsHit = await findIndexedCdsHitPoint(page, COPY_TARGET.start0);
      if (!resolvedCdsHit) throw new Error('Indexed CDS hit target disappeared after polling.');
      expect(['CDS', 'mRNA', 'transcript']).toContain(resolvedCdsHit.type);
      expect(resolvedCdsHit.transcriptId).toBeTruthy();

      const expectedCds = await callStdioTool<ReferenceIntervalSplicedTranslation>(
        client,
        'inspect_reference_interval',
        {
          sourcePath: manifest.fastaPath,
          chrom: CHROM,
          start0: resolvedCdsHit.start,
          end0: resolvedCdsHit.end,
          strand: resolvedCdsHit.direction === 'reverse' ? '-' : '+',
          operation: 'translate_spliced',
          featureId: resolvedCdsHit.transcriptId,
          gffPath: manifest.gffPath,
          tbiPath: manifest.tbiPath,
        }
      );
      expect(expectedCds.spliced.protein.length).toBeGreaterThan(0);
      expect(expectedCds.spliced.segments.length).toBeGreaterThan(0);

      await clearClipboardWrites(page);
      await page.mouse.click(resolvedCdsHit.x, resolvedCdsHit.y, { button: 'right' });
      await expect(
        contextMenu.getByRole('menuitem', { name: /Copy CDS Translation/ })
      ).toBeVisible();
      await contextMenu.getByRole('menuitem', { name: /Copy CDS Translation/ }).click();
      await expect
        .poll(() => latestClipboardWrite(page), {
          timeout: 10_000,
          message: 'indexed CDS translation never reached the clipboard',
        })
        .toBe(expectedCds.spliced.protein);

      await page.mouse.click(resolvedCdsHit.x, resolvedCdsHit.y, { button: 'right' });
      await contextMenu.getByRole('menuitem', { name: /Create amino acid sequence/ }).click();
      const proteinDialog = page.getByTestId('create-amino-acid-sequence-dialog');
      await expect(proteinDialog).toBeVisible();
      await expect(proteinDialog).toContainText(expectedCds.spliced.protein);
      await proteinDialog.getByRole('button', { name: 'Cancel' }).click();

      const transcriptHit = await findIndexedTranscriptHitPoint(page, COPY_TARGET.start0);
      if (!transcriptHit) {
        throw new Error('The indexed annotation track exposed no transcript hit target.');
      }
      const expectedTranscriptDna = await readExpectedSplicedTranscript(
        page,
        manifest,
        transcriptHit
      );
      expect(expectedTranscriptDna.length).toBeGreaterThan(0);

      await clearClipboardWrites(page);
      await page.mouse.click(transcriptHit.x, transcriptHit.y, { button: 'right' });
      await expect(
        contextMenu.getByRole('menuitem', { name: /Copy transcript DNA/ })
      ).toBeVisible();
      await expect(
        contextMenu.getByRole('menuitem', { name: /Copy transcript RNA/ })
      ).toBeVisible();
      await expect(contextMenu.getByRole('menuitem', { name: /Choose isoform/ })).toBeVisible();
      await contextMenu.getByRole('menuitem', { name: /Copy transcript DNA/ }).click();
      await expect
        .poll(() => latestClipboardWrite(page), {
          timeout: 10_000,
          message: 'indexed transcript DNA never reached the clipboard',
        })
        .toBe(expectedTranscriptDna);

      await page.mouse.click(transcriptHit.x, transcriptHit.y, { button: 'right' });
      await contextMenu.getByRole('menuitem', { name: /Copy transcript RNA/ }).click();
      await expect
        .poll(() => latestClipboardWrite(page), {
          timeout: 10_000,
          message: 'indexed transcript RNA never reached the clipboard',
        })
        .toBe(expectedTranscriptDna.replace(/T/g, 'U'));

      await page.mouse.click(transcriptHit.x, transcriptHit.y, { button: 'right' });
      await contextMenu.getByRole('menuitem', { name: /Choose isoform/ }).click();
      const isoformDialog = page.getByTestId('indexed-isoform-dialog');
      await expect(isoformDialog).toBeVisible();
      await expect(isoformDialog.getByRole('radio').first()).toBeVisible();
      await isoformDialog.getByRole('button', { name: 'Close' }).click();
    } finally {
      await client.close();
    }

    expect(pageErrors, 'page errors during indexed MCP navigation').toEqual([]);
    expect(relevantConsoleErrors, 'indexed/MCP console errors').toEqual([]);
  });
});

async function prepareIndexedFixture(
  page: Page,
  fixtureRoot: string
): Promise<IndexedGenomeManifest> {
  const fastaPath = join(fixtureRoot, 'chrIV.fa');
  const faiPath = join(fixtureRoot, 'chrIV.fa.fai');
  const shell = await page.evaluate(
    (source: GenomeOpenSource) =>
      (window as unknown as { electronAPI: { genome: FixtureGenomeApi } }).electronAPI.genome.open(
        source
      ),
    {
      sourcePath: fastaPath,
      workspaceRoot: fixtureRoot,
      sourceExt: 'fa',
      chrom: CHROM,
      manifest: { chrom: CHROM, fastaPath, faiPath, length: CHROM_LENGTH },
      intent: { kind: 'reference-single' },
    }
  );
  try {
    const readSession = () =>
      page.evaluate(
        (sessionId) =>
          (
            window as unknown as { electronAPI: { genome: FixtureGenomeApi } }
          ).electronAPI.genome.getSession(sessionId),
        shell.sessionId
      );
    let prepared = await readSession();
    await expect
      .poll(
        async () => {
          prepared = await readSession();
          return prepared.openReady || prepared.tracks.some((track) => track.state === 'error');
        },
        { timeout: 120_000 }
      )
      .toBe(true);
    if (!prepared.openReady) {
      const preparationError = prepared.tracks.find((track) => track.state === 'error')?.message;
      throw new Error(
        `Indexed fixture preparation failed: ${preparationError ?? 'unknown main-process error'}`
      );
    }
    const manifest = prepared.manifest;
    if (!manifest) throw new Error('Indexed fixture preparation returned no manifest.');
    expect(existsSync(manifest.fastaPath)).toBe(true);
    expect(existsSync(manifest.faiPath)).toBe(true);
    if (manifest.gziPath) expect(existsSync(manifest.gziPath)).toBe(true);
    return manifest;
  } finally {
    await page.evaluate(
      (sessionId) =>
        (
          window as unknown as { electronAPI: { genome: FixtureGenomeApi } }
        ).electronAPI.genome.closeSession(sessionId),
      shell.sessionId
    );
  }
}

async function callStdioTool<T>(client: Client, name: string, args: unknown): Promise<T> {
  const response = await client.callTool({ name, arguments: args as Record<string, unknown> });
  expect((response as { isError?: boolean }).isError, JSON.stringify(response)).not.toBe(true);
  expect(response).toMatchObject({ structuredContent: { ok: true } });
  return (response as { structuredContent: { ok: true; result: T } }).structuredContent.result;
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
  if (!apiUrl || !sessionToken) throw new Error('E2E-2425 sidecar connection is unavailable.');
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

async function waitForElectronMcpStdioTransport(
  page: Page
): Promise<Awaited<ReturnType<typeof createElectronMcpStdioTransport>>> {
  let transport: Awaited<ReturnType<typeof createElectronMcpStdioTransport>> | null = null;
  let lastError: unknown;
  await expect
    .poll(
      async () => {
        try {
          transport = await createElectronMcpStdioTransport(page);
          return true;
        } catch (error) {
          lastError = error;
          return false;
        }
      },
      {
        timeout: 45_000,
        intervals: [100, 250, 500],
        message: 'Electron never published its CLI MCP bridge after sidecar health became ready',
      }
    )
    .toBe(true);
  if (!transport) {
    throw lastError instanceof Error ? lastError : new Error('Electron MCP transport unavailable.');
  }
  return transport;
}

async function readVisibleRange(page: Page): Promise<{ start0: number; end0: number } | null> {
  const text = (await page.getByTestId('indexed-genome-live-range').textContent()) ?? '';
  const coordinates = text.match(/\d[\d,]*/g) ?? [];
  if (coordinates.length !== 2) return null;
  const [start1, end0] = coordinates.map((coordinate) => Number(coordinate.replaceAll(',', '')));
  return Number.isSafeInteger(start1) && Number.isSafeInteger(end0)
    ? { start0: start1 - 1, end0 }
    : null;
}

async function readRendererCamera(page: Page): Promise<{ start0: number; end0: number } | null> {
  return page.evaluate(() => {
    const runtime = window as unknown as {
      __webglRendererByProduct?: Record<
        string,
        {
          getRendererDebugSnapshot?: () => {
            camera?: { viewStartBp?: number; viewEndBp?: number };
          };
        }
      >;
      __webglRenderer?: {
        getRendererDebugSnapshot?: () => {
          camera?: { viewStartBp?: number; viewEndBp?: number };
        };
      };
    };
    const renderer = runtime.__webglRendererByProduct?.indexed ?? runtime.__webglRenderer;
    const camera = renderer?.getRendererDebugSnapshot?.()?.camera;
    const start0 = camera?.viewStartBp;
    const end0 = camera?.viewEndBp;
    return Number.isSafeInteger(start0) && Number.isSafeInteger(end0) ? { start0, end0 } : null;
  });
}

async function captureClipboardWrites(page: Page): Promise<void> {
  await page.evaluate(() => {
    const clipboard = navigator.clipboard;
    const originalWriteText = clipboard?.writeText?.bind(clipboard);
    const runtime = window as unknown as { __testClipboardWrites?: string[] };
    runtime.__testClipboardWrites = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        ...clipboard,
        writeText: async (text: string) => {
          runtime.__testClipboardWrites?.push(text);
          if (originalWriteText) await originalWriteText(text).catch(() => undefined);
        },
      },
    });
  });
}

async function clearClipboardWrites(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __testClipboardWrites?: string[] }).__testClipboardWrites = [];
  });
}

async function latestClipboardWrite(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const writes = (window as unknown as { __testClipboardWrites?: string[] })
      .__testClipboardWrites;
    return writes?.[writes.length - 1] ?? null;
  });
}

async function readIndexedUserAnnotations(page: Page, tabId: string): Promise<unknown[]> {
  return page.evaluate((expectedTabId) => {
    type AnnotationTab = { id: string; indexedGenome?: { userAnnotations?: unknown[] } };
    const bridge = (
      window as unknown as {
        __test?: {
          getCanvasStore?: () => { panels: Record<string, { tabs: AnnotationTab[] }> };
        };
      }
    ).__test;
    const tabs = Object.values(bridge?.getCanvasStore?.().panels ?? {}).flatMap(
      (panel) => panel.tabs
    );
    return tabs.find((tab) => tab.id === expectedTabId)?.indexedGenome?.userAnnotations ?? [];
  }, tabId);
}

async function seedIndexedSelectionAndOpenMenu(
  page: Page,
  start0: number,
  end0: number
): Promise<void> {
  const clickPoint = await page.evaluate(
    ({ start0, end0 }) => {
      type IndexedRenderer = {
        screenToBp(x: number, y: number, state: IndexedRenderState): number;
      };
      type IndexedRenderState = {
        width: number;
        height: number;
        highlightRange: [number, number] | null;
        cursorPosition: number | null;
      };
      const runtime = window as unknown as {
        __webglRendererByProduct?: { indexed?: IndexedRenderer };
        __webglState?: IndexedRenderState;
      };
      const renderer = runtime.__webglRendererByProduct?.indexed;
      const state = runtime.__webglState;
      const canvas = document.querySelector<HTMLCanvasElement>(
        '[data-testid="indexed-genome-webgl-map"] canvas'
      );
      if (!renderer || !state || !canvas) {
        throw new Error('Indexed WebGL test hooks are unavailable.');
      }

      state.highlightRange = [start0, end0 - 1];
      state.cursorPosition = null;
      const localX = nearestCanvasXForBp(renderer, state, Math.floor((start0 + end0 - 1) / 2));
      const mappedBp = renderer.screenToBp(localX, state.height / 2, state);
      if (mappedBp < start0 || mappedBp >= end0) {
        throw new Error(
          `Could not map the selected indexed interval to the canvas: ${mappedBp} outside ${start0}-${end0}.`
        );
      }
      const rect = canvas.getBoundingClientRect();
      return {
        x: rect.left + (localX / state.width) * rect.width,
        y: rect.top + 0.5 * rect.height,
      };

      function nearestCanvasXForBp(
        currentRenderer: IndexedRenderer,
        currentState: IndexedRenderState,
        targetBp: number
      ): number {
        let bestX = 0;
        let bestDistance = Math.abs(
          currentRenderer.screenToBp(bestX, currentState.height / 2, currentState) - targetBp
        );
        for (let candidate = 1; candidate <= currentState.width; candidate += 1) {
          const distance = Math.abs(
            currentRenderer.screenToBp(candidate, currentState.height / 2, currentState) - targetBp
          );
          if (distance < bestDistance) {
            bestX = candidate;
            bestDistance = distance;
          }
          if (distance === 0) break;
        }
        return bestX;
      }
    },
    { start0, end0 }
  );

  await page.mouse.click(clickPoint.x, clickPoint.y, { button: 'right' });
}

type IndexedCdsHitPoint = {
  x: number;
  y: number;
  start: number;
  end: number;
  type: string;
  transcriptId: string;
  direction?: 'forward' | 'reverse' | 'none';
};

async function findIndexedCdsHitPoint(
  page: Page,
  targetBp: number
): Promise<IndexedCdsHitPoint | null> {
  return findIndexedTypedHitPoint(page, targetBp, ['CDS', 'mRNA', 'transcript']);
}

async function findIndexedTranscriptHitPoint(
  page: Page,
  targetBp: number
): Promise<IndexedCdsHitPoint | null> {
  return findIndexedTypedHitPoint(page, targetBp, ['mRNA', 'transcript']);
}

async function findIndexedTypedHitPoint(
  page: Page,
  targetBp: number,
  acceptedTypes: string[]
): Promise<IndexedCdsHitPoint | null> {
  return page.evaluate(
    ({ target, acceptedTypes }) => {
      type FeatureHit = {
        kind: 'feature';
        payload: {
          start: number;
          end: number;
          type?: string;
          transcriptId?: string | null;
          direction?: 'forward' | 'reverse' | 'none';
        };
      };
      type IndexedRenderState = { width: number; height: number };
      type OverlayRegistry = {
        hitTestAll(
          x: number,
          y: number,
          path: unknown,
          state: IndexedRenderState
        ): FeatureHit | null;
      };
      type IndexedRenderer = {
        screenToBp(x: number, y: number, state: IndexedRenderState): number;
        getOverlayRegistry(): OverlayRegistry | null;
        getCurrentPathMapper(): unknown;
      };
      const runtime = window as unknown as {
        __webglRendererByProduct?: { indexed?: IndexedRenderer };
        __webglState?: IndexedRenderState;
      };
      const renderer = runtime.__webglRendererByProduct?.indexed;
      const state = runtime.__webglState;
      const canvas = document.querySelector<HTMLCanvasElement>(
        '[data-testid="indexed-genome-webgl-map"] canvas'
      );
      const registry = renderer?.getOverlayRegistry();
      const path = renderer?.getCurrentPathMapper();
      if (!renderer || !state || !canvas || !registry || !path) return null;

      let localX = 0;
      let bestDistance = Math.abs(renderer.screenToBp(localX, state.height / 2, state) - target);
      for (let candidate = 1; candidate <= state.width; candidate += 1) {
        const distance = Math.abs(renderer.screenToBp(candidate, state.height / 2, state) - target);
        if (distance < bestDistance) {
          localX = candidate;
          bestDistance = distance;
        }
        if (distance === 0) break;
      }

      for (let localY = 0; localY <= state.height; localY += 1) {
        const hit = registry.hitTestAll(localX, localY, path, state);
        const type = hit?.kind === 'feature' ? hit.payload.type : undefined;
        const transcriptId = hit?.kind === 'feature' ? hit.payload.transcriptId : undefined;
        if (hit?.kind !== 'feature' || !transcriptId || !type || !acceptedTypes.includes(type)) {
          continue;
        }
        const rect = canvas.getBoundingClientRect();
        return {
          x: rect.left + (localX / state.width) * rect.width,
          y: rect.top + (localY / state.height) * rect.height,
          start: hit.payload.start,
          end: hit.payload.end,
          type,
          transcriptId,
          direction: hit.payload.direction,
        };
      }
      return null;
    },
    { target: targetBp, acceptedTypes }
  );
}

async function readExpectedSplicedTranscript(
  page: Page,
  manifest: IndexedGenomeManifest,
  hit: IndexedCdsHitPoint
): Promise<string> {
  const details = await page.evaluate(
    ({ manifest, hit }) => {
      const detailsManifest = {
        chrom: manifest.chrom,
        fastaPath: manifest.fastaPath,
        faiPath: manifest.faiPath,
        ...(manifest.gffPath ? { gffPath: manifest.gffPath } : {}),
        ...(manifest.tbiPath ? { tbiPath: manifest.tbiPath } : {}),
        ...(manifest.length ? { length: manifest.length } : {}),
        ...(manifest.circular === undefined ? {} : { circular: manifest.circular }),
        ...(manifest.workspaceRootPaths?.length
          ? { workspaceRootPaths: manifest.workspaceRootPaths }
          : {}),
      };
      return (
        window as unknown as { electronAPI: { genome: FixtureGenomeApi } }
      ).electronAPI.genome.getFeatureDetailsByManifest(detailsManifest, {
        chrom: manifest.chrom,
        start: hit.start,
        end: hit.end,
        featureId: hit.transcriptId,
        maxWindowBp: 2_000_000,
      });
    },
    { manifest, hit }
  );
  if (details.truncated || !details.feature) {
    throw new Error('Transcript feature closure was unavailable for the E2E sequence oracle.');
  }
  const transcriptIds = new Set([hit.transcriptId, ...(details.feature.attributes.ID ?? [])]);
  const directChildren = details.relatedFeatures.filter(
    (feature) =>
      feature !== details.feature &&
      (feature.attributes.Parent ?? []).some((parent) => transcriptIds.has(parent))
  );
  const exons = directChildren.filter((feature) =>
    feature.type.trim().toLowerCase().replace(/-/g, '_').endsWith('exon')
  );
  const coverage = directChildren
    .filter((feature) => {
      const type = feature.type.trim().toLowerCase().replace(/-/g, '_');
      return type === 'cds' || type === 'utr' || type.endsWith('_utr');
    })
    .slice()
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const inferred: typeof coverage = [];
  for (const feature of coverage) {
    const previous = inferred[inferred.length - 1];
    if (
      previous &&
      feature.chrom === previous.chrom &&
      feature.strand === previous.strand &&
      feature.start <= previous.end
    ) {
      previous.end = Math.max(previous.end, feature.end);
    } else {
      inferred.push({ ...feature });
    }
  }
  const hasCompleteCoverage =
    directChildren.length === 0 ||
    (inferred[0]?.start === details.feature.start &&
      inferred[inferred.length - 1]?.end === details.feature.end);
  const segments =
    exons.length > 0
      ? exons
      : directChildren.length === 0
        ? [details.feature]
        : hasCompleteCoverage
          ? inferred
          : [];
  if (segments.length === 0) {
    throw new Error('Transcript has no complete exon or CDS/UTR structure.');
  }
  const strand = hit.direction === 'reverse' ? '-' : '+';
  const ordered = segments
    .slice()
    .sort((left, right) => left.start - right.start)
    .filter((feature) => feature.strand === strand);
  if (ordered.length !== segments.length) {
    throw new Error('Transcript exon strands were inconsistent.');
  }
  if (strand === '-') ordered.reverse();

  const pieces: string[] = [];
  for (const segment of ordered) {
    const piece = await page.evaluate(
      ({ manifest, start, end }) =>
        (
          window as unknown as { electronAPI: { genome: FixtureGenomeApi } }
        ).electronAPI.genome.getSequence(manifest, manifest.chrom, start, end),
      { manifest, start: segment.start, end: segment.end }
    );
    pieces.push(strand === '-' ? reverseComplement(piece) : piece);
  }
  return pieces.join('');
}
