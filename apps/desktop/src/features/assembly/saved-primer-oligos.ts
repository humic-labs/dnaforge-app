import { toUserMessage, type UserMessage } from '@waypoint/user-messages';
import type { DesignPrimer, SequenceDesign } from '../design/public/types';
import {
  assemblyPrimerUse,
  designPrimerList,
  matchSavedOligos,
  mergeSavedPrimerLinks,
  oligoMatchesPrimer,
  savedOligoLibraryAgreement,
  savedPrimerLinkContent,
  savedPrimerLinkFor,
  sourceAttachmentAgreement,
  type AssemblyPrimerUse,
  type SavedOligoLibraryAgreement,
  type SavedOligoSnapshot,
  type SavedPrimerLink,
  type SavedPrimerLinkOrigin,
  type SourceAttachmentAgreement,
  type UnverifiedSavedPrimerLink,
} from '../design/saved-primer-links';
import type { AssemblyTmContext } from '../junction-workbench/settings';

export type AssemblyPrimerOligoStatus = 'linked' | 'match-available' | 'ambiguous' | 'unsaved';

export type SavedOligoLibraryCheck =
  | { state: SavedOligoLibraryAgreement }
  | { state: 'unreadable'; message: UserMessage };

export type OligoBindingSplit = 'same' | 'missing' | 'different' | 'unavailable';

interface AssemblyPrimerOligoEntryBase {
  use: AssemblyPrimerUse;
  candidates: SavedOligoSnapshot[];
  oligoRevisedSinceLink: boolean;
  oligoBindingSplit: OligoBindingSplit;
  sourceAttachment: SourceAttachmentAgreement;
}

export interface LinkedAssemblyPrimerOligoEntry extends AssemblyPrimerOligoEntryBase {
  status: 'linked';
  link: SavedPrimerLink;
  library: SavedOligoLibraryCheck | null;
  oligo: SavedOligoSnapshot | null;
}

export interface MatchingAssemblyPrimerOligoEntry extends AssemblyPrimerOligoEntryBase {
  status: 'match-available';
  link: null;
  library: null;
  oligo: SavedOligoSnapshot;
}

export interface UnmatchedAssemblyPrimerOligoEntry extends AssemblyPrimerOligoEntryBase {
  status: 'ambiguous' | 'unsaved';
  link: null;
  library: null;
  oligo: null;
}

export type AssemblyPrimerOligoEntry =
  | LinkedAssemblyPrimerOligoEntry
  | MatchingAssemblyPrimerOligoEntry
  | UnmatchedAssemblyPrimerOligoEntry;

export interface AssemblyPrimerOligoReport {
  designId: string;
  designName: string;
  designVersion: number;
  workspaceRoot: string | null;
  tm: AssemblyTmContext;
  primers: AssemblyPrimerOligoEntry[];
}

export interface LinkAssemblyPrimerOligosInput {
  designId: string;
  expectedDesignVersion?: number;
  saveUnsaved?: boolean;
  restoreMissingBindingSplit?: boolean;
  choices?: ReadonlyArray<{ primerId: string; oligoId: string }>;
}

export type LinkAssemblyPrimerOligosRefusal =
  | 'design-not-found'
  | 'stale-design-version'
  | 'project-unavailable'
  | 'no-primers'
  | 'invalid-choice'
  | 'design-busy';

export interface OligoWrite {
  primerId: string;
  oligoId: string;
  kind: 'oligo-saved' | 'oligo-binding-split-restored';
}

export interface ReconcileAssemblyPrimerOligosResult {
  report: AssemblyPrimerOligoReport | null;
  linked: Array<{ primerId: string; oligoId: string; via: SavedPrimerLinkOrigin }>;
  refusal: { code: LinkAssemblyPrimerOligosRefusal; message: string } | null;
}

export interface LinkAssemblyPrimerOligosResult {
  status: 'completed' | 'refused';
  refusal?: { code: LinkAssemblyPrimerOligosRefusal; message: string };
  changed: boolean;
  linked: Array<{ primerId: string; oligoId: string; via: SavedPrimerLinkOrigin }>;
  kept: string[];
  ambiguous: Array<{ primerId: string; oligoIds: string[] }>;
  unsaved: string[];
  bindingSplitRestored: Array<{ primerId: string; oligoId: string; artifactRevision: number }>;
  failed: Array<{ primerId: string; message: string }>;
  oligoWrites: OligoWrite[];
  report: AssemblyPrimerOligoReport | null;
}

