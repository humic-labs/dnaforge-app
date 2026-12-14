import { expect } from '../electron-fixtures';
import type { CodingDnaSelectionSnapshot } from './bridge';
import { MG1655_ATPD_CDS_END, MG1655_ATPG_CDS_END } from './fixtures';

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
