import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  GOLDEN_GATE_ENZYME_NAMES,
  type AssemblyMethod,
  type DesignRegion,
  type GoldenGateEnzyme,
  type SequenceDesign,
} from '../types';
import {
  goldenGateOffsetLimitBp,
  type AssemblyWorkbenchCommand,
  type AssemblyWorkbenchSourceContext,
  type AssemblyWorkbenchViewState,
} from './AssemblyWorkbenchContract';
import {
  applyAssemblyWorkbenchCommand,
  createAssemblyWorkbenchViewState,
  restoreAssemblyPrimerEditIntents,
} from './AssemblyWorkbenchReducer';
import {
  computeJunctionCount,
  ensureAssemblyWorkbenchIdentity,
} from './AssemblyWorkbenchIdentity';
import { computeDraftAssembly } from '../algorithms/draft-assembly';

const dnaArb = (minLength: number, maxLength: number) =>
  fc.stringOf(fc.constantFrom('A', 'C', 'G', 'T'), { minLength, maxLength });

interface WorkbenchHarness {
  design: SequenceDesign;
  viewState: AssemblyWorkbenchViewState;
  sourceContext: AssemblyWorkbenchSourceContext;
  regionIds: string[];
  sourceLengths: Record<string, number>;
}

function buildInitialHarness(
  regionSeqs: string[],
  topology: 'linear' | 'circular',
  method: AssemblyMethod
): WorkbenchHarness {
  const flank = 'ACGTTGCATGCAACGTTGCA';
  const regions: DesignRegion[] = regionSeqs.map((core, idx) => {
    const fullSource = `${flank}${core}${flank}`;
    return {
      id: `reg-${idx}`,
      sourceSequenceId: `src-${idx}`,
      sourceSequenceName: `Fragment ${idx + 1}`,
      sourceStart: flank.length,
      sourceEnd: flank.length + core.length,
      sequence: core,
      sourceSequence: fullSource,
      sourceLength: fullSource.length,
      annotations: [],
      sourceType: 'pcr',
    };
  });

  const now = new Date(1_700_000_000_000);
  const rawDesign: SequenceDesign = {
    id: 'wb-design-1',
    name: 'Workbench PBT',
    topology,
    regions,
    spacers: [],
    version: 1,
    assemblyState: 'drafting',
    validationErrors: [],
    proposedPlans: [],
    assemblyMethod: method,
    defaultHomologyLength: 25,
    homologyRegions: [],
    goldenGateConfig: { enzyme: 'BsaI' },
    designPrimers: [],
    selectedJunctionIndex: null,
    scrollToPosition: null,
    highlightRange: null,
    createdAt: now,
    updatedAt: now,
  };

  const drafted = computeDraftAssembly(rawDesign);
  const design: SequenceDesign = ensureAssemblyWorkbenchIdentity({
    ...rawDesign,
    homologyRegions: drafted.homologyRegions,
    designPrimers: drafted.designPrimers,
    goldenGateJunctions:
      method === 'goldengate' ? (drafted.goldenGateJunctions ?? []) : undefined,
    assemblyState: 'ready',
    status: 'computed',
  });

  const sourceContext: AssemblyWorkbenchSourceContext = {
    ready: true,
    regions: Object.fromEntries(
      regions.map((r) => [
        r.id,
        {
          sequence: r.sourceSequence!,
          sourceStart: 0,
          sourceEnd: r.sourceSequence!.length,
          sourceLength: r.sourceSequence!.length,
          circular: false,
        },
      ])
    ),
  };

  return {
    design,
    viewState: createAssemblyWorkbenchViewState(design),
    sourceContext,
    regionIds: regions.map((r) => r.id),
    sourceLengths: Object.fromEntries(regions.map((r) => [r.id, r.sourceSequence!.length])),
  };
}