export interface SavedPrimerOligoDependencies {
  getDesign(designId: string): SequenceDesign | undefined;
  setSavedPrimerLinks(
    designId: string,
    links: SavedPrimerLink[],
    unverified: UnverifiedSavedPrimerLink[]
  ): boolean;
  resolveWorkspaceRoot(design: SequenceDesign): Promise<string | null>;
  describeTm(design: SequenceDesign): AssemblyTmContext;
  findOligosByBases(bases: string, workspaceRoot: string): Promise<SavedOligoSnapshot[]>;
  readOligo(oligoId: string, workspaceRoot: string): Promise<SavedOligoSnapshot | null>;
  saveOligo(primer: DesignPrimer, workspaceRoot: string): Promise<SavedOligoSnapshot>;
  restoreBindingSplit(
    oligo: SavedOligoSnapshot,
    bindingLength: number,
    workspaceRoot: string
  ): Promise<SavedOligoSnapshot>;
  now(): Date;
}

function oligoBindingSplit(use: AssemblyPrimerUse, oligo: SavedOligoSnapshot | null) {
  if (!oligo) return 'unavailable' as const;
  if (oligo.bindingSequence === null) {
    return use.tailSequence.length > 0 ? ('missing' as const) : ('same' as const);
  }
  return oligo.bindingSequence.toUpperCase() === use.bindingSequence.toUpperCase()
    ? ('same' as const)
    : ('different' as const);
}

function refusal(
  code: LinkAssemblyPrimerOligosRefusal,
  message: string,
  report: AssemblyPrimerOligoReport | null = null,
  oligoWrites: OligoWrite[] = []
): LinkAssemblyPrimerOligosResult {
  return {
    status: 'refused',
    refusal: { code, message },
    changed: false,
    linked: [],
    kept: [],
    ambiguous: [],
    unsaved: [],
    bindingSplitRestored: [],
    failed: [],
    oligoWrites,
    report,
  };
}

