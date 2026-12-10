import { userMessage, userMessageValue, userMessageWithValues } from '@waypoint/user-messages';
import { confirmDialog } from '../../components/confirm-dialog-store';
import {
  LinkedOligoChangeUnconfirmedError,
  type LinkedOligoChange,
  type LinkedOligoChangeGuard,
  type LinkedOligoContent,
  type LinkedOligoOutcome,
  type LinkedOligoUse,
} from '../../shared/primer-artifacts/linked-oligo-change';
import { oligoChemistryKey } from '../design/public/saved-primer-links';
import { useDesignStore } from '../design/public/store';
import type { SequenceDesign } from '../design/public/types';
import {
  acceptedAssemblyUsesOfOligo,
  type AcceptedAssemblyOligoUsesInput,
  type AcceptedAssemblyOligoUsesReport,
} from './accepted-oligo-uses';

export type LinkingDesign = Pick<
  SequenceDesign,
  'id' | 'name' | 'savedPrimerLinks' | 'unverifiedSavedPrimerLinks'
>;

export interface LinkedOligoUsesSources {
  designs(): readonly LinkingDesign[];
  acceptedUses(input: AcceptedAssemblyOligoUsesInput): Promise<AcceptedAssemblyOligoUsesReport>;
}

export interface LinkedOligoTarget {
  oligoId: string;
}

const DEFAULT_SOURCES: LinkedOligoUsesSources = {
  designs: () => Object.values(useDesignStore.getState().designs),
  acceptedUses: (input) => acceptedAssemblyUsesOfOligo(input),
};

function designLinksOligo(design: LinkingDesign, oligoId: string): boolean {
  return (
    (design.savedPrimerLinks ?? []).some((link) => link.oligoId === oligoId) ||
    (design.unverifiedSavedPrimerLinks ?? []).some((link) => link.oligoId === oligoId)
  );
}

export async function linkedOligoUses(
  target: LinkedOligoTarget,
  sources: LinkedOligoUsesSources = DEFAULT_SOURCES
): Promise<LinkedOligoUse[]> {
  const drafts: LinkedOligoUse[] = sources
    .designs()
    .filter((design) => designLinksOligo(design, target.oligoId))
    .map((design) => ({
      key: `assembly-draft:${design.id}`,
      kind: 'assembly-draft',
      label: `assembly design “${design.name}”`,
    }));
  const accepted = await sources.acceptedUses({ oligoId: target.oligoId });
  const finalized: LinkedOligoUse[] = accepted.uses.map((use) => ({
    key: `finalized-assembly:${use.constructId}:${use.acceptedAssemblyVersionId}`,
    kind: 'finalized-assembly',
    label: `finalized assembly “${use.designName}”`,
  }));
  const unreadable: LinkedOligoUse[] = accepted.unreadable.map((failure) => ({
    key: `finalized-assembly-unreadable:${failure.constructId}`,
    kind: 'finalized-assembly-unreadable',
    label: 'a finalized assembly that could not be read',
  }));
  const unchecked: LinkedOligoUse[] = accepted.listingFailed
    ? [
        {
          key: 'finalized-assemblies-unchecked',
          kind: 'finalized-assemblies-unchecked',
          label: 'finalized assemblies that could not be checked',
        },
      ]
    : [];
  return [...drafts, ...finalized, ...unreadable, ...unchecked];
}

function sameLinkedContent(left: LinkedOligoContent, right: LinkedOligoContent): boolean {
  return (
    left.name.trim() === right.name.trim() &&
    left.bases.trim().toUpperCase() === right.bases.trim().toUpperCase() &&
    oligoChemistryKey(left.oligo) === oligoChemistryKey(right.oligo)
  );
}

export function outcomeChangesLinkedContent(outcome: LinkedOligoOutcome): boolean {
  return outcome.kind !== 'content' || !sameLinkedContent(outcome.before, outcome.after);
}

