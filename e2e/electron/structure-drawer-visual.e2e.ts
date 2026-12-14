// @electron-lane informational

import { expect, test as base } from './electron-fixtures';
import { REAL_GPU_ONLY_SKIP_REASON, shouldSkipWithoutRealGpu } from './fixtures/molstar-live-webgl';
import { join } from 'node:path';

const POSTER_ROUTE = '**/external/structure/poster/**';

const test = base.extend<{ structurePosters: { requestCount: number } }>({
  structurePosters: async ({ page }, use) => {
    const state = { requestCount: 0 };
    let releasePosters!: () => void;
    const release = new Promise<void>((resolve) => {
      releasePosters = resolve;
    });
    await page.route(POSTER_ROUTE, async (route) => {
      state.requestCount += 1;
      await release;
      await route.abort();
    });
    try {
      await use(state);
    } finally {
      releasePosters();
      await page.unrouteAll({ behavior: 'wait' });
    }
  },
});

declare global {
  interface Window {
    __test?: {
      openFileAndGetDocument: (
        path: string
      ) => Promise<{ tabId: string; documentId: string } | null>;
      openStructureDrawer: (req: {
        translation: string;
        moleculeType?: 'protein' | 'rna' | 'dna';
        cdsLabel?: string;
        entityId?: string;
        hints: {
          dbXrefs?: string[];
          proteinId?: string;
          locusTag?: string;
          geneName?: string;
          taxonId?: number;
        };
      }) => Promise<void>;
      setStructureDrawerResolverResultForTest: (result: unknown, delayMs?: number) => void;
      getStructureDrawerState: () => {
        status: string;
        request: unknown;
        resolved: unknown;
        cacheHit: boolean;
        currentStep: string | null;
        error: { code: string; message: string } | null;
      };
      forceStructureDrawerError: (
        message: string,
        failedStep:
          | 'pdb_xref'
          | 'uniprot_xref'
          | 'protein_id'
          | 'refseq_xref'
          | 'geneid_xref'
          | 'locus_tag'
          | 'gene_sequence_overlap'
          | 'gene_organism'
      ) => void;
    };
  }
}

const SCREENSHOT_OPTS = {
  threshold: 0.1,
  maxDiffPixelRatio: 0.01,
  animations: 'disabled' as const,
  scale: 'css' as const,
  stylePath: join(__dirname, 'fixtures/structure-drawer-visual.css'),
};

const REQUEST = {
  translation: 'MKRISTTITTTITITTGNGAG',
  cdsLabel: 'thrL',
  hints: {
    dbXrefs: ['UniProtKB/Swiss-Prot:P0AD86', 'PDB:1TUP'],
  },
};

const PDB_CANDIDATE = {
  id: 'rcsb:RCSB:1TUP:ENTRY:all',
  provider: 'pdb',
  structure: { kind: 'pdb', pdbId: '1TUP', providerIdentityKey: 'RCSB:1TUP:ENTRY' },
  label: '1TUP',
  group: 'rcsb',
  rank: 0,
  metadata: {
    pdbId: '1TUP',
    title: 'T4 lysozyme mutant L99A with benzene bound',
    method: 'X-RAY DIFFRACTION',
    resolution: 1.9,
    chainCount: 1,
    chainIds: ['A'],
    polymerTypes: ['Protein'],
    sourceUrl: 'https://www.rcsb.org/structure/1TUP',
  },
  provenance: { resolverSource: 'pdb_xref', identity: 1 },
};

const ALPHAFOLD_CANDIDATE = {
  id: 'alphafold:AF:P0AD86:F1:LATEST:all',
  provider: 'alphafold',
  structure: { kind: 'uniprot', accession: 'P0AD86', providerIdentityKey: 'AF:P0AD86:F1:LATEST' },
  label: 'P0AD86',
  group: 'alphafold',
  rank: 0,
  metadata: {
    uniprotAccession: 'P0AD86',
    meanPlddt: 84.5,
  },
  provenance: { resolverSource: 'uniprot_xref', identity: 1 },
};

