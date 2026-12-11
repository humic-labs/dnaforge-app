import { expect } from '../electron-fixtures';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';
import type { CodingDnaSelectionSnapshot, StructureHoverResidue } from './bridge';
import {
  ATPD_6OQR_MULTIMER_STRUCTURE_ID,
  ATPD_6OQR_MULTIMER_STRUCTURE_KEY,
  MG1655_ATPD_CDS_END,
  MG1655_ATPG_CDS_END,
} from './fixtures';

export function atpGReverseCodonForResidueIndex(residueIndex: number): CodingDnaSelectionSnapshot {
  return {
    start: MG1655_ATPG_CDS_END - 1 - residueIndex * 3 - 2,
    end: MG1655_ATPG_CDS_END - 1 - residueIndex * 3,
    strand: -1,
  };
}

export function atpDReverseCodonForResidueIndex(residueIndex: number): CodingDnaSelectionSnapshot {
  return {
    start: MG1655_ATPD_CDS_END - 1 - residueIndex * 3 - 2,
    end: MG1655_ATPD_CDS_END - 1 - residueIndex * 3,
    strand: -1,
  };
}

export async function getLiveStructureLink(
  page: import('playwright').Page,
  structureId: string
): Promise<any> {
  return expect
    .poll(
      async () =>
        page.evaluate(async (id) => {
          const links = await window.__test!.getStructureLinksForTest();
          return (
            (links as any)[id] ??
            Object.values(links).find((link: any) => link?.structureId === id) ??
            null
          );
        }, structureId),
      { timeout: 10_000, intervals: [100, 250, 500] }
    )
    .not.toBeNull()
    .then(() =>
      page.evaluate(async (id) => {
        const links = await window.__test!.getStructureLinksForTest();
        return (
          (links as any)[id] ??
          Object.values(links).find((link: any) => link?.structureId === id) ??
          null
        );
      }, structureId)
    );
}

export async function residueIndexForLiveStructureResidue(
  page: import('playwright').Page,
  structureId: string,
  residue: {
    chain: string;
    position: number;
    authAsymId?: string;
    labelAsymId?: string;
    entityId?: string;
  }
): Promise<number> {
  const link = await getLiveStructureLink(page, structureId);
  const targets = link.residueTargets?.length
    ? link.residueTargets
    : link.residueTarget
      ? [link.residueTarget]
      : [];
  const scopedTarget = targets.find(
    (candidate: any) =>
      candidate.chain === residue.chain &&
      (!residue.authAsymId || candidate.authAsymId === residue.authAsymId) &&
      (!residue.labelAsymId || candidate.labelAsymId === residue.labelAsymId) &&
      (!residue.entityId || candidate.entityId === residue.entityId)
  );
  const target =
    scopedTarget ??
    (!residue.authAsymId && !residue.labelAsymId && !residue.entityId
      ? (() => {
          const candidates = targets.filter(
            (candidate: any) =>
              candidate.chain === residue.chain &&
              candidate.residues?.some((entry: any) => entry.position === residue.position)
          );
          return candidates.length === 1 ? candidates[0] : undefined;
        })()
      : undefined);
  const mapped = target?.residues?.find((entry: any) => entry.position === residue.position);
  if (mapped?.residueIndex === undefined) {
    throw new Error(
      `No explicit live residue map for ${JSON.stringify(residue)} in ${JSON.stringify(target)}`
    );
  }
  return mapped.residueIndex;
}

export async function liveStructureResiduesForResidueIndex(
  page: import('playwright').Page,
  structureId: string,
  residueIndex: number,
  authAsymIds?: string[]
): Promise<
  Array<{
    chain: string;
    position: number;
    authAsymId: string;
    labelAsymId: string;
    entityId: string;
  }>
> {
  const expectedAuths = new Set(authAsymIds ?? []);
  const link = await getLiveStructureLink(page, structureId);
  const targets = link.residueTargets?.length
    ? link.residueTargets
    : link.residueTarget
      ? [link.residueTarget]
      : [];
  return targets
    .map((target: any) => {
      const mappedPosition = target.residues?.find(
        (entry: any) => entry.residueIndex === residueIndex
      )?.position;
      if (target.residues !== undefined && mappedPosition === undefined) return null;
      return {
        chain: target.chain ?? '',
        position: mappedPosition ?? residueIndex + 1,
        authAsymId: target.authAsymId ?? '',
        labelAsymId: target.labelAsymId ?? '',
        entityId: target.entityId ?? '',
      };
    })
    .filter((target: any): target is NonNullable<typeof target> => target !== null)
    .filter(
      (target: any) => target.chain && (!expectedAuths.size || expectedAuths.has(target.authAsymId))
    );
}

