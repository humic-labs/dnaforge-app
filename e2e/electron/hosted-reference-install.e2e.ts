// @electron-lane manual: downloads production hosted references; the Electron E2E hosted-reference jobs run it with WAYPOINT_HOSTED_REFERENCE_E2E=1
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  _electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import {
  HOSTED_REFERENCE_CATALOG_V1,
  hostedReferenceCatalogEntryV1,
  type HostedReferenceCatalogDefinitionV1,
} from '../../apps/desktop/src/main/reference-assets/hosted-reference-catalog';
import { parseSelection, testTitle } from '../../scripts/ci/electron-e2e-hosted-reference.cjs';
import { createEmptyTestWorkspace } from './fixtures/empty-git-workspace';
import {
  clickOpenHostedReference,
  downloadHostedReferenceIfNeeded,
} from './fixtures/reference-library';
import {
  cleanupWebGLElectron,
  closeAndVerifyExited,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLElectron,
  printWebGLElectronDiagnostics,
} from './fixtures/webgl-electron';

const ENABLED = process.env.WAYPOINT_HOSTED_REFERENCE_E2E === '1';
// Port 1 refuses connections, so a reopen that still needed the origin fails.
const UNREACHABLE_HOSTED_BASE_URL = 'https://127.0.0.1:1/reference-genomes/v1/';
const COLD_INSTALL_TIMEOUT_MS = 60 * 60_000;
const OFFLINE_OPEN_TIMEOUT_MS = 2 * 60_000;
const SEARCH_TIMEOUT_MS = 6 * 60_000;

// One annotation each reference's published annotations must make findable: a transcript
// for the eukaryotes and a gene for N. benthamiana. GRCh38 is found by an HBB peptide.
const ANNOTATION_WITNESSES: Readonly<Record<string, string>> = {
  sacCer3: 'NM_001182040.1',
  ce11: 'NM_001392305.1',
  mm39: 'NM_007393.5',
  grcz12tu: 'NM_173235.3',
  dm6: 'NM_001258875.2',
  xenTro10: 'NM_001102819.1',
  tair10: 'NM_099983.2',
  agis1: 'NM_001361324.1',
  zmB73v5: 'NM_001175256.1',
  t2tMmu8v2: 'XM_015127851.3',
  rheMac10: 'XM_028848754.1',
  mPanTro3v21: 'XM_054661109.2',
  mGorGor1v21: 'XM_055347407.2',
  mOryCun11: 'XM_070053305.1',
  oarRambouilletV3: 'XM_042239135.2',
  equCabTbT2t: 'XM_014733411.3',
  hs1: 'NM_017818.4',
  rn8: 'XM_039090201.2',
  rn7: 'XM_039088196.1',
  danRer11: 'NM_173235.3',
  pombeAsm294v3: 'NM_001018241.3',
  xenLae10: 'XM_041580454.1',
  grcg7b: 'NM_001277125.2',
  canFam4: 'NM_001002949.1',
  nibenKlab: 'cchr1_65915-68251_R_mrna',
};
const HBB_JUNCTION_PEPTIDE = 'GGEALGRLLVVY';
const HBB_TRANSCRIPT = 'NM_000518.5';

const SELECTED = parseSelection(process.env.WAYPOINT_HOSTED_REFERENCE_ACCEPTANCE_IDS);

function catalogDefinition(referenceId: string): HostedReferenceCatalogDefinitionV1 {
  const definition = HOSTED_REFERENCE_CATALOG_V1.find(({ id }) => id === referenceId);
  if (!definition) throw new Error(`The hosted library no longer offers ${referenceId}.`);
  return definition;
}

async function launchApp(input: {
  readonly workspaceDir: string;
  readonly userData: string;
  readonly referenceCacheRoot: string;
  readonly hostedBaseUrl?: string;
}): Promise<ElectronApplication> {
  const {
    DNAFORGE_HOSTED_REFERENCE_BASE_URL: _inheritedHostedBaseUrl,
    DNAFORGE_REFERENCE_ASSET_ROOT: _inheritedReferenceRoot,
    ...env
  } = createWebGLElectronEnv();
  const app = await _electron.launch({
    args: [
      ELECTRON_MAIN,
      `--workspace=${input.workspaceDir}`,
      `--user-data-dir=${input.userData}`,
      '--e2e',
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    env: {
      ...env,
      DNAFORGE_REFERENCE_ASSET_ROOT: input.referenceCacheRoot,
      ...(input.hostedBaseUrl ? { DNAFORGE_HOSTED_REFERENCE_BASE_URL: input.hostedBaseUrl } : {}),
    },
    timeout: 30_000,
  });
  await prepareWebGLElectron(app, input.userData);
  return app;
}

async function openWindow(app: ElectronApplication): Promise<{ page: Page; pageErrors: string[] }> {
  const page = await app.firstWindow();
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    await page.getByTestId('files-button').waitFor({ state: 'visible', timeout: 30_000 });
  } catch (error) {
    printWebGLElectronDiagnostics(app);
    throw error;
  }
  return { page, pageErrors };
}