function assertWorkbenchInvariants(
  design: SequenceDesign,
  viewState: AssemblyWorkbenchViewState,
  expectedRegionIds: readonly string[]
): void {
  expect(design.regions.map((r) => r.id)).toEqual(expectedRegionIds);
  const junctionCount = computeJunctionCount(design);

  if (viewState.selectedJunctionIndex !== null) {
    expect(viewState.selectedJunctionIndex).toBeGreaterThanOrEqual(0);
    expect(viewState.selectedJunctionIndex).toBeLessThan(junctionCount);
    const matching = design.assemblyWorkbench?.junctions.find(
      (j) => j.slot === viewState.selectedJunctionIndex
    );
    expect(matching?.id).toBe(viewState.selectedJunctionId);
  } else {
    expect(viewState.selectedJunctionId).toBeNull();
  }

  for (const hr of design.homologyRegions) {
    expect(hr.junctionIndex).toBeGreaterThanOrEqual(0);
    expect(hr.junctionIndex).toBeLessThan(junctionCount);
  }

  const offsetLimit = goldenGateOffsetLimitBp(design.goldenGateConfig);
  for (const jxn of design.goldenGateJunctions ?? []) {
    expect(jxn.junctionIndex).toBeGreaterThanOrEqual(0);
    expect(jxn.junctionIndex).toBeLessThan(junctionCount);
    expect(Math.abs(jxn.offset)).toBeLessThanOrEqual(offsetLimit);
  }

  for (const pair of design.designPrimers) {
    expect(pair.fragmentIndex).toBeGreaterThanOrEqual(0);
    expect(pair.fragmentIndex).toBeLessThan(design.regions.length);
    for (const primer of [pair.forward, pair.reverse]) {
      expect(primer.pbs.start).toBeLessThanOrEqual(primer.pbs.end);
      if (primer.junctionIndex !== null) {
        expect(primer.junctionIndex).toBeGreaterThanOrEqual(0);
        expect(primer.junctionIndex).toBeLessThan(junctionCount);
      }
    }
  }
}

interface WorkbenchModel {
  regionIds: string[];
  step: number;
}

function runAndVerifyCommand(
  harness: WorkbenchHarness,
  model: WorkbenchModel,
  command: AssemblyWorkbenchCommand,
  expectStale = false
): void {
  const beforeDesignJson = JSON.stringify(harness.design);
  const beforeViewJson = JSON.stringify(harness.viewState);
  const prevVersion = harness.design.version;

  const result = applyAssemblyWorkbenchCommand({
    design: harness.design,
    viewState: harness.viewState,
    sourceContext: harness.sourceContext,
    command,
    now: new Date(1_700_000_000_000 + ++model.step * 1000),
  });

  expect(JSON.stringify(harness.design)).toBe(beforeDesignJson);
  expect(JSON.stringify(harness.viewState)).toBe(beforeViewJson);

  if (expectStale) {
    expect(result.status).toBe('rejected');
    expect(result.errors.some((err) => err.code === 'stale-design-version')).toBe(true);
    expect(result.nextDesign.version).toBe(prevVersion);
  } else if (result.status === 'applied') {
    if (command.type !== 'selectJunction') {
      expect(result.nextDesign.version).toBeGreaterThanOrEqual(prevVersion);
    }
    harness.design = result.nextDesign;
    harness.viewState = result.nextViewState;
  } else if (result.status === 'rejected') {
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.nextDesign.version).toBe(prevVersion);
  }

  assertWorkbenchInvariants(harness.design, harness.viewState, model.regionIds);
}

class SelectJunctionCmd implements fc.Command<WorkbenchModel, WorkbenchHarness> {
  constructor(private readonly slotOrNull: number | null) {}

  check(): boolean {
    return true;
  }

  run(model: WorkbenchModel, real: WorkbenchHarness): void {
    runAndVerifyCommand(real, model, {
      type: 'selectJunction',
      junctionIndex: this.slotOrNull,
    });
  }

  toString(): string {
    return `SelectJunction(${this.slotOrNull})`;
  }
}

class SetAssemblyModeCmd implements fc.Command<WorkbenchModel, WorkbenchHarness> {
  constructor(
    private readonly method: AssemblyMethod,
    private readonly enzyme: GoldenGateEnzyme | undefined,
    private readonly draft: boolean | undefined
  ) {}

  check(): boolean {
    return true;
  }

  run(model: WorkbenchModel, real: WorkbenchHarness): void {
    runAndVerifyCommand(real, model, {
      type: 'setAssemblyMode',
      method: this.method,
      enzyme: this.enzyme,
      draft: this.draft,
      expectedDesignVersion: real.design.version,
    });
  }

  toString(): string {
    return `SetAssemblyMode(${this.method}, ${this.enzyme ?? 'default'})`;
  }
}

class SetGoldenGateEnzymeCmd implements fc.Command<WorkbenchModel, WorkbenchHarness> {
  constructor(private readonly enzyme: GoldenGateEnzyme) {}

  check(): boolean {
    return true;
  }

  run(model: WorkbenchModel, real: WorkbenchHarness): void {
    runAndVerifyCommand(real, model, {
      type: 'setGoldenGateEnzyme',
      enzyme: this.enzyme,
      expectedDesignVersion: real.design.version,
    });
  }