const PDB_RESULT = {
  source: 'pdb_xref',
  identity: 1,
  structure: PDB_CANDIDATE.structure,
  recommendedCandidateId: PDB_CANDIDATE.id,
  candidates: [PDB_CANDIDATE],
};

const UNIPROT_RESULT = {
  source: 'uniprot_xref',
  identity: 1,
  structure: ALPHAFOLD_CANDIDATE.structure,
  recommendedCandidateId: ALPHAFOLD_CANDIDATE.id,
  candidates: [ALPHAFOLD_CANDIDATE],
  confidenceNote: 'Mean pLDDT 84.5',
};

let mountedSequenceDocumentId = '';
let rendererErrors: string[] = [];

test.describe('structure-drawer visual regression', () => {
  test.use({ deviceScaleFactor: 1 });
  test.skip(process.platform !== 'darwin', 'darwin-only baselines; Linux deferred (see plan doc)');
  test.skip(shouldSkipWithoutRealGpu(), REAL_GPU_ONLY_SKIP_REASON);

  test.beforeEach(async ({ page, workspace }) => {
    rendererErrors = [];
    page.on('pageerror', (error) => rendererErrors.push(error.message));
    expect(await page.evaluate(() => window.devicePixelRatio)).toBe(1);
    await page.waitForFunction(() => Boolean(window.__test), undefined, { timeout: 15000 });
    const opened = await page.evaluate(
      (path) => window.__test!.openFileAndGetDocument(path),
      workspace.gbFile
    );
    expect(opened).not.toBeNull();
    if (!opened) throw new Error(`Could not open sequence document: ${workspace.gbFile}`);
    mountedSequenceDocumentId = opened.documentId;
    await expect(page.getByTestId('sequence-loaded')).toHaveAttribute(
      'data-document-id',
      mountedSequenceDocumentId
    );
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    const projectFiles = page.getByRole('tree', { name: 'Project files' });
    if (await projectFiles.isVisible()) await page.getByTestId('files-button').click();
    await expect(projectFiles).toBeHidden();
  });

  // eslint-disable-next-line no-empty-pattern
  test.afterEach(async ({}, testInfo) => {
    await testInfo.attach('drawer-visual-renderer-errors', {
      body: JSON.stringify(rendererErrors, null, 2),
      contentType: 'application/json',
    });
    expect(rendererErrors, 'drawer chrome must render without uncaught errors').toEqual([]);
  });

  test('drawer header + candidate picker — UniProt variant', async ({ page, structurePosters }) => {
    await page.route('https://alphafold.ebi.ac.uk/api/prediction/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ uniprotAccession: 'P0AD86', confidenceAvgGlobal: 84.5 }]),
      })
    );
    const reqWithoutPdb = {
      ...REQUEST,
      entityId: mountedSequenceDocumentId,
      hints: { dbXrefs: ['UniProtKB/Swiss-Prot:P0AD86'] },
    };
    await page.evaluate((result) => {
      window.__test!.setStructureDrawerResolverResultForTest(result);
    }, UNIPROT_RESULT);
    await page.evaluate((r) => window.__test!.openStructureDrawer(r), reqWithoutPdb);
    await expect
      .poll(
        async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
        { timeout: 10_000 }
      )
      .toMatch(/rendering|ready/);

    await expect(page.locator('[data-testid="structure-drawer-footer"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="structure-drawer-header"]')).toBeVisible();
    await expect(page.locator('[data-testid="structure-hit-results"]')).toBeVisible();
    await expect.poll(() => structurePosters.requestCount).toBeGreaterThan(0);
    await expect(page.getByTestId('structure-candidate-poster-thumb')).toHaveAttribute(
      'data-poster-status',
      'loading'
    );
    await expect(page.locator('[data-testid="structure-candidate-row"]')).toContainText('P0AD86');
    await expect(page.locator('[data-testid="structure-drawer-header"]')).toHaveScreenshot(
      'drawer-header-uniprot.png',
      SCREENSHOT_OPTS
    );
    await expect(page.locator('[data-testid="structure-hit-results"]')).toHaveScreenshot(
      'drawer-candidate-picker-uniprot.png',
      SCREENSHOT_OPTS
    );
  });

  test('drawer header + candidate picker — PDB variant', async ({ page, structurePosters }) => {
    await page.evaluate((result) => {
      window.__test!.setStructureDrawerResolverResultForTest(result);
    }, PDB_RESULT);
    await page.evaluate((r) => window.__test!.openStructureDrawer(r), {
      ...REQUEST,
      entityId: mountedSequenceDocumentId,
    });
    await expect
      .poll(
        async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
        { timeout: 10_000 }
      )
      .toMatch(/rendering|ready/);

    await expect(page.locator('[data-testid="structure-drawer-footer"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="structure-hit-results"]')).toBeVisible();
    await expect.poll(() => structurePosters.requestCount).toBeGreaterThan(0);
    await expect(page.getByTestId('structure-candidate-poster-thumb')).toHaveAttribute(
      'data-poster-status',
      'loading'
    );
    await expect(page.locator('[data-testid="structure-drawer-header"]')).toHaveScreenshot(
      'drawer-header-pdb.png',
      SCREENSHOT_OPTS
    );
    await expect(page.locator('[data-testid="structure-hit-results"]')).toHaveScreenshot(
      'drawer-candidate-picker-pdb.png',
      SCREENSHOT_OPTS
    );
  });

  test('no-match placeholder', async ({ page }) => {
    await page.route('https://alphafold.ebi.ac.uk/**', (route) =>
      route.fulfill({ status: 404, body: 'not found' })
    );
    await page.route('https://rest.uniprot.org/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ results: [] }),
      })
    );
    const noXref = {
      translation: 'M',
      cdsLabel: 'orphan',
      entityId: mountedSequenceDocumentId,
      hints: { dbXrefs: ['UniProtKB:P00000'] },
    };
    await page.evaluate(() => {
      window.__test!.setStructureDrawerResolverResultForTest(null);
    });
    await page.evaluate((r) => window.__test!.openStructureDrawer(r), noXref);
    await expect
      .poll(
        async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
        { timeout: 10_000 }
      )
      .toBe('no_match');
    await expect(page.getByTestId('no-structure-placeholder')).toContainText(
      'No structure available'
    );
    await expect(page.getByTestId('no-structure-predict')).toBeVisible();
    await expect(page.locator('[data-testid="no-structure-placeholder"]')).toHaveScreenshot(
      'drawer-no-match.png',
      SCREENSHOT_OPTS
    );
  });

  test('error state with retry button', async ({ page }) => {
    await page.evaluate((result) => {
      window.__test!.setStructureDrawerResolverResultForTest(result);
    }, UNIPROT_RESULT);
    await page.evaluate((r) => window.__test!.openStructureDrawer(r), {
      ...REQUEST,
      entityId: mountedSequenceDocumentId,
    });
    await expect
      .poll(
        async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status,
        { timeout: 10_000 }
      )
      .toMatch(/rendering|ready/);
    await page.evaluate(() => {
      window.__test!.forceStructureDrawerError(
        'AlphaFold prediction is currently unavailable.',
        'uniprot_xref'
      );
    });
    await expect
      .poll(
        async () => (await page.evaluate(() => window.__test!.getStructureDrawerState())).status
      )
      .toBe('error');
    await expect(page.getByTestId('structure-error-state')).toContainText(
      'We couldn’t display this structure. Try opening it again.'
    );
    await expect(
      page.getByTestId('structure-error-state').getByRole('button', {
        name: 'Try a different source',
      })
    ).toBeVisible();
    await expect(page.locator('[data-testid="structure-error-state"]')).toHaveScreenshot(
      'drawer-error.png',
      SCREENSHOT_OPTS
    );
  });
});
