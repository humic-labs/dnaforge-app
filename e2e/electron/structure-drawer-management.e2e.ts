// @electron-lane linux
import type { Page } from '@playwright/test';
import { resolveSequenceGeneticCode, type AnnotatedSequence } from '@waypoint/sequence-utils';
import { deriveStructureProteinFromCds } from '../../apps/desktop/src/features/structure-drawer/api/structure-protein';
import { sequenceDisplayName } from '../../apps/desktop/src/shared/sequence-presentation';
import { basename } from 'path';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { currentFixtureSequenceBinding } from './helpers/sequence-save-fixture';
import { findVisibleCdsAnnotationTarget } from './cross-surface-residue/viewport';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

async function translatableCodingFeatures(page: Page, sequenceDocumentId: string) {
  const sequence = (await page.evaluate(
    (id) => (window.__test as any)!.getSequenceStore().sequences[id] ?? null,
    sequenceDocumentId
  )) as AnnotatedSequence | null;
  if (!sequence) return [];
  const sequenceGeneticCode = resolveSequenceGeneticCode(sequence).code;
  return (sequence.annotations ?? []).flatMap((annotation) => {
    const derivation = deriveStructureProteinFromCds(annotation, sequence.sequence, {
      circular: !!sequence.circular,
      sequenceGeneticCode,
    });
    return derivation && derivation.protein.length > 0 && !derivation.protein.endsWith('*')
      ? [{ ...annotation, translation: derivation.protein }]
      : [];
  });
}

