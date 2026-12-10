import { resolveWorkspaceId } from '../../db/workspace-catalog';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { resolveMocloFactoryWorkspaceRoot } from '../design/materialize-design-artifact';
import type { SavedOligoSnapshot } from '../design/saved-primer-links';
import { useDesignStore } from '../design/public/store';
import { describeAssemblyTmContext } from '../../shared/cloning/pcr-settings';
import { primerServices } from '../primers/primer-services';
import { recordPrimers } from '../primers/record-primers';
import { savedOligoSnapshot } from '../primers/saved-oligo-snapshot';
import { assemblyPrimerAnnealing, assemblyPrimerArtifactStem } from './primer-artifacts';
import { createSavedPrimerOligoCommands } from './saved-primer-oligos';

async function readOligo(
  oligoId: string,
  workspaceRoot: string
): Promise<SavedOligoSnapshot | null> {
  const primer = await primerServices.persistence.getPrimer(oligoId);
  if (!primer) return null;
  const read = await primerServices.persistence.readArtifact(primer, workspaceRoot);
  return savedOligoSnapshot(read.artifact);
}

const commands = createSavedPrimerOligoCommands({
  getDesign: (designId) => useDesignStore.getState().designs[designId],
  setSavedPrimerLinks: (designId, links, unverified) =>
    useDesignStore.getState().setSavedPrimerLinks(designId, links, unverified),
  resolveWorkspaceRoot: (design) =>
    resolveMocloFactoryWorkspaceRoot(
      design,
      Object.values(useDesignStore.getState().designs),
      useWorkspaceStore.getState().folders
    ),
  describeTm: (design) => describeAssemblyTmContext(design.pcrPolymerase),
  findOligosByBases: async (bases, workspaceRoot) => {
    const normalized = bases.trim().toUpperCase();
    const workspaceId = await resolveWorkspaceId(workspaceRoot);
    if (workspaceId == null || !normalized) return [];
    const rows = await primerServices.persistence.searchLegacyPrimers({ query: normalized });
    const snapshots: SavedOligoSnapshot[] = [];
    for (const row of rows) {
      if (row.workspaceId !== workspaceId || row.sequence.trim().toUpperCase() !== normalized)
        continue;
      const snapshot = await readOligo(row.id, workspaceRoot);
      if (snapshot) snapshots.push(snapshot);
    }
    return snapshots;
  },
  readOligo,
  saveOligo: async (primer, workspaceRoot) => {
    const result = await recordPrimers({
      primers: [
        {
          name: primer.name,
          sequence: primer.sequence,
          ...(primer.oligo ? { oligo: primer.oligo } : {}),
          annealing: assemblyPrimerAnnealing(primer),
          tm: primer.tm,
          application: 'pcr',
          artifactStem: await assemblyPrimerArtifactStem(primer),
        },
      ],
      workspaceRoot,
      origin: 'assembly',
    });
    const saved = result.recorded[0];
    if (!saved) {
      throw new Error(result.failed[0]?.message ?? `Primer ${primer.name} could not be saved.`);
    }
    return savedOligoSnapshot(saved.artifact);
  },
  restoreBindingSplit: async (oligo, bindingLength, workspaceRoot) => {
    const primer = await primerServices.persistence.getPrimer(oligo.oligoId);
    if (!primer) throw new Error(`Saved oligo ${oligo.catalogNumber} is unavailable.`);
    const read = await primerServices.persistence.readArtifact(primer, workspaceRoot);
    const bases = read.artifact.sequence.bases;
    const saved = await primerServices.persistence.updateArtifactContent({
      artifactPath: read.path,
      workspaceRoot,
      expectedArtifactRevision: read.artifact.artifactRevision,
      acknowledgedLinkedUses: [],
      ...(read.acceptedRevision ? { acceptedRevision: read.acceptedRevision } : {}),
      name: read.artifact.name,
      sequence: bases,
      annealing: {
        pbsSequence: bases.slice(bases.length - bindingLength),
        overhangSequence: bases.slice(0, bases.length - bindingLength),
      },
    });
    return savedOligoSnapshot(saved.artifact);
  },
  now: () => new Date(),
});

export const {
  inspectAssemblyPrimerOligos,
  linkAssemblyPrimerOligos,
  reconcileAssemblyPrimerOligos,
} = commands;
