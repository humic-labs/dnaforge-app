import { ensureWorkspaceSelected, expect, test, type Page } from './base-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const FILE_PATH = '/mock/test/workspace/e2e-1415-product-alias.gb';
const DISPLAY_LABEL = 'M744_RS09680';
const RESIDUE_IDENTITY_LABEL = 'DNA primase';
const DNA = `${'ATGGCCGAC'.repeat(33)}TAA`;
const GENBANK = `LOCUS       E2E1415      300 bp    DNA     linear SYN 01-JAN-2026
DEFINITION  Product/display-alias residue identity fixture.
FEATURES             Location/Qualifiers
     CDS             1..300
                     /label="${DISPLAY_LABEL}"
                     /product="${RESIDUE_IDENTITY_LABEL}"
ORIGIN
        1 ${DNA}
//`;

type CanvasTarget = { clientX: number; clientY: number };

async function openFixture(page: Page): Promise<string> {
  await ensureWorkspaceSelected(page);
  const documentId = await page.evaluate(
    async ({ path, content }) => {
      const mockUtils = (window as unknown as DesktopTestWindow).__mockUtils as
        | { setMockFileContent: (filePath: string, value: string) => void }
        | undefined;
      if (!mockUtils) throw new Error('mockUtils not available');
      mockUtils.setMockFileContent(path, content);
      const opened = await window.__test!.openFileAndGetDocument(path);
      if (!opened) throw new Error(`Could not open ${path}`);
      (window.__test as any).setSequenceViewMode?.(opened.documentId, '2d');
      window.__test!.setStructureDrawerResolverResultForTest(null);
      return opened.documentId;
    },
    { path: FILE_PATH, content: GENBANK }
  );
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(
      () => page.evaluate((id) => window.__test!.getSequenceResidueSelectionState(id), documentId),
      { timeout: 10_000 }
    )
    .toMatchObject({ revision: expect.any(Number), selections: [] });
  return documentId;
}

async function visibleCodonTargets(page: Page): Promise<CanvasTarget[]> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      'canvas[data-testid="sequence-canvas-interactive"]'
    );
    const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
    if (!canvas || !diagnostics?.hitTargetAt) return [];
    const rect = canvas.getBoundingClientRect();
    const targets = new Map<string, CanvasTarget>();
    for (let y = 8; y < Math.min(rect.height - 8, 1200); y += 2) {
      for (let x = 8; x < Math.min(rect.width - 8, 1200); x += 2) {
        const clientX = rect.left + x;
        const clientY = rect.top + y;
        const hit = diagnostics.hitTargetAt(clientX, clientY);
        if (hit?.type !== 'codon' || hit.isOverlayClick !== false) continue;
        const key = `${hit.start}:${hit.end}:${hit.strand}`;
        if (!targets.has(key)) targets.set(key, { clientX, clientY });
        if (targets.size === 2) return [...targets.values()];
      }
    }
    return [...targets.values()];
  });
}

async function visibleCdsTarget(page: Page): Promise<CanvasTarget | null> {
  return page.evaluate((label) => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      'canvas[data-testid="sequence-canvas-interactive"]'
    );
    const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
    if (!canvas || !diagnostics?.hitTargetAt) return null;
    const rect = canvas.getBoundingClientRect();
    for (let y = 8; y < Math.min(rect.height - 8, 1200); y += 2) {
      for (let x = 8; x < Math.min(rect.width - 8, 1200); x += 4) {
        const clientX = rect.left + x;
        const clientY = rect.top + y;
        const hit = diagnostics.hitTargetAt(clientX, clientY);
        if (hit?.type === 'annotation' && hit.annotation?.type === 'CDS') {
          const name = String(hit.annotation.name ?? hit.annotation.label ?? '');
          if (name.includes(label)) return { clientX, clientY };
        }
      }
    }
    return null;
  }, DISPLAY_LABEL);
}

test.describe('selection authority before structure creation — L2', () => {
  test('physical command-click selections and View Structure share one translated-CDS identity', async ({
    desktopPage,
  }) => {
    const documentId = await openFixture(desktopPage);

    const targets = await expect
      .poll(() => visibleCodonTargets(desktopPage), { timeout: 15_000, intervals: [100, 250, 500] })
      .toHaveLength(2)
      .then(() => visibleCodonTargets(desktopPage));
    const commandKey = process.platform === 'darwin' ? 'Meta' : 'Control';
    await desktopPage.keyboard.down(commandKey);
    try {
      for (const target of targets) await desktopPage.mouse.click(target.clientX, target.clientY);
    } finally {
      await desktopPage.keyboard.up(commandKey);
    }

    const beforeOpen = await expect
      .poll(
        () =>
          desktopPage.evaluate(
            (path) => window.__test!.getSequenceResidueSelectionState(path),
            documentId
          ),
        { timeout: 10_000, intervals: [100, 250, 500] }
      )
      .toMatchObject({ selections: [{}, {}] })
      .then(() =>
        desktopPage.evaluate(
          (path) => window.__test!.getSequenceResidueSelectionState(path),
          documentId
        )
      );
    expect(beforeOpen.selections.map((selection) => selection.target.moleculeId)).toEqual([
      `translated-cds:${documentId}:${RESIDUE_IDENTITY_LABEL}:1-300:1`,
      `translated-cds:${documentId}:${RESIDUE_IDENTITY_LABEL}:1-300:1`,
    ]);

    const cdsTarget = await expect
      .poll(() => visibleCdsTarget(desktopPage), { timeout: 15_000, intervals: [100, 250, 500] })
      .not.toBeNull()
      .then(() => visibleCdsTarget(desktopPage));
    if (!cdsTarget) throw new Error('Visible CDS target disappeared');
    await desktopPage.mouse.click(cdsTarget.clientX, cdsTarget.clientY, { button: 'right' });
    await desktopPage.getByRole('menuitem', { name: `View Structure (${DISPLAY_LABEL})` }).click();

    await expect
      .poll(
        () =>
          desktopPage.evaluate(async (path) => {
            const drawer = window.__test!.getStructureDrawerState();
            const selection = await window.__test!.getSequenceResidueSelectionState(path);
            return {
              requestLabel: drawer.request?.cdsLabel,
              requestMolecule: drawer.request?.residueMolecule,
              revision: selection.revision,
              selectedMoleculeIds: selection.selections.map((item) => item.target.moleculeId),
            };
          }, documentId),
        { timeout: 10_000, intervals: [100, 250, 500] }
      )
      .toEqual({
        requestLabel: DISPLAY_LABEL,
        requestMolecule: {
          moleculeId: `translated-cds:${documentId}:${RESIDUE_IDENTITY_LABEL}:1-300:1`,
          moleculeKind: 'translated-cds',
          label: RESIDUE_IDENTITY_LABEL,
        },
        revision: beforeOpen.revision,
        selectedMoleculeIds: beforeOpen.selections.map((selection) => selection.target.moleculeId),
      });
  });
});
