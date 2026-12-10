// @electron-lane linux
import { expect } from './electron-fixtures';
import { FORWARD_LINK, SCOPED_PDB_LINK, thrLTest } from './cross-surface-residue/fixture-base';
import {
  expectSequenceResidueBpRange,
  openSequenceDocument,
  registerHoverBridge,
  registerSelectionBridge,
  resetCrossSurfaceTestPage,
  setStructureHoveredUntilMirrored,
  waitForResidueStore,
} from './cross-surface-residue/bridge';

thrLTest.describe('Cross-surface residue hover SSOT — L3', () => {
  thrLTest.beforeEach(async ({ page }) => {
    await resetCrossSurfaceTestPage(page);
  });

  thrLTest(
    'WorkspaceViewer mounts → residue store registered, externally writable',
    async ({ page, workspace }) => {
      const documentId = await openSequenceDocument(page, workspace.gbFile);

      await waitForResidueStore(page, documentId);

      await page.evaluate(
        (path) =>
          window.__test!.setHoveredResidue(path, {
            structureId: 'placeholder',
            chain: 'A',
            position: 1,
          }),
        documentId
      );
      const snapshot = await page.evaluate(
        (path) => window.__test!.getHoveredResidue(path),
        documentId
      );
      expect(snapshot).toEqual({ structureId: 'placeholder', chain: 'A', position: 1 });
    }
  );

  thrLTest(
    'sequence-side write → bp range translation matches codon-helper ground truth',
    async ({ page, workspace }) => {
      const documentId = await openSequenceDocument(page, workspace.gbFile);

      await page.evaluate((entry) => window.__test!.registerStructureLink(entry), {
        ...FORWARD_LINK,
        sequenceDocumentId: documentId,
      });

      await expectSequenceResidueBpRange(page, {
        entityId: documentId,
        structureId: FORWARD_LINK.structureId,
        position: 1,
        expected: { start: 100, end: 102 },
      });

      await expectSequenceResidueBpRange(page, {
        entityId: documentId,
        structureId: FORWARD_LINK.structureId,
        position: 5,
        expected: { start: 112, end: 114 },
      });

      await page.evaluate((path) => window.__test!.setHoveredResidue(path, null), documentId);
      const rangeNull = await page.evaluate(
        (path) => window.__test!.getResidueLinkBpRange(path),
        documentId
      );
      expect(rangeNull).toBeNull();
    }
  );

  thrLTest(
    'structure-pointer simulant → cross-surface store sees the residue (Slice 1 outbound)',
    async ({ page, workspace }) => {
      const documentId = await openSequenceDocument(page, workspace.gbFile);
      const structureId = FORWARD_LINK.structureId;
      await registerHoverBridge(page, documentId, structureId);

      await setStructureHoveredUntilMirrored(page, {
        structureId,
        entityId: documentId,
        residue: { chain: 'A', position: 7 },
        expected: { structureId, chain: 'A', position: 7 },
      });

      await setStructureHoveredUntilMirrored(page, {
        structureId,
        entityId: documentId,
        residue: null,
        expected: null,
      });

      await setStructureHoveredUntilMirrored(page, {
        structureId,
        entityId: documentId,
        residue: { chain: 'A', position: 999, compId: 'ATP' },
        expected: null,
      });
    }
  );

  thrLTest(
    'sequence-side write → structure3d setHovered fires (Slice 4 inbound)',
    async ({ page, workspace }) => {
      const documentId = await openSequenceDocument(page, workspace.gbFile);
      const structureId = FORWARD_LINK.structureId;
      await registerHoverBridge(page, documentId, structureId);

      await page.evaluate(({ path, key }) => window.__test!.setHoveredResidue(path, key), {
        path: documentId,
        key: { structureId, chain: 'A', position: 12 },
      });

      await expect
        .poll(
          async () =>
            page.evaluate((id) => window.__test!.getStructureInteractionState(id), structureId),
          { timeout: 5_000 }
        )
        .toMatchObject({
          hovered: { chain: 'A', position: 12 },
        });

      await page.evaluate((path) => window.__test!.setHoveredResidue(path, null), documentId);
      await expect
        .poll(
          async () =>
            page.evaluate((id) => window.__test!.getStructureInteractionState(id), structureId),
          { timeout: 5_000 }
        )
        .toMatchObject({
          hovered: null,
        });
    }
  );

  thrLTest(
    'sequence codon hover → scoped PDB residue hover reaches structure3d',
    async ({ page, workspace }) => {
      const documentId = await openSequenceDocument(page, workspace.gbFile);
      const structureId = SCOPED_PDB_LINK.structureId;
      await registerHoverBridge(page, documentId, structureId);
      await page.evaluate((entry) => window.__test!.registerStructureLink(entry), {
        ...SCOPED_PDB_LINK,
        sequenceDocumentId: documentId,
      });

      const result = await page.evaluate(
        ({ path }) =>
          window.__test!.setSequenceCodonHover(path, { start: 112, end: 114, strand: 1 }),
        { path: documentId }
      );
      expect(result).toMatchObject({ ok: true });
      await expect
        .poll(
          async () =>
            page.evaluate((path) => window.__test!.getSequenceCodonHover(path), documentId),
          { timeout: 3_000 }
        )
        .toMatchObject({ start: 112, end: 114, strand: 1, source: 'sequence' });

      const expected = {
        structureId,
        chain: 'H',
        position: 5,
        baseChain: 'B',
        labelAsymId: 'B',
        authAsymId: 'H',
        entityId: '1',
      };
      await expect
        .poll(
          async () => page.evaluate((path) => window.__test!.getHoveredResidue(path), documentId),
          { timeout: 5_000 }
        )
        .toMatchObject(expected);
      await expect
        .poll(
          async () =>
            page.evaluate((id) => window.__test!.getStructureInteractionState(id), structureId),
          { timeout: 5_000 }
        )
        .toMatchObject({
          hovered: {
            chain: 'H',
            position: 5,
            baseChain: 'B',
            labelAsymId: 'B',
            authAsymId: 'H',
            entityId: '1',
          },
        });
    }
  );

  thrLTest(
    'MolStar selection simulant → residue-selection store and coding-DNA projection update',
    async ({ page, workspace }) => {
      const documentId = await openSequenceDocument(page, workspace.gbFile);
      const structureId = FORWARD_LINK.structureId;
      await page.evaluate((entry) => window.__test!.registerStructureLink(entry), {
        ...FORWARD_LINK,
        sequenceDocumentId: documentId,
      });
      await registerSelectionBridge(page, documentId, structureId);

      await page.evaluate(
        ({ id }) => window.__test!.selectStructureResidue(id, { chain: 'A', position: 5 }),
        { id: structureId }
      );

      await expect
        .poll(
          async () =>
            page.evaluate((path) => window.__test!.getSequenceResidueSelections(path), documentId),
          { timeout: 5_000, intervals: [100, 250, 500] }
        )
        .toMatchObject([
          {
            source: { kind: 'structure', id: structureId, surface: 'molstar' },
            target: {
              moleculeId: `translated-cds:${documentId}:thrL:101-163:1`,
              moleculeKind: 'translated-cds',
              coordinateSystem: 'residue',
              intervals: [{ start: 4, end: 4 }],
            },
            mappings: [
              {
                kind: 'coding-dna',
                referenceId: documentId,
                strand: 1,
                intervals: [{ start: 112, end: 114 }],
              },
              {
                kind: 'structure',
                structureId,
                chain: 'A',
                position: 5,
                residueStart: 5,
                residueEnd: 5,
              },
            ],
          },
        ]);
      await expect
        .poll(
          async () =>
            page.evaluate((path) => window.__test!.getSequenceSelectedCodons(path), documentId),
          { timeout: 5_000, intervals: [100, 250, 500] }
        )
        .toEqual([{ start: 112, end: 114, strand: 1 }]);

      await page.evaluate(
        ({ id }) => window.__test!.selectStructureResidue(id, { chain: 'A', position: 5 }, true),
        { id: structureId }
      );
      await expect
        .poll(
          async () =>
            page.evaluate((path) => window.__test!.getSequenceResidueSelections(path), documentId),
          { timeout: 5_000, intervals: [100, 250, 500] }
        )
        .toEqual([]);
    }
  );

  thrLTest(
    'inbound disambiguation: a foreign structureId does NOT stomp our structure',
    async ({ page, workspace }) => {
      const documentId = await openSequenceDocument(page, workspace.gbFile);
      const structureId = FORWARD_LINK.structureId;
      await registerHoverBridge(page, documentId, structureId);

      await page.evaluate(({ id, residue }) => window.__test!.setStructureHovered(id, residue), {
        id: structureId,
        residue: { chain: 'A', position: 5 },
      });
      await expect
        .poll(
          async () =>
            page.evaluate((id) => window.__test!.getStructureInteractionState(id), structureId),
          { timeout: 3_000 }
        )
        .toMatchObject({ hovered: { chain: 'A', position: 5 } });

      await page.evaluate(({ path, key }) => window.__test!.setHoveredResidue(path, key), {
        path: documentId,
        key: { structureId: 'different-structure', chain: 'A', position: 999 },
      });

      // window: wait a beat for any potential effect to (incorrectly)
      await page.waitForTimeout(200);

      const after = await page.evaluate(
        (id) => window.__test!.getStructureInteractionState(id),
        structureId
      );
      expect(after?.hovered).toEqual({ chain: 'A', position: 5 });
    }
  );
});
