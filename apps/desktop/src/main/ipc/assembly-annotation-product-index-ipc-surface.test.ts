import { describe, expect, it } from 'vitest';

import { deriveAssemblyPrepackedAnnotationSceneDescriptor } from '../../features/sequence/assembly-annotation-product-descriptor';

describe('assembly annotation product index IPC surface', () => {
  it('keeps runtime policy absent from immutable product identity', async () => {
    const input = {
      request: {
        assemblyId: 'grch38',
        workspaceRoot: '/workspace',
        scope: {
          kind: 'viewport-subset' as const,
          placements: [{ chrom: 'chr1', length: 100, annotationCoverage: 'sourced' as const }],
        },
        chromosomes: [{ chrom: 'chr1', sourcePath: '/workspace/chr1.gff3', length: 100 }],
      },
      themeMode: 'light' as const,
      policy: { trackType: 'mRNA', isoformMode: 'canonical' as const, laneLimit: 12 },
    };
    const canonical = await deriveAssemblyPrepackedAnnotationSceneDescriptor(input);
    for (const policy of [
      { isoformMode: 'expanded' as const, laneLimit: 12 },
      { isoformMode: 'canonical' as const, laneLimit: null },
    ]) {
      const descriptor = await deriveAssemblyPrepackedAnnotationSceneDescriptor({
        ...input,
        policy: { ...input.policy, ...policy },
      });
      expect(descriptor).toMatchObject({
        sourceIdentity: canonical.sourceIdentity,
        placementFingerprint: canonical.placementFingerprint,
        datasetContract: canonical.datasetContract,
        artifact: canonical.artifact,
        sceneKey: canonical.sceneKey,
        runtimeCacheKey: canonical.runtimeCacheKey,
      });
      expect(descriptor.request.requestedPolicy).toEqual(policy);
    }
  });
});
