import { parseIdtOligoNotation } from '@waypoint/scientific-artifacts/shared/primers/oligo-modifications';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyAssemblyWorkbenchCommand,
  createAssemblyWorkbenchViewState,
} from '../junction-workbench/AssemblyWorkbenchReducer';
import { ensureAssemblyWorkbenchIdentity } from './workbench/AssemblyWorkbenchIdentity';
import type { AssemblyWorkbenchCommand } from '../junction-workbench/AssemblyWorkbenchContract';
import {
  assemblyPrimerUses,
  savedPrimerLinkContent,
  type SavedPrimerLink,
} from './saved-primer-links';
import { hydrateDesign, partializeDesigns, useDesignStore } from './store';
import type { DesignRegion, SequenceDesign } from './types';

const LEFT =
  'ATGGCTAGCAAAGGAGAAGAACTTTTCACTGGAGTTGTCCCAATTCTTGTTGAATTAGATGGTGATGTTAATGGGCACAAATTTTCTGTCAGTGGAGAGGGTGAAGGTGATGCTACATACGGAAAGCTTACCCTTAAATTTATTTGCACTACTGGAAAACTACCTGTTCCATGGCCAACACTTGTCACTACTTTCTCTTATGGTGTTCAATGCTTTTCCCGTTATCCGGATCACATGAAACGGC';
const RIGHT =
  'GCATGACTTTTTCAAGAGTGCCATGCCCGAAGGTTATGTACAGGAACGCACTATATCTTTCAAAGATGACGGGAACTACAAGACGCGTGCTGAAGTCAAGTTTGAAGGTGATACCCTTGTTAATCGTATCGAGTTAAAAGGTATTGATTTTAAAGAAGATGGAAACATTCTCGGACACAAACTCGAGTACAACTATAACTCACACAATGTATACATCACGGCAGACAAACAAAAGAATG';

function region(name: string, sequence: string): Omit<DesignRegion, 'id'> {
  return {
    sourceSequenceId: `source-${name}`,
    sourceSequenceName: name,
    sourceStart: 100,
    sourceEnd: 100 + sequence.length,
    sourceLength: 5000,
    sourceIsCircular: true,
    sequence,
    annotations: [],
    sourceType: 'pcr',
  };
}

function stored(designId: string): SequenceDesign {
  return useDesignStore.getState().designs[designId]!;
}

function apply(designId: string, command: AssemblyWorkbenchCommand): void {
  const design = stored(designId);
  const result = applyAssemblyWorkbenchCommand({
    design,
    viewState: createAssemblyWorkbenchViewState(design),
    command,
  });
  expect(result.status === 'applied' ? [] : result.errors).toEqual([]);
  if (result.status !== 'applied') return;
  expect(
    useDesignStore.getState().commitWorkbenchDesign(designId, result.nextDesign, design.version)
  ).toBe(true);
}

function draftedDesign(): string {
  const store = useDesignStore.getState();
  const designId = store.createDesign('Linked primers', 'circular', 'gibson');
  store.addRegion(designId, region('left', LEFT));
  store.addRegion(designId, region('right', RIGHT));
  apply(designId, { type: 'draftAssembly', expectedDesignVersion: stored(designId).version });
  expect(stored(designId).designPrimers).toHaveLength(2);
  return designId;
}

function linksFor(design: SequenceDesign): SavedPrimerLink[] {
  return assemblyPrimerUses(design).map((use, index) => ({
    primerId: use.primerId,
    oligoId: `oligo-${index}`,
    catalogNumber: `P00${index + 1}`,
    oligoName: `Oligo ${index + 1}`,
    artifactRevision: 2,
    sequenceContentHash: `hash-${index}`,
    linkedAtDesignVersion: design.version,
    linkedAt: '2026-11-10T12:00:00.000Z',
    via: 'matched-existing',
    ...savedPrimerLinkContent(use),
  }));
}

