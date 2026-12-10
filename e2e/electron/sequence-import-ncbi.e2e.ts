// @electron-lane linux
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import {
  SEQUENCE_ASSETS_DIR,
  SEQUENCE_PRIMERS_DIR,
} from '../../apps/desktop/src/db/sequence-package-contract';
import { ELECTRON_E2E_API_PORT, test, expect } from './electron-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const TEST_API_PORT = ELECTRON_E2E_API_PORT;
const REPLAY_ACCESSION = 'NC_000000.1';

interface ImportResult {
  imported: boolean;
  error?: string;
  path?: string;
  absolutePath?: string;
  resourceUri?: string;
  documentId?: string;
  name?: string;
  format?: string;
  opened?: boolean;
  tabId?: string | null;
  source?: {
    kind?: string;
    accession?: string;
    provenance?: {
      provider?: string;
      fetchedVia?: string;
      sourceUrl?: string;
      organism?: string;
      contentSha256?: string;
    };
  };
}

type MutablePlasmidMarker = {
  id: string;
  product: Record<string, unknown>;
  assembly?: unknown;
};

async function waitForSidecar(): Promise<void> {
  const deadline = Date.now() + 60_000;
  let lastError = 'unknown';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${TEST_API_PORT}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = (err as Error).message;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Sidecar never became healthy: ${lastError}`);
}

test.describe('NCBI import via sidecar', () => {
  test('imports an NCBI accession through the sidecar, writes a file, opens a tab', async ({
    page,
    workspace,
  }) => {
    await waitForSidecar();

    const result = (await page.evaluate(async (accession) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as unknown as DesktopTestWindow).__test.importSequence({
        source: { kind: 'ncbi', accession },
      });
    }, REPLAY_ACCESSION)) as ImportResult;

    expect(result.imported, `import failed: ${result.error ?? ''}`).toBe(true);
    expect(result.documentId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    );
    expect(result.resourceUri).toBe(`waypoint://sequence/${result.documentId}`);
    expect(result.path).toBeUndefined();
    expect(result.absolutePath).toBeUndefined();
    expect(result.format).toBe('genbank');
    expect(result.opened).toBe(true);
    expect(result.tabId).toBeTruthy();

    expect(result.source?.kind).toBe('ncbi');
    expect(result.source?.accession).toBe('NC_000000.1');
    expect(result.source?.provenance?.provider).toBe('ncbi-nuccore');
    expect(result.source?.provenance?.fetchedVia).toBe('sidecar');
    expect(result.source?.provenance?.sourceUrl).toContain('ncbi.nlm.nih.gov/nuccore/NC_000000.1');
    expect(result.source?.provenance?.organism).toBe('synthetic construct');
    expect(result.source?.provenance?.contentSha256).toMatch(/^[0-9a-f]{64}$/);

    const productPath = join(workspace.dir, 'imports', REPLAY_ACCESSION, `${REPLAY_ACCESSION}.gb`);
    expect(existsSync(productPath)).toBe(true);
    expect(readFileSync(productPath, 'utf8')).toContain('LOCUS');

    const tabOpened = await page.evaluate((tabId) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const canvas = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
      return Object.values(canvas.panels).some((panel: any) =>
        panel.tabs.some((tab: any) => tab.type === 'sequence' && tab.id === tabId)
      );
    }, result.tabId);
    expect(tabOpened).toBe(true);
  });

  test('overwrite replaces the existing package product without creating a suffixed package', async ({
    page,
    workspace,
  }) => {
    await waitForSidecar();

    const first = (await page.evaluate(async (accession) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as unknown as DesktopTestWindow).__test.importSequence({
        source: { kind: 'ncbi', accession },
        open: false,
      });
    }, REPLAY_ACCESSION)) as ImportResult;
    expect(first.imported, `initial import failed: ${first.error ?? ''}`).toBe(true);
    expect(first.documentId).toBeTruthy();

    const productPath = join(workspace.dir, 'imports', REPLAY_ACCESSION, `${REPLAY_ACCESSION}.gb`);
    const packageRoot = dirname(productPath);
    const importsDir = dirname(packageRoot);
    const markerPath = join(packageRoot, '.forge', 'plasmid.json');
    expect(existsSync(markerPath)).toBe(true);
    const originalMarker = JSON.parse(readFileSync(markerPath, 'utf8')) as MutablePlasmidMarker;
    const stablePackageId = originalMarker.id;
    originalMarker.product.sequenceChecksum = 'stale-sequence';
    originalMarker.product.genBankChecksum = 'stale-genbank';
    originalMarker.assembly = {
      accepted: { id: 'stale-accepted-version' },
      primers: { csv: `${SEQUENCE_PRIMERS_DIR}/NC_000000.1.primers.csv` },
    };
    writeFileSync(markerPath, `${JSON.stringify(originalMarker, null, 2)}\n`);
    const stalePrimerDir = join(packageRoot, SEQUENCE_PRIMERS_DIR);
    mkdirSync(stalePrimerDir, { recursive: true });
    const stalePrimerPath = join(stalePrimerDir, 'NC_000000.1.primers.csv');
    writeFileSync(stalePrimerPath, 'STALE GENERATED PRIMERS');
    mkdirSync(join(packageRoot, SEQUENCE_ASSETS_DIR), { recursive: true });
    writeFileSync(join(packageRoot, SEQUENCE_ASSETS_DIR, 'gel.png'), 'USER ASSET');
    writeFileSync(productPath, 'sentinel bytes that must be replaced', 'utf8');

    const overwritten = (await page.evaluate(async (accession) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as unknown as DesktopTestWindow).__test.importSequence({
        source: { kind: 'ncbi', accession },
        open: false,
        overwrite: true,
      });
    }, REPLAY_ACCESSION)) as ImportResult;

    expect(overwritten.imported, `overwrite failed: ${overwritten.error ?? ''}`).toBe(true);
    expect(overwritten.documentId).toBe(stablePackageId);
    expect(overwritten.absolutePath).toBeUndefined();
    expect(overwritten.path).toBeUndefined();
    expect(readFileSync(productPath, 'utf8')).toContain('LOCUS');
    expect(readFileSync(productPath, 'utf8')).not.toContain('sentinel bytes');
    const replacedMarker = JSON.parse(readFileSync(markerPath, 'utf8')) as MutablePlasmidMarker;
    expect(replacedMarker.id).toBe(stablePackageId);
    expect(replacedMarker.product).toEqual({ file: 'NC_000000.1.gb' });
    expect(replacedMarker.assembly).toBeUndefined();
    expect(existsSync(stalePrimerPath)).toBe(false);
    expect(readFileSync(join(packageRoot, SEQUENCE_ASSETS_DIR, 'gel.png'), 'utf8')).toBe(
      'USER ASSET'
    );
    expect(readdirSync(importsDir).filter((name) => name.startsWith(REPLAY_ACCESSION))).toEqual([
      REPLAY_ACCESSION,
    ]);
  });

  test('surfaces an explicit, recoverable error for a malformed accession', async ({ page }) => {
    await waitForSidecar();

    const result = (await page.evaluate(async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as unknown as DesktopTestWindow).__test.importSequence({
        source: { kind: 'ncbi', accession: 'definitely-not-an-accession' },
      });
    })) as ImportResult;

    expect(result.imported).toBe(false);
    expect(result.error).toMatch(/not a recognized NCBI nucleotide accession/);
  });
});
