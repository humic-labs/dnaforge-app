import type {
  AssemblySequenceAliases,
  AssemblySequenceRole,
  ChromosomeMorphologyV1,
} from '@waypoint/genome-data';
import type { AssemblyReferenceAssetGenerationByThemeV1 } from '../indexed-genome';
import type {
  ReferenceContentIdentity,
  ReferenceVersionIdentity,
} from '../reference-content-identity';

export interface ReferenceAssemblyImportSource {
  readonly fastaPath: string;
  readonly gffPath?: string;
  readonly sourceSeqId?: string;
  readonly fastaSha256?: string;
  readonly gffSha256?: string;
}

export interface ReferenceAssemblyMember {
  chrom: string;
  readonly displayName?: string;
  readonly lengthBp?: number;
  readonly role?: AssemblySequenceRole;
  readonly aliases?: AssemblySequenceAliases;
  readonly md5?: string;
  readonly circular?: boolean;
  readonly cytobandId?: string;
  readonly morphology?: ChromosomeMorphologyV1;
  readonly importSource?: Readonly<ReferenceAssemblyImportSource>;
  manifest?: Readonly<{
    fastaPath: string;
    faiPath: string;
    gffPath?: string;
    tbiPath?: string;
  }>;
}

export interface ReferenceAssemblyEntry {
  id: string;
  name: string;
  organism: string;
  taxId?: number;
  assembly?: string;
  description: string;
  assetCacheKey: string;
  members: ReadonlyArray<ReferenceAssemblyMember>;
  readonly referenceIdentity?: ReferenceContentIdentity;
  readonly referenceVersionHistory?: readonly ReferenceVersionIdentity[];
  ucscTrackTarget?: Readonly<{ genomeId: string; hubUrl: string }>;
  portableView?: Readonly<{
    generationRoot: string;
    bundleFingerprint: string;
    trackTypes: readonly string[];
    datasetVersion?: string;
    assetGenerationsByTheme?: AssemblyReferenceAssetGenerationByThemeV1;
    searchReady?: boolean;
  }>;
}