  toString(): string {
    return `SetGoldenGateEnzyme(${this.enzyme})`;
  }
}

class SetGoldenGateOffsetLimitCmd implements fc.Command<WorkbenchModel, WorkbenchHarness> {
  constructor(private readonly limit: number) {}

  check(): boolean {
    return true;
  }

  run(model: WorkbenchModel, real: WorkbenchHarness): void {
    runAndVerifyCommand(real, model, {
      type: 'setGoldenGateOffsetLimit',
      limit: this.limit,
      expectedDesignVersion: real.design.version,
    });
  }

  toString(): string {
    return `SetGoldenGateOffsetLimit(${this.limit})`;
  }
}

class SetGoldenGateOffsetCmd implements fc.Command<WorkbenchModel, WorkbenchHarness> {
  constructor(
    private readonly junctionSeed: number,
    private readonly offset: number
  ) {}

  check(): boolean {
    return true;
  }

  run(model: WorkbenchModel, real: WorkbenchHarness): void {
    const count = computeJunctionCount(real.design);
    const junctionIndex = count > 0 ? Math.abs(this.junctionSeed) % count : 0;
    runAndVerifyCommand(real, model, {
      type: 'setGoldenGateOffset',
      junctionIndex,
      offset: this.offset,
      expectedDesignVersion: real.design.version,
    });
  }

  toString(): string {
    return `SetGoldenGateOffset(${this.offset})`;
  }
}

class SetHomologyEncodingCmd implements fc.Command<WorkbenchModel, WorkbenchHarness> {
  constructor(
    private readonly junctionSeed: number,
    private readonly onLeft: number,
    private readonly onRight: number
  ) {}

  check(): boolean {
    return true;
  }

  run(model: WorkbenchModel, real: WorkbenchHarness): void {
    const count = computeJunctionCount(real.design);
    const junctionIndex = count > 0 ? Math.abs(this.junctionSeed) % count : 0;
    runAndVerifyCommand(real, model, {
      type: 'setHomologyEncoding',
      junctionIndex,
      encoding: { onLeft: this.onLeft, onRight: this.onRight },
      expectedDesignVersion: real.design.version,
    });
  }

  toString(): string {
    return `SetHomologyEncoding(${this.onLeft},${this.onRight})`;
  }
}

class SetJunctionSpacerCmd implements fc.Command<WorkbenchModel, WorkbenchHarness> {
  constructor(
    private readonly junctionSeed: number,
    private readonly sequence: string
  ) {}

  check(): boolean {
    return true;
  }

  run(model: WorkbenchModel, real: WorkbenchHarness): void {
    const count = computeJunctionCount(real.design);
    const junctionIndex = count > 0 ? Math.abs(this.junctionSeed) % count : 0;
    runAndVerifyCommand(real, model, {
      type: 'setJunctionSpacer',
      junctionIndex,
      sequence: this.sequence,
      expectedDesignVersion: real.design.version,
    });
  }

  toString(): string {
    return `SetJunctionSpacer(len=${this.sequence.length})`;
  }
}

class SetSourceContributionBoundaryCmd implements fc.Command<WorkbenchModel, WorkbenchHarness> {
  constructor(
    private readonly regionSeed: number,
    private readonly side: 'upstream' | 'downstream',
    private readonly delta: number
  ) {}

  check(): boolean {
    return true;
  }

  run(model: WorkbenchModel, real: WorkbenchHarness): void {
    const region = real.design.regions[Math.abs(this.regionSeed) % real.design.regions.length];
    const currentPos = this.side === 'upstream' ? region.sourceStart : region.sourceEnd;
    runAndVerifyCommand(real, model, {
      type: 'setSourceContributionBoundary',
      regionId: region.id,
      side: this.side,
      sourcePosition: currentPos + this.delta,
      expectedDesignVersion: real.design.version,
    });
  }

  toString(): string {
    return `SetSourceBoundary(${this.side}, delta=${this.delta})`;
  }
}

class SetPrimerLengthCmd implements fc.Command<WorkbenchModel, WorkbenchHarness> {
  constructor(
    private readonly kind: 'setPrimerPbsLength' | 'setPrimerOverhangLength',
    private readonly fragSeed: number,
    private readonly direction: 'forward' | 'reverse',
    private readonly length: number
  ) {}

  check(): boolean {
    return true;
  }

