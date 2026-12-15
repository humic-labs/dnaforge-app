import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import type { AppScenario } from '../../../apps/desktop/src/test/scenarios/types';
import type {
  DesignAnnotation,
  DesignRegion,
  SequenceDesign,
} from '../../../apps/desktop/src/features/design/types';
import { computeDraftAssembly } from '../../../apps/desktop/src/features/design/algorithms/draft-assembly';

const FIXTURES_DIR = resolve(__dirname, '../../../test-fixtures');
export const DESIGN_ID = 'junction-workbench-design';
export const SEQUENCE_VIEWER_1D_PX_PER_BASE = 8;
const SOURCE_DOCUMENT_ID = 'fixture:sequence:junction-workbench:puc19';
const SOURCE_PATH = '/workspace/cache-only-puc19.gb';

export type WorkbenchFixtureVariant =
  | 'gibson-2region'
  | 'gibson-2region-spacer'
  | 'gibson-rd-pcr-spacer'
  | 'gibson-pcr-rd-spacer'
  | 'gibson-3region'
  | 'nebuilder'
  | 'goldengate-2region'
  | 'goldengate-2region-spacer'
  | 'goldengate-stress'
  | 'stress';

export const ALL_VARIANTS: readonly WorkbenchFixtureVariant[] = [
  'gibson-2region',
  'gibson-2region-spacer',
  'gibson-rd-pcr-spacer',
  'gibson-pcr-rd-spacer',
  'gibson-3region',
  'nebuilder',
  'goldengate-2region',
  'goldengate-2region-spacer',
  'goldengate-stress',
  'stress',
] as const;

export interface CreateWorkbenchScenarioOptions {
  drafted?: boolean;
  inlineSourceContext?: boolean;
  stressSourceContext?: boolean;
  variant?: WorkbenchFixtureVariant;
}

export function createWorkbenchScenario(options: CreateWorkbenchScenarioOptions = {}): AppScenario {
  const sequence = loadRealSequence();
  const variant = resolveVariant(options);
  const design = createDesign(sequence, variant, {
    inlineSourceContext: Boolean(options.inlineSourceContext),
  });
  if (options.drafted !== false) {
    const draft = computeDraftAssembly(design);
    design.homologyRegions = draft.homologyRegions;
    design.designPrimers = draft.designPrimers;
    design.goldenGateJunctions = draft.goldenGateJunctions;
    design.assemblyState = 'ready';
    design.status = 'computed';
    design.version = 1;
  }
  return {
    canvas: {
      tabs: [{ type: 'design', entityId: DESIGN_ID, label: 'Junction Workbench Design' }],
    },
    sequences: {
      [SOURCE_DOCUMENT_ID]: {
        id: SOURCE_DOCUMENT_ID,
        name: 'pUC19',
        sequence,
        length: sequence.length,
        circular: true,
        annotations: [],
      },
    },
    sequenceSources: {
      [SOURCE_DOCUMENT_ID]: { sourcePath: SOURCE_PATH, name: 'pUC19' },
    },
    designs: {
      designs: { [DESIGN_ID]: design },
      activeDesignId: DESIGN_ID,
    },
  };
}

function resolveVariant(options: CreateWorkbenchScenarioOptions): WorkbenchFixtureVariant {
  if (options.variant) return options.variant;
  if (options.stressSourceContext) return 'stress';
  return 'gibson-2region';
}

function loadRealSequence(): string {
  const gb = readFileSync(join(FIXTURES_DIR, 'sequences/circular/pUC19.gb'), 'utf8');
  return parseGenBankFull(gb).sequence;
}

