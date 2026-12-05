import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import {
  assemblyAnnotationSceneScopeForRequest,
  type AssemblyAnnotationRasterReadRequestV2,
  type AssemblyOverviewChromInput,
} from '../../shared/indexed-genome';
import { deriveAssemblyPrepackedAnnotationSceneDescriptor } from '../../features/sequence/components/useAssemblyPrepackedAnnotationSceneCache';
import { readAssemblyAnnotationRasterCacheV2 } from './assembly-overview-texture-cache';
import { isMissingOrGitLfsPointerFixture } from '../../test/fixture-availability';

const GENERATED_GRCH38_WORKSPACE_ROOT = resolve(__dirname, '../../../../../test-fixtures');
const GENERATED_GRCH38_ARTIFACT_DIR = resolve(
  GENERATED_GRCH38_WORKSPACE_ROOT,
  '.waypoint/genome-index/assembly-overview'
);
const GENERATED_GRCH38_SOURCE_MANIFEST_FILE =
  'grch38-f364add98d1dae8d4ebfba37-45dfcf8970dca3fe7cfb.annotation-raster.v2.json';
const GENERATED_GRCH38_SOURCE_MANIFEST_PATH = resolve(
  GENERATED_GRCH38_ARTIFACT_DIR,
  GENERATED_GRCH38_SOURCE_MANIFEST_FILE
);

const GENERATED_GRCH38_EXPANDED_12_UNAVAILABLE = isMissingOrGitLfsPointerFixture(
  GENERATED_GRCH38_SOURCE_MANIFEST_PATH
);
const itGeneratedGrch38 = GENERATED_GRCH38_EXPANDED_12_UNAVAILABLE ? it.skip : it;

describe('assembly annotation-raster V2 product surface', () => {
  itGeneratedGrch38(
    'admits the real full-GRCh38 expanded/12 projection with the production request identity',
    async () => {
      const workspaceRoot = GENERATED_GRCH38_WORKSPACE_ROOT;
      const artifactDir = GENERATED_GRCH38_ARTIFACT_DIR;
      const sourceManifestFile = GENERATED_GRCH38_SOURCE_MANIFEST_FILE;
      const sourceManifest = JSON.parse(
        readFileSync(resolve(artifactDir, sourceManifestFile), 'utf8')
      ) as { placementSignature: string };
      const chromosomes: AssemblyOverviewChromInput[] = sourceManifest.placementSignature
        .split('\n')
        .slice(2)
        .map((line) => {
          const [, chrom, , , lengthText] = line.split('|');
          const length = Number(lengthText);
          return {
            chrom,
            length,
            sourcePath: resolve(workspaceRoot, 'sources/ncbi-gff3', `${chrom}.gff3.gz`),
          };
        });
      const sourceRequest = {
        assemblyId: 'grch38',
        workspaceRoot,
        chromosomes,
        scope: assemblyAnnotationSceneScopeForRequest('complete-assembly', chromosomes),
      };
      const descriptor = await deriveAssemblyPrepackedAnnotationSceneDescriptor({
        request: sourceRequest,
        themeMode: 'light',
        policy: { trackType: 'mRNA', isoformMode: 'expanded', laneLimit: 12 },
      });
      const request: AssemblyAnnotationRasterReadRequestV2 = {
        assemblyId: sourceRequest.assemblyId,
        workspaceRoot,
        chromosomes,
        datasetContract: descriptor.datasetContract,
        genomeIdentity: descriptor.sourceIdentity,
        trackType: 'mRNA',
        isoformMode: 'expanded',
        themeMode: 'light',
        laneLimit: 12,
      };

      const result = await readAssemblyAnnotationRasterCacheV2(request, {
        assertSafePath: async () => undefined,
      });

      expect(descriptor.datasetContract.sourceSha256).toBe(
        'd2dab109aa66a64ef1ba10108ed020a1018669790bbf219bc30b4848fa19d1b8'
      );
      expect(result).not.toBeNull();
      expect(result?.manifest.rasterVariant).toMatchObject({
        trackType: 'mRNA',
        isoformMode: 'expanded',
        themeMode: 'light',
      });
      expect(result?.manifest.laneProjection).toMatchObject({
        laneLimit: 12,
        sourceMaxAnnotationLane: 367,
        presentedHeightPx: 192,
      });
      expect(result?.manifest.semanticReceipt).toMatchObject({
        genomeIdentity: descriptor.sourceIdentity,
        sourceFingerprint: '0346032526ec1ea6ac0a0b27',
        laneLimit: null,
        maxAnnotationLane: 367,
      });
      expect(result?.pngBase64.length).toBeGreaterThan(10_000_000);
    }
  );
});