  run(model: WorkbenchModel, real: WorkbenchHarness): void {
    const fragmentIndex = Math.abs(this.fragSeed) % real.design.regions.length;
    runAndVerifyCommand(real, model, {
      type: this.kind,
      fragmentIndex,
      direction: this.direction,
      length: this.length,
      expectedDesignVersion: real.design.version,
    });
  }

  toString(): string {
    return `${this.kind}(${this.direction}, ${this.length})`;
  }
}

class SetPrimerContentCmd implements fc.Command<WorkbenchModel, WorkbenchHarness> {
  constructor(
    private readonly fragSeed: number,
    private readonly direction: 'forward' | 'reverse',
    private readonly renameOnly: boolean,
    private readonly pbsSeq: string
  ) {}

  check(): boolean {
    return true;
  }

  run(model: WorkbenchModel, real: WorkbenchHarness): void {
    const fragmentIndex = Math.abs(this.fragSeed) % real.design.regions.length;
    const cmd: AssemblyWorkbenchCommand = this.renameOnly
      ? {
          type: 'setPrimerContent',
          fragmentIndex,
          direction: this.direction,
          name: `Custom-${model.step}`,
          expectedDesignVersion: real.design.version,
        }
      : {
          type: 'setPrimerContent',
          fragmentIndex,
          direction: this.direction,
          pbsSequence: this.pbsSeq,
          expectedDesignVersion: real.design.version,
        };
    runAndVerifyCommand(real, model, cmd);
  }

  toString(): string {
    return `SetPrimerContent(renameOnly=${this.renameOnly})`;
  }
}

class DraftAssemblyCmd implements fc.Command<WorkbenchModel, WorkbenchHarness> {
  check(): boolean {
    return true;
  }

  run(model: WorkbenchModel, real: WorkbenchHarness): void {
    runAndVerifyCommand(real, model, {
      type: 'draftAssembly',
      expectedDesignVersion: real.design.version,
    });
  }

  toString(): string {
    return 'DraftAssembly()';
  }
}

class AutoOptimizeCmd implements fc.Command<WorkbenchModel, WorkbenchHarness> {
  constructor(private readonly scope: 'selected-junction' | 'all') {}

  check(): boolean {
    return true;
  }

  run(model: WorkbenchModel, real: WorkbenchHarness): void {
    runAndVerifyCommand(real, model, {
      type: 'autoOptimize',
      scope: this.scope,
      maxIterations: 15,
      expectedDesignVersion: real.design.version,
    });
  }

  toString(): string {
    return `AutoOptimize(${this.scope})`;
  }
}

class StaleVersionRejectionCmd implements fc.Command<WorkbenchModel, WorkbenchHarness> {
  constructor(private readonly versionDelta: number) {}

  check(): boolean {
    return true;
  }

  run(model: WorkbenchModel, real: WorkbenchHarness): void {
    const staleVersion = real.design.version + this.versionDelta;
    runAndVerifyCommand(
      real,
      model,
      {
        type: 'draftAssembly',
        expectedDesignVersion: staleVersion,
      },
      true
    );
  }

  toString(): string {
    return `StaleVersion(delta=${this.versionDelta})`;
  }
}