function createDesign(
  sequence: string,
  variant: WorkbenchFixtureVariant,
  options: { inlineSourceContext?: boolean } = {}
): SequenceDesign {
  const now = new Date('2026-04-26T00:00:00.000Z');
  const stress = variant === 'stress' || variant === 'goldengate-stress';
  const regionOpts = {
    stressSourceContext: stress,
    inlineSourceContext: Boolean(options.inlineSourceContext),
  };
  const regions = (() => {
    if (variant === 'gibson-3region' || variant === 'goldengate-stress') {
      return [
        createRegion('fragment-1', sequence, 120, 720, regionOpts),
        createRegion('fragment-2', sequence, 900, 1480, regionOpts),
        createRegion('fragment-3', sequence, 1700, 2200, regionOpts),
      ];
    }
    const twoRegionDesign = [
      createRegion('fragment-1', sequence, 120, 760, regionOpts),
      createRegion('fragment-2', sequence, 900, 1540, regionOpts),
    ];
    if (variant === 'gibson-rd-pcr-spacer') {
      twoRegionDesign[0] = withRestrictionDigestSource(twoRegionDesign[0]);
    }
    if (variant === 'gibson-pcr-rd-spacer') {
      twoRegionDesign[1] = withRestrictionDigestSource(twoRegionDesign[1]);
    }
    return twoRegionDesign;
  })();
  const spacers =
    variant === 'gibson-2region-spacer' ||
    variant === 'gibson-rd-pcr-spacer' ||
    variant === 'gibson-pcr-rd-spacer' ||
    variant === 'goldengate-2region-spacer'
      ? [{ junctionIndex: 0, sequence: 'AGCTGT' }]
      : variant === 'gibson-3region'
        ? [
            { junctionIndex: 0, sequence: 'TT' },
            { junctionIndex: 1, sequence: 'GAGAG' },
          ]
        : [];
  const assemblyMethod: SequenceDesign['assemblyMethod'] =
    variant === 'nebuilder'
      ? 'nebuilder'
      : variant === 'goldengate-2region' ||
          variant === 'goldengate-2region-spacer' ||
          variant === 'goldengate-stress'
        ? 'goldengate'
        : 'gibson';
  return {
    id: DESIGN_ID,
    name: `Junction Workbench Design (${variant})`,
    topology: 'circular',
    regions,
    spacers,
    version: 0,
    assemblyState: 'drafting',
    validationErrors: [],
    proposedPlans: [],
    status: 'draft',
    assemblyMethod,
    backboneSequenceId: null,
    defaultHomologyLength: 30,
    homologyRegions: [],
    goldenGateConfig: assemblyMethod === 'goldengate' ? { enzyme: 'BsaI' } : undefined,
    goldenGateJunctions: assemblyMethod === 'goldengate' ? [] : undefined,
    designPrimers: [],
    selectedJunctionIndex: null,
    scrollToPosition: null,
    highlightRange: null,
    createdAt: now,
    updatedAt: now,
  };
}

function withRestrictionDigestSource(region: DesignRegion): DesignRegion {
  return {
    ...region,
    sourceType: 'rd',
    ggType: 'insert',
    rdOverhangs: { upstream: 'AATG', downstream: 'GCTA' },
    rdSourceEnzymeName: 'BsaI',
  };
}

function createRegion(
  id: string,
  sourceSequence: string,
  start: number,
  end: number,
  options: { inlineSourceContext?: boolean; stressSourceContext?: boolean } = {}
): DesignRegion {
  const inlineSourceContext = Boolean(options.inlineSourceContext || options.stressSourceContext);
  const stressAnnotations = options.stressSourceContext
    ? createDenseSourceAnnotations(id, sourceSequence.length)
    : undefined;
  return {
    id,
    sourceSequenceId: inlineSourceContext ? `inline-${id}` : `opaque-${id}`,
    sourceSequenceName: id,
    sourceStart: start,
    sourceEnd: end,
    sequence: sourceSequence.slice(start, end),
    annotations: [],
    sourceSequence: inlineSourceContext ? sourceSequence : undefined,
    sourceIsCircular: inlineSourceContext ? true : undefined,
    sourceAnnotations: stressAnnotations ?? [
      {
        name: `${id} upstream context`,
        type: 'misc_feature',
        start: Math.max(0, start - 40),
        end: Math.max(0, start - 12),
        strand: 'forward',
        color: '#64748b',
      },
      {
        name: `${id} downstream context`,
        type: 'misc_feature',
        start: Math.min(sourceSequence.length, end + 12),
        end: Math.min(sourceSequence.length, end + 40),
        strand: 'forward',
        color: '#64748b',
      },
    ],
    sourceType: 'pcr',
  };
}

function createDenseSourceAnnotations(regionId: string, sourceLength: number): DesignAnnotation[] {
  const colors = ['#2563eb', '#16a34a', '#dc2626', '#7c3aed', '#0891b2', '#ca8a04'];
  const annotations: DesignAnnotation[] = [];
  for (let i = 0; i < 220; i++) {
    const start = (i * 13) % Math.max(1, sourceLength - 48);
    const length = 8 + (i % 28);
    const type = i % 9 === 0 ? 'CDS' : i % 5 === 0 ? 'promoter' : 'misc_feature';
    annotations.push({
      name: `${regionId} stress ${i}`,
      type,
      start,
      end: Math.min(sourceLength, start + length),
      strand: i % 3 === 0 ? 'reverse' : 'forward',
      color: colors[i % colors.length],
      ...(type === 'CDS' ? { qualifiers: { codon_start: String((i % 3) + 1) } } : {}),
    });
  }
  return annotations;
}