async function openReferenceLibrary(page: Page): Promise<Locator> {
  const button = page.getByTestId('reference-picker-open');
  await expect(button).toBeEnabled();
  const library = page.getByRole('region', { name: 'Reference genome library' });
  if (!(await library.isVisible())) await button.click();
  await expect(library.getByRole('region', { name: 'Genome library' })).toBeVisible();
  return library;
}

// Opens the reference from its library row and returns every progress message the row
// showed on the way, so the caller can tell which install path the app took.
async function openFromLibrary(page: Page, row: Locator, timeout: number): Promise<string[]> {
  await downloadHostedReferenceIfNeeded(row, { timeoutMs: timeout });
  await clickOpenHostedReference(row, timeout);
  const labels = new Set<string>();
  const progress = row.getByRole('progressbar');
  const tab = page.getByTestId('indexed-genome-tab');
  await expect
    .poll(
      async () => {
        const label = await progress.evaluateAll(
          (bars) => bars[0]?.getAttribute('aria-valuetext') ?? null
        );
        if (label) labels.add(label);
        if (await tab.isVisible().catch(() => false)) return 'opened';
        if (
          await row
            .getByText(/Could not download, verify, or open/i)
            .isVisible()
            .catch(() => false)
        )
          return 'failed';
        return 'pending';
      },
      {
        timeout,
        intervals: [100, 250, 500, 1_000],
        message: `progress: ${[...labels].join(' | ')}`,
      }
    )
    .toBe('opened');
  return [...labels];
}

async function expectViewerReady(
  page: Page,
  definition: HostedReferenceCatalogDefinitionV1,
  timeout: number
): Promise<void> {
  const tab = page.getByTestId('indexed-genome-tab');
  await expect(tab).toBeVisible({ timeout });
  await expect
    .poll(
      async () =>
        (await tab.getAttribute('data-assembly-background-preparation')) === 'failed'
          ? 'failed'
          : (await tab.getAttribute('data-coordinate-ready')) === 'true'
            ? 'ready'
            : 'pending',
      { timeout, intervals: [250, 500, 1_000] }
    )
    .toBe('ready');
  await expect(tab).toHaveAttribute('data-validation-state', 'strong_match', { timeout });
  // The sequence, annotation products and search index are all installed and usable.
  await expect
    .poll(
      async () => [
        await tab.getAttribute('data-assembly-source-readiness'),
        await tab.getAttribute('data-assembly-annotation-products-readiness'),
        await tab.getAttribute('data-assembly-search-readiness'),
      ],
      { timeout, intervals: [250, 500, 1_000] }
    )
    .toEqual(['ready', 'ready', 'ready']);
  await expect(page.getByTestId('hosted-reference-background-preparation')).toHaveCount(0, {
    timeout,
  });
  await expect(page.getByTestId('indexed-genome-loading')).toHaveCount(0, { timeout });

  const lengthBp = hostedReferenceCatalogEntryV1(definition).lengthBp;
  const identity = page.getByTestId('indexed-genome-identity');
  await expect(identity).toContainText(definition.name, { timeout });
  await expect(identity).toContainText(`${lengthBp.toLocaleString('en-US')} bp`, { timeout });
  await expect(page.getByTestId('indexed-genome-live-range')).toContainText(
    lengthBp.toLocaleString('en-US'),
    { timeout }
  );
  await expect(page.getByTestId('track-gutter').first()).toBeVisible({ timeout });
  await expect(
    page.getByTestId('indexed-genome-canvas-host').locator('canvas').first()
  ).toBeVisible({ timeout });
}

async function findAnnotation(page: Page, pattern: string, expectedText: string): Promise<void> {
  const findButton = page.getByRole('button', { name: 'Find sequence or annotations' });
  await expect(findButton).toBeEnabled({ timeout: 30_000 });
  await findButton.click();
  const findBar = page.getByTestId('findbar-shell');
  await expect(findBar).toBeVisible();
  const dnaMode = page.getByRole('button', { name: 'Search mode: DNA bases' });
  if (await dnaMode.isVisible().catch(() => false)) await dnaMode.click();
  await expect(page.getByRole('button', { name: 'Search mode: AA and features' })).toBeVisible();
  await page.getByLabel('Search pattern').fill(pattern);
  const result = page
    .getByTestId('findbar-aa-result-row')
    .filter({ hasText: expectedText })
    .first();
  try {
    await expect(result).toBeVisible({ timeout: SEARCH_TIMEOUT_MS });
  } catch (cause) {
    const shown = await findBar.innerText().catch(() => '<find bar unreadable>');
    throw new Error(
      `No result for ${pattern} showed ${expectedText}; the find bar showed: ${shown}`,
      {
        cause,
      }
    );
  }
  await page.getByRole('button', { name: 'Close find bar' }).click();
  await expect(findBar).toBeHidden();
}