export function residueIndexForCodingDnaCodon(
  link: { cdsStart: number; cdsEnd: number; strand: 1 | -1 },
  codon: CodingDnaSelectionSnapshot
): number {
  if (link.strand === 1) return Math.floor((codon.start - link.cdsStart) / 3);
  return Math.floor((link.cdsEnd - codon.end) / 3);
}

export async function resetAtpDMultimerSelection(page: import('playwright').Page, documentId: string) {
  await expect
    .poll(
      async () => {
        const targets = await Promise.all(
          [0, 1, 2].map((residueIndex) =>
            liveStructureResiduesForResidueIndex(
              page,
              ATPD_6OQR_MULTIMER_STRUCTURE_ID,
              residueIndex,
              ['D', 'E', 'F']
            )
          )
        );
        return targets.map((entries) =>
          entries
            .map((entry) => ({
              authAsymId: entry.authAsymId,
              labelAsymId: entry.labelAsymId,
              position: entry.position,
            }))
            .sort((left, right) => left.authAsymId.localeCompare(right.authAsymId))
        );
      },
      { timeout: 10_000, intervals: [100, 250, 500] }
    )
    .toEqual([
      [
        { authAsymId: 'D', labelAsymId: 'J', position: 0 },
        { authAsymId: 'E', labelAsymId: 'I', position: 0 },
      ],
      [
        { authAsymId: 'D', labelAsymId: 'J', position: 1 },
        { authAsymId: 'E', labelAsymId: 'I', position: 1 },
      ],
      [
        { authAsymId: 'D', labelAsymId: 'J', position: 2 },
        { authAsymId: 'E', labelAsymId: 'I', position: 2 },
        { authAsymId: 'F', labelAsymId: 'H', position: 2 },
      ],
    ]);

  await page.evaluate(
    (path) => window.__test!.setSequenceResidueSelections(path, []),
    documentId
  );
  await page.evaluate(() => {
    delete (window as unknown as DesktopTestWindow)
      .__WAYPOINT_STRUCTURE_SELECTION_HIGHLIGHT__;
  });
  await expect
    .poll(
      async () =>
        page.evaluate((path) => window.__test!.getSequenceSelectedCodons(path), documentId),
      { timeout: 10_000, intervals: [100, 250, 500] }
    )
    .toEqual([]);
  await expect
    .poll(
      async () => {
        const state = await page.evaluate(
          (structureId) => window.__test!.getStructureInteractionState(structureId),
          ATPD_6OQR_MULTIMER_STRUCTURE_ID
        );
        return state
          ? { selectedCount: state.selectedCount, selected: state.selected }
          : { selectedCount: 0, selected: [] };
      },
      { timeout: 10_000, intervals: [100, 250, 500] }
    )
    .toEqual({ selectedCount: 0, selected: [] });
  await expect
    .poll(
      async () =>
        page.evaluate(
          (structureId) =>
            window.__test!.getStructureDrawerSelectedResidueDomForTest(structureId),
          ATPD_6OQR_MULTIMER_STRUCTURE_ID
        ),
      { timeout: 10_000, intervals: [100, 250, 500] }
    )
    .toEqual([]);
  await expect
    .poll(
      async () => {
        const readback = await page.evaluate(
          (key) => window.__test!.getActiveMolstarSelectedResiduesForTest(key),
          ATPD_6OQR_MULTIMER_STRUCTURE_KEY
        );
        if (!readback.ok) return readback;
        return readback.residues;
      },
      { timeout: 10_000, intervals: [100, 250, 500] }
    )
    .toEqual([]);
}

export async function expectAtpDInteractionSelection(
  page: import('playwright').Page,
  residues: NonNullable<StructureHoverResidue>[]
) {
  await expect
    .poll(
      async () => {
        const state = await page.evaluate(
          (structureId) => window.__test!.getStructureInteractionState(structureId),
          ATPD_6OQR_MULTIMER_STRUCTURE_ID
        );
        return (
          state?.selected
            .map((residue) => ({
              chain: residue.chain,
              authAsymId: residue.authAsymId,
              labelAsymId: residue.labelAsymId,
              entityId: residue.entityId,
              position: residue.position,
            }))
            .sort(
              (left, right) =>
                String(left.authAsymId ?? '').localeCompare(String(right.authAsymId ?? '')) ||
                left.position - right.position
            ) ?? null
        );
      },
      { timeout: 10_000, intervals: [100, 250, 500] }
    )
    .toEqual(
      residues
        .map((residue) => ({
          chain: residue.chain,
          authAsymId: residue.authAsymId,
          labelAsymId: residue.labelAsymId,
          entityId: residue.entityId,
          position: residue.position,
        }))
        .sort(
          (left, right) =>
            String(left.authAsymId ?? '').localeCompare(String(right.authAsymId ?? '')) ||
            left.position - right.position
        )
    );
}