export function createSavedPrimerOligoCommands(dependencies: SavedPrimerOligoDependencies) {
  async function entryFor(
    design: SequenceDesign,
    primer: DesignPrimer,
    workspaceRoot: string | null
  ): Promise<AssemblyPrimerOligoEntry> {
    const use = assemblyPrimerUse(design, primer);
    const link = savedPrimerLinkFor(design, primer.id);
    if (link) {
      let copy: SavedOligoSnapshot | null = null;
      let library: SavedOligoLibraryCheck | null = null;
      if (workspaceRoot) {
        try {
          copy = await dependencies.readOligo(link.oligoId, workspaceRoot);
          library = { state: savedOligoLibraryAgreement(link, copy) };
        } catch (error) {
          library = {
            state: 'unreadable',
            message: toUserMessage(error, 'import.readFailed'),
          };
        }
      }
      const current = library?.state === 'matches' ? copy : null;
      return {
        use,
        status: 'linked',
        link,
        library,
        oligo: copy,
        candidates: [],
        oligoRevisedSinceLink: (copy?.artifactRevision ?? 0) > link.artifactRevision,
        oligoBindingSplit: oligoBindingSplit(use, current),
        sourceAttachment: sourceAttachmentAgreement(use.sourceSite, current),
      };
    }
    const candidates = workspaceRoot
      ? await dependencies.findOligosByBases(use.sequence, workspaceRoot)
      : [];
    const match = matchSavedOligos(use, candidates);
    if (match.kind === 'unique') {
      return {
        use,
        status: 'match-available',
        link: null,
        library: null,
        oligo: match.oligo,
        candidates: [match.oligo],
        oligoRevisedSinceLink: false,
        oligoBindingSplit: oligoBindingSplit(use, match.oligo),
        sourceAttachment: sourceAttachmentAgreement(use.sourceSite, match.oligo),
      };
    }
    return {
      use,
      status: match.kind === 'ambiguous' ? 'ambiguous' : 'unsaved',
      link: null,
      library: null,
      oligo: null,
      candidates: match.kind === 'ambiguous' ? match.oligos : [],
      oligoRevisedSinceLink: false,
      oligoBindingSplit: 'unavailable',
      sourceAttachment: { kind: 'none' },
    };
  }

  async function reportFor(
    design: SequenceDesign,
    workspaceRoot: string | null
  ): Promise<AssemblyPrimerOligoReport> {
    const primers: AssemblyPrimerOligoEntry[] = [];
    for (const primer of designPrimerList(design)) {
      primers.push(await entryFor(design, primer, workspaceRoot));
    }
    return {
      designId: design.id,
      designName: design.name,
      designVersion: design.version,
      workspaceRoot,
      tm: dependencies.describeTm(design),
      primers,
    };
  }

  async function inspectAssemblyPrimerOligos(
    designId: string
  ): Promise<AssemblyPrimerOligoReport | null> {
    const design = dependencies.getDesign(designId);
    if (!design) return null;
    return reportFor(design, await dependencies.resolveWorkspaceRoot(design));
  }

  async function linkAssemblyPrimerOligos(
    input: LinkAssemblyPrimerOligosInput
  ): Promise<LinkAssemblyPrimerOligosResult> {
    const design = dependencies.getDesign(input.designId);
    if (!design) return refusal('design-not-found', `Design not found: ${input.designId}`);
    if (
      input.expectedDesignVersion !== undefined &&
      input.expectedDesignVersion !== design.version
    ) {
      return refusal(
        'stale-design-version',
        `The design is at version ${design.version}. Read it again and retry.`
      );
    }
    const primers = designPrimerList(design);
    if (primers.length === 0) {
      return refusal('no-primers', 'Draft the assembly primers before linking saved oligos.');
    }
    const workspaceRoot = await dependencies.resolveWorkspaceRoot(design);
    if (!workspaceRoot) {
      return refusal(
        'project-unavailable',
        'The project that owns this design is not open, so its saved oligos cannot be read.'
      );
    }
    const before = await reportFor(design, workspaceRoot);
    const choices = new Map((input.choices ?? []).map((choice) => [choice.primerId, choice]));
    for (const choice of choices.values()) {
      const entry = before.primers.find((item) => item.use.primerId === choice.primerId);
      const chosen = entry && (await dependencies.readOligo(choice.oligoId, workspaceRoot));
      if (!entry || !chosen || !oligoMatchesPrimer(entry.use, chosen)) {
        return refusal(
          'invalid-choice',
          `Saved oligo ${choice.oligoId} does not have the exact bases and chemistry of primer ${choice.primerId}.`,
          before
        );
      }
    }

    const result: LinkAssemblyPrimerOligosResult = {
      status: 'completed',
      changed: false,
      linked: [],
      kept: [],
      ambiguous: [],
      unsaved: [],
      bindingSplitRestored: [],
      failed: [],
      oligoWrites: [],
      report: null,
    };
    const additions: SavedPrimerLink[] = [];
    const linkedAt = dependencies.now().toISOString();
    const linkTo = (
      use: AssemblyPrimerUse,
      oligo: SavedOligoSnapshot,
      via: SavedPrimerLinkOrigin
    ) => {
      if (!oligoMatchesPrimer(use, oligo)) {
        throw new Error(
          `Saved oligo ${oligo.catalogNumber} does not have the exact bases and chemistry of primer ${use.primerName}.`
        );
      }
      additions.push({
        primerId: use.primerId,
        oligoId: oligo.oligoId,
        catalogNumber: oligo.catalogNumber,
        oligoName: oligo.name,
        artifactRevision: oligo.artifactRevision,
        sequenceContentHash: oligo.sequenceContentHash,
        linkedAtDesignVersion: design.version,
        linkedAt,
        via,
        ...savedPrimerLinkContent(use),
      });
      result.linked.push({ primerId: use.primerId, oligoId: oligo.oligoId, via });
    };
    const unverified = new Map(
      (design.unverifiedSavedPrimerLinks ?? []).map((link) => [link.primerId, link])
    );
    const settled = new Set<string>();

    for (const entry of before.primers) {
      const primerId = entry.use.primerId;
      const primer = primers.find((item) => item.id === primerId)!;
      try {
        const choice = choices.get(primerId);
        const rechosen = choice && choice.oligoId !== entry.link?.oligoId ? choice : null;
        const held = entry.link ? undefined : unverified.get(primerId);
        let target: { oligo: SavedOligoSnapshot; via: SavedPrimerLinkOrigin } | null = null;
        if (rechosen) {
          const chosen = await dependencies.readOligo(rechosen.oligoId, workspaceRoot);
          if (chosen) target = { oligo: chosen, via: 'matched-existing' };
          if (held) settled.add(primerId);
        } else if (held) {
          const earlier = await dependencies.readOligo(held.oligoId, workspaceRoot);
          settled.add(primerId);
          if (earlier && oligoMatchesPrimer(entry.use, earlier)) {
            target = { oligo: earlier, via: held.via };
          }
        }
        if (!target && !rechosen) {
          if (entry.status === 'linked') {
            result.kept.push(primerId);
          } else if (entry.status === 'match-available') {
            target = { oligo: entry.oligo, via: 'matched-existing' };
          } else if (entry.status === 'ambiguous') {
            result.ambiguous.push({
              primerId,
              oligoIds: entry.candidates.map((candidate) => candidate.oligoId),
            });
          } else if (input.saveUnsaved) {
            const savedOligo = await dependencies.saveOligo(primer, workspaceRoot);
            result.oligoWrites.push({ primerId, oligoId: savedOligo.oligoId, kind: 'oligo-saved' });
            target = { oligo: savedOligo, via: 'saved-from-assembly' };
          } else {
            result.unsaved.push(primerId);
          }
        }

        const current =
          target?.oligo ??
          (entry.status === 'linked' && entry.library?.state === 'matches' ? entry.oligo : null);
        if (
          current &&
          input.restoreMissingBindingSplit &&
          oligoBindingSplit(entry.use, current) === 'missing'
        ) {
          const restored = await dependencies.restoreBindingSplit(
            current,
            entry.use.bindingSequence.length,
            workspaceRoot
          );
          result.bindingSplitRestored.push({
            primerId,
            oligoId: restored.oligoId,
            artifactRevision: restored.artifactRevision,
          });
          result.oligoWrites.push({
            primerId,
            oligoId: restored.oligoId,
            kind: 'oligo-binding-split-restored',
          });
          result.kept = result.kept.filter((keptPrimerId) => keptPrimerId !== primerId);
          target = {
            oligo: restored,
            via: target?.via ?? entry.link?.via ?? 'matched-existing',
          };
        }
        if (target) linkTo(entry.use, target.oligo, target.via);
      } catch (error) {
        result.failed.push({
          primerId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const latest = dependencies.getDesign(design.id);
    if (!latest || latest.version !== design.version) {
      return refusal(
        'stale-design-version',
        'The design changed while its saved oligos were being linked. Read it again and retry; oligos already saved are matched on the next attempt.',
        latest ? await reportFor(latest, workspaceRoot) : null,
        result.oligoWrites
      );
    }
    if (additions.length > 0 || settled.size > 0) {
      try {
        result.changed = dependencies.setSavedPrimerLinks(
          design.id,
          mergeSavedPrimerLinks(latest, additions),
          (latest.unverifiedSavedPrimerLinks ?? []).filter((link) => !settled.has(link.primerId))
        );
      } catch (error) {
        return refusal(
          'design-busy',
          error instanceof Error ? error.message : String(error),
          await reportFor(latest, workspaceRoot),
          result.oligoWrites
        );
      }
    }
    result.report = await reportFor(dependencies.getDesign(design.id) ?? latest, workspaceRoot);
    return result;
  }

  async function reconcileAssemblyPrimerOligos(
    designId: string
  ): Promise<ReconcileAssemblyPrimerOligosResult> {
    const result = await linkAssemblyPrimerOligos({ designId });
    if (result.report) {
      return { report: result.report, linked: result.linked, refusal: result.refusal ?? null };
    }
    return {
      report: await inspectAssemblyPrimerOligos(designId),
      linked: [],
      refusal: result.refusal ?? null,
    };
  }

  return { inspectAssemblyPrimerOligos, linkAssemblyPrimerOligos, reconcileAssemblyPrimerOligos };
}