async function expectAnnotationsFindable(page: Page, referenceId: string): Promise<void> {
  if (referenceId === 'grch38') {
    await findAnnotation(page, HBB_JUNCTION_PEPTIDE, HBB_TRANSCRIPT);
    return;
  }
  const witness = ANNOTATION_WITNESSES[referenceId];
  if (!witness) throw new Error(`${referenceId} has no annotation to search for.`);
  await findAnnotation(page, witness, witness);
}

// The previous session reopens its reference tab; close it so the reopen below goes
// through the library row again.
async function closeRestoredReference(page: Page, name: string): Promise<void> {
  const restored = page.getByRole('tab').filter({ hasText: name }).first();
  if (!(await restored.isVisible().catch(() => false))) return;
  await restored.getByRole('button', { name: /Close / }).click();
  const dialog = page.getByRole('dialog');
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole('button', { name: "Don't Save", exact: true }).click();
  }
  await expect(page.getByTestId('indexed-genome-tab')).toHaveCount(0);
}

function listEntries(root: string): string[] {
  return existsSync(root) ? readdirSync(root, { recursive: true, encoding: 'utf8' }).sort() : [];
}

// Each install publishes into its own generation directory; an offline reopen must reuse it.
function generations(referenceCacheRoot: string, referenceId: string): string[] {
  return listEntries(join(referenceCacheRoot, referenceId, 'generations')).filter(
    (entry) => !entry.includes('/')
  );
}

test.describe('production hosted references', () => {
  test.describe.configure({ retries: 0 });
  test.skip(!ENABLED, 'opt-in: WAYPOINT_HOSTED_REFERENCE_E2E=1 downloads production references');

  for (const referenceId of SELECTED) {
    test(testTitle(referenceId), async () => {
      test.setTimeout(COLD_INSTALL_TIMEOUT_MS + 15 * 60_000);
      const definition = catalogDefinition(referenceId);
      const workspace = createEmptyTestWorkspace({ name: `hosted-${referenceId.toLowerCase()}` });
      const userData = createWebGLUserData(`hosted-${referenceId.toLowerCase()}`);
      const referenceCacheRoot = join(userData, 'reference-assets');
      mkdirSync(referenceCacheRoot, { recursive: true });
      expect(listEntries(referenceCacheRoot)).toEqual([]);
      const publicationPath = join(
        referenceCacheRoot,
        referenceId,
        'current-reference-assets.v1.json'
      );
      let app: ElectronApplication | null = null;
      try {
        app = await launchApp({ workspaceDir: workspace.dir, userData, referenceCacheRoot });
        const cold = await openWindow(app);
        const library = await openReferenceLibrary(cold.page);
        const row = library.getByTestId(`reference-hosted-${referenceId}`);
        await expect(row).toBeEnabled();
        await expect(row).toContainText(definition.name);
        await expect(row).toContainText(definition.organism);
        if (definition.assembly) await expect(row).toContainText(definition.assembly);
        // Launch records generation leases in the cache; nothing of this reference is there
        // until it is opened.
        expect(existsSync(join(referenceCacheRoot, referenceId))).toBe(false);

        const progress = await openFromLibrary(cold.page, row, COLD_INSTALL_TIMEOUT_MS);
        await expectViewerReady(cold.page, definition, COLD_INSTALL_TIMEOUT_MS);
        // The library publishes prepared products for these references; building them
        // locally from the raw sources would mean the published ones were unusable.
        expect(
          progress.filter((label) => /source fallback|indexing reference/i.test(label))
        ).toEqual([]);
        await expectAnnotationsFindable(cold.page, referenceId);
        expect(cold.pageErrors).toEqual([]);

        expect(existsSync(publicationPath)).toBe(true);
        const installed = generations(referenceCacheRoot, referenceId);
        expect(installed).not.toEqual([]);
        const publication = readFileSync(publicationPath, 'utf8');
        await closeAndVerifyExited(app);
        app = null;

        app = await launchApp({
          workspaceDir: workspace.dir,
          userData,
          referenceCacheRoot,
          hostedBaseUrl: UNREACHABLE_HOSTED_BASE_URL,
        });
        const offline = await openWindow(app);
        await closeRestoredReference(offline.page, definition.name);
        const offlineLibrary = await openReferenceLibrary(offline.page);
        const offlineRow = offlineLibrary.getByTestId(`reference-hosted-${referenceId}`);
        await expect(offlineRow.getByRole('button', { name: /^Open /u })).toBeEnabled();
        await openFromLibrary(offline.page, offlineRow, OFFLINE_OPEN_TIMEOUT_MS);
        await expectViewerReady(offline.page, definition, OFFLINE_OPEN_TIMEOUT_MS);
        await expectAnnotationsFindable(offline.page, referenceId);
        expect(offline.pageErrors).toEqual([]);

        expect(readFileSync(publicationPath, 'utf8')).toBe(publication);
        expect(generations(referenceCacheRoot, referenceId)).toEqual(installed);
        expect(listEntries(join(referenceCacheRoot, '.hosted-import-staging'))).toEqual([]);
      } finally {
        await cleanupWebGLElectron(app, userData);
        workspace.cleanup();
      }
    });
  }
});