describe('AssemblyWorkbenchReducer fc.commands state machine', () => {
  const commandArbs = [
    fc.option(fc.integer({ min: 0, max: 4 }), { nil: null }).map((s) => new SelectJunctionCmd(s)),
    fc
      .record({
        method: fc.constantFrom<AssemblyMethod>('gibson', 'nebuilder', 'goldengate'),
        enzyme: fc.option(fc.constantFrom<GoldenGateEnzyme>(...GOLDEN_GATE_ENZYME_NAMES), {
          nil: undefined,
        }),
        draft: fc.option(fc.boolean(), { nil: undefined }),
      })
      .map((s) => new SetAssemblyModeCmd(s.method, s.enzyme, s.draft)),
    fc
      .constantFrom<GoldenGateEnzyme>(...GOLDEN_GATE_ENZYME_NAMES)
      .map((e) => new SetGoldenGateEnzymeCmd(e)),
    fc.integer({ min: 2, max: 60 }).map((l) => new SetGoldenGateOffsetLimitCmd(l)),
    fc
      .tuple(fc.integer({ min: 0, max: 5 }), fc.integer({ min: -12, max: 12 }))
      .map(([j, off]) => new SetGoldenGateOffsetCmd(j, off)),
    fc
      .tuple(
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 20 })
      )
      .map(([j, l, r]) => new SetHomologyEncodingCmd(j, l, r)),
    fc
      .tuple(
        fc.integer({ min: 0, max: 5 }),
        fc.oneof(fc.constant(''), dnaArb(3, 12), fc.constant('INVALID!'))
      )
      .map(([j, seq]) => new SetJunctionSpacerCmd(j, seq)),
    fc
      .tuple(
        fc.integer({ min: 0, max: 5 }),
        fc.constantFrom<'upstream' | 'downstream'>('upstream', 'downstream'),
        fc.integer({ min: -8, max: 8 })
      )
      .map(([r, side, delta]) => new SetSourceContributionBoundaryCmd(r, side, delta)),
    fc
      .record({
        kind: fc.constantFrom<'setPrimerPbsLength' | 'setPrimerOverhangLength'>(
          'setPrimerPbsLength',
          'setPrimerOverhangLength'
        ),
        fragSeed: fc.integer({ min: 0, max: 5 }),
        direction: fc.constantFrom<'forward' | 'reverse'>('forward', 'reverse'),
        length: fc.integer({ min: 0, max: 32 }),
      })
      .map((s) => new SetPrimerLengthCmd(s.kind, s.fragSeed, s.direction, s.length)),
    fc
      .record({
        fragSeed: fc.integer({ min: 0, max: 5 }),
        direction: fc.constantFrom<'forward' | 'reverse'>('forward', 'reverse'),
        renameOnly: fc.boolean(),
        pbsSeq: dnaArb(15, 24),
      })
      .map((s) => new SetPrimerContentCmd(s.fragSeed, s.direction, s.renameOnly, s.pbsSeq)),
    fc.constant(new DraftAssemblyCmd()),
    fc
      .constantFrom<'selected-junction' | 'all'>('selected-junction', 'all')
      .map((s) => new AutoOptimizeCmd(s)),
    fc.constantFrom(-1, 1, 2, -5).map((d) => new StaleVersionRejectionCmd(d)),
  ];

  it('preserves immutability, stale-version refusal, and structural bounds across arbitrary command sequences', () => {
    fc.assert(
      fc.property(
        fc.array(dnaArb(65, 85), { minLength: 2, maxLength: 3 }),
        fc.constantFrom<'linear' | 'circular'>('linear', 'circular'),
        fc.constantFrom<AssemblyMethod>('gibson', 'goldengate'),
        fc.commands(commandArbs, { maxCommands: 20 }),
        (regionSeqs, topology, initialMethod, cmds) => {
          const setup = () => {
            const harness = buildInitialHarness(regionSeqs, topology, initialMethod);
            return {
              model: { regionIds: harness.regionIds, step: 0 },
              real: harness,
            };
          };
          fc.modelRun(setup, cmds);
        }
      ),
      { numRuns: 40 }
    );
  });

  it('restoreAssemblyPrimerEditIntents reapplies recorded PBS length edits cleanly without mutating inputs', () => {
    fc.assert(
      fc.property(
        fc.array(dnaArb(65, 85), { minLength: 2, maxLength: 3 }),
        fc.integer({ min: 15, max: 28 }),
        (regionSeqs, targetPbsLen) => {
          const harness = buildInitialHarness(regionSeqs, 'circular', 'gibson');
          const applied = applyAssemblyWorkbenchCommand({
            design: harness.design,
            viewState: harness.viewState,
            command: {
              type: 'setPrimerPbsLength',
              fragmentIndex: 0,
              direction: 'forward',
              length: targetPbsLen,
              expectedDesignVersion: harness.design.version,
            },
          });
          expect(applied.status).toBe('applied');
          const edited = applied.nextDesign;

          const recomputedDraft = computeDraftAssembly(harness.design);
          const freshComputed: SequenceDesign = {
            ...harness.design,
            version: edited.version + 1,
            homologyRegions: recomputedDraft.homologyRegions,
            designPrimers: recomputedDraft.designPrimers,
          };

          const editedSnap = JSON.stringify(edited);
          const freshSnap = JSON.stringify(freshComputed);
          const restored = restoreAssemblyPrimerEditIntents(edited, freshComputed);

          expect(JSON.stringify(edited)).toBe(editedSnap);
          expect(JSON.stringify(freshComputed)).toBe(freshSnap);
          expect(restored.designPrimers[0].forward.pbs.sequence.length).toBe(targetPbsLen);
          expect(restored.version).toBe(freshComputed.version);
        }
      ),
      { numRuns: 30 }
    );
  });
});