test.describe('structure drawer — per-tab exclusivity', () => {
  let documentId: string;

  test.beforeEach(async ({ page, workspace }) => {
    const fileName = basename(workspace.gbFile);
    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10_000,
    });
    documentId = (await currentFixtureSequenceBinding(page, workspace.dir, workspace.gbFile))
      .entity_id;
    await expect(page.getByTestId('sequence-loaded')).toHaveAttribute(
      'data-document-id',
      documentId
    );
    await page.evaluate(() => window.__test!.setStructureDrawerResolverResultForTest(null));
  });

  test('opening a different drawer switches away from the structure drawer (no occlusion)', async ({
    page,
  }) => {
    await page.evaluate(
      ({ entityId }) =>
        window.__test!.openStructureDrawer({
          translation: 'MSTNPKPQRKATRSTRKV',
          hints: {},
          entityId,
        }),
      { entityId: documentId }
    );
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible({
      timeout: 5_000,
    });

    await page.getByTestId('toolbar-auto-annotate').click();

    await expect(page.locator('[data-testid="add-annotation-button"]')).toBeVisible({
      timeout: 5_000,
    });
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeHidden();

    await page.evaluate(
      ({ entityId }) =>
        window.__test!.openStructureDrawer({
          translation: 'MSTNPKPQRKATRSTRKV',
          hints: {},
          entityId,
        }),
      { entityId: documentId }
    );
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible({
      timeout: 5_000,
    });
    await expect(page.locator('[data-testid="add-annotation-button"]')).toBeHidden();
  });

  test('the structure drawer gets its own toolbar icon that toggles the same resolved structure', async ({
    page,
  }) => {
    await expect(page.getByTestId('toolbar-structure')).toBeVisible();
    await expect(page.getByTestId('toolbar-structure')).toBeDisabled();

    await page.evaluate(
      ({ entityId }) =>
        window.__test!.openStructureDrawer({
          translation: 'MSTNPKPQRKATRSTRKV',
          hints: {},
          entityId,
        }),
      { entityId: documentId }
    );
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible({
      timeout: 5_000,
    });

    const structureToggle = page.getByTestId('toolbar-structure');
    await expect(structureToggle).toBeVisible();
    await expect(structureToggle).not.toBeDisabled();
    await expect(structureToggle).toHaveAttribute('data-active', 'true');

    // global store must still hold the already-resolved structure (no
    await page.getByTestId('toolbar-primers').click();
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeHidden();
    await expect(structureToggle).toHaveAttribute('data-active', 'false');
    await expect(structureToggle).not.toBeDisabled();

    await structureToggle.click();
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible();
    await expect
      .poll(async () => page.evaluate(() => window.__test!.getStructureDrawerState().status))
      .toBe('no_match');

    await structureToggle.click();
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeHidden();
    await expect(structureToggle).toHaveAttribute('data-active', 'false');
  });

  test('a structure resolution for a DIFFERENT file does not auto-open this tab (cross-file guard)', async ({
    page,
  }) => {
    await page.evaluate(() =>
      window.__test!.openStructureDrawer({
        translation: 'MSTNPKPQRKATRSTRKV',
        hints: {},
        entityId: 'unrelated-sequence-document',
      })
    );

    await expect
      .poll(async () => page.evaluate(() => window.__test!.getStructureDrawerState().status))
      .toBe('no_match');
    await expect(page.locator('[data-testid="structure-drawer-content"]')).not.toBeAttached();
    await expect(page.getByTestId('toolbar-structure')).toBeVisible();
    await expect(page.getByTestId('toolbar-structure')).toBeDisabled();
  });

  test('a real (delayed) resolution completing after the user switches away does not yank the drawer back to structure', async ({
    page,
  }) => {
    await page.evaluate(() => window.__test!.setStructureDrawerResolverResultForTest(null, 1500));

    await page.evaluate(
      ({ entityId }) => {
        void window.__test!.openStructureDrawer({
          translation: 'MSTNPKPQRKATRSTRKV-DELAYED',
          hints: {},
          entityId,
        });
      },
      { entityId: documentId }
    );
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible({
      timeout: 5_000,
    });
    await expect
      .poll(async () => page.evaluate(() => window.__test!.getStructureDrawerState().status))
      .toBe('resolving');

    await page.getByTestId('toolbar-auto-annotate').click();
    await expect(page.locator('[data-testid="add-annotation-button"]')).toBeVisible({
      timeout: 5_000,
    });
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeHidden();

    await expect
      .poll(async () => page.evaluate(() => window.__test!.getStructureDrawerState().status), {
        timeout: 5_000,
      })
      .toBe('no_match');
    await expect(page.locator('[data-testid="add-annotation-button"]')).toBeVisible();
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeHidden();
  });

  test('explicitly closing the structure drawer survives an ordinary tab switch and back', async ({
    page,
    workspace,
  }) => {
    await page.evaluate(
      ({ entityId }) =>
        window.__test!.openStructureDrawer({
          translation: 'MSTNPKPQRKATRSTRKV',
          hints: {},
          entityId,
        }),
      { entityId: documentId }
    );
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible({
      timeout: 5_000,
    });

    await page.getByTestId('toolbar-structure').click();
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeHidden();

    await page.evaluate(() => window.__test!.openChatTab());
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeHidden();

    const fileName = basename(workspace.gbFile);
    await page.locator(`[role="tab"][data-tab-label="${sequenceDisplayName(fileName)}"]`).click();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10_000,
    });

    await expect(page.locator('[data-testid="structure-drawer-content"]')).not.toBeAttached();
    const reactivatedToggle = page.getByTestId('toolbar-structure');
    await expect(reactivatedToggle).toHaveAttribute('data-active', 'false');
    await expect(reactivatedToggle).not.toBeDisabled();
  });

  test('the toolbar icon stays reachable when a different tab/agent request steals the global singleton mid-display', async ({
    page,
  }) => {
    await page.evaluate(
      ({ entityId }) =>
        window.__test!.openStructureDrawer({
          translation: 'MSTNPKPQRKATRSTRKV',
          hints: {},
          entityId,
        }),
      { entityId: documentId }
    );
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible({
      timeout: 5_000,
    });
    const structureToggle = page.getByTestId('toolbar-structure');
    await expect(structureToggle).toHaveAttribute('data-active', 'true');

    await page.evaluate(() =>
      window.__test!.openStructureDrawer({
        translation: 'MSTNPKPQRKATRSTRKV',
        hints: {},
        entityId: 'other-sequence-document',
      })
    );
    await expect
      .poll(async () =>
        page.evaluate(() => window.__test!.getStructureDrawerState().request?.entityId)
      )
      .toBe('other-sequence-document');

    await expect(structureToggle).toBeVisible();
    await expect(structureToggle).not.toBeDisabled();
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible();

    await structureToggle.click();
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeHidden();
    await expect(page.getByTestId('toolbar-structure')).toBeDisabled();
  });

  test('a structure resolved for this tab entirely while inactive does not auto-open, but does surface the toolbar icon on reactivation', async ({
    page,
    workspace,
  }) => {
    await page.evaluate(() => window.__test!.openChatTab());
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeHidden();

    await page.evaluate(
      ({ entityId }) => {
        void window.__test!.openStructureDrawer({
          translation: 'MSTNPKPQRKATRSTRKV',
          hints: {},
          entityId,
        });
      },
      { entityId: documentId }
    );
    await expect
      .poll(async () => page.evaluate(() => window.__test!.getStructureDrawerState().status))
      .toBe('no_match');

    const fileName = basename(workspace.gbFile);
    await page.locator(`[role="tab"][data-tab-label="${sequenceDisplayName(fileName)}"]`).click();
    await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
      timeout: 10_000,
    });

    await expect(page.locator('[data-testid="structure-drawer-content"]')).not.toBeAttached();
    const structureToggle = page.getByTestId('toolbar-structure');
    await expect(structureToggle).toBeVisible();
    await expect(structureToggle).not.toBeDisabled();
    await expect(structureToggle).toHaveAttribute('data-active', 'false');
  });

  test('a real canvas selection over a CDS enables the toolbar icon and resolves THAT gene, winning over a stale already-associated structure', async ({
    page,
  }) => {
    //    global store directly via `__test.openStructureDrawer`, bypassing
    const [cds] = await translatableCodingFeatures(page, documentId);
    if (!cds) throw new Error('Expected the default fixture to contain a translatable CDS');

    await page.evaluate(
      ({ entityId }) =>
        window.__test!.openStructureDrawer({
          translation: 'MSTNPKPQRKATRSTRKV-STALE-GENE-A',
          hints: {},
          entityId,
        }),
      { entityId: documentId }
    );
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible({
      timeout: 5_000,
    });

    await page.getByTestId('toolbar-auto-annotate').click();
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeHidden();

    await page.evaluate(
      ({ sequenceDocumentId, start, end }) => {
        window.__test!.sequenceSelection![sequenceDocumentId].setSelection({
          kind: 'range',
          start: start - 1,
          end: end - 1,
          wraps: false,
        });
      },
      { sequenceDocumentId: documentId, start: cds.start, end: cds.end }
    );

    const structureToggle = page.getByTestId('toolbar-structure');
    await expect(structureToggle).not.toBeDisabled();

    await structureToggle.click();

    const normalizedExpected = cds.translation.replace(/\s+/g, '').toUpperCase().replace(/\*$/, '');
    await expect
      .poll(async () =>
        page.evaluate(() => window.__test!.getStructureDrawerState().request?.translation)
      )
      .toBe(normalizedExpected);
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible();
  });

  test('clicking an annotation (single-click select, not a drag) enables the toolbar icon, and deselecting disables it again', async ({
    page,
  }) => {
    const [found] = await translatableCodingFeatures(page, documentId);
    const cds = found
      ? {
          type: found.type,
          name: found.name,
          start: found.start,
          end: found.end,
          direction: found.direction,
        }
      : null;
    if (!cds) throw new Error('Expected the default fixture to contain a translatable CDS');

    const structureToggle = page.getByTestId('toolbar-structure');
    await expect(structureToggle).toBeDisabled();

    await page.evaluate(
      ({ sequenceDocumentId, identity }) => {
        (window.__test as any)!._selectAnnotationInViewer[sequenceDocumentId](identity);
      },
      { sequenceDocumentId: documentId, identity: cds }
    );
    await expect(structureToggle).not.toBeDisabled();

    await page.evaluate(
      ({ sequenceDocumentId }) => {
        (window.__test as any)!._selectAnnotationInViewer[sequenceDocumentId](null);
      },
      { sequenceDocumentId: documentId }
    );
    await expect(structureToggle).toBeDisabled();
  });

  test('a REAL mouse click on a CDS in the canvas enables the toolbar icon (full chain, no test bridge)', async ({
    page,
  }) => {
    const cds = (await translatableCodingFeatures(page, documentId)).find(
      (feature) => feature.name
    );
    if (!cds) throw new Error('Expected the default fixture to contain a named, translatable CDS');

    await page.evaluate((position) => {
      (
        window as unknown as DesktopTestWindow
      ).__sequenceViewerDiagnostics?.scrollToBiologicalPosition?.(position);
    }, cds.start);

    const target = await findVisibleCdsAnnotationTarget(page, cds.name);

    const structureToggle = page.getByTestId('toolbar-structure');
    await expect(structureToggle).toBeDisabled();

    await page.getByTestId('sequence-canvas-interactive').click({
      position: { x: target.localX, y: target.localY },
    });

    await expect(structureToggle).not.toBeDisabled();

    await structureToggle.click();
    await expect
      .poll(async () => page.evaluate(() => window.__test!.getStructureDrawerState().status))
      .not.toBe('idle');
    await expect(page.locator('[data-testid="structure-drawer-content"]')).toBeVisible();
  });

  test('a drag-range after a click correctly replaces the click target (no stale identity)', async ({
    page,
  }) => {
    const cdsList = (await translatableCodingFeatures(page, documentId)).filter(
      (feature) => feature.name
    );
    if (cdsList.length < 2) {
      throw new Error(
        'Expected the default fixture to contain at least 2 distinct translatable CDS features'
      );
    }
    const [geneA, geneB] = cdsList;
    const normalize = (s: string) => s.replace(/\s+/g, '').toUpperCase().replace(/\*$/, '');

    await page.evaluate((position) => {
      (
        window as unknown as DesktopTestWindow
      ).__sequenceViewerDiagnostics?.scrollToBiologicalPosition?.(position);
    }, geneA.start);
    const targetA = await findVisibleCdsAnnotationTarget(page, geneA.name);
    await page.getByTestId('sequence-canvas-interactive').click({
      position: { x: targetA.localX, y: targetA.localY },
    });

    const structureToggle = page.getByTestId('toolbar-structure');
    await expect(structureToggle).not.toBeDisabled();

    await page.evaluate(
      ({ sequenceDocumentId, start, end }) => {
        (window.__test as any)!.sequenceSelection[sequenceDocumentId].setSelection({
          kind: 'range',
          start: start - 1,
          end: end - 1,
          wraps: false,
        });
      },
      { sequenceDocumentId: documentId, start: geneB.start, end: geneB.end }
    );

    await expect(structureToggle).not.toBeDisabled();
    await structureToggle.click();

    await expect
      .poll(async () =>
        page.evaluate(() => window.__test!.getStructureDrawerState().request?.translation)
      )
      .toBe(normalize(geneB.translation));
    const resolvedTranslation = await page.evaluate(
      () => window.__test!.getStructureDrawerState().request?.translation
    );
    expect(resolvedTranslation).not.toBe(normalize(geneA.translation));
  });
});
