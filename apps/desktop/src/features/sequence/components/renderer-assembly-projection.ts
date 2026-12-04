import { useMemo, useRef } from 'react';
import type { ChromosomeMorphologyV1, GenomeAssembly } from '@waypoint/genome-data';
import { buildAssembly, type Assembly, type Chromosome } from '@waypoint/genome-renderer';

import { chromosomeForChrom } from '../tracks/cytobands';

export function projectGenomeAssemblyToRendererAssembly(assembly: GenomeAssembly): Assembly {
  const chromosomes: Chromosome[] = assembly.chromosomes.map((sequence) => {
    const registered = sequence.cytobandId ? chromosomeForChrom(sequence.cytobandId) : null;
    const registeredMatches = registered?.length === sequence.length;
    return {
      id: sequence.chrom,
      displayName: sequence.displayName,
      length: sequence.length,
      cytobands: registeredMatches ? registered.cytobands : [],
      morphology: rendererMorphology(sequence),
    };
  });
  return buildAssembly(assembly.assemblyId, assembly.displayName, chromosomes);
}

function rendererMorphology(
  sequence: GenomeAssembly['chromosomes'][number]
): ChromosomeMorphologyV1 {
  if (
    (sequence.role !== undefined && sequence.role !== 'assembled-molecule') ||
    sequence.circular === true
  ) {
    return { kind: 'generic-contig', reason: 'ineligible-member' };
  }
  const morphology = sequence.morphology;
  if (!morphology) return { kind: 'generic-contig', reason: 'missing-semantics' };
  if (morphology.kind === 'localized-boundary') {
    const { positionBp, topology } = morphology;
    if (
      !Number.isSafeInteger(positionBp) ||
      positionBp < 0 ||
      positionBp > sequence.length ||
      (topology === 'internal' && (positionBp === 0 || positionBp === sequence.length)) ||
      (topology === 'terminal-start' && positionBp !== 0) ||
      (topology === 'terminal-end' && positionBp !== sequence.length)
    ) {
      return { kind: 'generic-contig', reason: 'ambiguous-evidence' };
    }
    return morphology;
  }
  if (morphology.kind !== 'localized') return morphology;
  const { startBp, endBp } = morphology.interval;
  if (
    !Number.isSafeInteger(startBp) ||
    !Number.isSafeInteger(endBp) ||
    startBp < 0 ||
    endBp <= startBp ||
    endBp > sequence.length
  ) {
    return { kind: 'generic-contig', reason: 'ambiguous-evidence' };
  }
  return morphology;
}

export function resolveRendererAssembly(
  assemblyChromIds: ReadonlyArray<string> | undefined,
  assemblyDefinition: GenomeAssembly | undefined
): Assembly | null {
  if (!assemblyChromIds || assemblyChromIds.length < 1) return null;

  if (assemblyDefinition) {
    const definitionChromIds = assemblyDefinition.chromosomes.map((sequence) => sequence.chrom);
    if (
      definitionChromIds.length !== assemblyChromIds.length ||
      definitionChromIds.some((id, index) => id !== assemblyChromIds[index])
    ) {
      return null;
    }
    return projectGenomeAssemblyToRendererAssembly(assemblyDefinition);
  }

  const registered = assemblyChromIds
    .map((id) => chromosomeForChrom(id))
    .filter((chromosome): chromosome is Chromosome => chromosome != null);
  if (registered.length !== assemblyChromIds.length) return null;
  return buildAssembly(assemblyChromIds.join('+'), assemblyChromIds.join(', '), registered);
}

export function useRendererAssembly(
  assemblyChromIds: ReadonlyArray<string> | undefined,
  assemblyDefinition: GenomeAssembly | undefined
): Assembly | null {
  const resolved = useMemo(
    () => resolveRendererAssembly(assemblyChromIds, assemblyDefinition),
    [assemblyChromIds, assemblyDefinition]
  );
  const stable = useRef(resolved);
  if (!sameRendererAssembly(stable.current, resolved)) stable.current = resolved;
  return stable.current;
}

export function sameRendererAssembly(left: Assembly | null, right: Assembly | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.id === right.id &&
    left.displayName === right.displayName &&
    left.totalLengthBp === right.totalLengthBp &&
    left.chromosomes.length === right.chromosomes.length &&
    left.chromosomes.every((placement, index) => {
      const other = right.chromosomes[index];
      return (
        placement.globalStartBp === other.globalStartBp &&
        placement.globalEndBp === other.globalEndBp &&
        placement.chromosome.id === other.chromosome.id &&
        placement.chromosome.displayName === other.chromosome.displayName &&
        placement.chromosome.length === other.chromosome.length &&
        samePlainData(placement.chromosome.cytobands, other.chromosome.cytobands) &&
        samePlainData(placement.chromosome.morphology, other.chromosome.morphology)
      );
    })
  );
}

function samePlainData(left: unknown, right: unknown): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}