describe('saved primer links in the design store', () => {
  beforeEach(() => {
    useDesignStore.setState({ designs: {}, activeDesignId: null, pendingDispatchId: null });
  });

  it('records links without changing the design version and ignores an identical write', () => {
    const designId = draftedDesign();
    const version = stored(designId).version;
    const links = linksFor(stored(designId));

    expect(useDesignStore.getState().setSavedPrimerLinks(designId, links)).toBe(true);
    expect(stored(designId).savedPrimerLinks).toEqual(links);
    expect(stored(designId).version).toBe(version);
    expect(useDesignStore.getState().setSavedPrimerLinks(designId, [...links])).toBe(false);
    expect(useDesignStore.getState().setSavedPrimerLinks('missing', links)).toBe(false);
  });

  it('keeps links through a redraft that reproduces the same primers', () => {
    const designId = draftedDesign();
    const links = linksFor(stored(designId));
    useDesignStore.getState().setSavedPrimerLinks(designId, links);

    apply(designId, { type: 'draftAssembly', expectedDesignVersion: stored(designId).version });

    expect(stored(designId).savedPrimerLinks).toEqual(links);
  });

  it('unlinks a primer in the same write that changes its binding part', () => {
    const designId = draftedDesign();
    const links = linksFor(stored(designId));
    useDesignStore.getState().setSavedPrimerLinks(designId, links);
    const forward = stored(designId).designPrimers[0]!.forward;

    apply(designId, {
      type: 'setPrimerPbsLength',
      primerId: forward.id,
      fragmentIndex: forward.fragmentIndex,
      direction: forward.direction,
      length: forward.pbs.sequence.length + 2,
      expectedDesignVersion: stored(designId).version,
    });

    expect(stored(designId).designPrimers[0]!.forward.sequence).not.toBe(forward.sequence);
    expect(stored(designId).savedPrimerLinks).toEqual(
      links.filter((link) => link.primerId !== forward.id)
    );
  });

  it('unlinks a primer in the same write that changes its tail', () => {
    const designId = draftedDesign();
    const links = linksFor(stored(designId));
    useDesignStore.getState().setSavedPrimerLinks(designId, links);
    const forward = stored(designId).designPrimers[0]!.forward;

    apply(designId, {
      type: 'setPrimerContent',
      designId,
      primerId: forward.id,
      expectedDesignVersion: stored(designId).version,
      overhangSequence: 'acgtacgtacgt',
    });

    expect(stored(designId).savedPrimerLinks).toEqual(
      links.filter((link) => link.primerId !== forward.id)
    );
  });

  it('unlinks a primer whose chemistry changes through a direct store write', () => {
    const designId = draftedDesign();
    const links = linksFor(stored(designId));
    useDesignStore.getState().setSavedPrimerLinks(designId, links);
    const design = stored(designId);
    const reverse = design.designPrimers[1]!.reverse;

    useDesignStore.setState((state) => ({
      designs: {
        ...state.designs,
        [designId]: {
          ...design,
          designPrimers: design.designPrimers.map((pair, index) =>
            index === 1
              ? {
                  ...pair,
                  reverse: {
                    ...pair.reverse,
                    oligo: parseIdtOligoNotation(`/5Phos/${pair.reverse.sequence}`).composition!,
                  },
                }
              : pair
          ),
        },
      },
    }));

    expect(stored(designId).savedPrimerLinks).toEqual(
      links.filter((link) => link.primerId !== reverse.id)
    );
  });

  it('carries a link onto the primer that still has its bases when ids are regenerated', () => {
    const designId = draftedDesign();
    const links = linksFor(stored(designId));
    useDesignStore.getState().setSavedPrimerLinks(designId, links);
    const design = stored(designId);
    const renamed = design.designPrimers.map((pair) => ({
      ...pair,
      forward: { ...pair.forward, id: `${pair.forward.id}:regenerated` },
      reverse: { ...pair.reverse, id: `${pair.reverse.id}:regenerated` },
    }));

    useDesignStore.setState((state) => ({
      designs: { ...state.designs, [designId]: { ...design, designPrimers: renamed } },
    }));

    expect(stored(designId).savedPrimerLinks).toEqual(
      links.map((link) => ({ ...link, primerId: `${link.primerId}:regenerated` }))
    );
  });

  it('keeps the links of untouched primers when a homology edit renames and redraws primers', () => {
    const designId = draftedDesign();
    const drafted = stored(designId);
    const randomIds = drafted.designPrimers.map((pair, index) => ({
      ...pair,
      forward: { ...pair.forward, id: `drafted-forward-${index}` },
      reverse: { ...pair.reverse, id: `drafted-reverse-${index}` },
    }));
    useDesignStore.setState((state) => ({
      designs: { ...state.designs, [designId]: { ...drafted, designPrimers: randomIds } },
    }));
    const links = linksFor(stored(designId));
    useDesignStore.getState().setSavedPrimerLinks(designId, links);
    const before = assemblyPrimerUses(stored(designId));

    const identity = ensureAssemblyWorkbenchIdentity(stored(designId));
    const junction = identity.assemblyWorkbench!.junctions[0]!;
    const homology = identity.homologyRegions.find((item) => item.junctionIndex === junction.slot)!;
    apply(designId, {
      type: 'setHomologyEncoding',
      junctionId: junction.id,
      junctionIndex: junction.slot,
      encoding: {
        onLeft: (homology.encoding?.onLeft ?? 0) + 6,
        onRight: homology.encoding?.onRight ?? 0,
      },
      expectedDesignVersion: stored(designId).version,
    });

    const after = assemblyPrimerUses(stored(designId));
    const kept = stored(designId).savedPrimerLinks ?? [];
    const changedNames = before
      .filter((use, index) => use.sequence !== after[index]?.sequence)
      .map((use) => use.primerName);
    expect(changedNames.length).toBeGreaterThan(0);
    expect(changedNames.length).toBeLessThan(before.length);
    const keptNames = kept.map(
      (link) => after.find((use) => use.primerId === link.primerId)?.primerName
    );
    expect(keptNames.sort()).toEqual(
      before
        .map((use) => use.primerName)
        .filter((name) => !changedNames.includes(name))
        .sort()
    );
  });

  it('drops a reopened link recorded against different primer bases', () => {
    const designId = draftedDesign();
    const links = linksFor(stored(designId));
    useDesignStore.getState().setSavedPrimerLinks(designId, links);
    const persisted = JSON.parse(
      JSON.stringify(partializeDesigns(useDesignStore.getState().designs)[designId])
    ) as SequenceDesign;
    const stale = persisted.savedPrimerLinks![0]!;
    stale.linkedSequence = `GG${stale.linkedSequence}`;

    const reopened = hydrateDesign(persisted);

    expect(reopened.savedPrimerLinks).toEqual(
      links.filter((link) => link.primerId !== stale.primerId)
    );
  });

  it('holds a link saved by an older build aside until it is checked against the library', () => {
    const designId = draftedDesign();
    const links = linksFor(stored(designId));
    useDesignStore.getState().setSavedPrimerLinks(designId, links);
    const persisted = JSON.parse(
      JSON.stringify(partializeDesigns(useDesignStore.getState().designs)[designId])
    ) as SequenceDesign;
    const older = persisted.savedPrimerLinks![0]!;
    for (const key of ['catalogNumber', 'oligoName', 'linkedSequence', 'linkedChemistryKey']) {
      Reflect.deleteProperty(older, key);
    }

    const reopened = hydrateDesign(persisted);

    expect(reopened.savedPrimerLinks).toEqual(links.slice(1));
    expect(reopened.unverifiedSavedPrimerLinks).toEqual([
      { primerId: links[0]!.primerId, oligoId: links[0]!.oligoId, via: 'matched-existing' },
    ]);
  });

  it('persists links and restores them on hydration', () => {
    const designId = draftedDesign();
    const links = linksFor(stored(designId));
    useDesignStore.getState().setSavedPrimerLinks(designId, links);

    const persisted = partializeDesigns(useDesignStore.getState().designs)[designId]!;
    expect(persisted.savedPrimerLinks).toEqual(links);
    const reopened = hydrateDesign(JSON.parse(JSON.stringify(persisted)) as SequenceDesign);
    expect(reopened.savedPrimerLinks).toEqual(links);
    expect(assemblyPrimerUses(reopened).map((use) => use.primerId)).toEqual(
      links.map((link) => link.primerId)
    );
  });
});