export function createLinkedOligoChangeGuard(
  sources: LinkedOligoUsesSources = DEFAULT_SOURCES
): LinkedOligoChangeGuard {
  return async (change: LinkedOligoChange) => {
    if (!outcomeChangesLinkedContent(change.outcome)) return;
    const uses = await linkedOligoUses(change, sources);
    const acknowledged = new Set(change.acknowledgedLinkedUses);
    if (uses.every((use) => acknowledged.has(use.key))) return;
    throw new LinkedOligoChangeUnconfirmedError(change.oligoId, uses);
  };
}

export const guardLinkedOligoChange = createLinkedOligoChangeGuard();

export function describeLinkedOligoUses(uses: readonly LinkedOligoUse[]): string {
  const unreadable = uses.filter((use) => use.kind === 'finalized-assembly-unreadable').length;
  const labels = uses.flatMap((use) => {
    if (use.kind !== 'finalized-assembly-unreadable') return [use.label];
    if (use !== uses.find((item) => item.kind === 'finalized-assembly-unreadable')) return [];
    return [
      unreadable === 1 ? use.label : `${unreadable} finalized assemblies that could not be read`,
    ];
  });
  const shown = labels.slice(0, 4);
  const hidden = labels.length - shown.length;
  if (hidden > 0) shown.push(`${hidden} more`);
  if (shown.length <= 1) return shown.join('');
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

export async function confirmLinkedOligoChange(
  input: LinkedOligoTarget & { outcome: LinkedOligoOutcome; oligoLabel: string },
  sources: LinkedOligoUsesSources = DEFAULT_SOURCES,
  confirm: typeof confirmDialog = confirmDialog
): Promise<readonly string[] | null> {
  if (!outcomeChangesLinkedContent(input.outcome)) return [];
  const uses = await linkedOligoUses(input, sources);
  if (uses.length === 0) return [];
  const removed = input.outcome.kind === 'removed';
  const confirmed = await confirm({
    title: userMessage(removed ? 'dialog.remove-a-linked-oligo' : 'dialog.change-a-linked-oligo'),
    message: userMessageWithValues(
      removed ? 'oligo.linkedRemoveConfirm' : 'oligo.linkedChangeConfirm',
      {
        oligo: userMessageValue(input.oligoLabel),
        uses: userMessageValue(describeLinkedOligoUses(uses)),
      }
    ),
    confirmLabel: userMessage(removed ? 'dialog.remove-anyway' : 'dialog.save-anyway'),
    cancelLabel: userMessage('dialog.cancel'),
    tone: 'danger',
    safeDefault: true,
  });
  return confirmed ? uses.map((use) => use.key) : null;
}

export interface LinkedOligoRecord {
  id: string;
  kind: string;
  name: string;
}

const OLIGO_RECORD_KINDS: ReadonlySet<string> = new Set(['oligo', 'rna_oligo', 'primer']);

export async function confirmLinkedOligoArchive(
  record: LinkedOligoRecord,
  sources: LinkedOligoUsesSources = DEFAULT_SOURCES,
  confirm: typeof confirmDialog = confirmDialog
): Promise<boolean> {
  if (!OLIGO_RECORD_KINDS.has(record.kind)) return true;
  const acknowledged = await confirmLinkedOligoChange(
    { oligoId: record.id, oligoLabel: record.name, outcome: { kind: 'removed' } },
    sources,
    confirm
  );
  return acknowledged !== null;
}

export async function guardLinkedOligoArchive(
  record: LinkedOligoRecord,
  acknowledgedLinkedUses: readonly string[],
  sources: LinkedOligoUsesSources = DEFAULT_SOURCES
): Promise<void> {
  if (!OLIGO_RECORD_KINDS.has(record.kind)) return;
  await createLinkedOligoChangeGuard(sources)({
    oligoId: record.id,
    outcome: { kind: 'removed' },
    acknowledgedLinkedUses,
  });
}
